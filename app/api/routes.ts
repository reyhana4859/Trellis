import express from "express";
import crypto from "node:crypto";
import fs from "fs";
import path from "path";
import { BaseAgent } from "../agents/base.ts";
import { loadConfig } from "../config.ts";
import { SupervisorOrchestrator } from "../graph/supervisor.ts";
import { logger } from "../logger.ts";
import { taskStore } from "../store.ts";
import { getEscalation, listPendingEscalations, resolveEscalation } from "../graph/escalations.ts";
import { resumeTrellisGraph, runTrellisGraph } from "../graph/workflow.ts";
import { auditLog, type AuditEventType } from "../audit.ts";
import { GOLDEN_EVAL_CASES, listEvalRuns, runEvaluationSuite } from "../evals.ts";
import { getLongTermMemory } from "../graph/long-term-memory.ts";
import { taskQueue, type QueueJobMode } from "../queue.ts";
import { getUsageSummary } from "../telemetry.ts";
import { executeTool, listRegisteredTools } from "../tools/index.ts";
import type { LogLevel } from "../types.ts";

const START_TIME = Date.now();
const MAX_TASK_LENGTH = 4000;

function buildHealthPayload() {
  const cfg = loadConfig();
  return {
    status: "ok",
    service: "trellis-orchestrator",
    phases_completed: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    uptime_seconds: Math.floor((Date.now() - START_TIME) / 1000),
    config_loaded: true,
    config_loaded_at: cfg.loadedAt,
    agents_count: Object.keys(cfg.agentsConfig.agents).length,
    tools_count: listRegisteredTools().length,
    default_provider: cfg.defaultProvider,
    providers_available: cfg.providersAvailable,
    timestamp: new Date().toISOString(),
  };
}

