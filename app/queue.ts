import crypto from "node:crypto";
import { auditLog, ensureAuditSchema, getAuditPool } from "./audit.ts";
import { SupervisorOrchestrator } from "./graph/supervisor.ts";
import { runTrellisGraph } from "./graph/workflow.ts";
import { logger } from "./logger.ts";

export type QueueJobMode = "guarded_graph" | "supervisor";
export type QueueJobStatus = "queued" | "running" | "pending_review" | "completed" | "failed";

export interface QueueJobRecord {
  id: string;
  run_id: string | null;
  thread_id: string;
  mode: QueueJobMode;
  task: string;
  status: QueueJobStatus;
  current_agent: string;
  final_result: string;
  error: string | null;
  duration_ms: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
}

export interface EnqueueOptions {
  task: string;
  mode?: QueueJobMode;
  thread_id?: string;
}

export interface QueueExecutors {
  runGuardedGraph?: (task: string, threadId: string) => Promise<{
    runId?: string | null;
    status: QueueJobStatus;
    currentAgent?: string;
    finalResult?: string;
    error?: string | null;
  }>;
  runSupervisor?: (task: string) => Promise<{
    runId?: string | null;
    status: QueueJobStatus;
    currentAgent?: string;
    finalResult?: string;
    error?: string | null;
  }>;
}

const DEFAULT_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.QUEUE_CONCURRENCY ?? 2)));
const MAX_MEMORY_JOBS = 100;

const defaultExecutors: Required<QueueExecutors> = {
  runGuardedGraph: async (task, threadId) => {
    const run = await runTrellisGraph(task, threadId);
    const paused = Boolean((run.result as { __interrupt__?: unknown[] }).__interrupt__?.length);
    const status: QueueJobStatus = paused
      ? "pending_review"
      : run.result.status === "completed"
      ? "completed"
      : "failed";
    const lastError = Array.isArray(run.result.errors) && run.result.errors.length
      ? run.result.errors[run.result.errors.length - 1]
      : null;
    return {
      runId: run.result.run_id || null,
      status,
      currentAgent: paused ? "human_review" : run.result.current_agent || "supervisor",
      finalResult: run.result.final_answer || "",
      error: status === "failed" ? lastError || "Graph run failed." : null,
    };
  },
  runSupervisor: async (task) => {
    const supervisor = new SupervisorOrchestrator();
    const record = await supervisor.runTask(task);
    return {
      runId: record.id,
      status: record.status === "completed" ? "completed" : "failed",
      currentAgent: record.current_agent || "supervisor",
      finalResult: record.result || "",
      error: record.error ?? null,
    };
  },
};

export class TaskQueue {
  private jobs = new Map<string, QueueJobRecord>();
  private orderedIds: string[] = [];
  private pendingQueue: string[] = [];
  private activeCount = 0;
  private concurrency: number;
  private executors: Required<QueueExecutors>;

  constructor(options: { concurrency?: number; executors?: QueueExecutors } = {}) {
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    this.executors = {
      runGuardedGraph: options.executors?.runGuardedGraph ?? defaultExecutors.runGuardedGraph,
      runSupervisor: options.executors?.runSupervisor ?? defaultExecutors.runSupervisor,
    };
  }

  private persist(job: QueueJobRecord) {
    if (!this.jobs.has(job.id)) {
      this.orderedIds.unshift(job.id);
      if (this.orderedIds.length > MAX_MEMORY_JOBS) {
        const oldest = this.orderedIds.pop();
        if (oldest) this.jobs.delete(oldest);
      }
    }
    this.jobs.set(job.id, { ...job });

    const pool = getAuditPool();
    if (pool) {
      void ensureAuditSchema()
        .then(() => {
          const activePool = getAuditPool();
          if (!activePool) return;
          return activePool.query(
            `INSERT INTO task_jobs(id,run_id,thread_id,mode,task,status,current_agent,final_result,error,duration_ms,created_at,started_at,completed_at,updated_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             ON CONFLICT(id) DO UPDATE SET
               run_id=EXCLUDED.run_id,
               status=EXCLUDED.status,
               current_agent=EXCLUDED.current_agent,
               final_result=EXCLUDED.final_result,
               error=EXCLUDED.error,
               duration_ms=EXCLUDED.duration_ms,
               started_at=EXCLUDED.started_at,
               completed_at=EXCLUDED.completed_at,
               updated_at=EXCLUDED.updated_at`,
            [
              job.id,
              job.run_id,
              job.thread_id,
              job.mode,
              job.task,
              job.status,
              job.current_agent,
              job.final_result,
              job.error,
              job.duration_ms,
              job.created_at,
              job.started_at,
              job.completed_at,
              job.updated_at,
            ],
          );
        })
        .catch((error) => {
          logger.warn("queue", "Could not persist queue job to Postgres", {
            jobId: job.id,
            error: String(error),
          });
        });
    }
  }

