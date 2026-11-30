import {
  createHash,
  randomBytes,
  randomUUID,
  scrypt as nodeScrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import type { Actor } from "../shared/types";
import type { Database } from "./database";

const scrypt = promisify(nodeScrypt);
const COOKIE_NAME = "pca_session";
const SESSION_SECONDS = 60 * 60 * 24 * 7;

export interface User {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
}
export class AuthError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "invalid_request",
  ) {
    super(message);
  }
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
export function opaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function appOrigin(request?: Request): string {
  const configured = process.env.APP_URL;
  if (process.env.NODE_ENV === "production" && !configured)
    throw new AuthError("生产环境需要配置 APP_URL。", 503);
  const url = new URL(configured || request?.url || "http://localhost:3000");
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:")
    throw new AuthError("生产环境 APP_URL 必须使用 HTTPS。", 503);
  return url.origin;
}

/** Cookie-authenticated writes must originate from our own browser application. */
export function assertSameOrigin(request: Request): void {
  if (request.headers.get("origin") !== appOrigin(request))
    throw new AuthError(
      "请求来源无效，请刷新页面后重试。",
      403,
      "invalid_origin",
    );
}

export async function readLimitedBody(
  request: Request,
  maximumBytes: number,
): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw new AuthError("请求过大。", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function ensureAuthSchema(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [746112309]);
    await tx.query(`CREATE TABLE IF NOT EXISTS users (
    id text PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL,
    name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`);
    await tx.query(
      "ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz",
    );
    await tx.query(`CREATE TABLE IF NOT EXISTS sessions (
    token_hash text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
  )`);
    await tx.query(`CREATE TABLE IF NOT EXISTS auth_rate_limits (
    key text PRIMARY KEY, window_start timestamptz NOT NULL, attempts integer NOT NULL
  )`);
  });
}

export async function consumeRateLimit(
  db: Database,
  key: string,
  maximum = 15,
  windowSeconds = 900,
): Promise<void> {
  const result = await db.query<{ attempts: number }>(
    `INSERT INTO auth_rate_limits (key, window_start, attempts)
    VALUES ($1, now(), 1) ON CONFLICT (key) DO UPDATE SET
    attempts = CASE WHEN auth_rate_limits.window_start < now() - ($2 * interval '1 second') THEN 1 ELSE auth_rate_limits.attempts + 1 END,
    window_start = CASE WHEN auth_rate_limits.window_start < now() - ($2 * interval '1 second') THEN now() ELSE auth_rate_limits.window_start END
    RETURNING attempts`,
    [hashToken(key), windowSeconds],
  );
  if (result.rows[0].attempts > maximum)
    throw new AuthError("尝试次数过多，请稍后再试。", 429, "rate_limited");
  // Keep the persistent limiter bounded without retaining personal identifiers.
  await db.query(
    "DELETE FROM auth_rate_limits WHERE window_start < now() - interval '1 day'",
  );
}

export async function checkAuthRateLimit(
  db: Database,
  request: Request,
): Promise<void> {
  // Proxy headers are used only for throttling, never as authentication or authorization.
  const network = (
    request.headers.get("x-forwarded-for")?.split(",")[0] ||
    request.headers.get("x-real-ip") ||
    "unknown"
  )
    .trim()
    .slice(0, 100);
  await consumeRateLimit(db, `auth-network:${network}`, 60);
}

function normalizedEmail(email: unknown): string {
  if (typeof email !== "string") throw new AuthError("请输入有效邮箱地址。");
  const value = email.trim().toLowerCase();
  if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
    throw new AuthError("请输入有效邮箱地址。");
  return value;
}

export function validateNewPassword(password: string): void {
  if (
    typeof password !== "string" ||
    password.length < 12 ||
    password.length > 256
  )
    throw new AuthError("密码需要 12–256 个字符。");
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scrypt(password, salt, 64)) as Buffer;
  return `scrypt:${salt}:${derived.toString("hex")}`;
}

