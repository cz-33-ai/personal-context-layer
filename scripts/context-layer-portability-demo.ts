import assert from "node:assert/strict";
import { createTestDatabase } from "../src/server/database";
import { PortabilityService } from "../src/server/context-layer/portability";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { ContextService } from "../src/server/context-layer/context";
import type { Actor } from "../src/shared/types";
import type { AudioProvider } from "../src/shared/audio";

// Synthetic bytes and fixed responses. No external calls, local recordings, keys or personal data.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-portable-demo",
      scopes: ["all"],
      operations: ["manage", "read"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'portable@example.test','unused','Synthetic')",
      [owner.ownerId],
    );
    const p: AudioProvider = {
      understandingModel: "synthetic",
      async transcribe() {
        return {
          model: "synthetic",
          segments: [
            {
              text: "合成人物甲在2026-10-16交付；客户名称不公开。",
              startMs: 0,
              endMs: 1000,
              speakerLabel: null,
            },
          ],
        };
      },
      async understand(t) {
        return {
          events: [
            {
              title: "合成讨论",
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
    const audio = new AudioService(db, p);
    const worker = new AudioWorker(db, p);
    const portability = new PortabilityService(db);
    const source = await audio.ingest(owner, {
      scope: "work",
      bytes: new Uint8Array([0, 1, 127, 128, 255]),
      filename: "synthetic.wav",
      occurredAt: null,
      idempotencyKey: "source",
    });
    assert(await worker.processNext());
    await audio.reviseTranscript(owner, source.id, {
      baseRevision: 1,
      segments: [
        {
          text: "更正：合成人物乙在2026-10-19交付；客户名称不公开。",
          startMs: 0,
          endMs: 1000,
          speakerLabel: null,
        },
      ],
      idempotencyKey: "correct",
    });
    assert(await worker.processNext());
    const bundle = await portability.export(owner);
    const run = await portability.restore(owner, bundle);
    assert.equal(run.status, "verified_isolated");
    assert.equal(run.active, false);
    assert.equal((await portability.restore(owner, bundle)).runId, run.runId);
    const ds = (
      await db.query<{ dataset_id: string }>(
        "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
        [owner.ownerId, run.runId],
      )
    ).rows[0].dataset_id;
    const recovered = (
      await db.query<{ bytes: Uint8Array }>(
        "SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, ds],
      )
    ).rows[0].bytes;
    assert.deepEqual([...recovered], [0, 1, 127, 128, 255]);
    const agent = {
      ...owner,
      clientId: "synthetic-agent-b",
      scopes: ["work"],
      operations: ["read"] as Actor["operations"],
    };
    const context = await new ContextService(db).prepare(agent, {
      scope: "work",
      task: "继续项目",
      budget: 16000,
    });
    assert(context.status === "prepared");
    assert(context.context.content.includes("2026-10-19"));
    assert(!context.context.content.includes("2026-10-16"));
    await audio.remove(owner, source.id);
    const after = await portability.inspect(owner, run.runId);
    assert.equal(after.status, "rejected");
    assert.equal(
      (
        await db.query(
          "SELECT id FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2",
          [owner.ownerId, ds],
        )
      ).rows.length,
      0,
    );
    assert.equal((await portability.restore(owner, bundle)).status, "rejected");
    console.log(
      JSON.stringify(
        {
          mode: "synthetic_portable_archive_and_isolation",
          externalProviderCalls: 0,
          format: "personal-context-layer",
          schema: 13,
          fileCount: bundle.files.length,
          archiveBytes: bundle.files.reduce(
            (n, f) => n + f.bytes.byteLength,
            0,
          ),
          restored: run,
          mediaBytesPreserved: true,
          activeDatasetChanged: false,
          oldDateExcluded: true,
          afterSourceDeletion: after.status,
          controlledCopyRemoved: true,
          limitations: [
            "隔离恢复已核验，尚未激活为活动数据集。",
            "未验证跨实例seal、独立当前生命周期ledger或云端对象存储。",
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    await db.close?.();
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Synthetic portability demo failed",
  );
  process.exitCode = 1;
});
