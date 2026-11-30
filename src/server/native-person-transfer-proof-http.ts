import type { Database } from "./database";
import { DomainError } from "./core";
import { consumeRateLimit } from "./auth";
import {
  nativeTransferIssuer,
  NativeTransferProofService,
} from "./context-layer/native-transfer-proof";
import { z } from "zod";
export function nativePersonTransferIssuer(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
) {
  const raw = env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ISSUERS;
  try {
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const entries = z
      .array(
        z.strictObject({
          ownerId: z.string().min(1).max(160),
          tokenEnv: z.string().regex(/^PCL_PERSON_TRANSFER_ISSUER_[A-Z0-9_]+$/),
        }),
      )
      .min(1)
      .max(128)
      .parse(JSON.parse(raw));
    const isolated: NodeJS.ProcessEnv = {
      NODE_ENV: env.NODE_ENV,
      CONTEXT_LAYER_NATIVE_TRANSFER_ISSUERS: JSON.stringify(
        entries.map((e, i) => ({
          ownerId: e.ownerId,
          tokenEnv: `PCL_NATIVE_TRANSFER_ISSUER_PERSON_${i}`,
        })),
      ),
    };
    for (let i = 0; i < entries.length; i++)
      isolated[`PCL_NATIVE_TRANSFER_ISSUER_PERSON_${i}`] =
        env[entries[i].tokenEnv];
    return nativeTransferIssuer(request, isolated);
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError(
      503,
      "人物交接签发配置不可用。",
      "native_person_transfer_configuration",
    );
  }
}
export async function handleNativePersonTransferProof(
  request: Request,
  db: Database,
  readBody: () => Promise<Record<string, unknown>>,
) {
  if (request.method !== "POST" || new URL(request.url).search)
    throw new DomainError(
      400,
      "请求格式不正确。",
      "invalid_native_transfer_request",
    );
  const ownerId = nativePersonTransferIssuer(request),
    actor = { ownerId, scopes: ["all"], operations: ["manage", "read"] };
  const auth = async (tx: Database) => {
    if (
      nativePersonTransferIssuer(request) !== ownerId ||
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
  await consumeRateLimit(db, `native-person-transfer-proof:${ownerId}`, 30, 60);
  return Response.json(
    await new NativeTransferProofService(db, {
      ordinaryPeople: true,
      reauthorize: auth,
    }).issue(actor, await readBody(), request.signal),
    { headers: { "Cache-Control": "no-store" } },
  );
}