function getWorkspaceTree(): string[] {
  const root = process.cwd();
  const includeRoots = [
    "README.md",
    ".env.example",
    "package.json",
    "Dockerfile",
    "docker-compose.yml",
    "server.ts",
    "config",
    "app",
  ];

  const items: string[] = [];

  const walk = (rel: string) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return;
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      items.push(`${rel}/`);
      const entries = fs.readdirSync(abs).sort();
      for (const entry of entries) {
        if (entry.startsWith(".")) continue;
        walk(path.join(rel, entry));
      }
    } else {
      items.push(rel);
    }
  };

  for (const item of includeRoots) {
    walk(item);
  }
  return items;
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  // Phase 0: Health check endpoints (/health and /api/health)
  router.get("/health", (_req, res) => {
    logger.debug("http", "GET /health");
    res.json(buildHealthPayload());
  });

  router.get("/api/health", (_req, res) => {
    logger.debug("http", "GET /api/health");
    res.json(buildHealthPayload());
  });

  // Phase 0: Config & Workspace inspection
  router.get("/api/config", (_req, res) => {
    try {
      const cfg = loadConfig();
      const tools = listRegisteredTools().map((t) => ({
        name: t.name,
        display_name: t.display_name,
        category: t.category,
        description: t.description,
        parameters: t.parameters,
        risk_level: cfg.toolsConfig.tools?.[t.name]?.risk_level ?? "low",
        enabled: cfg.toolsConfig.tools?.[t.name]?.enabled ?? true,
      }));

      res.json({
        default_provider: cfg.defaultProvider,
        providers_available: cfg.providersAvailable,
        defaults: cfg.agentsConfig.defaults,
        agents: Object.values(cfg.agentsConfig.agents),
        tools,
        raw_files: cfg.rawFiles,
        workspace_tree: getWorkspaceTree(),
        loaded_at: cfg.loadedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error("config", "Failed to read configuration", { error: msg });
      res.status(500).json({ error: msg });
    }
  });

  router.post("/api/config/reload", (_req, res) => {
    try {
      const cfg = loadConfig(true);
      res.json({
        reloaded: true,
        loaded_at: cfg.loadedAt,
        agents_count: Object.keys(cfg.agentsConfig.agents).length,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  // Phase 0: Structured Logs inspection
  router.get("/api/logs", (req, res) => {
    const rawLevel = typeof req.query.level === "string" ? req.query.level.toLowerCase() : undefined;
    const validLevels: LogLevel[] = ["debug", "info", "warn", "error"];
    const level =
      rawLevel && validLevels.includes(rawLevel as LogLevel)
        ? (rawLevel as LogLevel)
        : undefined;
    const rawLimit = Number(req.query.limit || 80);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 80;

    res.json({
      logs: logger.getLogs(level, limit),
    });
  });

  // Phase 0-2 Checkpoint Verification Suite
  router.post("/api/verify", async (_req, res) => {
    const cfg = loadConfig();
    const checks: Array<{
      phase: number;
      id: string;
      label: string;
      passed: boolean;
      detail: string;
    }> = [];

    // Phase 0 checks
    checks.push({
      phase: 0,
      id: "health_endpoint",
      label: "Health endpoint active (/health)",
      passed: true,
      detail: `Uptime ${Math.floor((Date.now() - START_TIME) / 1000)}s · service trellis-orchestrator`,
    });

    checks.push({
      phase: 0,
      id: "yaml_config",
      label: "YAML + environment config loaded",
      passed:
        Object.keys(cfg.agentsConfig.agents).length >= 5 &&
        Object.keys(cfg.toolsConfig.tools ?? {}).length >= 4,
      detail: `${Object.keys(cfg.agentsConfig.agents).length} agents, ${Object.keys(cfg.toolsConfig.tools ?? {}).length} tools configured`,
    });

    checks.push({
      phase: 0,
      id: "structured_logging",
      label: "Structured logging pipeline active",
      passed: logger.getLogs(undefined, 5).length > 0,
      detail: `${logger.getLogs(undefined, 200).length} structured events buffered`,
    });

    // Phase 1 checks
    const calcCheck = await executeTool("calculator", {
      expression: "(12500 * 30 * 0.00045) + 42.5",
      precision: 2,
    });
    const calcOk =
      calcCheck.ok &&
      typeof calcCheck.output === "object" &&
      calcCheck.output !== null &&
      (calcCheck.output as { result?: number }).result === 211.25;

    checks.push({
      phase: 1,
      id: "tool_calculator",
      label: "Safe calculator tool deterministic check",
      passed: calcOk,
      detail: calcOk
        ? `Evaluated (12500 * 30 * 0.00045) + 42.5 = 211.25 in ${calcCheck.duration_ms}ms`
        : calcCheck.error || "Unexpected calculation result",
    });

    const fileCheck = await executeTool("file_reader", {
      action: "read",
      file_path: "config/agents.yaml",
    });
    const traversalBlock = await executeTool("file_reader", {
      action: "read",
      file_path: "../.env",
    });
    const fileOk = fileCheck.ok && !traversalBlock.ok;
    checks.push({
      phase: 1,
      id: "tool_file_reader",
      label: "Sandboxed file_reader & path confinement",
      passed: fileOk,
      detail: fileOk
        ? "Reads config/agents.yaml and blocks traversal to ../.env"
        : "File reader sandbox check failed",
    });

    const singleAgentReady = Boolean(cfg.agentsConfig.agents.general_assistant);
    checks.push({
      phase: 1,
      id: "single_agent_ready",
      label: "Single Agent + tool-calling loop configured",
      passed: singleAgentReady,
      detail: singleAgentReady
        ? `${cfg.agentsConfig.agents.general_assistant.display_name} bound to ${cfg.agentsConfig.agents.general_assistant.tools.length} tools`
        : "Missing general_assistant in config/agents.yaml",
    });

    // Phase 2 checks
    const requiredSpecialists = ["researcher", "coder", "reviewer"];
    const presentSpecialists = requiredSpecialists.filter(
      (name) => Boolean(cfg.agentsConfig.agents[name])
    );
    const supervisorPresent = Boolean(cfg.agentsConfig.agents.supervisor);

    checks.push({
      phase: 2,
      id: "supervisor_registered",
      label: "Supervisor planner & delegation engine",
      passed: supervisorPresent,
      detail: supervisorPresent
        ? `Provider ${cfg.agentsConfig.agents.supervisor.provider} · model ${cfg.agentsConfig.agents.supervisor.model}`
        : "Supervisor missing from config/agents.yaml",
    });

    checks.push({
      phase: 2,
      id: "specialists_registered",
      label: "Specialist agents registered (Researcher, Coder, Reviewer)",
      passed: presentSpecialists.length === 3,
      detail: `Active specialists: ${presentSpecialists.join(", ")}`,
    });

    logger.info("verify", "Executed Phase 0-2 checkpoint verification", {
      passed: checks.filter((c) => c.passed).length,
      total: checks.length,
    });

    res.json({
      all_passed: checks.every((c) => c.passed),
      verified_at: new Date().toISOString(),
      checks,
    });
  });

  // Phase 1: Direct Tool Tester
  router.post("/api/tools/test", async (req, res) => {
    const { tool_name, arguments: toolArgs } = req.body ?? {};
    if (typeof tool_name !== "string" || !tool_name.trim()) {
      res.status(400).json({ error: "tool_name is required." });
      return;
    }
    const argsObj =
      toolArgs && typeof toolArgs === "object" && !Array.isArray(toolArgs)
        ? (toolArgs as Record<string, unknown>)
        : {};
    const result = await executeTool(tool_name.trim(), argsObj);
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Phase 1: Single Agent + Tools execution
  router.post("/api/agent/run", async (req, res) => {
    const body = req.body ?? {};
    const task = typeof body.task === "string" ? body.task.trim() : "";
    const agentName =
      typeof body.agent === "string" && body.agent.trim()
        ? body.agent.trim()
        : "general_assistant";
    const overrideTools = Array.isArray(body.tools)
      ? body.tools.filter((t: unknown): t is string => typeof t === "string")
      : undefined;

    if (!task) {
      res.status(400).json({ error: "A non-empty 'task' string is required." });
      return;
    }
    if (task.length > MAX_TASK_LENGTH) {
      res.status(400).json({ error: `Task exceeds maximum length of ${MAX_TASK_LENGTH} characters.` });
      return;
    }

    const cfg = loadConfig();
    if (!cfg.agentsConfig.agents[agentName]) {
      res.status(400).json({ error: `Unknown agent '${agentName}'.` });
      return;
    }

    try {
      const agent = new BaseAgent(agentName);
      const runResult = await agent.run({
        task,
        overrideTools,
      });
      taskStore.saveSingleAgentRun(runResult);
      res.status(runResult.status === "completed" ? 200 : 502).json(runResult);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error("api", "Single agent run error", { error: msg });
      res.status(500).json({ error: msg });
    }
  });

  // Phase 2: Supervisor + Delegation (Blueprint REST endpoint: POST /tasks and POST /api/tasks)
  const handleSupervisorTask: express.RequestHandler = async (req, res) => {
    const body = req.body ?? {};
    const userInput =
      typeof body.user_input === "string"
        ? body.user_input.trim()
        : typeof body.task === "string"
        ? body.task.trim()
        : "";

    if (!userInput) {
      res.status(400).json({ error: "A non-empty 'task' or 'user_input' string is required." });
      return;
    }
    if (userInput.length > MAX_TASK_LENGTH) {
      res.status(400).json({
        error: `Input exceeds maximum length of ${MAX_TASK_LENGTH} characters.`,
      });
      return;
    }

    try {
      const supervisor = new SupervisorOrchestrator();
      const record = await supervisor.runTask(userInput, {
        enableReflection: Boolean(body.enable_reflection),
        parallelExecution: body.parallel_execution !== false,
      });
      res.status(record.status === "completed" ? 200 : 502).json(record);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error("api", "Supervisor task failed", { error: msg });
      res.status(500).json({ error: msg });
    }
  };

  router.post("/tasks", handleSupervisorTask);
  router.post("/api/tasks", handleSupervisorTask);

  // Phase 2: Streaming SSE endpoint for live UI observation of planning, delegation, tools, synthesis
  router.post("/api/tasks/stream", async (req, res) => {
    const body = req.body ?? {};
    const userInput =
      typeof body.user_input === "string"
        ? body.user_input.trim()
        : typeof body.task === "string"
        ? body.task.trim()
        : "";

    if (!userInput) {
      res.status(400).json({ error: "A non-empty 'task' or 'user_input' string is required." });
      return;
    }
    if (userInput.length > MAX_TASK_LENGTH) {
      res.status(400).json({
        error: `Input exceeds maximum length of ${MAX_TASK_LENGTH} characters.`,
      });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendSse = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      const supervisor = new SupervisorOrchestrator();
      const finalRecord = await supervisor.runTask(userInput, {
        enableReflection: Boolean(body.enable_reflection),
        parallelExecution: body.parallel_execution !== false,
        onUpdate: (snapshot) => sendSse("snapshot", snapshot),
        onEvent: (ev) => sendSse("timeline_event", ev),
      });
      sendSse("done", finalRecord);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendSse("error", { error: msg });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Task History Inspection (GET /tasks, GET /tasks/:id, GET /api/tasks, GET /api/tasks/:id)
  const listTasksHandler: express.RequestHandler = (_req, res) => {
    res.json({ tasks: taskStore.listTasks() });
  };

  const getTaskByIdHandler: express.RequestHandler = (req, res) => {
    const id = req.params.id;
    const found = taskStore.getTask(id);
    if (!found) {
      res.status(404).json({ error: `Task '${id}' not found.` });
      return;
    }
    res.json(found);
  };

  router.get("/tasks", listTasksHandler);
  router.get("/api/tasks", listTasksHandler);
  router.get("/tasks/:id", getTaskByIdHandler);
  router.get("/api/tasks/:id", getTaskByIdHandler);


  // Phase 6: LangGraph Human-in-the-Loop actions and durable escalation review.
  router.post("/api/hitl/tasks", async (req, res) => {
    const task = typeof req.body?.task === "string" ? req.body.task.trim() : "";
    if (!task) { res.status(400).json({ error: "A non-empty task is required." }); return; }
    if (task.length > MAX_TASK_LENGTH) { res.status(400).json({ error: `Task exceeds ${MAX_TASK_LENGTH} characters.` }); return; }
    const threadId = typeof req.body?.thread_id === "string" && req.body.thread_id.trim()
      ? req.body.thread_id.trim() : crypto.randomUUID();
    try {
      const run = await runTrellisGraph(task, threadId);
      const paused = Boolean((run.result as { __interrupt__?: unknown[] }).__interrupt__?.length);
      res.status(200).json({ thread_id: threadId, status: paused ? "pending_review" : run.result.status, result: run.result, checkpoint: run.checkpoint });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("hitl", "LangGraph task failed", { threadId, error: message });
      res.status(500).json({ error: message, thread_id: threadId });
    }
  });

  router.get("/api/hitl/escalations/pending", async (_req, res) => {
    try { res.json({ escalations: await listPendingEscalations() }); }
    catch (error) { res.status(500).json({ error: error instanceof Error ? error.message : String(error) }); }
  });

  router.get("/api/hitl/escalations/:id", async (req, res) => {
    try {
      const escalation = await getEscalation(req.params.id);
      if (!escalation) { res.status(404).json({ error: "Escalation not found." }); return; }
      res.json({ escalation });
    } catch (error) { res.status(500).json({ error: error instanceof Error ? error.message : String(error) }); }
  });

  router.post("/api/hitl/escalations/:id/resolve", async (req, res) => {
    const decision = req.body?.decision;
    const feedback = typeof req.body?.feedback === "string" ? req.body.feedback.trim() : "";
    if (!["approve", "reject", "guidance"].includes(decision)) {
      res.status(400).json({ error: "decision must be approve, reject, or guidance." }); return;
    }
    if (decision !== "approve" && !feedback) {
      res.status(400).json({ error: "Feedback is required for rejection or guidance." }); return;
    }
    const status = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "guided";
    try {
      const escalation = await resolveEscalation(req.params.id, status, feedback);
      if (!escalation) { res.status(409).json({ error: "Escalation is no longer pending or was already resolved." }); return; }
      auditLog.record({
        run_id: escalation.run_id,
        thread_id: escalation.thread_id,
        agent: "human_review",
        action: `human_${status}`,
        event_type: "escalation",
        input_summary: `${escalation.proposed_action}`,
        output_summary: feedback || `Human decision: ${status}`,
        detail: { escalation_id: escalation.id, decision },
      });
      const resumed = await resumeTrellisGraph(escalation.thread_id, { decision, feedback });
      const paused = Boolean((resumed.result as { __interrupt__?: unknown[] }).__interrupt__?.length);
      const nextStatus = paused ? "pending_review" : resumed.result.status;
      taskQueue.syncThreadStatus(escalation.thread_id, {
        status: paused ? "pending_review" : resumed.result.status === "completed" ? "completed" : "failed",
        current_agent: paused ? "human_review" : resumed.result.current_agent || "supervisor",
        final_result: resumed.result.final_answer || "",
        error: resumed.result.status === "failed" ? resumed.result.errors?.[resumed.result.errors.length - 1] ?? "Resumed run failed." : null,
      });
      res.json({ escalation, thread_id: escalation.thread_id, status: nextStatus, result: resumed.result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("hitl", "Escalation resolution failed", { escalationId: req.params.id, error: message });
      res.status(500).json({ error: message });
    }
  });

  // Phase 7: Audit Event Log & Run Trail Export
  const VALID_AUDIT_TYPES: AuditEventType[] = [
    "task",
    "plan",
    "delegation",
    "tool_call",
    "memory",
    "decision",
    "escalation",
    "queue",
    "result",
    "error",
  ];

  router.get("/api/audit", async (req, res) => {
    try {
      const rawType = typeof req.query.event_type === "string" ? req.query.event_type.trim() : "";
      const event_type = VALID_AUDIT_TYPES.includes(rawType as AuditEventType)
        ? (rawType as AuditEventType)
        : undefined;
      const run_id = typeof req.query.run_id === "string" ? req.query.run_id : undefined;
      const agent = typeof req.query.agent === "string" ? req.query.agent : undefined;
      const q = typeof req.query.q === "string" ? req.query.q : undefined;
      const rawLimit = Number(req.query.limit || 150);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, rawLimit)) : 150;

      const [events, runs] = await Promise.all([
        auditLog.list({ run_id, agent, event_type, q, limit }),
        auditLog.summarizeRuns(30),
      ]);
      res.json({ events, runs });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get("/api/audit/runs/:runId", async (req, res) => {
    try {
      const events = await auditLog.getRunTrail(req.params.runId);
      res.json({ run_id: req.params.runId, events });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get("/api/audit/runs/:runId/export", async (req, res) => {
    try {
      const runId = req.params.runId.replace(/[^a-zA-Z0-9._-]/g, "_");
      const events = await auditLog.getRunTrail(req.params.runId);
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Content-Disposition", `attachment; filename="trellis-audit-${runId}.json"`);
      res.send(JSON.stringify({ run_id: req.params.runId, exported_at: new Date().toISOString(), events }, null, 2));
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Phase 7: Background Task Queue (async job submission + live status polling)
  router.post("/api/queue/jobs", (req, res) => {
    const task = typeof req.body?.task === "string" ? req.body.task.trim() : "";
    const mode: QueueJobMode = req.body?.mode === "supervisor" ? "supervisor" : "guarded_graph";
    if (!task) {
      res.status(400).json({ error: "A non-empty 'task' string is required." });
      return;
    }
    if (task.length > MAX_TASK_LENGTH) {
      res.status(400).json({ error: `Task exceeds maximum length of ${MAX_TASK_LENGTH} characters.` });
      return;
    }
    const job = taskQueue.enqueue({ task, mode });
    res.status(202).json({ job, stats: taskQueue.getStats() });
  });

  router.get("/api/queue/jobs", async (_req, res) => {
    try {
      const jobs = await taskQueue.listJobs();
      res.json({ jobs, stats: taskQueue.getStats() });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  router.get("/api/queue/jobs/:id", async (req, res) => {
    try {
      const job = await taskQueue.getJob(req.params.id);
      if (!job) {
        res.status(404).json({ error: `Job '${req.params.id}' not found.` });
        return;
      }
      res.json({ job });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // Blueprint Memory Explorer endpoint (GET /memory and GET /api/memory)
  const listMemoryHandler: express.RequestHandler = async (req, res) => {
    try {
      const rawLimit = Number(req.query.limit || 50);
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, rawLimit)) : 50;
      const facts = await getLongTermMemory().inspect(limit);
      res.json({
        backend: process.env.DATABASE_URL ? "postgres+chroma" : "in-memory",
        facts,
      });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  };

  router.get("/memory", listMemoryHandler);
  router.get("/api/memory", listMemoryHandler);

  // Phase 8: Cost & Token Telemetry
  router.get("/api/metrics/usage", (_req, res) => {
    res.json(getUsageSummary());
  });

  // Phase 8: Evaluation Harness
  router.get("/api/evals/runs", (_req, res) => {
    res.json({
      cases: GOLDEN_EVAL_CASES,
      runs: listEvalRuns(),
    });
  });

  router.post("/api/evals/run", async (_req, res) => {
    try {
      const report = await runEvaluationSuite();
      res.json(report);
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  return router;
}
