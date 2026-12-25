import { CoderAgent } from "../agents/coder.ts";
import { ResearcherAgent } from "../agents/researcher.ts";
import { ReviewerAgent } from "../agents/reviewer.ts";
import { getAgentConfig } from "../config.ts";
import { getLLMProvider } from "../llm/provider.ts";
import type { GraphPlanStep, SpecialistName, StepResult, TrellisGraphState } from "./state.ts";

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
  }, required: ["plan_summary", "steps"],
};

export interface GraphDependencies {
  plan?: (task: string) => Promise<{ plan_summary: string; steps: Omit<GraphPlanStep, "status">[] }>;
  runSpecialist?: (agent: SpecialistName, task: string, context?: string) => Promise<{ status: "completed" | "failed"; output: string; error?: string; duration_ms?: number }>;
  synthesize?: (task: string, results: StepResult[]) => Promise<string>;
}
const defaultPlan: NonNullable<GraphDependencies["plan"]> = async (task) => {
  const cfg = getAgentConfig("supervisor");
  const provider = getLLMProvider(cfg.provider);
  const planned = await provider.generateStructuredJson<{ plan_summary: string; steps: Omit<GraphPlanStep, "status">[] }>({
    provider: cfg.provider, model: cfg.model, systemInstruction: cfg.system_prompt,
    prompt: `Decompose this task into 2-4 sequential specialist steps. Use only researcher, coder, reviewer.\nTask: ${task}`,
    schema,
  });
  return planned;
};
const defaultRun: NonNullable<GraphDependencies["runSpecialist"]> = async (agent, task, context) => {
  const instance = agent === "researcher" ? new ResearcherAgent() : agent === "coder" ? new CoderAgent() : new ReviewerAgent();
  const result = await instance.run({ task, context });
  return { status: result.status, output: result.final_answer, error: result.error, duration_ms: result.duration_ms };
};
const defaultSynthesize: NonNullable<GraphDependencies["synthesize"]> = async (task, results) => {
  const cfg = getAgentConfig("supervisor");
  return getLLMProvider(cfg.provider).generateText({
    model: cfg.model,
    systemInstruction: "Synthesize specialist outputs into a concise, accurate final answer.",
    prompt: `User task:\n${task}\n\nSpecialist results:\n${results.map(r => `[${r.step_id} / ${r.agent}] ${r.output}`).join("\n\n")}`,
  });
};
const decision = (actor: string, value: string, reason?: string) => ({ at: new Date().toISOString(), actor, decision: value, reason });

export function createGraphNodes(deps: GraphDependencies = {}) {
  const plan = deps.plan ?? defaultPlan;
  const run = deps.runSpecialist ?? defaultRun;
  const synthesize = deps.synthesize ?? defaultSynthesize;
  const supervisor = async (state: TrellisGraphState) => {
    const iteration_count = state.iteration_count + 1;
    if (iteration_count > MAX_ITERATIONS) return { iteration_count, status: "failed" as const, errors: ["Maximum graph iterations exceeded."], decisions: [decision("supervisor", "stop", "iteration limit")] };
    if (state.plan.length === 0) {
      try {
        const planned = await plan(state.user_task);
        const steps = planned.steps.map((step, index) => ({ ...step, step_id: step.step_id || `step_${index + 1}`, status: "pending" as const }));
        if (!steps.length) throw new Error("Supervisor returned an empty plan.");
        const unknown = steps.find(step => !allowedAgents.has(step.assigned_agent as SpecialistName));
        if (unknown) throw new Error(`Unknown specialist agent: ${unknown.assigned_agent}`);
        return { plan: steps, current_step: 0, current_agent: steps[0].assigned_agent, iteration_count, messages: [{ role: "assistant" as const, content: planned.plan_summary }], decisions: [decision("supervisor", "plan_created", planned.plan_summary)] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { iteration_count, status: "failed" as const, errors: [message], decisions: [decision("supervisor", "planning_failed", message)] };
      }
    }
    if (state.plan.every(step => step.status === "completed")) {
      try {
        const final_answer = await synthesize(state.user_task, Object.values(state.results));
        return { final_answer, status: "completed" as const, current_agent: "supervisor", iteration_count, messages: [{ role: "assistant" as const, content: final_answer }], decisions: [decision("supervisor", "task_completed")] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { status: "failed" as const, iteration_count, errors: [message], decisions: [decision("supervisor", "synthesis_failed", message)] };
      }
    }
    const next = state.plan.findIndex(step => step.status === "pending");
    if (next < 0) return { status: "failed" as const, iteration_count, errors: ["No runnable pending step remains."], decisions: [decision("supervisor", "stop", "plan has no pending step")] };
    return { current_step: next, current_agent: state.plan[next].assigned_agent, iteration_count, decisions: [decision("supervisor", "route_step", state.plan[next].step_id)] };
  };

  const specialistNode = (agent: SpecialistName) => async (state: TrellisGraphState) => {
    const iteration_count = state.iteration_count + 1;
    if (iteration_count > MAX_ITERATIONS) return { iteration_count, status: "failed" as const, errors: ["Maximum graph iterations exceeded."] };
    const step = state.plan[state.current_step];
    if (!step || step.assigned_agent !== agent) return { iteration_count, status: "failed" as const, errors: [`Invalid route: ${agent} cannot execute current step.`], decisions: [decision(agent, "route_rejected")] };
    const started = Date.now();
    const context = step.depends_on.map(id => state.results[id]).filter(Boolean).map(result => `[${result.step_id}] ${result.output}`).join("\n\n");
    const result = await run(agent, `Original task: ${state.user_task}\nAssigned task: ${step.subtask}`, context || undefined);
    const entry: StepResult = { step_id: step.step_id, agent, status: result.status, output: result.output, error: result.error, duration_ms: result.duration_ms ?? Date.now() - started };
    const plan = state.plan.map((item, index) => index === state.current_step ? { ...item, status: result.status } : item);
    return { plan, results: { [step.step_id]: entry }, current_agent: "supervisor", iteration_count, ...(result.status === "failed" ? { status: "failed" as const, errors: [result.error ?? `Step ${step.step_id} failed.`] } : {}), decisions: [decision(agent, result.status === "completed" ? "step_completed" : "step_failed", step.step_id)] };
  };
  return { supervisor, researcher: specialistNode("researcher"), coder: specialistNode("coder"), reviewer: specialistNode("reviewer") };
}
