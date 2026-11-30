import { appendFile, chmod, mkdir } from "node:fs/promises";
import path from "node:path";
import type { Actor } from "../shared/types";
import type { Database } from "./database";
import {
  appOrigin,
  AuthError,
  consumeRateLimit,
  hashPassword,
  hashToken,
  opaqueToken,
  validateNewPassword,
} from "./auth";

type Purpose = "verification" | "reset";
type Message = { to: string; subject: string; text: string; html: string };
const RESET_RESPONSE = {
  message:
    "如果这个邮箱已注册，你会收到密码重置邮件。请检查收件箱和垃圾邮件，未收到时稍后重试。",
};

export async function ensureAccountMailSchema(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [746112309]);
    await tx.query(`CREATE TABLE IF NOT EXISTS account_mail_tokens (
      token_hash text PRIMARY KEY, owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      purpose text NOT NULL CHECK (purpose IN ('verification','reset')),
      expires_at timestamptz NOT NULL, used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await tx.query(
      "CREATE INDEX IF NOT EXISTS account_mail_owner ON account_mail_tokens(owner_id,purpose)",
    );
  });
}

export function localMailOutboxPath(): string {
  if (process.env.NODE_ENV === "production")
    throw new AuthError("生产环境不提供本机邮件 outbox。", 403);
  return (
    process.env.MAIL_OUTBOX_PATH ||
    path.join(process.cwd(), ".data", "mail-outbox.jsonl")
  );
}

function mailMode(): "resend" | "local" {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (key && from) return "resend";
  if (key || from || process.env.NODE_ENV === "production")
    throw new AuthError(
      "邮件服务尚未配置，请设置 RESEND_API_KEY 和 EMAIL_FROM。",
      503,
      "mail_unavailable",
    );
  return "local";
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );
}

async function deliver(message: Message, tokenHash: string): Promise<void> {
  if (mailMode() === "local") {
    const file = localMailOutboxPath();
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await appendFile(
      file,
      `${JSON.stringify({ ...message, createdAt: new Date().toISOString() })}\n`,
      { mode: 0o600 },
    );
    await chmod(file, 0o600);
    return;
  }
  // Official Resend REST API; no SDK or credentials are embedded in source.
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(2500),
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `account-${tokenHash}`,
    },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
  });
  if (!response.ok)
    throw new AuthError(
      "邮件发送暂时失败，请稍后重新发送。",
      503,
      "mail_delivery_failed",
    );
}

async function issueMail(
  db: Database,
  userId: string,
  email: string,
  purpose: Purpose,
): Promise<void> {
  mailMode();
  const token = opaqueToken();
  const tokenHash = hashToken(token);
  const minutes = purpose === "verification" ? 60 * 24 : 30;
  const url = new URL(
    purpose === "verification" ? "/account/verify" : "/account/reset",
    appOrigin(),
  );
  url.searchParams.set("token", token);
  const subject =
    purpose === "verification"
      ? "验证你的 Personal Context 邮箱"
      : "重置你的 Personal Context 密码";
  const instruction =
    purpose === "verification"
      ? "点击链接验证邮箱，链接 24 小时内有效。"
      : "点击链接设置新密码，链接 30 分钟内有效。密码重置后，已有登录与 AI 客户端授权会被撤销。";
  const link = url.toString();
  const message = {
    to: email,
    subject,
    text: `${instruction}\n${link}\n如果你没有发起此请求，可以忽略此邮件。`,
    html: `<p>${instruction}</p><p><a href="${escapeHtml(link)}">${purpose === "verification" ? "验证邮箱" : "设置新密码"}</a></p><p>如果你没有发起此请求，可以忽略此邮件。</p>`,
  };
  await db.query(
    "DELETE FROM account_mail_tokens WHERE expires_at < now() - interval '1 day'",
  );
  await db.query(
    "INSERT INTO account_mail_tokens(token_hash,owner_id,purpose,expires_at) VALUES ($1,$2,$3,now()+($4 * interval '1 minute'))",
    [tokenHash, userId, purpose, minutes],
  );
  try {
    await deliver(message, tokenHash);
  } catch (error) {
    // A failed provider attempt leaves no redeemable token; the owner can request another email.
    await db.query(
      "DELETE FROM account_mail_tokens WHERE token_hash=$1 AND used_at IS NULL",
      [tokenHash],
    );
    throw error;
  }
}

export async function requestEmailVerification(
  db: Database,
  actor: Actor,
): Promise<{ message: string }> {
  if (actor.clientId || !actor.operations.includes("manage"))
    throw new AuthError(
      "请在账户页面请求验证邮件。",
      403,
      "insufficient_scope",
    );
  const result = await db.query<{
    email: string;
    email_verified_at: string | null;
  }>("SELECT email,email_verified_at FROM users WHERE id=$1", [actor.ownerId]);
  const user = result.rows[0];
  if (!user) throw new AuthError("登录状态已失效，请重新登录。", 401);
  if (user.email_verified_at) return { message: "邮箱已验证。" };
  await consumeRateLimit(db, `verification-mail:${actor.ownerId}`, 5, 900);
  await issueMail(db, actor.ownerId, user.email, "verification");
  return {
    message:
      mailMode() === "local"
        ? "开发预览：验证链接已保存在本机邮件 outbox，没有发送外部邮件。"
        : "验证邮件已发送，请检查收件箱和垃圾邮件。",
  };
}

export async function requestPasswordReset(
  db: Database,
  email: string,
): Promise<{ message: string }> {
  const start = Date.now();
  mailMode(); // Configuration failure is identical for registered and unregistered addresses.
  const normalized =
    typeof email === "string" ? email.trim().toLowerCase().slice(0, 254) : "";
  await consumeRateLimit(db, `reset-mail:${normalized}`, 5, 900);
  const result = await db.query<{ id: string; email: string }>(
    "SELECT id,email FROM users WHERE email=$1",
    [normalized],
  );
  try {
    if (result.rows[0])
      await issueMail(db, result.rows[0].id, result.rows[0].email, "reset");
  } catch {
    // Do not expose mailbox existence or provider failures only occurring for known accounts.
    console.warn(
      "Password reset email delivery failed; request can be retried.",
    );
  }
  // Bound provider delivery to 2.5s and pad both known/unknown responses to the same 3s floor.
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, 3000 - (Date.now() - start))),
  );
  return mailMode() === "local"
    ? {
        message:
          "开发预览：如果邮箱已注册，重置链接会保存在本机邮件 outbox，没有发送外部邮件。",
      }
    : { ...RESET_RESPONSE };
}

async function lockedTokenOwner(
  db: Database,
  token: string,
  purpose: Purpose,
): Promise<string> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new AuthError(
      "链接无效、已使用或已过期，请重新申请。",
      400,
      "invalid_account_token",
    );
  const tokenHash = hashToken(token);
  const initial = await db.query<{ owner_id: string }>(
    "SELECT owner_id FROM account_mail_tokens WHERE token_hash=$1 AND purpose=$2 AND expires_at > now() AND used_at IS NULL",
    [tokenHash, purpose],
  );
  const ownerId = initial.rows[0]?.owner_id;
  if (!ownerId)
    throw new AuthError(
      "链接无效、已使用或已过期，请重新申请。",
      400,
      "invalid_account_token",
    );
  // Serialize all verification/reset links for the same account, then recheck the token.
  await db.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [ownerId]);
  const locked = await db.query(
    "SELECT token_hash FROM account_mail_tokens WHERE token_hash=$1 AND owner_id=$2 AND purpose=$3 AND expires_at > now() AND used_at IS NULL FOR UPDATE",
    [tokenHash, ownerId, purpose],
  );
  if (!locked.rows.length)
    throw new AuthError(
      "链接无效、已使用或已过期，请重新申请。",
      400,
      "invalid_account_token",
    );
  return ownerId;
}

export async function verifyEmailToken(
  db: Database,
  token: string,
): Promise<{ emailVerified: true }> {
  return db.transaction(async (tx) => {
    const ownerId = await lockedTokenOwner(tx, token, "verification");
    await tx.query(
      "UPDATE users SET email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1",
      [ownerId],
    );
    await tx.query(
      "UPDATE account_mail_tokens SET used_at=now() WHERE owner_id=$1 AND purpose='verification' AND used_at IS NULL",
      [ownerId],
    );
    return { emailVerified: true };
  });
}

export async function resetPasswordWithToken(
  db: Database,
  token: string,
  password: string,
): Promise<{ message: string }> {
  validateNewPassword(password);
  const encoded = await hashPassword(password);
  return db.transaction(async (tx) => {
    const ownerId = await lockedTokenOwner(tx, token, "reset");
    await tx.query(
      "UPDATE users SET password_hash=$2,email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1",
      [ownerId, encoded],
    );
    await tx.query(
      "UPDATE account_mail_tokens SET used_at=now() WHERE owner_id=$1 AND used_at IS NULL",
      [ownerId],
    );
    await tx.query("DELETE FROM sessions WHERE user_id=$1", [ownerId]);
    await tx.query(
      "UPDATE oauth_grants SET revoked_at=COALESCE(revoked_at,now()) WHERE owner_id=$1",
      [ownerId],
    );
    await tx.query(
      "UPDATE oauth_tokens SET revoked_at=COALESCE(revoked_at,now()) WHERE grant_id IN (SELECT id FROM oauth_grants WHERE owner_id=$1)",
      [ownerId],
    );
    return {
      message: "密码已更新，请重新登录并重新连接需要访问的 AI 客户端。",
    };
  });
}
