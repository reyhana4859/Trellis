import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { logger } from "./logger.ts";

export type AuditEventType =
  | "task"
  | "plan"
  | "delegation"
  | "tool_call"
  | "memory"
  | "decision"
  | "escalation"
  | "queue"
  | "result"
  | "error";

export interface AuditEventRecord {
  id: string;
  run_id: string;
  thread_id?: string | null;
  agent: string;
  action: string;
  event_type: AuditEventType;
  input_summary: string;
  output_summary: string;
  detail?: unknown;
  duration_ms?: number | null;
  timestamp: string;
}

export interface RecordAuditInput {
  run_id: string;
  thread_id?: string | null;
  agent: string;
  action: string;
  event_type: AuditEventType;
  input_summary?: string;
  output_summary?: string;
  detail?: unknown;
  duration_ms?: number | null;
  timestamp?: string;
}

export interface AuditQueryFilter {
  run_id?: string;
  agent?: string;
  event_type?: AuditEventType;
  q?: string;
  limit?: number;
}

const MAX_MEMORY_EVENTS = 1500;
const MAX_SUMMARY_LENGTH = 500;
const SENSITIVE_KEY_RE = /(api[_ -]?key|secret|password|passwd|access[_ -]?token|private[_ -]?key|authorization)/i;
const SENSITIVE_VALUE_RE = /\b(api[_ -]?key|secret|password|passwd|access[_ -]?token|private[_ -]?key)\b\s*[:=]\s*[^\s,;]+/gi;

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]";
  if (typeof value === "string") {
    return value.replace(SENSITIVE_VALUE_RE, "$1=[REDACTED]");
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactValue(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function summarize(value?: string): string {
  if (!value) return "";
  const cleaned = value.replace(SENSITIVE_VALUE_RE, "$1=[REDACTED]").replace(/\s+/g, " ").trim();
  return cleaned.length > MAX_SUMMARY_LENGTH
    ? `${cleaned.slice(0, MAX_SUMMARY_LENGTH - 1)}…`
    : cleaned;
}

let pool: pg.Pool | null = null;
if (process.env.DATABASE_URL) {
  try {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  } catch (error) {
    logger.warn("audit", "Postgres pool creation failed; using in-memory audit log", {
      error: String(error),
    });
    pool = null;
  }
}

let schemaPromise: Promise<void> | null = null;
const memoryEvents: AuditEventRecord[] = [];

export function ensureAuditSchema(): Promise<void> {
  if (!pool) return Promise.resolve();
  schemaPromise ??= (async () => {
    const migrationPath = path.resolve(process.cwd(), "migrations/003_audit_and_queue.sql");
    if (fs.existsSync(migrationPath)) {
      const sql = fs.readFileSync(migrationPath, "utf-8");
      await pool!.query(sql);
    }
  })().catch((error) => {
    schemaPromise = null;
    logger.warn("audit", "Could not initialize Phase 7 schema; falling back to memory", {
      error: String(error),
    });
    pool = null;
  });
  return schemaPromise;
}

function pushMemoryEvent(event: AuditEventRecord) {
  memoryEvents.push(event);
  if (memoryEvents.length > MAX_MEMORY_EVENTS) {
    memoryEvents.splice(0, memoryEvents.length - MAX_MEMORY_EVENTS);
  }
}

export const auditLog = {
  record(input: RecordAuditInput): AuditEventRecord {
    const event: AuditEventRecord = {
      id: randomUUID(),
      run_id: input.run_id || "system",
      thread_id: input.thread_id ?? null,
      agent: input.agent,
      action: input.action,
      event_type: input.event_type,
      input_summary: summarize(input.input_summary),
      output_summary: summarize(input.output_summary),
      detail: input.detail === undefined ? undefined : redactValue(input.detail),
      duration_ms: typeof input.duration_ms === "number" ? Math.round(input.duration_ms) : null,
      timestamp: input.timestamp ?? new Date().toISOString(),
    };

    pushMemoryEvent(event);

    if (pool) {
      void ensureAuditSchema()
        .then(() => {
          if (!pool) return;
          return pool.query(
            `INSERT INTO audit_events(id,run_id,thread_id,agent,action,event_type,input_summary,output_summary,detail,duration_ms,created_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              event.id,
              event.run_id,
              event.thread_id,
              event.agent,
              event.action,
              event.event_type,
              event.input_summary,
              event.output_summary,
              event.detail === undefined ? null : JSON.stringify(event.detail),
              event.duration_ms,
              event.timestamp,
            ],
          );
        })
        .catch((error) => {
          logger.warn("audit", "Failed to persist audit event to Postgres", {
            error: String(error),
            runId: event.run_id,
          });
        });
    }

    return event;
  },

  async list(filter: AuditQueryFilter = {}): Promise<AuditEventRecord[]> {
    const limit = Math.max(1, Math.min(filter.limit ?? 200, 500));
    if (pool) {
      try {
        await ensureAuditSchema();
        if (pool) {
          const clauses: string[] = [];
          const params: unknown[] = [];
          if (filter.run_id?.trim()) {
            params.push(filter.run_id.trim());
            clauses.push(`run_id = $${params.length}`);
          }
          if (filter.agent?.trim()) {
            params.push(filter.agent.trim());
            clauses.push(`agent = $${params.length}`);
          }
          if (filter.event_type) {
            params.push(filter.event_type);
            clauses.push(`event_type = $${params.length}`);
          }
          if (filter.q?.trim()) {
            params.push(`%${filter.q.trim()}%`);
            clauses.push(
              `(action ILIKE $${params.length} OR input_summary ILIKE $${params.length} OR output_summary ILIKE $${params.length} OR run_id ILIKE $${params.length})`,
            );
          }
          params.push(limit);
          const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
          const { rows } = await pool.query(
            `SELECT id, run_id, thread_id, agent, action, event_type, input_summary, output_summary, detail, duration_ms, created_at
             FROM audit_events ${where}
             ORDER BY created_at DESC
             LIMIT $${params.length}`,
            params,
          );
          return rows.map((row) => ({
            id: row.id,
            run_id: row.run_id,
            thread_id: row.thread_id,
            agent: row.agent,
            action: row.action,
            event_type: row.event_type,
            input_summary: row.input_summary,
            output_summary: row.output_summary,
            detail: row.detail ?? undefined,
            duration_ms: row.duration_ms,
            timestamp: new Date(row.created_at).toISOString(),
          }));
        }
      } catch (error) {
        logger.warn("audit", "Postgres audit read failed; returning in-memory events", {
          error: String(error),
        });
      }
    }

    const q = filter.q?.trim().toLowerCase() ?? "";
    const filtered = memoryEvents.filter((ev) => {
      if (filter.run_id?.trim() && ev.run_id !== filter.run_id.trim()) return false;
      if (filter.agent?.trim() && ev.agent !== filter.agent.trim()) return false;
      if (filter.event_type && ev.event_type !== filter.event_type) return false;
      if (q) {
        const hay = `${ev.run_id} ${ev.agent} ${ev.action} ${ev.input_summary} ${ev.output_summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...filtered].reverse().slice(0, limit);
  },

  async getRunTrail(runId: string): Promise<AuditEventRecord[]> {
    const events = await this.list({ run_id: runId, limit: 500 });
    return [...events].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  },

  async summarizeRuns(limit = 30): Promise<
    Array<{
      run_id: string;
      event_count: number;
      agents: string[];
      last_event_at: string;
      has_error: boolean;
      has_escalation: boolean;
      latest_action: string;
    }>
  > {
    const events = await this.list({ limit: 500 });
    const map = new Map<
      string,
      {
        run_id: string;
        event_count: number;
        agents: Set<string>;
        last_event_at: string;
        has_error: boolean;
        has_escalation: boolean;
        latest_action: string;
      }
    >();
    for (const ev of events) {
      let bucket = map.get(ev.run_id);
      if (!bucket) {
        bucket = {
          run_id: ev.run_id,
          event_count: 0,
          agents: new Set<string>(),
          last_event_at: ev.timestamp,
          has_error: false,
          has_escalation: false,
          latest_action: ev.action,
        };
        map.set(ev.run_id, bucket);
      }
      bucket.event_count += 1;
      bucket.agents.add(ev.agent);
      if (ev.event_type === "error") bucket.has_error = true;
      if (ev.event_type === "escalation") bucket.has_escalation = true;
      if (ev.timestamp > bucket.last_event_at) {
        bucket.last_event_at = ev.timestamp;
        bucket.latest_action = ev.action;
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.last_event_at.localeCompare(a.last_event_at))
      .slice(0, limit)
      .map((item) => ({
        ...item,
        agents: Array.from(item.agents),
      }));
  },

  clearMemory(): void {
    memoryEvents.length = 0;
  },
};

export function getAuditPool(): pg.Pool | null {
  return pool;
}

export async function closeAuditPool(): Promise<void> {
  if (pool) await pool.end();
}
