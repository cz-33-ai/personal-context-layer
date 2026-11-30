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
import {
  ensureAuthSchema,
  createSession,
  sessionCookie,
  hashToken,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import { NativeTransferFreezeService } from "../src/server/context-layer/native-transfer-freeze";
import { PortabilityService } from "../src/server/context-layer/portability";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { activationState } from "../src/server/context-layer/activation-authorization";
import { requireOwnerRoute } from "../src/server/owner-routing";
import { nativeTransferFreezeSchema } from "../src/shared/native-transfer-freeze";
import type { Actor } from "../src/shared/types";
let db: Database, owner: Actor, other: Actor, cookie: string, token: string;
const origin = "https://native-transfer.example.test";
let target: {
  id: string;
  ownerId: string;
  targetInstance: string;
  targetPortabilityId: string;
  targetOwnerId: string;
};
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
  vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE", "owner-v1");
  async function actor() {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic transfer',clock_timestamp())",
      [id, `${id}@example.test`],
    );
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [id],
    );
    return {
      ownerId: id,
      scopes: ["all"],
      operations: ["read", "manage"],
    } satisfies Actor;
  }
  owner = await actor();
  other = await actor();
  token = await createSession(db, owner.ownerId);
  cookie = sessionCookie(token).split(";")[0];
  target = {
    id: "target-one",
    ownerId: owner.ownerId,
    targetInstance: randomUUID(),
    targetPortabilityId: randomUUID(),
    targetOwnerId: randomUUID(),
  };
  vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS", JSON.stringify([target]));
});
async function fixture() {
  const memory = new MemoryService(db),
    text = "【合成】跨实例交接来源原文。";
  const cap = await memory.ingestCapture(owner, {
    streamId: randomUUID(),
    sequence: 0,
    scope: "work",
    text,
    occurredAt: null,
    speaker: "user",
    idempotencyKey: randomUUID(),
  });
  const event = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成交接",
      text,
      occurredAt: null,
      attribution: "user",
    },
    sourceRefs: [{ captureId: cap.entityId, revision: 1, quote: text }],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  const context = await new ContextService(db).prepare(owner, {
    scope: "work",
    task: "继续交接",
    budget: 16000,
  });
  const portable = new PortabilityService(db),
    bundle = await portable.export(owner);
  const receipt = (
    await db.query<{ id: string; digest: string }>(
      "SELECT id,digest FROM pcl_export_receipts WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0];
  return {
    cap,
    event,
    context,
    bundle,
    input: {
      packageId: receipt.id,
      digest: receipt.digest,
      writeEpoch: 1,
      targetId: target.id,
      idempotencyKey: randomUUID(),
      acknowledgement: "source_stops_until_forward_repair" as const,
    },
  };
}
const service = (
  database = db,
  reauthorize: (tx: Database, actor: Actor) => Promise<void> = async () => {},
) => new NativeTransferFreezeService(database, { reauthorize });
async function call(
  input: unknown,
  action = "freeze-native-transfer",
  database = db,
  session = cookie,
  signal?: AbortSignal,
) {
  const path = `/v2/portability/${action}`;
  return handleApi(
    new Request(`${origin}/api${path}`, {
      method: "POST",
      headers: {
        Cookie: session,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      signal,
    }),
    path,
    database,
  );
}
function intercept(after: (tx: Database) => Promise<void>, pattern: RegExp) {
  let hit = false;
  const wrap = (inner: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const result = await inner.query<T>(sql, params);
      if (!hit && pattern.test(sql)) {
        hit = true;
        await after(inner);
      }
      return result;
    },
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
  });
  return { db: wrap(db), reached: () => hit };
}
async function unchanged(before: string) {
  expect(await activationState(db, owner.ownerId)).toBe(before);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_native_transfer_freezes WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
  expect((await requireOwnerRoute(db, owner.ownerId, "pcl", 1)).mode).toBe(
    "active",
  );
}
it("source freeze counterexample: unrelated user mutation during route CAS rolls back", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const hook = intercept(async (tx) => {
    expect(
      (
        await tx.query(
          "UPDATE users SET name='injected' WHERE id=$1 RETURNING id",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(1);
  }, /UPDATE pcl_owner_routes r SET mode='migrating'/);
  const response = await call(f.input, "freeze-native-transfer", hook.db);
  expect(hook.reached()).toBe(true);
  expect(response.status).toBe(409);
  await unchanged(before);
});
it("source freeze counterexample: global instance substitution during final route read rolls back", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const instance = (
    await db.query<{ instance_id: string }>(
      "SELECT instance_id FROM pcl_portability_instance WHERE id='instance'",
    )
  ).rows[0].instance_id;
  let reads = 0;
  const wrap = (inner: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const result = await inner.query<T>(sql, params);
      if (
        sql.startsWith("SELECT to_jsonb(r) AS row FROM pcl_owner_routes") &&
        ++reads === 2
      ) {
        expect(
          (
            await inner.query(
              "UPDATE pcl_portability_instance SET instance_id=$1 WHERE id='instance' RETURNING id",
              [randomUUID()],
            )
          ).rows,
        ).toHaveLength(1);
      }
      return result;
    },
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
  });
  const response = await call(f.input, "freeze-native-transfer", wrap(db));
  expect(reads).toBe(2);
  expect(response.status).toBe(409);
  expect(
    (
      await db.query(
        "SELECT instance_id FROM pcl_portability_instance WHERE id='instance'",
      )
    ).rows[0].instance_id,
  ).toBe(instance);
  await unchanged(before);
});
it("actually freezes native source and preserves exact plaintext for forward verification", async () => {
  const f = await fixture();
  const rowsBefore = (
    await db.query(
      "SELECT to_jsonb(c) AS row FROM pcl_captures c WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows;
  const result = await call(f.input);
  expect(result.status).toBe(200);
  const data = await result.json();
  expect(data).toMatchObject({
    purpose: "native_transfer_source_frozen",
    permission: "none",
    canApply: false,
    targetAdmissionImplemented: false,
    receipt: {
      packageId: f.input.packageId,
      digest: f.input.digest,
      originalWriteEpoch: 1,
      frozenWriteEpoch: 2,
      status: "source_frozen",
      repairPolicy: "forward_only",
      target,
    },
  });
  expect(
    (
      await db.query(
        "SELECT mode,write_epoch,maintenance_token,resumed_token FROM pcl_owner_routes WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toEqual([
    {
      mode: "migrating",
      write_epoch: 2,
      maintenance_token: null,
      resumed_token: null,
    },
  ]);
  expect(
    (
      await db.query(
        "SELECT to_jsonb(c) AS row FROM pcl_captures c WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toEqual(rowsBefore);
  await expect(
    requireOwnerRoute(db, owner.ownerId, "pcl", 2),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  expect((await call(f.input, "native-transfer-freeze-status")).status).toBe(
    200,
  );
  expect((await call(f.input, "native-transfer-freeze-history")).status).toBe(
    200,
  );
  await expect(
    requireOwnerRoute(db, other.ownerId, "pcl", 1),
  ).resolves.toMatchObject({ mode: "active" });
});
it("old reads writes exports and both maintenance operations cannot reopen frozen source", async () => {
  const f = await fixture();
  expect((await call(f.input)).status).toBe(200);
  const memory = new MemoryService(db);
  await expect(memory.listMemory(owner, "work")).rejects.toMatchObject({
    code: "owner_maintenance",
  });
  await expect(
    memory.ingestCapture(owner, {
      streamId: randomUUID(),
      sequence: 0,
      scope: "work",
      text: "【合成】迟到写入",
      occurredAt: null,
      speaker: "user",
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  await expect(
    new ContextService(db).prepare(owner, {
      scope: "work",
      task: "迟到续接",
      budget: 16000,
    }),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  await expect(new PortabilityService(db).export(owner)).rejects.toMatchObject({
    code: "owner_maintenance",
  });
  const maintenance = new MaintenanceService(db),
    ticket = { token: randomUUID(), epoch: 2 };
  await expect(maintenance.enter(owner, ticket)).rejects.toMatchObject({
    code: "maintenance_conflict",
  });
  await expect(maintenance.resume(owner, ticket)).rejects.toMatchObject({
    code: "maintenance_conflict",
  });
});
it("same command repeats history with no source read or renewal after configuration withdrawal", async () => {
  const f = await fixture();
  const response = await call(f.input);
  expect(response.status).toBe(200);
  const saved = (await response.json()).receipt;
  vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE", "");
  vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS", "");
  const wrap = (inner: Database): Database => ({
    query: <T>(sql: string, params?: unknown[]) => {
      if (
        /\b(pcl_captures|pcl_objects|pcl_audio|pcl_export_receipts)\b/.test(sql)
      )
        throw new Error("unexpected current source read");
      return inner.query<T>(sql, params);
    },
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
  });
  const repeat = await call(f.input, "freeze-native-transfer", wrap(db));
  expect(repeat.status).toBe(200);
  expect(await repeat.json()).toMatchObject({
    purpose: "history_locator_only",
    receipt: saved,
  });
  const history = await call(
    f.input,
    "native-transfer-freeze-history",
    wrap(db),
  );
  expect(history.status).toBe(200);
  expect(await history.json()).toMatchObject({ receipt: saved });
  expect((await call(f.input, "native-transfer-freeze-status")).status).toBe(
    503,
  );
});
it("history not found leaves original command possibly in flight and does not freeze", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const response = await call(f.input, "native-transfer-freeze-history");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "source_freeze_history_not_found",
    requestStillMayBeInFlight: true,
    receipt: null,
    canApply: false,
  });
  await unchanged(before);
});
it("four original command contenders produce one freeze and three histories", async () => {
  const f = await fixture();
  const results = await Promise.all(
    Array.from({ length: 4 }, () => service().freeze(owner, f.input)),
  );
  expect(
    results.filter((r) => r.purpose === "native_transfer_source_frozen"),
  ).toHaveLength(1);
  expect(
    results.filter((r) => r.purpose === "history_locator_only"),
  ).toHaveLength(3);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_native_transfer_freezes WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
});
for (const field of [
  "idempotencyKey",
  "targetId",
  "digest",
  "writeEpoch",
] as const)
  it(`another ${field} cannot replace original frozen transfer`, async () => {
    const f = await fixture();
    await service().freeze(owner, f.input);
    const before = await activationState(db, owner.ownerId);
    const changed = {
      ...f.input,
      [field]:
        field === "writeEpoch"
          ? 2
          : field === "digest"
            ? "f".repeat(64)
            : randomUUID(),
    };
    await expect(service().freeze(owner, changed)).rejects.toMatchObject({
      code: "native_transfer_freeze_changed",
    });
    expect(await activationState(db, owner.ownerId)).toBe(before);
  });
for (const config of [
  "flag",
  "missing",
  "bad_json",
  "extra_field",
  "duplicate",
  "wrong_owner",
  "oversize",
] as const)
  it(`rejects ${config} target deployment before ledger or route changes`, async () => {
    const f = await fixture(),
      before = await activationState(db, owner.ownerId);
    if (config === "flag")
      vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE", "");
    else
      vi.stubEnv(
        "CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS",
        config === "missing"
          ? ""
          : config === "bad_json"
            ? "{"
            : config === "extra_field"
              ? JSON.stringify([{ ...target, token: "forbidden" }])
              : config === "duplicate"
                ? JSON.stringify([target, target])
                : config === "wrong_owner"
                  ? JSON.stringify([{ ...target, ownerId: other.ownerId }])
                  : " ".repeat(32769),
      );
    expect((await call(f.input)).status).toBe(503);
    await unchanged(before);
  });
it("same actual source instance cannot be its transfer destination", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  target.targetInstance = (
    await db.query<{ instance_id: string }>(
      "SELECT instance_id FROM pcl_portability_instance WHERE id='instance'",
    )
  ).rows[0].instance_id;
  vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS", JSON.stringify([target]));
  expect((await call(f.input)).status).toBe(409);
  await unchanged(before);
});
it("another owner cannot freeze this owner's ordinary export", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  vi.stubEnv(
    "CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS",
    JSON.stringify([{ ...target, ownerId: other.ownerId }]),
  );
  await expect(service().freeze(other, f.input)).rejects.toMatchObject({
    code: "portable_source_seal_unavailable",
  });
  await unchanged(before);
});
for (const reason of [
  "revoked",
  "expired",
  "changed_body",
  "wrong_digest",
] as const)
  it(`rejects ${reason} actual source export`, async () => {
    const f = await fixture();
    if (reason === "revoked")
      await db.query(
        "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (reason === "expired")
      await db.query(
        "UPDATE pcl_export_receipts SET expires_at=clock_timestamp()-interval '1 second' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (reason === "changed_body")
      await db.query(
        "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"【合成】已变化正文\"') WHERE owner_id=$1",
        [owner.ownerId],
      );
    const before = await activationState(db, owner.ownerId),
      input =
        reason === "wrong_digest"
          ? { ...f.input, digest: "a".repeat(64) }
          : f.input;
    expect((await call(input)).status).toBe(409);
    await unchanged(before);
  });
for (const stage of ["insert", "route"] as const)
  for (const fault of [
    "delete_session",
    "withdraw_verification",
    "cancel",
    "config",
    "data",
    "ledger",
  ] as const)
    it(`rolls back ${fault} after actual ${stage}`, async () => {
      const f = await fixture(),
        before = await activationState(db, owner.ownerId),
        controller = new AbortController();
      const hook = intercept(
        async (tx) => {
          if (fault === "delete_session")
            expect(
              (
                await tx.query(
                  "DELETE FROM sessions WHERE token_hash=$1 RETURNING user_id",
                  [hashToken(token)],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "withdraw_verification")
            expect(
              (
                await tx.query(
                  "UPDATE users SET email_verified_at=NULL WHERE id=$1 RETURNING id",
                  [owner.ownerId],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "cancel") controller.abort();
          if (fault === "config")
            vi.stubEnv(
              "CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS",
              JSON.stringify([{ ...target, targetOwnerId: randomUUID() }]),
            );
          if (fault === "data")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"【合成】写后改动\"') WHERE owner_id=$1 RETURNING id",
                  [owner.ownerId],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "ledger")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_native_transfer_freezes SET input_hash=$2 WHERE owner_id=$1 RETURNING owner_id",
                  [owner.ownerId, "b".repeat(64)],
                )
              ).rows,
            ).toHaveLength(1);
        },
        stage === "insert"
          ? /INSERT INTO pcl_native_transfer_freezes/
          : /UPDATE pcl_owner_routes r SET mode='migrating'/,
      );
      const response = await call(
        f.input,
        "freeze-native-transfer",
        hook.db,
        cookie,
        controller.signal,
      );
      expect(hook.reached()).toBe(true);
      expect(response.status).toBe(
        fault === "delete_session"
          ? 401
          : fault === "withdraw_verification"
            ? 403
            : fault === "config"
              ? 409
              : fault === "cancel"
                ? 409
                : 409,
      );
      await unchanged(before);
    });
it("actual route mutation after INSERT is rejected by original full SQL route fence", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const hook = intercept(async (tx) => {
    expect(
      (
        await tx.query(
          "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING owner_id",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(1);
  }, /INSERT INTO pcl_native_transfer_freezes/);
  expect((await call(f.input, "freeze-native-transfer", hook.db)).status).toBe(
    409,
  );
  expect(hook.reached()).toBe(true);
  await unchanged(before);
});
it("last ledger read cannot withdraw the deployment flag and still freeze", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  let hit = false;
  const wrap = (inner: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const result = await inner.query<T>(sql, params);
      if (
        sql.startsWith(
          "SELECT to_jsonb(a) AS row FROM pcl_native_transfer_freezes",
        ) &&
        result.rows.length &&
        !hit
      ) {
        hit = true;
        vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE", "");
      }
      return result;
    },
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
  });
  expect((await call(f.input, "freeze-native-transfer", wrap(db))).status).toBe(
    503,
  );
  expect(hit).toBe(true);
  await unchanged(before);
});
it("final frozen body check catches actual SQL session expiry without mocking Date", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  let reads = 0,
    hit = false;
  const wrap = (inner: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const result = await inner.query<T>(sql, params);
      if (
        sql.startsWith("SELECT basis_hash FROM pcl_export_receipts") &&
        ++reads === 2
      ) {
        hit = true;
        expect(
          (
            await inner.query(
              "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1 RETURNING (expires_at>clock_timestamp()) AS valid",
              [hashToken(token)],
            )
          ).rows,
        ).toEqual([{ valid: true }]);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(
          (
            await inner.query(
              "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE token_hash=$1",
              [hashToken(token)],
            )
          ).rows,
        ).toEqual([{ valid: false }]);
      }
      return result;
    },
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
  });
  const response = await call(f.input, "freeze-native-transfer", wrap(db));
  expect(hit).toBe(true);
  expect(response.status).toBe(401);
  await unchanged(before);
});
it("status remains frozen after original receipt clock expiry and never resumes source", async () => {
  const f = await fixture();
  await service().freeze(owner, f.input);
  const far = new Date(Date.now() + 86400000);
  const result = await new NativeTransferFreezeService(db, {
    reauthorize: async () => {},
    now: () => far,
  }).status(owner, f.input);
  expect(result.status).toBe("source_frozen_current");
  expect(result.canApply).toBe(false);
});
for (const fault of ["body", "receipt", "instance", "route"] as const)
  it(`current frozen status rejects changed ${fault} while historical success remains`, async () => {
    const f = await fixture();
    await service().freeze(owner, f.input);
    if (fault === "body")
      await db.query(
        "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"【合成】冻结后改动\"') WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "receipt")
      await db.query(
        "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "instance")
      await db.query(
        "UPDATE pcl_portability_instance SET instance_id=$1 WHERE id='instance'",
        [randomUUID()],
      );
    if (fault === "route")
      await db.query(
        "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
        [owner.ownerId],
      );
    const response = await call(f.input, "native-transfer-freeze-status");
    expect(response.status).toBe(409);
    expect((await call(f.input, "native-transfer-freeze-history")).status).toBe(
      200,
    );
  });
for (const actorType of [
  "agent",
  "grant",
  "scope",
  "no_session_check",
] as const)
  it(`denies ${actorType} caller`, async () => {
    const f = await fixture(),
      before = await activationState(db, owner.ownerId);
    const actor =
      actorType === "agent"
        ? { ...owner, clientId: "agent" }
        : actorType === "grant"
          ? { ...owner, grantId: randomUUID() }
          : actorType === "scope"
            ? { ...owner, scopes: ["work"] }
            : owner;
    const svc =
      actorType === "no_session_check"
        ? new NativeTransferFreezeService(db)
        : service();
    await expect(svc.freeze(actor, f.input)).rejects.toMatchObject({
      status: actorType === "no_session_check" ? 503 : 403,
    });
    await unchanged(before);
  });
it("strict command rejects injected dataset proof material or maintenance credential", () => {
  const input = {
    packageId: randomUUID(),
    digest: "a".repeat(64),
    writeEpoch: 1,
    targetId: "target",
    idempotencyKey: "command",
    acknowledgement: "source_stops_until_forward_repair",
  };
  expect(nativeTransferFreezeSchema.safeParse(input).success).toBe(true);
  for (const field of ["datasetId", "proof", "material", "maintenanceToken"])
    expect(
      nativeTransferFreezeSchema.safeParse({ ...input, [field]: "forbidden" })
        .success,
    ).toBe(false);
});

it("actual prepared package is not a native source transfer", async () => {
  await db.query(
    "UPDATE pcl_owner_routes SET backend='legacy' WHERE owner_id=$1",
    [owner.ownerId],
  );
  const maintenance = await new MaintenanceService(db).enter(owner, {
    token: randomUUID(),
    epoch: 1,
  });
  const migration = new LegacyMigrationService(db);
  const preview = await migration.preview(owner, maintenance);
  const prepared = await migration.prepare(owner, {
    maintenance,
    snapshotToken: preview.snapshotToken,
  });
  const bundle = await new PortabilityService(db).exportPrepared(owner, {
    runId: prepared.runId,
    maintenance,
  });
  expect(bundle.files.length).toBeGreaterThan(0);
  const receipt = (
    await db.query<{ id: string; digest: string }>(
      "SELECT id,digest FROM pcl_export_receipts WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0];
  const before = await activationState(db, owner.ownerId);
  const response = await call({
    packageId: receipt.id,
    digest: receipt.digest,
    writeEpoch: maintenance.epoch,
    targetId: target.id,
    idempotencyKey: randomUUID(),
    acknowledgement: "source_stops_until_forward_repair",
  });
  expect(response.status).toBe(503);
  expect(await activationState(db, owner.ownerId)).toBe(before);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_native_transfer_freezes WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
it("pre-cancelled owner request is a definite 409 with no freeze", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId),
    controller = new AbortController();
  controller.abort();
  expect(
    (
      await call(
        f.input,
        "freeze-native-transfer",
        db,
        cookie,
        controller.signal,
      )
    ).status,
  ).toBe(409);
  await unchanged(before);
});
for (const clockChange of ["expiry", "rollback"] as const)
  it(`write-after ${clockChange} rolls back route and receipt`, async () => {
    const f = await fixture(),
      before = await activationState(db, owner.ownerId);
    let at = new Date();
    const hook = intercept(async () => {
      at = new Date(at.getTime() + (clockChange === "expiry" ? 10000 : -1));
    }, /INSERT INTO pcl_native_transfer_freezes/);
    await expect(
      new NativeTransferFreezeService(hook.db, {
        now: () => at,
        reauthorize: async () => {},
      }).freeze(owner, f.input),
    ).rejects.toMatchObject({ code: "activation_state_changed" });
    expect(hook.reached()).toBe(true);
    await unchanged(before);
  });
it("frozen source rejects old Context and State worker cannot publish pending source jobs", async () => {
  const { StateService } = await import("../src/server/context-layer/state");
  const f = await fixture();
  if (f.context.status !== "prepared") throw Error("context fixture missing");
  await service().freeze(owner, f.input);
  await expect(
    new ContextService(db).validate(owner, {
      contextId: f.context.context.contextId,
      freshnessToken: f.context.context.freshnessToken,
    }),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  const before = await activationState(db, owner.ownerId);
  // Restrict this actual worker batch to the frozen owner.
  expect(await new StateService(db).processPending(owner.ownerId)).toBe(false);
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
it("same-length frozen media replacement is rejected with no new current qualification", async () => {
  const { AudioService } = await import("../src/server/context-layer/audio");
  await new AudioService(db, {
    transcribe: async () => {
      throw Error("no provider call");
    },
    understand: async () => {
      throw Error("no provider call");
    },
  }).ingest(owner, {
    scope: "work",
    filename: "synthetic.wav",
    occurredAt: null,
    bytes: new Uint8Array([0, 1, 127, 255]),
    idempotencyKey: randomUUID(),
  });
  const f = await fixture();
  await service().freeze(owner, f.input);
  expect(
    (
      await db.query(
        "UPDATE pcl_audio SET bytes=$2 WHERE owner_id=$1 RETURNING id",
        [owner.ownerId, new Uint8Array([1, 1, 127, 255])],
      )
    ).rows,
  ).toHaveLength(1);
  const response = await call(f.input, "native-transfer-freeze-status");
  expect(response.status).toBe(409);
  expect((await call(f.input, "native-transfer-freeze-history")).status).toBe(
    200,
  );
});
it("frozen status late actual SQL session expiry rolls back injected expiry and returns 401", async () => {
  const f = await fixture();
  await service().freeze(owner, f.input);
  const before = await activationState(db, owner.ownerId);
  let reads = 0;
  const wrap = (inner: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const result = await inner.query<T>(sql, params);
      if (
        sql.startsWith("SELECT basis_hash FROM pcl_export_receipts") &&
        ++reads === 2
      ) {
        expect(
          (
            await inner.query(
              "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1 RETURNING expires_at>clock_timestamp() AS valid",
              [hashToken(token)],
            )
          ).rows,
        ).toEqual([{ valid: true }]);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return result;
    },
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
  });
  const response = await call(
    f.input,
    "native-transfer-freeze-status",
    wrap(db),
  );
  expect(reads).toBe(2);
  expect(response.status).toBe(401);
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
