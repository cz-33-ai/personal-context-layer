import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { AudioService } from "../src/server/context-layer/audio";
import type { Actor } from "../src/shared/types";

let db: Database;
let owner: Actor;
let memory: MemoryService;
let state: StateService;
let audio: AudioService;
const scope = "project:synthetic-isolation";
// Dependency order; deferred audio links are copied after both targets.
const tables = [
  "pcl_heads",
  "pcl_captures",
  "pcl_capture_versions",
  "pcl_objects",
  "pcl_object_versions",
  "pcl_commits",
  "pcl_idempotency",
  "pcl_jobs",
  "pcl_state",
  "pcl_tombstones",
  "pcl_audio",
  "pcl_audio_versions",
  "pcl_audio_capture_links",
  "pcl_audio_memory_links",
  "pcl_audio_edits",
];
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
    [id, `${id}@example.test`],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  memory = new MemoryService(db);
  state = new StateService(db);
  audio = new AudioService(db, {
    understandingModel: "synthetic",
    async transcribe() {
      return {
        model: "synthetic",
        segments: [
          {
            text: "默认数据集的录音",
            startMs: 0,
            endMs: 1000,
            speakerLabel: null,
          },
        ],
      };
    },
    async understand() {
      return {
        events: [
          {
            title: "合成",
            summary: "默认录音",
            evidence: [{ segmentIndex: 0, quote: "默认数据集的录音" }],
            observations: [
              { kind: "open_loop", subject: "合成项目", value: "默认事项" },
            ],
          },
        ],
      };
    },
  });
});
async function cloneDefault() {
  await db.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'checking')",
      [owner.ownerId],
    );
    for (const table of tables)
      await tx.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('dataset_id','checking'))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id='default'`,
        [owner.ownerId],
      );
  });
}
async function count(table: string, dataset: string) {
  return (
    await db.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM ${table} WHERE owner_id=$1 AND dataset_id=$2`,
      [owner.ownerId, dataset],
    )
  ).rows[0].n;
}

describe("owner and dataset boundary", () => {
  it("isolates all repositories, media versions, keys, jobs, caches and deletion under identical IDs", async () => {
    const input = {
      bytes: new Uint8Array([1, 2]),
      filename: "synthetic.wav",
      scope,
      occurredAt: null,
      idempotencyKey: "same-audio-key",
    };
    const job = await audio.ingest(owner, input);
    await audio.process(owner, job.id);
    await audio.reviseTranscript(owner, job.id, {
      baseRevision: 1,
      segments: [
        {
          text: "默认数据集的录音",
          startMs: 0,
          endMs: 1000,
          speakerLabel: null,
        },
      ],
      idempotencyKey: "same-edit-key",
    });
    await state.getState(owner, scope);
    await cloneDefault();
    // Same owner, stream sequence, Memory IDs, audio IDs and every idempotency key are present twice.
    for (const table of tables)
      expect(await count(table, "checking")).toBe(
        await count(table, "default"),
      );
    await db.query(
      "UPDATE pcl_audio SET status='failed',error_code='isolated_fixture' WHERE owner_id=$1 AND dataset_id='checking'",
      [owner.ownerId],
    );
    await db.query(
      "UPDATE pcl_objects SET payload=jsonb_set(payload,'{value}','\"隔离数据不应出现\"') WHERE owner_id=$1 AND dataset_id='checking' AND payload->>'kind'='future_item'",
      [owner.ownerId],
    );
    expect((await audio.get(owner, job.id)).errorCode).toBeNull();
    expect((await audio.ingest(owner, input)).id).toBe(job.id);
    const context = await state.getContext(owner, {
      scope,
      task: "继续",
      budget: 12000,
    });
    expect(context.content).not.toContain("隔离数据");
    await state.processPending(owner.ownerId);
    expect(
      (
        await db.query<{ status: string }>(
          "SELECT status FROM pcl_jobs WHERE owner_id=$1 AND dataset_id='checking'",
          [owner.ownerId],
        )
      ).rows.every((row) => row.status === "queued"),
    ).toBe(true);
    const before = new Map(
      await Promise.all(
        tables.map(
          async (table) => [table, await count(table, "checking")] as const,
        ),
      ),
    );
    await audio.remove(owner, job.id);
    for (const table of tables)
      expect(await count(table, "checking")).toBe(before.get(table));
    expect(await count("pcl_audio", "default")).toBe(0);
    expect(await count("pcl_audio", "checking")).toBe(1);
  });

  it("allows same logical identifiers in isolation, but rejects cross-dataset version references", async () => {
    const cap = await memory.ingestCapture(owner, {
      streamId: "same-stream",
      sequence: 0,
      scope,
      text: "合成来源",
      occurredAt: null,
      speaker: "user",
      idempotencyKey: "same-key",
    });
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'checking')",
      [owner.ownerId],
    );
    await expect(
      db.query(
        "INSERT INTO pcl_capture_versions(owner_id,dataset_id,capture_id,revision,data) VALUES($1,'checking',$2,1,'{}')",
        [owner.ownerId, cap.entityId],
      ),
    ).rejects.toThrow();
    await db.query(
      "INSERT INTO pcl_captures(owner_id,dataset_id,id,stream_id,sequence,scope,revision,data) VALUES($1,'checking',$2,'same-stream',0,$3,1,'{}')",
      [owner.ownerId, cap.entityId, scope],
    );
    await db.query(
      "INSERT INTO pcl_capture_versions(owner_id,dataset_id,capture_id,revision,data) VALUES($1,'checking',$2,1,'{}')",
      [owner.ownerId, cap.entityId],
    );
    expect((await memory.getCapture(owner, cap.entityId)).data.text).toBe(
      "合成来源",
    );
    await expect(
      memory.getCapture({ ...owner, ownerId: "missing-owner" }, cap.entityId),
    ).rejects.toThrow();
  });

  it("requires dataset qualification on every primary, unique and internal foreign key", async () => {
    const keys = await db.query<{
      table_name: string;
      kind: string;
      definition: string;
    }>(
      `SELECT t.relname AS table_name,c.contype AS kind,pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid WHERE t.relname=ANY($1::text[]) AND (c.contype IN ('p','u') OR (c.contype='f' AND c.confrelid<>'users'::regclass))`,
      [tables],
    );
    expect(keys.rows.length).toBeGreaterThan(tables.length);
    for (const key of keys.rows)
      expect(key.definition).toContain("owner_id, dataset_id");
  });
});
