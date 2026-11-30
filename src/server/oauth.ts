import { lockOwnerRoute } from "./owner-routing";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { Actor, Grant } from "../shared/types";
import type { Database } from "./database";
import {
  appOrigin,
  assertSameOrigin,
  assertVerifiedActor,
  AuthError,
  consumeRateLimit,
  getSessionUser,
  hashToken,
  opaqueToken,
  readLimitedBody,
  sessionToken,
} from "./auth";

const ACCESS_SECONDS = 3600;
const REFRESH_SECONDS = 60 * 60 * 24 * 30;
const OAUTH_OPERATIONS = ["read", "propose"];
type ClientRow = { id: string; name: string; redirect_uris: string[] };
type GrantRow = {
  id: string;
  owner_id: string;
  client_id: string;
  scopes: string[];
  operations: string[];
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  client_name?: string;
  contract?: "pcl-v2" | null;
};
type RequestRow = {
  id: string;
  owner_id: string;
  session_hash: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state: string | null;
  scopes: string[];
  operations: string[];
  resource: string;
  expires_at: string;
  consumed_at: string | null;
};

export interface AuthorizationRequest {
  requestId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  requestedScopes: string[];
  availableScopes: string[];
  operations: string[];
  dataContract: "legacy" | "pcl-v2";
  resource: string;
}
export interface ApprovalInput {
  requestId: string;
  scopes: string[];
  operations: string[];
  approved: boolean;
}
export type McpContract = "legacy" | "pcl-v2";
export function mcpResource(
  request?: Request,
  contract: McpContract = "legacy",
): string {
  return `${appOrigin(request)}/mcp${contract === "pcl-v2" ? "/v2" : ""}`;
}
function requestedResource(request: Request, resource: unknown) {
  if (
    typeof resource !== "string" ||
    ![mcpResource(request), mcpResource(request, "pcl-v2")].includes(resource)
  )
    throw new AuthError("授权资源地址不匹配。", 400, "invalid_target");
  return {
    resource,
    contract:
      resource === mcpResource(request, "pcl-v2")
        ? ("pcl-v2" as const)
        : ("legacy" as const),
  };
}
async function assertGrantResource(
  db: Database,
  grant: GrantRow,
  resource: string,
) {
  const binding = (
    await db.query<{ resource: string; client_id: string; contract: string }>(
      "SELECT resource,client_id,contract FROM pcl_oauth_contracts WHERE owner_id=$1 AND grant_id=$2",
      [grant.owner_id, grant.id],
    )
  ).rows[0];
  if (
    binding
      ? binding.resource !== resource ||
        binding.client_id !== grant.client_id ||
        binding.contract !== "pcl-v2"
      : new URL(resource).pathname === "/mcp/v2"
  )
    throw new AuthError("授权合同不匹配，请重新连接。", 400, "invalid_grant");
}

