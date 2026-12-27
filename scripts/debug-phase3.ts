import { runTrellisGraph } from "../app/graph/workflow.ts";

const task = process.argv.slice(2).join(" ").trim() || "Research the trade-offs of using a typed shared state in a multi-agent workflow.";
const threadId = `debug-${Date.now()}`;
const { result, checkpoint, history } = await runTrellisGraph(task, threadId);
console.log("\n=== GRAPH RESULT ===");
console.log(JSON.stringify(result, null, 2));
console.log("\n=== CURRENT CHECKPOINT ===");
console.log(JSON.stringify(checkpoint, null, 2));
console.log("\n=== CHECKPOINT HISTORY ===");
for await (const snapshot of history) console.log(JSON.stringify(snapshot.values, null, 2));
