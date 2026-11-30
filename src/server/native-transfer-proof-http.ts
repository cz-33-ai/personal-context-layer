import type { Database } from "./database";
import type { Actor } from "../shared/types";
import { DomainError } from "./core";
import { consumeRateLimit } from "./auth";
import {
  nativeTransferIssuer,
  NativeTransferProofService,
} from "./context-layer/native-transfer-proof";
export async function handleNativeTransferProof(
  request: Request,
  db: Database,
  readBody: () => Promise<Record<string, unknown>>,
) {
  if (request.method !== "POST" || new URL(request.url).search)
    throw new DomainError(
      400,
      "交接证明请求格式不正确。",
      "invalid_native_transfer_request",
    );
  const ownerId = nativeTransferIssuer(request),
    actor: Actor = { ownerId, scopes: ["all"], operations: ["manage", "read"] };
  const auth = async (tx: Database) => {
    if (nativeTransferIssuer(request) !== ownerId)
      throw new DomainError(401, "签发连接已失效。", "unauthenticated");
    if (
      (
        await tx.query(
          "SELECT id FROM users WHERE id=$1 AND email_verified_at IS NOT NULL",
          [ownerId],
        )
      ).rows.length !== 1
    )
      throw new DomainError(401, "签发账户不可用。", "unauthenticated");
  };
  await auth(db);
  await consumeRateLimit(db, `native-transfer-proof:${ownerId}`, 30, 60);
  const result = await new NativeTransferProofService(db, {
    reauthorize: auth,
  }).issue(actor, await readBody(), request.signal);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
