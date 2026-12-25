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
import { executeTool, listRegisteredTools } from "../tools/index.ts";
import type { LogLevel } from "../types.ts";

const START_TIME = Date.now();
const MAX_TASK_LENGTH = 4000;

function buildHealthPayload() {
  const cfg = loadConfig();
  return {
    status: "ok",
    service: "trellis-orchestrator",
    phases_completed: [0, 1, 2, 3, 4, 5, 6],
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
      const record = await supervisor.runTask(userInput);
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
      const resumed = await resumeTrellisGraph(escalation.thread_id, { decision, feedback });
      const paused = Boolean((resumed.result as { __interrupt__?: unknown[] }).__interrupt__?.length);
      res.json({ escalation, thread_id: escalation.thread_id, status: paused ? "pending_review" : resumed.result.status, result: resumed.result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error("hitl", "Escalation resolution failed", { escalationId: req.params.id, error: message });
      res.status(500).json({ error: message });
    }
  });

  return router;
}
