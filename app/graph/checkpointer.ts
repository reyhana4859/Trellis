import { MemorySaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import { logger } from "../logger.ts";
const runningTests = process.env.NODE_ENV === "test" || process.argv.includes("--test");
const usePostgres = Boolean(process.env.DATABASE_URL) && !runningTests;
let pool: pg.Pool | null = null;
if (usePostgres) {
  try {
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  } catch (error) {
    logger.warn("checkpointer", "Postgres pool creation failed; using in-memory checkpointer", { error: String(error) });
    pool = null;
  }
} else if (!runningTests) {
  logger.warn("checkpointer", "DATABASE_URL not set; using in-memory MemorySaver checkpointer");
}
export let trellisCheckpointer: MemorySaver | PostgresSaver = pool ? new PostgresSaver(pool) : new MemorySaver();
let setupPromise: Promise<void> | null = null;
export async function initializeCheckpointer() {
  if (trellisCheckpointer instanceof PostgresSaver) {
    try {
      setupPromise ??= trellisCheckpointer.setup();
      await setupPromise;
    } catch (error) {
      logger.warn("checkpointer", "Postgres checkpointer unavailable; falling back to MemorySaver", { error: String(error) });
      trellisCheckpointer = new MemorySaver();
      setupPromise = null;
    }
  }
}
export function graphConfig(threadId: string) {
  if (!threadId.trim()) throw new Error("A non-empty threadId is required for checkpointing.");
  return { configurable: { thread_id: threadId } };
}
