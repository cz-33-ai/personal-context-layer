import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import { MemoryService } from "../src/server/context-layer/memory";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import {
  legacyTables,
  planLegacy,
  type LegacyRow,
} from "../src/server/context-layer/legacy-mapping";
import type { Actor } from "../src/shared/types";

const at = new Date("2026-10-11T01:00:00Z");
function source(
  content = "合成讨论：完成演示。",
  overrides: Record<string, unknown> = {},
): LegacyRow {
  return {
    type: "context_sources",
    data: {
      id: "source",
      title: "合成资料",
      content,
      content_hash: createHash("sha256").update(content).digest("hex"),
      scope: "work",
      status: "active",
      captured_at: "2020-01-01T00:00:00Z",
      ...overrides,
    },
  };
}
function item(overrides: Record<string, unknown> = {}): LegacyRow {
  return {
    type: "context_items",
    data: {
      id: "item",
      kind: "commitment",
      subject: "合成交付",
      value: "完成演示",
      status: "open",
      scope: "work",
      revision: 1,
      evidence_kind: "user_confirmed",
      source_ids: ["source"],
      evidence_quote: "完成演示",
      valid_from: null,
      valid_until: "2026-10-19T00:00:00Z",
      ...overrides,
    },
  };
}
const plan = (rows: LegacyRow[]) => planLegacy(rows, "a".repeat(64), at, true);

