import { randomUUID } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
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
import {
  assertVerifiedActor,
  createSession,
  ensureAuthSchema,
  getSessionActor,
  hashToken,
  login,
  opaqueToken,
  register,
} from "../src/server/auth";
import {
  ensureAccountMailSchema,
  requestEmailVerification,
  requestPasswordReset,
  resetPasswordWithToken,
  verifyEmailToken,
} from "../src/server/account-mail";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureOAuthSchema, getBearerActor } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import type { Actor } from "../src/shared/types";

const origin = "https://account.example.test",
  password = "SyntheticOriginal42!",
  newPassword = "SyntheticReplacement42!";
const outbox = `/private/tmp/pca-account-${randomUUID()}.jsonl`;
describe("account verification and recovery", () => {
  let db: Database;
  beforeAll(async () => {
    db = await createTestDatabase();
    await ensureAuthSchema(db);
    await ensureOAuthSchema(db);
    await ensureAccountMailSchema(db);
  });
  beforeEach(async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("APP_URL", origin);
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("EMAIL_FROM", "");
    vi.stubEnv("MAIL_OUTBOX_PATH", outbox);
    await db.query(
      "TRUNCATE TABLE users,oauth_clients,auth_rate_limits CASCADE",
    );
    await rm(outbox, { force: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await db.close?.();
    await rm(outbox, { force: true });
  });
  async function account() {
    const user = await register(
      db,
      "synthetic@example.test",
      password,
      "Synthetic",
    );
    const actor: Actor = {
      ownerId: user.id,
      scopes: ["all"],
      operations: ["read", "propose", "manage"],
    };
    return { user, actor };
  }
  async function mailToken() {
    const lines = (await readFile(outbox, "utf8")).trim().split("\n"),
      mail = JSON.parse(lines[lines.length - 1]);
    const url = new URL(mail.text.match(/https:\/\/[^\s]+/)[0]);
    return { mail, token: url.searchParams.get("token")! };
  }
  async function seedToken(
    ownerId: string,
    purpose = "reset",
    expiry = "30 minutes",
  ) {
    const token = opaqueToken();
    await db.query(
      "INSERT INTO account_mail_tokens(token_hash,owner_id,purpose,expires_at) VALUES($1,$2,$3,now()+($4::interval))",
      [hashToken(token), ownerId, purpose, expiry],
    );
    return token;
  }
  function api(path: string, data: unknown, cookie?: string) {
    return handleApi(
      new Request(`${origin}/api${path}`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(data),
      }),
      path,
      db,
    );
  }
  it("stores hashed links, keeps local mail private, and verifies only once", async () => {
    const { user, actor } = await account();
    vi.stubEnv("NODE_ENV", "production");
    await expect(assertVerifiedActor(db, actor)).rejects.toMatchObject({
      code: "email_verification_required",
    });
    vi.stubEnv("NODE_ENV", "development");
    expect((await requestEmailVerification(db, actor)).message).toContain(
      "没有发送外部邮件",
    );
    const { mail, token } = await mailToken();
    expect(mail.to).toBe(user.email);
    expect((await stat(outbox)).mode & 0o777).toBe(0o600);
    expect(
      (
        await db.query<{ token_hash: string }>(
          "SELECT token_hash FROM account_mail_tokens",
        )
      ).rows[0].token_hash,
    ).toBe(hashToken(token));
    expect(await verifyEmailToken(db, token)).toEqual({ emailVerified: true });
    await expect(verifyEmailToken(db, token)).rejects.toMatchObject({
      code: "invalid_account_token",
    });
    vi.stubEnv("NODE_ENV", "production");
    await expect(assertVerifiedActor(db, actor)).resolves.toBeUndefined();
  });
  it("rejects expired/wrong-purpose links and serializes concurrent redemption", async () => {
    const { user } = await account();
    const expired = await seedToken(user.id, "verification", "-1 minute"),
      wrong = await seedToken(user.id);
    await expect(verifyEmailToken(db, expired)).rejects.toMatchObject({
      code: "invalid_account_token",
    });
    await expect(verifyEmailToken(db, wrong)).rejects.toMatchObject({
      code: "invalid_account_token",
    });
    const token = await seedToken(user.id, "verification");
    const results = await Promise.allSettled([
      verifyEmailToken(db, token),
      verifyEmailToken(db, token),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
  });
  it("resets atomically and revokes sessions, grants, tokens and older mail links", async () => {
    const { user, actor } = await account(),
      session = await createSession(db, user.id),
      bearer = opaqueToken();
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES('client','Synthetic','[\"https://client.example.test/callback\"]')",
    );
    await db.query(
      "INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES('grant',$1,'client','[\"work\"]','[\"read\"]')",
      [user.id],
    );
    await db.query(
      "INSERT INTO oauth_tokens(token_hash,refresh_hash,grant_id,resource,expires_at,refresh_expires_at) VALUES($1,$2,'grant',$3,now()+interval '1 hour',now()+interval '1 day')",
      [hashToken(bearer), hashToken(opaqueToken()), `${origin}/mcp`],
    );
    const token = await seedToken(user.id),
      earlier = await seedToken(user.id),
      request = new Request(origin, {
        headers: { Cookie: `pca_session=${session}` },
      });
    expect(await getSessionActor(db, request)).toMatchObject({
      ownerId: user.id,
    });
    expect(
      await getBearerActor(
        db,
        new Request(`${origin}/mcp`, {
          headers: { Authorization: `Bearer ${bearer}` },
        }),
      ),
    ).not.toBeNull();
    await resetPasswordWithToken(db, token, newPassword);
    await expect(login(db, user.email, password)).rejects.toMatchObject({
      status: 401,
    });
    expect(await login(db, user.email, newPassword)).toMatchObject({
      id: user.id,
      emailVerified: true,
    });
    expect(await getSessionActor(db, request)).toBeNull();
    expect(
      await getBearerActor(
        db,
        new Request(`${origin}/mcp`, {
          headers: { Authorization: `Bearer ${bearer}` },
        }),
      ),
    ).toBeNull();
    await expect(
      resetPasswordWithToken(db, earlier, newPassword),
    ).rejects.toMatchObject({ code: "invalid_account_token" });
    vi.stubEnv("NODE_ENV", "production");
    await expect(assertVerifiedActor(db, actor)).resolves.toBeUndefined();
  });
  it("does not disclose whether a password-reset mailbox exists", async () => {
    const { user } = await account();
    const known = await requestPasswordReset(db, user.email),
      { token } = await mailToken();
    const unknown = await requestPasswordReset(db, "unknown@example.test");
    expect(known).toEqual(unknown);
    expect(token.length).toBe(43);
    expect((await readFile(outbox, "utf8")).trim().split("\n")).toHaveLength(1);
  }, 15000);
  it("validates provider requests and removes an unsent verification token", async () => {
    const { actor } = await account();
    vi.stubEnv("RESEND_API_KEY", "test-key");
    vi.stubEnv("EMAIL_FROM", "Context <test@example.test>");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(Response.json({ id: "synthetic-mail" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(requestEmailVerification(db, actor)).rejects.toMatchObject({
      code: "mail_delivery_failed",
    });
    expect(
      (await db.query("SELECT * FROM account_mail_tokens")).rows,
    ).toHaveLength(0);
    await requestEmailVerification(db, actor);
    const [url, request] = fetchMock.mock.calls[1];
    expect(url).toBe("https://api.resend.com/emails");
    expect(request.headers["Idempotency-Key"]).toMatch(/^account-/);
    expect(JSON.parse(request.body)).toMatchObject({
      from: "Context <test@example.test>",
      to: ["synthetic@example.test"],
    });
  });
  it("fails closed in production without mail configuration and blocks unverified APIs", async () => {
    const { user } = await account(),
      token = await createSession(db, user.id),
      cookie = `pca_session=${token}`;
    vi.stubEnv("NODE_ENV", "production");
    await expect(requestPasswordReset(db, user.email)).rejects.toMatchObject({
      code: "mail_unavailable",
    });
    const denied = await api(
      "/import",
      { title: "Synthetic", content: "test", scope: "work" },
      cookie,
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      code: "email_verification_required",
    });
    const result = await api("/auth/email/verification", {}, cookie);
    expect(result.status).toBe(503);
    expect(
      (await db.query("SELECT * FROM account_mail_tokens")).rows,
    ).toHaveLength(0);
  });
  it("runs verification and recovery through same-origin HTTP endpoints", async () => {
    const { user } = await account(),
      session = await createSession(db, user.id),
      cookie = `pca_session=${session}`;
    expect((await api("/auth/email/verification", {}, cookie)).status).toBe(
      200,
    );
    const { token } = await mailToken();
    expect((await api("/auth/email/verify", { token })).status).toBe(200);
    const reset = await seedToken(user.id),
      response = await api("/auth/password/reset", {
        token: reset,
        password: newPassword,
      });
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(
      (
        await api("/auth/password/reset", {
          token: reset,
          password: newPassword,
        })
      ).status,
    ).toBe(400);
    const crossOrigin = await handleApi(
      new Request(`${origin}/api/auth/password/reset`, {
        method: "POST",
        headers: {
          Origin: "https://attacker.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ token: reset, password: newPassword }),
      }),
      "/auth/password/reset",
      db,
    );
    expect(crossOrigin.status).toBe(403);
  });
});
