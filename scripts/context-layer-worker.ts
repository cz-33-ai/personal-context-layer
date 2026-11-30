import { setTimeout as delay } from "node:timers/promises";
import { getDatabase } from "../src/server/database";
import { TextWorker } from "../src/server/context-layer/text-worker";
import { OpenAITextProvider } from "../src/server/context-layer/text-provider";
import { StateService } from "../src/server/context-layer/state";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { OpenAIAudioProvider } from "../src/server/context-layer/audio-provider";

async function main() {
  if (!process.env.DATABASE_URL)
    throw new Error("The standalone projection worker requires PostgreSQL.");
  const db = await getDatabase();
  const state = new StateService(db);
  let audio: AudioWorker | undefined;
  let text: TextWorker | undefined;
  try {
    if (process.env.CONTEXT_LAYER_TEXT_ENABLED === "true") {
      const provider = new OpenAITextProvider();
      provider.assertConfigured();
      text = new TextWorker(db, provider, {
        monthlyCallLimit: Number(
          process.env.CONTEXT_TEXT_MONTHLY_CALL_LIMIT ?? 600,
        ),
        maxConcurrent: Number(process.env.CONTEXT_TEXT_CONCURRENCY ?? 2),
      });
      await text.initialize();
    }
    if (process.env.CONTEXT_LAYER_AUDIO_ENABLED === "true") {
      const provider = new OpenAIAudioProvider({ allowEmptyResults: true });
      provider.assertConfigured();
      audio = new AudioWorker(db, provider, {
        monthlyCallLimit: Number(
          process.env.CONTEXT_AUDIO_MONTHLY_CALL_LIMIT ?? 600,
        ),
        maxConcurrent: Number(process.env.CONTEXT_AUDIO_CONCURRENCY ?? 2),
      });
      await audio.initialize();
    }
  } catch (error) {
    await db.close?.();
    throw error;
  }
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  console.log(
    `Personal Context worker started (State${text ? ", text" : ""}${audio ? ", audio" : ""}).`,
  );
  try {
    while (!stopping) {
      try {
        const projected = await state.processPending();
        const textProcessed =
          !stopping && text ? await text.processNext() : false;
        const processed =
          !stopping && audio ? await audio.processNext() : false;
        if (!projected && !processed && !textProcessed) await delay(1500);
      } catch {
        console.error("Context queue unavailable; retrying.");
        await delay(5000);
      }
    }
  } finally {
    await db.close?.();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

main().catch(() => {
  console.error(
    "Personal Context worker could not start. Check database and model configuration.",
  );
  process.exitCode = 1;
});
