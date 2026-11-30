import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import {
  LegacyLifecycleService,
  recordLegacyRestriction,
} from "../src/server/context-layer/legacy-lifecycle";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import {
  MaintenanceService,
  type MaintenanceTicket,
} from "../src/server/context-layer/maintenance";
import { PortabilityService } from "../src/server/context-layer/portability";
import type { Actor } from "../src/shared/types";

// Synthetic data only. No activation, real personal content, provider or cloud call.
let db: Database, owner: Actor, other: Actor, at: Date;
let core: LegacyContext,
  lifecycle: LegacyLifecycleService,
  migration: LegacyMigrationService,
  maintenance: MaintenanceService;
const now = () => at;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  const make = async (): Promise<Actor> => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
      [id, `${id}@example.test`],
    );
    return { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  };
  owner = await make();
  other = await make();
  at = new Date("2026-10-12T04:00:00Z");
  core = new LegacyContext(db);
  lifecycle = new LegacyLifecycleService(db);
  migration = new LegacyMigrationService(db, { now });
  maintenance = new MaintenanceService(db);
});
async function fixture(actor = owner) {
  const imported = await core.importSource(actor, {
    title: "合成讨论",
    content: "合成项目由甲负责，十六日交付。",
    scope: "work",
  });
  const item = await core.createItem(actor, {
    kind: "commitment",
    subject: "合成项目",
    value: "合成项目由甲负责，十六日交付。",
    scope: "work",
    status: "open",
    sourceIds: [imported.source.id],
  });
  return { source: imported.source, item };
}
async function prepare() {
  const ticket = await maintenance.enter(owner, {
    token: randomUUID(),
    epoch: 1,
  });
  const report = await migration.preview(owner, ticket);
  const run = await migration.prepare(owner, {
    maintenance: ticket,
    snapshotToken: report.snapshotToken,
  });
  return { ticket, report, run };
}
async function archive(runId: string, ticket: MaintenanceTicket) {
  const result = await migration.exportPrepared(owner, {
    runId,
    maintenance: ticket,
  });
  if (result.status !== "exported")
    throw new Error("Invalid synthetic archive fixture");
  return result;
}
async function rows(table: string) {
  return (
    await db.query(`SELECT * FROM ${table} WHERE owner_id=$1`, [owner.ownerId])
  ).rows;
}

