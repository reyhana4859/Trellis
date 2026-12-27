import "dotenv/config";
import { getLongTermMemory } from "../app/graph/long-term-memory.ts";
const store = getLongTermMemory();
try {
  const command = process.argv[2] || "inspect";
  if (command === "inspect") {
    const rows = await store.inspect(Number(process.argv[3] || 50));
    console.log(JSON.stringify(rows, null, 2));
  } else if (command === "clear") {
    if (process.env.CONFIRM_CLEAR_MEMORY !== "yes") {
      throw new Error("Set CONFIRM_CLEAR_MEMORY=yes to confirm destructive memory clearing.");
    }
    await store.clear();
    console.log("Long-term memory cleared.");
  } else {
    throw new Error("Usage: npm run memory:inspect [limit] | npm run memory:clear (with CONFIRM_CLEAR_MEMORY=yes)");
  }
} finally { await store.close(); }
