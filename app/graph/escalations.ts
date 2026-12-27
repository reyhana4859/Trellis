import pg from "pg";
import type { ActionProposal } from "./risk-policy.ts";
import { logger } from "../logger.ts";
let pool: pg.Pool | null = null;
if (process.env.DATABASE_URL) {
  try {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  } catch (error) {
    logger.warn("escalations", "Postgres pool creation failed; using in-memory store", { error: String(error) });
    pool = null;
  }
} else {
  logger.warn("escalations", "DATABASE_URL not set; using in-memory escalation store");
}
const memoryEscalations = new Map<string, EscalationRecord>();
const memoryProposalToEscalationId = new Map<string, string>();
const memoryExecutions = new Map<string, { status: "started" | "completed" | "failed"; result?: unknown; error?: string }>();
export type EscalationStatus = "pending" | "approved" | "rejected" | "guided";
export interface EscalationRecord {
  id: string; run_id: string; thread_id: string; proposed_action: string;
  args: Record<string, unknown>; reason: string; confidence: number | null;
  status: EscalationStatus; human_feedback: string | null; created_at: string; resolved_at: string | null;
}
let schemaPromise: Promise<void> | null = null;
export function ensureEscalationSchema(): Promise<void> {
  if (!pool) return Promise.resolve();
  schemaPromise ??= (async () => {
    await pool!.query(`CREATE TABLE IF NOT EXISTS escalations (
      id UUID PRIMARY KEY, proposal_id TEXT NOT NULL UNIQUE, run_id UUID NOT NULL,
      thread_id TEXT NOT NULL, proposed_action TEXT NOT NULL, args JSONB NOT NULL,
      reason TEXT NOT NULL, confidence REAL, status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','approved','rejected','guided')),
      human_feedback TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ
    )`);
    await pool!.query("CREATE INDEX IF NOT EXISTS escalations_pending_created_idx ON escalations(status,created_at DESC)");
    await pool!.query(`CREATE TABLE IF NOT EXISTS action_executions (
      proposal_id TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('started','completed','failed')),
      result JSONB, error TEXT, started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), completed_at TIMESTAMPTZ
    )`);
  })().catch(error => { schemaPromise = null; throw error; });
  return schemaPromise;
}
export async function createEscalation(input: { id: string; run_id: string; thread_id: string; proposal: ActionProposal; reason: string }): Promise<EscalationRecord> {
  if (!pool) {
    const existingId = memoryProposalToEscalationId.get(input.proposal.proposal_id);
    if (existingId) return memoryEscalations.get(existingId)!;
    const record: EscalationRecord = {
      id: input.id, run_id: input.run_id, thread_id: input.thread_id,
      proposed_action: input.proposal.action, args: input.proposal.args,
      reason: input.reason, confidence: input.proposal.confidence ?? null,
      status: "pending", human_feedback: null,
      created_at: new Date().toISOString(), resolved_at: null,
    };
    memoryEscalations.set(record.id, record);
    memoryProposalToEscalationId.set(input.proposal.proposal_id, record.id);
    return record;
  }
  await ensureEscalationSchema();
  const { rows } = await pool.query(
    `INSERT INTO escalations(id,proposal_id,run_id,thread_id,proposed_action,args,reason,confidence)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT(proposal_id) DO UPDATE SET proposal_id=EXCLUDED.proposal_id
     RETURNING id,run_id,thread_id,proposed_action,args,reason,confidence,status,human_feedback,created_at,resolved_at`,
    [input.id,input.proposal.proposal_id,input.run_id,input.thread_id,input.proposal.action,JSON.stringify(input.proposal.args),input.reason,input.proposal.confidence ?? null]);
  return rows[0];
}
export async function listPendingEscalations(): Promise<EscalationRecord[]> {
  if (!pool) {
    return Array.from(memoryEscalations.values())
      .filter(item => item.status === "pending")
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  await ensureEscalationSchema();
  const { rows } = await pool.query("SELECT * FROM escalations WHERE status='pending' ORDER BY created_at ASC");
  return rows;
}
export async function getEscalation(id: string): Promise<EscalationRecord | null> {
  if (!pool) return memoryEscalations.get(id) ?? null;
  await ensureEscalationSchema();
  const { rows } = await pool.query("SELECT * FROM escalations WHERE id=$1", [id]);
  return rows[0] ?? null;
}
export async function resolveEscalation(id: string, status: Exclude<EscalationStatus,"pending">, feedback: string): Promise<EscalationRecord | null> {
  if (!pool) {
    const existing = memoryEscalations.get(id);
    if (!existing || existing.status !== "pending") return null;
    const updated: EscalationRecord = { ...existing, status, human_feedback: feedback, resolved_at: new Date().toISOString() };
    memoryEscalations.set(id, updated);
    return updated;
  }
  await ensureEscalationSchema();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `UPDATE escalations SET status=$2,human_feedback=$3,resolved_at=NOW()
       WHERE id=$1 AND status='pending' RETURNING *`, [id,status,feedback]);
    if (!rows.length) { await client.query("ROLLBACK"); return null; }
    await client.query("COMMIT");
    return rows[0];
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
export async function claimActionExecution(proposalId: string): Promise<{ claimed: boolean; result?: unknown }> {
  if (!pool) {
    const existing = memoryExecutions.get(proposalId);
    if (!existing) {
      memoryExecutions.set(proposalId, { status: "started" });
      return { claimed: true };
    }
    if (existing.status === "completed") return { claimed: false, result: existing.result };
    throw new Error("This action has already been claimed; refusing a possible duplicate execution.");
  }
  await ensureEscalationSchema();
  const { rows } = await pool.query(
    `INSERT INTO action_executions(proposal_id,status) VALUES($1,'started')
     ON CONFLICT(proposal_id) DO NOTHING RETURNING proposal_id`, [proposalId]);
  if (rows.length) return { claimed: true };
  const existing = await pool.query("SELECT status,result FROM action_executions WHERE proposal_id=$1", [proposalId]);
  if (existing.rows[0]?.status === "completed") return { claimed: false, result: existing.rows[0].result };
  throw new Error("This action has already been claimed; refusing a possible duplicate execution.");
}
export async function finishActionExecution(proposalId: string, result: unknown, error?: string) {
  if (!pool) {
    memoryExecutions.set(proposalId, { status: error ? "failed" : "completed", result: result ?? null, error });
    return;
  }
  await pool.query("UPDATE action_executions SET status=$2,result=$3,error=$4,completed_at=NOW() WHERE proposal_id=$1",
    [proposalId,error ? "failed" : "completed",JSON.stringify(result ?? null),error ?? null]);
}
export async function closeEscalationPool() {
  if (pool) await pool.end();
}