describe("deterministic legacy mapping", () => {
  it("keeps old confirmation and expiry as old labels, with unknown terms and import-time event", () => {
    const p = plan([source(), item()]);
    const future = p.objects.find((o) => o.payload.kind === "future_item")!;
    expect(future.payload).toMatchObject({
      dueAt: null,
      status: "open",
      epistemicKind: "reported",
      terms: {
        responsible: { entity: null, attribution: "unresolved" },
        time: null,
        completionEvidence: "unresolved",
      },
    });
    expect(p.objects[0].payload).toMatchObject({
      kind: "event",
      occurredAt: at.toISOString(),
      attribution: "user",
    });
    expect(p.captures[0].data).toMatchObject({
      occurredAt: null,
      speaker: "unknown",
    });
    expect(p.records[1].data.valid_until).toBe("2026-10-19T00:00:00Z");
    expect(p.records[1].disposition).toBe("preserved_pending");
  });
  it.each(["done", "cancelled", "superseded", "disputed"])(
    "does not reopen %s or fabricate a completion",
    (status) => {
      const p = plan([source(), item({ status })]);
      expect(p.objects.some((o) => o.payload.kind === "future_item")).toBe(
        false,
      );
      expect(p.objects[1].payload.kind).toBe("assertion");
      expect(p.records[1].disposition).toBe("preserved_pending");
      expect(p.objects[1].superseded).toBe(
        ["superseded", "disputed"].includes(status),
      );
    },
  );
  it.each(["preference", "project", "relationship", "episode"])(
    "keeps %s reported without guessing a project phase",
    (kind) => {
      expect(
        plan([source(), item({ kind, status: "active" })]).objects[1].payload,
      ).toMatchObject({
        kind: "assertion",
        facet: "fact",
        epistemicKind: "reported",
      });
    },
  );
  it("preserves long valid legacy values rather than truncating or rejecting them", () => {
    const value = "文".repeat(12000);
    const p = plan([item({ value, source_ids: [] })]);
    expect(p.report.status).toBe("reviewable");
    expect(p.records[0].data.value).toBe(value);
    expect(p.objects).toHaveLength(1);
    expect(p.records[0].disposition).toBe("preserved_pending");
  });
  it("rejoins Unicode fragments exactly and leaves a cross-boundary quote pending", () => {
    const content = "文".repeat(9999) + "😀结尾";
    const p = plan([
      source(content),
      item({ evidence_quote: "文😀", value: "结尾" }),
    ]);
    expect(
      p.captures
        .filter((c) => c.data.speaker === "unknown")
        .map((c) => c.data.text)
        .join(""),
    ).toBe(content);
    expect(p.objects[1].sourceRefs).toHaveLength(1);
    expect(p.records[1].reasons.some((r) => r.includes("跨分片"))).toBe(true);
  });
  it("keeps missing and repeated quotes pending without choosing arbitrary evidence", () => {
    const p = plan([
      source("完成演示，完成演示"),
      item({ source_ids: ["source", "missing"] }),
    ]);
    expect(p.objects[1].sourceRefs).toHaveLength(1);
    expect(p.records[1].reasons.join()).toMatch(/多个匹配/);
    expect(p.records[1].reasons.join()).toMatch(/来源缺失/);
  });
  it("blocks cross-scope evidence, invalid source hashes and unknown source states", () => {
    expect(
      plan([source(undefined, { scope: "personal" }), item()]).report.status,
    ).toBe("blocked");
    expect(
      plan([source(undefined, { content_hash: "wrong" }), item()]).report
        .status,
    ).toBe("blocked");
    const p = plan([source(undefined, { status: "unknown" })]);
    expect(p.records[0].disposition).toBe("conflict");
    expect(p.records[0].data.content).toBeTruthy();
  });
  it("follows tombstones through restore alias chains before reading current or historic bodies", () => {
    const rows: LegacyRow[] = [
      source("SECRET"),
      item({ value: "SECRET", evidence_quote: "SECRET" }),
      {
        type: "context_tombstones",
        data: { entity_type: "source", entity_id: "origin", revision: 1 },
      },
      {
        type: "context_restore_ids",
        data: {
          entity_type: "source",
          original_id: "middle",
          local_id: "source",
        },
      },
      {
        type: "context_restore_ids",
        data: {
          entity_type: "source",
          original_id: "origin",
          local_id: "middle",
        },
      },
      {
        type: "context_revisions",
        data: {
          item_id: "item",
          revision: 1,
          snapshot: { value: "SECRET", scope: "work" },
        },
      },
      {
        type: "context_audit",
        data: { entity_id: "item", metadata: { value: "SECRET" } },
      },
      {
        type: "context_jobs",
        data: { source_id: "source", error: "SECRET", lease_token: "TOKEN" },
      },
      {
        type: "context_proposals",
        data: { item_id: "item", payload: { value: "SECRET" }, scope: "work" },
      },
    ];
    const p = plan(rows);
    expect(JSON.stringify(p)).not.toContain("SECRET");
    expect(JSON.stringify(p)).not.toContain("TOKEN");
    expect(p.objects).toEqual([]);
    expect(p.records[0].disposition).toBe("excluded");
  });
  it("reports history gaps without filling versions and blocks malformed history", () => {
    const p = plan([
      item({ revision: 3, source_ids: [] }),
      {
        type: "context_revisions",
        data: { item_id: "item", revision: 1, snapshot: { scope: "work" } },
      },
    ]);
    expect(p.records[0].reasons.join()).toContain("版本缺口");
    expect(p.records[1].data.revision).toBe(1);
    expect(
      plan([
        {
          type: "context_revisions",
          data: { item_id: "item", revision: -1, snapshot: [] },
        },
      ]).report.status,
    ).toBe("blocked");
  });
  it("rejects nonempty targets and complete-plan capacity overflow", () => {
    expect(
      planLegacy([source()], "a".repeat(64), at, false).report.status,
    ).toBe("blocked");
    expect(
      planLegacy([source()], "a".repeat(64), at, true, 2).report.status,
    ).toBe("blocked");
    expect(
      planLegacy([source()], "a".repeat(64), at, true, 2000, 100).report.status,
    ).toBe("blocked");
  });
});

let db: Database, owner: Actor, other: Actor, clock: Date;
let service: LegacyMigrationService,
  legacy: LegacyContext,
  maintenance: MaintenanceService;