  public enqueue(options: EnqueueOptions): QueueJobRecord {
    const now = new Date().toISOString();
    const id = `job_${crypto.randomBytes(5).toString("hex")}`;
    const threadId = options.thread_id?.trim() || crypto.randomUUID();
    const mode: QueueJobMode = options.mode === "supervisor" ? "supervisor" : "guarded_graph";

    const job: QueueJobRecord = {
      id,
      run_id: null,
      thread_id: threadId,
      mode,
      task: options.task.trim(),
      status: "queued",
      current_agent: "queue",
      final_result: "",
      error: null,
      duration_ms: 0,
      created_at: now,
      started_at: null,
      completed_at: null,
      updated_at: now,
    };

    this.persist(job);
    auditLog.record({
      run_id: job.id,
      thread_id: job.thread_id,
      agent: "queue",
      action: "job_enqueued",
      event_type: "queue",
      input_summary: job.task,
      output_summary: `Queued (${job.mode})`,
      detail: { job_id: job.id, mode: job.mode, thread_id: job.thread_id },
    });

    this.pendingQueue.push(job.id);
    queueMicrotask(() => this.drain());
    return { ...job };
  }

  private drain() {
    while (this.activeCount < this.concurrency && this.pendingQueue.length > 0) {
      const jobId = this.pendingQueue.shift()!;
      const job = this.jobs.get(jobId);
      if (!job || job.status !== "queued") continue;
      this.activeCount += 1;
      void this.execute(jobId).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.drain();
      });
    }
  }

  private async execute(jobId: string) {
    const current = this.jobs.get(jobId);
    if (!current) return;
    const startedMs = Date.now();
    const startedIso = new Date(startedMs).toISOString();

    const running: QueueJobRecord = {
      ...current,
      status: "running",
      current_agent: "supervisor",
      started_at: startedIso,
      updated_at: startedIso,
    };
    this.persist(running);

    auditLog.record({
      run_id: running.id,
      thread_id: running.thread_id,
      agent: "queue",
      action: "job_started",
      event_type: "queue",
      input_summary: running.task,
      output_summary: `Worker started (${running.mode})`,
    });

    try {
      const outcome =
        running.mode === "supervisor"
          ? await this.executors.runSupervisor(running.task)
          : await this.executors.runGuardedGraph(running.task, running.thread_id);

      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - startedMs;
      const updated: QueueJobRecord = {
        ...running,
        run_id: outcome.runId ?? running.run_id,
        status: outcome.status,
        current_agent: outcome.currentAgent ?? running.current_agent,
        final_result: outcome.finalResult ?? "",
        error: outcome.error ?? null,
        duration_ms: durationMs,
        completed_at: outcome.status === "pending_review" ? null : finishedAt,
        updated_at: finishedAt,
      };
      this.persist(updated);

      auditLog.record({
        run_id: updated.run_id || updated.id,
        thread_id: updated.thread_id,
        agent: "queue",
        action:
          updated.status === "pending_review"
            ? "job_paused_for_review"
            : updated.status === "completed"
            ? "job_completed"
            : "job_failed",
        event_type: updated.status === "failed" ? "error" : updated.status === "pending_review" ? "escalation" : "queue",
        input_summary: updated.task,
        output_summary: updated.error || updated.final_result || updated.status,
        duration_ms: durationMs,
        detail: { job_id: updated.id, status: updated.status },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const finishedAt = new Date().toISOString();
      const durationMs = Date.now() - startedMs;
      const failed: QueueJobRecord = {
        ...running,
        status: "failed",
        error: message,
        duration_ms: durationMs,
        completed_at: finishedAt,
        updated_at: finishedAt,
      };
      this.persist(failed);

      auditLog.record({
        run_id: failed.run_id || failed.id,
        thread_id: failed.thread_id,
        agent: "queue",
        action: "job_failed",
        event_type: "error",
        input_summary: failed.task,
        output_summary: message,
        duration_ms: durationMs,
      });
    }
  }

  public syncThreadStatus(
    threadId: string,
    update: { status: QueueJobStatus; current_agent?: string; final_result?: string; error?: string | null },
  ): QueueJobRecord | null {
    const matchId = this.orderedIds.find((id) => this.jobs.get(id)?.thread_id === threadId);
    if (!matchId) return null;
    const job = this.jobs.get(matchId);
    if (!job) return null;
    const now = new Date().toISOString();
    const updated: QueueJobRecord = {
      ...job,
      status: update.status,
      current_agent: update.current_agent ?? job.current_agent,
      final_result: update.final_result ?? job.final_result,
      error: update.error === undefined ? job.error : update.error,
      completed_at: update.status === "completed" || update.status === "failed" ? now : null,
      duration_ms: job.started_at ? Date.now() - Date.parse(job.started_at) : job.duration_ms,
      updated_at: now,
    };
    this.persist(updated);
    return { ...updated };
  }

  public async listJobs(): Promise<QueueJobRecord[]> {
    const pool = getAuditPool();
    if (pool) {
      try {
        await ensureAuditSchema();
        const activePool = getAuditPool();
        if (activePool) {
          const { rows } = await activePool.query(
            `SELECT * FROM task_jobs ORDER BY created_at DESC LIMIT 100`,
          );
          if (rows.length > 0) {
            return rows.map((row) => ({
              id: row.id,
              run_id: row.run_id,
              thread_id: row.thread_id,
              mode: row.mode,
              task: row.task,
              status: row.status,
              current_agent: row.current_agent,
              final_result: row.final_result,
              error: row.error,
              duration_ms: Number(row.duration_ms ?? 0),
              created_at: new Date(row.created_at).toISOString(),
              started_at: row.started_at ? new Date(row.started_at).toISOString() : null,
              completed_at: row.completed_at ? new Date(row.completed_at).toISOString() : null,
              updated_at: new Date(row.updated_at).toISOString(),
            }));
          }
        }
      } catch (error) {
        logger.warn("queue", "Postgres job list failed; returning in-memory jobs", {
          error: String(error),
        });
      }
    }

    return this.orderedIds
      .map((id) => this.jobs.get(id))
      .filter((job): job is QueueJobRecord => Boolean(job))
      .map((job) => ({ ...job }));
  }

  public async getJob(id: string): Promise<QueueJobRecord | null> {
    const mem = this.jobs.get(id);
    if (mem) return { ...mem };
    const pool = getAuditPool();
    if (pool) {
      try {
        await ensureAuditSchema();
        const activePool = getAuditPool();
        if (activePool) {
          const { rows } = await activePool.query("SELECT * FROM task_jobs WHERE id=$1", [id]);
          if (rows[0]) {
            const row = rows[0];
            return {
              id: row.id,
              run_id: row.run_id,
              thread_id: row.thread_id,
              mode: row.mode,
              task: row.task,
              status: row.status,
              current_agent: row.current_agent,
              final_result: row.final_result,
              error: row.error,
              duration_ms: Number(row.duration_ms ?? 0),
              created_at: new Date(row.created_at).toISOString(),
              started_at: row.started_at ? new Date(row.started_at).toISOString() : null,
              completed_at: row.completed_at ? new Date(row.completed_at).toISOString() : null,
              updated_at: new Date(row.updated_at).toISOString(),
            };
          }
        }
      } catch (error) {
        logger.warn("queue", "Postgres getJob failed", { id, error: String(error) });
      }
    }
    return null;
  }

  public getStats() {
    let queued = 0;
    let running = 0;
    let pending_review = 0;
    let completed = 0;
    let failed = 0;
    for (const id of this.orderedIds) {
      const job = this.jobs.get(id);
      if (!job) continue;
      if (job.status === "queued") queued += 1;
      else if (job.status === "running") running += 1;
      else if (job.status === "pending_review") pending_review += 1;
      else if (job.status === "completed") completed += 1;
      else if (job.status === "failed") failed += 1;
    }
    return { concurrency: this.concurrency, queued, running, pending_review, completed, failed, total: this.orderedIds.length };
  }
}

export const taskQueue = new TaskQueue();
