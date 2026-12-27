import assert from "node:assert/strict";
import test from "node:test";
import { runEvaluationSuite } from "../../app/evals.ts";
import { normalizeCritique } from "../../app/graph/reflection.ts";
import { computeExecutionWaves } from "../../app/graph/supervisor.ts";
import {
  calculateCostUsd,
  clearUsageTelemetry,
  getRunUsage,
  getUsageSummary,
  recordLLMUsage,
  withUsageContext,
} from "../../app/telemetry.ts";

test("telemetry tracks tokens and estimated cost per agent and isolates concurrent runs", async () => {
  clearUsageTelemetry();

  await Promise.all([
    withUsageContext({ runId: "run_alpha", agent: "researcher" }, async () => {
      await new Promise((r) => setTimeout(r, 15));
      recordLLMUsage({
        provider: "gemini",
        model: "gemini-helium",
        operation: "tool_turn",
        prompt_tokens: 1000,
        completion_tokens: 400,
        estimated: false,
        duration_ms: 120,
      });
    }),
    withUsageContext({ runId: "run_beta", agent: "coder" }, async () => {
      await new Promise((r) => setTimeout(r, 5));
      recordLLMUsage({
        provider: "gemini",
        model: "gemini-helium",
        operation: "text",
        prompt_tokens: 2000,
        completion_tokens: 1000,
        estimated: true,
        duration_ms: 250,
      });
    }),
  ]);

  const alpha = getRunUsage("run_alpha");
  const beta = getRunUsage("run_beta");
  assert.equal(alpha.total_tokens, 1400);
  assert.equal(beta.total_tokens, 3000);
  assert.equal(alpha.estimated_cost_usd, calculateCostUsd("gemini-helium", 1000, 400));
  assert.equal(beta.estimated_cost_usd, calculateCostUsd("gemini-helium", 2000, 1000));

  const summary = getUsageSummary();
  assert.equal(summary.totals.calls, 2);
  assert.equal(summary.totals.total_tokens, 4400);
  assert.equal(summary.by_agent.length, 2);
});

test("computeExecutionWaves fans out independent steps and respects dependencies and cycles", () => {
  const waves = computeExecutionWaves([
    { step_id: "s1", title: "Research", subtask: "", assigned_agent: "researcher", rationale: "", depends_on: [], status: "pending" },
    { step_id: "s2", title: "Analyze", subtask: "", assigned_agent: "coder", rationale: "", depends_on: [], status: "pending" },
    { step_id: "s3", title: "Verify", subtask: "", assigned_agent: "reviewer", rationale: "", depends_on: ["s1", "s2"], status: "pending" },
  ]);
  assert.equal(waves.length, 2);
  assert.deepEqual(waves[0].map((s) => s.step_id), ["s1", "s2"]);
  assert.deepEqual(waves[1].map((s) => s.step_id), ["s3"]);

  const cyclic = computeExecutionWaves([
    { step_id: "a", title: "A", subtask: "", assigned_agent: "researcher", rationale: "", depends_on: ["b"], status: "pending" },
    { step_id: "b", title: "B", subtask: "", assigned_agent: "coder", rationale: "", depends_on: ["a"], status: "pending" },
  ]);
  assert.equal(cyclic.flat().length, 2);
});

test("normalizeCritique applies revisions when below threshold or issues are flagged", () => {
  const accepted = normalizeCritique(
    { score: 0.92, strengths: ["Accurate math"], issues: [], revised_answer: "Better text" },
    "Draft answer",
    0.78,
  );
  assert.equal(accepted.passed, true);
  assert.equal(accepted.applied_revision, false);
  assert.equal(accepted.revised_answer, "Draft answer");

  const revised = normalizeCritique(
    { score: 0.62, strengths: ["Clear structure"], issues: ["Missed total"], revised_answer: "Corrected answer with total" },
    "Draft answer",
    0.78,
  );
  assert.equal(revised.passed, false);
  assert.equal(revised.applied_revision, true);
  assert.equal(revised.revised_answer, "Corrected answer with total");
});

test("golden evaluation harness passes all deterministic checks with 100% score", async () => {
  const report = await runEvaluationSuite();
  assert.equal(report.total_count, 6);
  assert.equal(report.passed_count, 6);
  assert.equal(report.overall_score, 100);
});
