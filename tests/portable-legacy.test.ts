import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, it, expect, describe } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import { MemoryService } from "../src/server/context-layer/memory";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { PortabilityService } from "../src/server/context-layer/portability";
import { recordLegacyRestriction } from "../src/server/context-layer/legacy-lifecycle";
import {
  descriptorsForManifest,
  encode,
  parseBundle,
  sha,
  splitRecords,
  type Manifest,
  type PortableRecord,
} from "../src/server/context-layer/portable-format";
import type { PortableBundle } from "../src/shared/portability";
import type { Actor } from "../src/shared/types";

// Synthetic fixtures only. Preparation is copied into default explicitly by tests,
// never by an activation operation or a public interface. No real content/provider.
let db: Database, owner: Actor, other: Actor;
const limits = {
  maxRecords: 2000,
  metadataBytes: 16777216,
  mediaBytes: 67108864,
};
const secret = "合成秘密片段：甲负责十六日交付。";
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  const make = async () => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
      [id, `${id}@example.test`],
    );
    return {
      ownerId: id,
      scopes: ["all"],
      operations: ["read", "manage"],
    } as Actor;
  };
  owner = await make();
  other = await make();
});
async function rows(table: string, dataset = "default", actor = owner) {
  return (
    await db.query<{ data: Record<string, unknown> }>(
      `SELECT to_jsonb(t)-'owner_id'-'dataset_id' AS data FROM ${table} t WHERE owner_id=$1 AND dataset_id=$2 ORDER BY (to_jsonb(t)-'owner_id'-'dataset_id')::text`,
      [actor.ownerId, dataset],
    )
  ).rows.map((r) => r.data);
}
async function fixture() {
  const legacy = new LegacyContext(db);
  const source = (
    await legacy.importSource(owner, {
      title: "合成多片段",
      content: secret + "后续合成填充。".repeat(1500),
      scope: "work",
      idempotencyKey: "old-import",
    })
  ).source;
  const item = await legacy.createItem(owner, {
    kind: "commitment",
    subject: "合成项目",
    value: secret,
    scope: "work",
    status: "open",
    sourceIds: [source.id],
    evidenceQuote: secret,
  });
  const maintenance = new MaintenanceService(db),
    service = new LegacyMigrationService(db);
  const ticket = await maintenance.enter(owner, {
    token: randomUUID(),
    epoch: 1,
  });
  const report = await service.preview(owner, ticket);
  const run = await service.prepare(owner, {
    maintenance: ticket,
    snapshotToken: report.snapshotToken,
  });
  expect(run.status).toBe("prepared_isolated");
  const dataset = (
    await db.query<{ dataset_id: string }>(
      "SELECT dataset_id FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
      [owner.ownerId, run.runId],
    )
  ).rows[0].dataset_id;
  await db.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'default') ON CONFLICT DO NOTHING",
      [owner.ownerId],
    );
    for (const table of [
      "pcl_heads",
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_objects",
      "pcl_object_versions",
      "pcl_commits",
      "pcl_legacy_records",
      "pcl_legacy_origin_bindings",
    ])
      await tx.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('dataset_id','default'))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id=$2`,
        [owner.ownerId, dataset],
      );
  });
  await maintenance.resume(owner, ticket);
  const captures = await rows("pcl_captures");
  const first = captures.find((c) =>
    (c.data as { text: string }).text.startsWith(secret),
  ) as { id: string };
  const remaining = captures.filter(
    (c) =>
      c.id !== first.id &&
      String(c.stream_id) ===
        String(captures.find((c) => c.id === first.id)!.stream_id),
  );
  return {
    source,
    item,
    first,
    remaining,
    portable: new PortabilityService(db),
    memory: new MemoryService(db),
  };
}
function edit(
  bundle: PortableBundle,
  change: (m: Manifest, records: PortableRecord[]) => void,
) {
  const parsed = parseBundle(bundle, limits),
    m = structuredClone(parsed.manifest),
    records = structuredClone(parsed.records);
  change(m, records);
  const files = [
    ...bundle.files
      .filter((f) => f.path.startsWith("media/"))
      .map((f) => ({ path: f.path, bytes: new Uint8Array(f.bytes) })),
    ...splitRecords(records),
  ];
  m.files = files.map((f) => ({
    path: f.path,
    bytes: f.bytes.length,
    sha256: sha(f.bytes),
    records: f.path.startsWith("records/")
      ? (new TextDecoder().decode(f.bytes).match(/\n/g) ?? []).length
      : 0,
  }));
  m.counts = Object.fromEntries(
    descriptorsForManifest(m).map(([type]) => [
      type,
      records.filter((r) => r.type === type).length,
    ]),
  );
  return { files: [{ path: "manifest.json", bytes: encode(m) }, ...files] };
}
async function restoredDataset(runId: string, actor = owner) {
  return (
    await db.query<{ dataset_id: string }>(
      "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
      [actor.ownerId, runId],
    )
  ).rows[0].dataset_id;
}
function body(bundle: PortableBundle) {
  return bundle.files
    .filter((f) => !f.path.startsWith("media/"))
    .map((f) => new TextDecoder().decode(f.bytes))
    .join("\n");
}

describe("complete legacy archive and origin binding snapshot", () => {
  it("round trips every domain/archive/binding record without installing control snapshots or activation", async () => {
    const f = await fixture(),
      bundle = await f.portable.export(owner),
      parsed = parseBundle(bundle, limits);
    expect(parsed.manifest).toMatchObject({
      format_version: 2,
      schema_version: 25,
      exporter: "pcl-bounded-export-2",
      legacyLifecycle: { authority: "snapshot_description_only" },
    });
    const controls = (
      await db.query(
        "SELECT * FROM pcl_legacy_restrictions WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows;
    const run = await f.portable.restore(owner, bundle),
      dataset = await restoredDataset(run.runId);
    expect(run).toMatchObject({ status: "verified_isolated", active: false });
    for (const table of [
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_objects",
      "pcl_object_versions",
      "pcl_commits",
      "pcl_legacy_records",
      "pcl_legacy_origin_bindings",
    ])
      expect(await rows(table, dataset)).toEqual(await rows(table));
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_legacy_restrictions WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual(controls);
    expect(
      (
        await db.query(
          "SELECT mode,active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0],
    ).toEqual({ mode: "active", active_dataset_id: "default" });
    expect(await f.portable.restore(owner, bundle)).toEqual(run);
  });
  it.each([
    "missing-binding",
    "dangling-target",
    "wrong-origin",
    "wrong-scope",
    "duplicate-binding",
    "extra-live-binding",
    "duplicate-mapping",
    "duplicate-current-target",
  ])("rejects %s even after file digests are recomputed", async (mode) => {
    const f = await fixture(),
      bundle = await f.portable.export(owner);
    const changed = edit(bundle, (_m, records) => {
      const b = records.find((r) => r.type === "pcl_legacy_origin_bindings")!;
      if (mode === "missing-binding") records.splice(records.indexOf(b), 1);
      if (mode === "dangling-target") b.data.target_id = "missing";
      if (mode === "wrong-origin") b.data.origin_id = "missing";
      if (mode === "wrong-scope")
        records.find(
          (r) =>
            r.type === "pcl_legacy_records" &&
            r.data.origin_id === b.data.origin_id,
        )!.data.data = {
          ...(records.find(
            (r) =>
              r.type === "pcl_legacy_records" &&
              r.data.origin_id === b.data.origin_id,
          )!.data.data as object),
          scope: "personal",
        };
      if (mode === "duplicate-binding") records.push(structuredClone(b));
      if (mode === "duplicate-mapping") {
        const row = records.find(
          (r) =>
            r.type === "pcl_legacy_records" &&
            r.data.record_type === "context_sources",
        )!;
        const mapping = row.data.mapping as { captures: string[] };
        mapping.captures.push(mapping.captures[0]);
      }
      if (mode === "duplicate-current-target")
        records.push(
          structuredClone(records.find((r) => r.type === "pcl_captures")!),
        );
      if (mode === "extra-live-binding") {
        const original = records.find(
          (r) =>
            r.type === "pcl_legacy_origin_bindings" &&
            r.data.origin_type === "source",
        )!;
        const item = records.find(
          (r) =>
            r.type === "pcl_legacy_records" &&
            r.data.record_type === "context_items",
        )!;
        records.push({
          type: original.type,
          data: {
            ...original.data,
            origin_type: "item",
            origin_id: item.data.origin_id,
            origin_revision: 1,
          },
        });
      }
    });
    await expect(f.portable.restore(owner, changed)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
    expect(
      (
        await db.query("SELECT * FROM pcl_restore_runs WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("deletes source echoes and archive bodies durably, retains unrelated source fragments and round trips the redacted snapshot", async () => {
    const f = await fixture(),
      old = await f.portable.export(owner),
      staged = await f.portable.restore(owner, old);
    await f.memory.deleteCapture(owner, f.first.id, "delete-secret");
    expect((await f.portable.inspect(owner, staged.runId)).status).toBe(
      "rejected",
    );
    expect(JSON.stringify(await rows("pcl_legacy_records"))).not.toContain(
      secret,
    );
    expect(JSON.stringify(await rows("pcl_captures"))).not.toContain(secret);
    expect((await rows("pcl_captures")).map((c) => c.id)).toEqual(
      f.remaining.map((c) => c.id),
    );
    const fresh = await f.portable.export(owner);
    expect(body(fresh)).not.toContain(secret);
    const run = await f.portable.restore(owner, fresh);
    expect(run.status).toBe("verified_isolated");
    await expect(f.portable.restore(owner, old)).resolves.toMatchObject({
      status: "rejected",
    });
    expect(
      JSON.stringify(
        await rows("pcl_legacy_records", await restoredDataset(run.runId)),
      ),
    ).not.toContain(secret);
  });
  it("preserves an independently corrected item after its deleted lineage parent becomes unavailable", async () => {
    const f = await fixture();
    const archived = (await rows("pcl_legacy_records")).find(
      (r) => r.record_type === "context_items",
    )!;
    const prior = await f.memory.getMemory(
      owner,
      String((archived.mapping as { object: string }).object),
    );
    if (prior.payload.kind !== "future_item")
      throw Error("Invalid synthetic fixture");
    const statement = "合成更正：乙负责十九日交付。";
    const source = await f.memory.ingestCapture(owner, {
      streamId: "fresh-user",
      sequence: 0,
      scope: "work",
      text: statement,
      speaker: "user",
      occurredAt: null,
      idempotencyKey: "fresh-correction",
    });
    const event = await f.memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成更正",
        text: statement,
        occurredAt: null,
        attribution: "user",
      },
      sourceRefs: [
        { captureId: source.entityId, revision: 1, quote: statement },
      ],
      derivedFrom: [],
      idempotencyKey: "fresh-event",
    });
    const corrected = await f.memory.commitMemory(owner, {
      scope: "work",
      payload: { ...prior.payload, value: statement },
      sourceRefs: [],
      derivedFrom: [{ objectId: event.entityId, revision: 1 }],
      transition: {
        kind: "source_correction",
        prior: { objectId: prior.id, revision: prior.revision },
      },
      idempotencyKey: "corrected-item",
    });
    await f.memory.deleteCapture(owner, f.first.id, "delete-old-root");
    expect(
      (await f.memory.getMemory(owner, corrected.entityId)).dependenciesValid,
    ).toBe(true);
    const stored = await f.memory.getMemory(owner, corrected.entityId);
    await expect(
      f.memory.commitMemory(owner, {
        scope: stored.scope,
        payload: stored.payload,
        sourceRefs: [],
        derivedFrom: stored.derivedFrom,
        idempotencyKey: "spoof-stored-lineage",
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(f.memory.getMemory(owner, prior.id)).rejects.toMatchObject({
      status: 404,
    });
    const bundle = await f.portable.export(owner);
    expect(body(bundle)).not.toContain(secret);
    expect((await f.portable.restore(owner, bundle)).status).toBe(
      "verified_isolated",
    );
  });
  it("rejects a reintroduced deleted archive body instead of temporarily concealing it on export", async () => {
    const f = await fixture();
    const sourceRaw = (await rows("pcl_legacy_records")).find(
      (r) => r.record_type === "context_sources",
    )!;
    await f.memory.deleteCapture(owner, f.first.id, "delete");
    await db.query(
      "UPDATE pcl_legacy_records SET disposition='mapped',data=$3::jsonb WHERE owner_id=$1 AND dataset_id='default' AND ordinal=$2",
      [owner.ownerId, sourceRaw.ordinal, JSON.stringify(sourceRaw.data)],
    );
    await expect(f.portable.export(owner)).rejects.toMatchObject({
      code: "portable_current_restriction",
    });
  });
  it.each(["data", "reason"])(
    "rejects deleted body concealed in a redacted archive %s",
    async (channel) => {
      const f = await fixture();
      await f.memory.deleteCapture(owner, f.first.id, "delete");
      const changed = edit(await f.portable.export(owner), (m, records) => {
        m.originInstance = randomUUID();
        const row = records.find(
          (r) =>
            r.type === "pcl_legacy_records" &&
            r.data.record_type === "context_sources",
        )!;
        if (channel === "data")
          row.data.data = { ...(row.data.data as object), content: secret };
        else row.data.reasons = [secret];
      });
      await expect(f.portable.restore(owner, changed)).rejects.toMatchObject({
        code: "portable_package_invalid",
      });
    },
  );
  it("uses current external restrictions even if a stale package rekeys native IDs and claims another instance", async () => {
    const f = await fixture(),
      bundle = await f.portable.export(owner);
    await f.memory.deleteCapture(owner, f.first.id, "delete");
    const changed = edit(bundle, (m, records) => {
      m.originInstance = randomUUID();
      const ids = new Set(
        records
          .filter((r) => ["pcl_captures", "pcl_objects"].includes(r.type))
          .flatMap((r) => [
            String(r.data.id),
            ...(r.type === "pcl_captures" ? [String(r.data.stream_id)] : []),
          ]),
      );
      const rename = (v: unknown): unknown =>
        typeof v === "string" && ids.has(v)
          ? `foreign:${v}`
          : Array.isArray(v)
            ? v.map(rename)
            : v && typeof v === "object"
              ? Object.fromEntries(
                  Object.entries(v).map(([k, x]) => [k, rename(x)]),
                )
              : v;
      for (const r of records)
        r.data = rename(r.data) as Record<string, unknown>;
      if (m.format_version === 2)
        m.legacyLifecycle = {
          authority: "snapshot_description_only",
          revision: 99999,
          restrictions: [],
        };
    });
    await expect(f.portable.restore(owner, changed)).rejects.toMatchObject({
      code: "portable_current_restriction",
    });
    expect(
      (
        await db.query("SELECT * FROM pcl_restore_runs WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("rejects pre-correction origin bodies disguised as foreign or newer while fresh own history remains recoverable", async () => {
    const f = await fixture(),
      old = await f.portable.export(owner);
    const capture = await f.memory.getCapture(owner, f.first.id);
    await f.memory.ingestCapture(owner, {
      ...capture.data,
      captureId: capture.id,
      baseRevision: capture.revision,
      text: "合成更正：乙负责十九日交付。",
      idempotencyKey: "correct-source",
    });
    const fresh = await f.portable.export(owner);
    expect((await f.portable.restore(owner, fresh)).status).toBe(
      "verified_isolated",
    );
    const stale = edit(old, (m, records) => {
      m.originInstance = randomUUID();
      const row = records.find(
        (r) =>
          r.type === "pcl_legacy_records" &&
          r.data.record_type === "context_sources",
      )!;
      row.data.data = { ...(row.data.data as object), revision: 99999 };
      if (m.format_version === 2)
        m.legacyLifecycle = {
          authority: "snapshot_description_only",
          revision: 99999,
          restrictions: [],
        };
    });
    await expect(f.portable.restore(owner, stale)).rejects.toMatchObject({
      code: "portable_current_restriction",
    });
  });
  it("keeps unknown origin snapshots isolated and cannot install their control claims", async () => {
    const f = await fixture(),
      bundle = edit(await f.portable.export(owner), (m) => {
        m.originInstance = randomUUID();
        if (m.format_version === 2)
          m.legacyLifecycle = {
            authority: "snapshot_description_only",
            revision: 100,
            restrictions: [
              {
                entityType: "source",
                entityId: "forged-control",
                invalidThroughRevision: 99,
                deleted: true,
                ledgerRevision: 100,
                recordedAt: new Date().toISOString(),
              },
            ],
          };
      });
    const run = await f.portable.restore(other, bundle);
    expect(run).toMatchObject({ status: "lifecycle_pending", active: false });
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_legacy_restrictions WHERE owner_id=$1",
          [other.ownerId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await rows(
          "pcl_legacy_records",
          await restoredDataset(run.runId, other),
          other,
        )
      ).length,
    ).toBeGreaterThan(0);
  });
  it("rolls back source, echoes, archive redaction and every restriction if archive persistence fails", async () => {
    const f = await fixture(),
      before = JSON.stringify(await rows("pcl_legacy_records"));
    const broken: Database = {
      ...db,
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async (sql, params) => {
              if (
                sql.startsWith(
                  "UPDATE pcl_legacy_records SET disposition='excluded'",
                )
              )
                throw Error("Synthetic archive failure");
              return tx.query(sql, params);
            },
          }),
        ),
    };
    await expect(
      new MemoryService(broken).deleteCapture(owner, f.first.id, "failure"),
    ).rejects.toThrow("Synthetic archive failure");
    expect(JSON.stringify(await rows("pcl_legacy_records"))).toBe(before);
    expect((await f.memory.getCapture(owner, f.first.id)).revision).toBe(1);
    expect(JSON.stringify(await rows("pcl_captures"))).toContain(secret);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_legacy_restrictions WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });
  it("rolls back all imported domain/archive rows if origin bindings fail to persist", async () => {
    const f = await fixture(),
      bundle = await f.portable.export(owner);
    const broken: Database = {
      ...db,
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async (sql, params) => {
              if (
                sql.startsWith("INSERT INTO pcl_legacy_origin_bindings SELECT")
              )
                throw Error("Synthetic restore failure");
              return tx.query(sql, params);
            },
          }),
        ),
    };
    await expect(
      new PortabilityService(broken).restore(owner, bundle),
    ).rejects.toThrow("Synthetic restore failure");
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_datasets WHERE owner_id=$1 AND id LIKE 'restore:%'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query("SELECT * FROM pcl_restore_runs WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("rejects a lifecycle change between collection and receipt instead of issuing a trusted stale export", async () => {
    await fixture();
    let calls = 0;
    const changed: Database = {
      ...db,
      transaction: async (fn) => {
        if (++calls === 2)
          await db.transaction((tx) =>
            recordLegacyRestriction(
              tx,
              owner.ownerId,
              "source",
              "earlier-origin",
              1,
              false,
            ),
          );
        return db.transaction(fn);
      },
    };
    await expect(
      new PortabilityService(changed).export(owner),
    ).rejects.toMatchObject({ code: "portable_source_changed" });
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("enforces total archive/description capacity and never truncates a successful package", async () => {
    await fixture();
    await expect(
      new PortabilityService(db, { maxRecords: 5 }).export(owner),
    ).rejects.toMatchObject({ code: "portable_limit_exceeded" });
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("supports native v1 syntax as unknown isolated input, while v1 cannot carry legacy extension tables", async () => {
    const native = new MemoryService(db);
    await native.ingestCapture(owner, {
      streamId: "native",
      sequence: 0,
      scope: "work",
      text: "合成原生内容",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: "native",
    });
    const service = new PortabilityService(db),
      base = await service.export(owner);
    const old = edit(base, (m, records) => {
      for (let i = records.length - 1; i >= 0; i--)
        if (["pcl_text_work", "pcl_text_invocations"].includes(records[i].type))
          records.splice(i, 1);
      Object.assign(m, {
        format_version: 1,
        schema_version: 13,
        exporter: "pcl-bounded-export-1",
        originInstance: randomUUID(),
      });
      m.policies.projector = "stage-e2-2";
      delete (m as unknown as { legacyLifecycle?: unknown }).legacyLifecycle;
    });
    expect((await service.restore(owner, old)).status).toBe(
      "lifecycle_pending",
    );
    const extended = edit(base, (m, records) => {
      Object.assign(m, {
        format_version: 1,
        schema_version: 13,
        exporter: "pcl-bounded-export-1",
        originInstance: randomUUID(),
      });
      m.policies.projector = "stage-e2-2";
      delete (m as unknown as { legacyLifecycle?: unknown }).legacyLifecycle;
      records.push({
        type: "pcl_legacy_records",
        data: {
          ordinal: 0,
          record_type: "context_sources",
          origin_id: "x",
          disposition: "mapped",
          data: {},
          mapping: {},
          reasons: [],
        },
      });
    });
    await expect(service.restore(owner, extended)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
});
