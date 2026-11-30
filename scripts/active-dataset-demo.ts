import assert from "node:assert/strict";
import { createTestDatabase } from "../src/server/database";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { PortabilityService } from "../src/server/context-layer/portability";
import type { Actor } from "../src/shared/types";
import type { AudioProvider } from "../src/shared/audio";

// In-memory synthetic native route fixture. This is NOT a dataset activation API.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-active-route",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const now = () => new Date("2026-10-12T00:00:00Z");
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'active-route@example.test','unused','合成用户')",
      [owner.ownerId],
    );
    await new MemoryService(db).ingestCapture(owner, {
      scope: "work",
      streamId: "default-source",
      sequence: 0,
      text: "默认数据集中的合成原文",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: "default-source",
    });
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'native-synthetic')",
      [owner.ownerId],
    );
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl',active_dataset_id='native-synthetic',write_epoch=write_epoch+1 WHERE owner_id=$1",
      [owner.ownerId],
    );
    let syntheticCalls = 0;
    const before = "合成项目由甲负责，十六日交付。",
      after = "合成更正：项目由乙负责，十九日交付。";
    const provider: AudioProvider = {
      understandingModel: "synthetic-fixture",
      async transcribe() {
        syntheticCalls++;
        return {
          model: "synthetic-fixture",
          segments: [
            { text: before, startMs: 0, endMs: 1000, speakerLabel: null },
          ],
        };
      },
      async understand(t) {
        syntheticCalls++;
        return {
          events: [
            {
              title: "合成项目讨论",
              summary: t.segments[0].text,
              evidence: [{ segmentIndex: 0, quote: t.segments[0].text }],
              observations: [
                {
                  kind: "constraint",
                  subject: "合成项目",
                  value: t.segments[0].text,
                },
              ],
            },
          ],
        };
      },
    };
    const audio = new AudioService(db, provider, { now }),
      worker = new AudioWorker(db, provider, { now }),
      contexts = new ContextService(db, { now });
    const source = await audio.ingest(owner, {
      scope: "work",
      filename: "synthetic.wav",
      bytes: new Uint8Array([1, 2, 3]),
      occurredAt: null,
      idempotencyKey: "native-audio",
    });
    await worker.processNext();
    const agent = (clientId: string): Actor => ({
      ...owner,
      scopes: ["work"],
      operations: ["read"],
      clientId,
    });
    const first = await contexts.prepare(agent("synthetic-agent-a"), {
      scope: "work",
      task: "准备合成项目交付",
      budget: 16000,
    });
    assert.equal(first.status, "prepared");
    if (first.status !== "prepared")
      throw new Error("Synthetic fixture not prepared");
    const ref = {
      contextId: first.context.contextId,
      freshnessToken: first.context.freshnessToken,
    };
    await audio.reviseTranscript(owner, source.id, {
      baseRevision: 1,
      segments: [{ text: after, startMs: 0, endMs: 1000, speakerLabel: null }],
      idempotencyKey: "native-correction",
    });
    const old = await contexts.validate(agent("synthetic-agent-b"), ref);
    assert.equal(old.status, "stale");
    const immediate = await contexts.continue(agent("synthetic-agent-b"), ref);
    assert(!JSON.stringify(immediate).includes(before));
    await worker.processNext();
    const latest = await contexts.continue(agent("synthetic-agent-b"), ref);
    assert.equal(latest.status, "prepared");
    assert(JSON.stringify(latest).includes(after));
    assert(!JSON.stringify(latest).includes(before));
    const portable = new PortabilityService(db, { now });
    const bundle = await portable.export(owner),
      restored = await portable.restore(owner, bundle);
    assert.equal(restored.active, false);
    assert.equal(
      (await portable.cancel(owner, restored.runId)).status,
      "cancelled",
    );
    const defaultRows = (
      await db.query<{ data: { text: string } }>(
        "SELECT data FROM pcl_captures WHERE owner_id=$1 AND dataset_id='default'",
        [owner.ownerId],
      )
    ).rows;
    assert.deepEqual(
      defaultRows.map((r) => r.data.text),
      ["默认数据集中的合成原文"],
    );
    console.log(
      JSON.stringify(
        {
          mode: "synthetic_native_dataset",
          database: "in_memory",
          routeSelection: "SQL fixture only; no activation API",
          externalCalls: 0,
          syntheticProviderCalls: syntheticCalls,
          oldContext: old.status,
          oldJudgmentImmediatelyExcluded: true,
          secondAgentLatestConstraint: after,
          defaultUnchanged: true,
          audioHistoryVersions: (await audio.history(owner, source.id)).length,
          exportFiles: bundle.files.length,
          restore: {
            status: restored.status,
            active: restored.active,
            cancelled: true,
          },
          publicMcpCutover: false,
        },
        null,
        2,
      ),
    );
  } finally {
    await db.close?.();
  }
}
main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Synthetic demo failed",
  );
  process.exitCode = 1;
});
