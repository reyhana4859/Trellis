import test from "node:test";
import assert from "node:assert/strict";
import { buildTrellisGraph } from "../../app/graph/workflow.ts";

test("routes through planned specialists and accumulates results and decisions", async () => {
  const graph = buildTrellisGraph({
    plan: async () => ({ plan_summary: "research then review", steps: [
      { step_id: "s1", title: "Research", subtask: "Find facts", assigned_agent: "researcher", rationale: "facts", depends_on: [] },
      { step_id: "s2", title: "Review", subtask: "Check facts", assigned_agent: "reviewer", rationale: "verify", depends_on: ["s1"] },
    ] }),
    runSpecialist: async (agent, task, context) => ({ status: "completed", output: `${agent} result${context ? " with context" : ""}`, duration_ms: 1 }),
    synthesize: async (_task, results) => results.map(result => result.output).join(" | "),
  });
  const result = await graph.invoke({ user_task: "Test graph" }, { configurable: { thread_id: "routing-test" } });
  assert.equal(result.status, "completed");
  assert.deepEqual(Object.keys(result.results), ["s1", "s2"]);
  assert.match(result.results.s2.output, /with context/);
  assert.ok(result.decisions.length >= 4);
  assert.match(result.final_answer, /researcher result/);
});

test("stops on unknown specialist instead of silently rerouting", async () => {
  const graph = buildTrellisGraph({ plan: async () => ({ plan_summary: "bad plan", steps: [
    { step_id: "s1", title: "Bad", subtask: "Do it", assigned_agent: "unknown", rationale: "bad", depends_on: [] },
  ] }) });
  const result = await graph.invoke({ user_task: "Test invalid route" }, { configurable: { thread_id: "unknown-agent-test" } });
  assert.equal(result.status, "failed");
  assert.match(result.errors.join(" "), /Unknown specialist/);
});

test("terminates after a failed specialist step", async () => {
  const graph = buildTrellisGraph({
    plan: async () => ({ plan_summary: "one step", steps: [
      { step_id: "s1", title: "Fail", subtask: "Fail", assigned_agent: "coder", rationale: "test", depends_on: [] },
    ] }),
    runSpecialist: async () => ({ status: "failed", output: "", error: "mock failure" }),
  });
  const result = await graph.invoke({ user_task: "Test failure" }, { configurable: { thread_id: "failed-step-test" } });
  assert.equal(result.status, "failed");
  assert.match(result.errors.join(" "), /mock failure/);
  assert.equal(result.plan[0].status, "failed");
});
