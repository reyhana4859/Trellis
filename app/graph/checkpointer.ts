import { MemorySaver } from "@langchain/langgraph";
export const trellisCheckpointer = new MemorySaver();
export function graphConfig(threadId: string) {
  if (!threadId.trim()) throw new Error("A non-empty threadId is required for checkpointing.");
  return { configurable: { thread_id: threadId } };
}