describe("legacy origin control and maintenance deletion", () => {
  it("persists content-free deletion through alias chains and cycles and vetoes old backup revival", async () => {
    const f = await fixture(),
      bundle = await core.exportBundle(owner);
    for (const [a, b] of [
      ["original", "middle"],
      ["middle", f.source.id],
      [f.source.id, "original"],
    ])
      await db.query(
        "INSERT INTO context_restore_ids(owner_id,entity_type,original_id,local_id) VALUES($1,'source',$2,$3)",
        [owner.ownerId, a, b],
      );
    await core.deleteSource(owner, f.source.id);
    const restrictions = await rows("pcl_legacy_restrictions");
    expect(
      restrictions
        .filter((r) => r.entity_type === "source")
        .map((r) => r.entity_id)
        .sort(),
    ).toEqual(["original", "middle", f.source.id].sort());
    expect(restrictions.every((r) => r.deleted)).toBe(true);
    expect(JSON.stringify(restrictions)).not.toContain(f.source.content);
    await db.query("DELETE FROM context_tombstones WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    await core.restoreBundle(owner, {
      ...bundle,
      sources: bundle.sources.map((s) => ({ ...s, revision: 9999 })),
      items: bundle.items.map((i) => ({ ...i, revision: 9999 })),
    });
    const result = await core.dashboard(owner);
    expect(result.sources).toEqual([]);
    expect(result.items).toEqual([]);
    expect((await core.dashboard(other)).sources).toEqual([]);
  });

  it("preserves local correction and refuses to refill a revised origin if its local row is missing", async () => {
    const f = await fixture(),
      bundle = await core.exportBundle(owner);
    await core.updateItem(owner, f.item.id, {
      value: "合成更正：乙负责，十九日交付。",
    });
    expect((await rows("pcl_legacy_restrictions"))[0]).toMatchObject({
      deleted: false,
      invalid_through_revision: 1,
    });
    const merge = await core.restoreBundle(owner, bundle);
    expect(merge.conflicts).toBeGreaterThan(0);
    expect((await core.listItems(owner))[0].value).toContain("十九日");
    await db.query("DELETE FROM context_items WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    await core.restoreBundle(owner, {
      ...bundle,
      items: bundle.items.map((i) => ({ ...i, revision: 99999 })),
    });
    expect(await core.listItems(owner)).toEqual([]);
  });

  it("deletes during maintenance atomically and invalidates preparation, export and old digest", async () => {
    const f = await fixture();
    const nativeBundle = await new PortabilityService(db, { now }).export(
      owner,
    );
    expect(nativeBundle.files.length).toBeGreaterThan(0);
    const { ticket, run, report } = await prepare(),
      exported = await archive(run.runId, ticket);
    const request = {
      maintenance: ticket,
      entityType: "source" as const,
      entityId: f.source.id,
      idempotencyKey: "delete-source",
    };
    const receipt = await lifecycle.delete(owner, request);
    expect(receipt).toMatchObject({ deleted: true, duplicate: false });
    expect(await lifecycle.delete(owner, request)).toEqual({
      ...receipt,
      duplicate: true,
    });
    expect(await maintenance.inspect(owner)).toMatchObject({
      mode: "maintenance",
      writeEpoch: ticket.epoch,
    });
    expect((await migration.inspect(owner, run.runId)).status).toBe("stale");
    expect(
      (await migration.inspectExport(owner, exported.exportId)).status,
    ).toBe("revoked");
    expect(await rows("pcl_legacy_records")).toEqual([]);
    expect(await rows("context_sources")).toEqual([]);
    expect(await rows("context_items")).toEqual([]);
    expect((await rows("pcl_export_receipts"))[0].status).toBe("revoked");
    await expect(
      migration.prepare(owner, {
        maintenance: ticket,
        snapshotToken: report.snapshotToken,
      }),
    ).resolves.toMatchObject({ status: "stale" });
    const next = await migration.preview(owner, ticket);
    expect(next.snapshotToken).not.toBe(report.snapshotToken);
    const fresh = await migration.prepare(owner, {
      maintenance: ticket,
      snapshotToken: next.snapshotToken,
    });
    expect(fresh.status).toBe("prepared_isolated");
  });

  it("refuses another owner's deletion target even with a valid local maintenance ticket", async () => {
    await fixture();
    const foreign = await fixture(other);
    const { ticket } = await prepare();
    await expect(
      lifecycle.delete(owner, {
        maintenance: ticket,
        entityType: "source",
        entityId: foreign.source.id,
        idempotencyKey: "cross-owner",
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await core.dashboard(other)).sources).toHaveLength(1);
    expect(await rows("pcl_legacy_control_requests")).toEqual([]);
  });

  it("keeps ordinary writes blocked and refuses mismatched, old or expanded deletion requests", async () => {
    const f = await fixture(),
      { ticket } = await prepare();
    await expect(core.deleteSource(owner, f.source.id)).rejects.toMatchObject({
      code: "owner_maintenance",
    });
    const request = {
      maintenance: ticket,
      entityType: "item" as const,
      entityId: f.item.id,
      idempotencyKey: "key",
    };
    for (const actor of [
      { ...owner, clientId: "agent" },
      { ...owner, grantId: randomUUID() },
      { ...owner, scopes: ["work"] },
      { ...owner, operations: ["read"] },
      other,
    ])
      await expect(lifecycle.delete(actor, request)).rejects.toMatchObject({
        status: actor === other ? 409 : 403,
      });
    await expect(
      lifecycle.delete(owner, { ...request, datasetId: "default" } as never),
    ).rejects.toMatchObject({ code: "invalid_legacy_control" });
    await expect(
      lifecycle.delete(owner, {
        ...request,
        maintenance: { ...ticket, epoch: 1 },
      }),
    ).rejects.toMatchObject({ code: "migration_maintenance_lost" });
    await lifecycle.delete(owner, request);
    await expect(
      lifecycle.delete(owner, { ...request, entityId: f.source.id }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    await maintenance.resume(owner, ticket);
    await expect(lifecycle.delete(owner, request)).rejects.toMatchObject({
      code: "migration_maintenance_lost",
    });
  });

  it("rolls back source deletion, control head and every copy invalidation if receipt persistence fails", async () => {
    const f = await fixture(),
      { ticket, run } = await prepare(),
      exported = await archive(run.runId, ticket);
    const failing: Database = {
      ...db,
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async (sql, params) => {
              if (sql.startsWith("INSERT INTO pcl_legacy_control_requests"))
                throw new Error("Synthetic write failure");
              return tx.query(sql, params);
            },
          }),
        ),
    };
    await expect(
      new LegacyLifecycleService(failing).delete(owner, {
        maintenance: ticket,
        entityType: "source",
        entityId: f.source.id,
        idempotencyKey: "failure",
      }),
    ).rejects.toThrow("Synthetic write failure");
    expect(await rows("context_sources")).toHaveLength(1);
    expect(await rows("context_items")).toHaveLength(1);
    expect(await rows("pcl_legacy_restrictions")).toEqual([]);
    expect((await migration.inspect(owner, run.runId)).status).toBe(
      "prepared_isolated",
    );
    expect(
      (await migration.inspectExport(owner, exported.exportId)).status,
    ).toBe("valid");
  });

  it("binds preview to the control head even when old business rows do not change", async () => {
    await fixture();
    const { ticket, report, run } = await prepare(),
      exported = await archive(run.runId, ticket);
    await db.transaction((tx) =>
      recordLegacyRestriction(
        tx,
        owner.ownerId,
        "source",
        "earlier-origin",
        0,
        true,
      ),
    );
    expect((await migration.preview(owner, ticket)).snapshotToken).not.toBe(
      report.snapshotToken,
    );
    expect((await migration.inspect(owner, run.runId)).status).toBe("stale");
    expect(
      (await migration.inspectExport(owner, exported.exportId)).status,
    ).toBe("revoked");
  });

  it("clips reintroduced old bodies using current restrictions when the old tombstone table is missing them", async () => {
    const f = await fixture();
    const raw = (await rows("context_sources"))[0];
    await core.deleteSource(owner, f.source.id);
    await db.query("DELETE FROM context_tombstones WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    await db.query(
      "INSERT INTO context_sources SELECT (jsonb_populate_record(NULL::context_sources,$1::jsonb)).*",
      [JSON.stringify(raw)],
    );
    const { ticket, run } = await prepare(),
      exported = await archive(run.runId, ticket);
    const body = new TextDecoder().decode(exported.file.bytes);
    expect(body).not.toContain(f.source.content);
    expect(body).toContain("lifecycle_deleted");
    const dataset = (await rows("pcl_legacy_migration_runs"))[0].dataset_id;
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_captures WHERE owner_id=$1 AND dataset_id=$2",
          [owner.ownerId, dataset],
        )
      ).rows,
    ).toEqual([]);
  });

  it("bounds alias closure and rolls back rather than acknowledging partial deletion", async () => {
    const f = await fixture();
    await db.query(
      "INSERT INTO context_restore_ids(owner_id,entity_type,original_id,local_id) SELECT $1,'source','alias-'||n::text,$2 FROM generate_series(1,1000) n",
      [owner.ownerId, f.source.id],
    );
    await expect(core.deleteSource(owner, f.source.id)).rejects.toMatchObject({
      code: "legacy_lifecycle_limit",
      status: 413,
    });
    expect(await rows("context_sources")).toHaveLength(1);
    expect(await rows("pcl_legacy_restrictions")).toEqual([]);
  });
});

