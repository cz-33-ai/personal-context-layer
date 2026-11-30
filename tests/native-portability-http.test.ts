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
import {
  ensureAuthSchema,
  register,
  createSession,
  sessionCookie,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import { handleNativePortability } from "../src/server/context-layer-portability-http";
import { ContextService as LegacyContext } from "../src/server/core";
import { MemoryService } from "../src/server/context-layer/memory";
import { AudioService } from "../src/server/context-layer/audio";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { PortabilityService } from "../src/server/context-layer/portability";
import { PreparedActivationService } from "../src/server/context-layer/activation";
import {
  decodePortableZip,
  encodePortableZip,
} from "../src/server/context-layer/portable-zip";
import { portableArchiveMaxBytes } from "../src/shared/portable-archive";
import { encode, sha } from "../src/server/context-layer/portable-format";
import type { Actor } from "../src/shared/types";
import type { RestoreInspection } from "../src/shared/portability";
// Real owner sessions and actual prepare/export/restore/internal activation chain.
// No SQL active-route fixture, no public activation or external providers.
const origin = "https://native-archive.example.test",
  privateText = "【合成】仅本账户的个人正文。";
let db: Database,
  owner: Actor,
  cookie: string,
  preparedRun: string,
  consumedRestore: string;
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
  const user = await register(
    db,
    `${randomUUID()}@example.test`,
    "SyntheticArchivePassword42!",
    "合成备份测试",
  );
  owner = { ownerId: user.id, scopes: ["all"], operations: ["read", "manage"] };
  cookie = sessionCookie(await createSession(db, user.id)).split(";")[0];
  await new LegacyContext(db).importSource(owner, {
    title: "合成旧讨论",
    content: privateText,
    scope: "personal",
  });
  const maintenance = await new MaintenanceService(db).enter(owner, {
    token: randomUUID(),
    epoch: 1,
  });
  const migration = new LegacyMigrationService(db);
  const preview = await migration.preview(owner, maintenance);
  const prep = await migration.prepare(owner, {
    maintenance,
    snapshotToken: preview.snapshotToken,
  });
  preparedRun = prep.runId;
  const portable = new PortabilityService(db);
  const bundle = await portable.exportPrepared(owner, {
    runId: prep.runId,
    maintenance,
  });
  const restored = await portable.restorePrepared(owner, bundle, {
    runId: prep.runId,
    maintenance,
  });
  consumedRestore = restored.runId;
  await new PreparedActivationService(db).activate(owner, {
    preparationRunId: prep.runId,
    restoreRunId: restored.runId,
    maintenance,
    acknowledgement: "unique_truth_forward_repair_only",
    idempotencyKey: randomUUID(),
  });
});
function request(
  path: string,
  method = "GET",
  data?: unknown,
  session = cookie,
  extra: Record<string, string> = {},
) {
  return new Request(`${origin}/api${path}`, {
    method,
    headers: {
      Cookie: session,
      Origin: origin,
      "Content-Type": "application/json",
      ...extra,
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
}
async function json<T>(response: Response, status = 200): Promise<T> {
  const data = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return data as T;
}
async function call(
  path: string,
  method = "GET",
  data?: unknown,
  session = cookie,
  extra: Record<string, string> = {},
  override = db,
) {
  return handleApi(
    request(path, method, data, session, extra),
    path.split("?")[0],
    override,
  );
}
async function archive() {
  const response = await call("/v2/portability/export", "POST", {
    writeEpoch: 3,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(response.headers.get("x-archive-capability")).toBe(
    "isolated-restore-only",
  );
  return new Uint8Array(await response.arrayBuffer());
}
async function restore(
  bytes: Uint8Array,
  extra: Record<string, string> = {},
  session = cookie,
) {
  const req = new Request(`${origin}/api/v2/portability/restore`, {
    method: "POST",
    headers: {
      Cookie: session,
      Origin: origin,
      "Content-Type": "application/zip",
      "X-Workspace-Epoch": "3",
      ...extra,
    },
    body: new Uint8Array(bytes),
  });
  return handleApi(req, "/v2/portability/restore", db);
}
async function activeDataset() {
  return (
    await db.query<{ active_dataset_id: string }>(
      "SELECT active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0].active_dataset_id;
}
function wrapped(
  hook: (
    sql: string,
    params: unknown[] | undefined,
    result: unknown,
  ) => Promise<void>,
): Database {
  return {
    async query<T>(sql: string, params?: unknown[]) {
      const result = await db.query<T>(sql, params);
      await hook(sql, params, result);
      return result;
    },
    async transaction(fn) {
      const seen: Array<{
        sql: string;
        params: unknown[] | undefined;
        result: unknown;
      }> = [];
      const result = await db.transaction(async (tx) => {
        const wrapped: Database = {
          async query<T>(sql: string, params?: unknown[]) {
            const result = await tx.query<T>(sql, params);
            seen.push({ sql, params, result });
            return result;
          },
          transaction: async (nested) => nested(wrapped),
        };
        return fn(wrapped);
      });
      // Inject only after the owner transaction commits, as a genuinely intervening operation.
      for (const row of seen) await hook(row.sql, row.params, row.result);
      return result;
    },
  };
}
describe("new workspace complete archive HTTP", () => {
  it("downloads a complete ZIP after actual internal cutover, including old archive and binary media", async () => {
    const provider = {
      understandingModel: "synthetic-no-calls",
      transcribe: async () => {
        throw Error("No provider call");
      },
      understand: async () => {
        throw Error("No provider call");
      },
    };
    await new AudioService(db, provider).ingest(owner, {
      scope: "work",
      bytes: new Uint8Array([0, 1, 127, 128, 255]),
      filename: "synthetic.wav",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    const bytes = await archive(),
      bundle = decodePortableZip(bytes);
    expect(
      bundle.files.some(
        (f) =>
          f.path.startsWith("media/") &&
          [...f.bytes].join() === "0,1,127,128,255",
      ),
    ).toBe(true);
    expect(
      bundle.files.some((f) =>
        new TextDecoder().decode(f.bytes).includes(privateText),
      ),
    ).toBe(true);
    expect(
      bundle.files.some((f) =>
        new TextDecoder()
          .decode(f.bytes)
          .includes('"type":"pcl_legacy_records"'),
      ),
    ).toBe(true);
  });
  it("imports one verified isolated copy through binary HTTP, reuses it, and keeps the selected truth", async () => {
    const bytes = await archive(),
      dataset = await activeDataset();
    const first = await json<RestoreInspection>(await restore(bytes));
    expect(first).toMatchObject({ status: "verified_isolated", active: false });
    expect((await json<RestoreInspection>(await restore(bytes))).runId).toBe(
      first.runId,
    );
    expect(await activeDataset()).toBe(dataset);
    expect(
      await json(await call(`/v2/portability/restores/${first.runId}`)),
    ).toMatchObject({ status: "verified_isolated", active: false });
  });
  it("cancels the exact ordinary copy without touching consumed active restoration", async () => {
    const bytes = await archive();
    const run = await json<RestoreInspection>(await restore(bytes)),
      dataset = await activeDataset();
    expect(
      await json(
        await call("/v2/portability/cancel", "POST", {
          writeEpoch: 3,
          runId: run.runId,
        }),
      ),
    ).toMatchObject({ status: "cancelled", active: false });
    expect(await activeDataset()).toBe(dataset);
    await json(
      await call("/v2/portability/cancel", "POST", {
        writeEpoch: 3,
        runId: consumedRestore,
      }),
      404,
    );
    expect(await activeDataset()).toBe(dataset);
    expect(
      (
        await json<{ records: RestoreInspection[] }>(
          await call("/v2/portability/restores"),
        )
      ).records.every((r) => r.runId !== consumedRestore),
    ).toBe(true);
  });
  it("denies another owner and delegation without reading the upload", async () => {
    const bytes = await archive(),
      user = await register(
        db,
        `${randomUUID()}@example.test`,
        "SyntheticArchivePassword42!",
        "另一合成账户",
      );
    const foreign = sessionCookie(await createSession(db, user.id)).split(
      ";",
    )[0];
    const own = await json<RestoreInspection>(await restore(bytes));
    await json(
      await call(
        `/v2/portability/restores/${own.runId}`,
        "GET",
        undefined,
        foreign,
      ),
      409,
    );
    await expect(
      handleNativePortability(
        request("/v2/portability/restore", "POST"),
        "/v2/portability/restore",
        db,
        { ...owner, clientId: "synthetic-agent" },
        async () => {
          throw Error("Must not read");
        },
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("rejects old epoch, dataset injection, query parameters and repeated header values", async () => {
    await json(
      await call("/v2/portability/export", "POST", { writeEpoch: 2 }),
      409,
    );
    await json(
      await call("/v2/portability/export", "POST", {
        writeEpoch: 3,
        datasetId: "default",
      }),
      400,
    );
    await json(await call("/v2/portability/restores?ownerId=other"), 400);
    await json(
      await restore(new Uint8Array([1]), { "X-Workspace-Epoch": "3,3" }),
      400,
    );
  });
  it("rejects maintenance before consuming the potentially large binary body", async () => {
    const bytes = await archive();
    await new MaintenanceService(db).enter(owner, {
      token: randomUUID(),
      epoch: 3,
    });
    let read = false;
    const req = request("/v2/portability/restore", "POST", undefined, cookie, {
      "Content-Type": "application/zip",
      "X-Workspace-Epoch": "4",
    });
    Object.defineProperty(req, "body", {
      get: () => {
        read = true;
        return new ReadableStream({
          start(c) {
            c.enqueue(bytes);
            c.close();
          },
        });
      },
    });
    await expect(
      handleNativePortability(
        req,
        "/v2/portability/restore",
        db,
        owner,
        async () => ({}),
      ),
    ).rejects.toMatchObject({ code: "owner_maintenance" });
    expect(read).toBe(false);
  });
  it("rejects routing changes made while reading a binary upload", async () => {
    const bytes = await archive();
    let changed = false;
    const req = request("/v2/portability/restore", "POST", undefined, cookie, {
      "Content-Type": "application/zip",
      "X-Workspace-Epoch": "3",
    });
    Object.defineProperty(req, "body", {
      get: () =>
        new ReadableStream({
          async start(c) {
            if (!changed) {
              changed = true;
              await db.query(
                "UPDATE pcl_owner_routes SET write_epoch=4 WHERE owner_id=$1",
                [owner.ownerId],
              );
            }
            c.enqueue(bytes);
            c.close();
          },
        }),
    });
    await expect(
      handleNativePortability(
        req,
        "/v2/portability/restore",
        db,
        owner,
        async () => ({}),
      ),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    expect(
      (
        await db.query(
          "SELECT 1 FROM pcl_restore_runs WHERE owner_id=$1 AND preparation_run_id IS NULL",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });
  it("reauthorizes a session revoked during upload before committing a restored copy", async () => {
    const bytes = await archive();
    let revoked = false;
    const req = request("/v2/portability/restore", "POST", undefined, cookie, {
      "Content-Type": "application/zip",
      "X-Workspace-Epoch": "3",
    });
    Object.defineProperty(req, "body", {
      get: () =>
        new ReadableStream({
          async start(c) {
            if (!revoked) {
              revoked = true;
              await db.query("DELETE FROM sessions WHERE user_id=$1", [
                owner.ownerId,
              ]);
            }
            c.enqueue(bytes);
            c.close();
          },
        }),
    });
    await expect(
      handleNativePortability(
        req,
        "/v2/portability/restore",
        db,
        owner,
        async () => ({}),
      ),
    ).rejects.toMatchObject({ status: 401 });
    expect(
      (
        await db.query(
          "SELECT 1 FROM pcl_restore_runs WHERE owner_id=$1 AND preparation_run_id IS NULL",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });
  it("requires login, production verification and same-origin mutation", async () => {
    await json(
      await call("/v2/portability/export", "POST", { writeEpoch: 3 }, ""),
      401,
    );
    await json(
      await call("/v2/portability/export", "POST", { writeEpoch: 3 }, cookie, {
        Origin: "https://foreign.example.test",
      }),
      403,
    );
    vi.stubEnv("NODE_ENV", "production");
    await json(
      await call("/v2/portability/export", "POST", { writeEpoch: 3 }),
      403,
    );
  });
  it("rejects damaged, compressed/unknown, incomplete and oversized binary input", async () => {
    const bytes = await archive();
    await json(await restore(new Uint8Array([1, 2, 3])), 400);
    await json(
      await restore(bytes, { "Content-Type": "application/json" }),
      415,
    );
    await json(
      await restore(bytes, { "Content-Length": String(bytes.length + 1) }),
      400,
    );
    await json(
      await restore(bytes, {
        "Content-Length": String(portableArchiveMaxBytes + 1),
      }),
      413,
    );
  });
  it("cancels a stream that exceeds the wire limit instead of buffering it", async () => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(portableArchiveMaxBytes + 1));
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request(`${origin}/api/v2/portability/restore`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/zip",
        "X-Workspace-Epoch": "3",
      },
      body: stream,
      duplex: "half",
    } as RequestInit);
    await json(await handleApi(req, "/v2/portability/restore", db), 413);
    expect(cancelled).toBe(true);
  });
  it("keeps foreign origin lifecycle pending and never treats it as an active restore", async () => {
    const parsed = decodePortableZip(await archive());
    const manifest = JSON.parse(
      new TextDecoder().decode(parsed.files[0].bytes),
    );
    manifest.originInstance = randomUUID();
    manifest.packageId = randomUUID();
    parsed.files[0].bytes = encode(manifest);
    const run = await json<RestoreInspection>(
      await restore(encodePortableZip(parsed)),
    );
    expect(run).toMatchObject({ status: "lifecycle_pending", active: false });
    expect(await activeDataset()).toBe(`restore:${consumedRestore}`);
  });
  it("rejects a downloaded old backup after source deletion and clears its pending ordinary copy", async () => {
    const bytes = await archive(),
      run = await json<RestoreInspection>(await restore(bytes));
    const binding = (
      await db.query<{ target_id: string }>(
        "SELECT target_id FROM pcl_legacy_origin_bindings WHERE owner_id=$1 AND dataset_id=$2 AND origin_type='source' AND target_kind='capture'",
        [owner.ownerId, await activeDataset()],
      )
    ).rows[0];
    await new MemoryService(db).deleteCapture(
      owner,
      binding.target_id,
      randomUUID(),
    );
    expect(
      await json(await call(`/v2/portability/restores/${run.runId}`)),
    ).toMatchObject({ status: "rejected", active: false });
    expect(await json(await restore(bytes))).toMatchObject({
      status: "rejected",
      active: false,
    });
  });
  it("returns recent bounded metadata and a truncation flag without any archive body", async () => {
    const bytes = await archive();
    const digest = sha(decodePortableZip(bytes).files[0].bytes);
    for (let i = 0; i < 22; i++)
      await db.query(
        "INSERT INTO pcl_restore_runs(owner_id,id,dataset_id,digest,source_package_id,source_instance,source_portability_id,status,counts,created_at,expires_at) VALUES($1,$2,$3,$4,'synthetic-package','synthetic-instance','synthetic-owner','cancelled','{}',now(),now())",
        [
          owner.ownerId,
          randomUUID(),
          `restore:metadata-${i}`,
          `${digest}-${i}`,
        ],
      );
    const list = await json<{ records: RestoreInspection[]; hasMore: boolean }>(
      await call("/v2/portability/restores"),
    );
    expect(list.records).toHaveLength(20);
    expect(list.hasMore).toBe(true);
    expect(JSON.stringify(list)).not.toContain(privateText);
  });
  it("does not publish a ZIP when its export receipt is revoked after archive generation", async () => {
    let changed = false;
    const racing = wrapped(async (sql) => {
      if (!changed && sql.startsWith("INSERT INTO pcl_export_receipts")) {
        changed = true;
        await db.query(
          "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1",
          [owner.ownerId],
        );
      }
    });
    await json(
      await call(
        "/v2/portability/export",
        "POST",
        { writeEpoch: 3 },
        cookie,
        {},
        racing,
      ),
      409,
    );
  });
  it("does not publish a ZIP when actual Memory changes without a premature cached success", async () => {
    let changed = false;
    const racing = wrapped(async (sql) => {
      if (!changed && sql.startsWith("INSERT INTO pcl_export_receipts")) {
        changed = true;
        await db.query(
          "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"合成新依据\"') WHERE owner_id=$1 AND dataset_id=$2",
          [owner.ownerId, await activeDataset()],
        );
      }
    });
    await json(
      await call(
        "/v2/portability/export",
        "POST",
        { writeEpoch: 3 },
        cookie,
        {},
        racing,
      ),
      409,
    );
  });
  it("does not expose old preparation or consumed restoration through the ordinary run panel", async () => {
    await json(await call(`/v2/portability/restores/${consumedRestore}`), 404);
    await json(
      await call("/v2/portability/cancel", "POST", {
        writeEpoch: 3,
        runId: preparedRun,
      }),
      404,
    );
    await json(
      await call("/v2/portability/activate", "POST", { writeEpoch: 3 }),
      404,
    );
  });
  it("isolates two actually admitted owners even when the other account possesses the complete ZIP", async () => {
    const bytes = await archive();
    const own = await json<RestoreInspection>(await restore(bytes));
    const user = await register(
      db,
      `${randomUUID()}@example.test`,
      "SyntheticArchivePassword42!",
      "另一合成新工作台",
    );
    const other: Actor = {
      ownerId: user.id,
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const otherCookie = sessionCookie(await createSession(db, user.id)).split(
      ";",
    )[0];
    const ticket = await new MaintenanceService(db).enter(other, {
      token: randomUUID(),
      epoch: 1,
    });
    const migration = new LegacyMigrationService(db);
    const preview = await migration.preview(other, ticket);
    const prepared = await migration.prepare(other, {
      maintenance: ticket,
      snapshotToken: preview.snapshotToken,
    });
    const prep = { runId: prepared.runId, maintenance: ticket };
    const portable = new PortabilityService(db);
    const pack = await portable.exportPrepared(other, prep);
    const copy = await portable.restorePrepared(other, pack, prep);
    await new PreparedActivationService(db).activate(other, {
      preparationRunId: prepared.runId,
      restoreRunId: copy.runId,
      maintenance: ticket,
      acknowledgement: "unique_truth_forward_repair_only",
      idempotencyKey: randomUUID(),
    });
    await json(
      await call(
        `/v2/portability/restores/${own.runId}`,
        "GET",
        undefined,
        otherCookie,
      ),
      404,
    );
    await json(
      await call(
        "/v2/portability/cancel",
        "POST",
        { writeEpoch: 3, runId: own.runId },
        otherCookie,
      ),
      404,
    );
    await json(await restore(bytes, {}, otherCookie), 400);
    const listing = await json<{ records: RestoreInspection[] }>(
      await call("/v2/portability/restores", "GET", undefined, otherCookie),
    );
    expect(listing.records).toEqual([]);
    expect(
      await json(await call(`/v2/portability/restores/${own.runId}`)),
    ).toMatchObject({ status: "verified_isolated", active: false });
  });
});
