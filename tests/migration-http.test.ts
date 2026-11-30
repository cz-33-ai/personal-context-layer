import { decodePortableZip } from "../src/server/context-layer/portable-zip";
import { portableArchiveMaxBytes } from "../src/shared/portable-archive";
import { PortabilityService } from "../src/server/context-layer/portability";
import { randomUUID, createHash } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import { handleMigrationControl } from "../src/server/migration-http";
import { ContextService as LegacyContext } from "../src/server/core";
import type { Actor } from "../src/shared/types";
import type {
  LegacyMigrationReport,
  LegacyMigrationInspection,
  MigrationWorkspaceStatus,
} from "../src/shared/legacy-migration";
let db: Database;
const origin = "https://migration.example.test";
type Session = { cookie: string; actor: Actor };
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
  await ensureOAuthSchema(db);
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("TRUNCATE users,oauth_clients,auth_rate_limits CASCADE");
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("OPENAI_API_KEY", "");
});
afterEach(() => vi.unstubAllEnvs());
async function api(
  path: string,
  session?: Session,
  method = "GET",
  data?: unknown,
  headers: Record<string, string> = {},
) {
  const url = new URL(`${origin}/api${path}`);
  return handleApi(
    new Request(url, {
      method,
      headers: {
        ...(session ? { Cookie: session.cookie } : {}),
        ...(method !== "GET"
          ? { Origin: origin, "Content-Type": "application/json" }
          : {}),
        ...headers,
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
    url.pathname.slice(4),
    db,
  );
}
async function body<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json();
  expect(response.status, JSON.stringify(value)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return value as T;
}
async function session(): Promise<Session> {
  const response = await api("/auth/register", undefined, "POST", {
    email: `${randomUUID()}@example.test`,
    password: "SyntheticTestPassword42!",
    name: "合成用户",
  });
  const value = await body<{ user: { id: string } }>(response);
  return {
    cookie: response.headers.get("set-cookie")!.split(";")[0],
    actor: {
      ownerId: value.user.id,
      scopes: ["all"],
      operations: ["read", "manage"],
    },
  };
}
async function fixture(s: Session) {
  const core = new LegacyContext(db);
  const { source } = await core.importSource(s.actor, {
    title: "合成项目讨论",
    content: "合成私人正文：由甲负责，十六日交付。",
    scope: "work",
  });
  const item = await core.createItem(s.actor, {
    kind: "commitment",
    subject: "合成原型交付",
    value: "由甲负责，十六日交付。",
    scope: "work",
    status: "open",
    sourceIds: [source.id],
  });
  return { source, item };
}
async function enter(s: Session) {
  const initial = await body<MigrationWorkspaceStatus>(
    await api("/migration/status", s),
  );
  const input = { token: randomUUID(), epoch: initial.writeEpoch };
  const ticket = await body<{ token: string; epoch: number }>(
    await api("/migration/maintenance", s, "POST", input),
  );
  return { input, ticket };
}
async function prepare(s: Session, ticket: { token: string; epoch: number }) {
  const report = await body<LegacyMigrationReport>(
    await api("/migration/preview", s, "POST", { maintenance: ticket }),
  );
  const input = { maintenance: ticket, snapshotToken: report.snapshotToken };
  const run = await body<LegacyMigrationInspection>(
    await api("/migration/prepare", s, "POST", input),
  );
  return { report, input, run };
}

async function uploadArchive(
  s: Session | undefined,
  input: { runId: string; maintenance: { token: string; epoch: number } },
  bytes: Uint8Array,
  headers: Record<string, string> = {},
) {
  return handleApi(
    new Request(`${origin}/api/migration/restore-archive`, {
      method: "POST",
      headers: {
        ...(s ? { Cookie: s.cookie } : {}),
        Origin: origin,
        "Content-Type": "application/zip",
        "X-Preparation-Run": input.runId,
        "X-Maintenance-Token": input.maintenance.token,
        "X-Maintenance-Epoch": String(input.maintenance.epoch),
        ...headers,
      },
      body: new Uint8Array(bytes),
    }),
    "/migration/restore-archive",
    db,
  );
}
describe("owner migration workbench HTTP", () => {
  it("requires login and rejects request-driven owner/dataset selection", async () => {
    await body(await api("/migration/status"), 401);
    const s = await session();
    await body(await api("/migration/status?ownerId=someone", s), 400);
    await body(
      await api("/migration/maintenance", s, "POST", {
        token: randomUUID(),
        epoch: 1,
        datasetId: "evil",
      }),
      400,
    );
    await body(
      await api("/migration/maintenance", s, "POST", {
        token: randomUUID(),
        epoch: 1,
        ownerId: "someone",
      }),
      400,
    );
    expect(
      (await body<MigrationWorkspaceStatus>(await api("/migration/status", s)))
        .mode,
    ).toBe("active");
  });

  it("resumes server-owned maintenance across requests, prepares idempotently and downloads exact inspection bytes", async () => {
    const s = await session(),
      other = await session(),
      f = await fixture(s);
    const { input, ticket } = await enter(s);
    expect(
      await body(await api("/migration/maintenance", s, "POST", input)),
    ).toEqual(ticket);
    const status = await body<MigrationWorkspaceStatus>(
      await api("/migration/status", s),
    );
    expect(status).toMatchObject({
      mode: "maintenance",
      maintenance: ticket,
      activationAvailable: false,
    });
    expect(status.sources).toEqual([
      { id: f.source.id, label: f.source.title, scope: "work" },
    ]);
    expect(status.items).toEqual([
      { id: f.item.id, label: f.item.subject, scope: "work" },
    ]);
    expect(JSON.stringify(status)).not.toContain(f.source.content);
    expect(
      (
        await body<MigrationWorkspaceStatus>(
          await api("/migration/status", other),
        )
      ).maintenance,
    ).toBeNull();
    await body(await api("/dashboard", s), 503);
    await body(await api("/connections", s));
    const p = await prepare(s, ticket);
    expect(
      (
        await body<LegacyMigrationInspection>(
          await api("/migration/prepare", s, "POST", p.input),
        )
      ).runId,
    ).toBe(p.run.runId);
    const ready = await body<MigrationWorkspaceStatus>(
      await api("/migration/status", s),
    );
    expect(ready.preparation?.runId).toBe(p.run.runId);
    const download = await api("/migration/download", s, "POST", {
      maintenance: ticket,
      runId: p.run.runId,
    });
    expect(download.status).toBe(200);
    expect(download.headers.get("cache-control")).toBe("no-store");
    expect(download.headers.get("content-disposition")).toMatch(
      /^attachment; filename="legacy-preparation-.*\.json"$/,
    );
    expect(download.headers.get("x-archive-capability")).toBe(
      "isolated-inspection-only",
    );
    const bytes = new Uint8Array(await download.arrayBuffer()),
      value = JSON.parse(new TextDecoder().decode(bytes));
    expect(value.capability).toBe("isolated_inspection_only");
    expect(Array.isArray(value.records)).toBe(true);
    const receipt = (
      await db.query<{ digest: string }>(
        "SELECT digest FROM pcl_legacy_exports WHERE owner_id=$1",
        [s.actor.ownerId],
      )
    ).rows[0];
    expect(receipt.digest).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
  });

  it("downloads a formal ZIP and restores it through the authenticated binary upload", async () => {
    const s = await session();
    await fixture(s);
    const { ticket } = await enter(s),
      p = await prepare(s, ticket);
    const input = { runId: p.run.runId, maintenance: ticket };
    const download = await api("/migration/archive", s, "POST", input);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/zip");
    expect(download.headers.get("cache-control")).toBe("no-store");
    expect(download.headers.get("x-archive-capability")).toBe(
      "preparation-isolated-restore",
    );
    expect(download.headers.get("content-disposition")).toContain(".zip");
    const bytes = new Uint8Array(await download.arrayBuffer());
    expect(decodePortableZip(bytes).files[0].path).toBe("manifest.json");
    const restored = await body<{
      runId: string;
      active: boolean;
      status: string;
    }>(await uploadArchive(s, input, bytes));
    expect(restored).toMatchObject({
      active: false,
      status: "verified_isolated",
    });
    expect(await body(await uploadArchive(s, input, bytes))).toEqual(restored);
    const ready = await body<{ checks: { key: string; status: string }[] }>(
      await api("/migration/readiness", s, "POST", input),
    );
    expect(ready.checks.find((c) => c.key === "restore")?.status).toBe(
      "passed",
    );
    await body(await api("/migration/resume", s, "POST", ticket));
    await body(await uploadArchive(s, input, bytes), 409);
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_datasets WHERE owner_id=$1 AND id LIKE 'restore:%'",
          [s.actor.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });
  it.each([
    "anonymous",
    "foreign_owner",
    "foreign_origin",
    "unverified",
    "wrong_type",
    "wrong_ticket",
    "length",
    "corrupt",
  ])("rejects %s archive uploads", async (kind) => {
    const s = await session();
    await fixture(s);
    const { ticket } = await enter(s),
      p = await prepare(s, ticket),
      input = { runId: p.run.runId, maintenance: ticket };
    const response = await api("/migration/archive", s, "POST", input),
      bytes = new Uint8Array(await response.arrayBuffer());
    let actor: Session | undefined = s;
    const headers: Record<string, string> = {};
    let code = 400;
    if (kind === "anonymous") {
      actor = undefined;
      code = 401;
    }
    if (kind === "foreign_owner") {
      actor = await session();
      code = 409;
    }
    if (kind === "foreign_origin") {
      headers.Origin = "https://foreign.example.test";
      code = 403;
    }
    if (kind === "unverified") {
      vi.stubEnv("NODE_ENV", "production");
      code = 403;
    }
    if (kind === "wrong_type") {
      headers["Content-Type"] = "application/json";
      code = 415;
    }
    if (kind === "wrong_ticket") {
      headers["X-Maintenance-Token"] = randomUUID();
      code = 409;
    }
    if (kind === "length") {
      headers["Content-Length"] = String(portableArchiveMaxBytes + 1);
      code = 413;
    }
    if (kind === "corrupt") bytes[0] = 0;
    const rejected = await uploadArchive(actor, input, bytes, headers);
    expect(rejected.status).toBe(code);
    expect(
      (
        await db.query("SELECT * FROM pcl_restore_runs WHERE owner_id=$1", [
          s.actor.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("rejects an oversized stream and cancels it without creating a restore", async () => {
    const s = await session();
    await fixture(s);
    const { ticket } = await enter(s),
      p = await prepare(s, ticket);
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1048576));
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request(`${origin}/api/migration/restore-archive`, {
      method: "POST",
      headers: {
        Cookie: s.cookie,
        Origin: origin,
        "Content-Type": "application/zip",
        "X-Preparation-Run": p.run.runId,
        "X-Maintenance-Token": ticket.token,
        "X-Maintenance-Epoch": String(ticket.epoch),
      },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(
      (await handleApi(request, "/migration/restore-archive", db)).status,
    ).toBe(413);
    expect(cancelled).toBe(true);
    expect(
      (
        await db.query("SELECT * FROM pcl_restore_runs WHERE owner_id=$1", [
          s.actor.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("readiness uses a current formal restore and withdraws the result after receipt revocation", async () => {
    const s = await session();
    await fixture(s);
    const { ticket } = await enter(s),
      p = await prepare(s, ticket);
    const input = { maintenance: ticket, runId: p.run.runId };
    const portable = new PortabilityService(db);
    const bundle = await portable.exportPrepared(s.actor, input);
    const restored = await portable.restorePrepared(s.actor, bundle, input);
    const ready = await body<{
      activationAvailable: boolean;
      checks: { key: string; status: string }[];
    }>(await api("/migration/readiness", s, "POST", input));
    expect(ready.activationAvailable).toBe(false);
    expect(ready.checks.find((c) => c.key === "restore")?.status).toBe(
      "passed",
    );
    expect(ready.checks.find((c) => c.key === "clients")?.status).toBe(
      "unavailable",
    );
    expect(
      (
        await db.query("SELECT * FROM pcl_export_receipts WHERE owner_id=$1", [
          s.actor.ownerId,
        ])
      ).rows,
    ).toHaveLength(1);
    await db.query(
      "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1",
      [s.actor.ownerId],
    );
    const revoked = await body<{ checks: { key: string; status: string }[] }>(
      await api("/migration/readiness", s, "POST", input),
    );
    expect(revoked.checks.find((c) => c.key === "restore")?.status).toBe(
      "unavailable",
    );
    expect((await portable.inspect(s.actor, restored.runId)).status).toBe(
      "rejected",
    );
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_datasets WHERE owner_id=$1 AND id LIKE 'restore:%'",
          [s.actor.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });

  it("checks actual readiness without issuing an archive or activation ticket", async () => {
    const s = await session();
    await fixture(s);
    const { ticket } = await enter(s),
      p = await prepare(s, ticket);
    const input = { maintenance: ticket, runId: p.run.runId };
    const result = await body<{
      status: string;
      activationAvailable: boolean;
      checks: { key: string; status: string }[];
    }>(await api("/migration/readiness", s, "POST", input));
    expect(result.status).toBe("review_ready");
    expect(result.activationAvailable).toBe(false);
    expect(
      result.checks.filter((c) => c.status === "unavailable").map((c) => c.key),
    ).toEqual(["restore", "clients"]);
    expect(
      (
        await db.query("SELECT * FROM pcl_legacy_exports WHERE owner_id=$1", [
          s.actor.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    await db.query(
      "UPDATE pcl_legacy_records SET data=data||'{\"changed\":true}'::jsonb WHERE owner_id=$1",
      [s.actor.ownerId],
    );
    expect(
      await body(await api("/migration/readiness", s, "POST", input)),
    ).toMatchObject({
      status: "preparation_unavailable",
      activationAvailable: false,
    });
    expect(
      (await body<MigrationWorkspaceStatus>(await api("/migration/status", s)))
        .preparation?.status,
    ).toBe("stale");
    await body(
      await api("/migration/readiness", s, "POST", {
        ...input,
        datasetId: "default",
      }),
      400,
    );
  });

  it("deletes selected material, revokes preparation and keeps duplicate requests safe", async () => {
    const s = await session(),
      f = await fixture(s),
      { ticket } = await enter(s),
      p = await prepare(s, ticket);
    const request = {
      maintenance: ticket,
      entityType: "source",
      entityId: f.source.id,
      idempotencyKey: randomUUID(),
    };
    expect(
      await body(await api("/migration/delete", s, "POST", request)),
    ).toMatchObject({ deleted: true, duplicate: false });
    expect(
      await body(await api("/migration/delete", s, "POST", request)),
    ).toMatchObject({ deleted: true, duplicate: true });
    const next = await body<MigrationWorkspaceStatus>(
      await api("/migration/status", s),
    );
    expect(next.sources).toEqual([]);
    expect(next.items).toEqual([]);
    expect(next.preparation?.status).toBe("stale");
    await body(
      await api("/migration/download", s, "POST", {
        maintenance: ticket,
        runId: p.run.runId,
      }),
      409,
    );
    await body(await api("/migration/resume", s, "POST", ticket));
    expect(
      (await body<MigrationWorkspaceStatus>(await api("/migration/status", s)))
        .maintenance,
    ).toBeNull();
    expect(await body(await api("/dashboard", s))).toMatchObject({
      sources: [],
      items: [],
    });
    await body(await api("/migration/delete", s, "POST", request), 409);
  });

  it("cancels a copy without reopening business and resumes with the same ticket after uncertain response", async () => {
    const s = await session();
    await fixture(s);
    const { ticket } = await enter(s),
      p = await prepare(s, ticket);
    expect(
      await body(
        await api("/migration/cancel", s, "POST", { runId: p.run.runId }),
      ),
    ).toMatchObject({ status: "cancelled" });
    expect(
      (await body<MigrationWorkspaceStatus>(await api("/migration/status", s)))
        .mode,
    ).toBe("maintenance");
    const first = await body(await api("/migration/resume", s, "POST", ticket));
    expect(
      await body(await api("/migration/resume", s, "POST", ticket)),
    ).toEqual(first);
    expect(
      (await body<{ sources: unknown[] }>(await api("/dashboard", s))).sources,
    ).toHaveLength(1);
  });

  it("bounds maintenance selectors and does not return source bodies or raw internal records", async () => {
    const s = await session();
    await db.query(
      "INSERT INTO context_sources(id,owner_id,title,content,content_hash,scope) SELECT 'synthetic-'||n::text,$1,'合成资料 '||n::text,'原文不出现在列表','hash','work' FROM generate_series(1,101) n",
      [s.actor.ownerId],
    );
    await enter(s);
    const status = await body<MigrationWorkspaceStatus>(
      await api("/migration/status", s),
    );
    expect(status.sources).toHaveLength(100);
    expect(status.moreSources).toBe(true);
    expect(JSON.stringify(status)).not.toContain("原文不出现在列表");
    expect(status).not.toHaveProperty("datasetId");
  });

  it("requires verified production sessions and same-origin bounded JSON writes", async () => {
    const s = await session();
    vi.stubEnv("NODE_ENV", "production");
    await body(await api("/migration/status", s), 403);
    await db.query("UPDATE users SET email_verified_at=now() WHERE id=$1", [
      s.actor.ownerId,
    ]);
    await body(await api("/migration/status", s));
    await body(
      await api(
        "/migration/maintenance",
        s,
        "POST",
        { token: randomUUID(), epoch: 1 },
        { Origin: "https://untrusted.example.test" },
      ),
      403,
    );
    await body(
      await api(
        "/migration/maintenance",
        s,
        "POST",
        {},
        { "Content-Type": "text/plain" },
      ),
      415,
    );
    await body(
      await api("/migration/maintenance", s, "POST", {
        overflow: "x".repeat(3001),
      }),
      413,
    );
  });

  it("rejects Agent/grant control even if supplied with complete owner scopes", async () => {
    const s = await session();
    for (const extra of [
      { clientId: "synthetic-agent" },
      { grantId: randomUUID() },
      { scopes: ["work"] },
    ])
      await expect(
        handleMigrationControl(
          new Request(`${origin}/api/migration/status`),
          "/migration/status",
          db,
          { ...s.actor, ...extra },
          async () => ({}),
        ),
      ).rejects.toMatchObject({ status: 403 });
  });

  it("refuses foreign targets and switching an already native account into the legacy workflow", async () => {
    const s = await session(),
      other = await session(),
      foreign = await fixture(other),
      { ticket } = await enter(s);
    await body(
      await api("/migration/delete", s, "POST", {
        maintenance: ticket,
        entityType: "source",
        entityId: foreign.source.id,
        idempotencyKey: randomUUID(),
      }),
      404,
    );
    const p = await prepare(s, ticket);
    await body(
      await api("/migration/cancel", other, "POST", { runId: p.run.runId }),
      404,
    );
    await body(
      await api("/migration/download", other, "POST", {
        maintenance: ticket,
        runId: p.run.runId,
      }),
      409,
    );
    await body(await api("/migration/resume", s, "POST", ticket));
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl' WHERE owner_id=$1",
      [s.actor.ownerId],
    );
    await body(
      await api("/migration/maintenance", s, "POST", {
        token: randomUUID(),
        epoch: 3,
      }),
      409,
    );
    await body(await api("/migration/activate", s, "POST", {}), 404);
    expect(
      (await body<MigrationWorkspaceStatus>(await api("/migration/status", s)))
        .activationAvailable,
    ).toBe(false);
  });
});
