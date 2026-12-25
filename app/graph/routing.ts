import type { TrellisGraphState } from "./state.ts";
import { evaluateActionRisk } from "./risk-policy.ts";
export function routeAfterSupervisor(state: TrellisGraphState): "researcher" | "coder" | "reviewer" | "END" {
  if (state.status !== "running") return "END";
  if (state.plan.length > 0 && state.plan.every(step => step.status === "completed")) return "END";
  if (state.current_agent === "researcher" || state.current_agent === "coder" || state.current_agent === "reviewer") return state.current_agent;
  return "END";
}
export function routeAfterSpecialist(state: TrellisGraphState): "supervisor" | "risk_gate" | "END" {
  if (state.status !== "running") return "END";
  const completed = new Set(state.action_results.map(item => item.proposal_id));
  return state.proposed_actions.some(item => !completed.has(item.proposal_id)) ? "risk_gate" : "supervisor";
}
export function routeAfterRiskGate(state: TrellisGraphState): "human_review" | "execute_action" | "supervisor" {
  if (!state.current_action) return "supervisor";
  return evaluateActionRisk(state.current_action).requires_review ? "human_review" : "execute_action";
}
export function routeAfterHumanReview(state: TrellisGraphState): "execute_action" | "supervisor" | "END" {
  if (state.status !== "running") return "END";
  return state.review_decision === "approved" ? "execute_action" : "supervisor";
}
export function routeAfterActionExecution(state: TrellisGraphState): "risk_gate" | "supervisor" {
  const completed = new Set(state.action_results.map(item => item.proposal_id));
  return state.proposed_actions.some(item => !completed.has(item.proposal_id)) ? "risk_gate" : "supervisor";
}
