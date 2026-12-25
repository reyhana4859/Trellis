import { END, START, StateGraph } from "@langchain/langgraph";
import { trellisCheckpointer, graphConfig } from "./checkpointer.ts";
import { createGraphNodes, type GraphDependencies } from "./nodes.ts";
import { routeAfterSpecialist, routeAfterSupervisor } from "./routing.ts";
import { TrellisState } from "./state.ts";

export function buildTrellisGraph(dependencies: GraphDependencies = {}) {
  const nodes = createGraphNodes(dependencies);
  return new StateGraph(TrellisState)
    .addNode("supervisor", nodes.supervisor)
    .addNode("researcher", nodes.researcher)
    .addNode("coder", nodes.coder)
    .addNode("reviewer", nodes.reviewer)
    .addEdge(START, "supervisor")
    .addConditionalEdges("supervisor", routeAfterSupervisor, { researcher: "researcher", coder: "coder", reviewer: "reviewer", END })
    .addConditionalEdges("researcher", routeAfterSpecialist, { supervisor: "supervisor", END })
    .addConditionalEdges("coder", routeAfterSpecialist, { supervisor: "supervisor", END })
    .addConditionalEdges("reviewer", routeAfterSpecialist, { supervisor: "supervisor", END })
    .compile({ checkpointer: trellisCheckpointer });
}
export async function runTrellisGraph(task: string, threadId: string, dependencies: GraphDependencies = {}) {
  const graph = buildTrellisGraph(dependencies);
  const config = graphConfig(threadId);
  const result = await graph.invoke({ user_task: task, messages: [{ role: "user", content: task }] }, config);
  return { result, checkpoint: await graph.getState(config), history: graph.getStateHistory(config) };
}
