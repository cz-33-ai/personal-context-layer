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
import { randomUUID } from "node:crypto";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { MemoryService } from "../src/server/context-layer/memory";
import { handleContextLayerApi } from "../src/server/context-layer-http";
import { ensureAuthSchema } from "../src/server/auth";
import { createTestDatabase, type Database } from "../src/server/database";
import { handleApi } from "../src/server/http";
import { ensureOAuthSchema } from "../src/server/oauth";
import type {
  ContextItem,
  ContextPack,
  Dashboard,
  Job,
  Proposal,
  Source,
} from "../src/shared/types";

const origin = "https://context.example.test";
const password = "SyntheticTestPassword42!";
const syntheticContent =
  "我偏好简体中文回复。\n计划完成演示项目的跨客户端迁移。";
type Session = {
  cookie: string;
  user: { id: string; email: string; name: string };
};
type Imported = { source: Source; job: Job; duplicate: boolean };

describe("HTTP product lifecycle", () => {
  let db: Database;
  beforeAll(async () => {
    db = await createTestDatabase();
    await ensureAuthSchema(db);
    await ensureOAuthSchema(db);
  });
  beforeEach(async () => {
    vi.stubEnv("APP_URL", origin);
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("CONTEXT_MONTHLY_IMPORT_LIMIT", "200");
    vi.stubEnv("CONTEXT_EXTRACTION_MONTHLY_LIMIT", "600");
    await db.query(
      "TRUNCATE TABLE users,oauth_clients,auth_rate_limits CASCADE",
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await db.close?.();
  });

  async function api(
    path: string,
    method = "GET",
    cookie?: string,
    data?: unknown,
    headers: Record<string, string> = {},
  ) {
    const request = new Request(`${origin}/api${path}`, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(method !== "GET"
          ? { Origin: origin, "Content-Type": "application/json" }
          : {}),
        ...headers,
      },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    });
    return handleApi(request, path, db);
  }

  async function body<T>(response: Response, status = 200): Promise<T> {
    const result = await response.json();
    expect(response.status, JSON.stringify(result)).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return result as T;
  }

  async function register(email = "owner-a@example.test"): Promise<Session> {
    const response = await api("/auth/register", "POST", undefined, {
      email,
      password,
      name: "合成测试用户",
    });
    const result = await body<{ user: Session["user"] }>(response);
    const setCookie = response.headers.get("set-cookie")!;
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(result.user).not.toHaveProperty("password_hash");
    return { user: result.user, cookie: setCookie.split(";")[0] };
  }

  async function imported(
    session: Session,
    content = syntheticContent,
    scope = "project:demo",
  ) {
    return body<Imported>(
      await api("/import", "POST", session.cookie, {
        title: "合成演示材料",
        content,
        scope,
      }),
    );
  }

  it("serves the v2 owner adapter on a native route and fences legacy and maintenance entry", async () => {
    await body(await api("/v2/memory?scope=work"), 401);
    const account = await register();
    // handleApi receives a pathname separately; request query is kept on Request.
    const call = async (
      path: string,
      method = "GET",
      data?: unknown,
      query = "",
    ) =>
      handleApi(
        new Request(`${origin}/api${path}${query}`, {
          method,
          headers: {
            Cookie: account.cookie,
            ...(method === "POST"
              ? { Origin: origin, "Content-Type": "application/json" }
              : {}),
          },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        }),
        path,
        db,
      );
    expect(
      (
        await body<{ code: string }>(
          await call("/v2/memory", "GET", undefined, "?scope=work"),
          409,
        )
      ).code,
    ).toBe("pcl_route_not_enabled");
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'native-http')",
      [account.user.id],
    );
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id) VALUES($1) ON CONFLICT DO NOTHING",
      [account.user.id],
    );
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl',active_dataset_id='native-http',write_epoch=write_epoch+1 WHERE owner_id=$1",
      [account.user.id],
    );
    const input = {
      streamId: "synthetic-http",
      sequence: 0,
      scope: "work",
      text: "合成更正：乙负责，十九日交付。",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: "native-http-capture",
    };
    const capture = await body<{ entityId: string }>(
      await call("/v2/captures", "POST", input),
    );
    expect(
      (
        await body<{ entityId: string }>(
          await call("/v2/captures", "POST", input),
        )
      ).entityId,
    ).toBe(capture.entityId);
    await body(
      await call("/v2/captures", "POST", { ...input, datasetId: "default" }),
      400,
    );
    await body(
      await call(
        "/v2/memory",
        "GET",
        undefined,
        "?scope=work&datasetId=default",
      ),
      400,
    );
    await body(
      await call("/v2/state", "GET", undefined, "?scope=work&scope=personal"),
      400,
    );
    await body(await call("/v2/state"), 400);
    await body(await call("/v2/memory", "GET", undefined, "?scope=work"));
    await body(await call("/v2/state", "GET", undefined, "?scope=work"));
    const prepared = await body<{
      status: string;
      context: { contextId: string; freshnessToken: string };
    }>(
      await call("/v2/context/prepare", "POST", {
        scope: "work",
        task: "继续合成项目",
        budget: 16000,
      }),
    );
    expect(prepared.status).toBe("prepared");
    const ref = {
      contextId: prepared.context.contextId,
      freshnessToken: prepared.context.freshnessToken,
    };
    expect(await body(await call("/v2/context/validate", "POST", ref))).toEqual(
      { status: "current" },
    );
    await new MemoryService(db).ingestCapture(
      {
        ownerId: account.user.id,
        scopes: ["all"],
        operations: ["read", "manage"],
      },
      {
        ...input,
        streamId: "synthetic-next",
        idempotencyKey: "native-next",
        text: "合成后续约束",
        speaker: "user",
      },
    );
    expect(await body(await call("/v2/context/validate", "POST", ref))).toEqual(
      { status: "stale" },
    );
    expect(
      (
        await body<{ status: string }>(
          await call("/v2/context/continue", "POST", ref),
        )
      ).status,
    ).toBe("prepared");
    expect(
      (
        await body<{ code: string }>(
          await api("/dashboard", "GET", account.cookie),
          409,
        )
      ).code,
    ).toBe("legacy_route_retired");
    await body(
      await call("/v2/context/prepare", "POST", {
        scope: "work",
        task: "继续",
        datasetId: "default",
      }),
      400,
    );
    await new MaintenanceService(db).enter(
      {
        ownerId: account.user.id,
        scopes: ["all"],
        operations: ["read", "manage"],
      },
      { token: randomUUID(), epoch: 2 },
    );
    expect(
      (
        await body<{ code: string }>(
          await call("/v2/state", "GET", undefined, "?scope=work"),
          503,
        )
      ).code,
    ).toBe("owner_maintenance");
    const route = (
      await db.query(
        "SELECT active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1",
        [account.user.id],
      )
    ).rows[0];
    expect(route.active_dataset_id).toBe("native-http");
  });

  it("requires verified sessions and same-origin writes for the v2 adapter in production", async () => {
    const account = await register();
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [account.user.id],
    );
    const other = await register("v2-other@example.test");
    vi.stubEnv("NODE_ENV", "production");
    expect(
      (
        await body<{ code: string }>(
          await api("/v2/state", "GET", account.cookie),
          403,
        )
      ).code,
    ).toBe("email_verification_required");
    await db.query("UPDATE users SET email_verified_at=now() WHERE id=$1", [
      account.user.id,
    ]);
    const read = new Request(`${origin}/api/v2/state?scope=work`, {
      headers: { Cookie: account.cookie },
    });
    await body(await handleApi(read, "/v2/state", db));
    await body(
      await api(
        "/v2/captures",
        "POST",
        account.cookie,
        {},
        { Origin: "https://untrusted.example.test" },
      ),
      403,
    );
    await db.query("UPDATE users SET email_verified_at=now() WHERE id=$1", [
      other.user.id,
    ]);
    expect(
      (
        await body<{ code: string }>(
          await api("/v2/state", "GET", other.cookie),
          409,
        )
      ).code,
    ).toBe("pcl_route_not_enabled");
  });

  it("does not reuse existing client or OAuth grants on the v2 owner adapter", async () => {
    const account = await register();
    for (const extra of [
      { clientId: "synthetic-client" },
      { grantId: randomUUID() },
    ])
      await expect(
        handleContextLayerApi(
          new Request(`${origin}/api/v2/memory?scope=work`),
          "/v2/memory",
          db,
          {
            ownerId: account.user.id,
            scopes: ["all"],
            operations: ["read"],
            ...extra,
          },
          async () => ({}),
        ),
      ).rejects.toMatchObject({ code: "operation_denied", status: 403 });
  });

  it("offers owner-only read-only legacy migration preview and keeps it fenced during maintenance", async () => {
    await body(await api("/migration/preview"), 401);
    const account = await register();
    const other = await register("migration-other@example.test");
    await imported(account);
    const report = await body<{
      counts: Record<string, number>;
      status: string;
    }>(await api("/migration/preview", "GET", account.cookie));
    expect(report.counts.context_sources).toBe(1);
    expect(report.status).toBe("reviewable");
    const isolated = await body<{ counts: Record<string, number> }>(
      await api("/migration/preview", "GET", other.cookie),
    );
    expect(isolated.counts.context_sources).toBe(0);
    expect(
      (await db.query("SELECT * FROM pcl_legacy_migration_runs")).rows,
    ).toEqual([]);
    expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual([]);
    await new MaintenanceService(db).enter(
      {
        ownerId: account.user.id,
        scopes: ["all"],
        operations: ["manage", "read"],
      },
      { token: randomUUID(), epoch: 1 },
    );
    expect(
      (
        await body<{ code: string }>(
          await api("/migration/preview", "GET", account.cookie),
          503,
        )
      ).code,
    ).toBe("owner_maintenance");
  });

  it("blocks Web business reads and direct job retry during maintenance while authentication stays usable", async () => {
    const account = await register();
    const data = await imported(account);
    await db.query(
      "UPDATE context_jobs SET status='failed',attempts=1 WHERE id=$1",
      [data.job.id],
    );
    const service = new MaintenanceService(db);
    const actor = {
      ownerId: account.user.id,
      scopes: ["all"],
      operations: ["manage", "read"],
    };
    const ticket = await service.enter(actor, {
      token: randomUUID(),
      epoch: 1,
    });
    for (const [path, method, input] of [
      ["/dashboard", "GET", undefined],
      ["/export", "GET", undefined],
      ["/context", "POST", { task: "合成" }],
      ["/jobs/process", "POST", undefined],
      [`/jobs/${data.job.id}/retry`, "POST", undefined],
    ] as const) {
      const result = await body<{ code: string }>(
        await api(path, method, account.cookie, input),
        503,
      );
      expect(result.code).toBe("owner_maintenance");
    }
    await body(await api("/me", "GET", account.cookie));
    expect(
      (
        await db.query("SELECT status FROM context_jobs WHERE id=$1", [
          data.job.id,
        ])
      ).rows[0],
    ).toEqual({ status: "failed" });
    await service.resume(actor, ticket);
    await body(await api(`/jobs/${data.job.id}/retry`, "POST", account.cookie));
    await body(await api("/dashboard", "GET", account.cookie));
  });

  it("registers, logs in, imports, reviews, assembles, migrates, edits, deletes and revokes the account", async () => {
    const registration = await register();
    await body(await api("/auth/logout", "POST", registration.cookie));
    await body(await api("/dashboard", "GET", registration.cookie), 401);
    const loginResponse = await api("/auth/login", "POST", undefined, {
      email: registration.user.email,
      password,
    });
    const login = await body<{ user: Session["user"] }>(loginResponse);
    const owner = {
      user: login.user,
      cookie: loginResponse.headers.get("set-cookie")!.split(";")[0],
    };
    expect(
      (
        await body<{ user: Session["user"] }>(
          await api("/me", "GET", owner.cookie),
        )
      ).user.id,
    ).toBe(owner.user.id);

    const importedSource = await imported(owner);
    expect(importedSource.source.ownerId).toBe(owner.user.id);
    expect(
      (
        await body<{ processed: boolean }>(
          await api("/jobs/process", "POST", owner.cookie),
        )
      ).processed,
    ).toBe(true);
    const pending = await body<Dashboard>(
      await api("/dashboard", "GET", owner.cookie),
    );
    expect(pending.extractionMode).toBe("RULE");
    expect(pending.items).toHaveLength(0);
    expect(pending.proposals).toHaveLength(2);
    const accepted: ContextItem[] = [];
    for (const proposal of pending.proposals) {
      const review = await body<{ proposal: Proposal; item: ContextItem }>(
        await api(`/proposals/${proposal.id}/review`, "POST", owner.cookie, {
          accept: true,
        }),
      );
      expect(review.proposal.status).toBe("accepted");
      expect(review.item.evidenceKind).toBe("user_confirmed");
      accepted.push(review.item);
    }
    const pack = await body<ContextPack>(
      await api("/context", "POST", owner.cookie, {
        task: "继续演示项目迁移",
        requestedScope: "project:demo",
        budget: 2000,
      }),
    );
    expect(pack.items).toHaveLength(2);
    expect(pack.items.every((item) => item.scope === "project:demo")).toBe(
      true,
    );
    expect(pack.content).toContain("简体中文");

    const exported = await body<{
      format: string;
      sources: Source[];
      items: ContextItem[];
      revisions: unknown[];
      markdown: string;
    }>(await api("/export", "GET", owner.cookie));
    expect(exported.format).toBe("personal-context-agent");
    expect(exported.sources[0].content).toBe(syntheticContent);
    expect(exported.revisions).toHaveLength(2);
    expect(exported.markdown).toContain(syntheticContent);
    const other = await register("owner-b@example.test");
    const restored = await body<{ sources: number; items: number }>(
      await api("/restore", "POST", other.cookie, { bundle: exported }),
    );
    expect(restored).toMatchObject({ sources: 1, items: 2 });
    const restoredDashboard = await body<Dashboard>(
      await api("/dashboard", "GET", other.cookie),
    );
    expect(
      restoredDashboard.items.every((item) => item.ownerId === other.user.id),
    ).toBe(true);
    expect(
      restoredDashboard.sources.every((item) => item.ownerId === other.user.id),
    ).toBe(true);
    expect(restoredDashboard.items.map((item) => item.id)).not.toEqual(
      accepted.map((item) => item.id),
    );

    const commitment = accepted.find((item) => item.kind === "commitment")!;
    const done = await body<ContextItem>(
      await api(`/items/${commitment.id}`, "PATCH", owner.cookie, {
        status: "done",
        baseRevision: commitment.revision,
      }),
    );
    expect(done.status).toBe("done");
    expect(done.revision).toBe(commitment.revision + 1);
    await body(
      await api(`/items/${commitment.id}`, "PATCH", owner.cookie, {
        value: "过期客户端修改",
        baseRevision: commitment.revision,
      }),
      409,
    );
    const afterDone = await body<ContextPack>(
      await api("/context", "POST", owner.cookie, {
        task: "继续演示项目迁移",
        requestedScope: "project:demo",
      }),
    );
    expect(afterDone.items.some((item) => item.id === commitment.id)).toBe(
      false,
    );

    const direct = await body<ContextItem>(
      await api("/items", "POST", owner.cookie, {
        kind: "preference",
        subject: "个人输出",
        value: "采用简洁表达",
        scope: "work",
      }),
      201,
    );
    const moved = await body<ContextItem>(
      await api(`/items/${direct.id}`, "PATCH", owner.cookie, {
        scope: "personal",
        baseRevision: direct.revision,
      }),
    );
    expect(moved.scope).toBe("personal");
    const personal = await body<ContextPack>(
      await api("/context", "POST", owner.cookie, {
        task: "准备个人输出",
        requestedScope: "personal",
      }),
    );
    expect(personal.items.map((item) => item.id)).toEqual([direct.id]);

    await body(
      await api(`/sources/${importedSource.source.id}`, "DELETE", owner.cookie),
    );
    const cleaned = await body<{
      sources: Source[];
      items: ContextItem[];
      markdown: string;
    }>(await api("/export", "GET", owner.cookie));
    expect(cleaned.sources).toHaveLength(0);
    expect(cleaned.items.map((item) => item.id)).toEqual([direct.id]);
    expect(cleaned.markdown).not.toContain(syntheticContent);
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", other.cookie)))
        .items,
    ).toHaveLength(2);
    const resurrection = await body<{ skipped: number }>(
      await api("/restore", "POST", owner.cookie, { bundle: exported }),
    );
    expect(resurrection.skipped).toBeGreaterThan(0);
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", owner.cookie)))
        .sources,
    ).toHaveLength(0);
    await body(await api(`/items/${direct.id}`, "DELETE", owner.cookie));
    const deletion = await api("/account", "DELETE", owner.cookie);
    await body(deletion);
    expect(deletion.headers.get("set-cookie")).toContain("Max-Age=0");
    await body(await api("/dashboard", "GET", owner.cookie), 401);
    expect(
      (await db.query("SELECT id FROM users WHERE id=$1", [owner.user.id]))
        .rows,
    ).toHaveLength(0);
    for (const table of [
      "context_sources",
      "context_items",
      "context_jobs",
      "context_usage",
      "context_tombstones",
      "context_audit",
    ]) {
      expect(
        (
          await db.query(`SELECT owner_id FROM ${table} WHERE owner_id=$1`, [
            owner.user.id,
          ])
        ).rows,
      ).toHaveLength(0);
    }
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", other.cookie)))
        .items,
    ).toHaveLength(2);
  });

  it("rejects forged origin, unauthenticated writes, malformed JSON and oversized request streams", async () => {
    const session = await register();
    await body(
      await api("/import", "POST", undefined, {
        title: "x",
        content: "x",
        scope: "personal",
      }),
      401,
    );
    await body(
      await api(
        "/import",
        "POST",
        session.cookie,
        { title: "x", content: "x", scope: "personal" },
        { Origin: "https://untrusted.example.test" },
      ),
      403,
    );
    const missingOrigin = new Request(`${origin}/api/import`, {
      method: "POST",
      headers: { Cookie: session.cookie, "Content-Type": "application/json" },
      body: "{}",
    });
    await body(await handleApi(missingOrigin, "/import", db), 403);
    for (const raw of ["{broken", "[]", "null"]) {
      const request = new Request(`${origin}/api/import`, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: session.cookie,
          "Content-Type": "application/json",
        },
        body: raw,
      });
      await body(await handleApi(request, "/import", db), 400);
    }
    await body(
      await api(
        "/import",
        "POST",
        session.cookie,
        {},
        { "Content-Type": "text/plain" },
      ),
      415,
    );
    await body(
      await api(
        "/import",
        "POST",
        session.cookie,
        { title: "x", content: "x".repeat(1_000_001), scope: "personal" },
        { "Content-Length": "1" },
      ),
      413,
    );
    await body(
      await api("/auth/login", "POST", undefined, {
        email: "owner-a@example.test",
        password: "x".repeat(2001),
      }),
      413,
    );
    await body(
      await api("/restore", "POST", session.cookie, {
        bundle: { format: "unsupported" },
      }),
      400,
    );
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", session.cookie)))
        .sources,
    ).toHaveLength(0);
  });

  it("isolates source, item, proposal, jobs and supplied owner identities across accounts", async () => {
    const owner = await register(),
      other = await register("owner-b@example.test");
    const importedSource = await imported(owner);
    expect(
      (
        await body<{ processed: boolean }>(
          await api("/jobs/process", "POST", other.cookie),
        )
      ).processed,
    ).toBe(false);
    await body(
      await api(`/jobs/${importedSource.job.id}/retry`, "POST", other.cookie),
      409,
    );
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", owner.cookie)))
        .jobs[0].status,
    ).toBe("queued");
    await body(await api("/jobs/process", "POST", owner.cookie));
    const dashboard = await body<Dashboard>(
      await api("/dashboard", "GET", owner.cookie),
    );
    const proposal = dashboard.proposals[0];
    await body(
      await api(`/proposals/${proposal.id}/review`, "POST", other.cookie, {
        accept: true,
      }),
      404,
    );
    const reviewed = await body<{ item: ContextItem }>(
      await api(`/proposals/${proposal.id}/review`, "POST", owner.cookie, {
        accept: true,
      }),
    );
    await body(
      await api(`/items/${reviewed.item.id}`, "PATCH", other.cookie, {
        value: "非法修改",
      }),
      404,
    );
    await body(
      await api(`/items/${reviewed.item.id}`, "DELETE", other.cookie),
      404,
    );
    await body(
      await api(`/sources/${importedSource.source.id}`, "DELETE", other.cookie),
      404,
    );
    await body(
      await api("/items", "POST", other.cookie, {
        kind: "fact",
        subject: "非法引用",
        value: "x",
        scope: "project:demo",
        sourceIds: [importedSource.source.id],
      }),
      400,
    );
    await body(
      await api("/proposals", "POST", other.cookie, {
        operation: "update",
        itemId: reviewed.item.id,
        value: "非法提议",
        idempotencyKey: "cross-owner",
      }),
      404,
    );
    const claimedOwner = await body<ContextItem>(
      await api("/items", "POST", other.cookie, {
        ownerId: owner.user.id,
        kind: "fact",
        subject: "合成记录",
        value: "属于当前已登录用户",
        scope: "personal",
      }),
      201,
    );
    expect(claimedOwner.ownerId).toBe(other.user.id);
    const otherExport = await body<{ sources: Source[]; items: ContextItem[] }>(
      await api("/export", "GET", other.cookie),
    );
    expect(otherExport.sources).toHaveLength(0);
    expect(otherExport.items.map((item) => item.id)).toEqual([claimedOwner.id]);
  });

  it("keeps complete exports and restores available after import quota exhaustion", async () => {
    vi.stubEnv("CONTEXT_MONTHLY_IMPORT_LIMIT", "1");
    const owner = await register();
    await imported(owner);
    await body(
      await api("/import", "POST", owner.cookie, {
        title: "另一个合成材料",
        content: "第二个不同记录",
        scope: "personal",
      }),
      429,
    );
    const bundle = await body<{ sources: Source[] }>(
      await api("/export", "GET", owner.cookie),
    );
    expect(bundle.sources).toHaveLength(1);
    const dashboard = await body<Dashboard>(
      await api("/dashboard", "GET", owner.cookie),
    );
    expect(dashboard.usage).toEqual({ used: 1, limit: 1 });
    const recipient = await register("owner-b@example.test");
    await imported(recipient, "接收方已用完自身导入额度。", "personal");
    const result = await body<{ sources: number }>(
      await api("/restore", "POST", recipient.cookie, { bundle }),
    );
    expect(result.sources).toBe(1);
    expect(
      (
        await body<{ sources: Source[] }>(
          await api("/export", "GET", recipient.cookie),
        )
      ).sources,
    ).toHaveLength(2);
  });

  it("allows only owner-scoped retries below the durable attempt limit", async () => {
    const owner = await register(),
      other = await register("owner-b@example.test");
    const first = await imported(owner);
    await db.query(
      "UPDATE context_jobs SET status='failed',attempts=2,error='Synthetic transient failure' WHERE id=$1",
      [first.job.id],
    );
    await body(
      await api(`/jobs/${first.job.id}/retry`, "POST", other.cookie),
      409,
    );
    await body(await api(`/jobs/${first.job.id}/retry`, "POST", owner.cookie));
    await body(await api("/jobs/process", "POST", owner.cookie));
    const processed = (
      await body<Dashboard>(await api("/dashboard", "GET", owner.cookie))
    ).jobs.find((job) => job.id === first.job.id)!;
    expect(processed).toMatchObject({ status: "completed", attempts: 3 });
    const second = await imported(owner, "需要验证重试上限的另一条合成材料。");
    await db.query(
      "UPDATE context_jobs SET status='failed',attempts=3 WHERE id=$1",
      [second.job.id],
    );
    await body(
      await api(`/jobs/${second.job.id}/retry`, "POST", owner.cookie),
      409,
    );
    expect(
      (
        await body<{ processed: boolean }>(
          await api("/jobs/process", "POST", owner.cookie),
        )
      ).processed,
    ).toBe(false);
    expect(
      (
        await body<Dashboard>(await api("/dashboard", "GET", owner.cookie))
      ).jobs.find((job) => job.id === second.job.id)?.attempts,
    ).toBe(3);
  });

  it("recovers an interrupted Web job only for its owner and preserves the attempt ceiling", async () => {
    const owner = await register(),
      other = await register("owner-b@example.test");
    const first = await imported(owner),
      second = await imported(other);
    for (const entry of [first, second]) {
      await db.query(
        `UPDATE context_jobs SET status='processing',attempts=1,lease_token='interrupted',
        locked_at=now()-interval '10 minutes' WHERE id=$1`,
        [entry.job.id],
      );
    }
    expect(
      (
        await body<{ processed: boolean }>(
          await api("/jobs/process", "POST", owner.cookie),
        )
      ).processed,
    ).toBe(true);
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", owner.cookie)))
        .jobs[0],
    ).toMatchObject({ status: "completed", attempts: 2 });
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", other.cookie)))
        .jobs[0],
    ).toMatchObject({ status: "processing", attempts: 1 });
    await db.query("UPDATE context_jobs SET attempts=3 WHERE id=$1", [
      second.job.id,
    ]);
    expect(
      (
        await body<{ processed: boolean }>(
          await api("/jobs/process", "POST", other.cookie),
        )
      ).processed,
    ).toBe(false);
    expect(
      (await body<Dashboard>(await api("/dashboard", "GET", other.cookie)))
        .jobs[0],
    ).toMatchObject({ status: "failed", attempts: 3 });
  });
});
