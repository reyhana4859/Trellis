import { Annotation } from "@langchain/langgraph";
import type { RetrievedMemory } from "./long-term-memory.ts";
import type { ActionProposal } from "./risk-policy.ts";
export type SpecialistName = "researcher" | "coder" | "reviewer";
export type StepStatus = "pending" | "running" | "completed" | "failed";
export interface GraphPlanStep { step_id: string; title: string; subtask: string; assigned_agent: string; rationale: string; depends_on: string[]; status: StepStatus; }
export interface StepResult { agent: string; step_id: string; summary: string; data: unknown; status: "completed" | "failed"; output: string; error?: string; duration_ms: number; }
export interface DecisionEntry { at: string; actor: string; decision: string; reason?: string; }
export interface GraphMessage { role: "user" | "assistant" | "system"; content: string; }
export interface ActionResult { proposal_id: string; status: "executed" | "rejected" | "guided" | "failed"; result?: unknown; error?: string; }
export const TrellisState = Annotation.Root({
 messages: Annotation<GraphMessage[]>({ reducer:(a,u)=>a.concat(u), default:()=>[] }),
 user_task: Annotation<string>({ reducer:(_a,u)=>u, default:()=>"" }),
 run_id: Annotation<string>({ reducer:(_a,u)=>u, default:()=>"" }),
 retrieved_memories: Annotation<RetrievedMemory[]>({ reducer:(_a,u)=>u, default:()=>[] }),
 plan: Annotation<GraphPlanStep[]>({ reducer:(_a,u)=>u, default:()=>[] }),
 current_step: Annotation<number>({ reducer:(_a,u)=>u, default:()=>0 }),
 current_agent: Annotation<string>({ reducer:(_a,u)=>u, default:()=>"supervisor" }),
 results: Annotation<StepResult[]>({ reducer:(a,u)=>a.concat(u), default:()=>[] }),
 decisions: Annotation<DecisionEntry[]>({ reducer:(a,u)=>a.concat(u), default:()=>[] }),
 errors: Annotation<string[]>({ reducer:(a,u)=>a.concat(u), default:()=>[] }),
 iteration_count: Annotation<number>({ reducer:(_a,u)=>u, default:()=>0 }),
 final_answer: Annotation<string>({ reducer:(_a,u)=>u, default:()=>"" }),
 status: Annotation<"running"|"completed"|"failed">({ reducer:(_a,u)=>u, default:()=>"running" }),
 proposed_actions: Annotation<ActionProposal[]>({ reducer:(a,u)=>a.concat(u), default:()=>[] }),
 current_action: Annotation<ActionProposal|null>({ reducer:(_a,u)=>u, default:()=>null }),
 action_results: Annotation<ActionResult[]>({ reducer:(a,u)=>a.concat(u), default:()=>[] }),
 action_requires_review: Annotation<boolean>({ reducer:(_a,u)=>u, default:()=>false }),
 review_reason: Annotation<string>({ reducer:(_a,u)=>u, default:()=>"" }),
 review_decision: Annotation<"approved"|"rejected"|"guided"| "">({ reducer:(_a,u)=>u, default:()=>"" }),
 human_feedback: Annotation<string>({ reducer:(_a,u)=>u, default:()=>"" }),
 replan_count: Annotation<number>({ reducer:(_a,u)=>u, default:()=>0 }),
 max_replans: Annotation<number>({ reducer:(_a,u)=>u, default:()=>Number(process.env.HITL_MAX_REPLANS ?? 3) }),
});
export type TrellisGraphState = typeof TrellisState.State;
