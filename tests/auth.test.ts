import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "../src/shared/types";
import {
  assertSameOrigin,
  createSession,
  deleteAccount,
  ensureAuthSchema,
  getSessionActor,
  getSessionUser,
  hashToken,
  login,
  logout,
  register,
  sessionCookie,
} from "../src/server/auth";
import { ContextService } from "../src/server/core";
import { createTestDatabase, type Database } from "../src/server/database";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { handleMcp } from "../src/server/mcp";
import {
  approveAuthorization,
  ensureOAuthSchema,
  getAuthorizationRequest,
  getBearerActor,
  listGrants,
  registerClient,
  revokeGrant,
  routeOAuth,
} from "../src/server/oauth";

let db: Database;
const origin = "http://localhost:3000";
const resource = `${origin}/mcp`;
const password = "test-password-2026";
let counter = 0;
function browserRequest(path: string, token: string, method = "GET") {
  return new Request(`${origin}${path}`, {
    method,
    headers: { Cookie: `pca_session=${token}`, Origin: origin },
  });
}
async function owner() {
  const user = await register(
    db,
    `auth-${++counter}@example.test`,
    password,
    "Test owner",
  );
  const token = await createSession(db, user.id);
  const actor: Actor = {
    ownerId: user.id,
    scopes: ["all"],
    operations: ["read", "propose", "manage"],
  };
  return { user, token, actor };
}
async function authorization(
  scopes = ["personal"],
  operations = ["read", "propose"],
) {
  const account = await owner();
  const client = await registerClient(db, {
    client_name: "Test MCP client",
    redirect_uris: ["https://client.example/callback"],
  });
  const verifier = "a".repeat(64);
  const params = new URLSearchParams({
    client_id: client.client_id as string,
    redirect_uri: "https://client.example/callback",
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource,
    state: "state-123",
    scope: [
      ...operations.map((value) => `context:${value}`),
      ...scopes.map((value) => `content:${value}`),
    ].join(" "),
  });
  const pending = await getAuthorizationRequest(
    db,
    browserRequest(`/api/oauth/request?${params}`, account.token),
  );
  const redirect = await approveAuthorization(
    db,
    account.actor,
    browserRequest("/api/oauth/approve", account.token, "POST"),
    { requestId: pending.requestId, scopes, operations, approved: true },
  );
  const code = new URL(redirect).searchParams.get("code")!;
  return {
    ...account,
    clientId: client.client_id as string,
    verifier,
    params,
    pending,
    code,
    redirect,
  };
}
async function exchange(
  flow: Awaited<ReturnType<typeof authorization>>,
  overrides: Record<string, string> = {},
) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: flow.code,
    client_id: flow.clientId,
    redirect_uri: "https://client.example/callback",
    code_verifier: flow.verifier,
    resource,
    ...overrides,
  });
  return (await routeOAuth(
    new Request(`${origin}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    }),
    "/oauth/token",
    db,
  ))!;
}
function bearerRequest(
  accessToken: string,
  message: Record<string, unknown>,
  extra: Record<string, string> = {},
) {
  return new Request(resource, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...extra,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }),
  });
}
function modernRequest(
  accessToken: string,
  method: string,
  params: Record<string, unknown> = {},
  extra: Record<string, string> = {},
) {
  return bearerRequest(
    accessToken,
    {
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    },
    {
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(params.name ? { "Mcp-Name": String(params.name) } : {}),
      ...extra,
    },
  );
}

beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
  await ensureOAuthSchema(db);
}, 30_000);
afterAll(async () => {
  await db?.close?.();
});

describe("website accounts", () => {
  it("serializes schema setup on the shared advisory key, rolls back failure and permits retry", async () => {
    const isolated = await createTestDatabase();
    const locks: number[] = [];
    let failureTarget = "auth_rate_limits";
    const intercepted: Database = {
      query: (sql, params) => isolated.query(sql, params),
      transaction: (fn) =>
        isolated.transaction((tx) =>
          fn({
            ...tx,
            async query<T>(sql: string, params: unknown[] = []) {
              if (sql.includes("pg_advisory_xact_lock"))
                locks.push(Number(params[0]));
              if (sql.includes(`CREATE TABLE IF NOT EXISTS ${failureTarget}`)) {
                failureTarget = "never_fail";
                throw new Error("Synthetic bootstrap failure");
              }
              return tx.query<T>(sql, params);
            },
          }),
        ),
    };
    try {
      await expect(ensureAuthSchema(intercepted)).rejects.toThrow(
        "Synthetic bootstrap failure",
      );
      expect(
        (
          await isolated.query<{ name: string | null }>(
            "SELECT to_regclass('public.sessions') AS name",
          )
        ).rows[0].name,
      ).toBeNull();
      await ensureAuthSchema(intercepted);
      failureTarget = "oauth_requests";
      await expect(ensureOAuthSchema(intercepted)).rejects.toThrow(
        "Synthetic bootstrap failure",
      );
      expect(
        (
          await isolated.query<{ name: string | null }>(
            "SELECT to_regclass('public.oauth_clients') AS name",
          )
        ).rows[0].name,
      ).toBeNull();
      await ensureOAuthSchema(intercepted);
      expect(locks).toEqual([746112309, 746112309, 746112309, 746112309]);
    } finally {
      await isolated.close?.();
    }
  });

  it("hashes passwords and opaque session tokens, authenticates only the matching user", async () => {
    const { user, token } = await owner();
    expect(await login(db, user.email.toUpperCase(), password)).toEqual(user);
    const hashes = await db.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id=$1",
      [user.id],
    );
    expect(hashes.rows[0].password_hash).not.toContain(password);
    const sessions = await db.query<{ token_hash: string }>(
      "SELECT token_hash FROM sessions WHERE user_id=$1",
      [user.id],
    );
    expect(sessions.rows[0].token_hash).toBe(hashToken(token));
    expect(
      await getSessionUser(db, browserRequest("/api/session", token)),
    ).toEqual(user);
    expect(
      (await getSessionActor(db, browserRequest("/api/session", token)))
        ?.scopes,
    ).toEqual(["all"]);
    expect(
      await getSessionActor(
        db,
        new Request(`${origin}/api/session`, {
          headers: { "X-User-Id": user.id },
        }),
      ),
    ).toBeNull();
    expect(sessionCookie(token)).toContain("HttpOnly; SameSite=Lax");
    await expect(login(db, user.email, "wrong password")).rejects.toMatchObject(
      { status: 401 },
    );
    await logout(db, browserRequest("/api/logout", token));
    expect(
      await getSessionUser(db, browserRequest("/api/session", token)),
    ).toBeNull();
  });

  it("rejects cross-origin cookie writes and deletes only the current account's data", async () => {
    expect(() =>
      assertSameOrigin(
        new Request(`${origin}/api/logout`, {
          method: "POST",
          headers: { Origin: "https://attacker.example" },
        }),
      ),
    ).toThrow();
    expect(() =>
      assertSameOrigin(new Request(`${origin}/api/logout`, { method: "POST" })),
    ).toThrow();
    const first = await owner();
    const second = await owner();
    const service = new ContextService(db);
    await service.createItem(first.actor, {
      kind: "fact",
      subject: "first",
      value: "first data",
      scope: "personal",
    });
    await service.createItem(second.actor, {
      kind: "fact",
      subject: "second",
      value: "second data",
      scope: "personal",
    });
    await deleteAccount(db, first.actor);
    expect(
      await getSessionUser(db, browserRequest("/", first.token)),
    ).toBeNull();
    const rows = await db.query<{ owner_id: string }>(
      "SELECT owner_id FROM context_items",
    );
    expect(rows.rows.some((row) => row.owner_id === first.user.id)).toBe(false);
    expect(rows.rows.some((row) => row.owner_id === second.user.id)).toBe(true);
  });
});

describe("OAuth grants and remote MCP", () => {
  it("MCP tools use the same maintenance fence and stop returning old business content", async () => {
    const flow = await authorization();
    const tokens = await (await exchange(flow)).json();
    await new ContextService(db).createItem(flow.actor, {
      kind: "fact",
      subject: "Synthetic fact",
      value: "synthetic private body",
      scope: "personal",
    });
    const service = new MaintenanceService(db);
    const ticket = await service.enter(flow.actor, {
      token: randomUUID(),
      epoch: 1,
    });
    for (const [name, args] of [
      ["get_task_context", { task: "Synthetic" }],
      ["search_evidence", { query: "Synthetic" }],
      [
        "propose_context_update",
        {
          operation: "create",
          kind: "fact",
          subject: "Synthetic",
          value: "v",
          scope: "personal",
          idempotencyKey: "maintenance-proposal",
        },
      ],
    ] as const) {
      const response = await handleMcp(
        bearerRequest(tokens.access_token, {
          method: "tools/call",
          params: { name, arguments: args },
        }),
        db,
      );
      const body = await response.json();
      expect(body.result.isError).toBe(true);
      expect(JSON.stringify(body)).toContain("维护");
      expect(JSON.stringify(body)).not.toContain("synthetic private body");
    }
    expect(
      (
        await db.query("SELECT id FROM context_proposals WHERE owner_id=$1", [
          flow.actor.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    await service.resume(flow.actor, ticket);
    const response = await handleMcp(
      bearerRequest(tokens.access_token, {
        method: "tools/call",
        params: { name: "get_task_context", arguments: { task: "Synthetic" } },
      }),
      db,
    );
    expect(JSON.stringify(await response.json())).toContain(
      "synthetic private body",
    );
  });

  it("requires exact registered redirects, PKCE S256, bound resource and same-session consent", async () => {
    const flow = await authorization();
    const wrongRedirect = new URLSearchParams(flow.params);
    wrongRedirect.set("redirect_uri", "https://client.example/callback/extra");
    await expect(
      getAuthorizationRequest(
        db,
        browserRequest(`/api/oauth/request?${wrongRedirect}`, flow.token),
      ),
    ).rejects.toMatchObject({ status: 400 });
    const noPkce = new URLSearchParams(flow.params);
    noPkce.set("code_challenge_method", "plain");
    await expect(
      getAuthorizationRequest(
        db,
        browserRequest(`/api/oauth/request?${noPkce}`, flow.token),
      ),
    ).rejects.toMatchObject({ status: 400 });
    const wrongResource = new URLSearchParams(flow.params);
    wrongResource.set("resource", "https://attacker.example/mcp");
    await expect(
      getAuthorizationRequest(
        db,
        browserRequest(`/api/oauth/request?${wrongResource}`, flow.token),
      ),
    ).rejects.toMatchObject({ code: "invalid_target" });
    const pending = await getAuthorizationRequest(
      db,
      browserRequest(`/api/oauth/request?${flow.params}`, flow.token),
    );
    const secondSession = await createSession(db, flow.user.id);
    await expect(
      approveAuthorization(
        db,
        flow.actor,
        browserRequest("/api/oauth/approve", secondSession, "POST"),
        {
          requestId: pending.requestId,
          scopes: ["personal"],
          operations: ["read"],
          approved: true,
        },
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      approveAuthorization(
        db,
        flow.actor,
        new Request(`${origin}/api/oauth/approve`, {
          method: "POST",
          headers: {
            Cookie: `pca_session=${flow.token}`,
            Origin: "https://attacker.example",
          },
        }),
        {
          requestId: pending.requestId,
          scopes: ["personal"],
          operations: ["read"],
          approved: true,
        },
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      approveAuthorization(
        db,
        flow.actor,
        browserRequest("/api/oauth/approve", flow.token, "POST"),
        {
          requestId: pending.requestId,
          scopes: ["work"],
          operations: ["read"],
          approved: true,
        },
      ),
    ).rejects.toMatchObject({ code: "invalid_scope" });
  });

  it("rejects invalid verifier and code replay, preserves state and keeps raw credentials out of storage", async () => {
    const flow = await authorization();
    expect(new URL(flow.redirect).searchParams.get("state")).toBe("state-123");
    expect(new URL(flow.redirect).searchParams.get("iss")).toBe(origin);
    expect(
      (await exchange(flow, { code_verifier: "b".repeat(64) })).status,
    ).toBe(400);
    expect(
      (await exchange(flow, { resource: "https://different.example/mcp" }))
        .status,
    ).toBe(400);
    const response = await exchange(flow);
    expect(response.status).toBe(200);
    const tokens = await response.json();
    expect((await exchange(flow)).status).toBe(400);
    const storage = await db.query<{
      token_hash: string;
      refresh_hash: string;
    }>("SELECT token_hash,refresh_hash FROM oauth_tokens WHERE token_hash=$1", [
      hashToken(tokens.access_token),
    ]);
    expect(storage.rows[0]).toEqual({
      token_hash: hashToken(tokens.access_token),
      refresh_hash: hashToken(tokens.refresh_token),
    });
  });

  it("isolates owners and scopes, returns write proposals, and revokes access immediately", async () => {
    const flow = await authorization();
    const second = await owner();
    const service = new ContextService(db);
    await service.createItem(flow.actor, {
      kind: "fact",
      subject: "Visible",
      value: "Owner personal fact",
      scope: "personal",
    });
    await service.createItem(flow.actor, {
      kind: "fact",
      subject: "Private work",
      value: "Owner work secret",
      scope: "work",
    });
    await service.createItem(second.actor, {
      kind: "fact",
      subject: "Other owner",
      value: "Other owner secret",
      scope: "personal",
    });
    const tokens = await (await exchange(flow)).json();
    const init = await handleMcp(
      bearerRequest(tokens.access_token, {
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
      db,
    );
    expect((await init.json()).result.protocolVersion).toBe("2025-11-25");
    const response = await handleMcp(
      bearerRequest(tokens.access_token, {
        method: "tools/call",
        params: {
          name: "get_task_context",
          arguments: { task: "Tell me about Owner" },
        },
      }),
      db,
    );
    const body = await response.json();
    expect(JSON.stringify(body)).toContain("Owner personal fact");
    expect(JSON.stringify(body)).not.toContain("Owner work secret");
    expect(JSON.stringify(body)).not.toContain("Other owner secret");
    const expanded = await handleMcp(
      bearerRequest(tokens.access_token, {
        method: "tools/call",
        params: {
          name: "get_task_context",
          arguments: { task: "work", requestedScope: "work" },
        },
      }),
      db,
    );
    expect(expanded.status).toBe(403);
    const proposal = await handleMcp(
      bearerRequest(tokens.access_token, {
        method: "tools/call",
        params: {
          name: "propose_context_update",
          arguments: {
            operation: "create",
            scope: "personal",
            kind: "fact",
            subject: "Suggested",
            value: "Needs confirmation",
            idempotencyKey: "proposal-1",
          },
        },
      }),
      db,
    );
    const output = await proposal.json();
    expect(output.result.isError).toBe(false);
    expect(output.result.structuredContent.status).toBe("pending");
    expect(
      (await service.listItems(flow.actor)).some(
        (item) => item.subject === "Suggested",
      ),
    ).toBe(false);
    const grants = await listGrants(db, flow.actor);
    expect(grants[0].scopes).toEqual(["personal"]);
    await expect(
      revokeGrant(db, second.actor, grants[0].id),
    ).rejects.toMatchObject({ status: 404 });
    await revokeGrant(db, flow.actor, grants[0].id);
    expect(
      await getBearerActor(
        db,
        bearerRequest(tokens.access_token, { method: "ping" }),
      ),
    ).toBeNull();
    expect(
      (
        await handleMcp(
          bearerRequest(tokens.access_token, { method: "ping" }),
          db,
        )
      ).status,
    ).toBe(401);
  });

  it("separates browser sessions from bearer authorization and rejects untrusted origins", async () => {
    const flow = await authorization(["personal"], ["read"]);
    const tokens = await (await exchange(flow)).json();
    const noBearer = await handleMcp(
      browserRequest("/mcp", flow.token, "POST"),
      db,
    );
    expect(noBearer.status).toBe(401);
    expect(noBearer.headers.get("www-authenticate")).toContain(
      "oauth-protected-resource/mcp",
    );
    expect(noBearer.headers.get("www-authenticate")).toContain(
      'scope="context:read context:propose"',
    );
    expect(
      (
        await handleMcp(
          bearerRequest(
            tokens.access_token,
            { method: "ping" },
            { Origin: "https://attacker.example" },
          ),
          db,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleMcp(
          bearerRequest(
            tokens.access_token,
            { method: "ping" },
            { Origin: "https://client.example" },
          ),
          db,
        )
      ).status,
    ).toBe(200);
    const write = await handleMcp(
      bearerRequest(tokens.access_token, {
        method: "tools/call",
        params: {
          name: "propose_context_update",
          arguments: { operation: "create", idempotencyKey: "write" },
        },
      }),
      db,
    );
    expect(write.status).toBe(403);
    expect(write.headers.get("www-authenticate")).toContain(
      'error="insufficient_scope"',
    );
    expect(write.headers.get("www-authenticate")).toContain(
      'scope="context:propose"',
    );
    const listed = await (
      await handleMcp(
        bearerRequest(tokens.access_token, { method: "tools/list" }),
        db,
      )
    ).json();
    expect(
      listed.result.tools.map((tool: { name: string }) => tool.name),
    ).toContain("propose_context_update");
  });

  it("rotates refresh tokens and invalidates a grant when a spent refresh token is reused", async () => {
    const flow = await authorization();
    const original = await (await exchange(flow)).json();
    const refresh = () =>
      routeOAuth(
        new Request(`${origin}/oauth/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: original.refresh_token,
            client_id: flow.clientId,
            resource,
          }),
        }),
        "/oauth/token",
        db,
      );
    const rotated = await refresh();
    expect(rotated?.status).toBe(200);
    const tokens = await rotated!.json();
    expect(tokens.refresh_token).not.toBe(original.refresh_token);
    expect(
      await getBearerActor(
        db,
        bearerRequest(original.access_token, { method: "ping" }),
      ),
    ).toBeNull();
    expect(
      await getBearerActor(
        db,
        bearerRequest(tokens.access_token, { method: "ping" }),
      ),
    ).not.toBeNull();
    expect((await refresh())?.status).toBe(400);
    expect(
      await getBearerActor(
        db,
        bearerRequest(tokens.access_token, { method: "ping" }),
      ),
    ).toBeNull();
  });

  it("supports 2026 discovery and direct scoped tool calls without initialization", async () => {
    const flow = await authorization();
    const service = new ContextService(db);
    await service.createItem(flow.actor, {
      kind: "fact",
      subject: "Modern protocol",
      value: "Modern context fact",
      scope: "personal",
    });
    const tokens = await (await exchange(flow)).json();
    const discover = await handleMcp(
      modernRequest(tokens.access_token, "server/discover"),
      db,
    );
    const data = await discover.json();
    expect(data.result.resultType).toBe("complete");
    expect(data.result.supportedVersions).toEqual([
      "2026-07-28",
      "2025-11-25",
      "2025-06-18",
      "2025-03-26",
    ]);
    expect(data.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe(
      "personal-context-agent",
    );
    const list = await (
      await handleMcp(modernRequest(tokens.access_token, "tools/list"), db)
    ).json();
    expect(
      list.result.tools.map((tool: { name: string }) => tool.name),
    ).toContain("get_task_context");
    const call = await handleMcp(
      modernRequest(
        tokens.access_token,
        "tools/call",
        { name: "get_task_context", arguments: { task: "Modern context" } },
        {
          "Mcp-Name": `=?base64?${Buffer.from("get_task_context").toString("base64")}?=`,
        },
      ),
      db,
    );
    const result = await call.json();
    expect(result.result.resultType).toBe("complete");
    expect(JSON.stringify(result)).toContain("Modern context fact");
    const proposal = await (
      await handleMcp(
        modernRequest(tokens.access_token, "tools/call", {
          name: "propose_context_update",
          arguments: {
            operation: "create",
            scope: "personal",
            kind: "fact",
            subject: "2026 proposal",
            value: "Verify this",
            idempotencyKey: "2026-proposal",
          },
        }),
        db,
      )
    ).json();
    expect(proposal.result.resultType).toBe("complete");
    expect(proposal.result.structuredContent.status).toBe("pending");
  });

  it("rejects modern metadata/header mismatches and advertises mutually supported versions", async () => {
    const flow = await authorization();
    const tokens = await (await exchange(flow)).json();
    const wrongMethod = await handleMcp(
      modernRequest(
        tokens.access_token,
        "ping",
        {},
        { "Mcp-Method": "tools/list" },
      ),
      db,
    );
    expect(wrongMethod.status).toBe(400);
    expect((await wrongMethod.json()).error.code).toBe(-32020);
    const wrongVersion = await handleMcp(
      modernRequest(
        tokens.access_token,
        "ping",
        {},
        { "MCP-Protocol-Version": "2025-11-25" },
      ),
      db,
    );
    expect((await wrongVersion.json()).error.code).toBe(-32020);
    const wrongName = await handleMcp(
      modernRequest(
        tokens.access_token,
        "tools/call",
        { name: "get_task_context", arguments: { task: "x" } },
        { "Mcp-Name": "search_evidence" },
      ),
      db,
    );
    expect((await wrongName.json()).error.code).toBe(-32020);
    const missingCapabilities = await handleMcp(
      bearerRequest(
        tokens.access_token,
        {
          method: "ping",
          params: {
            _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
          },
        },
        { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "ping" },
      ),
      db,
    );
    expect((await missingCapabilities.json()).error.code).toBe(-32602);
    const unsupported = await handleMcp(
      bearerRequest(
        tokens.access_token,
        {
          method: "ping",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2030-01-01",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        },
        { "MCP-Protocol-Version": "2030-01-01", "Mcp-Method": "ping" },
      ),
      db,
    );
    const error = (await unsupported.json()).error;
    expect(unsupported.status).toBe(400);
    expect(error.code).toBe(-32022);
    expect(error.data.supported).toContain("2026-07-28");
    const unknown = await handleMcp(
      modernRequest(tokens.access_token, "unknown/method"),
      db,
    );
    expect(unknown.status).toBe(404);
    expect((await unknown.json()).error.code).toBe(-32601);
  });

  it("allows Chinese project labels and declining a propose-only request without widening permissions", async () => {
    const account = await owner();
    const client = await registerClient(db, {
      redirect_uris: ["https://client.example/callback"],
    });
    const projectScope = "project:个人 AI 项目";
    await new ContextService(db).createItem(account.actor, {
      kind: "project",
      subject: "Chinese project",
      value: "Current project",
      scope: projectScope,
    });
    const params = new URLSearchParams({
      client_id: client.client_id as string,
      redirect_uri: "https://client.example/callback",
      response_type: "code",
      code_challenge: createHash("sha256")
        .update("a".repeat(64))
        .digest("base64url"),
      code_challenge_method: "S256",
      resource,
      scope: `context:propose content:${encodeURIComponent(projectScope)}`,
    });
    const pending = await getAuthorizationRequest(
      db,
      browserRequest(`/api/oauth/request?${params}`, account.token),
    );
    expect(pending.requestedScopes).toEqual([projectScope]);
    const redirect = await approveAuthorization(
      db,
      account.actor,
      browserRequest("/api/oauth/approve", account.token, "POST"),
      {
        requestId: pending.requestId,
        scopes: [],
        operations: ["read"],
        approved: false,
      },
    );
    expect(new URL(redirect).searchParams.get("error")).toBe("access_denied");
    expect(await listGrants(db, account.actor)).toEqual([]);
  });
});
