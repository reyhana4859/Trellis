import { randomUUID } from "node:crypto";
import { END, START, StateGraph } from "@langchain/langgraph";
import { trellisCheckpointer, graphConfig } from "./checkpointer.ts";
import { createGraphNodes, type GraphDependencies } from "./nodes.ts";
import { createMemoryNodes } from "./memory-nodes.ts";
import { routeAfterSpecialist, routeAfterSupervisor } from "./routing.ts";
import { TrellisState } from "./state.ts";
import type { LongTermMemory } from "./long-term-memory.ts";
import type { FactExtractor } from "./memory-nodes.ts";

export interface Phase5Dependencies extends GraphDependencies {
  memory?: LongTermMemory;
  extractFacts?: FactExtractor;
}
export function buildTrellisGraph(dependencies: Phase5Dependencies = {}) {
  const nodes = createGraphNodes(dependencies);
  const memory = createMemoryNodes({ store: dependencies.memory, extractFacts: dependencies.extractFacts });
  return new StateGraph(TrellisState)
    .addNode("memory_retrieve", memory.memoryRetrieve)
    .addNode("supervisor", nodes.supervisor)
    .addNode("researcher", nodes.researcher)
    .addNode("coder", nodes.coder)
    .addNode("reviewer", nodes.reviewer)
    .addNode("memory_write", memory.memoryWrite)
    .addEdge(START, "memory_retrieve")
    .addEdge("memory_retrieve", "supervisor")
    .addConditionalEdges("supervisor", routeAfterSupervisor, { researcher: "researcher", coder: "coder", reviewer: "reviewer", END: "memory_write" })
    .addConditionalEdges("researcher", routeAfterSpecialist, { supervisor: "supervisor", END: "memory_write" })
    .addConditionalEdges("coder", routeAfterSpecialist, { supervisor: "supervisor", END: "memory_write" })
    .addConditionalEdges("reviewer", routeAfterSpecialist, { supervisor: "supervisor", END: "memory_write" })
    .addEdge("memory_write", END)
    .compile({ checkpointer: trellisCheckpointer });
}
export async function runTrellisGraph(task: string, threadId: string, dependencies: Phase5Dependencies = {}) {
  const graph = buildTrellisGraph(dependencies);
  const config = graphConfig(threadId);
  const result = await graph.invoke({ user_task: task, run_id: randomUUID(), messages: [{ role: "user", content: task }] }, config);
  return { result, checkpoint: await graph.getState(config), history: graph.getStateHistory(config) };
}
