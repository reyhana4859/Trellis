export interface ActionProposal {
  proposal_id: string;
  action: string;
  args: Record<string, unknown>;
  confidence?: number | null;
  step_id: string;
  agent: string;
}
export interface RiskDecision { requires_review: boolean; reason: string; }
const DEFAULT_THRESHOLD = 0.7;
const DEFAULT_HIGH_RISK = ["delete", "external_send", "send_email", "payment", "charge", "db_write", "database_write", "sql_write", "code_execution", "execute_code"];
function normalized(value: string) { return value.trim().toLowerCase().replace(/[\s.-]+/g, "_"); }
export function evaluateActionRisk(proposal: Pick<ActionProposal, "action" | "confidence">, options: { threshold?: number; highRiskActions?: string[] } = {}): RiskDecision {
  const threshold = options.threshold ?? Number(process.env.ACTION_CONFIDENCE_THRESHOLD ?? DEFAULT_THRESHOLD);
  const highRisk = (options.highRiskActions ?? (process.env.HIGH_RISK_ACTIONS?.split(",").map(x => x.trim()).filter(Boolean) ?? DEFAULT_HIGH_RISK)).map(normalized);
  const action = typeof proposal.action === "string" ? normalized(proposal.action) : "";
  if (!action) return { requires_review: true, reason: "Action type is missing or unknown." };
  if (highRisk.some(rule => action.includes(rule) || rule.includes(action))) return { requires_review: true, reason: `High-risk action type: ${action}.` };
  if (typeof proposal.confidence !== "number" || !Number.isFinite(proposal.confidence)) return { requires_review: true, reason: "Agent confidence is missing or unknown." };
  if (proposal.confidence < threshold) return { requires_review: true, reason: `Agent confidence ${proposal.confidence.toFixed(2)} is below threshold ${threshold.toFixed(2)}.` };
  return { requires_review: false, reason: `Action is below the risk threshold and confidence ${proposal.confidence.toFixed(2)} meets ${threshold.toFixed(2)}.` };
}
