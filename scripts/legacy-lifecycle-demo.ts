import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createTestDatabase } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import { LegacyLifecycleService } from "../src/server/context-layer/legacy-lifecycle";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import type { Actor } from "../src/shared/types";
// In-memory synthetic lifecycle demonstration; no provider or activation calls.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-legacy-lifecycle",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'legacy-lifecycle@example.test','unused','Synthetic')",
      [owner.ownerId],
    );
    const core = new LegacyContext(db),
      maintenance = new MaintenanceService(db),
      control = new LegacyLifecycleService(db);
    const migration = new LegacyMigrationService(db, {
      now: () => new Date("2026-10-12T04:00:00Z"),
    });
    const { source } = await core.importSource(owner, {
      title: "合成资料",
      content: "合成项目的交付讨论。",
      scope: "work",
    });
    await core.createItem(owner, {
      kind: "commitment",
      subject: "合成项目",
      value: "交付讨论",
      scope: "work",
      sourceIds: [source.id],
    });
    const oldBackup = await core.exportBundle(owner);
    const ticket = await maintenance.enter(owner, {
      token: randomUUID(),
      epoch: 1,
    });
    const preview = await migration.preview(owner, ticket);
    const run = await migration.prepare(owner, {
      maintenance: ticket,
      snapshotToken: preview.snapshotToken,
    });
    const exported = await migration.exportPrepared(owner, {
      maintenance: ticket,
      runId: run.runId,
    });
    assert.equal(exported.status, "exported");
    if (exported.status !== "exported")
      throw Error("Synthetic export unavailable");
    const request = {
      maintenance: ticket,
      entityType: "source" as const,
      entityId: source.id,
      idempotencyKey: "delete-synthetic-source",
    };
    const deleted = await control.delete(owner, request);
    assert.equal((await control.delete(owner, request)).duplicate, true);
    const receipt = await migration.inspectExport(owner, exported.exportId);
    assert.equal(receipt.status, "revoked");
    assert.equal((await migration.inspect(owner, run.runId)).status, "stale");
    await maintenance.resume(owner, ticket);
    // Simulate losing the older dataset-local tombstone table, not the independent control.
    await db.query("DELETE FROM context_tombstones WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    await core.restoreBundle(owner, oldBackup);
    const restored = await core.dashboard(owner);
    assert.equal(restored.sources.length, 0);
    assert.equal(restored.items.length, 0);
    console.log(
      JSON.stringify(
        {
          synthetic: true,
          database: "in_memory",
          externalCalls: 0,
          export: {
            bytes: exported.file.bytes.length,
            capability: "isolated_inspection_only",
            active: false,
          },
          maintenanceDeletion: deleted.deleted,
          duplicateReceipt: true,
          legacyRestrictionHead: deleted.lifecycleRevision,
          preparation: "stale",
          exportReceipt: receipt.status,
          oldBackupRevived: false,
          activationProvided: false,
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
    error instanceof Error ? error.message : "Synthetic lifecycle demo failed",
  );
  process.exitCode = 1;
});
