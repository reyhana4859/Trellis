import { CoderAgent } from "../agents/coder.ts";
import { ResearcherAgent } from "../agents/researcher.ts";
import { ReviewerAgent } from "../agents/reviewer.ts";
import { getAgentConfig } from "../config.ts";
import { getLLMProvider } from "../llm/provider.ts";
import { buildShortTermContext, formatRetrievedMemories } from "./memory.ts";
import type { GraphPlanStep, SpecialistName, StepResult, TrellisGraphState } from "./state.ts";
import { auditLog } from "../audit.ts";
import { normalizeActionProposals } from "./action-nodes.ts";

const MAX_ITERATIONS = 12;
const allowedAgents = new Set<SpecialistName>(["researcher", "coder", "reviewer"]);
const schema = {
  type: "object",
  properties: {
    plan_summary: { type: "string" },
    steps: { type: "array", items: { type: "object", properties: {
      step_id: { type: "string" }, title: { type: "string" }, subtask: { type: "string" },
      assigned_agent: { type: "string" }, rationale: { type: "string" }, depends_on: { type: "array", items: { type: "string" } },
    }, required: ["step_id", "title", "subtask", "assigned_agent", "rationale", "depends_on"] } },
  },
  required: ["plan_summary", "steps"],
};

export interface GraphDependencies {
  plan?: (task: string) => Promise<{ plan_summary: string; steps: Omit<GraphPlanStep, "status">[] }>;
  runSpecialist?: (agent: SpecialistName, task: string, context?: string) => Promise<{
    status: "completed" | "failed"; output: string; summary?: string; data?: unknown; error?: string; duration_ms?: number;
    action_proposals?: Array<{ action: string; args: Record<string, unknown>; confidence?: number | null }>;
  }>;
  synthesize?: (task: string, results: StepResult[]) => Promise<string>;
}
const defaultPlan: NonNullable<GraphDependencies["plan"]> = async (task) => {
  const cfg = getAgentConfig("supervisor");
  const provider = getLLMProvider(cfg.provider);
  return provider.generateStructuredJson<{ plan_summary: string; steps: Omit<GraphPlanStep, "status">[] }>({
    provider: cfg.provider, model: cfg.model, systemInstruction: cfg.system_prompt,
    prompt: `Decompose this task into 2-4 sequential specialist steps. Use only researcher, coder, reviewer. Each step must declare prerequisite step IDs in depends_on.\nTask: ${task}`,
    schema,
  });
};
const defaultRun: NonNullable<GraphDependencies["runSpecialist"]> = async (agent, task, context) => {
  const instance = agent === "researcher" ? new ResearcherAgent() : agent === "coder" ? new CoderAgent() : new ReviewerAgent();
  const result = await instance.run({ task, context, deferToolExecution: true });
  return {
    status: result.status,
    output: result.final_answer,
    summary: result.final_answer,
    data: { final_answer: result.final_answer },
    error: result.error,
    duration_ms: result.duration_ms,
    action_proposals: result.action_proposals,
  };
};
const defaultSynthesize: NonNullable<GraphDependencies["synthesize"]> = async (task, results) => {
  const cfg = getAgentConfig("supervisor");
  return getLLMProvider(cfg.provider).generateText({
    model: cfg.model,
    systemInstruction: "Synthesize specialist outputs into a concise, accurate final answer.",
    prompt: `User task:\n${task}\n\nSpecialist results:\n${results.map(r => `[${r.step_id} / ${r.agent}] ${r.summary}\n${r.output}`).join("\n\n")}`,
  });
};
const decision = (actor: string, value: string, reason?: string, runId?: string) => {
  const entry = { at: new Date().toISOString(), actor, decision: value, reason };
  auditLog.record({
    run_id: runId || "graph",
    agent: actor,
    action: value,
    event_type: value.includes("fail") ? "error" : value === "plan_created" ? "plan" : value === "route_step" ? "delegation" : value === "task_completed" ? "result" : "decision",
    output_summary: reason ?? value,
    timestamp: entry.at,
  });
  return entry;
};

