import test from "node:test";
import assert from "node:assert/strict";
import { buildShortTermContext } from "../../app/graph/memory.ts";

test("context keeps recent messages and bounds prompt size without mutating full data", () => {
  const messages = Array.from({ length: 12 }, (_, index) => ({
    role: "user" as const,
    content: index === 0 ? "VERY_OLD_MESSAGE" : `message-${index}`,
  }));
  const fullData = { payload: "x".repeat(8_000) };
  const context = buildShortTermContext({
    userTask: "Use only the required dependency output.",
    step: { step_id: "s2", title: "Consume", subtask: "Use prior data", assigned_agent: "coder", rationale: "test", depends_on: ["s1"], status: "pending" },
    messages,
    dependencies: [{ agent: "researcher", step_id: "s1", summary: "Large result", data: fullData, status: "completed", output: "full output", duration_ms: 1 }],
  });
  assert.ok(context.length <= 12_000);
  assert.match(context, /message-11/);
  assert.doesNotMatch(context, /VERY_OLD_MESSAGE/);
  assert.equal(fullData.payload.length, 8_000);
});
