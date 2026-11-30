import { setTimeout as delay } from "node:timers/promises";
import { getDatabase } from "../src/server/database";
import { getExtractionMode } from "../src/server/extraction";
import { processNextJob } from "../src/server/worker";

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error(
      "Standalone worker requires DATABASE_URL. Local embedded mode processes jobs in the Web service.",
    );
  }
  const db = await getDatabase();
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  console.log(`Context worker started (${getExtractionMode()} mode).`);
  try {
    while (!stopping) {
      try {
        if (!(await processNextJob(db))) await delay(1500);
      } catch {
        // Keep private source content, database URLs, and upstream error bodies out of logs.
        console.error("Worker queue unavailable; retrying.");
        await delay(5000);
      }
    }
  } finally {
    await db.close?.();
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}

main().catch(() => {
  console.error(
    "Context worker could not start. Check DATABASE_URL and service configuration.",
  );
  process.exitCode = 1;
});
