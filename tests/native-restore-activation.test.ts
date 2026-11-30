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
import { NativeRestoreActivationService } from "../src/server/context-layer/native-restore-activation";
import { PortabilityService } from "../src/server/context-layer/portability";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { NativeWorkspaceService } from "../src/server/context-layer/workspace";
import {
  requireOwnerRoute,
  routableDatasetSql,
} from "../src/server/owner-routing";
import { activationState } from "../src/server/context-layer/activation-authorization";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import type { Actor } from "../src/shared/types";
let db: Database, owner: Actor, other: Actor, cookie: string, token: string;
const origin = "https://native-restore.example.test";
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
  vi.stubEnv("CONTEXT_LAYER_NATIVE_RESTORE_ACTIVATION", "owner-v1");
  async function actor() {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic restore',clock_timestamp())",
      [id, `${id}@example.test`],
    );
    // Synthetic native active account; the consumer must still execute every actual archive and admission step.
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
});
async function fixture() {
  const memory = new MemoryService(db),
    text = "【合成】原生恢复后的准确记忆。";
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
      title: "合成原生讨论",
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
    task: "继续讨论",
    budget: 16000,
  });
  expect(context.status).toBe("prepared");
  const portable = new PortabilityService(db),
    bundle = await portable.export(owner),
    zip = encodePortableZip(bundle),
    restored = await portable.restore(owner, decodePortableZip(zip));
  expect(restored.status).toBe("verified_isolated");
  return {
    cap,
    event,
    context,
    bundle,
    restored,
    dataset: `restore:${restored.runId}`,
    input: {
      restoreRunId: restored.runId,
      writeEpoch: 1,
      idempotencyKey: randomUUID(),
      acknowledgement: "unique_truth_forward_repair_only" as const,
    },
  };
}
const service = (
  database = db,
  reauthorize: (tx: Database, actor: Actor) => Promise<void> = async () => {},
) => new NativeRestoreActivationService(database, { reauthorize });
async function call(
  input: unknown,
  history = false,
  database = db,
  session = cookie,
) {
  const path = history
    ? "/v2/portability/native-restore-activation-history"
    : "/v2/portability/activate-native-restore";
  return handleApi(
    new Request(`${origin}/api${path}`, {
      method: "POST",
      headers: {
        Cookie: session,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    }),
    path,
    database,
  );
}
function intercept(
  after: (tx: Database) => Promise<void>,
  pattern = /INSERT INTO pcl_native_restore_admissions/,
) {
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
async function unchanged(
  f: Awaited<ReturnType<typeof fixture>>,
  before: string,
  status = "verified_isolated",
) {
  expect(await activationState(db, owner.ownerId)).toBe(before);
  expect(
    (
      await db.query(
        "SELECT 1 FROM pcl_datasets WHERE owner_id=$1 AND id='default'",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
  expect(
    (
      await db.query(
        "SELECT 1 FROM pcl_native_restore_admissions WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
        [owner.ownerId, f.restored.runId],
      )
    ).rows[0].status,
  ).toBe(status);
}
it("activates actual native ZIP truth, retires the old dataset and permits new workspace writes", async () => {
  const f = await fixture(),
    response = await call(f.input),
    data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(200);
  expect(data).toMatchObject({
    purpose: "native_restore_activated",
    receipt: { writeEpoch: 2, trust: "same_instance_native_current_control" },
  });
  expect(
    await requireOwnerRoute(db, owner.ownerId, "pcl", 2, f.dataset),
  ).toMatchObject({ datasetId: f.dataset });
  expect(
    (
      await db.query(
        "SELECT 1 FROM pcl_datasets WHERE owner_id=$1 AND id='default'",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
  const workspace = await new NativeWorkspaceService(db).snapshot(
    owner,
    "work",
  );
  expect(workspace.captures.records.map((c) => c.id)).toContain(f.cap.entityId);
  expect(
    (await new MemoryService(db).getMemory(owner, f.event.entityId)).payload,
  ).toMatchObject({ text: "【合成】原生恢复后的准确记忆。" });
  await expect(
    new MemoryService(db).ingestCapture(owner, {
      streamId: randomUUID(),
      sequence: 0,
      scope: "personal",
      text: "【合成】启用后新正文",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    }),
  ).resolves.toMatchObject({ revision: 1, entityId: expect.any(String) });
  await new StateService(db).processPending(owner.ownerId);
  expect(
    (
      await db.query(
        `SELECT 1 FROM pcl_heads h JOIN pcl_owner_routes r ON r.owner_id=h.owner_id AND r.active_dataset_id=h.dataset_id WHERE h.owner_id=$1 AND ${routableDatasetSql}`,
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
});
it("keeps historical success without rerunning current-source resolution, including after flag withdrawal", async () => {
  const f = await fixture();
  await service().activate(owner, f.input);
  const x = intercept(async () => {
    throw Error("must not read original receipt");
  }, /SELECT to_jsonb\(e\).*pcl_export_receipts/);
  expect(await service(x.db).activate(owner, f.input)).toMatchObject({
    status: "activation_history_found",
    canApply: false,
  });
  expect(x.reached()).toBe(false);
  vi.stubEnv("CONTEXT_LAYER_NATIVE_RESTORE_ACTIVATION", "");
  const response = await call(f.input, true);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "activation_history_found",
    requestStillMayBeInFlight: false,
  });
});
it("leaves not_found possibly in flight and never activates on history lookup", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  expect(await service().history(owner, f.input)).toMatchObject({
    status: "activation_history_not_found",
    requestStillMayBeInFlight: true,
  });
  await unchanged(f, before);
});
it("rejects a changed original command even after its epoch has retired", async () => {
  const f = await fixture();
  await service().activate(owner, f.input);
  await expect(
    service().history(owner, { ...f.input, writeEpoch: 2 }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    service().activate(owner, { ...f.input, idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ status: 409 });
});
it("serializes four original commands into one activation and three history locators", async () => {
  const f = await fixture(),
    results = await Promise.all(
      Array.from({ length: 4 }, () => service().activate(owner, f.input)),
    );
  expect(
    results.filter((r) => r.purpose === "native_restore_activated"),
  ).toHaveLength(1);
  expect(
    results.filter((r) => r.purpose === "history_locator_only"),
  ).toHaveLength(3);
  expect(
    (
      await db.query(
        "SELECT 1 FROM pcl_native_restore_admissions WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
});
for (const [name, change] of [
  [
    "foreign instance",
    "UPDATE pcl_restore_runs SET source_instance='00000000-0000-4000-8000-000000000001' WHERE owner_id=$1",
  ],
  [
    "foreign portability owner",
    "UPDATE pcl_restore_runs SET source_portability_id='00000000-0000-4000-8000-000000000002' WHERE owner_id=$1",
  ],
  [
    "lifecycle pending",
    "UPDATE pcl_restore_runs SET status='lifecycle_pending' WHERE owner_id=$1",
  ],
  [
    "revoked export",
    "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1",
  ],
  [
    "expired export",
    "UPDATE pcl_export_receipts SET expires_at=clock_timestamp()-interval '1 second' WHERE owner_id=$1",
  ],
  [
    "expired restore",
    "UPDATE pcl_restore_runs SET expires_at=clock_timestamp()-interval '1 second' WHERE owner_id=$1",
  ],
  [
    "changed source identity",
    "UPDATE pcl_portability_owners SET portability_id='00000000-0000-4000-8000-000000000003' WHERE owner_id=$1",
  ],
] as const)
  it(`rejects ${name} without admission`, async () => {
    const f = await fixture();
    await db.query(change, [owner.ownerId]);
    const before = await activationState(db, owner.ownerId);
    await expect(service().activate(owner, f.input)).rejects.toMatchObject({
      status: 400,
    });
    await unchanged(
      f,
      before,
      name === "lifecycle pending" ? "lifecycle_pending" : "verified_isolated",
    );
  });
it("rejects another owner's exact restored run", async () => {
  const f = await fixture();
  await expect(service().activate(other, f.input)).rejects.toMatchObject({
    status: 400,
  });
});
for (const target of ["default", "restore"])
  it(`rejects rewritten ${target} truth`, async () => {
    const f = await fixture();
    await db.query(
      "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"changed\"') WHERE owner_id=$1 AND dataset_id=$2",
      [owner.ownerId, target === "default" ? "default" : f.dataset],
    );
    await expect(service().activate(owner, f.input)).rejects.toMatchObject({
      status: 400,
    });
  });
for (const [name, mutate] of [
  [
    "session deletion",
    async (tx: Database) => {
      await tx.query("DELETE FROM sessions WHERE user_id=$1", [owner.ownerId]);
    },
  ],
  [
    "verification withdrawal",
    async (tx: Database) => {
      await tx.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
        owner.ownerId,
      ]);
    },
  ],
  [
    "route version",
    async (tx: Database) => {
      await tx.query(
        "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
        [owner.ownerId],
      );
    },
  ],
  [
    "SQL microsecond",
    async (tx: Database) => {
      const r = await tx.query(
        "UPDATE sessions SET expires_at=expires_at+interval '1 microsecond' WHERE user_id=$1 RETURNING *",
        [owner.ownerId],
      );
      expect(r.rows).toHaveLength(1);
    },
  ],
  [
    "restored truth",
    async (tx: Database) => {
      await tx.query(
        "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"changed\"') WHERE owner_id=$1 AND dataset_id LIKE 'restore:%'",
        [owner.ownerId],
      );
    },
  ],
] as const)
  it(`rolls back admission after ${name} changes at INSERT`, async () => {
    const f = await fixture(),
      before = await activationState(db, owner.ownerId),
      x = intercept(mutate),
      response = await call(f.input, false, x.db);
    expect([400, 401, 403, 409]).toContain(response.status);
    expect(x.reached()).toBe(true);
    await unchanged(f, before);
  });
it("rolls back deliberate old-dataset removal after a final owner-session failure", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId),
    x = intercept(async (tx) => {
      await tx.query("DELETE FROM sessions WHERE user_id=$1", [owner.ownerId]);
    }, /DELETE FROM pcl_datasets WHERE owner_id=\$1 AND id=\$2$/);
  const response = await call(f.input, false, x.db);
  expect(response.status).toBe(401);
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
});
it("rolls back when the deployment flag is withdrawn after INSERT", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId),
    x = intercept(async () => {
      vi.stubEnv("CONTEXT_LAYER_NATIVE_RESTORE_ACTIVATION", "");
    });
  expect((await call(f.input, false, x.db)).status).toBe(503);
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
});
it("checks the final admission read against a naturally expired SQL session", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const x = intercept(async (tx) => {
    await tx.query(
      "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1",
      [hashToken(token)],
    );
    const valid = (
      await tx.query<{ valid: boolean }>(
        "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE token_hash=$1",
        [hashToken(token)],
      )
    ).rows[0];
    expect(valid.valid).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const expired = (
      await tx.query<{ valid: boolean }>(
        "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE token_hash=$1",
        [hashToken(token)],
      )
    ).rows[0];
    expect(expired.valid).toBe(false);
  }, /SELECT to_jsonb\(a\) AS row FROM pcl_native_restore_admissions a WHERE owner_id=\$1 AND dataset_id=\$2/);
  const response = await call(f.input, false, x.db);
  expect(response.status).toBe(401);
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
});
it("rejects unauthenticated, scoped and Agent callers", async () => {
  const f = await fixture();
  expect((await call(f.input, false, db, "")).status).toBe(401);
  for (const actor of [
    { ...owner, clientId: "synthetic-agent" },
    { ...owner, grantId: "synthetic-grant" },
    { ...owner, scopes: ["work"] },
    { ...owner, operations: ["read"] },
  ])
    await expect(service().activate(actor, f.input)).rejects.toMatchObject({
      status: 403,
    });
});
it("requires explicit rollout and rejects client-supplied datasets or extra qualifications", async () => {
  const f = await fixture();
  vi.stubEnv("CONTEXT_LAYER_NATIVE_RESTORE_ACTIVATION", "");
  expect((await call(f.input)).status).toBe(503);
  vi.stubEnv("CONTEXT_LAYER_NATIVE_RESTORE_ACTIVATION", "owner-v1");
  for (const extra of [
    { datasetId: f.dataset },
    { qualification: true },
    { preview: {} },
  ])
    expect((await call({ ...f.input, ...extra })).status).toBe(400);
});
it("bounds both operation time and cancellation without changing the old truth", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId),
    controller = new AbortController();
  const x = intercept(async () => {
    controller.abort();
  });
  await expect(
    service(x.db).activate(owner, f.input, controller.signal),
  ).rejects.toBeTruthy();
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
  let time = new Date();
  const y = intercept(async () => {
    time = new Date(time.getTime() + 10000);
  });
  await expect(
    new NativeRestoreActivationService(y.db, {
      now: () => time,
      reauthorize: async () => {},
    }).activate(owner, f.input),
  ).rejects.toMatchObject({ status: 409 });
  expect(y.reached()).toBe(true);
  await unchanged(f, before);
});
it("rejects a route change after restore consumption instead of overwriting it", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const x = intercept(async (tx) => {
    const r = await tx.query(
      "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1 RETURNING *",
      [owner.ownerId],
    );
    expect(r.rows).toHaveLength(1);
  }, /UPDATE pcl_restore_runs SET status='activated'/);
  const response = await call(f.input, false, x.db);
  expect(response.status).toBe(409);
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
});
it("rejects an old-truth change during route replacement before deleting it", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const x = intercept(async (tx) => {
    const r = await tx.query(
      "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"late old truth\"') WHERE owner_id=$1 AND dataset_id='default' RETURNING *",
      [owner.ownerId],
    );
    expect(r.rows).toHaveLength(1);
  }, /UPDATE pcl_owner_routes(?: r)? SET active_dataset_id/);
  const response = await call(f.input, false, x.db);
  expect(response.status).toBe(409);
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
});
it("keeps the first command's historical receipt after a later native activation removes its dataset", async () => {
  const f = await fixture();
  await service().activate(owner, f.input);
  const portable = new PortabilityService(db),
    next = await portable.restore(owner, await portable.export(owner));
  await service().activate(owner, {
    ...f.input,
    restoreRunId: next.runId,
    writeEpoch: 2,
    idempotencyKey: randomUUID(),
  });
  expect(
    (
      await db.query("SELECT 1 FROM pcl_datasets WHERE owner_id=$1 AND id=$2", [
        owner.ownerId,
        f.dataset,
      ])
    ).rows,
  ).toHaveLength(0);
  expect(await service().history(owner, f.input)).toMatchObject({
    status: "activation_history_found",
    receipt: { restoreRunId: f.restored.runId },
  });
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_native_restore_admissions WHERE owner_id=$1 AND restore_run_id=$2",
        [owner.ownerId, f.restored.runId],
      )
    ).rows[0].status,
  ).toBe("revoked");
});
it("does not turn an activated dataset back into an isolated qualification on ordinary GET or cancel", async () => {
  const f = await fixture();
  await service().activate(owner, f.input);
  const path = `/v2/portability/restores/${f.restored.runId}`;
  const response = await handleApi(
    new Request(`${origin}/api${path}`, { headers: { Cookie: cookie } }),
    path,
    db,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    active: true,
    status: "activated",
  });
  expect(
    await new PortabilityService(db).cancel(owner, f.restored.runId),
  ).toMatchObject({ active: true });
  await requireOwnerRoute(db, owner.ownerId, "pcl", 2, f.dataset);
});
it("exits the old Context and requires an authorized reader to prepare a new one", async () => {
  const f = await fixture();
  if (f.context.status !== "prepared") throw Error("fixture context missing");
  const ref = {
    contextId: f.context.context.contextId,
    freshnessToken: f.context.context.freshnessToken,
  };
  await service().activate(owner, f.input);
  await expect(
    new ContextService(db).validate(owner, ref),
  ).rejects.toMatchObject({ status: 404 });
  const reader = {
    ...owner,
    clientId: "synthetic-authorized-reader",
    scopes: ["work"],
    operations: ["read"],
  };
  const next = await new ContextService(db).prepare(reader, {
    scope: "work",
    task: "明确读取最新事项",
    budget: 16000,
  });
  expect(next.status).toBe("prepared");
  if (next.status === "prepared")
    expect(next.context.content).toContain("原生恢复后的准确记忆");
});
it("preserves media bytes and imports pending processing only as inert descriptions", async () => {
  const { AudioService } = await import("../src/server/context-layer/audio");
  const audio = await new AudioService(db, {
    transcribe: async () => {
      throw Error("no replay");
    },
    understand: async () => {
      throw Error("no replay");
    },
  }).ingest(owner, {
    bytes: new Uint8Array([0, 1, 127, 255]),
    filename: "synthetic.wav",
    scope: "work",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const f = await fixture();
  await service().activate(owner, f.input);
  const media = (
    await db.query<{ bytes: Uint8Array }>(
      "SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
      [owner.ownerId, f.dataset, audio.id],
    )
  ).rows[0];
  expect([...media.bytes]).toEqual([0, 1, 127, 255]);
  expect(
    (
      await db.query(
        "SELECT 1 FROM pcl_audio_work WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, f.dataset],
      )
    ).rows,
  ).toHaveLength(0);
  expect(
    (
      await db.query(
        "SELECT 1 FROM pcl_restored_processing WHERE owner_id=$1 AND dataset_id=$2",
        [owner.ownerId, f.dataset],
      )
    ).rows.length,
  ).toBeGreaterThan(0);
  const archive = await new PortabilityService(db).export(owner);
  expect(new TextDecoder().decode(archive.files[0].bytes)).not.toContain(
    "pcl_native_restore_admissions",
  );
});
it("rejects same-length replacement of source or restored media", async () => {
  const { AudioService } = await import("../src/server/context-layer/audio");
  await new AudioService(db, {
    transcribe: async () => {
      throw Error("no replay");
    },
    understand: async () => {
      throw Error("no replay");
    },
  }).ingest(owner, {
    bytes: new Uint8Array([0, 1, 127, 255]),
    filename: "synthetic.wav",
    scope: "work",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const f = await fixture();
  const changed = await db.query(
    "UPDATE pcl_audio SET bytes=$3 WHERE owner_id=$1 AND dataset_id=$2 RETURNING *",
    [owner.ownerId, f.dataset, new Uint8Array([9, 1, 127, 255])],
  );
  expect(changed.rows).toHaveLength(1);
  await expect(service().activate(owner, f.input)).rejects.toMatchObject({
    status: 400,
  });
});
it("refuses a routed restore without its exact active admission and consumed run", async () => {
  const f = await fixture();
  await db.query(
    "UPDATE pcl_owner_routes SET active_dataset_id=$2 WHERE owner_id=$1",
    [owner.ownerId, f.dataset],
  );
  await expect(
    requireOwnerRoute(db, owner.ownerId, "pcl"),
  ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
  await db.query(
    "UPDATE pcl_owner_routes SET active_dataset_id='default' WHERE owner_id=$1",
    [owner.ownerId],
  );
  await service().activate(owner, f.input);
  await db.query(
    "UPDATE pcl_restore_runs SET status='cancelled' WHERE owner_id=$1 AND id=$2",
    [owner.ownerId, f.restored.runId],
  );
  await expect(
    requireOwnerRoute(db, owner.ownerId, "pcl"),
  ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
});
it("rejects a changed admission row read back after INSERT and rolls back every table", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  const x = intercept(async (tx) => {
    const r = await tx.query(
      "UPDATE pcl_native_restore_admissions SET input_hash=repeat('0',64) WHERE owner_id=$1 RETURNING *",
      [owner.ownerId],
    );
    expect(r.rows).toHaveLength(1);
  });
  expect((await call(f.input, false, x.db)).status).toBe(409);
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
});
it("rejects flag withdrawal during the last full SQL frame after the final session callback", async () => {
  const f = await fixture(),
    before = await activationState(db, owner.ownerId);
  let armed = false,
    hit = false;
  const wrap = (inner: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const r = await inner.query<T>(sql, params);
      if (
        /SELECT to_jsonb\(a\) AS row FROM pcl_native_restore_admissions a WHERE owner_id=\$1 AND dataset_id=\$2/.test(
          sql,
        )
      )
        armed = true;
      if (armed && !hit && /SELECT to_jsonb\(a\) AS row FROM users/.test(sql)) {
        hit = true;
        vi.stubEnv("CONTEXT_LAYER_NATIVE_RESTORE_ACTIVATION", "");
      }
      return r;
    },
    transaction: (fn) => inner.transaction((tx) => fn(wrap(tx))),
  });
  const response = await call(f.input, false, wrap(db));
  expect(hit).toBe(true);
  expect(response.status).toBe(503);
  await unchanged(f, before);
});
it("preserves every prior receipt when a later activation writes its own admission", async () => {
  const f = await fixture();
  await service().activate(owner, f.input);
  const portable = new PortabilityService(db),
    next = await portable.restore(owner, await portable.export(owner));
  const before = await activationState(db, owner.ownerId),
    x = intercept(async (tx) => {
      const r = await tx.query(
        "UPDATE pcl_native_restore_admissions SET input_hash=repeat('0',64) WHERE owner_id=$1 AND restore_run_id=$2 RETURNING *",
        [owner.ownerId, f.restored.runId],
      );
      expect(r.rows).toHaveLength(1);
    });
  const response = await call(
    {
      ...f.input,
      restoreRunId: next.runId,
      writeEpoch: 2,
      idempotencyKey: randomUUID(),
    },
    false,
    x.db,
  );
  expect(x.reached()).toBe(true);
  expect(response.status).toBe(409);
  expect(await activationState(db, owner.ownerId)).toBe(before);
});
it("preserves original prepared history and credential-free locator after native replacement", async () => {
  const { MaintenanceService } =
    await import("../src/server/context-layer/maintenance");
  const { LegacyMigrationService } =
    await import("../src/server/context-layer/legacy-migration");
  const { PreparedActivationService } =
    await import("../src/server/context-layer/activation");
  const { activationLocatorFromCommand } =
    await import("../src/shared/activation-workbench");
  await db.query(
    "UPDATE pcl_owner_routes SET backend='legacy' WHERE owner_id=$1",
    [owner.ownerId],
  );
  const maintenance = await new MaintenanceService(db).enter(owner, {
      token: randomUUID(),
      epoch: 1,
    }),
    migration = new LegacyMigrationService(db),
    preview = await migration.preview(owner, maintenance),
    prepared = await migration.prepare(owner, {
      maintenance,
      snapshotToken: preview.snapshotToken,
    });
  const portable = new PortabilityService(db),
    preparation = { runId: prepared.runId, maintenance },
    restored = await portable.restorePrepared(
      owner,
      await portable.exportPrepared(owner, preparation),
      preparation,
    );
  const command = {
    preparationRunId: prepared.runId,
    restoreRunId: restored.runId,
    maintenance,
    acknowledgement: "unique_truth_forward_repair_only" as const,
    idempotencyKey: randomUUID(),
  };
  await new PreparedActivationService(db).activate(owner, command);
  const next = await portable.restore(owner, await portable.export(owner));
  const input = {
    restoreRunId: next.runId,
    writeEpoch: maintenance.epoch + 1,
    idempotencyKey: randomUUID(),
    acknowledgement: "unique_truth_forward_repair_only" as const,
  };
  await service().activate(owner, input);
  const previous = new PreparedActivationService(db, {
    reauthorize: async () => {},
  });
  expect(await previous.historyForOwner(owner, command)).toMatchObject({
    status: "activation_history_found",
    canApply: false,
  });
  expect(
    await previous.locateForOwner(
      owner,
      await activationLocatorFromCommand(command),
    ),
  ).toMatchObject({ status: "activation_history_found", canApply: false });
  await expect(previous.activateForOwner(owner, command)).rejects.toMatchObject(
    { status: 409 },
  );
});
it("consumes only the selected native restore and deliberately clears the other isolated copy", async () => {
  const f = await fixture(),
    portable = new PortabilityService(db),
    second = await portable.restore(owner, await portable.export(owner));
  expect(second.runId).not.toBe(f.restored.runId);
  expect(await service().activate(owner, f.input)).toMatchObject({
    purpose: "native_restore_activated",
  });
  expect(
    (
      await db.query("SELECT 1 FROM pcl_datasets WHERE owner_id=$1 AND id=$2", [
        owner.ownerId,
        `restore:${second.runId}`,
      ])
    ).rows,
  ).toHaveLength(0);
  expect(await portable.inspect(owner, second.runId)).toMatchObject({
    status: "rejected",
    active: false,
  });
  await requireOwnerRoute(db, owner.ownerId, "pcl", 2, f.dataset);
});
it("restores both isolated copies and old truth when the final session fails after copy cleanup", async () => {
  const f = await fixture(),
    portable = new PortabilityService(db),
    second = await portable.restore(owner, await portable.export(owner)),
    before = await activationState(db, owner.ownerId);
  const x = intercept(async (tx) => {
    await tx.query("DELETE FROM sessions WHERE user_id=$1", [owner.ownerId]);
  }, /SELECT to_jsonb\(a\) AS row FROM pcl_native_restore_admissions a WHERE owner_id=\$1 AND dataset_id=\$2/);
  expect((await call(f.input, false, x.db)).status).toBe(401);
  expect(x.reached()).toBe(true);
  await unchanged(f, before);
  expect(await portable.inspect(owner, second.runId)).toMatchObject({
    status: "verified_isolated",
    active: false,
  });
});
