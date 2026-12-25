import test from "node:test";
import assert from "node:assert/strict";
import { buildTrellisGraph } from "../../app/graph/workflow.ts";

const twoStepPlan = () => ({ plan_summary: "research then code", steps: [
  { step_id: "s1", title: "Research", subtask: "Find the required value", assigned_agent: "researcher" as const, rationale: "produce source data", depends_on: [] },
  { step_id: "s2", title: "Use value", subtask: "Use the research value", assigned_agent: "coder" as const, rationale: "consume source data", depends_on: ["s1"] },
] });

test("routes through planned specialists and accumulates structured results and decisions", async () => {
  const graph = buildTrellisGraph({
    plan: async () => ({ plan_summary: "research then review", steps: [
      { step_id: "s1", title: "Research", subtask: "Find facts", assigned_agent: "researcher", rationale: "facts", depends_on: [] },
      { step_id: "s2", title: "Review", subtask: "Check facts", assigned_agent: "reviewer", rationale: "verify", depends_on: ["s1"] },
    ] }),
    runSpecialist: async (agent, _task, context) => ({ status: "completed", output: `${agent} result${context ? " with context" : ""}`, summary: `${agent} summary`, data: { source: agent }, duration_ms: 1 }),
    synthesize: async (_task, results) => results.map(result => result.output).join(" | "),
  });
  const result = await graph.invoke({ user_task: "Test graph" }, { configurable: { thread_id: "phase4-routing-test" } });
  assert.equal(result.status, "completed");
  assert.deepEqual(result.results.map(item => item.step_id), ["s1", "s2"]);
  assert.equal(result.results[0].data && (result.results[0].data as { source: string }).source, "researcher");
  assert.match(result.results[1].output, /with context/);
  assert.ok(result.decisions.length >= 4);
  assert.match(result.final_answer, /researcher result/);
});

test("later agent prompt contains the earlier agent's specific output", async () => {
  const prompts: Array<{ agent: string; task: string; context?: string }> = [];
  const graph = buildTrellisGraph({
    plan: async () => twoStepPlan(),
    runSpecialist: async (agent, task, context) => {
      prompts.push({ agent, task, context });
      if (agent === "researcher") return { status: "completed", output: "The verified launch code is ORBIT-731.", summary: "Launch code verified.", data: { launchCode: "ORBIT-731" } };
      assert.match(context ?? "", /ORBIT-731/);
      assert.match(task, /ORBIT-731/);
      return { status: "completed", output: "Used launch code ORBIT-731.", data: { used: "ORBIT-731" } };
    },
    synthesize: async (_task, results) => results.map(result => result.output).join("\n"),
  });
  const result = await graph.invoke({ user_task: "Find and use the launch code" }, { configurable: { thread_id: "phase4-value-handoff" } });
  assert.equal(result.status, "completed");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].context ?? "", /ORBIT-731/);
  assert.deepEqual(result.results.map(item => item.step_id), ["s1", "s2"]);
});

test("results from multiple agents are all preserved in append order", async () => {
  const graph = buildTrellisGraph({
    plan: async () => twoStepPlan(),
    runSpecialist: async agent => ({ status: "completed", output: `${agent} output`, data: { agent } }),
    synthesize: async (_task, results) => String(results.length),
  });
  const result = await graph.invoke({ user_task: "Keep both results" }, { configurable: { thread_id: "phase4-append-test" } });
  assert.deepEqual(result.results.map(item => item.agent), ["researcher", "coder"]);
  assert.equal(result.results.length, 2);
});

test("missing dependency is recorded as a clean failure without calling the specialist", async () => {
  let specialistCalls = 0;
  const graph = buildTrellisGraph({
    plan: async () => ({ plan_summary: "missing dependency", steps: [
      { step_id: "s2", title: "Dependent", subtask: "Use missing result", assigned_agent: "coder", rationale: "test", depends_on: ["not-produced"] },
    ] }),
    runSpecialist: async () => { specialistCalls += 1; return { status: "completed", output: "should not run" }; },
  });
  const result = await graph.invoke({ user_task: "Test missing dependency" }, { configurable: { thread_id: "phase4-missing-dependency" } });
  assert.equal(result.status, "failed");
  assert.equal(specialistCalls, 0);
  assert.match(result.errors.join(" "), /not-produced/);
  assert.equal(result.results[0].status, "failed");
});

test("separate runs do not share short-term memory", async () => {
  const graph = buildTrellisGraph({
    plan: async () => ({ plan_summary: "single step", steps: [
      { step_id: "s1", title: "Capture", subtask: "Capture run input", assigned_agent: "researcher", rationale: "test isolation", depends_on: [] },
    ] }),
    runSpecialist: async (_agent, task, context) => ({ status: "completed", output: task, summary: context ?? "", data: { context: context ?? "" } }),
    synthesize: async (_task, results) => results[0]?.output ?? "",
  });
  const first = await graph.invoke({ user_task: "PRIVATE_RUN_ALPHA" }, { configurable: { thread_id: "isolated-run-alpha" } });
  const second = await graph.invoke({ user_task: "PRIVATE_RUN_BETA" }, { configurable: { thread_id: "isolated-run-beta" } });
  assert.match(first.results.map(item => item.output).join(" "), /PRIVATE_RUN_ALPHA/);
  assert.doesNotMatch(second.results.map(item => item.output).join(" "), /PRIVATE_RUN_ALPHA/);
  assert.match(second.results.map(item => item.output).join(" "), /PRIVATE_RUN_BETA/);
  assert.equal(second.results.length, 1);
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
