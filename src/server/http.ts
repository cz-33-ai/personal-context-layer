import { handleNativePersonTransferProof } from "./native-person-transfer-proof-http";
import { handleNativeTransferConfirmation } from "./native-transfer-confirmation-http";
import { handleNativeTransferProof } from "./native-transfer-proof-http";
import { handleOriginPackageSeal } from "./portable-origin-seal-http";
import { handleOriginPartyDirectory } from "./portable-party-directory-http";
import { handleNativeAudio } from "./context-layer-audio-http";
import { handleNativePortability } from "./context-layer-portability-http";
import { NativeWorkspaceService } from "./context-layer/workspace";
import { handleMigrationControl } from "./migration-http";
import { z } from "zod";
import { handleContextLayerApi } from "./context-layer-http";
import { getDatabase, type Database } from "./database";
import { ContextService, DomainError } from "./core";
import { getExtractionMode } from "./extraction";
import { processSourceJob } from "./worker";
import { LegacyMigrationService } from "./context-layer/legacy-migration";
import { requireOwnerRoute } from "./owner-routing";
import {
  AuthError,
  assertVerifiedActor,
  assertSameOrigin,
  checkAuthRateLimit,
  clearSessionCookie,
  consumeRateLimit,
  createSession,
  deleteAccount,
  ensureAuthSchema,
  getSessionActor,
  getSessionUser,
  login,
  logout,
  register,
  sessionCookie,
} from "./auth";
import {
  approveAuthorization,
  ensureOAuthSchema,
  getAuthorizationRequest,
  listGrants,
  revokeGrant,
} from "./oauth";
import {
  ensureAccountMailSchema,
  requestEmailVerification,
  requestPasswordReset,
  verifyEmailToken,
  resetPasswordWithToken,
} from "./account-mail";
import type { ItemInput, UpdateInput } from "../shared/types";

let ready: Promise<Database> | undefined;
export function initializedDatabase() {
  return (ready ??= (async () => {
    const db = await getDatabase();
    await ensureAuthSchema(db);
    await ensureOAuthSchema(db);
    await ensureAccountMailSchema(db);
    return db;
  })().catch((error) => {
    ready = undefined;
    throw error;
  }));
}
function json(
  value: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}
export function errorResponse(error: unknown) {
  if (error instanceof DomainError || error instanceof AuthError)
    return json({ error: error.message, code: error.code }, error.status);
  if (error instanceof z.ZodError)
    return json(
      {
        error: "提交的数据格式不正确",
        details: error.issues.map((issue) => ({
          path: issue.path,
          message: issue.message,
        })),
      },
      400,
    );
  console.error(
    "Request failed",
    error instanceof Error ? error.name : "unknown",
  );
  return json({ error: "服务暂时无法完成请求，请稍后重试" }, 500);
}
async function body(
  request: Request,
  maxBytes = 1_000_000,
): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.includes("application/json"))
    throw new AuthError("请使用 JSON 格式提交", 415);
  const reader = request.body?.getReader();
  if (!reader) return {};
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new AuthError("提交内容过大，请分段导入", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    const data = JSON.parse(text || "{}");
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new Error();
    return data;
  } catch {
    throw new AuthError("无法读取提交的数据", 400);
  }
}
const importSchema = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(100000),
  scope: z.string().max(120),
  idempotencyKey: z.string().max(200).optional(),
});
const contextSchema = z.object({
  task: z.string().trim().min(1).max(2000),
  requestedScope: z.string().max(120).optional(),
  budget: z.number().int().min(100).max(8000).optional(),
});

