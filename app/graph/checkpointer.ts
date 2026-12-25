import { MemorySaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for durable Phase 6 checkpoints.");
const runningTests = process.env.NODE_ENV === "test" || process.argv.includes("--test");
const usePostgres = Boolean(process.env.DATABASE_URL) && !runningTests;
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
