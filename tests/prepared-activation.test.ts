import { randomUUID } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { LegacyLifecycleService } from "../src/server/context-layer/legacy-lifecycle";
import { PortabilityService } from "../src/server/context-layer/portability";
import { PreparedActivationService } from "../src/server/context-layer/activation";
import { NativeWorkspaceService } from "../src/server/context-layer/workspace";
import {
  ensureOAuthSchema,
  getBearerActor,
  mcpResource,
} from "../src/server/oauth";
import {
  hashToken,
  opaqueToken,
  ensureAuthSchema,
  createSession,
  sessionCookie,
} from "../src/server/auth";
import { handleApi } from "../src/server/http";
import { handleMcp } from "../src/server/mcp";
import type { Actor } from "../src/shared/types";
import type { PreparedActivationInput } from "../src/shared/activation";
// Actual preparation/export/restore/activation services. Synthetic content only;
// no SQL selection of active dataset, no public activation route, no cloud proof.
let db: Database, owner: Actor, other: Actor;
const origin = "https://activation.example.test";
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
  await ensureOAuthSchema(db);
});
afterAll(async () => {
  await db.close?.();
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("OPENAI_API_KEY", "");
  async function actor() {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic activation')",
      [id, `${id}@example.test`],
    );
    return {
      ownerId: id,
      scopes: ["all"],
      operations: ["read", "manage"],
    } satisfies Actor;
  }
  owner = await actor();
  other = await actor();
});
async function fixture(actor = owner) {
  const legacy = new LegacyContext(db);
  const source = (
    await legacy.importSource(actor, {
      title: "【合成】项目讨论",
      content: "【合成】甲负责十六日交付。",
      scope: "work",
    })
  ).source;
  await legacy.createItem(actor, {
    kind: "commitment",
    subject: "合成项目",
    value: "【合成】甲负责十六日交付。",
    scope: "work",
    status: "open",
    sourceIds: [source.id],
    evidenceQuote: "【合成】甲负责十六日交付。",
  });
  const maintenance = await new MaintenanceService(db).enter(actor, {
    token: randomUUID(),
    epoch: 1,
  });
  const migration = new LegacyMigrationService(db);
  const preview = await migration.preview(actor, maintenance);
  const prepared = await migration.prepare(actor, {
    maintenance,
    snapshotToken: preview.snapshotToken,
  });
  const preparation = { runId: prepared.runId, maintenance };
  const portable = new PortabilityService(db);
  const bundle = await portable.exportPrepared(actor, preparation);
  const restore = await portable.restorePrepared(actor, bundle, preparation);
  const input: PreparedActivationInput = {
    preparationRunId: prepared.runId,
    restoreRunId: restore.runId,
    maintenance,
    acknowledgement: "unique_truth_forward_repair_only",
    idempotencyKey: randomUUID(),
  };
  return {
    source,
    migration,
    prepared,
    portable,
    restore,
    preparation,
    input,
    bundle,
  };
}
async function route(actor = owner) {
  return (
    await db.query<{
      backend: string;
      active_dataset_id: string;
      mode: string;
      write_epoch: number;
      maintenance_token: string | null;
    }>("SELECT * FROM pcl_owner_routes WHERE owner_id=$1", [actor.ownerId])
  ).rows[0];
}
async function grants() {
  const client = randomUUID();
  await db.query(
    "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES($1,'Synthetic activation client','[\"https://client.example.test/callback\"]')",
    [client],
  );
  const ids: {
    id: string;
    token: string;
    request: string;
    code: string;
    resource: string;
  }[] = [];
  for (const contract of ["legacy", "pcl-v2"] as const) {
    const id = randomUUID(),
      token = opaqueToken(),
      request = randomUUID(),
      code = randomUUID(),
      resource = mcpResource(undefined, contract);
    await db.query(
      'INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES($1,$2,$3,\'["work"]\',\'["read","propose"]\')',
      [id, owner.ownerId, client],
    );
    if (contract === "pcl-v2")
      await db.query(
        "INSERT INTO pcl_oauth_contracts(owner_id,grant_id,client_id,resource,contract) VALUES($1,$2,$3,$4,'pcl-v2')",
        [owner.ownerId, id, client, resource],
      );
    await db.query(
      "INSERT INTO oauth_tokens(token_hash,refresh_hash,grant_id,resource,expires_at,refresh_expires_at) VALUES($1,$2,$3,$4,now()+interval '1 hour',now()+interval '1 day')",
      [hashToken(token), hashToken(`${token}-refresh`), id, resource],
    );
    await db.query(
      "INSERT INTO oauth_codes(code_hash,grant_id,client_id,redirect_uri,code_challenge,resource,expires_at) VALUES($1,$2,$3,'https://client.example.test/callback','synthetic',$4,now()+interval '5 minutes')",
      [code, id, client, resource],
    );
    await db.query(
      `INSERT INTO oauth_requests(id,owner_id,session_hash,client_id,redirect_uri,code_challenge,scopes,operations,resource,expires_at) VALUES($1,$2,'synthetic-session',$3,'https://client.example.test/callback','synthetic','["work"]','["read","propose"]',$4,now()+interval '5 minutes')`,
      [request, owner.ownerId, client, resource],
    );
    ids.push({ id, token, request, code, resource });
  }
  return { old: ids[0], modern: ids[1] };
}
function failAt(sqlFragment: string): Database {
  function wrap(tx: Database): Database {
    return {
      async query<T>(sql: string, params?: unknown[]) {
        if (sql.includes(sqlFragment))
          throw Error("synthetic transaction interruption");
        return tx.query<T>(sql, params);
      },
      transaction: async (fn) => fn(wrap(tx)),
    };
  }
  return {
    query: (sql, params) => db.query(sql, params),
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
  };
}
describe("same-instance atomic prepared activation kernel", () => {
  it("admits the exact restored dataset, retires old business truth and routes new reads without SQL route fixtures", async () => {
    const f = await fixture();
    expect((await new NativeWorkspaceService(db).status(owner)).backend).toBe(
      "legacy",
    );
    const receipt = await new PreparedActivationService(db).activate(
      owner,
      f.input,
    );
    expect(receipt).toMatchObject({
      status: "activated",
      writeEpoch: 3,
      repairPolicy: "forward_only",
      trust: "same_instance_current_control",
      duplicate: false,
    });
    expect(await route()).toMatchObject({
      backend: "pcl",
      mode: "active",
      active_dataset_id: `restore:${f.restore.runId}`,
      write_epoch: 3,
      maintenance_token: null,
    });
    expect(
      (await new NativeWorkspaceService(db).snapshot(owner, "work")).captures
        .records.length,
    ).toBeGreaterThan(0);
    const p = await new ContextService(db).prepare(owner, {
      scope: "work",
      task: "继续合成项目",
      budget: 8000,
    });
    expect(p.status).toBe("prepared");
    if (p.status === "prepared") {
      expect(p.context.content).toContain("甲负责十六日交付");
      expect(p.context.content).not.toContain('"kind":"future_item"');
    }
    for (const table of [
      "context_sources",
      "context_items",
      "context_proposals",
      "context_revisions",
      "context_jobs",
      "context_audit",
      "context_idempotency",
    ]) {
      expect(
        (
          await db.query(`SELECT 1 FROM ${table} WHERE owner_id=$1`, [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual([]);
    }
    expect(
      (
        await db.query(
          "SELECT 1 FROM pcl_legacy_records WHERE owner_id=$1 AND dataset_id=$2",
          [owner.ownerId, (await route()).active_dataset_id],
        )
      ).rows.length,
    ).toBeGreaterThan(0);
    await expect(new LegacyContext(db).dashboard(owner)).rejects.toMatchObject({
      code: "legacy_route_retired",
    });
    await expect(
      new LegacyContext(db).importSource(owner, {
        title: "迟到旧页面",
        content: "合成",
        scope: "work",
      }),
    ).rejects.toMatchObject({ code: "legacy_route_retired" });
  });
  it("revokes old grants, tokens, codes and pending requests while preserving exact new contract rights", async () => {
    const f = await fixture(),
      g = await grants();
    await new PreparedActivationService(db).activate(owner, f.input);
    expect(
      await getBearerActor(
        db,
        new Request(`${origin}/mcp`, {
          headers: { Authorization: `Bearer ${g.old.token}` },
        }),
      ),
    ).toBeNull();
    const actor = await getBearerActor(
      db,
      new Request(`${origin}/mcp/v2`, {
        headers: { Authorization: `Bearer ${g.modern.token}` },
      }),
      "pcl-v2",
    );
    expect(actor).toMatchObject({
      scopes: ["work"],
      operations: ["read", "propose"],
    });
    const prepared = await new ContextService(db).prepare(actor!, {
      scope: "work",
      task: "获准 Agent 继续合成项目",
      budget: 8000,
    });
    expect(prepared.status).toBe("prepared");
    for (const [id, revoked] of [
      [g.old.id, true],
      [g.modern.id, false],
    ] as const) {
      expect(
        Boolean(
          (
            await db.query<{ revoked_at: string | null }>(
              "SELECT revoked_at FROM oauth_grants WHERE id=$1",
              [id],
            )
          ).rows[0].revoked_at,
        ),
      ).toBe(revoked);
    }
    expect(
      (
        await db.query<{ consumed_at: string | null }>(
          "SELECT consumed_at FROM oauth_requests WHERE id=$1",
          [g.old.request],
        )
      ).rows[0].consumed_at,
    ).toBeTruthy();
    expect(
      (
        await db.query<{ consumed_at: string | null }>(
          "SELECT consumed_at FROM oauth_codes WHERE code_hash=$1",
          [g.old.code],
        )
      ).rows[0].consumed_at,
    ).toBeTruthy();
    expect(
      (
        await db.query<{ consumed_at: string | null }>(
          "SELECT consumed_at FROM oauth_requests WHERE id=$1",
          [g.modern.request],
        )
      ).rows[0].consumed_at,
    ).toBeNull();
  });
  it("returns one exact activation receipt after lost response and rejects reused keys with different input", async () => {
    const f = await fixture(),
      service = new PreparedActivationService(db);
    const first = await service.activate(owner, f.input);
    expect(await service.activate(owner, f.input)).toEqual({
      ...first,
      duplicate: true,
    });
    await expect(
      service.activate(owner, { ...f.input, restoreRunId: randomUUID() }),
    ).rejects.toMatchObject({ code: "activation_idempotency_conflict" });
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_dataset_admissions WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(1);
  });
  it("protects activated data from old cancel/resume, expiry cleanup and later native writes", async () => {
    const f = await fixture();
    await new PreparedActivationService(db).activate(owner, f.input);
    expect(await f.migration.cancel(owner, f.prepared.runId)).toMatchObject({
      status: "activated",
      active: true,
    });
    expect(await f.portable.cancel(owner, f.restore.runId)).toMatchObject({
      status: "activated",
      active: true,
    });
    await expect(
      new MaintenanceService(db).resume(owner, f.input.maintenance),
    ).rejects.toMatchObject({ code: "maintenance_conflict" });
    const far = () => new Date(Date.now() + 86400000 * 10);
    expect(
      await new PortabilityService(db, { now: far }).inspect(
        owner,
        f.restore.runId,
      ),
    ).toMatchObject({ status: "activated", active: true });
    await new MemoryService(db).ingestCapture(owner, {
      streamId: randomUUID(),
      sequence: 0,
      scope: "work",
      text: "合成新域独立表达",
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    expect(
      (
        await new NativeWorkspaceService(db).snapshot(owner, "work")
      ).captures.records.some((c) => c.data.text === "合成新域独立表达"),
    ).toBe(true);
    expect(await f.portable.inspect(owner, f.restore.runId)).toMatchObject({
      status: "activated",
      active: true,
    });
  });
  it("keeps consumed call usage and leaves archived processing descriptions inert", async () => {
    const legacy = new LegacyContext(db);
    await legacy.importSource(owner, {
      title: "合成",
      content: "合成预算",
      scope: "work",
    });
    await db.query(
      "INSERT INTO context_usage(owner_id,month,used) VALUES($1,'2026-10',7) ON CONFLICT(owner_id,month) DO UPDATE SET used=7",
      [owner.ownerId],
    );
    const f = await fixture();
    const before = (
      await db.query("SELECT * FROM context_usage WHERE owner_id=$1", [
        owner.ownerId,
      ])
    ).rows;
    await new PreparedActivationService(db).activate(owner, f.input);
    expect(
      (
        await db.query("SELECT * FROM context_usage WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM pcl_audio_work WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_jobs WHERE owner_id=$1 AND dataset_id=$2",
          [owner.ownerId, (await route()).active_dataset_id],
        )
      ).rows.length,
    ).toBeGreaterThan(0);
    expect(await new StateService(db).processPending(owner.ownerId)).toBe(true);
    await new StateService(db).getState(owner, "work");
  });
  it("deletion in the new truth records old origin restrictions and scrubs archive echoes, then rejects old backup reuse", async () => {
    const f = await fixture();
    await new PreparedActivationService(db).activate(owner, f.input);
    const binding = (
      await db.query<{ target_id: string }>(
        "SELECT target_id FROM pcl_legacy_origin_bindings WHERE owner_id=$1 AND dataset_id=$2 AND origin_type='source' AND origin_id=$3 AND target_kind='capture'",
        [owner.ownerId, (await route()).active_dataset_id, f.source.id],
      )
    ).rows[0];
    await new MemoryService(db).deleteCapture(
      owner,
      binding.target_id,
      randomUUID(),
    );
    expect(
      (
        await db.query<{ deleted: boolean }>(
          "SELECT deleted FROM pcl_legacy_restrictions WHERE owner_id=$1 AND entity_type='source' AND entity_id=$2",
          [owner.ownerId, f.source.id],
        )
      ).rows[0].deleted,
    ).toBe(true);
    expect(
      JSON.stringify(
        (
          await db.query(
            "SELECT data FROM pcl_legacy_records WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ),
    ).not.toContain("甲负责十六日交付");
    await expect(
      new PortabilityService(db).restore(owner, f.bundle),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("exports the admitted complete archive and restores a fresh isolated copy without admitting it automatically", async () => {
    const f = await fixture();
    await new PreparedActivationService(db).activate(owner, f.input);
    const portable = new PortabilityService(db);
    const exported = await portable.export(owner);
    const restored = await portable.restore(owner, exported);
    expect(restored).toMatchObject({
      status: "verified_isolated",
      active: false,
    });
    expect((await route()).active_dataset_id).toBe(
      `restore:${f.restore.runId}`,
    );
  });
  it("rejects delegated or incomplete owners and acknowledgement/dataset injection", async () => {
    const f = await fixture();
    for (const actor of [
      { ...owner, clientId: "agent" },
      { ...owner, scopes: ["work"] },
      { ...owner, operations: ["read"] },
    ])
      await expect(
        new PreparedActivationService(db).activate(actor, f.input),
      ).rejects.toMatchObject({ status: 403 });
    await expect(
      new PreparedActivationService(db).activate(owner, {
        ...f.input,
        datasetId: "default",
      } as PreparedActivationInput),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      new PreparedActivationService(db).activate(owner, {
        ...f.input,
        acknowledgement: "verified_isolated",
      } as unknown as PreparedActivationInput),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("rejects another account's exact restore and another preparation's restore", async () => {
    const f = await fixture(),
      foreign = await fixture(other);
    await expect(
      new PreparedActivationService(db).activate(owner, {
        ...f.input,
        restoreRunId: foreign.restore.runId,
      }),
    ).rejects.toMatchObject({ code: "activation_restore_mismatch" });
    expect((await route()).mode).toBe("maintenance");
    expect((await route(other)).mode).toBe("maintenance");
  });
  it("rejects a changed maintenance epoch and expiry at the final commit boundary", async () => {
    const f = await fixture();
    await expect(
      new PreparedActivationService(db).activate(owner, {
        ...f.input,
        maintenance: { ...f.input.maintenance, epoch: 1 },
      }),
    ).rejects.toMatchObject({ code: "migration_maintenance_lost" });
    let expired = false;
    const now = () => new Date(Date.now() + (expired ? 86400000 * 10 : 0));
    const wrapped: Database = {
      query: (s, p) => db.query(s, p),
      transaction: (fn) =>
        db.transaction(async (tx) => {
          const w: Database = {
            async query<T>(s: string, p?: unknown[]) {
              const r = await tx.query<T>(s, p);
              if (s.startsWith("DELETE FROM pcl_datasets")) expired = true;
              return r;
            },
            transaction: async (nested) => nested(w),
          };
          return fn(w);
        }),
    };
    await expect(
      new PreparedActivationService(wrapped, { now }).activate(owner, f.input),
    ).rejects.toMatchObject({ code: "activation_expired" });
    expect((await route()).mode).toBe("maintenance");
    expect(
      (
        await db.query("SELECT * FROM context_sources WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows.length,
    ).toBeGreaterThan(0);
  });
  it("rejects deletion received after restoration without resurrecting the source", async () => {
    const f = await fixture();
    await new LegacyLifecycleService(db).delete(owner, {
      maintenance: f.input.maintenance,
      entityType: "source",
      entityId: f.source.id,
      idempotencyKey: randomUUID(),
    });
    await expect(
      new PreparedActivationService(db).activate(owner, f.input),
    ).rejects.toMatchObject({ status: 409 });
    expect((await route()).backend).toBe("legacy");
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_dataset_admissions WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });
  it("detects modification of actual restored truth despite an old verified status", async () => {
    const f = await fixture();
    const modified = await db.query(
      "UPDATE pcl_objects SET payload=jsonb_set(payload,'{text}','\"伪造正文\"') WHERE owner_id=$1 AND dataset_id=$2 AND payload->>'kind'='event'",
      [owner.ownerId, `restore:${f.restore.runId}`],
    );
    expect(modified.rowCount).toBeGreaterThan(0);
    await expect(
      new PreparedActivationService(db).activate(owner, f.input),
    ).rejects.toMatchObject({ code: "activation_restore_unavailable" });
    expect((await route()).mode).toBe("maintenance");
  });
  it("does not accept a manually changed route without an independent consumed admission", async () => {
    const f = await fixture();
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl',mode='active',maintenance_token=NULL,active_dataset_id=$2 WHERE owner_id=$1",
      [owner.ownerId, `restore:${f.restore.runId}`],
    );
    await expect(
      new NativeWorkspaceService(db).snapshot(owner, "work"),
    ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
  });
  it("rolls back route, admission, truth cleanup and grants on an interrupted transaction", async () => {
    const f = await fixture(),
      g = await grants();
    const prior = await route();
    await expect(
      new PreparedActivationService(failAt("UPDATE oauth_codes")).activate(
        owner,
        f.input,
      ),
    ).rejects.toThrow("synthetic transaction interruption");
    expect(await route()).toEqual(prior);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_dataset_admissions WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query<{ revoked_at: string | null }>(
          "SELECT revoked_at FROM oauth_grants WHERE id=$1",
          [g.old.id],
        )
      ).rows[0].revoked_at,
    ).toBeNull();
    expect(
      (
        await db.query("SELECT * FROM context_sources WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows.length,
    ).toBeGreaterThan(0);
    expect(await f.portable.inspect(owner, f.restore.runId)).toMatchObject({
      status: "verified_isolated",
      active: false,
    });
    expect(
      (await new PreparedActivationService(db).activate(owner, f.input)).status,
    ).toBe("activated");
  });
  it("isolates an unaffected account while one owner switches", async () => {
    const f = await fixture();
    await new LegacyContext(db).importSource(other, {
      title: "另一合成用户",
      content: "独立正文",
      scope: "personal",
    });
    await new PreparedActivationService(db).activate(owner, f.input);
    expect(
      (await new LegacyContext(db).dashboard(other)).sources[0].content,
    ).toBe("独立正文");
  });
  it("does not expose the legacy activation alias or MCP action", async () => {
    const f = await fixture();
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const response = await handleApi(
      new Request(`${origin}/api/migration/activate`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(f.input),
      }),
      "/migration/activate",
      db,
    );
    expect(response.status).toBe(404);
    expect((await route()).mode).toBe("maintenance");
    const g = await grants();
    const rpc = await handleMcp(
      new Request(`${origin}/mcp/v2`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${g.modern.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      db,
      "pcl-v2",
    );
    expect(JSON.stringify(await rpc.json())).not.toContain('"activate');
  });
  it("rejects a consumed admission after revocation or run mismatch for both Web and worker", async () => {
    const f = await fixture();
    await new PreparedActivationService(db).activate(owner, f.input);
    await db.query(
      "UPDATE pcl_dataset_admissions SET status='revoked' WHERE owner_id=$1",
      [owner.ownerId],
    );
    await expect(
      new NativeWorkspaceService(db).snapshot(owner, "work"),
    ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
    expect(await new StateService(db).processPending(owner.ownerId)).toBe(
      false,
    );
    await expect(
      new PreparedActivationService(db).activate(owner, f.input),
    ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
  });
  it("revokes every unconsumed package/copy when committing the unique restored truth", async () => {
    const f = await fixture();
    await new PreparedActivationService(db).activate(owner, f.input);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_export_receipts WHERE owner_id=$1 AND status='valid'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_legacy_exports WHERE owner_id=$1 AND status='valid'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_datasets WHERE owner_id=$1 AND id LIKE 'migrate:%'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    await expect(
      f.portable.restorePrepared(owner, f.bundle, f.preparation),
    ).rejects.toMatchObject({ code: "migration_maintenance_lost" });
  });
  it("refuses admission when the selected route epoch precedes the committed activation epoch", async () => {
    const f = await fixture();
    await new PreparedActivationService(db).activate(owner, f.input);
    await db.query(
      "UPDATE pcl_owner_routes SET write_epoch=2 WHERE owner_id=$1",
      [owner.ownerId],
    );
    await expect(
      new NativeWorkspaceService(db).snapshot(owner, "work"),
    ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
    expect(await new StateService(db).processPending(owner.ownerId)).toBe(
      false,
    );
  });
});