describe("bounded complete legacy preparation inspection archive", () => {
  it("exports all prepared domain/origin records with exact byte digest and no current authority", async () => {
    await fixture();
    const { ticket, run } = await prepare(),
      exported = await archive(run.runId, ticket);
    expect(exported.digest).toBe(
      createHash("sha256").update(exported.file.bytes).digest("hex"),
    );
    const value = JSON.parse(new TextDecoder().decode(exported.file.bytes));
    expect(value).toMatchObject({
      format: "pcl-legacy-preparation",
      capability: "isolated_inspection_only",
      schemaVersion: 17,
      lifecycle: { authority: "snapshot_description_only" },
    });
    const all = await rows("pcl_legacy_records");
    expect(
      value.records.filter(
        (r: { type: string }) => r.type === "pcl_legacy_records",
      ),
    ).toHaveLength(all.length);
    expect(
      value.records.some(
        (r: { type: string }) => r.type === "pcl_object_versions",
      ),
    ).toBe(true);
    expect(
      value.records.some((r: { type: string }) => r.type === "pcl_commits"),
    ).toBe(true);
    expect(new TextDecoder().decode(exported.file.bytes)).not.toContain(
      "password_hash",
    );
    expect(
      (await migration.inspectExport(owner, exported.exportId)).status,
    ).toBe("valid");
    await expect(
      migration.exportPrepared(other, {
        runId: run.runId,
        maintenance: ticket,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      migration.inspectExport(other, exported.exportId),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      new PortabilityService(db, { now }).restore(owner, {
        files: [exported.file],
      }),
    ).rejects.toMatchObject({ code: "portable_package_invalid" });
  });

  it.each([
    "cancel",
    "resume",
    "expiry",
    "tamper",
    "report-tamper",
    "runtime-tamper",
  ])("revokes prepared inspection credentials on %s", async (reason) => {
    await fixture();
    const { ticket, run } = await prepare(),
      exported = await archive(run.runId, ticket);
    if (reason === "cancel") await migration.cancel(owner, run.runId);
    if (reason === "resume") await maintenance.resume(owner, ticket);
    if (reason === "expiry") at = new Date("2026-10-14T04:00:00Z");
    if (reason === "tamper")
      await db.query(
        "UPDATE pcl_legacy_records SET data=data||'{\"untrusted\":true}'::jsonb WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (reason === "runtime-tamper")
      await db.query(
        "INSERT INTO pcl_jobs(owner_id,dataset_id,sequence,scope) SELECT owner_id,dataset_id,sequence,'work' FROM pcl_commits WHERE owner_id=$1 LIMIT 1",
        [owner.ownerId],
      );
    if (reason === "report-tamper")
      await db.query(
        "UPDATE pcl_legacy_migration_runs SET report=report||'{\"untrusted\":true}'::jsonb WHERE owner_id=$1",
        [owner.ownerId],
      );
    expect(
      (await migration.inspectExport(owner, exported.exportId)).status,
    ).toBe("revoked");
    if (reason !== "resume")
      expect(
        await migration.exportPrepared(owner, {
          runId: run.runId,
          maintenance: ticket,
        }),
      ).toMatchObject({ status: "unavailable", active: false });
    expect(await rows("pcl_legacy_records")).toEqual([]);
  });

  it("refuses client/grant export and rolls back when the export receipt cannot be saved", async () => {
    await fixture();
    const { ticket, run } = await prepare();
    for (const extra of [
      { clientId: "synthetic-agent" },
      { grantId: randomUUID() },
    ])
      await expect(
        migration.exportPrepared(
          { ...owner, ...extra },
          { runId: run.runId, maintenance: ticket },
        ),
      ).rejects.toMatchObject({ status: 403 });
    const broken: Database = {
      ...db,
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async (sql, params) => {
              if (sql.startsWith("INSERT INTO pcl_legacy_exports"))
                throw new Error("Synthetic archive failure");
              return tx.query(sql, params);
            },
          }),
        ),
    };
    await expect(
      new LegacyMigrationService(broken, { now }).exportPrepared(owner, {
        runId: run.runId,
        maintenance: ticket,
      }),
    ).rejects.toThrow("Synthetic archive failure");
    expect(await rows("pcl_legacy_exports")).toEqual([]);
    expect((await migration.inspect(owner, run.runId)).status).toBe(
      "prepared_isolated",
    );
  });

  it("rejects oversized complete archives without issuing a receipt or consuming a prepared run", async () => {
    await fixture();
    const { ticket, run } = await prepare();
    await expect(
      new LegacyMigrationService(db, { now, metadataBytes: 1 }).exportPrepared(
        owner,
        { runId: run.runId, maintenance: ticket },
      ),
    ).rejects.toMatchObject({ code: "migration_limit_exceeded", status: 413 });
    expect(await rows("pcl_legacy_exports")).toEqual([]);
    expect((await migration.inspect(owner, run.runId)).status).toBe(
      "prepared_isolated",
    );
  });
});
