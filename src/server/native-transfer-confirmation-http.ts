import type { Database } from "./database";
import type { Actor } from "../shared/types";
import { DomainError } from "./core";
import { consumeRateLimit } from "./auth";
import {
  confirmationIssuer,
  NativeTransferConfirmationService,
} from "./context-layer/native-transfer-confirmation";
export async function handleNativeTransferConfirmation(
  request: Request,
  db: Database,
  readBody: () => Promise<Record<string, unknown>>,
  ordinaryPeople = false,
  forward = false,
) {
  if (request.method !== "POST" || new URL(request.url).search)
    throw new DomainError(
      400,
      "接管确认请求格式不正确。",
      "invalid_native_transfer_confirmation",
    );
  const ownerId = confirmationIssuer(
      request,
      process.env,
      ordinaryPeople,
      forward,
    ),
    actor: Actor = { ownerId, scopes: ["all"], operations: ["manage", "read"] };
  const auth = async (tx: Database) => {
    if (
      confirmationIssuer(request, process.env, ordinaryPeople, forward) !==
        ownerId ||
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
  await consumeRateLimit(
    db,
    `${ordinaryPeople ? "native-person" : "native"}-transfer-confirmation:${ownerId}`,
    30,
    60,
  );
  return Response.json(
    await new NativeTransferConfirmationService(db, {
      reauthorize: auth,
      ordinaryPeople,
      forward,
    }).issue(actor, await readBody(), request.signal),
    { headers: { "Cache-Control": "no-store" } },
  );
}
