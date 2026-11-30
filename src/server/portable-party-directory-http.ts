import type { Database } from "./database";
import type { Actor } from "../shared/types";
import { DomainError } from "./core";
import { consumeRateLimit } from "./auth";
import { originSealIssuer } from "./context-layer/portable-origin-seals";
import { PortablePartyDirectoryService } from "./context-layer/portable-party-directory";
export async function handleOriginPartyDirectory(
  request: Request,
  db: Database,
  readBody: () => Promise<Record<string, unknown>>,
) {
  if (request.method !== "POST" || new URL(request.url).search)
    throw new DomainError(
      400,
      "人物目录请求格式不正确。",
      "invalid_party_directory_request",
    );
  const ownerId = originSealIssuer(request),
    actor: Actor = { ownerId, scopes: ["all"], operations: ["manage", "read"] };
  const auth = async (tx: Database) => {
    if (
      originSealIssuer(request) !== ownerId ||
      (
        await tx.query(
          "SELECT id FROM users WHERE id=$1 AND email_verified_at IS NOT NULL",
          [ownerId],
        )
      ).rows.length !== 1
    )
      throw new DomainError(401, "目录签发账户不可用。", "unauthenticated");
  };
  await auth(db);
  await consumeRateLimit(db, `origin-party-directory:${ownerId}`, 30, 60);
  return Response.json(
    await new PortablePartyDirectoryService(db, { reauthorize: auth }).issue(
      actor,
      await readBody(),
      request.signal,
    ),
    { headers: { "Cache-Control": "no-store" } },
  );
}