async function seed(actor = owner) {
  const { source: s } = await legacy.importSource(actor, {
    title: "合成资料",
    content: "完成演示",
    scope: "work",
    idempotencyKey: randomUUID(),
  });
  const i = await legacy.createItem(actor, {
    kind: "commitment",
    subject: "合成交付",
    value: "完成演示",
    scope: "work",
    sourceIds: [s.id],
    evidenceQuote: "完成演示",
    validUntil: "2026-10-19T00:00:00Z",
  });
  await legacy.proposeUpdate(actor, {
    operation: "update",
    itemId: i.id,
    value: "核对后完成",
    idempotencyKey: randomUUID(),
  });
  return { s, i };
}
async function prepare(actor = owner) {
  const preview = await service.preview(actor);
  const state = await maintenance.inspect(actor);
  const ticket = await maintenance.enter(actor, {
    token: randomUUID(),
    epoch: state.writeEpoch,
  });
  const input = { maintenance: ticket, snapshotToken: preview.snapshotToken };
  return { run: await service.prepare(actor, input), ticket, input };
}
async function legacySnapshot(actor = owner) {
  const rows: unknown[] = [];
  for (const t of legacyTables)
    rows.push(
      (
        await db.query(
          `SELECT * FROM ${t} WHERE owner_id=$1 ORDER BY to_jsonb(${t})::text`,
          [actor.ownerId],
        )
      ).rows,
    );
  return rows;
}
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
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'unused','Synthetic')",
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
  clock = at;
  service = new LegacyMigrationService(db, { now: () => clock });
  legacy = new LegacyContext(db);
  maintenance = new MaintenanceService(db);
});
describe("owner-bound isolated legacy preparation", () => {
  it("previews without modifying legacy truth or calling a provider", async () => {
    await seed();
    const before = await legacySnapshot();
    const a = await service.preview(owner),
      b = await service.preview(owner);
    expect(a.snapshotToken).toBe(b.snapshotToken);
    expect(a.counts.context_items).toBe(1);
    expect(a.reviewRecords).toBe(2);
    expect(await legacySnapshot()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_legacy_migration_runs")).rows,
    ).toEqual([]);
    expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual([]);
  });
  it("requires full trusted management and a current server snapshot/maintenance ticket", async () => {
    await seed();
    const report = await service.preview(owner);
    await expect(
      service.preview({ ...owner, scopes: ["work"] }),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      service.preview({ ...owner, operations: ["read"] }),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await expect(
      service.prepare(owner, {
        maintenance: { token: randomUUID(), epoch: 1 },
        snapshotToken: report.snapshotToken,
      }),
    ).rejects.toMatchObject({ code: "migration_maintenance_lost" });
    const ticket = await maintenance.enter(owner, {
      token: randomUUID(),
      epoch: 1,
    });
    await expect(service.preview(owner)).rejects.toMatchObject({
      code: "owner_maintenance",
    });
    await expect(
      service.prepare(owner, {
        maintenance: ticket,
        snapshotToken: "b".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "migration_source_changed" });
    await expect(
      service.prepare(owner, {
        maintenance: ticket,
        snapshotToken: report.snapshotToken,
        dataset: "default",
      } as never),
    ).rejects.toMatchObject({ code: "invalid_migration" });
  });
  it("writes every legacy row into isolation, keeps history/journals closed, and is idempotent", async () => {
    const { s } = await seed();
    await db.query(
      "INSERT INTO context_restore_ids(owner_id,entity_type,original_id,local_id) VALUES($1,'source','origin',$2)",
      [owner.ownerId, s.id],
    );
    await db.query(
      "INSERT INTO context_tombstones(owner_id,entity_type,entity_id,revision) VALUES($1,'item','already-deleted',1)",
      [owner.ownerId],
    );
    await db.query(
      "UPDATE context_jobs SET lease_token='SECRET-LEASE',status='completed' WHERE owner_id=$1",
      [owner.ownerId],
    );
    const before = await legacySnapshot();
    const { run, input } = await prepare();
    expect(run).toMatchObject({ active: false, status: "prepared_isolated" });
    expect(await service.prepare(owner, input)).toEqual(run);
    const records = (
      await db.query("SELECT * FROM pcl_legacy_records WHERE owner_id=$1", [
        owner.ownerId,
      ])
    ).rows;
    expect(records).toHaveLength(before.flat().length);
    expect(new Set(records.map((r) => r.record_type))).toEqual(
      new Set(legacyTables),
    );
    expect(JSON.stringify(records)).not.toContain("SECRET-LEASE");
    const captures = (await db.query("SELECT * FROM pcl_captures")).rows;
    const objects = (await db.query("SELECT * FROM pcl_objects")).rows;
    expect(
      (await db.query("SELECT * FROM pcl_capture_versions")).rows,
    ).toHaveLength(captures.length);
    expect(
      (await db.query("SELECT * FROM pcl_object_versions")).rows,
    ).toHaveLength(objects.length);
    expect((await db.query("SELECT * FROM pcl_commits")).rows).toHaveLength(
      captures.length + objects.length,
    );
    expect((await db.query("SELECT * FROM pcl_jobs")).rows).toEqual([]);
    expect(
      (await db.query("SELECT * FROM pcl_future_completions")).rows,
    ).toEqual([]);
    expect(
      (await db.query("SELECT * FROM pcl_captures WHERE dataset_id='default'"))
        .rows,
    ).toEqual([]);
    await expect(
      new MemoryService(db).listMemory(owner, "work"),
    ).rejects.toMatchObject({ code: "owner_maintenance" });
    expect(await legacySnapshot()).toEqual(before);
  });
  it("cleans plaintext immediately on resume, invalidates old preparations, and leaves other owners alone", async () => {
    await seed();
    await seed(other);
    const a = await prepare(),
      b = await prepare(other);
    await maintenance.resume(owner, a.ticket);
    expect(await service.inspect(owner, a.run.runId)).toMatchObject({
      status: "stale",
      report: { details: [], detailsComplete: false },
    });
    expect(
      (
        await db.query("SELECT * FROM pcl_legacy_records WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_datasets WHERE owner_id=$1 AND id LIKE 'migrate:%'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    expect(await new MemoryService(db).listMemory(owner, "work")).toEqual([]);
    expect((await service.inspect(other, b.run.runId)).status).toBe(
      "prepared_isolated",
    );
    await expect(service.inspect(other, a.run.runId)).rejects.toMatchObject({
      code: "not_found",
    });
  });
  it("expires and cancels preparation without leaving personal report labels", async () => {
    await seed();
    const a = await prepare();
    clock = new Date(at.getTime() + 86400000);
    expect(await service.inspect(owner, a.run.runId)).toMatchObject({
      status: "expired",
      report: { details: [] },
    });
    expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual([]);
    await maintenance.resume(owner, a.ticket);
    const b = await prepare();
    expect(await service.cancel(owner, b.run.runId)).toMatchObject({
      status: "cancelled",
      report: { details: [] },
    });
    expect((await service.cancel(owner, b.run.runId)).status).toBe("cancelled");
    expect((await service.prepare(owner, b.input)).status).toBe("cancelled");
  });
  it("detects a changed server snapshot while maintenance remains current", async () => {
    await seed();
    const a = await prepare();
    await db.query(
      "UPDATE context_items SET value='changed' WHERE owner_id=$1",
      [owner.ownerId],
    );
    expect((await service.inspect(owner, a.run.runId)).status).toBe("stale");
    expect((await db.query("SELECT * FROM pcl_legacy_records")).rows).toEqual(
      [],
    );
  });
  it("refuses existing new truth and bounded snapshot overflow without partial writes", async () => {
    await seed();
    await new MemoryService(db).ingestCapture(owner, {
      streamId: "synthetic",
      sequence: 0,
      text: "new truth",
      speaker: "user",
      occurredAt: null,
      scope: "work",
      idempotencyKey: "new",
    });
    const preview = await service.preview(owner);
    expect(preview.status).toBe("blocked");
    const ticket = await maintenance.enter(owner, {
      token: randomUUID(),
      epoch: 1,
    });
    await expect(
      service.prepare(owner, {
        maintenance: ticket,
        snapshotToken: preview.snapshotToken,
      }),
    ).rejects.toMatchObject({ code: "migration_requires_review" });
    expect(
      (await db.query("SELECT * FROM pcl_legacy_migration_runs")).rows,
    ).toEqual([]);
    await maintenance.resume(owner, ticket);
    await expect(
      new LegacyMigrationService(db, { maxRecords: 1 }).preview(owner),
    ).rejects.toMatchObject({ code: "migration_limit_exceeded" });
    await expect(
      new LegacyMigrationService(db, { metadataBytes: 1 }).preview(owner),
    ).rejects.toMatchObject({ code: "migration_limit_exceeded" });
  });
  it("rolls back a failed preparation atomically without changing old data", async () => {
    await seed();
    const before = await legacySnapshot();
    const preview = await service.preview(owner);
    const ticket = await maintenance.enter(owner, {
      token: randomUUID(),
      epoch: 1,
    });
    const broken: Database = {
      query: db.query.bind(db),
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async (sql, params) => {
              if (sql.startsWith("INSERT INTO pcl_legacy_records"))
                throw Error("synthetic failure");
              return tx.query(sql, params);
            },
          }),
        ),
    };
    await expect(
      new LegacyMigrationService(broken).prepare(owner, {
        maintenance: ticket,
        snapshotToken: preview.snapshotToken,
      }),
    ).rejects.toThrow("synthetic failure");
    expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual([]);
    expect(
      (await db.query("SELECT * FROM pcl_datasets WHERE id LIKE 'migrate:%'"))
        .rows,
    ).toEqual([]);
    expect(
      (await db.query("SELECT * FROM pcl_legacy_migration_runs")).rows,
    ).toEqual([]);
    expect(await legacySnapshot()).toEqual(before);
  });
});
