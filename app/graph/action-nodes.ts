import { createHash, randomUUID } from "node:crypto";
import { interrupt } from "@langchain/langgraph";
import { auditLog } from "../audit.ts";
import { executeTool } from "../tools/index.ts";
import { claimActionExecution, createEscalation, finishActionExecution } from "./escalations.ts";
import { evaluateActionRisk, type ActionProposal } from "./risk-policy.ts";
import type { TrellisGraphState } from "./state.ts";

export interface ActionNodeDependencies {
  executeAction?: (action: string, args: Record<string, unknown>, proposalId: string) => Promise<unknown>;
  confidenceThreshold?: number;
  maxReplans?: number;
  createEscalation?: typeof createEscalation;
  claimActionExecution?: typeof claimActionExecution;
  finishActionExecution?: typeof finishActionExecution;
}
const defaultExecutor = async (action: string, args: Record<string, unknown>) => {
  const result = await executeTool(action, args);
  if (!result.ok) throw new Error(result.error ?? `Action '${action}' failed.`);
  return result.output;
};
const entry = (decision: string, reason?: string) => ({ at: new Date().toISOString(), actor: "human_review", decision, reason });

export function createActionNodes(deps: ActionNodeDependencies = {}) {
  const execute = deps.executeAction ?? defaultExecutor;
  const saveEscalation = deps.createEscalation ?? createEscalation;
  const claimExecution = deps.claimActionExecution ?? claimActionExecution;
  const finishExecution = deps.finishActionExecution ?? finishActionExecution;
  const riskGate = async (state: TrellisGraphState) => {
    const completed = new Set(state.action_results.map(item => item.proposal_id));
    const proposal = state.proposed_actions.find(item => !completed.has(item.proposal_id));
    if (!proposal) return { current_action: null, review_reason: "", review_decision: "" as const };
    const risk = evaluateActionRisk(proposal, { threshold: deps.confidenceThreshold });
    auditLog.record({
      run_id: state.run_id || "graph",
      agent: "risk_gate",
      action: risk.requires_review ? "escalation_required" : "action_cleared",
      event_type: risk.requires_review ? "escalation" : "decision",
      input_summary: `${proposal.action}(${JSON.stringify(proposal.args)})`,
      output_summary: risk.reason,
      detail: { proposal_id: proposal.proposal_id, confidence: proposal.confidence ?? null },
    });
    return { current_action: proposal, review_reason: risk.reason, action_requires_review: risk.requires_review, review_decision: "" as const };
  };
  const humanReview = async (state: TrellisGraphState, config: { configurable?: { thread_id?: string } }) => {
    const proposal = state.current_action;
    if (!proposal) throw new Error("Human review was reached without a current action.");
    const threadId = config.configurable?.thread_id;
    if (!threadId) throw new Error("A stable thread_id is required for human review.");
    const escalation = await saveEscalation({
      id: randomUUID(), run_id: state.run_id, thread_id: threadId,
      proposal, reason: state.review_reason,
    });
    auditLog.record({
      run_id: state.run_id || "graph",
      thread_id: threadId,
      agent: "human_review",
      action: "escalation_paused",
      event_type: "escalation",
      input_summary: `${proposal.action}(${JSON.stringify(proposal.args)})`,
      output_summary: state.review_reason,
      detail: { escalation_id: escalation.id },
    });
    // No action execution or other non-idempotent side effect may occur before this interrupt.
    const response = interrupt({
      escalation_id: escalation.id, run_id: state.run_id, thread_id: threadId,
      proposed_action: proposal.action, args: proposal.args, reason: state.review_reason,
      confidence: proposal.confidence ?? null,
      choices: ["approve", "reject", "guidance"],
    }) as { decision?: string; feedback?: string };
    const decision = response?.decision;
    const feedback = typeof response?.feedback === "string" ? response.feedback.trim() : "";
    if (decision === "approved" || decision === "approve") {
      return { review_decision: "approved" as const, human_feedback: feedback, decisions: [entry("approved", feedback)] };
    }
    if (decision === "rejected" || decision === "reject") {
      return { review_decision: "rejected" as const, human_feedback: feedback, action_results: [{ proposal_id: proposal.proposal_id, status: "rejected" as const }], decisions: [entry("rejected", feedback)] };
    }
    if (decision === "guided" || decision === "guidance") {
      const replans = state.replan_count + 1;
      if (replans > (deps.maxReplans ?? state.max_replans)) {
        return { review_decision: "guided" as const, replan_count: replans, status: "failed" as const, errors: ["Maximum human-guided replans exceeded."], action_results: [{ proposal_id: proposal.proposal_id, status: "guided" as const }], decisions: [entry("guidance_limit", feedback)] };
      }
      return {
        review_decision: "guided" as const, human_feedback: feedback, replan_count: replans,
        user_task: `${state.user_task}\n\nHuman guidance for the Supervisor: ${feedback}`,
        plan: [], current_step: 0, current_agent: "supervisor",
        action_results: [{ proposal_id: proposal.proposal_id, status: "guided" as const }],
        decisions: [entry("guidance", feedback)],
      };
    }
    throw new Error("Invalid human review response.");
  };
  const executeAction = async (state: TrellisGraphState) => {
    const proposal = state.current_action;
    if (!proposal) throw new Error("Execution was reached without an action proposal.");
    const wasReviewed = state.review_decision === "approved";
    const risk = evaluateActionRisk(proposal, { threshold: deps.confidenceThreshold });
    if (risk.requires_review && !wasReviewed) throw new Error("Blocked: risky action did not receive human approval.");
    const claim = await claimExecution(proposal.proposal_id);
    if (!claim.claimed) return { action_results: [{ proposal_id: proposal.proposal_id, status: "executed" as const, result: claim.result }], current_action: null, review_decision: "" as const };
    try {
      const result = await execute(proposal.action, proposal.args, proposal.proposal_id);
      await finishExecution(proposal.proposal_id, result);
      auditLog.record({
        run_id: state.run_id || "graph",
        agent: "executor",
        action: `execute:${proposal.action}`,
        event_type: "tool_call",
        input_summary: JSON.stringify(proposal.args),
        output_summary: typeof result === "string" ? result : JSON.stringify(result),
        detail: { proposal_id: proposal.proposal_id, approved_by_human: wasReviewed },
      });
      return { action_results: [{ proposal_id: proposal.proposal_id, status: "executed" as const, result }], current_action: null, review_decision: "" as const, decisions: [entry("action_executed", proposal.action)] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await finishExecution(proposal.proposal_id, null, message);
      auditLog.record({
        run_id: state.run_id || "graph",
        agent: "executor",
        action: `execute_failed:${proposal.action}`,
        event_type: "error",
        input_summary: JSON.stringify(proposal.args),
        output_summary: message,
        detail: { proposal_id: proposal.proposal_id },
      });
      return { action_results: [{ proposal_id: proposal.proposal_id, status: "failed" as const, error: message }], current_action: null, review_decision: "" as const, errors: [message], decisions: [entry("action_failed", message)] };
    }
  };
  return { riskGate, humanReview, executeAction };
}
export function stableProposalId(runId: string, stepId: string, index: number, action: string, args: Record<string, unknown>, replanCount = 0) {
  return createHash("sha256").update(JSON.stringify([runId,stepId,index,action,args,replanCount])).digest("hex");
}
export function normalizeActionProposals(input: Array<Omit<ActionProposal,"proposal_id"|"step_id"|"agent">>, runId: string, stepId: string, agent: string, replanCount = 0): ActionProposal[] {
  return input.map((item,index) => ({ ...item, proposal_id: stableProposalId(runId,stepId,index,item.action,item.args,replanCount), step_id: stepId, agent }));
}
