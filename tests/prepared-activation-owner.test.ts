import {
  activationCandidatesSchema,
  activationLocatorFromCommand,
  matchedActivationHistory,
} from "../src/shared/activation-workbench";
import { ActivationWorkbenchService } from "../src/server/context-layer/activation-workbench";
import { hash } from "../src/server/context-layer/common";
import { randomUUID } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { PortabilityService } from "../src/server/context-layer/portability";
import { PreparedActivationService } from "../src/server/context-layer/activation";
import { activationState } from "../src/server/context-layer/activation-authorization";
import { NativeWorkspaceService } from "../src/server/context-layer/workspace";
import { ContextService } from "../src/server/context-layer/context";
import {
  ensureOAuthSchema,
  mcpResource,
  getBearerActor,
} from "../src/server/oauth";
import {
  ensureAuthSchema,
  createSession,
  sessionCookie,
  opaqueToken,
  hashToken,
} from "../src/server/auth";
import { handleApi } from "../src/server/http";
import type { Actor } from "../src/shared/types";
import type { PreparedActivationInput } from "../src/shared/activation";
let db: Database, owner: Actor, other: Actor;
const origin = "https://activation-owner.example.test";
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
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION", "owner-v1");
  async function actor() {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'fixture','Synthetic activation',clock_timestamp())",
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

async function call(
  input: unknown,
  cookie: string,
  override = db,
  signal?: AbortSignal,
  suffix = "activate-prepared",
) {
  const path = `/v2/portability/${suffix}`;
  return handleApi(
    new Request(`${origin}/api${path}`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      signal,
    }),
    path,
    override,
  );
}
const cookie = async () =>
  sessionCookie(await createSession(db, owner.ownerId)).split(";")[0];
