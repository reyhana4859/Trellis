import assert from "node:assert/strict";
import test from "node:test";
import { auditLog } from "../../app/audit.ts";
import { TaskQueue } from "../../app/queue.ts";

test("auditLog records events, redacts secrets, and returns chronological run trails", async () => {
  auditLog.clearMemory();
  const runId = "run_phase7_audit_test";

  auditLog.record({
    run_id: runId,
    agent: "supervisor",
    action: "plan_created",
    event_type: "plan",
    input_summary: "Deploy service with api_key=super-secret-value",
    output_summary: "2 steps planned",
    timestamp: "2026-01-01T00:00:01.000Z",
  });
  auditLog.record({
    run_id: runId,
    agent: "coder",
    action: "tool:calculator",
    event_type: "tool_call",
    input_summary: "2 + 2",
    output_summary: "4",
    detail: { password: "should-be-redacted", expression: "2 + 2" },
    duration_ms: 12,
    timestamp: "2026-01-01T00:00:02.000Z",
  });

  const trail = await auditLog.getRunTrail(runId);
  assert.equal(trail.length, 2);
  assert.equal(trail[0].action, "plan_created");
  assert.equal(trail[1].action, "tool:calculator");
  assert.doesNotMatch(trail[0].input_summary, /super-secret-value/);
  assert.match(trail[0].input_summary, /\[REDACTED\]/);
  assert.equal((trail[1].detail as { password: string }).password, "[REDACTED]");
  assert.equal((trail[1].detail as { expression: string }).expression, "2 + 2");

  const filtered = await auditLog.list({ run_id: runId, event_type: "tool_call" });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].agent, "coder");

  const summaries = await auditLog.summarizeRuns(10);
  const summary = summaries.find((s) => s.run_id === runId);
  assert.ok(summary);
  assert.equal(summary.event_count, 2);
  assert.deepEqual(new Set(summary.agents), new Set(["supervisor", "coder"]));
});

test("TaskQueue runs jobs asynchronously to completion and records lifecycle events", async () => {
  auditLog.clearMemory();
  const queue = new TaskQueue({
    concurrency: 1,
    executors: {
      runGuardedGraph: async (task) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return {
          runId: "run_queued_done",
          status: "completed",
          currentAgent: "supervisor",
          finalResult: `Finished: ${task}`,
          error: null,
        };
      },
    },
  });

  const job = queue.enqueue({ task: "Summarize release notes", mode: "guarded_graph" });
  assert.equal(job.status, "queued");

  await new Promise((resolve) => setTimeout(resolve, 60));
  const finished = await queue.getJob(job.id);
  assert.ok(finished);
  assert.equal(finished.status, "completed");
  assert.equal(finished.final_result, "Finished: Summarize release notes");

  const events = await auditLog.list({ event_type: "queue" });
  assert.ok(events.some((ev) => ev.action === "job_enqueued"));
  assert.ok(events.some((ev) => ev.action === "job_started"));
  assert.ok(events.some((ev) => ev.action === "job_completed"));
});

test("TaskQueue reflects pending_review status and syncs completion after human resolution", async () => {
  const queue = new TaskQueue({
    executors: {
      runGuardedGraph: async () => ({
        runId: "run_hitl_job",
        status: "pending_review",
        currentAgent: "human_review",
        finalResult: "",
        error: null,
      }),
    },
  });

  const job = queue.enqueue({ task: "Execute guarded action", mode: "guarded_graph" });
  await new Promise((resolve) => setTimeout(resolve, 40));

  const paused = await queue.getJob(job.id);
  assert.ok(paused);
  assert.equal(paused.status, "pending_review");
  assert.equal(queue.getStats().pending_review, 1);

  queue.syncThreadStatus(job.thread_id, {
    status: "completed",
    current_agent: "supervisor",
    final_result: "Approved and executed.",
    error: null,
  });

  const resolved = await queue.getJob(job.id);
  assert.ok(resolved);
  assert.equal(resolved.status, "completed");
  assert.equal(resolved.final_result, "Approved and executed.");
  assert.equal(queue.getStats().pending_review, 0);
});
