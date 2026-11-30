import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService } from "../src/server/core";
import { MemoryService } from "../src/server/context-layer/memory";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import {
  LegacyMigrationService,
  type PreparationRef,
} from "../src/server/context-layer/legacy-migration";
import { LegacyLifecycleService } from "../src/server/context-layer/legacy-lifecycle";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  parseBundle,
  encode,
  sha,
  type Manifest,
} from "../src/server/context-layer/portable-format";
import type { PortableBundle } from "../src/shared/portability";
import type { Actor } from "../src/shared/types";

// Real preparation service, synthetic input, isolated restore. No route fixture,
// no copy to default, no provider calls or activation operation.
let db: Database, owner: Actor, other: Actor;
const limits = {
  maxRecords: 2000,
  metadataBytes: 16777216,
  mediaBytes: 67108864,
};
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
async function fixture(now?: () => Date, ttlMs?: number) {
  const legacy = new ContextService(db);
  const source = (
    await legacy.importSource(owner, {
      title: "合成讨论",
      content: "甲负责十六日交付。",
      scope: "work",
    })
  ).source;
  await legacy.createItem(owner, {
    kind: "commitment",
    subject: "合成项目",
    value: "甲负责十六日交付。",
    scope: "work",
    status: "open",
    sourceIds: [source.id],
    evidenceQuote: "甲负责十六日交付。",
  });
  const ticket = await new MaintenanceService(db).enter(owner, {
    token: randomUUID(),
    epoch: 1,
  });
  const migration = new LegacyMigrationService(db, { now, ttlMs });
  const report = await migration.preview(owner, ticket);
  const run = await migration.prepare(owner, {
    maintenance: ticket,
    snapshotToken: report.snapshotToken,
  });
  return {
    source,
    ref: { runId: run.runId, maintenance: ticket } satisfies PreparationRef,
    migration,
    portable: new PortabilityService(db, { now }),
    dataset: `migrate:${run.runId}`,
  };
}
async function rows(table: string, dataset: string) {
  return (
    await db.query(
      `SELECT to_jsonb(t)-'owner_id'-'dataset_id' AS data FROM ${table} t WHERE owner_id=$1 AND dataset_id=$2 ORDER BY (to_jsonb(t)-'owner_id'-'dataset_id')::text`,
      [owner.ownerId, dataset],
    )
  ).rows;
}
async function restoredDataset(id: string) {
  return (
    await db.query<{ dataset_id: string }>(
      "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
      [owner.ownerId, id],
    )
  ).rows[0].dataset_id;
}
async function state() {
  return (
    await db.query(
      "SELECT backend,mode,active_dataset_id,write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0];
}
async function clones() {
  return (
    await db.query(
      "SELECT id FROM pcl_datasets WHERE owner_id=$1 AND id LIKE 'restore:%'",
      [owner.ownerId],
    )
  ).rows;
}
function rewriteManifest(bundle: PortableBundle, patch: (m: Manifest) => void) {
  const files: PortableBundle["files"] = bundle.files.map((f) => ({
    path: f.path,
    bytes: new Uint8Array(f.bytes),
  }));
  const m = JSON.parse(new TextDecoder().decode(files[0].bytes)) as Manifest;
  patch(m);
  files[0].bytes = encode(m);
  return { files };
}

describe("preparation bound formal portable archive", () => {
  it("exports and restores the real prepared dataset while default and legacy stay unchanged", async () => {
    const f = await fixture(),
      route = await state();
    const old = (
      await db.query(
        "SELECT to_jsonb(t) AS data FROM context_sources t WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows;
    const bundle = await f.portable.exportPrepared(owner, f.ref);
    const parsed = parseBundle(bundle, limits);
    expect(parsed.manifest.format_version).toBe(2);
    expect(JSON.stringify(parsed.manifest)).not.toContain(
      f.ref.maintenance.token,
    );
    const receipt = (
      await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
        owner.ownerId,
      ])
    ).rows[0];
    expect(receipt.preparation_run_id).toBe(f.ref.runId);
    expect(receipt.digest).toBe(sha(bundle.files[0].bytes));
    const run = await f.portable.restorePrepared(owner, bundle, f.ref);
    expect(run.status).toBe("verified_isolated");
    expect(run.active).toBe(false);
    const target = await restoredDataset(run.runId);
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
      expect(await rows(table, target)).toEqual(await rows(table, f.dataset));
    expect(await rows("pcl_captures", "default")).toEqual([]);
    expect(await rows("pcl_objects", "default")).toEqual([]);
    expect(
      (
        await db.query(
          "SELECT to_jsonb(t) AS data FROM context_sources t WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual(old);
    expect(await state()).toEqual(route);
    expect(await f.portable.inspect(owner, run.runId)).toEqual(run);
    expect(await f.portable.restorePrepared(owner, bundle, f.ref)).toEqual(run);
    expect(await clones()).toHaveLength(1);
    expect(await rows("pcl_jobs", target)).toEqual([]);
    await expect(
      new MemoryService(db).getCapture(owner, "synthetic-unavailable"),
    ).rejects.toMatchObject({ code: "owner_maintenance" });
  });
  it.each([
    "client",
    "limited",
    "foreign_owner",
    "wrong_run",
    "wrong_ticket",
    "extra_dataset",
  ])("rejects %s at the preparation boundary", async (mode) => {
    const f = await fixture();
    let actor = owner;
    const ref = { ...f.ref, maintenance: { ...f.ref.maintenance } };
    if (mode === "client") actor = { ...owner, clientId: "synthetic-client" };
    if (mode === "limited") actor = { ...owner, scopes: ["work"] };
    if (mode === "foreign_owner") actor = other;
    if (mode === "wrong_run") ref.runId = randomUUID();
    if (mode === "wrong_ticket") ref.maintenance.token = randomUUID();
    if (mode === "extra_dataset") Object.assign(ref, { datasetId: "default" });
    await expect(f.portable.exportPrepared(actor, ref)).rejects.toThrow();
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("refuses inspection JSON, substituted instance and forged package digest", async () => {
    const f = await fixture();
    const bundle = await f.portable.exportPrepared(owner, f.ref);
    const inspection = await f.migration.exportPrepared(owner, f.ref);
    if (inspection.status !== "exported") throw Error("fixture");
    await expect(
      f.portable.restorePrepared(owner, { files: [inspection.file] }, f.ref),
    ).rejects.toThrow();
    for (const patch of [
      (m: Manifest) => {
        m.originInstance = randomUUID();
      },
      (m: Manifest) => {
        m.packageId = randomUUID();
      },
      (m: Manifest) => {
        m.exportedAt = "2026-01-01T00:00:00.000Z";
      },
    ])
      await expect(
        f.portable.restorePrepared(
          owner,
          rewriteManifest(bundle, patch),
          f.ref,
        ),
      ).rejects.toMatchObject({ code: "portable_origin_unverified" });
    expect(await clones()).toEqual([]);
  });
  it("cannot consume a normal active receipt as a preparation package", async () => {
    const portable = new PortabilityService(db);
    const normal = await portable.export(owner);
    const f = await fixture();
    await expect(
      portable.restorePrepared(owner, normal, f.ref),
    ).rejects.toMatchObject({ code: "portable_origin_unverified" });
    expect(await clones()).toEqual([]);
  });
  it.each(["cancel", "resume", "delete"])(
    "%s immediately revokes formal receipts and clears restored content",
    async (action) => {
      const f = await fixture();
      const bundle = await f.portable.exportPrepared(owner, f.ref);
      const run = await f.portable.restorePrepared(owner, bundle, f.ref);
      if (action === "cancel") await f.migration.cancel(owner, f.ref.runId);
      if (action === "resume")
        await new MaintenanceService(db).resume(owner, f.ref.maintenance);
      if (action === "delete")
        await new LegacyLifecycleService(db).delete(owner, {
          maintenance: f.ref.maintenance,
          entityType: "source",
          entityId: f.source.id,
          idempotencyKey: "synthetic-delete",
        });
      expect(await clones()).toEqual([]);
      expect(
        (
          await db.query(
            "SELECT status FROM pcl_export_receipts WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows[0].status,
      ).toBe("revoked");
      expect((await f.portable.inspect(owner, run.runId)).status).toBe(
        "rejected",
      );
      await expect(
        f.portable.restorePrepared(owner, bundle, f.ref),
      ).rejects.toThrow();
      if (action === "resume")
        await expect(f.portable.restore(owner, bundle)).rejects.toMatchObject({
          code: "portable_origin_unverified",
        });
    },
  );
  it.each(["source", "prepared", "restored"])(
    "a changed %s invalidates a previous verified copy",
    async (mode) => {
      const f = await fixture();
      const bundle = await f.portable.exportPrepared(owner, f.ref);
      const run = await f.portable.restorePrepared(owner, bundle, f.ref);
      if (mode === "source")
        await db.query(
          "UPDATE context_sources SET content='合成新内容' WHERE owner_id=$1",
          [owner.ownerId],
        );
      else
        await db.query(
          "UPDATE pcl_captures SET data=jsonb_set(data,'{body}','\"合成被改写正文\"'::jsonb) WHERE owner_id=$1 AND dataset_id=$2",
          [
            owner.ownerId,
            mode === "prepared" ? f.dataset : await restoredDataset(run.runId),
          ],
        );
      expect((await f.portable.inspect(owner, run.runId)).status).toBe(
        "rejected",
      );
      expect(await clones()).toEqual([]);
      if (mode !== "restored")
        await expect(f.portable.exportPrepared(owner, f.ref)).rejects.toThrow();
    },
  );
  it("cannot use an expired preparation even with a longer portability lifetime", async () => {
    let time = new Date("2026-10-12T04:00:00Z");
    const now = () => time;
    const f = await fixture(now, 1000);
    const bundle = await f.portable.exportPrepared(owner, f.ref);
    const run = await f.portable.restorePrepared(owner, bundle, f.ref);
    expect(run.expiresAt).toBe("2026-10-12T04:00:01.000Z");
    time = new Date("2026-10-12T04:00:02Z");
    expect((await f.portable.inspect(owner, run.runId)).status).toBe("expired");
    expect(await clones()).toEqual([]);
    await expect(f.portable.exportPrepared(owner, f.ref)).rejects.toMatchObject(
      { code: "migration_preparation_unavailable" },
    );
  });
  it("cancellation of restored copy keeps preparation intact and rejects duplicate promotion", async () => {
    const f = await fixture();
    const bundle = await f.portable.exportPrepared(owner, f.ref);
    const run = await f.portable.restorePrepared(owner, bundle, f.ref);
    expect((await f.portable.cancel(owner, run.runId)).status).toBe(
      "cancelled",
    );
    expect(
      (await f.portable.restorePrepared(owner, bundle, f.ref)).status,
    ).toBe("cancelled");
    expect((await f.migration.inspect(owner, f.ref.runId)).status).toBe(
      "prepared_isolated",
    );
    await expect(f.portable.inspect(other, run.runId)).rejects.toMatchObject({
      code: "restore_not_found",
    });
  });
  it("a restore insertion failure rolls back dataset and run", async () => {
    const f = await fixture(),
      bundle = await f.portable.exportPrepared(owner, f.ref);
    const wrap = (tx: Database): Database => ({
      query: async (sql, params) => {
        if (sql.startsWith("INSERT INTO pcl_legacy_origin_bindings SELECT"))
          throw Error("synthetic insertion failure");
        return tx.query(sql, params);
      },
      transaction: async (fn) => fn(wrap(tx)),
    });
    const failing: Database = {
      query: (sql, params) => db.query(sql, params),
      transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
    };
    await expect(
      new PortabilityService(failing).restorePrepared(owner, bundle, f.ref),
    ).rejects.toThrow("synthetic insertion failure");
    expect(await clones()).toEqual([]);
    expect(
      (
        await db.query("SELECT * FROM pcl_restore_runs WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    expect((await f.migration.inspect(owner, f.ref.runId)).status).toBe(
      "prepared_isolated",
    );
  });
  it("a change between collection and receipt prevents a stale formal export", async () => {
    const f = await fixture();
    let calls = 0;
    const racing: Database = {
      query: (sql, params) => db.query(sql, params),
      transaction: async (fn) => {
        const result = await db.transaction(fn);
        calls++;
        if (calls === 1)
          await new MaintenanceService(db).resume(owner, f.ref.maintenance);
        return result;
      },
    };
    await expect(
      new PortabilityService(racing).exportPrepared(owner, f.ref),
    ).rejects.toMatchObject({ code: "migration_maintenance_lost" });
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("a failed maintenance exit rolls back copy invalidation and routing", async () => {
    const f = await fixture(),
      bundle = await f.portable.exportPrepared(owner, f.ref);
    const run = await f.portable.restorePrepared(owner, bundle, f.ref),
      before = await state();
    const wrap = (tx: Database): Database => ({
      query: async (sql, params) => {
        if (sql.startsWith("UPDATE pcl_owner_routes SET mode='active'"))
          throw Error("synthetic resume failure");
        return tx.query(sql, params);
      },
      transaction: async (fn) => fn(wrap(tx)),
    });
    const failing: Database = {
      query: (sql, params) => db.query(sql, params),
      transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
    };
    await expect(
      new MaintenanceService(failing).resume(owner, f.ref.maintenance),
    ).rejects.toThrow("synthetic resume failure");
    expect(await state()).toEqual(before);
    expect(await clones()).toHaveLength(1);
    expect((await f.portable.inspect(owner, run.runId)).status).toBe(
      "verified_isolated",
    );
    expect(
      (
        await db.query(
          "SELECT status FROM pcl_export_receipts WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0].status,
    ).toBe("valid");
  });
  it("strict capacities reject the whole formal export", async () => {
    const f = await fixture();
    await expect(
      new PortabilityService(db, { maxRecords: 1 }).exportPrepared(
        owner,
        f.ref,
      ),
    ).rejects.toMatchObject({ code: "portable_limit_exceeded" });
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
});