export async function ensureOAuthSchema(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [746112309]);
    await tx.query(`CREATE TABLE IF NOT EXISTS oauth_clients (
    id text PRIMARY KEY, name text NOT NULL, redirect_uris jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
    await tx.query(`CREATE TABLE IF NOT EXISTS oauth_grants (
    id text PRIMARY KEY, owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL REFERENCES oauth_clients(id), scopes jsonb NOT NULL, operations jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz, last_used_at timestamptz
  )`);
    await tx.query(`CREATE TABLE IF NOT EXISTS oauth_requests (
    id text PRIMARY KEY, owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, session_hash text NOT NULL,
    client_id text NOT NULL REFERENCES oauth_clients(id), redirect_uri text NOT NULL, code_challenge text NOT NULL,
    state text, scopes jsonb NOT NULL, operations jsonb NOT NULL, resource text NOT NULL,
    expires_at timestamptz NOT NULL, consumed_at timestamptz
  )`);
    await tx.query(`CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash text PRIMARY KEY, grant_id text NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
    client_id text NOT NULL, redirect_uri text NOT NULL, code_challenge text NOT NULL,
    resource text NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz
  )`);
    await tx.query(`CREATE TABLE IF NOT EXISTS oauth_tokens (
    token_hash text PRIMARY KEY, refresh_hash text UNIQUE NOT NULL,
    grant_id text NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE, resource text NOT NULL,
    expires_at timestamptz NOT NULL, refresh_expires_at timestamptz NOT NULL, revoked_at timestamptz
  )`);
    await tx.query(
      "CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id)",
    );
  });
}

function validRedirect(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const uri = new URL(value);
    if (uri.hash || uri.username || uri.password) return false;
    return (
      uri.protocol === "https:" ||
      (uri.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(uri.hostname))
    );
  } catch {
    return false;
  }
}

export async function registerClient(
  db: Database,
  input: {
    client_name?: string;
    redirect_uris?: string[];
    token_endpoint_auth_method?: string;
    grant_types?: string[];
    response_types?: string[];
  },
): Promise<Record<string, unknown>> {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    (input.client_name !== undefined && typeof input.client_name !== "string")
  )
    throw new AuthError("客户端信息格式无效。", 400, "invalid_client_metadata");
  if (
    !Array.isArray(input.redirect_uris) ||
    input.redirect_uris.length < 1 ||
    input.redirect_uris.length > 10 ||
    !input.redirect_uris.every(validRedirect)
  )
    throw new AuthError(
      "客户端回调地址必须是 HTTPS 或本机 HTTP 地址。",
      400,
      "invalid_redirect_uri",
    );
  if (
    input.token_endpoint_auth_method &&
    input.token_endpoint_auth_method !== "none"
  )
    throw new AuthError(
      "首版只支持使用 PKCE 的公开客户端。",
      400,
      "invalid_client_metadata",
    );
  if (
    (input.grant_types !== undefined &&
      (!Array.isArray(input.grant_types) ||
        input.grant_types.some(
          (value) => !["authorization_code", "refresh_token"].includes(value),
        ))) ||
    (input.response_types !== undefined &&
      (!Array.isArray(input.response_types) ||
        input.response_types.some((value) => value !== "code")))
  )
    throw new AuthError(
      "客户端授权类型不受支持。",
      400,
      "invalid_client_metadata",
    );
  const name = input.client_name?.trim() || "MCP 客户端";
  if (name.length > 80)
    throw new AuthError("客户端名称过长。", 400, "invalid_client_metadata");
  const id = randomUUID();
  await db.query(
    "INSERT INTO oauth_clients (id,name,redirect_uris) VALUES ($1,$2,$3::jsonb)",
    [id, name, JSON.stringify([...new Set(input.redirect_uris)])],
  );
  return {
    client_id: id,
    client_name: name,
    redirect_uris: input.redirect_uris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    client_id_issued_at: Math.floor(Date.now() / 1000),
  };
}

function decodeScope(scope: string | null): {
  scopes: string[];
  operations: string[];
} {
  const parts = scope ? scope.trim().split(/\s+/).filter(Boolean) : [];
  if (parts.length > 40)
    throw new AuthError("请求的权限过多。", 400, "invalid_scope");
  const operations = parts
    .filter((value) => value.startsWith("context:"))
    .map((value) => value.slice(8));
  let scopes: string[];
  try {
    scopes = parts
      .filter((value) => value.startsWith("content:"))
      .map((value) => decodeURIComponent(value.slice(8)));
  } catch {
    throw new AuthError("请求了无效的上下文范围。", 400, "invalid_scope");
  }
  if (
    parts.some(
      (value) => !value.startsWith("context:") && !value.startsWith("content:"),
    ) ||
    operations.some((value) => !OAUTH_OPERATIONS.includes(value)) ||
    scopes.some((value) => !validContextScope(value))
  )
    throw new AuthError("请求了不支持的权限。", 400, "invalid_scope");
  return {
    scopes: [...new Set(scopes)],
    operations: [...new Set(operations.length ? operations : ["read"])],
  };
}

function encodeScope(grant: {
  scopes: string[];
  operations: string[];
}): string {
  return [
    ...grant.operations.map((value) => `context:${value}`),
    ...grant.scopes.map((value) => `content:${encodeURIComponent(value)}`),
  ].join(" ");
}

function validContextScope(value: string): boolean {
  return (
    value === "personal" ||
    value === "work" ||
    (value.startsWith("project:") &&
      value.length > 8 &&
      value.length <= 160 &&
      !/[\u0000-\u001f\u007f]/.test(value))
  );
}

async function userScopes(
  db: Database,
  userId: string,
  contract: McpContract = "legacy",
): Promise<string[]> {
  // Personal and work are always available; project scopes appear after a user creates/imports them.
  const result = await db.transaction(async (tx) => {
    const route = await lockOwnerRoute(tx, userId);
    if (contract === "pcl-v2" && route?.backend === "pcl")
      return tx.query<{ scope: string }>(
        "SELECT DISTINCT scope FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2 UNION SELECT DISTINCT scope FROM pcl_captures WHERE owner_id=$1 AND dataset_id=$2 UNION SELECT DISTINCT scope FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2",
        [userId, route.datasetId],
      );
    return tx.query<{ scope: string }>(
      "SELECT DISTINCT scope FROM context_items WHERE owner_id=$1 UNION SELECT DISTINCT scope FROM context_sources WHERE owner_id=$1",
      [userId],
    );
  });
  return [
    ...new Set(["personal", "work", ...result.rows.map((row) => row.scope)]),
  ].filter(validContextScope);
}

export async function getAuthorizationRequest(
  db: Database,
  request: Request,
): Promise<AuthorizationRequest> {
  const user = await getSessionUser(db, request);
  const session = sessionToken(request);
  if (!user || !session)
    throw new AuthError("请先登录后再授权。", 401, "login_required");
  await assertVerifiedActor(db, {
    ownerId: user.id,
    scopes: ["all"],
    operations: ["manage"],
  });
  const params = new URL(request.url).searchParams;
  if (params.get("response_type") !== "code")
    throw new AuthError("只支持授权码流程。", 400, "unsupported_response_type");
  const clientId = params.get("client_id") || "";
  const result = await db.query<ClientRow>(
    "SELECT id,name,redirect_uris FROM oauth_clients WHERE id=$1",
    [clientId],
  );
  const client = result.rows[0];
  const redirectUri = params.get("redirect_uri") || "";
  if (!client || !client.redirect_uris.includes(redirectUri))
    throw new AuthError("客户端或回调地址无效。", 400, "invalid_client");
  const challenge = params.get("code_challenge") || "";
  if (
    params.get("code_challenge_method") !== "S256" ||
    !/^[A-Za-z0-9_-]{43}$/.test(challenge)
  )
    throw new AuthError("客户端必须使用 PKCE S256。", 400, "invalid_request");
  if (params.getAll("resource").length !== 1)
    throw new AuthError("请选择单一目标资源。", 400, "invalid_target");
  const target = requestedResource(request, params.get("resource"));
  const state = params.get("state");
  if (state && state.length > 1024)
    throw new AuthError("客户端 state 参数过长。");
  const permissions = decodeScope(params.get("scope"));
  const availableScopes = await userScopes(db, user.id, target.contract);
  const requestedScopes = permissions.scopes.length
    ? permissions.scopes
    : availableScopes;
  if (requestedScopes.some((value) => !availableScopes.includes(value)))
    throw new AuthError("请求的上下文范围不存在。", 400, "invalid_scope");
  await consumeRateLimit(db, `authorize:${user.id}`, 60);
  await db.query("DELETE FROM oauth_requests WHERE expires_at < now()");
  const requestId = opaqueToken();
  await db.query(
    `INSERT INTO oauth_requests (id,owner_id,session_hash,client_id,redirect_uri,code_challenge,state,scopes,operations,resource,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,now()+interval '10 minutes')`,
    [
      requestId,
      user.id,
      hashToken(session),
      clientId,
      redirectUri,
      challenge,
      state,
      JSON.stringify(requestedScopes),
      JSON.stringify(permissions.operations),
      target.resource,
    ],
  );
  return {
    dataContract: target.contract,
    resource: target.resource,
    requestId,
    clientId,
    clientName: client.name,
    redirectUri,
    requestedScopes,
    availableScopes,
    operations: permissions.operations,
  };
}

export async function approveAuthorization(
  db: Database,
  actor: Actor,
  request: Request,
  input: ApprovalInput,
): Promise<string> {
  assertSameOrigin(request);
  const session = sessionToken(request);
  if (!session || actor.clientId || !actor.operations.includes("manage"))
    throw new AuthError("请在账户页面确认授权。", 403, "access_denied");
  const user = await getSessionUser(db, request);
  if (!user || user.id !== actor.ownerId)
    throw new AuthError("登录状态已失效，请重新登录。", 401, "login_required");
  await assertVerifiedActor(db, actor);
  if (
    !input ||
    typeof input.requestId !== "string" ||
    typeof input.approved !== "boolean" ||
    !Array.isArray(input.scopes) ||
    !Array.isArray(input.operations)
  )
    throw new AuthError("授权参数无效。");
  return db.transaction(async (tx) => {
    const result = await tx.query<RequestRow>(
      "SELECT * FROM oauth_requests WHERE id=$1 AND owner_id=$2 AND expires_at > now() AND consumed_at IS NULL FOR UPDATE",
      [input.requestId, actor.ownerId],
    );
    const pending = result.rows[0];
    if (!pending || pending.session_hash !== hashToken(session))
      throw new AuthError(
        "授权请求已过期或不属于当前会话。",
        400,
        "invalid_request",
      );
    if (
      input.approved &&
      (input.scopes.some((value) => !pending.scopes.includes(value)) ||
        input.operations.some((value) => !pending.operations.includes(value)) ||
        !input.scopes.length ||
        !input.operations.length)
    )
      throw new AuthError(
        "授权范围不能超过客户端申请的权限。",
        400,
        "invalid_scope",
      );
    const redirect = new URL(pending.redirect_uri);
    redirect.searchParams.set("iss", appOrigin(request));
    if (pending.state) redirect.searchParams.set("state", pending.state);
    await tx.query("UPDATE oauth_requests SET consumed_at=now() WHERE id=$1", [
      pending.id,
    ]);
    if (!input.approved) {
      redirect.searchParams.set("error", "access_denied");
      return redirect.toString();
    }
    const grantId = randomUUID();
    await tx.query(
      "INSERT INTO oauth_grants (id,owner_id,client_id,scopes,operations) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb)",
      [
        grantId,
        actor.ownerId,
        pending.client_id,
        JSON.stringify([...new Set(input.scopes)]),
        JSON.stringify([...new Set(input.operations)]),
      ],
    );
    const target = requestedResource(request, pending.resource);
    if (target.contract === "pcl-v2")
      await tx.query(
        "INSERT INTO pcl_oauth_contracts(owner_id,grant_id,client_id,resource,contract) VALUES($1,$2,$3,$4,'pcl-v2')",
        [actor.ownerId, grantId, pending.client_id, target.resource],
      );
    const code = opaqueToken();
    await tx.query(
      "INSERT INTO oauth_codes (code_hash,grant_id,client_id,redirect_uri,code_challenge,resource,expires_at) VALUES ($1,$2,$3,$4,$5,$6,now()+interval '5 minutes')",
      [
        hashToken(code),
        grantId,
        pending.client_id,
        pending.redirect_uri,
        pending.code_challenge,
        pending.resource,
      ],
    );
    redirect.searchParams.set("code", code);
    return redirect.toString();
  });
}

async function issueTokens(
  db: Database,
  grant: GrantRow,
  resource: string,
): Promise<Record<string, unknown>> {
  await assertGrantResource(db, grant, resource);
  const token = opaqueToken();
  const refresh = opaqueToken();
  await db.query(
    `INSERT INTO oauth_tokens (token_hash,refresh_hash,grant_id,resource,expires_at,refresh_expires_at)
    VALUES ($1,$2,$3,$4,now()+($5 * interval '1 second'),now()+($6 * interval '1 second'))`,
    [
      hashToken(token),
      hashToken(refresh),
      grant.id,
      resource,
      ACCESS_SECONDS,
      REFRESH_SECONDS,
    ],
  );
  return {
    access_token: token,
    token_type: "Bearer",
    expires_in: ACCESS_SECONDS,
    refresh_token: refresh,
    scope: encodeScope(grant),
  };
}

async function exchangeCode(
  db: Database,
  body: Record<string, string>,
  request: Request,
): Promise<Record<string, unknown>> {
  if (
    !body.client_id ||
    !body.code ||
    !body.redirect_uri ||
    !/^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier || "")
  )
    throw new AuthError("授权码交换参数无效。", 400, "invalid_grant");
  requestedResource(request, body.resource);
  return db.transaction(async (tx) => {
    const codeResult = await tx.query<{
      grant_id: string;
      client_id: string;
      redirect_uri: string;
      code_challenge: string;
      resource: string;
      expires_at: string;
      consumed_at: string | null;
    }>("SELECT * FROM oauth_codes WHERE code_hash=$1 FOR UPDATE", [
      hashToken(body.code),
    ]);
    const code = codeResult.rows[0];
    if (
      !code ||
      code.consumed_at ||
      new Date(code.expires_at).getTime() <= Date.now() ||
      code.client_id !== body.client_id ||
      code.redirect_uri !== body.redirect_uri ||
      code.resource !== body.resource
    )
      throw new AuthError("授权码无效、已使用或已过期。", 400, "invalid_grant");
    const challenge = createHash("sha256")
      .update(body.code_verifier)
      .digest("base64url");
    if (
      challenge.length !== code.code_challenge.length ||
      !timingSafeEqual(Buffer.from(challenge), Buffer.from(code.code_challenge))
    )
      throw new AuthError("PKCE 校验失败。", 400, "invalid_grant");
    const grants = await tx.query<GrantRow>(
      "SELECT * FROM oauth_grants WHERE id=$1 AND revoked_at IS NULL",
      [code.grant_id],
    );
    if (!grants.rows[0])
      throw new AuthError("授权已撤销。", 400, "invalid_grant");
    await tx.query(
      "UPDATE oauth_codes SET consumed_at=now() WHERE code_hash=$1",
      [hashToken(body.code)],
    );
    return issueTokens(tx, grants.rows[0], body.resource);
  });
}

async function refreshTokens(
  db: Database,
  body: Record<string, string>,
  request: Request,
): Promise<Record<string, unknown>> {
  if (!body.client_id || !body.refresh_token)
    throw new AuthError("刷新参数无效。", 400, "invalid_grant");
  requestedResource(request, body.resource);
  // Detect refresh-token reuse and invalidate the entire authorization outside a rolled-back exchange.
  const prior = await db.query<{
    grant_id: string;
    revoked_at: string | null;
    client_id: string;
    resource: string;
  }>(
    `SELECT t.grant_id,t.revoked_at,t.resource,g.client_id FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id WHERE t.refresh_hash=$1`,
    [hashToken(body.refresh_token)],
  );
  if (
    prior.rows[0]?.revoked_at &&
    prior.rows[0].client_id === body.client_id &&
    prior.rows[0].resource === body.resource
  ) {
    await db.query("UPDATE oauth_grants SET revoked_at=now() WHERE id=$1", [
      prior.rows[0].grant_id,
    ]);
    throw new AuthError(
      "刷新凭据已使用，授权已失效，请重新连接。",
      400,
      "invalid_grant",
    );
  }
  return db.transaction(async (tx) => {
    const tokens = await tx.query<{
      token_hash: string;
      grant_id: string;
      resource: string;
      refresh_expires_at: string;
      revoked_at: string | null;
    }>("SELECT * FROM oauth_tokens WHERE refresh_hash=$1 FOR UPDATE", [
      hashToken(body.refresh_token),
    ]);
    const token = tokens.rows[0];
    if (
      !token ||
      token.revoked_at ||
      new Date(token.refresh_expires_at).getTime() <= Date.now() ||
      token.resource !== body.resource
    )
      throw new AuthError("刷新凭据无效或已过期。", 400, "invalid_grant");
    const grants = await tx.query<GrantRow>(
      "SELECT * FROM oauth_grants WHERE id=$1 AND revoked_at IS NULL AND client_id=$2",
      [token.grant_id, body.client_id],
    );
    const grant = grants.rows[0];
    if (!grant) throw new AuthError("授权已失效。", 400, "invalid_grant");
    if (body.scope && body.scope !== encodeScope(grant))
      throw new AuthError("刷新时不能更改授权范围。", 400, "invalid_scope");
    await tx.query(
      "UPDATE oauth_tokens SET revoked_at=now() WHERE token_hash=$1",
      [token.token_hash],
    );
    return issueTokens(tx, grant, token.resource);
  });
}

export async function getBearerActor(
  db: Database,
  request: Request,
  contract: McpContract = "legacy",
): Promise<Actor | null> {
  const authorization = request.headers.get("authorization") || "";
  if (!/^Bearer [A-Za-z0-9_-]{43}$/i.test(authorization)) return null;
  const token = authorization.slice(7);
  const result = await db.query<GrantRow>(
    `SELECT g.* FROM oauth_tokens t JOIN oauth_grants g ON g.id=t.grant_id JOIN users u ON u.id=g.owner_id
    LEFT JOIN pcl_oauth_contracts c ON c.owner_id=g.owner_id AND c.grant_id=g.id AND c.client_id=g.client_id
    WHERE t.token_hash=$1 AND t.resource=$2 AND t.expires_at > now() AND t.revoked_at IS NULL AND g.revoked_at IS NULL
    AND ($3 = false OR u.email_verified_at IS NOT NULL)
    AND (($4='legacy' AND c.grant_id IS NULL) OR ($4='pcl-v2' AND c.contract='pcl-v2' AND c.resource=t.resource))`,
    [
      hashToken(token),
      mcpResource(request, contract),
      process.env.NODE_ENV === "production",
      contract,
    ],
  );
  const grant = result.rows[0];
  if (!grant) return null;
  await db.query("UPDATE oauth_grants SET last_used_at=now() WHERE id=$1", [
    grant.id,
  ]);
  return {
    ownerId: grant.owner_id,
    scopes: grant.scopes,
    operations: grant.operations,
    clientId: grant.client_id,
    grantId: grant.id,
    ...(contract === "pcl-v2"
      ? {
          dataContract: "pcl-v2" as const,
          resource: mcpResource(request, contract),
          tokenHash: hashToken(token),
        }
      : {}),
  };
}

export async function allowedMcpOrigin(
  db: Database,
  request: Request,
  actor: Actor,
): Promise<boolean> {
  const origin = request.headers.get("origin");
  if (!origin || origin === appOrigin(request)) return true;
  if (!actor.clientId) return false;
  const clients = await db.query<ClientRow>(
    "SELECT id,name,redirect_uris FROM oauth_clients WHERE id=$1",
    [actor.clientId],
  );
  return !!clients.rows[0]?.redirect_uris.some(
    (uri) => new URL(uri).origin === origin,
  );
}

export async function listGrants(db: Database, actor: Actor): Promise<Grant[]> {
  if (actor.clientId || !actor.operations.includes("manage"))
    throw new AuthError("无权查看客户端授权。", 403, "insufficient_scope");
  const result = await db.query<GrantRow>(
    `SELECT g.*,c.name AS client_name,b.contract FROM oauth_grants g JOIN oauth_clients c ON c.id=g.client_id LEFT JOIN pcl_oauth_contracts b ON b.owner_id=g.owner_id AND b.grant_id=g.id AND b.client_id=g.client_id WHERE g.owner_id=$1 ORDER BY g.created_at DESC`,
    [actor.ownerId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    clientId: row.client_id,
    clientName: row.client_name || "MCP 客户端",
    dataContract: row.contract ?? "legacy",
    scopes: row.scopes,
    operations: row.operations,
    createdAt: new Date(row.created_at).toISOString(),
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    lastUsedAt: row.last_used_at
      ? new Date(row.last_used_at).toISOString()
      : null,
  }));
}

export async function revokeGrant(
  db: Database,
  actor: Actor,
  id: string,
): Promise<void> {
  if (actor.clientId || !actor.operations.includes("manage"))
    throw new AuthError("无权撤销客户端授权。", 403, "insufficient_scope");
  const result = await db.query(
    "UPDATE oauth_grants SET revoked_at=COALESCE(revoked_at,now()) WHERE id=$1 AND owner_id=$2",
    [id, actor.ownerId],
  );
  if (!result.rowCount) throw new AuthError("授权不存在。", 404, "not_found");
}

function oauthJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", Pragma: "no-cache" },
  });
}

async function parseBody(request: Request): Promise<Record<string, string>> {
  const text = await readLimitedBody(request, 16_384);
  if (request.headers.get("content-type")?.includes("application/json")) {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new AuthError("请求格式无效。");
    if (
      Object.values(body).some(
        (value) =>
          typeof value !== "string" &&
          (!Array.isArray(value) ||
            value.some((item) => typeof item !== "string")),
      )
    )
      throw new AuthError("请求参数格式无效。");
    return body;
  }
  return Object.fromEntries(new URLSearchParams(text));
}

export async function routeOAuth(
  request: Request,
  path: string,
  db: Database,
): Promise<Response | null> {
  const origin = appOrigin(request);
  if (path === "/.well-known/oauth-authorization-server")
    return oauthJson({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [
        "context:read",
        "context:propose",
        "content:personal",
        "content:work",
      ],
      client_id_metadata_document_supported: false,
      authorization_response_iss_parameter_supported: true,
    });
  if (
    [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource/mcp/v2",
    ].includes(path)
  )
    return oauthJson({
      resource: mcpResource(
        request,
        path.endsWith("/mcp/v2") ? "pcl-v2" : "legacy",
      ),
      authorization_servers: [origin],
      scopes_supported: ["context:read", "context:propose"],
      bearer_methods_supported: ["header"],
      resource_name: path.endsWith("/mcp/v2")
        ? "Personal Context Layer v2"
        : "Personal Context Agent",
    });
  if (!["/oauth/register", "/oauth/token", "/oauth/revoke"].includes(path))
    return null;
  if (request.method !== "POST")
    return oauthJson(
      { error: "invalid_request", error_description: "Use POST." },
      405,
    );
  try {
    const network = (
      request.headers.get("x-forwarded-for")?.split(",")[0] || "unknown"
    ).slice(0, 100);
    await consumeRateLimit(
      db,
      `oauth:${path}:${network}`,
      path === "/oauth/register" ? 30 : 120,
    );
    if (path === "/oauth/register") {
      const body = await parseBody(request);
      return oauthJson(
        await registerClient(
          db,
          body as unknown as Parameters<typeof registerClient>[1],
        ),
        201,
      );
    }
    const body = await parseBody(request);
    if (path === "/oauth/token") {
      if (body.grant_type === "authorization_code")
        return oauthJson(await exchangeCode(db, body, request));
      if (body.grant_type === "refresh_token")
        return oauthJson(await refreshTokens(db, body, request));
      throw new AuthError("不支持该授权类型。", 400, "unsupported_grant_type");
    }
    if (!body.client_id || !body.token) throw new AuthError("缺少撤销参数。");
    // RFC 7009: unknown/already revoked tokens return success without disclosing their validity.
    await db.query(
      `UPDATE oauth_grants SET revoked_at=now() WHERE client_id=$1 AND id IN
      (SELECT grant_id FROM oauth_tokens WHERE token_hash=$2 OR refresh_hash=$2)`,
      [body.client_id, hashToken(body.token)],
    );
    return new Response(null, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AuthError)
      return oauthJson(
        { error: error.code, error_description: error.message },
        error.status,
      );
    if (error instanceof SyntaxError)
      return oauthJson(
        {
          error: "invalid_request",
          error_description: "Malformed request body.",
        },
        400,
      );
    throw error;
  }
}
