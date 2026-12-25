import { buildTrellisGraph } from "../app/graph/workflow.ts";
import type { LongTermMemory, ProposedFact, RetrievedMemory } from "../app/graph/long-term-memory.ts";

class DemoMemory implements LongTermMemory {
  facts: RetrievedMemory[] = [];
  async startRun() {}
  async retrieve() { return [...this.facts]; }
  async write(runId: string, facts: ProposedFact[]) {
    for (const fact of facts) this.facts.push({
      fact_id: `fact-${this.facts.length + 1}`, entity: fact.entity, entity_type: fact.entity_type,
      content: fact.content, confidence: fact.confidence, source_run_id: runId,
    });
    return facts.length;
  }
  async finishRun() {}
  async inspect() { return this.facts; }
  async clear() { this.facts = []; }
}
const memory = new DemoMemory();
const firstGraph = buildTrellisGraph({
  memory,
  plan: async () => ({ plan_summary: "Create durable fact", steps: [
    { step_id: "produce", title: "Record project fact", subtask: "Establish that Trellis uses LangGraph for orchestration.", assigned_agent: "researcher", rationale: "Demo durable knowledge", depends_on: [] },
  ] }),
  runSpecialist: async () => ({ status: "completed", output: "Trellis uses LangGraph for agent orchestration.", summary: "Confirmed Trellis orchestration framework.", data: { framework: "LangGraph" } }),
  synthesize: async () => "Trellis uses LangGraph for agent orchestration.",
  extractFacts: async () => [{ entity: "Trellis", entity_type: "software_project", content: "Trellis uses LangGraph for agent orchestration.", confidence: 0.99, key: "orchestration_framework" }],
});
const first = await firstGraph.invoke({ user_task: "Identify and record the orchestration framework." }, { configurable: { thread_id: "phase5-demo-run-1" } });
const secondGraph = buildTrellisGraph({
  memory,
  plan: async () => ({ plan_summary: "Use recalled fact", steps: [
    { step_id: "recall", title: "Recall framework", subtask: "Use the previously stored framework fact to answer.", assigned_agent: "coder", rationale: "Demonstrate cross-run recall", depends_on: [] },
  ] }),
  runSpecialist: async (_agent, task, context) => {
    const recalled = context?.includes("Trellis uses LangGraph for agent orchestration.") ?? false;
    return { status: recalled ? "completed" : "failed", output: recalled ? "Previous run established that Trellis uses LangGraph." : "No prior fact retrieved.", summary: "Cross-run memory check", data: { recalled } };
  },
  synthesize: async (_task, results) => results[0]?.output ?? "",
  extractFacts: async () => [],
});
const second = await secondGraph.invoke({ user_task: "Which framework does Trellis use?" }, { configurable: { thread_id: "phase5-demo-run-2" } });
console.log(JSON.stringify({
  run1: { status: first.status, final_answer: first.final_answer },
  run2: { status: second.status, retrieved_memories: second.retrieved_memories, final_answer: second.final_answer },
}, null, 2));
if (first.status !== "completed" || second.status !== "completed" || !second.retrieved_memories.some(item => item.content.includes("LangGraph"))) process.exitCode = 1;
