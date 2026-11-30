import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createTestDatabase } from "../src/server/database";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { ContextService } from "../src/server/context-layer/context";
import { ContextService as LegacyContext } from "../src/server/core";
import type { Actor } from "../src/shared/types";
import type { AudioTranscript } from "../src/shared/audio";

// Synthetic bytes, gated fixed responses and an in-memory database. No external calls.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-route-demo",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'routing@example.test','unused','Synthetic')",
      [owner.ownerId],
    );
    let at = new Date("2026-10-11T00:00:00Z");
    const now = () => at;
    const transcript: AudioTranscript = {
      model: "synthetic",
      segments: [
        {
          text: "合成项目：2026-10-19交付，客户名称不公开。",
          startMs: 0,
          endMs: 1000,
          speakerLabel: null,
        },
      ],
    };
    let started!: () => void, release!: (value: AudioTranscript) => void;
    const admitted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = new Promise<AudioTranscript>((resolve) => {
      release = resolve;
    });
    let asrCalls = 0,
      understandingCalls = 0;
    const provider = {
      understandingModel: "synthetic",
      async transcribe() {
        asrCalls++;
        if (asrCalls === 1) {
          started();
          return pending;
        }
        return transcript;
      },
      async understand(t: AudioTranscript) {
        understandingCalls++;
        return {
          events: [
            {
              title: "合成项目讨论",
              summary: t.segments[0].text,
              evidence: [{ segmentIndex: 0, quote: t.segments[0].text }],
              observations: [
                {
                  kind: "constraint" as const,
                  subject: "合成约束",
                  value: t.segments[0].text,
                },
              ],
            },
          ],
        };
      },
    };
    const audio = new AudioService(db, provider, { now });
    const recording = await audio.ingest(owner, {
      filename: "synthetic.wav",
      bytes: new Uint8Array([0, 1, 128, 255]),
      scope: "work",
      occurredAt: null,
      idempotencyKey: "synthetic-demo-audio",
    });
    const contexts = new ContextService(db, { now });
    const prepared = await contexts.prepare(owner, {
      scope: "work",
      task: "准备合成项目交付",
    });
    assert.equal(prepared.status, "prepared");
    if (prepared.status !== "prepared") throw Error("not prepared");
    const ref = {
      contextId: prepared.context.contextId,
      freshnessToken: prepared.context.freshnessToken,
    };
    const worker = new AudioWorker(db, provider, { now });
    const processing = worker.processNext();
    await admitted;
    const maintenance = new MaintenanceService(db);
    const ticket = await maintenance.enter(owner, {
      token: randomUUID(),
      epoch: 1,
    });
    await assert.rejects(new LegacyContext(db).dashboard(owner), {
      code: "owner_maintenance",
    });
    await assert.rejects(contexts.validate(owner, ref), {
      code: "owner_maintenance",
    });
    assert.equal(await worker.processNext(), false);
    const resumed = await maintenance.resume(owner, ticket);
    release(transcript);
    assert.equal(await processing, true);
    assert.equal(understandingCalls, 0);
    assert.equal((await contexts.validate(owner, ref)).status, "stale");
    assert.equal(
      (
        await db.query("SELECT id FROM pcl_objects WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows.length,
      0,
    );
    const settled = (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_audio_invocations WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows[0].status;
    at = new Date(at.getTime() + 600001);
    assert.equal(await worker.processNext(), true);
    assert.equal((await audio.get(owner, recording.id)).status, "completed");
    const continued = await contexts.continue(owner, ref);
    assert.equal(continued.status, "prepared");
    if (continued.status !== "prepared") throw Error("not prepared");
    assert.ok(continued.context.content.includes("2026-10-19"));
    const calls = (
      await db.query("SELECT id FROM pcl_audio_invocations WHERE owner_id=$1", [
        owner.ownerId,
      ])
    ).rows.length;
    assert.equal(calls, 3);
    console.log(
      JSON.stringify(
        {
          synthetic: true,
          externalProviderCalls: 0,
          pausedEpoch: ticket.epoch,
          resumedEpoch: resumed.writeEpoch,
          oldResultCommitted: false,
          oldContextAfterResume: "stale",
          admittedCallSettlement: settled,
          callUnitsPreserved: calls,
          freshAttemptCompleted: true,
          agentReadsCurrentDate: true,
          activeDatasetChanged: false,
          limitations: [
            "只验证 default 路由的维护栅栏，未实施恢复激活或旧数据映射。",
            "PGlite 合成验收，尚未验证 PostgreSQL 多进程和云端。",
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
  console.error(error);
  process.exitCode = 1;
});
