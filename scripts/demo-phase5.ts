import { randomUUID } from "node:crypto";
import { buildTrellisGraph } from "../app/graph/workflow.ts";
import { PostgresChromaMemory } from "../app/graph/long-term-memory.ts";

const memory = new PostgresChromaMemory();

try {
  await memory.migrate();

  const firstGraph = buildTrellisGraph({
    memory,
    plan: async () => ({
      plan_summary: "Store a durable project fact",
      steps: [{
        step_id: "produce",
        title: "Record project fact",
        subtask: "Establish that Trellis uses LangGraph for orchestration.",
        assigned_agent: "researcher",
        rationale: "Test persistent long-term memory",
        depends_on: [],
      }],
    }),
    runSpecialist: async () => ({
      status: "completed",
      output: "Trellis uses LangGraph for agent orchestration.",
      summary: "Confirmed orchestration framework.",
      data: { framework: "LangGraph" },
    }),
    synthesize: async () => "Trellis uses LangGraph for agent orchestration.",
    extractFacts: async () => [{
      entity: "Trellis",
      entity_type: "software_project",
      content: "Trellis uses LangGraph for agent orchestration.",
      confidence: 0.99,
      key: "orchestration_framework",
    }],
  });

  const first = await firstGraph.invoke(
    { user_task: "Identify and record the orchestration framework." },
    { configurable: { thread_id: randomUUID() } },
  );

  const secondGraph = buildTrellisGraph({
    memory,
    plan: async () => ({
      plan_summary: "Recall the stored framework",
      steps: [{
        step_id: "recall",
        title: "Recall framework",
        subtask: "Use previously stored project knowledge.",
        assigned_agent: "coder",
        rationale: "Test cross-run retrieval",
        depends_on: [],
      }],
    }),
    runSpecialist: async (_agent, _task, context) => {
      const recalled = context?.includes(
        "Trellis uses LangGraph for agent orchestration.",
      ) ?? false;

      return {
        status: recalled ? "completed" : "failed",
        output: recalled
          ? "Previous run established that Trellis uses LangGraph."
          : "No prior fact retrieved.",
        summary: "Persistent memory verification",
        data: { recalled },
      };
    },
    synthesize: async (_task, results) => results[0]?.output ?? "",
    extractFacts: async () => [],
  });

  const second = await secondGraph.invoke(
    { user_task: "Which framework does Trellis use?" },
    { configurable: { thread_id: randomUUID() } },
  );

  const facts = await memory.inspect();

  console.log(JSON.stringify({
    run1_status: first.status,
    run2_status: second.status,
    retrieved_memories: second.retrieved_memories,
    postgres_fact_count: facts.length,
    persistent_recall_verified:
      second.status === "completed" &&
      second.retrieved_memories.some(
        item => item.content.includes("LangGraph"),
      ),
  }, null, 2));

  if (
    first.status !== "completed" ||
    second.status !== "completed" ||
    !second.retrieved_memories.some(
      item => item.content.includes("LangGraph"),
    )
  ) {
    process.exitCode = 1;
  }
} finally {
  await memory.close();
}
