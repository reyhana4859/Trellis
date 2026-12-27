import crypto from "crypto";
import { CoderAgent } from "../agents/coder.ts";
import { ResearcherAgent } from "../agents/researcher.ts";
import { ReviewerAgent } from "../agents/reviewer.ts";
import { getAgentConfig } from "../config.ts";
import { getLLMProvider } from "../llm/provider.ts";
import { logger } from "../logger.ts";
import { auditLog } from "../audit.ts";
import { getRunUsage, withUsageContext } from "../telemetry.ts";
import { runReflectionCritique } from "./reflection.ts";
import { taskStore } from "../store.ts";
import type {
  OrchestrationEvent,
  PlanSubtask,
  SpecialistExecutionRecord,
  SpecialistName,
  SupervisorTaskRecord,
} from "../types.ts";

interface PlannedSchemaResponse {
  plan_summary: string;
  steps: Array<{
    step_id: string;
    title: string;
    subtask: string;
    assigned_agent: SpecialistName;
    rationale: string;
    depends_on: string[];
  }>;
}

const PLAN_JSON_SCHEMA = {
  type: "object",
  properties: {
    plan_summary: {
      type: "string",
      description: "One-sentence summary of how the Supervisor decomposed this task.",
    },
    steps: {
      type: "array",
      description: "Ordered list of 2 to 4 sub-tasks delegated to specialist agents.",
      items: {
        type: "object",
        properties: {
          step_id: {
            type: "string",
            description: "Short sequential identifier such as step_1, step_2, step_3.",
          },
          title: {
            type: "string",
            description: "Concise 3-7 word title for this sub-task.",
          },
          subtask: {
            type: "string",
            description: "Clear, self-contained instruction for the specialist agent.",
          },
          assigned_agent: {
            type: "string",
            enum: ["researcher", "coder", "reviewer"],
            description: "Specialist best suited for this step.",
          },
          rationale: {
            type: "string",
            description: "Why this specialist was chosen for this sub-task.",
          },
          depends_on: {
            type: "array",
            items: { type: "string" },
            description: "List of prior step_ids whose output should be handed to this specialist.",
          },
        },
        required: ["step_id", "title", "subtask", "assigned_agent", "rationale", "depends_on"],
      },
    },
  },
  required: ["plan_summary", "steps"],
};

function createSpecialist(name: SpecialistName) {
  switch (name) {
    case "researcher":
      return new ResearcherAgent();
    case "coder":
      return new CoderAgent();
    case "reviewer":
      return new ReviewerAgent();
  }
}

function normalizeSpecialist(raw: string): SpecialistName {
  if (raw === "researcher" || raw === "coder" || raw === "reviewer") {
    return raw;
  }
  return "researcher";
}

export interface SupervisorStreamCallbacks {
  onUpdate?: (snapshot: SupervisorTaskRecord) => void;
  onEvent?: (event: OrchestrationEvent) => void;
  enableReflection?: boolean;
  parallelExecution?: boolean;
}

/**
 * Groups plan steps into topological dependency waves so independent sub-tasks
 * can execute concurrently (Phase 8 Parallel Specialist Execution).
 */
export function computeExecutionWaves(steps: PlanSubtask[]): PlanSubtask[][] {
  const remaining = new Map(steps.map((s) => [s.step_id, s]));
  const completed = new Set<string>();
  const waves: PlanSubtask[][] = [];

  while (remaining.size > 0) {
    const ready: PlanSubtask[] = [];
    for (const step of remaining.values()) {
      const depsSatisfied = step.depends_on.every((dep) => !remaining.has(dep) || completed.has(dep));
      if (depsSatisfied) ready.push(step);
    }

    if (ready.length === 0) {
      // Break any cycle deterministically by running the remaining steps sequentially
      const next = remaining.values().next().value as PlanSubtask;
      ready.push(next);
    }

    waves.push(ready);
    for (const step of ready) {
      remaining.delete(step.step_id);
      completed.add(step.step_id);
    }
  }

  return waves;
}

/**
 * Phase 2 / Phase 8: Supervisor + Delegation Orchestrator.
 * 1. Decomposes multi-step tasks into an observable, debuggable execution plan.
 * 2. Executes independent sub-tasks in parallel dependency waves (Researcher, Coder, Reviewer).
 * 3. Tracks token usage and estimated USD spend per agent and per run.
 * 4. Optionally runs a Phase 8 self-critique reflection pass before final delivery.
 */
