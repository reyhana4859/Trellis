import type { TrellisGraphState } from "./state.ts";
export function routeAfterSupervisor(state: TrellisGraphState): "researcher" | "coder" | "reviewer" | "END" {
  if (state.status !== "running") return "END";
  if (state.plan.length > 0 && state.plan.every(step => step.status === "completed")) return "END";
  if (state.current_agent === "researcher" || state.current_agent === "coder" || state.current_agent === "reviewer") return state.current_agent;
  return "END";
}
export function routeAfterSpecialist(state: TrellisGraphState): "supervisor" | "END" {
  return state.status === "running" ? "supervisor" : "END";
}
