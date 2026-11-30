import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createTestDatabase } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import { MemoryService } from "../src/server/context-layer/memory";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import type { Actor } from "../src/shared/types";

// Explicit synthetic records, in-memory PostgreSQL/PGlite, no external provider.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-migration-demo",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'synthetic-migration@example.test','unused','Synthetic')",
      [owner.ownerId],
    );
    const legacy = new LegacyContext(db),
      maintenance = new MaintenanceService(db);
    const migration = new LegacyMigrationService(db, {
      now: () => new Date("2026-10-11T00:00:00Z"),
    });
    const { source } = await legacy.importSource(owner, {
      title: "合成讨论",
      content: "合成计划：曹振准备交付材料，日期待核对。",
      scope: "work",
    });
    await legacy.createItem(owner, {
      kind: "commitment",
      subject: "合成交付",
      value: "准备交付材料",
      scope: "work",
      sourceIds: [source.id],
      evidenceQuote: "准备交付材料",
      validUntil: "2026-10-19T00:00:00Z",
    });
    await legacy.createItem(owner, {
      kind: "commitment",
      subject: "旧完成标签",
      value: "完成情况待核验",
      status: "done",
      scope: "work",
    });
    const before = await legacy.dashboard(owner);
    const preview = await migration.preview(owner);
    assert.equal(preview.status, "reviewable");
    const ticket = await maintenance.enter(owner, {
      token: randomUUID(),
      epoch: 1,
    });
    const run = await migration.prepare(owner, {
      maintenance: ticket,
      snapshotToken: preview.snapshotToken,
    });
    assert.equal(run.active, false);
    const rows = (
      await db.query<{
        payload: { kind: string; dueAt?: string | null; terms?: unknown };
      }>(
        "SELECT payload FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, `migrate:${run.runId}`],
      )
    ).rows;
    const futures = rows.filter((r) => r.payload.kind === "future_item");
    assert.equal(futures.length, 1);
    assert.equal(futures[0].payload.dueAt, null);
    assert.equal(
      (await db.query("SELECT * FROM pcl_future_completions")).rows.length,
      0,
    );
    await assert.rejects(new MemoryService(db).listMemory(owner), {
      code: "owner_maintenance",
    });
    await maintenance.resume(owner, ticket);
    const stale = await migration.inspect(owner, run.runId);
    assert.equal(stale.status, "stale");
    assert.deepEqual(stale.report.details, []);
    assert.equal(
      (await db.query("SELECT * FROM pcl_legacy_records")).rows.length,
      0,
    );
    assert.deepEqual(await legacy.dashboard(owner), before);
    assert.deepEqual(await new MemoryService(db).listMemory(owner), []);
    console.log(
      JSON.stringify(
        {
          synthetic: true,
          externalCalls: 0,
          oldSources: preview.counts.context_sources,
          oldItems: preview.counts.context_items,
          openFutureItems: futures.length,
          dueAt: null,
          completionReceipts: 0,
          preparedActive: false,
          afterResume: stale.status,
          oldWorkspaceUnchanged: true,
        },
        null,
        2,
      ),
    );
  } finally {
    await db.close?.();
  }
}
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
