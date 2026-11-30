import type { Database } from "./database";
import type { Actor } from "../shared/types";
import { DomainError } from "./core";
import { consumeRateLimit } from "./auth";
import {
  originSealIssuer,
  PortableOriginSealsService,
} from "./context-layer/portable-origin-seals";
/** Dedicated read/sign route. Its service token is never a workspace session or OAuth grant. */
export async function handleOriginPackageSeal(
  request: Request,
  db: Database,
  readBody: () => Promise<Record<string, unknown>>,
) {
  if (request.method !== "POST" || new URL(request.url).search)
    throw new DomainError(
      400,
      "来源凭证请求格式不正确。",
      "invalid_origin_seal_request",
    );
  const ownerId = originSealIssuer(request),
    actor: Actor = { ownerId, scopes: ["all"], operations: ["manage", "read"] };
  const auth = async (tx: Database) => {
    if (originSealIssuer(request) !== ownerId)
      throw new DomainError(401, "签发连接已失效。", "unauthenticated");
    const rows = (
      await tx.query(
        "SELECT id FROM users WHERE id=$1 AND email_verified_at IS NOT NULL",
        [ownerId],
      )
    ).rows;
    if (rows.length !== 1)
      throw new DomainError(401, "签发账户不可用。", "unauthenticated");
  };
  await auth(db);
  await consumeRateLimit(db, `origin-package-seal-issue:${ownerId}`, 30, 60);
  const result = await new PortableOriginSealsService(db, {
    reauthorize: auth,
  }).issue(actor, await readBody(), request.signal);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