function watched(
  current: Database,
  after: (tx: Database, sql: string) => Promise<void>,
): Database {
  return new Proxy(current, {
    get(target, key) {
      if (key === "query")
        return async <T>(sql: string, params?: unknown[]) => {
          const r = await target.query<T>(sql, params);
          await after(target, sql);
          return r;
        };
      if (key === "transaction")
        return async <T>(fn: (tx: Database) => Promise<T>) =>
          target.transaction((tx) => fn(watched(tx, after)));
      const v = Reflect.get(target, key);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
it("actual owner HTTP switches real prepared truth, retires old OAuth and requires a new Context", async () => {
  const f = await fixture(),
    c = await cookie(),
    g = await grants();
  const response = await call(f.input, c);
  expect(response.status).toBe(200);
  const r = await response.json();
  expect(r).toMatchObject({
    status: "activated",
    writeEpoch: 3,
    duplicate: false,
    trust: "same_instance_current_control",
  });
  expect(await route()).toMatchObject({
    backend: "pcl",
    mode: "active",
    active_dataset_id: `restore:${f.restore.runId}`,
    write_epoch: 3,
  });
  expect((await new NativeWorkspaceService(db).status(owner)).backend).toBe(
    "pcl",
  );
  expect(
    await getBearerActor(
      db,
      new Request(origin, {
        headers: { Authorization: `Bearer ${g.old.token}` },
      }),
    ),
  ).toBeNull();
  expect(
    await getBearerActor(
      db,
      new Request(origin, {
        headers: { Authorization: `Bearer ${g.modern.token}` },
      }),
      "pcl-v2",
    ),
  ).toBeTruthy();
  await expect(new LegacyContext(db).dashboard(owner)).rejects.toMatchObject({
    code: "legacy_route_retired",
  });
  const current = await new ContextService(db).prepare(owner, {
    scope: "work",
    task: "继续合成项目",
    budget: 8000,
  });
  expect(current.status).toBe("prepared");
  if (current.status === "prepared")
    expect(current.context.content).toContain("甲负责十六日交付");
  const before = await activationState(db, owner.ownerId);
  expect(await (await call(f.input, c)).json()).toMatchObject({
    activationId: r.activationId,
    duplicate: true,
    writeEpoch: 3,
  });
  expect(await activationState(db, owner.ownerId)).toBe(before);
  await expect(
    new PreparedActivationService(db).activateForOwner(owner, f.input),
  ).rejects.toMatchObject({ code: "activation_session_unavailable" });
});
it.each([
  "disabled",
  "session",
  "verified",
  "extra",
  "budget",
  "wrongEpoch",
  "wrongOwner",
])(
  "owner HTTP rejects %s without switching or deleting truth",
  async (fault) => {
    const f = await fixture(),
      c = await cookie();
    if (fault === "disabled")
      vi.stubEnv("CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION", "");
    if (fault === "verified")
      await db.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
        owner.ownerId,
      ]);
    const before = await activationState(db, owner.ownerId),
      input =
        fault === "extra"
          ? { ...f.input, permission: "manage" }
          : fault === "budget"
            ? { ...f.input, padding: "x".repeat(32768) }
            : fault === "wrongEpoch"
              ? {
                  ...f.input,
                  maintenance: { ...f.input.maintenance, epoch: 1 },
                }
              : fault === "wrongOwner"
                ? (await fixture(other)).input
                : f.input;
    const response = await call(input, fault === "session" ? "" : c);
    expect(response.status).toBe(
      {
        disabled: 503,
        session: 401,
        verified: 403,
        extra: 400,
        budget: 413,
        wrongEpoch: 409,
        wrongOwner: 409,
      }[fault],
    );
    expect(await activationState(db, owner.ownerId)).toBe(before);
    expect((await route()).backend).toBe("legacy");
  },
);
it.each(["client", "grant", "scope"])(
  "independent owner consumer refuses %s",
  async (fault) => {
    const f = await fixture(),
      actor = {
        ...owner,
        ...(fault === "client"
          ? { clientId: "synthetic" }
          : fault === "grant"
            ? { grantId: "synthetic" }
            : { scopes: ["work"] }),
      };
    const before = await activationState(db, owner.ownerId);
    await expect(
      new PreparedActivationService(db, {
        reauthorize: async () => {},
      }).activateForOwner(actor, f.input),
    ).rejects.toMatchObject({ code: "operation_denied" });
    expect(await activationState(db, owner.ownerId)).toBe(before);
  },
);
it.each(["session", "verified", "cancel", "deployment", "truth", "route"])(
  "actual post-admission %s failure rolls the whole switch back",
  async (fault) => {
    const f = await fixture(),
      c = await cookie();
    await grants();
    const before = await activationState(db, owner.ownerId),
      abort = new AbortController();
    let fired = false;
    const wrapped = watched(db, async (tx, sql) => {
      if (fired || !sql.startsWith("INSERT INTO pcl_dataset_admissions"))
        return;
      fired = true;
      if (fault === "session")
        expect(
          (
            await tx.query(
              "DELETE FROM sessions WHERE user_id=$1 RETURNING token_hash",
              [owner.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
      if (fault === "verified")
        await tx.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
          owner.ownerId,
        ]);
      if (fault === "cancel") abort.abort();
      if (fault === "deployment")
        vi.stubEnv("CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION", "");
      if (fault === "truth")
        expect(
          (
            await tx.query(
              "UPDATE pcl_captures SET text=text||' changed' WHERE owner_id=$1 AND dataset_id=$2 RETURNING id",
              [owner.ownerId, `restore:${f.restore.runId}`],
            )
          ).rows.length,
        ).toBeGreaterThan(0);
      if (fault === "route")
        await tx.query(
          "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
          [owner.ownerId],
        );
    });
    const response = await call(f.input, c, wrapped, abort.signal);
    expect(fired).toBe(true);
    expect(response.status).not.toBe(200);
    expect(await activationState(db, owner.ownerId)).toBe(before);
  },
);
it("natural SQL session expiry after admission is HTTP401 and rolls back all activation writes", async () => {
  const f = await fixture(),
    c = await cookie(),
    before = await activationState(db, owner.ownerId);
  let fired = false;
  const wrapped = watched(db, async (tx, sql) => {
    if (fired || !sql.startsWith("INSERT INTO pcl_dataset_admissions")) return;
    fired = true;
    const initial = (
      await tx.query<{ valid: boolean }>(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS valid",
        [owner.ownerId],
      )
    ).rows;
    expect(initial).toEqual([{ valid: true }]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const actual = (
      await tx.query<{ transaction_valid: boolean; actually_valid: boolean }>(
        "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
        [owner.ownerId],
      )
    ).rows;
    expect(actual).toEqual([
      { transaction_valid: true, actually_valid: false },
    ]);
  });
  const r = await call(f.input, c, wrapped);
  expect(fired).toBe(true);
  expect(r.status).toBe(401);
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
it("independent original-command history never activates, remains available after deployment withdrawal and does not grant current trust", async () => {
  const f = await fixture(),
    c = await cookie(),
    before = await activationState(db, owner.ownerId),
    spy = vi.spyOn(PreparedActivationService.prototype, "activateForOwner");
  const missing = await call(
    f.input,
    c,
    db,
    undefined,
    "prepared-activation-history",
  );
  expect(missing.status).toBe(200);
  expect(await missing.json()).toMatchObject({
    status: "activation_history_not_found",
    permission: "none",
    canApply: false,
    requestStillMayBeInFlight: true,
    receipt: null,
  });
  expect(spy).not.toHaveBeenCalled();
  expect(await activationState(db, owner.ownerId)).toBe(before);
  spy.mockRestore();
  const receipt = await (await call(f.input, c)).json();
  vi.stubEnv("CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION", "");
  const snapshot = await activationState(db, owner.ownerId);
  const found = await call(
    f.input,
    c,
    db,
    undefined,
    "prepared-activation-history",
  );
  expect(found.status).toBe(200);
  expect(await found.json()).toMatchObject({
    status: "activation_history_found",
    purpose: "history_locator_only",
    permission: "none",
    canApply: false,
    receipt: { activationId: receipt.activationId },
  });
  expect(await activationState(db, owner.ownerId)).toBe(snapshot);
  expect(
    (
      await call(
        { ...f.input, restoreRunId: randomUUID() },
        c,
        db,
        undefined,
        "prepared-activation-history",
      )
    ).status,
  ).toBe(409);
});
it.each([
  "activationId",
  "preparationRunId",
  "restoreRunId",
  "writeEpoch",
  "permission",
])(
  "forged admission receipt %s is refused by duplicate and independent history",
  async (field) => {
    const f = await fixture(),
      c = await cookie();
    expect((await call(f.input, c)).status).toBe(200);
    const value =
      field === "writeEpoch"
        ? 4
        : field === "permission"
          ? "manage"
          : randomUUID();
    await db.query(
      "UPDATE pcl_dataset_admissions SET receipt=jsonb_set(receipt,ARRAY[$2]::text[],$3::jsonb) WHERE owner_id=$1",
      [owner.ownerId, field, JSON.stringify(value)],
    );
    const before = await activationState(db, owner.ownerId);
    expect((await call(f.input, c)).status).toBe(409);
    expect(
      (await call(f.input, c, db, undefined, "prepared-activation-history"))
        .status,
    ).toBe(409);
    expect(await activationState(db, owner.ownerId)).toBe(before);
  },
);
it.each(["microsecond", "admission", "expiry", "rollback", "cancel"])(
  "last owner callback %s is fenced after all route, OAuth and deletion writes",
  async (fault) => {
    const f = await fixture();
    await cookie();
    await grants();
    const before = await activationState(db, owner.ownerId),
      at = new Date(),
      abort = new AbortController();
    let n = 0,
      fired = false;
    const service = new PreparedActivationService(db, {
      now: () => at,
      reauthorize: async (tx) => {
        if (++n !== 3) return;
        fired = true;
        if (fault === "microsecond")
          expect(
            (
              await tx.query(
                "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING updated_at",
                [owner.ownerId],
              )
            ).rows,
          ).toHaveLength(1);
        if (fault === "admission")
          expect(
            (
              await tx.query(
                "UPDATE pcl_dataset_admissions SET content_basis='changed' WHERE owner_id=$1 RETURNING dataset_id",
                [owner.ownerId],
              )
            ).rows,
          ).toHaveLength(1);
        if (fault === "expiry") at.setTime(at.getTime() + 10000);
        if (fault === "rollback") at.setTime(at.getTime() - 1);
        if (fault === "cancel") abort.abort();
      },
    });
    await expect(
      service.activateForOwner(owner, f.input, abort.signal),
    ).rejects.toThrow();
    expect(fired).toBe(true);
    expect(await activationState(db, owner.ownerId)).toBe(before);
  },
);
it("cancellation during the final actual route SELECT rolls back rather than returning activation", async () => {
  const f = await fixture(),
    c = await cookie(),
    before = await activationState(db, owner.ownerId),
    abort = new AbortController();
  let written = false,
    routeReads = 0,
    fired = false;
  const wrapped = watched(db, async (_tx, sql) => {
    if (sql.startsWith("INSERT INTO pcl_dataset_admissions")) written = true;
    if (
      written &&
      sql.startsWith("SELECT backend,active_dataset_id") &&
      ++routeReads === 2
    ) {
      fired = true;
      abort.abort();
    }
  });
  const response = await call(f.input, c, wrapped, abort.signal);
  expect(fired).toBe(true);
  expect(response.status).not.toBe(200);
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
it("independent history final SQL mutation is rejected and fully rolled back", async () => {
  const f = await fixture();
  await cookie();
  const before = await activationState(db, owner.ownerId);
  let n = 0,
    fired = false;
  const service = new PreparedActivationService(db, {
    reauthorize: async (tx) => {
      if (++n === 3) {
        fired = true;
        expect(
          (
            await tx.query(
              "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING owner_id",
              [owner.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
      }
    },
  });
  await expect(service.historyForOwner(owner, f.input)).rejects.toMatchObject({
    code: "activation_state_changed",
  });
  expect(fired).toBe(true);
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
it.each(["oldTruth", "admission", "protectedControl"])(
  "post-admission %s mutation is detected before retiring original truth",
  async (fault) => {
    const f = await fixture(),
      c = await cookie(),
      before = await activationState(db, owner.ownerId);
    let fired = false;
    const wrapped = watched(db, async (tx, sql) => {
      if (fired || !sql.startsWith("INSERT INTO pcl_dataset_admissions"))
        return;
      fired = true;
      if (fault === "oldTruth")
        expect(
          (
            await tx.query(
              "UPDATE context_sources SET title=title||' changed' WHERE owner_id=$1 RETURNING id",
              [owner.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
      if (fault === "admission")
        expect(
          (
            await tx.query(
              "UPDATE pcl_dataset_admissions SET package_digest='changed' WHERE owner_id=$1 RETURNING dataset_id",
              [owner.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
      if (fault === "protectedControl")
        expect(
          (
            await tx.query(
              "UPDATE pcl_legacy_lifecycle_heads SET revision=revision+1 WHERE owner_id=$1 RETURNING owner_id",
              [owner.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
    });
    const response = await call(f.input, c, wrapped);
    expect(response.status).toBe(fault === "admission" ? 503 : 409);
    if (fault === "admission")
      expect(await response.json()).toMatchObject({
        code: "dataset_route_unavailable",
      });
    expect(fired).toBe(true);
    expect(await activationState(db, owner.ownerId)).toBe(before);
  },
);
it("full owner capacity refuses activation without trimming sessions or switching", async () => {
  const f = await fixture();
  await db.query(
    "INSERT INTO sessions(token_hash,user_id,expires_at) SELECT 'synthetic-'||g,$1,clock_timestamp()+interval '1 hour' FROM generate_series(1,4097) g",
    [owner.ownerId],
  );
  const before = await route();
  await expect(
    new PreparedActivationService(db, {
      reauthorize: async () => {},
    }).activateForOwner(owner, f.input),
  ).rejects.toMatchObject({ code: "activation_capacity" });
  expect(await route()).toEqual(before);
  expect(
    (
      await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM sessions WHERE user_id=$1",
        [owner.ownerId],
      )
    ).rows[0].n,
  ).toBe(4097);
  expect(
    (
      await db.query("SELECT 1 FROM pcl_dataset_admissions WHERE owner_id=$1", [
        owner.ownerId,
      ])
    ).rows,
  ).toHaveLength(0);
});
it("an invalid initial clock cannot bypass the owner operation deadline", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  let calls = 0,
    authorized = false;
  const service = new PreparedActivationService(db, {
    now: () => (++calls === 1 ? new Date(NaN) : new Date()),
    reauthorize: async () => {
      authorized = true;
    },
  });
  await expect(service.activateForOwner(owner, f.input)).rejects.toMatchObject({
    code: "activation_state_changed",
  });
  expect(authorized).toBe(false);
  expect(await activationState(db, owner.ownerId)).toBe(before);
});

// New workbench and credential-free locator use the actual prepared/exported/restored fixture above.
it("workbench returns every restore for the explicit preparation without activating or choosing latest", async () => {
  const f = await fixture(),
    c = await cookie();
  const second = await f.portable.restorePrepared(
    owner,
    await f.portable.exportPrepared(owner, {
      runId: f.prepared.runId,
      maintenance: f.input.maintenance,
    }),
    {
      runId: f.prepared.runId,
      maintenance: f.input.maintenance,
    },
  );
  const before = await activationState(db, owner.ownerId);
  const r = await call(
    { runId: f.prepared.runId, maintenance: f.input.maintenance },
    c,
    db,
    undefined,
    "prepared-activation-candidates",
  );
  expect(r.status).toBe(200);
  const result = activationCandidatesSchema.parse(await r.json());
  expect(result.records.map((x) => x.runId).sort()).toEqual(
    [f.restore.runId, second.runId].sort(),
  );
  expect(result).toMatchObject({
    ownerId: owner.ownerId,
    datasetId: "default",
    writeEpoch: f.input.maintenance.epoch,
    permission: "none",
    canApply: false,
    deploymentAvailable: true,
  });
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
it("credential-free locator matches actual command hash before and after activation and survives deployment withdrawal", async () => {
  const f = await fixture(),
    c = await cookie(),
    locator = await activationLocatorFromCommand(f.input);
  expect(locator.originalCommandHash).toBe(hash(f.input));
  const snapshot = await activationState(db, owner.ownerId);
  const missing = await call(
    locator,
    c,
    db,
    undefined,
    "prepared-activation-locator",
  );
  expect(missing.status).toBe(200);
  expect(
    matchedActivationHistory(await missing.json(), owner.ownerId, locator),
  ).toMatchObject({ receipt: null, requestStillMayBeInFlight: true });
  expect(await activationState(db, owner.ownerId)).toBe(snapshot);
  const activated = await call(f.input, c);
  expect(activated.status).toBe(200);
  vi.stubEnv("CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION", "");
  const before = await activationState(db, owner.ownerId);
  const r = await call(
    locator,
    c,
    db,
    undefined,
    "prepared-activation-locator",
  );
  expect(r.status).toBe(200);
  expect(
    matchedActivationHistory(await r.json(), owner.ownerId, locator),
  ).toMatchObject({
    status: "activation_history_found",
    receipt: {
      restoreRunId: f.restore.runId,
      writeEpoch: f.input.maintenance.epoch + 1,
    },
  });
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
it.each([
  "originalCommandHash",
  "writeEpoch",
  "restoreRunId",
  "preparationRunId",
])(
  "locator rejects altered %s without reading maintenance authorization or activating",
  async (field) => {
    const f = await fixture(),
      c = await cookie(),
      locator = await activationLocatorFromCommand(f.input);
    expect((await call(f.input, c)).status).toBe(200);
    const changed = {
      ...locator,
      [field]:
        field === "originalCommandHash"
          ? "a".repeat(64)
          : field === "writeEpoch"
            ? locator.writeEpoch + 1
            : randomUUID(),
    };
    const before = await activationState(db, owner.ownerId);
    const r = await call(
      changed,
      c,
      db,
      undefined,
      "prepared-activation-locator",
    );
    expect(r.status).toBe(409);
    expect(await activationState(db, owner.ownerId)).toBe(before);
  },
);
it("another verified owner cannot locate an admission and no locator calls the activation kernel", async () => {
  const f = await fixture(),
    c = await cookie(),
    locator = await activationLocatorFromCommand(f.input);
  expect((await call(f.input, c)).status).toBe(200);
  const otherCookie = sessionCookie(
    await createSession(db, other.ownerId),
  ).split(";")[0];
  await new LegacyContext(db).dashboard(other);
  const spy = vi.spyOn(PreparedActivationService.prototype, "activateForOwner");
  try {
    const r = await call(
      locator,
      otherCookie,
      db,
      undefined,
      "prepared-activation-locator",
    );
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      ownerId: other.ownerId,
      receipt: null,
      requestStillMayBeInFlight: true,
    });
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
it.each(["locator", "candidates"])(
  "new %s HTTP requires verified session and strict credential boundary",
  async (kind) => {
    const f = await fixture(),
      c = await cookie();
    const input =
      kind === "locator"
        ? await activationLocatorFromCommand(f.input)
        : { runId: f.prepared.runId, maintenance: f.input.maintenance };
    const suffix = `prepared-activation-${kind}`;
    expect((await call(input, "", db, undefined, suffix)).status).toBe(401);
    expect(
      (await call({ ...input, token: randomUUID() }, c, db, undefined, suffix))
        .status,
    ).toBe(400);
    await db.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
      owner.ownerId,
    ]);
    expect((await call(input, c, db, undefined, suffix)).status).toBe(403);
  },
);
it("candidate complete list over 32 refuses the entire response", async () => {
  const f = await fixture(),
    c = await cookie();
  await db.query(
    `INSERT INTO pcl_restore_runs(owner_id,id,dataset_id,digest,source_package_id,source_instance,source_portability_id,basis_hash,status,counts,created_at,expires_at,preparation_run_id)
    SELECT owner_id,gen_random_uuid(),dataset_id,repeat(md5(gen_random_uuid()::text),2),source_package_id,source_instance,source_portability_id,basis_hash,status,counts,created_at,expires_at,preparation_run_id FROM pcl_restore_runs CROSS JOIN generate_series(1,32) WHERE owner_id=$1 AND id=$2`,
    [owner.ownerId, f.restore.runId],
  );
  const r = await call(
    { runId: f.prepared.runId, maintenance: f.input.maintenance },
    c,
    db,
    undefined,
    "prepared-activation-candidates",
  );
  expect(r.status).toBe(413);
  expect(await r.json()).toMatchObject({
    code: "activation_candidate_capacity",
  });
  expect((await route()).backend).toBe("legacy");
});
it.each(["candidates", "locator"])(
  "%s final SQL microsecond route change rolls back",
  async (kind) => {
    const f = await fixture(),
      c = await cookie(),
      input =
        kind === "locator"
          ? await activationLocatorFromCommand(f.input)
          : { runId: f.prepared.runId, maintenance: f.input.maintenance };
    const before = await activationState(db, owner.ownerId);
    let n = 0,
      fired = false;
    const options = {
      reauthorize: async (tx: Database) => {
        if (++n !== 3) return;
        fired = true;
        expect(
          (
            await tx.query(
              "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING updated_at",
              [owner.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
      },
    };
    const promise =
      kind === "locator"
        ? new PreparedActivationService(db, options).locateForOwner(
            owner,
            input,
          )
        : new ActivationWorkbenchService(db, options).candidates(owner, input);
    await expect(promise).rejects.toMatchObject({
      code: "activation_state_changed",
    });
    expect(fired).toBe(true);
    expect(await activationState(db, owner.ownerId)).toBe(before);
    expect(c).toBeTruthy();
  },
);
it.each(["candidates", "locator"])(
  "new %s HTTP observes natural SQL session expiry and rolls back",
  async (kind) => {
    const f = await fixture(),
      c = await cookie(),
      input =
        kind === "locator"
          ? await activationLocatorFromCommand(f.input)
          : { runId: f.prepared.runId, maintenance: f.input.maintenance };
    const before = await activationState(db, owner.ownerId);
    let reads = 0,
      fired = false;
    const wrapped = watched(db, async (tx, sql) => {
      if (
        fired ||
        (!sql.includes("SELECT * FROM pcl_dataset_admissions") &&
          !sql.includes(
            "SELECT id,status,counts,created_at,expires_at FROM pcl_restore_runs",
          ))
      )
        return;
      reads++;
      fired = true;
      expect(
        (
          await tx.query<{ valid: boolean }>(
            "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS valid",
            [owner.ownerId],
          )
        ).rows,
      ).toEqual([{ valid: true }]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ).toEqual([{ transaction_valid: true, actually_valid: false }]);
    });
    const r = await call(
      input,
      c,
      wrapped,
      undefined,
      `prepared-activation-${kind}`,
    );
    expect(reads).toBe(1);
    expect(fired).toBe(true);
    expect(r.status).toBe(401);
    expect(await activationState(db, owner.ownerId)).toBe(before);
  },
);
it("workbench default-closed flag is informational and does not weaken actual activation", async () => {
  const f = await fixture(),
    c = await cookie();
  vi.stubEnv("CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION", "");
  const r = await call(
    { runId: f.prepared.runId, maintenance: f.input.maintenance },
    c,
    db,
    undefined,
    "prepared-activation-candidates",
  );
  expect(r.status).toBe(200);
  expect(
    activationCandidatesSchema.parse(await r.json()).deploymentAvailable,
  ).toBe(false);
  expect((await call(f.input, c)).status).toBe(503);
  expect((await route()).backend).toBe("legacy");
});
it.each(["candidates", "locator"])(
  "%s keeps cancellation, clock rollback and ten second owner bounds",
  async (kind) => {
    const f = await fixture(),
      input =
        kind === "locator"
          ? await activationLocatorFromCommand(f.input)
          : { runId: f.prepared.runId, maintenance: f.input.maintenance };
    for (const fault of ["cancel", "rollback", "timeout"]) {
      const at = new Date(),
        started = at.getTime(),
        controller = new AbortController();
      let calls = 0;
      const before = await activationState(db, owner.ownerId);
      const options = {
        now: () => at,
        reauthorize: async () => {
          if (++calls === 3) {
            if (fault === "cancel") controller.abort();
            else at.setTime(started + (fault === "rollback" ? -1 : 10001));
          }
        },
      };
      const promise =
        kind === "locator"
          ? new PreparedActivationService(db, options).locateForOwner(
              owner,
              input,
              controller.signal,
            )
          : new ActivationWorkbenchService(db, options).candidates(
              owner,
              input,
              controller.signal,
            );
      await expect(promise).rejects.toBeDefined();
      expect(calls).toBe(3);
      expect(await activationState(db, owner.ownerId)).toBe(before);
    }
  },
);
it("candidate wrong preparation, maintenance and foreign restore IDs do not become defaults", async () => {
  const f = await fixture(),
    c = await cookie();
  expect(
    (
      await call(
        { runId: randomUUID(), maintenance: f.input.maintenance },
        c,
        db,
        undefined,
        "prepared-activation-candidates",
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await call(
        {
          runId: f.prepared.runId,
          maintenance: { ...f.input.maintenance, token: randomUUID() },
        },
        c,
        db,
        undefined,
        "prepared-activation-candidates",
      )
    ).status,
  ).toBe(409);
  const r = await call(
    { runId: f.prepared.runId, maintenance: f.input.maintenance },
    c,
    db,
    undefined,
    "prepared-activation-candidates",
  );
  expect(r.status).toBe(200);
  expect(
    activationCandidatesSchema
      .parse(await r.json())
      .records.map((x) => x.runId),
  ).toEqual([f.restore.runId]);
});
