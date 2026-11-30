import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { PortabilityService } from "../src/server/context-layer/portability";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { OutcomeService } from "../src/server/context-layer/outcomes";
import { CompletionService } from "../src/server/context-layer/completion";
import {
  descriptors,
  encode,
  json,
  parseBundle,
  sha,
  type Manifest,
  type PortableRecord,
} from "../src/server/context-layer/portable-format";
import type { Actor } from "../src/shared/types";
import type { PortableBundle } from "../src/shared/portability";
import type { AudioTranscript } from "../src/shared/audio";

let db: Database,
  owner: Actor,
  other: Actor,
  at: Date,
  service: PortabilityService;
const now = () => at;
const limits = {
  maxRecords: 2000,
  metadataBytes: 16777216,
  mediaBytes: 67108864,
};
const text = "合成会议：2026-10-16交付，客户名称不公开。";
const transcript = (value = text): AudioTranscript => ({
  model: "synthetic",
  segments: [{ text: value, startMs: 0, endMs: 1000, speakerLabel: null }],
});
const provider = {
  understandingModel: "synthetic",
  async transcribe() {
    return transcript();
  },
  async understand(t: AudioTranscript) {
    return {
      events: [
        {
          title: "合成",
          summary: t.segments[0].text,
          evidence: [{ segmentIndex: 0, quote: t.segments[0].text }],
          observations: [
            {
              kind: "constraint" as const,
              subject: "合成",
              value: t.segments[0].text,
            },
          ],
        },
      ],
    };
  },
};
beforeAll(async () => {
  db = await createTestDatabase();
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
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'private-password','Synthetic')",
      [id, `${id}@example.test`],
    );
    return { ownerId: id, scopes: ["all"], operations: ["manage", "read"] };
  };
  owner = await make();
  other = await make();
  at = new Date("2026-10-11T00:00:00Z");
  service = new PortabilityService(db, { now });
});
async function fixture(actor = owner) {
  const audio = new AudioService(db, provider, { now });
  const source = await audio.ingest(actor, {
    bytes: new Uint8Array([0, 1, 127, 128, 255]),
    filename: "synthetic.wav",
    scope: "work",
    occurredAt: now().toISOString(),
    idempotencyKey: randomUUID(),
  });
  const worker = new AudioWorker(db, provider, { now });
  await worker.processNext();
  await audio.reviseTranscript(actor, source.id, {
    baseRevision: 1,
    segments: transcript("更正：2026-10-19交付，客户名称不公开。").segments,
    idempotencyKey: randomUUID(),
  });
  await worker.processNext();
  const memory = new MemoryService(db);
  const cap = await memory.ingestCapture(actor, {
    scope: "personal",
    streamId: randomUUID(),
    sequence: 0,
    text: "要删除的合成来源",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  await memory.deleteCapture(actor, cap.entityId, randomUUID());
  return { audio, source, memory, bundle: await service.export(actor) };
}
async function dataset(runId: string, actor = owner) {
  return (
    await db.query<{ dataset_id: string }>(
      "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
      [actor.ownerId, runId],
    )
  ).rows[0].dataset_id;
}
async function count(table: string, ds: string, actor = owner) {
  return (
    await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table} WHERE owner_id=$1 AND dataset_id=$2`,
      [actor.ownerId, ds],
    )
  ).rows[0].n;
}
function edit(
  bundle: PortableBundle,
  change: (manifest: Manifest, records: PortableRecord[]) => void,
): PortableBundle {
  const copied: PortableBundle = {
    files: bundle.files.map((f) => ({
      path: f.path,
      bytes: new Uint8Array(f.bytes),
    })),
  };
  const m = json(copied.files[0].bytes) as Manifest;
  const all = parseBundle(copied, limits).records;
  change(m, all);
  for (const f of copied.files.filter((f) => f.path.startsWith("records/"))) {
    const group = f.path.split("/")[1].split("-")[0];
    const records = all.filter(
      (r) => descriptors.find((d) => d[0] === r.type)?.[1] === group,
    );
    f.bytes = new TextEncoder().encode(
      records.map((r) => JSON.stringify(r) + "\n").join(""),
    );
    const item = m.files.find((i) => i.path === f.path)!;
    item.bytes = f.bytes.byteLength;
    item.sha256 = sha(f.bytes);
    item.records = records.length;
  }
  copied.files[0].bytes = encode(m);
  return copied;
}

describe("bounded complete archives and isolated restore", () => {
  it("rejects same-length media corruption in a verified restored copy", async () => {
    const f = await fixture();
    const restored = await service.restore(owner, f.bundle);
    const ds = await dataset(restored.runId);
    await db.query(
      "UPDATE pcl_audio SET bytes=$3 WHERE owner_id=$1 AND dataset_id=$2",
      [owner.ownerId, ds, new Uint8Array([9, 1, 127, 128, 255])],
    );
    expect(await service.inspect(owner, restored.runId)).toMatchObject({
      status: "rejected",
      active: false,
    });
    expect(await count("pcl_audio", ds)).toBe(0);
  });
  it("rejects same-length source media replacement during the unlocked export collection", async () => {
    const f = await fixture();
    let changed = false;
    const racing: Database = {
      async query<T>(sql: string, params?: unknown[]) {
        const result = await db.query<T>(sql, params);
        if (!changed && /SELECT bytes FROM pcl_audio/.test(sql)) {
          changed = true;
          await db.query(
            "UPDATE pcl_audio SET bytes=$3 WHERE owner_id=$1 AND id=$2",
            [owner.ownerId, f.source.id, new Uint8Array([9, 1, 127, 128, 255])],
          );
        }
        return result;
      },
      transaction: db.transaction.bind(db),
    };
    await expect(
      new PortabilityService(racing, { now }).export(owner),
    ).rejects.toMatchObject({ code: "portable_source_changed" });
  });
  it("bounds live staging capacity and reclaims expired copies before admitting another restore", async () => {
    const f = await fixture();
    const short = new PortabilityService(db, { now, ttlMs: 1000 });
    const foreign = () =>
      edit(f.bundle, (m) => {
        m.originInstance = randomUUID();
      });
    const first = await short.restore(owner, foreign());
    await short.restore(owner, foreign());
    await expect(short.restore(owner, foreign())).rejects.toMatchObject({
      code: "restore_capacity_reached",
    });
    at = new Date(at.getTime() + 1000);
    expect((await short.restore(owner, foreign())).status).toBe(
      "lifecycle_pending",
    );
    expect((await short.inspect(owner, first.runId)).status).toBe("expired");
    expect(await count("pcl_audio", await dataset(first.runId))).toBe(0);
  });
  it("rejects missing historical revisions, unknown semantic fields and dependency cycles even with recomputed hashes", async () => {
    const f = await fixture();
    const gap = edit(f.bundle, (m, records) => {
      m.originInstance = randomUUID();
      const i = records.findIndex(
        (r) => r.type === "pcl_audio_versions" && r.data.revision === 1,
      );
      records.splice(i, 1);
      m.counts.pcl_audio_versions--;
    });
    const unknown = edit(f.bundle, (m, records) => {
      m.originInstance = randomUUID();
      const r = records.find((r) => r.type === "pcl_object_versions")!;
      (
        (r.data.snapshot as Record<string, unknown>).payload as Record<
          string,
          unknown
        >
      ).extra = "unknown";
    });
    const cycle = edit(f.bundle, (m, records) => {
      m.originInstance = randomUUID();
      const r = records.find((r) => r.type === "pcl_object_versions")!;
      (r.data.snapshot as Record<string, unknown>).derivedFrom = [
        { objectId: r.data.object_id, revision: r.data.revision },
      ];
      const current = records.find(
        (c) => c.type === "pcl_objects" && c.data.id === r.data.object_id,
      )!;
      current.data.derived_from = [
        { objectId: r.data.object_id, revision: r.data.revision },
      ];
    });
    for (const input of [gap, unknown, cycle])
      await expect(service.restore(owner, input)).rejects.toMatchObject({
        code: "portable_package_invalid",
      });
  });
  it("cannot publish an archive if its source is deleted while media is being collected outside the transaction", async () => {
    const f = await fixture();
    let deleted = false;
    const racing: Database = {
      async query<T>(sql: string, params?: unknown[]) {
        const result = await db.query<T>(sql, params);
        if (!deleted && /SELECT bytes FROM pcl_audio/.test(sql)) {
          deleted = true;
          await f.audio.remove(owner, f.source.id);
        }
        return result;
      },
      transaction: db.transaction.bind(db),
    };
    await expect(
      new PortabilityService(racing, { now }).export(owner),
    ).rejects.toMatchObject({ code: "portable_source_changed" });
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_export_receipts WHERE status='valid'",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("owns the input bytes before asynchronous import so caller mutations cannot alter the staged media", async () => {
    const f = await fixture();
    let changed = false;
    const wrapped: Database = {
      query: db.query.bind(db),
      transaction(fn) {
        return db.transaction((tx) =>
          fn({
            async query<T>(sql: string, params?: unknown[]) {
              if (!changed) {
                changed = true;
                f.bundle.files
                  .find((f) => f.path.startsWith("media/"))!
                  .bytes.fill(99);
              }
              return tx.query<T>(sql, params);
            },
            transaction(nested) {
              return nested(this);
            },
          }),
        );
      },
    };
    const run = await new PortabilityService(wrapped, { now }).restore(
      owner,
      f.bundle,
    );
    const media = (
      await db.query<{ bytes: Uint8Array }>(
        "SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, await dataset(run.runId)],
      )
    ).rows[0].bytes;
    expect([...media]).toEqual([0, 1, 127, 128, 255]);
  });
  it("writes bounded NDJSON shards and restores every long synthetic capture", async () => {
    const memory = new MemoryService(db);
    for (let i = 0; i < 25; i++)
      await memory.ingestCapture(owner, {
        scope: "work",
        streamId: randomUUID(),
        sequence: 0,
        text: "合成".repeat(25000),
        speaker: "user",
        occurredAt: null,
        idempotencyKey: randomUUID(),
      });
    const bundle = await service.export(owner);
    const shards = bundle.files.filter((f) =>
      f.path.startsWith("records/sources-"),
    );
    expect(shards.length).toBeGreaterThan(1);
    expect(shards.every((f) => f.bytes.byteLength <= 1048576)).toBe(true);
    const run = await service.restore(owner, bundle);
    expect(await count("pcl_captures", await dataset(run.runId))).toBe(25);
  });
  it("round-trips original media, all audio revisions, Memory versions, journal and tombstones without exposing staging", async () => {
    const f = await fixture();
    const restored = await service.restore(owner, f.bundle);
    expect(restored.status).toBe("verified_isolated");
    expect(restored.active).toBe(false);
    const ds = await dataset(restored.runId);
    const bytes = (
      await db.query<{ bytes: Uint8Array }>(
        "SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, ds],
      )
    ).rows[0].bytes;
    expect([...bytes]).toEqual([0, 1, 127, 128, 255]);
    for (const [table, group] of descriptors.filter(
      (d) => d[1] !== "processing",
    )) {
      expect(await count(table, ds)).toBe(await count(table, "default"));
      expect(group).toBeTruthy();
    }
    expect(await count("pcl_jobs", ds)).toBe(0);
    expect(await count("pcl_audio_work", ds)).toBe(0);
    expect(await count("pcl_restored_processing", ds)).toBeGreaterThan(0);
    await db.query(
      "UPDATE pcl_objects SET payload=jsonb_set(payload,'{value}','\"隔离文本不得进入Agent\"') WHERE owner_id=$1 AND dataset_id=$2 AND payload->>'kind'='assertion'",
      [owner.ownerId, ds],
    );
    const pack = await new ContextService(db, { now }).prepare(owner, {
      task: "继续",
      scope: "work",
      budget: 16000,
    });
    expect(pack.status === "prepared" && pack.context.content).not.toContain(
      "隔离文本",
    );
    await new StateService(db, { now }).processPending(owner.ownerId);
    expect(await count("pcl_jobs", ds)).toBe(0);
    expect((await service.inspect(owner, restored.runId)).status).toBe(
      "rejected",
    );
  });
  it("is idempotent for the same owned package and does not create a second dataset", async () => {
    const f = await fixture();
    const a = await service.restore(owner, f.bundle);
    const b = await service.restore(owner, f.bundle);
    expect(a).toEqual(b);
    expect(
      (await db.query("SELECT id FROM pcl_restore_runs")).rows,
    ).toHaveLength(1);
  });
  it("preserves structured completion and generated-artifact history as data without replaying either", async () => {
    const memory = new MemoryService(db);
    const confidence = { band: "high" as const, reasons: ["合成本人表达"] };
    const cap = await memory.ingestCapture(owner, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text: "我计划交付原型，以本人报告证明能打开。",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    const e = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成本人计划",
        text: "我计划交付原型，以本人报告证明能打开。",
        attribution: "user",
        occurredAt: null,
      },
      sourceRefs: [
        {
          captureId: cap.entityId,
          revision: 1,
          quote: "我计划交付原型，以本人报告证明能打开。",
        },
      ],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const p = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "entity",
        entityType: "person",
        label: "合成本人",
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [{ objectId: e.entityId, revision: 1 }],
      idempotencyKey: randomUUID(),
    });
    const f = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "future_item",
        subject: "合成原型",
        value: "原型",
        dueAt: null,
        status: "open",
        epistemicKind: "reported",
        confidence,
        terms: {
          project: null,
          responsible: {
            entity: { type: "member_ref", objectId: p.entityId, revision: 1 },
            attribution: "self",
          },
          recipient: null,
          deliverable: "原型",
          completionCriterion: "能打开",
          completionEvidence: "user_report",
          occurrence: "round-1",
          strength: "plan",
          changeAuthority: "self",
          time: null,
        },
      },
      sourceRefs: [],
      derivedFrom: [
        { objectId: e.entityId, revision: 1 },
        { objectId: p.entityId, revision: 1 },
      ],
      idempotencyKey: randomUUID(),
    });
    const context = new ContextService(db, { now });
    async function read() {
      const r = await context.prepare(owner, {
        scope: "work",
        task: "继续",
        budget: 16000,
      });
      if (r.status !== "prepared") throw new Error("fixture");
      return {
        contextId: r.context.contextId,
        freshnessToken: r.context.freshnessToken,
      };
    }
    const target = { objectId: f.entityId, revision: 1 };
    await new OutcomeService(db, { now }).record(owner, {
      scope: "work",
      context: await read(),
      target,
      operationId: randomUUID(),
      kind: "generated_artifact",
      artifact: { title: "合成草稿", text: "草稿内容" },
      idempotencyKey: randomUUID(),
    });
    await new CompletionService(db, { now }).report(owner, {
      assessment: "criterion_fulfilled",
      scope: "work",
      context: await read(),
      target,
      criterion: "能打开",
      statement: "已打开合成原型",
      operationId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    const bundle = await service.export(owner);
    const run = await service.restore(owner, bundle);
    const ds = await dataset(run.runId);
    for (const table of [
      "pcl_outcomes",
      "pcl_outcome_journal",
      "pcl_future_completions",
    ])
      expect(await count(table, ds)).toBe(1);
    expect(
      (
        await db.query<{ payload: { status: string } }>(
          "SELECT payload FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [owner.ownerId, ds, f.entityId],
        )
      ).rows[0].payload.status,
    ).toBe("done");
    expect(await count("pcl_context_reads", ds)).toBe(0);
  });
  it("refuses an old package after deletion and synchronously removes already-restored controlled copies", async () => {
    const f = await fixture();
    const run = await service.restore(owner, f.bundle);
    const ds = await dataset(run.runId);
    await f.audio.remove(owner, f.source.id);
    expect((await service.inspect(owner, run.runId)).status).toBe("rejected");
    expect(await count("pcl_audio", ds)).toBe(0);
    expect((await service.restore(owner, f.bundle)).status).toBe("rejected");
  });
  it("rejects an unimported old backup after deletion before creating any staging dataset", async () => {
    const f = await fixture();
    await f.audio.remove(owner, f.source.id);
    await expect(service.restore(owner, f.bundle)).rejects.toMatchObject({
      code: "portable_current_restriction",
    });
    const changedOrigin = edit(f.bundle, (m) => {
      m.originInstance = randomUUID();
    });
    await expect(service.restore(owner, changedOrigin)).rejects.toMatchObject({
      code: "portable_current_restriction",
    });
    expect(
      (await db.query("SELECT id FROM pcl_datasets WHERE id LIKE 'restore:%'"))
        .rows,
    ).toHaveLength(0);
  });
  it("invalidates staging and export receipts when the source transcript is corrected", async () => {
    const f = await fixture();
    const run = await service.restore(owner, f.bundle);
    const ds = await dataset(run.runId);
    await f.audio.reviseTranscript(owner, f.source.id, {
      baseRevision: 2,
      segments: transcript("更正：暂停交付。").segments,
      idempotencyKey: randomUUID(),
    });
    expect((await service.inspect(owner, run.runId)).status).toBe("rejected");
    expect(await count("pcl_captures", ds)).toBe(0);
  });
  it("clears only the changed owner's copies and leaves other accounts intact", async () => {
    const mine = await fixture();
    const theirs = await fixture(other);
    const a = await service.restore(owner, mine.bundle);
    const b = await service.restore(other, theirs.bundle);
    await mine.audio.remove(owner, mine.source.id);
    expect((await service.inspect(owner, a.runId)).status).toBe("rejected");
    expect((await service.inspect(other, b.runId)).status).toBe(
      "verified_isolated",
    );
  });
  it("keeps a package from an unknown instance lifecycle_pending in an empty isolated environment", async () => {
    const f = await fixture();
    const foreign = edit(f.bundle, (m) => {
      m.originInstance = randomUUID();
    });
    const restored = await service.restore(other, foreign);
    expect(restored.status).toBe("lifecycle_pending");
    expect(await count("pcl_audio", "default", other)).toBe(0);
    expect(
      await count("pcl_audio", await dataset(restored.runId, other), other),
    ).toBe(1);
    expect((await service.restore(other, foreign)).runId).toBe(restored.runId);
  });
  it("cannot inherit local provenance by editing records and recomputing checksums", async () => {
    const f = await fixture();
    const edited = edit(f.bundle, (_m, records) => {
      records.find((r) => r.type === "pcl_audio")!.data.filename =
        "modified.wav";
    });
    await expect(service.restore(owner, edited)).rejects.toMatchObject({
      code: "portable_origin_unverified",
    });
  });
  it("rejects another local account's package even if it possesses every file", async () => {
    const f = await fixture();
    await expect(service.restore(other, f.bundle)).rejects.toMatchObject({
      code: "portable_origin_unverified",
    });
    await expect(service.inspect(other, randomUUID())).rejects.toMatchObject({
      code: "restore_not_found",
    });
  });
  it("excludes live credentials, cache tokens, lease tokens, storage bytes in JSON and owner login IDs", async () => {
    const f = await fixture();
    const serialized = f.bundle.files
      .filter((f) => !f.path.startsWith("media/"))
      .map((f) => new TextDecoder().decode(f.bytes))
      .join("");
    expect(serialized).not.toContain(owner.ownerId);
    expect(serialized).not.toMatch(
      /password_hash|freshnessToken|waitToken|lease_token|run_token|DATABASE_URL|private-password/,
    );
    expect(
      f.bundle.files.filter((f) => f.path.startsWith("media/")),
    ).toHaveLength(1);
  });
  it("requires owner management and complete scopes, denying every Agent client", async () => {
    for (const actor of [
      { ...owner, clientId: "agent" },
      { ...owner, operations: ["read"] as Actor["operations"] },
      { ...owner, scopes: ["work"] },
    ])
      await expect(service.export(actor)).rejects.toThrow();
  });
  it("rejects missing/corrupt media, extra paths, duplicate files and unsupported formats", async () => {
    const f = await fixture();
    const clone = (): PortableBundle => ({
      files: f.bundle.files.map((f) => ({
        path: f.path,
        bytes: new Uint8Array(f.bytes),
      })),
    });
    const missing = clone();
    missing.files = missing.files.filter((f) => !f.path.startsWith("media/"));
    const corrupt = clone();
    corrupt.files.find((f) => f.path.startsWith("media/"))!.bytes[0] = 99;
    const extra = clone();
    extra.files.push({ path: "../secret", bytes: new Uint8Array() });
    const duplicate = clone();
    duplicate.files.push(duplicate.files[0]);
    const wrong = clone();
    const manifest = json(wrong.files[0].bytes) as Manifest;
    (manifest as { schema_version: number }).schema_version = 999;
    wrong.files[0].bytes = encode(manifest);
    for (const input of [missing, corrupt, extra, duplicate, wrong])
      await expect(service.restore(owner, input)).rejects.toMatchObject({
        code: "portable_package_invalid",
      });
    expect(
      (await db.query("SELECT id FROM pcl_restore_runs")).rows,
    ).toHaveLength(0);
  });
  it("rejects broken exact evidence references even when the package has recomputed hashes", async () => {
    const f = await fixture();
    const broken = edit(f.bundle, (m, records) => {
      m.originInstance = randomUUID();
      const row = records.find((r) => r.type === "pcl_object_versions")!;
      (row.data.snapshot as { sourceRefs: unknown[] }).sourceRefs = [
        { captureId: "missing", revision: 1, quote: "missing" },
      ];
    });
    await expect(service.restore(owner, broken)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
  it("rejects unknown row fields instead of silently ignoring them", async () => {
    const f = await fixture();
    const broken = edit(f.bundle, (m, records) => {
      m.originInstance = randomUUID();
      records.find((r) => r.type === "pcl_captures")!.data.extra =
        "unsupported";
    });
    await expect(service.restore(owner, broken)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
    expect(
      (await db.query("SELECT id FROM pcl_datasets WHERE id LIKE 'restore:%'"))
        .rows,
    ).toHaveLength(0);
  });
  it("rolls back an interrupted import rather than leaving a half-restored dataset", async () => {
    const f = await fixture();
    const broken: Database = {
      query: db.query.bind(db),
      transaction(fn) {
        return db.transaction((tx) =>
          fn({
            query: async <T>(sql: string, params?: unknown[]) => {
              if (/INSERT INTO pcl_audio_versions/.test(sql))
                throw new Error("Synthetic import failure");
              return tx.query<T>(sql, params);
            },
            transaction(nested) {
              return nested(this);
            },
          }),
        );
      },
    };
    await expect(
      new PortabilityService(broken, { now }).restore(owner, f.bundle),
    ).rejects.toThrow("Synthetic import failure");
    expect(
      (await db.query("SELECT id FROM pcl_datasets WHERE id LIKE 'restore:%'"))
        .rows,
    ).toHaveLength(0);
  });
  it("cancels and expires only the identified staging without changing active data", async () => {
    const f = await fixture();
    const run = await service.restore(owner, f.bundle);
    await service.cancel(owner, run.runId);
    expect((await service.inspect(owner, run.runId)).status).toBe("cancelled");
    expect(await count("pcl_audio", await dataset(run.runId))).toBe(0);
    expect(await count("pcl_audio", "default")).toBe(1);
    const short = new PortabilityService(db, { now, ttlMs: 1000 });
    const pack = await short.export(owner);
    const pending = await short.restore(owner, pack);
    at = new Date(at.getTime() + 1000);
    expect((await short.inspect(owner, pending.runId)).status).toBe("expired");
    expect(await count("pcl_audio", await dataset(pending.runId))).toBe(0);
  });
  it("rejects complete export beyond row, media or metadata budgets without truncation", async () => {
    await fixture();
    for (const options of [
      { maxRecords: 1 },
      { mediaBytes: 1 },
      { metadataBytes: 1024 },
    ])
      await expect(
        new PortabilityService(db, { now, ...options }).export(owner),
      ).rejects.toMatchObject({ code: "portable_limit_exceeded" });
  });
});