export class SupervisorOrchestrator {
  public async runTask(
    userInput: string,
    callbacks?: SupervisorStreamCallbacks
  ): Promise<SupervisorTaskRecord> {
    const started = Date.now();
    const taskId = `task_${crypto.randomBytes(5).toString("hex")}`;
    const supervisorCfg = getAgentConfig("supervisor");
    const provider = getLLMProvider(supervisorCfg.provider);
    const useParallel = callbacks?.parallelExecution !== false;
    const useReflection = Boolean(callbacks?.enableReflection);

    const record: SupervisorTaskRecord = {
      id: taskId,
      mode: "supervisor",
      user_input: userInput,
      status: "planning",
      current_agent: "supervisor",
      plan_summary: "",
      plan: [],
      specialist_results: [],
      tool_calls_count: 0,
      result: "",
      events: [],
      duration_ms: 0,
      created_at: new Date(started).toISOString(),
    };

    const emitEvent = (
      phase: OrchestrationEvent["phase"],
      agent: string,
      action: string,
      summary: string,
      detail?: unknown
    ) => {
      const ev: OrchestrationEvent = {
        id: `evt_${crypto.randomBytes(4).toString("hex")}`,
        run_id: taskId,
        timestamp: new Date().toISOString(),
        phase,
        agent,
        action,
        summary,
        detail,
      };
      record.events.push(ev);
      record.duration_ms = Date.now() - started;
      taskStore.saveTask(record);
      auditLog.record({
        run_id: taskId,
        agent,
        action,
        event_type:
          phase === "supervisor_plan"
            ? "plan"
            : phase === "delegation"
            ? "delegation"
            : phase === "tool_call"
            ? "tool_call"
            : phase === "completed" || phase === "supervisor_synthesis"
            ? "result"
            : phase === "error"
            ? "error"
            : "decision",
        input_summary: phase === "supervisor_plan" ? userInput : action,
        output_summary: summary,
        detail,
        duration_ms: phase === "completed" ? record.duration_ms : undefined,
        timestamp: ev.timestamp,
      });
      callbacks?.onEvent?.(ev);
      callbacks?.onUpdate?.(structuredClone(record));
    };

    taskStore.saveTask(record);
    callbacks?.onUpdate?.(structuredClone(record));

    logger.info("supervisor", "Received multi-step task", { taskId, inputLength: userInput.length });
    emitEvent(
      "supervisor_plan",
      "supervisor",
      "decompose_start",
      "Supervisor is analyzing the task and designing a specialist delegation plan."
    );

    try {
      // Step 1: Supervisor Task Decomposition (Observable & Debuggable Plan)
      const planPrompt = [
        `User Task: ${userInput}`,
        "",
        "Available Specialist Agents:",
        "- researcher: Tools [web_search, file_reader]. Best for gathering external facts, inspecting workspace files (config/agents.yaml, config/tools.yaml, README.md, app/*), and synthesizing context.",
        "- coder: Tools [calculator, file_reader, code_analyzer]. Best for writing code, designing schemas/architectures, and running exact mathematical calculations.",
        "- reviewer: Tools [file_reader, code_analyzer, calculator]. Best for auditing accuracy, verifying calculations, checking security boundaries, and reviewing code/plans before final delivery.",
        "",
        "Create a focused 2 to 4 step plan assigning each sub-task to the right specialist. End with a reviewer step whenever verification or audit improves quality.",
      ].join("\n");

      const planned = await withUsageContext({ runId: taskId, agent: "supervisor" }, () =>
        provider.generateStructuredJson<PlannedSchemaResponse>({
          provider: supervisorCfg.provider,
          model: supervisorCfg.model,
          systemInstruction: supervisorCfg.system_prompt,
          prompt: planPrompt,
          schema: PLAN_JSON_SCHEMA,
        }),
      );

      const rawSteps = Array.isArray(planned.steps) && planned.steps.length > 0
        ? planned.steps.slice(0, 5)
        : [
            {
              step_id: "step_1",
              title: "Research & Gather Context",
              subtask: userInput,
              assigned_agent: "researcher" as SpecialistName,
              rationale: "Gather baseline facts and inspect relevant workspace files.",
              depends_on: [],
            },
            {
              step_id: "step_2",
              title: "Review & Verify Output",
              subtask: "Verify completeness and accuracy of the research findings.",
              assigned_agent: "reviewer" as SpecialistName,
              rationale: "Ensure quality before returning to the Supervisor.",
              depends_on: ["step_1"],
            },
          ];

      record.plan_summary =
        planned.plan_summary ||
        `Decomposed into ${rawSteps.length} specialist steps.`;
      record.plan = rawSteps.map((s, index) => ({
        step_id: s.step_id || `step_${index + 1}`,
        title: s.title || `Sub-task ${index + 1}`,
        subtask: s.subtask,
        assigned_agent: normalizeSpecialist(s.assigned_agent),
        rationale: s.rationale || "Routed based on specialist capabilities.",
        depends_on: Array.isArray(s.depends_on) ? s.depends_on : [],
        status: "pending",
      }));

      logger.info("supervisor", "Created observable execution plan", {
        taskId,
        steps: record.plan.map((s) => `${s.step_id}:${s.assigned_agent}`),
      });

      emitEvent(
        "supervisor_plan",
        "supervisor",
        "plan_created",
        record.plan_summary,
        {
          steps: record.plan.map((s) => ({
            step_id: s.step_id,
            title: s.title,
            assigned_agent: s.assigned_agent,
          })),
        }
      );

      // Step 2: Delegate in parallel dependency waves (or strictly sequentially if disabled)
      record.status = "delegated";
      const completedOutputs = new Map<string, SpecialistExecutionRecord>();
      const waves = useParallel
        ? computeExecutionWaves(record.plan)
        : record.plan.map((s) => [s]);
      record.parallel_waves = waves.map((w) => w.map((s) => s.step_id));

      for (const wave of waves) {
        if (wave.length > 1) {
          emitEvent(
            "parallel_batch",
            "supervisor",
            "parallel_wave_start",
            `Running ${wave.length} independent specialists in parallel: ${wave.map((s) => `${s.step_id} (${s.assigned_agent})`).join(", ")}`,
            { steps: wave.map((s) => s.step_id), agents: wave.map((s) => s.assigned_agent) },
          );
        }

        const waveResults = await Promise.all(
          wave.map(async (planStep) => {
            planStep.status = "running";
            record.current_agent = planStep.assigned_agent;

            emitEvent(
              "delegation",
              "supervisor",
              "delegate_subtask",
              `Delegated "${planStep.title}" to ${planStep.assigned_agent}`,
              {
                step_id: planStep.step_id,
                assigned_agent: planStep.assigned_agent,
                rationale: planStep.rationale,
              },
            );

            const specialist = createSpecialist(planStep.assigned_agent);
            const stepStart = new Date().toISOString();

            const relevantDeps =
              planStep.depends_on.length > 0
                ? planStep.depends_on
                    .map((depId) => completedOutputs.get(depId))
                    .filter((r): r is SpecialistExecutionRecord => Boolean(r))
                : Array.from(completedOutputs.values());

            const contextBlocks = relevantDeps.map(
              (dep) =>
                `[${dep.step_id} — ${dep.agent_display_name} (${dep.title})]:\n${dep.output}`,
            );

            const specialistRun = await withUsageContext(
              { runId: taskId, agent: planStep.assigned_agent },
              () =>
                specialist.run({
                  task: `Original User Goal: ${userInput}\n\nYour Assigned Sub-task (${planStep.step_id} — ${planStep.title}):\n${planStep.subtask}`,
                  context: contextBlocks.length > 0 ? contextBlocks.join("\n\n") : undefined,
                  onToolCall: (trace) => {
                    record.tool_calls_count += 1;
                    emitEvent(
                      "tool_call",
                      planStep.assigned_agent,
                      `tool:${trace.tool_name}`,
                      `${specialist.config.display_name} called ${trace.tool_name} (${trace.duration_ms}ms)`,
                      {
                        step_id: planStep.step_id,
                        tool_name: trace.tool_name,
                        arguments: trace.arguments,
                        ok: trace.ok,
                      },
                    );
                  },
                }),
            );

            const execRecord: SpecialistExecutionRecord = {
              step_id: planStep.step_id,
              title: planStep.title,
              assigned_agent: planStep.assigned_agent,
              agent_display_name: specialist.config.display_name,
              subtask: planStep.subtask,
              rationale: planStep.rationale,
              status: specialistRun.status,
              output:
                specialistRun.status === "completed"
                  ? specialistRun.final_answer
                  : `Specialist error: ${specialistRun.error || "Unknown failure"}`,
              tool_calls: specialistRun.tool_calls,
              iterations: specialistRun.iterations,
              duration_ms: specialistRun.duration_ms,
              started_at: stepStart,
              completed_at: new Date().toISOString(),
              error: specialistRun.error,
            };

            planStep.status = specialistRun.status === "completed" ? "completed" : "failed";
            record.specialist_results.push(execRecord);
            completedOutputs.set(planStep.step_id, execRecord);

            emitEvent(
              "specialist_result",
              planStep.assigned_agent,
              "return_result",
              `${specialist.config.display_name} returned result for "${planStep.title}" (${execRecord.duration_ms}ms)`,
              {
                step_id: planStep.step_id,
                status: execRecord.status,
                tool_calls: execRecord.tool_calls.length,
              },
            );

            return { planStep, specialistRun };
          }),
        );

        const failedItem = waveResults.find((item) => item.specialistRun.status === "failed");
        if (failedItem) {
          throw new Error(
            `Specialist '${failedItem.planStep.assigned_agent}' failed on ${failedItem.planStep.step_id}: ${failedItem.specialistRun.error}`,
          );
        }
      }

      // Step 3: Supervisor Synthesis of Specialist Outputs
      record.status = "synthesizing";
      record.current_agent = "supervisor";
      emitEvent(
        "supervisor_synthesis",
        "supervisor",
        "synthesize_start",
        "All specialists returned results. Supervisor is synthesizing the final response."
      );

      const synthesisPrompt = [
        `Original User Request:\n${userInput}`,
        "",
        `Execution Plan Summary:\n${record.plan_summary}`,
        "",
        "Specialist Reports:",
        ...record.specialist_results.map(
          (res) =>
            `### ${res.step_id}: ${res.title} (${res.agent_display_name})\nTool calls used: ${
              res.tool_calls.length > 0
                ? res.tool_calls.map((t) => t.tool_name).join(", ")
                : "none"
            }\n${res.output}`
        ),
        "",
        "Synthesize a clear, cohesive, executive-ready final answer to the user's request that integrates the verified specialist work cleanly. Include key calculations, code blocks, or recommendations produced by the specialists without unnecessary fluff.",
      ].join("\n\n");

      let finalResponse = await withUsageContext({ runId: taskId, agent: "supervisor" }, () =>
        provider.generateText({
          model: supervisorCfg.model,
          systemInstruction:
            "You are the Trellis Supervisor Agent synthesizing verified specialist outputs into a crisp, well-structured final answer.",
          prompt: synthesisPrompt,
        }),
      );

      // Step 4 (Phase 8 optional): Self-critique reflection loop
      if (useReflection) {
        const critique = await runReflectionCritique({
          runId: taskId,
          userInput,
          draftAnswer: finalResponse,
          specialistResults: record.specialist_results,
        });
        record.reflection = {
          score: critique.score,
          passed: critique.passed,
          strengths: critique.strengths,
          issues: critique.issues,
          applied_revision: critique.applied_revision,
          threshold: critique.threshold,
        };
        if (critique.applied_revision) {
          finalResponse = critique.revised_answer;
        }
        emitEvent(
          "reflection",
          "reviewer",
          critique.applied_revision ? "reflection_revised" : "reflection_passed",
          `Self-critique scored ${Math.round(critique.score * 100)}%${critique.applied_revision ? " and refined the final answer" : ""}.`,
          record.reflection,
        );
      }

      record.result = finalResponse;
      record.status = "completed";
      record.completed_at = new Date().toISOString();
      record.duration_ms = Date.now() - started;
      record.usage = getRunUsage(taskId);

      logger.info("supervisor", "Task completed successfully", {
        taskId,
        stepsCompleted: record.specialist_results.length,
        toolCalls: record.tool_calls_count,
        durationMs: record.duration_ms,
        totalTokens: record.usage.total_tokens,
      });

      emitEvent(
        "completed",
        "supervisor",
        "task_completed",
        `Completed in ${(record.duration_ms / 1000).toFixed(1)}s across ${record.specialist_results.length} specialists.`
      );

      return record;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      record.status = "failed";
      record.error = message;
      record.completed_at = new Date().toISOString();
      record.duration_ms = Date.now() - started;
      record.usage = getRunUsage(taskId);

      logger.error("supervisor", "Supervisor orchestration failed", {
        taskId,
        error: message,
      });

      emitEvent("error", record.current_agent, "task_failed", message);
      return record;
    }
  }
}
