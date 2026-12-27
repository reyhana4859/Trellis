import { randomUUID } from "node:crypto";
import { Command, END, START, StateGraph } from "@langchain/langgraph";
import { trellisCheckpointer, graphConfig, initializeCheckpointer } from "./checkpointer.ts";
import { createGraphNodes, type GraphDependencies } from "./nodes.ts";
import { createMemoryNodes } from "./memory-nodes.ts";
import { createActionNodes, type ActionNodeDependencies } from "./action-nodes.ts";
import { routeAfterActionExecution, routeAfterHumanReview, routeAfterRiskGate, routeAfterSpecialist, routeAfterSupervisor } from "./routing.ts";
import { TrellisState } from "./state.ts";
import type { LongTermMemory } from "./long-term-memory.ts";
import type { FactExtractor } from "./memory-nodes.ts";

export interface Phase5Dependencies extends GraphDependencies, ActionNodeDependencies {
  memory?: LongTermMemory;
  extractFacts?: FactExtractor;
  checkpointer?: typeof trellisCheckpointer;
}
export function buildTrellisGraph(dependencies: Phase5Dependencies = {}) {
  const nodes = createGraphNodes(dependencies);
  const memory = createMemoryNodes({ store: dependencies.memory, extractFacts: dependencies.extractFacts });
  const actions = createActionNodes(dependencies);
  return new StateGraph(TrellisState)
    .addNode("memory_retrieve", memory.memoryRetrieve)
    .addNode("supervisor", nodes.supervisor)
    .addNode("researcher", nodes.researcher)
    .addNode("coder", nodes.coder)
    .addNode("reviewer", nodes.reviewer)
    .addNode("risk_gate", actions.riskGate)
    .addNode("human_review", actions.humanReview)
    .addNode("execute_action", actions.executeAction)
    .addNode("memory_write", memory.memoryWrite)
    .addEdge(START, "memory_retrieve")
    .addEdge("memory_retrieve", "supervisor")
    .addConditionalEdges("supervisor", routeAfterSupervisor, { researcher: "researcher", coder: "coder", reviewer: "reviewer", END: "memory_write" })
    .addConditionalEdges("researcher", routeAfterSpecialist, { supervisor: "supervisor", risk_gate: "risk_gate", END: "memory_write" })
    .addConditionalEdges("coder", routeAfterSpecialist, { supervisor: "supervisor", risk_gate: "risk_gate", END: "memory_write" })
    .addConditionalEdges("reviewer", routeAfterSpecialist, { supervisor: "supervisor", risk_gate: "risk_gate", END: "memory_write" })
    .addConditionalEdges("risk_gate", routeAfterRiskGate, { human_review: "human_review", execute_action: "execute_action", supervisor: "supervisor" })
    .addConditionalEdges("human_review", routeAfterHumanReview, { execute_action: "execute_action", supervisor: "supervisor", END: "memory_write" })
    .addConditionalEdges("execute_action", routeAfterActionExecution, { risk_gate: "risk_gate", supervisor: "supervisor" })
    .addEdge("memory_write", END)
    .compile({ checkpointer: dependencies.checkpointer ?? trellisCheckpointer });
}
export async function runTrellisGraph(task: string, threadId: string, dependencies: Phase5Dependencies = {}) {
  if (!dependencies.checkpointer) await initializeCheckpointer();
  const graph = buildTrellisGraph(dependencies);
  const config = graphConfig(threadId);
  const result = await graph.invoke({ user_task: task, run_id: randomUUID(), messages: [{ role: "user", content: task }] }, config);
  return { result, checkpoint: await graph.getState(config), history: graph.getStateHistory(config) };
}
export async function resumeTrellisGraph(threadId: string, response: { decision: "approve" | "reject" | "guidance"; feedback?: string }, dependencies: Phase5Dependencies = {}) {
  if (!dependencies.checkpointer) await initializeCheckpointer();
  const graph = buildTrellisGraph(dependencies);
  const config = graphConfig(threadId);
  const result = await graph.invoke(new Command({ resume: response }), config);
  return { result, checkpoint: await graph.getState(config) };
}
