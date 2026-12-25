import { MemorySaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
const usePostgres = Boolean(process.env.DATABASE_URL) && process.env.NODE_ENV !== "test";
const pool = usePostgres ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
export const trellisCheckpointer = pool ? new PostgresSaver(pool) : new MemorySaver();
let setupPromise: Promise<void> | null = null;
export async function initializeCheckpointer() {
  if (trellisCheckpointer instanceof PostgresSaver) {
    setupPromise ??= trellisCheckpointer.setup();
    await setupPromise;
  }
}
export function graphConfig(threadId: string) {
  if (!threadId.trim()) throw new Error("A non-empty threadId is required for checkpointing.");
  return { configurable: { thread_id: threadId } };
}