export async function handleApi(
  request: Request,
  path: string,
  dbOverride?: Database,
): Promise<Response> {
  try {
    const db = dbOverride || (await initializedDatabase());
    if (!["GET", "HEAD"].includes(request.method)) assertSameOrigin(request);
    if (path === "/me" && request.method === "GET")
      return json({ user: await getSessionUser(db, request) });
    if (
      [
        "/auth/password/reset-request",
        "/auth/password/reset",
        "/auth/email/verify",
      ].includes(path) &&
      request.method === "POST"
    ) {
      await checkAuthRateLimit(db, request);
      await ensureAccountMailSchema(db);
      const input = await body(request, 3000);
      if (path === "/auth/password/reset-request") {
        const { email } = z.object({ email: z.string().max(254) }).parse(input);
        return json(await requestPasswordReset(db, email));
      }
      const { token } = z
        .object({ token: z.string().min(20).max(200) })
        .parse(input);
      if (path === "/auth/email/verify")
        return json(await verifyEmailToken(db, token));
      const { password } = z
        .object({ password: z.string().min(12).max(256) })
        .parse(input);
      return json(await resetPasswordWithToken(db, token, password), 200, {
        "Set-Cookie": clearSessionCookie(),
      });
    }
    if (
      ["/auth/register", "/auth/login"].includes(path) &&
      request.method === "POST"
    ) {
      await checkAuthRateLimit(db, request);
      const input = z
        .object({
          email: z.string(),
          password: z.string(),
          name: z.string().optional(),
        })
        .parse(await body(request, 2000));
      const user = path.endsWith("register")
        ? await register(db, input.email, input.password, input.name || "")
        : await login(db, input.email, input.password);
      const token = await createSession(db, user.id);
      return json({ user }, 200, { "Set-Cookie": sessionCookie(token) });
    }
    if (path === "/portability/native-person-transfer-forward-confirmation")
      return await handleNativeTransferConfirmation(
        request,
        db,
        () => body(request, 32768),
        true,
        true,
      );
    if (path === "/portability/native-transfer-forward-confirmation")
      return await handleNativeTransferConfirmation(
        request,
        db,
        () => body(request, 32768),
        false,
        true,
      );
    if (path === "/portability/native-person-transfer-confirmation")
      return await handleNativeTransferConfirmation(
        request,
        db,
        () => body(request, 32768),
        true,
      );
    if (path === "/portability/native-transfer-confirmation")
      return await handleNativeTransferConfirmation(request, db, () =>
        body(request, 32768),
      );
    if (path === "/portability/native-person-transfer-proof")
      return await handleNativePersonTransferProof(request, db, () =>
        body(request, 32768),
      );
    if (path === "/portability/native-transfer-proof")
      return await handleNativeTransferProof(request, db, () =>
        body(request, 32768),
      );
    if (path === "/portability/origin-package-seal")
      return await handleOriginPackageSeal(request, db, () =>
        body(request, 32768),
      );
    if (path === "/portability/origin-party-directory")
      return await handleOriginPartyDirectory(request, db, () =>
        body(request, 32768),
      );
    const actor = await getSessionActor(db, request);
    if (!actor) return json({ error: "请先登录" }, 401);
    await consumeRateLimit(db, `api:${actor.ownerId}`, 180, 60);
    const core = new ContextService(db);
    if (path === "/auth/logout" && request.method === "POST") {
      await logout(db, request);
      return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
    }
    if (path === "/account" && request.method === "DELETE") {
      await deleteAccount(db, actor);
      return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie() });
    }
    if (path === "/auth/email/verification" && request.method === "POST") {
      await consumeRateLimit(db, `verify:${actor.ownerId}`, 3, 900);
      await ensureAccountMailSchema(db);
      return json(await requestEmailVerification(db, actor));
    }
    await assertVerifiedActor(db, actor);
    if (path === "/workspace/status" && request.method === "GET")
      return json(await new NativeWorkspaceService(db).status(actor));
    if (path === "/v2/audio" || path.startsWith("/v2/audio/"))
      return await handleNativeAudio(request, path, db, actor, () =>
        body(request),
      );
    if (path.startsWith("/v2/portability/"))
      return await handleNativePortability(request, path, db, actor, () =>
        body(
          request,
          [
            "/v2/portability/issue-origin-revocations",
            "/v2/portability/activate-prepared",
            "/v2/portability/activate-native-restore",
            "/v2/portability/retire-native-person-transfer",
            "/v2/portability/native-person-transfer-retirement-history",
            "/v2/portability/retire-native-transfer",
            "/v2/portability/native-transfer-retirement-history",
            "/v2/portability/activate-native-person-transfer",
            "/v2/portability/native-person-transfer-activation-history",
            "/v2/portability/activate-native-transfer-forward",
            "/v2/portability/activate-native-person-transfer-forward",
            "/v2/portability/native-transfer-forward-history",
            "/v2/portability/native-person-transfer-forward-history",
            "/v2/portability/retire-native-transfer-forward",
            "/v2/portability/retire-native-person-transfer-forward",
            "/v2/portability/native-transfer-forward-retirement-history",
            "/v2/portability/native-person-transfer-forward-retirement-history",
            "/v2/portability/close-native-transfer",
            "/v2/portability/native-transfer-closure-history",
            "/v2/portability/activate-native-transfer",
            "/v2/portability/native-transfer-activation-history",
            "/v2/portability/freeze-native-transfer",
            "/v2/portability/native-transfer-freeze-history",
            "/v2/portability/native-transfer-freeze-status",
            "/v2/portability/native-restore-activation-history",
            "/v2/portability/prepared-activation-history",
            "/v2/portability/prepared-activation-candidates",
            "/v2/portability/prepared-activation-locator",
            "/v2/portability/register-origin-package-seal",
            "/v2/portability/origin-package-seal-history",
            "/v2/portability/origin-package-seal-status",
            "/v2/portability/register-origin-party-directory",
            "/v2/portability/origin-party-directory-history",
            "/v2/portability/origin-party-directory-status",
          ].includes(path)
            ? 32768
            : [
                  "/v2/portability/receive-origin-revocations",
                  "/v2/portability/origin-revocation-history",
                ].includes(path)
              ? 393216
              : 3000,
        ),
      );
    if (path.startsWith("/v2/"))
      return json(
        await handleContextLayerApi(request, path, db, actor, () =>
          body(request),
        ),
      );
    if (
      path.startsWith("/migration/") &&
      !(path === "/migration/preview" && request.method === "GET")
    )
      return await handleMigrationControl(request, path, db, actor, () =>
        body(request, 3000),
      );
    if (path === "/migration/preview" && request.method === "GET")
      return json(await new LegacyMigrationService(db).preview(actor));
    if (path === "/dashboard" && request.method === "GET")
      return json({
        ...(await core.dashboard(actor)),
        extractionMode: getExtractionMode(),
      });
    if (path === "/import" && request.method === "POST")
      return json(
        await core.importSource(actor, importSchema.parse(await body(request))),
      );
    if (path === "/items" && request.method === "POST")
      return json(
        await core.createItem(
          actor,
          (await body(request)) as unknown as ItemInput,
        ),
        201,
      );
    const itemId = path.match(/^\/items\/([^/]+)$/)?.[1];
    if (itemId && request.method === "PATCH")
      return json(await core.updateItem(actor, itemId, await body(request)));
    if (itemId && request.method === "DELETE") {
      await core.deleteItem(actor, itemId);
      return json({ ok: true });
    }
    const sourceId = path.match(/^\/sources\/([^/]+)$/)?.[1];
    if (sourceId && request.method === "DELETE") {
      await core.deleteSource(actor, sourceId);
      return json({ ok: true });
    }
    if (path === "/context" && request.method === "POST")
      return json(
        await core.getContext(actor, contextSchema.parse(await body(request))),
      );
    if (path === "/proposals" && request.method === "POST")
      return json(
        await core.proposeUpdate(
          actor,
          (await body(request)) as unknown as UpdateInput,
        ),
      );
    const proposalId = path.match(/^\/proposals\/([^/]+)\/review$/)?.[1];
    if (proposalId && request.method === "POST") {
      const input = z
        .object({ accept: z.boolean() })
        .parse(await body(request));
      return json(await core.reviewProposal(actor, proposalId, input.accept));
    }
    if (path === "/jobs/process" && request.method === "POST") {
      await consumeRateLimit(db, `jobs:${actor.ownerId}`, 30, 60);
      const jobs = await db.transaction(async (tx) => {
        await requireOwnerRoute(tx, actor.ownerId, "legacy");
        return tx.query<{ id: string }>(
          "SELECT id FROM context_jobs WHERE owner_id=$1 AND (status='queued' AND available_at<=now() OR status='processing' AND locked_at<now()-interval '5 minutes') ORDER BY created_at LIMIT 1",
          [actor.ownerId],
        );
      });
      if (!jobs.rows.length) return json({ processed: false });
      return json({
        processed: await processSourceJob(db, jobs.rows[0].id, actor.ownerId),
      });
    }
    const retryId = path.match(/^\/jobs\/([^/]+)\/retry$/)?.[1];
    if (retryId && request.method === "POST") {
      const result = await db.transaction(async (tx) => {
        await requireOwnerRoute(tx, actor.ownerId, "legacy");
        return tx.query(
          "UPDATE context_jobs SET status='queued',available_at=now(),error=NULL WHERE id=$1 AND owner_id=$2 AND status='failed' AND attempts<3 RETURNING id",
          [retryId, actor.ownerId],
        );
      });
      if (!result.rows.length)
        throw new DomainError(409, "任务不存在或已达到重试上限");
      return json({ ok: true });
    }
    if (path === "/export" && request.method === "GET")
      return json(await core.exportBundle(actor), 200, {
        "Content-Disposition": `attachment; filename="context-bundle-${new Date().toISOString().slice(0, 10)}.json"`,
      });
    if (path === "/restore" && request.method === "POST")
      return json(
        await core.restoreBundle(
          actor,
          (await body(request, 5_000_000)).bundle,
        ),
      );
    if (path === "/connections" && request.method === "GET")
      return json(await listGrants(db, actor));
    const grantId = path.match(/^\/connections\/([^/]+)$/)?.[1];
    if (grantId && request.method === "DELETE") {
      await revokeGrant(db, actor, grantId);
      return json({ ok: true });
    }
    if (path === "/oauth/request" && request.method === "GET")
      return json(await getAuthorizationRequest(db, request));
    if (path === "/oauth/approve" && request.method === "POST")
      return json({
        redirect: await approveAuthorization(
          db,
          actor,
          request,
          z
            .object({
              requestId: z.string(),
              scopes: z.array(z.string()),
              operations: z.array(z.string()),
              approved: z.boolean(),
            })
            .parse(await body(request)),
        ),
      });
    return json({ error: "接口不存在" }, 404);
  } catch (error) {
    return errorResponse(error);
  }
}
