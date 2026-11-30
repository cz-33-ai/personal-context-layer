import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { ContextService } from "../src/server/context-layer/context";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { InputWaitService } from "../src/server/context-layer/input-wait";
import { PortabilityService } from "../src/server/context-layer/portability";
import { ContextService as LegacyContext } from "../src/server/core";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";
import type { AudioProvider, AudioTranscript } from "../src/shared/audio";

// Synthetic native datasets only. SQL route fixtures are NOT an activation API.
let db: Database, owner: Actor, other: Actor;
const now = () => new Date("2026-10-12T00:00:00Z");
const scope = "work";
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
  "pcl_audio_work",
  "pcl_context_reads",
  "pcl_input_waits",
];
const transcript: AudioTranscript = {
  model: "synthetic",
  segments: [
    {
      text: "合成项目由甲负责，十六日交付。",
      startMs: 0,
      endMs: 1000,
      speakerLabel: null,
    },
  ],
};
function provider(): AudioProvider {
  return {
    understandingModel: "synthetic",
    transcribe: vi.fn(async () => transcript),
    understand: vi.fn(async (t: AudioTranscript) => ({
      events: [
        {
          title: "合成讨论",
          summary: t.segments[0].text,
          evidence: [{ segmentIndex: 0, quote: t.segments[0].text }],
          observations: [
            {
              kind: "constraint" as const,
              subject: "合成项目",
              value: t.segments[0].text,
            },
          ],
        },
      ],
    })),
  };
}
function gate<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function native(id = "native-a", actor = owner) {
  await db.query(
    "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,$2) ON CONFLICT DO NOTHING",
    [actor.ownerId, id],
  );
}
async function route(
  id: string,
  actor = owner,
  backend = "pcl",
  advance = true,
) {
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id) VALUES($1) ON CONFLICT DO NOTHING",
    [actor.ownerId],
  );
  await db.query(
    "UPDATE pcl_owner_routes SET backend=$2,active_dataset_id=$3,write_epoch=write_epoch+$4 WHERE owner_id=$1",
    [actor.ownerId, backend, id, advance ? 1 : 0],
  );
}
async function clone(id = "native-a", actor = owner) {
  await native(id, actor);
  await db.transaction(async (tx) => {
    for (const table of tables)
      await tx.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('dataset_id',$2::text))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id='default'`,
        [actor.ownerId, id],
      );
  });
}
async function rows(table: string, id: string) {
  return (
    await db.query(
      `SELECT * FROM ${table} WHERE owner_id=$1 AND dataset_id=$2`,
      [owner.ownerId, id],
    )
  ).rows;
}
async function capture(actor = owner, key: string = randomUUID()) {
  return new MemoryService(db).ingestCapture(actor, {
    streamId: key,
    sequence: 0,
    scope,
    text: "合成用户表达",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: key,
  });
}
async function audioFixture(p = provider(), actor = owner) {
  const audio = new AudioService(db, p, { now });
  const record = await audio.ingest(actor, {
    scope,
    bytes: new Uint8Array([1, 2, 3]),
    filename: "synthetic.wav",
    occurredAt: null,
    idempotencyKey: "same-audio-key",
  });
  return { audio, record, worker: new AudioWorker(db, p, { now }), p };
}
async function prepare(actor = owner) {
  const result = await new ContextService(db, { now }).prepare(actor, {
    scope,
    task: "继续合成项目",
    budget: 16000,
  });
  if (result.status !== "prepared")
    throw new Error("Invalid synthetic fixture");
  return {
    contextId: result.context.contextId,
    freshnessToken: result.context.freshnessToken,
  };
}
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureOAuthSchema(db);
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  await db.query("DELETE FROM pcl_audio_worker_control");
  const make = async (): Promise<Actor> => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
      [id, `${id}@example.test`],
    );
    return {
      ownerId: id,
      scopes: ["all"],
      operations: ["read", "manage", "propose"],
    };
  };
  owner = await make();
  other = await make();
});

describe("active native dataset routing", () => {
  it("routes identical IDs, keys, edits, history, jobs, caches and deletion without touching default", async () => {
    const f = await audioFixture();
    await f.worker.processNext();
    await new StateService(db, { now }).processPending(owner.ownerId);
    const prior = await prepare();
    await clone();
    const before = new Map(
      await Promise.all(
        tables.map(async (t: string) => [t, await rows(t, "default")] as const),
      ),
    );
    await route("native-a");
    expect(
      (
        await f.audio.ingest(owner, {
          scope,
          bytes: new Uint8Array([1, 2, 3]),
          filename: "synthetic.wav",
          occurredAt: null,
          idempotencyKey: "same-audio-key",
        })
      ).id,
    ).toBe(f.record.id);
    expect(
      await new ContextService(db, { now }).validate(owner, prior),
    ).toEqual({ status: "stale" });
    const edit = {
      baseRevision: 1,
      segments: [
        { ...transcript.segments[0], text: "合成更正：由乙负责，十九日交付。" },
      ],
      idempotencyKey: "same-edit-key",
    };
    await f.audio.reviseTranscript(owner, f.record.id, edit);
    const afterCorrection = await new StateService(db, { now }).getContext(
      owner,
      { scope, task: "继续", budget: 16000 },
    );
    expect(afterCorrection.content).not.toContain(transcript.segments[0].text);
    await f.worker.processNext();
    await new StateService(db, { now }).processPending(owner.ownerId);
    expect((await f.audio.history(owner, f.record.id)).length).toBe(2);
    const agent: Actor = {
      ...owner,
      operations: ["read"],
      scopes: [scope],
      clientId: "synthetic-agent-b",
    };
    const next = await new ContextService(db, { now }).prepare(agent, {
      scope,
      task: "继续",
      budget: 16000,
    });
    expect(JSON.stringify(next)).toContain(edit.segments[0].text);
    expect(JSON.stringify(next)).not.toContain(transcript.segments[0].text);
    await f.audio.remove(owner, f.record.id);
    expect(await rows("pcl_audio", "native-a")).toHaveLength(0);
    for (const table of tables)
      expect(await rows(table, "default"), table).toEqual(before.get(table));
    await expect(new LegacyContext(db).dashboard(owner)).rejects.toMatchObject({
      code: "legacy_route_retired",
    });
  });

  it("keeps fresh keys and capture revisions local and cannot read another owner's dataset", async () => {
    const original = await capture(owner, "same-key");
    await native();
    await route("native-a");
    const active = await capture(owner, "same-key");
    expect(active.entityId).not.toBe(original.entityId);
    await expect(
      new MemoryService(db).getCapture(owner, original.entityId),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      new MemoryService(db).getCapture(other, active.entityId),
    ).rejects.toMatchObject({ status: 404 });
    expect(await rows("pcl_captures", "default")).toHaveLength(1);
    expect(await rows("pcl_captures", "native-a")).toHaveLength(1);
    await new MemoryService(db).deleteCapture(
      owner,
      active.entityId,
      "delete-current",
    );
    await expect(
      new MemoryService(db).getCapture(owner, active.entityId),
    ).rejects.toMatchObject({ status: 404 });
    expect((await rows("pcl_captures", "default"))[0].data).toMatchObject({
      text: "合成用户表达",
    });
    expect(await rows("pcl_tombstones", "native-a")).toHaveLength(2);
  });

  it.each([
    "missing",
    "another-owner",
    "legacy-native",
    "restore:reserved",
    "migrate:reserved",
    "restore-cancelled",
    "migration-expired",
    "archived-record",
    "archived-processing",
  ])(
    "rejects unavailable or staged route %s without silently falling back",
    async (kind) => {
      await capture();
      const id = kind.includes(":") ? kind : "native-a";
      if (kind !== "missing")
        await native(id, kind === "another-owner" ? other : owner);
      if (kind === "restore-cancelled")
        await db.query(
          "INSERT INTO pcl_restore_runs(owner_id,id,dataset_id,digest,source_package_id,source_instance,source_portability_id,status,counts,created_at,expires_at) VALUES($1,$2,$3,'digest','package','instance','identity','cancelled','{}',$4,$5)",
          [
            owner.ownerId,
            randomUUID(),
            id,
            now().toISOString(),
            "2026-10-13T00:00:00Z",
          ],
        );
      if (kind === "migration-expired")
        await db.query(
          "INSERT INTO pcl_legacy_migration_runs(owner_id,id,dataset_id,maintenance_token,write_epoch,snapshot_hash,status,report,created_at,expires_at) VALUES($1,$2,$3,'fixture',1,'hash','expired','{}',$4,$5)",
          [
            owner.ownerId,
            randomUUID(),
            id,
            "2026-10-10T00:00:00Z",
            "2026-10-11T00:00:00Z",
          ],
        );
      if (kind === "archived-record")
        await db.query(
          "INSERT INTO pcl_legacy_records(owner_id,dataset_id,ordinal,record_type,origin_id,disposition,data,mapping,reasons) VALUES($1,$2,0,'fixture','fixture','preserved_pending','{}','{}','[]')",
          [owner.ownerId, id],
        );
      if (kind === "archived-processing")
        await db.query(
          "INSERT INTO pcl_restored_processing(owner_id,dataset_id,ordinal,record_type,data) VALUES($1,$2,0,'fixture','{}')",
          [owner.ownerId, id],
        );
      await route(id, owner, kind === "legacy-native" ? "legacy" : "pcl");
      await expect(
        new MemoryService(db).listMemory(owner, scope),
      ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
      await expect(capture(owner, "blocked-new-key")).rejects.toMatchObject({
        code: "dataset_route_unavailable",
      });
      expect(await rows("pcl_captures", "default")).toHaveLength(1);
    },
  );

  it("binds Context to dataset identity even if a faulty route fixture fails to advance the epoch", async () => {
    await capture();
    const ref = await prepare();
    await clone();
    await route("native-a", owner, "pcl", false);
    const context = new ContextService(db, { now });
    expect(await context.validate(owner, ref)).toEqual({ status: "stale" });
    const next = await context.continue(owner, ref);
    expect(next.status).toBe("prepared");
    if (next.status === "prepared")
      expect(
        await context.validate(owner, {
          contextId: next.context.contextId,
          freshnessToken: next.context.freshnessToken,
        }),
      ).toEqual({ status: "current" });
  });

  it("runs projection and audio only for active datasets while skipping invalid owners", async () => {
    const f = await audioFixture();
    await capture();
    await clone();
    await route("native-a");
    await audioFixture(provider(), other);
    await capture(other);
    await clone("restore:bad", other);
    await route("restore:bad", other);
    await db.query(
      "UPDATE pcl_heads SET projection_turn=100,audio_turn=100 WHERE owner_id=$1",
      [owner.ownerId],
    );
    await new StateService(db, { now }).processPending();
    expect(
      (await rows("pcl_jobs", "default")).every((r) => r.status === "queued"),
    ).toBe(true);
    expect(
      (await rows("pcl_jobs", "native-a")).every(
        (r) => r.status === "completed",
      ),
    ).toBe(true);
    await f.worker.processNext();
    expect((await rows("pcl_audio", "default"))[0].status).toBe("queued");
    expect((await rows("pcl_audio", "native-a"))[0].status).toBe("completed");
    expect((await rows("pcl_audio_work", "native-a"))[0].status).toBe(
      "finished",
    );
  });

  it("filters twenty unavailable owners before the finite worker candidate window", async () => {
    const f = await audioFixture();
    await capture();
    await db.query(
      "UPDATE pcl_heads SET projection_turn=100,audio_turn=100 WHERE owner_id=$1",
      [owner.ownerId],
    );
    for (let i = 0; i < 20; i++) {
      const id = `synthetic-blocked-${i}`;
      await db.query(
        "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
        [id, `${id}@example.test`],
      );
      await db.query(
        "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'restore:blocked')",
        [id],
      );
      await db.query(
        "INSERT INTO pcl_owner_routes(owner_id,backend,active_dataset_id) VALUES($1,'pcl','restore:blocked')",
        [id],
      );
      for (const table of [
        "pcl_heads",
        "pcl_commits",
        "pcl_jobs",
        "pcl_audio",
        "pcl_audio_work",
      ])
        await db.query(
          `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('owner_id',$2::text,'dataset_id','restore:blocked','projection_turn',0,'audio_turn',0))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id='default'`,
          [owner.ownerId, id],
        );
    }
    expect(await new StateService(db, { now }).processPending()).toBe(true);
    expect(
      (await rows("pcl_jobs", "default")).every(
        (r) => r.status === "completed",
      ),
    ).toBe(true);
    expect(await f.worker.processNext()).toBe(true);
    expect((await f.audio.get(owner, f.record.id)).status).toBe("completed");
    expect(
      (
        await db.query(
          "SELECT status FROM pcl_audio_work WHERE dataset_id='restore:blocked'",
        )
      ).rows.every((r) => r.status === "queued"),
    ).toBe(true);
  });

  it.each(["success", "failure"])(
    "discards late provider %s and retains admitted usage after a dataset change",
    async (result) => {
      await native();
      await route("native-a");
      const pending = gate<AudioTranscript>(),
        started = gate<void>();
      const p = provider();
      p.transcribe = vi.fn(() => {
        started.resolve();
        return pending.promise;
      });
      const f = await audioFixture(p);
      const run = f.worker.processNext();
      await started.promise;
      await native("native-b");
      await route("native-b", owner, "pcl", result !== "success");
      if (result === "success") pending.resolve(transcript);
      else pending.reject(new Error("Synthetic late error"));
      expect(await run).toBe(true);
      expect(p.understand).not.toHaveBeenCalled();
      expect(await rows("pcl_objects", "native-b")).toHaveLength(0);
      expect((await rows("pcl_audio", "native-a"))[0].status).toBe(
        "processing",
      );
      const ledger = (
        await db.query(
          "SELECT status FROM pcl_audio_invocations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows;
      expect(ledger).toEqual([
        { status: result === "success" ? "returned" : "failed_unknown" },
      ]);
      await expect(f.audio.get(owner, f.record.id)).rejects.toMatchObject({
        code: "audio_not_found",
      });
    },
  );

  it("blocks another claim for the owner while an admitted call is still alive on an inactive dataset", async () => {
    await native();
    await route("native-a");
    const pending = gate<AudioTranscript>(),
      started = gate<void>();
    const p = provider();
    p.transcribe = vi.fn(() => {
      started.resolve();
      return pending.promise;
    });
    const f = await audioFixture(p);
    const run = f.worker.processNext();
    await started.promise;
    await native("native-b");
    await route("native-b");
    await audioFixture(provider());
    expect(await f.worker.processNext()).toBe(false);
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    pending.resolve(transcript);
    await run;
    // The already issued lease continues to reserve its slot until expiry.
    expect(await f.worker.processNext()).toBe(false);
    expect((await rows("pcl_audio_work", "native-b"))[0].status).toBe("queued");
  });

  it("preserves the global concurrency slot after switching away from an admitted dataset", async () => {
    await native();
    await route("native-a");
    const pending = gate<AudioTranscript>(),
      started = gate<void>();
    const p = provider();
    p.transcribe = vi.fn(() => {
      started.resolve();
      return pending.promise;
    });
    await audioFixture(p);
    const worker = new AudioWorker(db, p, { now, maxConcurrent: 1 });
    const run = worker.processNext();
    await started.promise;
    await native("native-b");
    await route("native-b");
    await audioFixture(provider(), other);
    expect(await worker.processNext()).toBe(false);
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    pending.resolve(transcript);
    await run;
  });

  it("keeps the owner call budget after a native route change", async () => {
    await native();
    await route("native-a");
    const pending = gate<AudioTranscript>(),
      started = gate<void>();
    const p = provider();
    p.transcribe = vi.fn(() => {
      started.resolve();
      return pending.promise;
    });
    await audioFixture(p);
    const worker = new AudioWorker(db, p, { now, monthlyCallLimit: 1 });
    const run = worker.processNext();
    await started.promise;
    await native("native-b");
    await route("native-b");
    pending.resolve(transcript);
    await run;
    await db.query(
      "UPDATE pcl_audio_work SET lease_expires_at=$2 WHERE owner_id=$1 AND dataset_id='native-a'",
      [owner.ownerId, now().toISOString()],
    );
    const next = await audioFixture(p);
    expect(await worker.processNext()).toBe(true);
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(await worker.getProgress(owner, next.record.id)).toMatchObject({
      status: "deferred",
      reason: "audio_budget_paused",
    });
    expect(
      (
        await db.query(
          "SELECT status FROM pcl_audio_invocations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([{ status: "returned" }]);
  });

  it("discards late understanding without publishing sources or memory into either dataset", async () => {
    await native();
    await route("native-a");
    const p = provider();
    const value = await p.understand(transcript);
    const pending = gate<typeof value>(),
      started = gate<void>();
    p.understand = vi.fn(() => {
      started.resolve();
      return pending.promise;
    });
    const f = await audioFixture(p);
    const run = f.worker.processNext();
    await started.promise;
    await native("native-b");
    await route("native-b");
    pending.resolve(value);
    await run;
    for (const id of ["native-a", "native-b"])
      for (const table of ["pcl_captures", "pcl_objects"])
        expect(await rows(table, id)).toHaveLength(0);
    const ledger = (
      await db.query(
        "SELECT status FROM pcl_audio_invocations WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows;
    expect(ledger).toEqual([{ status: "returned" }, { status: "returned" }]);
  });

  it("keeps waits and complete exports tied to the active dataset and restores only in isolation", async () => {
    await native();
    await route("native-a");
    const f = await audioFixture();
    const waits = new InputWaitService(db, { now });
    const wait = await waits.create(owner, {
      scope,
      inputs: [{ audioId: f.record.id, revision: 1 }],
    });
    await f.worker.processNext();
    expect((await waits.inspect(owner, wait.reference)).status).toBe("ready");
    const portable = new PortabilityService(db, { now });
    const bundle = await portable.export(owner);
    const restored = await portable.restore(owner, bundle);
    expect(restored.active).toBe(false);
    expect((await portable.cancel(owner, restored.runId)).status).toBe(
      "cancelled",
    );
    expect((await f.audio.get(owner, f.record.id)).status).toBe("completed");
    expect(await rows("pcl_audio", "default")).toHaveLength(0);
    await native("native-b");
    await route("native-b");
    await expect(waits.inspect(owner, wait.reference)).rejects.toMatchObject({
      status: 404,
    });
  });

  it("pins out-of-transaction media reads and aborts an export spanning a route change", async () => {
    const f = await audioFixture();
    await clone();
    await route("native-a");
    let selected: unknown[] | undefined;
    const intercepted: Database = {
      ...db,
      query: async (sql, params) => {
        if (sql.startsWith("SELECT bytes FROM pcl_audio")) {
          selected = params;
          await route("default");
          await db.query(
            "UPDATE pcl_audio SET bytes=$2 WHERE owner_id=$1 AND dataset_id='default'",
            [owner.ownerId, new Uint8Array([9, 9, 9])],
          );
        }
        return db.query(sql, params);
      },
    };
    await expect(
      new PortabilityService(intercepted, { now }).export(owner),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    expect(selected).toEqual([owner.ownerId, f.record.id, "native-a"]);
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
});
