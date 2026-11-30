import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService } from "../src/server/core";
import { MemoryService } from "../src/server/context-layer/memory";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  migrations,
  runMigrations,
} from "../src/server/context-layer/migrations";
import type { Actor } from "../src/shared/types";
import type { MemoryWrite } from "../src/shared/context-layer";

// Synthetic fixtures only; default-domain bindings are explicitly installed by tests.
// There is no activation API, provider call or real account migration in these tests.
let db: Database, owner: Actor, other: Actor;
const confidence = { band: "low" as const, reasons: ["Synthetic evidence"] };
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
async function bindings(dataset?: string, actor = owner) {
  return (
    await db.query(
      "SELECT * FROM pcl_legacy_origin_bindings WHERE owner_id=$1 AND ($2::text IS NULL OR dataset_id=$2) ORDER BY origin_type,target_kind,target_id",
      [actor.ownerId, dataset ?? null],
    )
  ).rows;
}
async function head() {
  return (
    (
      await db.query<{ revision: number }>(
        "SELECT revision FROM pcl_legacy_lifecycle_heads WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows[0]?.revision ?? 0
  );
}
async function restrictions() {
  return (
    await db.query(
      "SELECT * FROM pcl_legacy_restrictions WHERE owner_id=$1 ORDER BY entity_type,entity_id",
      [owner.ownerId],
    )
  ).rows;
}
async function preparation(long = false) {
  const core = new ContextService(db);
  const source = (
    await core.importSource(owner, {
      title: "合成讨论",
      content: long ? "合成来源片段。".repeat(1800) : "甲负责十六日交付。",
      scope: "work",
    })
  ).source;
  const item = await core.createItem(owner, {
    kind: "commitment",
    subject: "合成项目",
    value: "甲负责十六日交付。",
    scope: "work",
    status: "open",
    sourceIds: [source.id],
  });
  if (long)
    await db.query(
      "UPDATE context_items SET value=$2,revision=7 WHERE owner_id=$1 AND id=$3",
      [owner.ownerId, "合成旧长条目。".repeat(1300), item.id],
    );
  const maintenance = new MaintenanceService(db);
  const ticket = await maintenance.enter(owner, {
    token: randomUUID(),
    epoch: 1,
  });
  const service = new LegacyMigrationService(db);
  const preview = await service.preview(owner, ticket);
  const run = await service.prepare(owner, {
    maintenance: ticket,
    snapshotToken: preview.snapshotToken,
  });
  expect(run.status).toBe("prepared_isolated");
  const dataset = (
    await db.query<{ dataset_id: string }>(
      "SELECT dataset_id FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
      [owner.ownerId, run.runId],
    )
  ).rows[0].dataset_id;
  return { source, item, ticket, service, maintenance, run, dataset };
}
async function bind(
  kind: "capture" | "memory",
  target: string,
  origin: string,
  revision = 1,
  dataset = "default",
  actor = owner,
) {
  await db.query(
    "INSERT INTO pcl_legacy_origin_bindings(owner_id,dataset_id,origin_type,origin_id,origin_revision,target_kind,target_id,target_revision) VALUES($1,$2,$3,$4,$5,$6,$7,1)",
    [
      actor.ownerId,
      dataset,
      kind === "capture" ? "source" : "item",
      origin,
      revision,
      kind,
      target,
    ],
  );
}
async function native(actor = owner) {
  const memory = new MemoryService(db);
  const capture = await memory.ingestCapture(actor, {
    streamId: "synthetic",
    sequence: 0,
    scope: "work",
    text: "甲负责十六日交付。",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: "capture",
  });
  const event = await memory.commitMemory(actor, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成讨论",
      text: "甲负责十六日交付。",
      occurredAt: null,
      attribution: "user",
    },
    sourceRefs: [
      { captureId: capture.entityId, revision: 1, quote: "甲负责十六日交付。" },
    ],
    derivedFrom: [],
    idempotencyKey: "event",
  });
  const write: MemoryWrite = {
    scope: "work",
    payload: {
      kind: "assertion",
      subject: "合成项目",
      facet: "constraint",
      value: "甲负责十六日交付。",
      validFrom: null,
      validUntil: null,
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [{ objectId: event.entityId, revision: 1 }],
    idempotencyKey: "assertion",
  };
  const object = await memory.commitMemory(actor, write);
  return { memory, capture, event, object, write };
}
describe("deterministic legacy origin bindings", () => {
  it("does not treat retained origin provenance as an empty destination after business rows are absent", async () => {
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'default')",
      [owner.ownerId],
    );
    await bind("capture", "removed-native-target", "old-source");
    const preview = await new LegacyMigrationService(db).preview(owner);
    expect(preview.status).toBe("blocked");
    expect(preview.blockers).toContain(
      "新内核已有数据，首版不能自动合并或覆盖。",
    );
  });
  it("covers every prepared target, including source fragments and long pending item import evidence", async () => {
    const f = await preparation(true),
      rows = await bindings(f.dataset);
    const captures = (
      await db.query<{ id: string }>(
        "SELECT id FROM pcl_captures WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, f.dataset],
      )
    ).rows;
    const objects = (
      await db.query<{ id: string }>(
        "SELECT id FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, f.dataset],
      )
    ).rows;
    expect(
      rows.filter((r) => r.origin_type === "source").length,
    ).toBeGreaterThan(1);
    expect(rows.map((r) => r.target_id).sort()).toEqual(
      [...captures, ...objects].map((r) => r.id).sort(),
    );
    expect(
      rows
        .filter((r) => r.origin_type === "item")
        .every((r) => r.origin_revision === 7),
    ).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(f.source.content);
    expect(await bindings(f.dataset, other)).toEqual([]);
  });
  it("includes exact provenance records in the inspection archive and binds their integrity", async () => {
    const f = await preparation();
    const archive = await f.service.exportPrepared(owner, {
      runId: f.run.runId,
      maintenance: f.ticket,
    });
    if (archive.status !== "exported") throw Error("Invalid fixture");
    const pack = JSON.parse(new TextDecoder().decode(archive.file.bytes));
    expect(pack).toMatchObject({
      schemaVersion: 17,
      mappingPolicy: "legacy-mapping-2",
      capability: "isolated_inspection_only",
    });
    expect(
      pack.records.filter(
        (r: { type: string }) => r.type === "pcl_legacy_origin_bindings",
      ),
    ).toHaveLength((await bindings(f.dataset)).length);
    await db.query(
      "UPDATE pcl_legacy_origin_bindings SET origin_id='forged' WHERE owner_id=$1 AND dataset_id=$2",
      [owner.ownerId, f.dataset],
    );
    expect(
      (
        await f.service.readiness(owner, {
          runId: f.run.runId,
          maintenance: f.ticket,
        })
      ).status,
    ).toBe("preparation_unavailable");
    expect(
      (await f.service.inspectExport(owner, archive.exportId)).status,
    ).toBe("revoked");
    expect(await bindings(f.dataset)).toEqual([]);
  });
  it("rejects missing bindings and clears them on cancel, while independent restrictions survive", async () => {
    const f = await preparation();
    await db.query(
      "DELETE FROM pcl_legacy_origin_bindings WHERE owner_id=$1 AND dataset_id=$2 AND target_kind='capture'",
      [owner.ownerId, f.dataset],
    );
    expect(
      (
        await f.service.readiness(owner, {
          runId: f.run.runId,
          maintenance: f.ticket,
        })
      ).status,
    ).toBe("preparation_unavailable");
    await f.maintenance.resume(owner, f.ticket);
    const ticket = await f.maintenance.enter(owner, {
      token: randomUUID(),
      epoch: f.ticket.epoch + 1,
    });
    const preview = await f.service.preview(owner, ticket);
    const fresh = await f.service.prepare(owner, {
      maintenance: ticket,
      snapshotToken: preview.snapshotToken,
    });
    expect((await bindings()).length).toBeGreaterThan(0);
    await f.service.cancel(owner, fresh.runId);
    expect(await bindings()).toEqual([]);
    expect(await head()).toBe(0);
  });
  it("invalidates preparations from an obsolete mapping snapshot instead of retroactively installing origins", async () => {
    const f = await preparation();
    await db.query("DELETE FROM pcl_legacy_origin_bindings WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    await db.query(
      "UPDATE pcl_legacy_migration_runs SET snapshot_hash=$2 WHERE owner_id=$1",
      [owner.ownerId, "0".repeat(64)],
    );
    expect((await f.service.inspect(owner, f.run.runId)).status).toBe("stale");
    expect(await bindings()).toEqual([]);
  });
});
describe("origin restriction feedback under domain commits", () => {
  it("records capture corrections through aliases and immediately removes old support for a second reader", async () => {
    const f = await native();
    await bind("capture", f.capture.entityId, "original-source", 4);
    await db.query(
      "INSERT INTO context_restore_ids(owner_id,entity_type,original_id,local_id) VALUES($1,'source','upstream-source','original-source')",
      [owner.ownerId],
    );
    const corrected = await f.memory.ingestCapture(owner, {
      captureId: f.capture.entityId,
      baseRevision: 1,
      streamId: "synthetic",
      sequence: 0,
      scope: "work",
      text: "乙负责十九日交付。",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: "correct",
    });
    expect(corrected.revision).toBe(2);
    expect(await restrictions()).toHaveLength(2);
    expect(
      (await restrictions()).every(
        (r) => r.invalid_through_revision === 4 && !r.deleted,
      ),
    ).toBe(true);
    const reader = {
      ...owner,
      clientId: "synthetic-reader",
      operations: ["read"] as Actor["operations"],
    };
    expect(
      (await f.memory.getMemory(reader, f.object.entityId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await f.memory.getCapture(reader, f.capture.entityId)).data.text,
    ).toContain("十九日");
  });
  it("keeps same-content, failed and idempotent retries from advancing origin restrictions", async () => {
    const f = await native();
    await bind("capture", f.capture.entityId, "old-source");
    const input = {
      captureId: f.capture.entityId,
      baseRevision: 1,
      streamId: "synthetic",
      sequence: 0,
      scope: "work",
      text: "甲负责十六日交付。",
      speaker: "user" as const,
      occurredAt: null,
      idempotencyKey: "same",
    };
    await f.memory.ingestCapture(owner, input);
    expect(await head()).toBe(0);
    await expect(
      f.memory.ingestCapture({ ...owner, clientId: "agent" }, input),
    ).rejects.toMatchObject({ status: 403 });
    const next = {
      ...input,
      text: "乙负责十九日交付。",
      idempotencyKey: "new",
    };
    await f.memory.ingestCapture(owner, next);
    const revision = await head();
    await f.memory.ingestCapture(owner, next);
    expect(await head()).toBe(revision);
    await expect(
      f.memory.ingestCapture(owner, { ...next, idempotencyKey: "stale" }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    expect(await head()).toBe(revision);
  });
  it("inherits binding across replacement identity and records dependent item deletion with capture deletion", async () => {
    const f = await native();
    await bind("capture", f.capture.entityId, "old-source", 2);
    await bind("memory", f.object.entityId, "old-item", 9);
    const futurePayload = {
      kind: "future_item" as const,
      subject: "合成事项",
      value: "甲负责十六日交付。",
      dueAt: null,
      status: "open" as const,
      epistemicKind: "reported" as const,
      confidence,
      terms: {
        project: null,
        responsible: { entity: null, attribution: "unresolved" as const },
        recipient: null,
        deliverable: null,
        completionCriterion: null,
        occurrence: "synthetic-round",
        strength: "unresolved" as const,
        changeAuthority: "unresolved" as const,
        time: null,
      },
    };
    const prior = await f.memory.commitMemory(owner, {
      ...f.write,
      payload: futurePayload,
      idempotencyKey: "future",
    });
    await bind("memory", prior.entityId, "old-item", 9);
    const freshCapture = await f.memory.ingestCapture(owner, {
      streamId: "correction",
      sequence: 0,
      scope: "work",
      text: "乙负责十九日交付。",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: "fresh",
    });
    const freshEvent = await f.memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成更正",
        text: "乙负责十九日交付。",
        occurredAt: null,
        attribution: "user",
      },
      sourceRefs: [
        {
          captureId: freshCapture.entityId,
          revision: 1,
          quote: "乙负责十九日交付。",
        },
      ],
      derivedFrom: [],
      idempotencyKey: "fresh-event",
    });
    const replacement = await f.memory.commitMemory(owner, {
      ...f.write,
      derivedFrom: [{ objectId: freshEvent.entityId, revision: 1 }],
      idempotencyKey: "replacement",
      transition: {
        kind: "source_correction",
        prior: { objectId: prior.entityId, revision: 1 },
      },
      payload: { ...futurePayload, value: "乙负责十九日交付。" },
    });
    expect(
      (await bindings()).some(
        (r) =>
          r.target_id === replacement.entityId && r.origin_id === "old-item",
      ),
    ).toBe(true);
    expect(
      (await restrictions()).find((r) => r.entity_type === "item"),
    ).toMatchObject({ invalid_through_revision: 9, deleted: false });
    await f.memory.deleteCapture(
      owner,
      freshCapture.entityId,
      "delete-correction",
    );
    await f.memory.deleteCapture(owner, f.capture.entityId, "delete");
    expect(
      (await restrictions()).map((r) => [r.entity_type, r.deleted]),
    ).toEqual([
      ["item", true],
      ["source", true],
    ]);
    await expect(
      f.memory.getMemory(owner, replacement.entityId),
    ).rejects.toMatchObject({ status: 404 });
    const revision = await head();
    await f.memory.deleteCapture(owner, f.capture.entityId, "delete");
    expect(await head()).toBe(revision);
  });
  it("rolls back domain correction and new history when restriction persistence fails", async () => {
    const f = await native();
    await bind("capture", f.capture.entityId, "old-source");
    const broken: Database = {
      ...db,
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async (sql, params) => {
              if (sql.startsWith("UPDATE pcl_legacy_lifecycle_heads"))
                throw Error("Synthetic lifecycle write failure");
              return tx.query(sql, params);
            },
          }),
        ),
    };
    await expect(
      new MemoryService(broken).ingestCapture(owner, {
        captureId: f.capture.entityId,
        baseRevision: 1,
        streamId: "synthetic",
        sequence: 0,
        scope: "work",
        text: "乙负责十九日交付。",
        speaker: "user",
        occurredAt: null,
        idempotencyKey: "failed",
      }),
    ).rejects.toThrow("Synthetic lifecycle write failure");
    expect(
      (await f.memory.getCapture(owner, f.capture.entityId)).revision,
    ).toBe(1);
    expect(await restrictions()).toEqual([]);
    expect(await head()).toBe(0);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_capture_versions WHERE owner_id=$1 AND revision=2",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });
  it("records current memory revisions atomically and keeps their retries idempotent", async () => {
    const f = await native();
    await bind("memory", f.object.entityId, "old-item", 5);
    const write = {
      ...f.write,
      objectId: f.object.entityId,
      baseRevision: 1,
      idempotencyKey: "revise-bound",
      payload: {
        ...f.write.payload,
        value: "更正后的合成解释。",
      } as MemoryWrite["payload"],
    };
    const result = await f.memory.commitMemory(owner, write);
    expect(result.revision).toBe(2);
    expect(await restrictions()).toHaveLength(1);
    expect((await restrictions())[0]).toMatchObject({
      entity_type: "item",
      entity_id: "old-item",
      invalid_through_revision: 5,
      deleted: false,
    });
    const revision = await head();
    await f.memory.commitMemory(owner, write);
    expect(await head()).toBe(revision);
  });
  it("does not create legacy restrictions for unbound native data or another owner's matching origin", async () => {
    const f = await native();
    const foreign = await native(other);
    await bind(
      "capture",
      foreign.capture.entityId,
      "same-origin",
      1,
      "default",
      other,
    );
    await f.memory.deleteCapture(owner, f.capture.entityId, "delete");
    expect(await restrictions()).toEqual([]);
    expect(
      (await new MemoryService(db).getCapture(other, foreign.capture.entityId))
        .revision,
    ).toBe(1);
    expect(await bindings("default", other)).toHaveLength(1);
  });
  it("refuses incomplete portable exports when active data contains origin bindings", async () => {
    const f = await native();
    await bind("capture", f.capture.entityId, "old-source");
    await expect(
      new PortabilityService(db).export(owner),
    ).rejects.toMatchObject({
      code: "portable_package_invalid",
      status: 400,
    });
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("blocks a disguised isolated dataset even if its migration run and raw archive are removed", async () => {
    const f = await preparation();
    await db.query("DELETE FROM pcl_legacy_migration_runs WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    await db.query("DELETE FROM pcl_legacy_records WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    const renamed = "synthetic-disguised";
    // Re-key by copying only a dataset and its binding; no production activation is exercised.
    await db.query("INSERT INTO pcl_datasets(owner_id,id) VALUES($1,$2)", [
      owner.ownerId,
      renamed,
    ]);
    await db.query(
      "INSERT INTO pcl_legacy_origin_bindings SELECT owner_id,$2,origin_type,origin_id,origin_revision,target_kind,target_id,target_revision FROM pcl_legacy_origin_bindings WHERE owner_id=$1 AND dataset_id=$3",
      [owner.ownerId, renamed, f.dataset],
    );
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl',active_dataset_id=$2,mode='active',maintenance_token=NULL WHERE owner_id=$1",
      [owner.ownerId, renamed],
    );
    await expect(new MemoryService(db).listMemory(owner)).rejects.toMatchObject(
      { code: "dataset_route_unavailable" },
    );
  });
  it("appends v17 without inventing old bindings and enforces owner dataset constraints", async () => {
    const pg = new PGlite();
    await pg.waitReady;
    const uninitialized: Database = {
      async query<T>(sql: string, params: unknown[] = []) {
        const r = await pg.query<T>(sql, params);
        return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
      },
      async transaction(fn) {
        return pg.transaction(async (client) => {
          const tx: Database = {
            async query<T>(sql: string, params: unknown[] = []) {
              const r = await client.query<T>(sql, params);
              return {
                rows: r.rows,
                rowCount: r.affectedRows ?? r.rows.length,
              };
            },
            async transaction(nested) {
              return nested(tx);
            },
          };
          return fn(tx);
        });
      },
      async close() {
        await pg.close();
      },
    };
    try {
      await uninitialized.transaction((tx) =>
        runMigrations(tx, migrations.slice(0, 16)),
      );
      await uninitialized.query(
        "INSERT INTO users(id,email,password_hash,name) VALUES('v16','v16@example.test','fixture','Synthetic')",
      );
      await uninitialized.query(
        "INSERT INTO pcl_datasets(owner_id,id) VALUES('v16','default')",
      );
      await uninitialized.transaction((tx) => runMigrations(tx));
      expect(
        (await uninitialized.query("SELECT * FROM pcl_legacy_origin_bindings"))
          .rows,
      ).toEqual([]);
      await expect(
        uninitialized.query(
          "INSERT INTO pcl_legacy_origin_bindings VALUES('v16','missing','source','x',1,'capture','y',1)",
        ),
      ).rejects.toThrow();
      await expect(
        uninitialized.query(
          "INSERT INTO pcl_legacy_origin_bindings VALUES('v16','default','source','x',0,'capture','y',1)",
        ),
      ).rejects.toThrow();
      await uninitialized.query(
        "INSERT INTO pcl_legacy_origin_bindings VALUES('v16','default','source','x',1,'capture','y',1)",
      );
      await uninitialized.query(
        "DELETE FROM pcl_datasets WHERE owner_id='v16'",
      );
      expect(
        (await uninitialized.query("SELECT * FROM pcl_legacy_origin_bindings"))
          .rows,
      ).toEqual([]);
    } finally {
      await uninitialized.close?.();
    }
  });
});