async function verifyPassword(
  password: string,
  encoded: string,
): Promise<boolean> {
  const [algorithm, salt, expectedHex] = encoded.split(":");
  if (
    algorithm !== "scrypt" ||
    !salt ||
    !expectedHex ||
    expectedHex.length !== 128
  )
    return false;
  const actual = (await scrypt(password, salt, 64)) as Buffer;
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function register(
  db: Database,
  email: string,
  password: string,
  name: string,
): Promise<User> {
  const normalized = normalizedEmail(email);
  await consumeRateLimit(db, `register:${normalized}`, 5);
  validateNewPassword(password);
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80)
    throw new AuthError("请填写 1–80 个字符的姓名或昵称。");
  const user = {
    id: randomUUID(),
    email: normalized,
    name: name.trim(),
    emailVerified: false,
  };
  const encoded = await hashPassword(password);
  try {
    await db.query(
      "INSERT INTO users (id,email,password_hash,name) VALUES ($1,$2,$3,$4)",
      [user.id, user.email, encoded, user.name],
    );
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw new AuthError("该邮箱已注册，请登录。", 409, "email_exists");
    throw error;
  }
  return user;
}

export async function login(
  db: Database,
  email: string,
  password: string,
): Promise<User> {
  const normalized = normalizedEmail(email);
  await consumeRateLimit(db, `login:${normalized}`, 12);
  if (typeof password !== "string" || password.length > 256)
    throw new AuthError("邮箱或密码不正确。", 401, "invalid_credentials");
  const result = await db.query<User & { password_hash: string }>(
    'SELECT id,email,name,password_hash,email_verified_at IS NOT NULL AS "emailVerified" FROM users WHERE email=$1',
    [normalized],
  );
  const row = result.rows[0];
  // Perform the same expensive derivation for an unknown email.
  const encoded =
    row?.password_hash || `scrypt:${"0".repeat(32)}:${"0".repeat(128)}`;
  if (!(await verifyPassword(password, encoded)) || !row)
    throw new AuthError("邮箱或密码不正确。", 401, "invalid_credentials");
  await db.query("DELETE FROM auth_rate_limits WHERE key=$1", [
    hashToken(`login:${normalized}`),
  ]);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    emailVerified: row.emailVerified,
  };
}

export async function createSession(
  db: Database,
  userId: string,
): Promise<string> {
  const token = opaqueToken();
  await db.query("DELETE FROM sessions WHERE expires_at < now()");
  await db.query(
    "INSERT INTO sessions (token_hash,user_id,expires_at) VALUES ($1,$2,now()+($3 * interval '1 second'))",
    [hashToken(token), userId, SESSION_SECONDS],
  );
  return token;
}

export function sessionCookie(token: string): string {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}
export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}

export function sessionToken(request: Request): string | null {
  const pairs = (request.headers.get("cookie") || "").split(";");
  for (const pair of pairs) {
    const equals = pair.indexOf("=");
    if (pair.slice(0, equals).trim() === COOKIE_NAME) {
      const value = pair.slice(equals + 1).trim();
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
    }
  }
  return null;
}

export async function getSessionUser(
  db: Database,
  request: Request,
): Promise<User | null> {
  const token = sessionToken(request);
  if (!token) return null;
  // now() freezes at transaction start and can miss a session expiring during a write.
  const result = await db.query<User>(
    `SELECT u.id,u.email,u.name,u.email_verified_at IS NOT NULL AS "emailVerified" FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=$1 AND s.expires_at > clock_timestamp()`,
    [hashToken(token)],
  );
  return result.rows[0] || null;
}

export async function getSessionActor(
  db: Database,
  request: Request,
): Promise<Actor | null> {
  const user = await getSessionUser(db, request);
  return user
    ? {
        ownerId: user.id,
        scopes: ["all"],
        operations: ["read", "propose", "manage"],
      }
    : null;
}

export async function logout(db: Database, request: Request): Promise<void> {
  const token = sessionToken(request);
  if (token)
    await db.query("DELETE FROM sessions WHERE token_hash=$1", [
      hashToken(token),
    ]);
}

export async function assertVerifiedActor(
  db: Database,
  actor: Actor,
): Promise<void> {
  if (process.env.NODE_ENV !== "production") return;
  const result = await db.query<{ email_verified_at: string | null }>(
    "SELECT email_verified_at FROM users WHERE id=$1",
    [actor.ownerId],
  );
  if (!result.rows[0]?.email_verified_at)
    throw new AuthError(
      "请先验证邮箱，再使用个人上下文与客户端连接。",
      403,
      "email_verification_required",
    );
}

export async function deleteAccount(db: Database, actor: Actor): Promise<void> {
  if (actor.clientId || !actor.operations.includes("manage"))
    throw new AuthError(
      "只有账户本人可以删除账户。",
      403,
      "insufficient_scope",
    );
  // Every user-owned table, including grants, jobs and source evidence, has an ON DELETE CASCADE FK.
  await db.query("DELETE FROM users WHERE id=$1", [actor.ownerId]);
}