export function createGraphNodes(deps: GraphDependencies = {}) {
  const plan = deps.plan ?? defaultPlan;
  const run = deps.runSpecialist ?? defaultRun;
  const synthesize = deps.synthesize ?? defaultSynthesize;
  const supervisor = async (state: TrellisGraphState) => {
    const iteration_count = state.iteration_count + 1;
    if (iteration_count > MAX_ITERATIONS) return { iteration_count, status: "failed" as const, errors: ["Maximum graph iterations exceeded."], decisions: [decision("supervisor", "stop", "iteration limit", state.run_id)] };
    if (state.plan.length === 0) {
      try {
        const memoryContext = formatRetrievedMemories(state.retrieved_memories);
        const planned = await plan(`${state.user_task}\n\n${memoryContext}`);
        const steps = planned.steps.map((step, index) => ({ ...step, step_id: step.step_id || `step_${index + 1}`, status: "pending" as const }));
        if (!steps.length) throw new Error("Supervisor returned an empty plan.");
        const unknown = steps.find(step => !allowedAgents.has(step.assigned_agent as SpecialistName));
        if (unknown) throw new Error(`Unknown specialist agent: ${unknown.assigned_agent}`);
        return { plan: steps, current_step: 0, current_agent: steps[0].assigned_agent, iteration_count, messages: [{ role: "assistant" as const, content: planned.plan_summary }], decisions: [decision("supervisor", "plan_created", planned.plan_summary, state.run_id)] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { iteration_count, status: "failed" as const, errors: [message], decisions: [decision("supervisor", "planning_failed", message, state.run_id)] };
      }
    }
    if (state.plan.every(step => step.status === "completed")) {
      try {
        const final_answer = await synthesize(state.user_task, state.results);
        return { final_answer, status: "completed" as const, current_agent: "supervisor", iteration_count, messages: [{ role: "assistant" as const, content: final_answer }], decisions: [decision("supervisor", "task_completed", final_answer.slice(0, 220), state.run_id)] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { status: "failed" as const, iteration_count, errors: [message], decisions: [decision("supervisor", "synthesis_failed", message, state.run_id)] };
      }
    }
    const next = state.plan.findIndex(step => step.status === "pending");
    if (next < 0) return { status: "failed" as const, iteration_count, errors: ["No runnable pending step remains."], decisions: [decision("supervisor", "stop", "plan has no pending step", state.run_id)] };
    return { current_step: next, current_agent: state.plan[next].assigned_agent, iteration_count, decisions: [decision("supervisor", "route_step", `${state.plan[next].step_id} -> ${state.plan[next].assigned_agent}`, state.run_id)] };
  };

  const specialistNode = (agent: SpecialistName) => async (state: TrellisGraphState) => {
    const iteration_count = state.iteration_count + 1;
    if (iteration_count > MAX_ITERATIONS) return { iteration_count, status: "failed" as const, errors: ["Maximum graph iterations exceeded."] };
    const step = state.plan[state.current_step];
    if (!step || step.assigned_agent !== agent) return { iteration_count, status: "failed" as const, errors: [`Invalid route: ${agent} cannot execute current step.`], decisions: [decision(agent, "route_rejected", undefined, state.run_id)] };

    // Resolve every declared prerequisite explicitly. Never silently omit missing/failed context.
    const requiredResults: StepResult[] = [];
    for (const dependencyId of step.depends_on) {
      const dependency = [...state.results].reverse().find(result => result.step_id === dependencyId);
      if (!dependency || dependency.status !== "completed") {
        const reason = !dependency
          ? `Required dependency '${dependencyId}' has no recorded output.`
          : `Required dependency '${dependencyId}' failed and cannot be used.`;
        const entry: StepResult = {
          agent, step_id: step.step_id, summary: reason, data: null,
          status: "failed", output: reason, error: reason, duration_ms: 0,
        };
        const failedPlan = state.plan.map((item, index) => index === state.current_step ? { ...item, status: "failed" as const } : item);
        return {
          plan: failedPlan, results: [entry], current_agent: "supervisor", iteration_count,
          status: "failed" as const, errors: [reason],
          decisions: [decision(agent, "dependency_failed", reason, state.run_id)],
        };
      }
      requiredResults.push(dependency);
    }

    const context = buildShortTermContext({
      userTask: state.user_task,
      step,
      messages: state.messages,
      dependencies: requiredResults,
      retrievedMemories: state.retrieved_memories,
    });
    const started = Date.now();
    try {
      const result = await run(agent, `Execute the assigned step using the supplied run context. Do not invent missing prerequisite facts.\n\n${context}`, context);
      const output = result.output ?? "";
      const entry: StepResult = {
        agent,
        step_id: step.step_id,
        summary: result.summary ?? output,
        data: result.data ?? { output },
        status: result.status,
        output,
        error: result.error,
        duration_ms: result.duration_ms ?? Date.now() - started,
      };
      const nextPlan = state.plan.map((item, index) => index === state.current_step ? { ...item, status: result.status } : item);
      const proposals = normalizeActionProposals(result.action_proposals ?? [], state.run_id, step.step_id, agent, state.replan_count);
      return {
        plan: nextPlan, results: [entry], proposed_actions: proposals, current_agent: "supervisor", iteration_count,
        ...(result.status === "failed" ? { status: "failed" as const, errors: [result.error ?? `Step ${step.step_id} failed.`] } : {}),
        decisions: [decision(agent, result.status === "completed" ? "step_completed" : "step_failed", `${step.step_id}: ${output.slice(0, 180)}`, state.run_id)],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const entry: StepResult = { agent, step_id: step.step_id, summary: message, data: null, status: "failed", output: message, error: message, duration_ms: Date.now() - started };
      const nextPlan = state.plan.map((item, index) => index === state.current_step ? { ...item, status: "failed" as const } : item);
      return { plan: nextPlan, results: [entry], current_agent: "supervisor", iteration_count, status: "failed" as const, errors: [message], decisions: [decision(agent, "step_failed", message, state.run_id)] };
    }
  };
  return { supervisor, researcher: specialistNode("researcher"), coder: specialistNode("coder"), reviewer: specialistNode("reviewer") };
}
