import { Annotation } from "@langchain/langgraph";
import type { RetrievedMemory } from "./long-term-memory.ts";

export type SpecialistName = "researcher" | "coder" | "reviewer";
export type StepStatus = "pending" | "running" | "completed" | "failed";
export interface GraphPlanStep {
  step_id: string; title: string; subtask: string; assigned_agent: string;
  rationale: string; depends_on: string[]; status: StepStatus;
}
export interface StepResult {
  agent: string; step_id: string; summary: string; data: unknown;
  status: "completed" | "failed"; output: string; error?: string; duration_ms: number;
}
export interface DecisionEntry { at: string; actor: string; decision: string; reason?: string; }
export interface GraphMessage { role: "user" | "assistant" | "system"; content: string; }

export const TrellisState = Annotation.Root({
  messages: Annotation<GraphMessage[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  user_task: Annotation<string>({ reducer: (_current, update) => update, default: () => "" }),
  run_id: Annotation<string>({ reducer: (_current, update) => update, default: () => "" }),
  retrieved_memories: Annotation<RetrievedMemory[]>({ reducer: (_current, update) => update, default: () => [] }),
  plan: Annotation<GraphPlanStep[]>({ reducer: (_current, update) => update, default: () => [] }),
  current_step: Annotation<number>({ reducer: (_current, update) => update, default: () => 0 }),
  current_agent: Annotation<string>({ reducer: (_current, update) => update, default: () => "supervisor" }),
  results: Annotation<StepResult[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  decisions: Annotation<DecisionEntry[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  errors: Annotation<string[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  iteration_count: Annotation<number>({ reducer: (_current, update) => update, default: () => 0 }),
  final_answer: Annotation<string>({ reducer: (_current, update) => update, default: () => "" }),
  status: Annotation<"running" | "completed" | "failed">({ reducer: (_current, update) => update, default: () => "running" }),
});
export type TrellisGraphState = typeof TrellisState.State;
