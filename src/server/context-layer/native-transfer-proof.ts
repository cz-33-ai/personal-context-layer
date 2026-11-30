import {
  personTransferQuerySchema,
  personTransferPayloadSchema,
} from "../../shared/native-person-transfer";
import {
  issuePersonDirectory,
  personDirectoryConfiguration,
  personTransferConnection,
} from "./native-person-transfer-directory";
import { nativeTransferAuthorization } from "./native-transfer-freeze";
import {
  createPublicKey,
  randomBytes,
  sign,
  verify,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import { lockOwnerRoute } from "../owner-routing";
import { hash } from "./common";
import {
  activationState,
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import { nativeTransferFreezeSchema } from "../../shared/native-transfer-freeze";
import {
  nativeTransferQuerySchema,
  nativeTransferPayloadSchema,
  nativeTransferEnvelopeSchema,
} from "../../shared/native-transfer-activation";
import { originRevocationsEnvelopeSchema } from "../../shared/portable-origin-revocations";
import {
  originSigner,
  originConnections,
  originRevocationSigningBytes,
  readOriginRevocations,
} from "./portable-origin-revocations";
import { NativeTransferFreezeService } from "./native-transfer-freeze";
import { PortabilityService } from "./portability";
import { requestPortableProof } from "./portable-origin-seals";
export const transferFail = (
  code = "native_transfer_changed",
  status = 409,
): never => {
  throw new DomainError(
    status,
    "交接当前依据无法完整核对，请保留原命令。",
    code,
  );
};
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
export const transferEncode = (v: unknown) =>
  Buffer.from(JSON.stringify(canonical(v)), "utf8");
export const transferSigningBytes = (
  p: z.infer<typeof nativeTransferPayloadSchema>,
) => Buffer.from(`pcl-native-transfer-current-proof-1\n${hash(p)}`, "utf8");
export function readTransferProof(raw: string) {
  try {
    const bytes = Buffer.from(raw, "base64");
    if (
      !bytes.length ||
      bytes.length > 262144 ||
      bytes.toString("base64") !== raw
    )
      throw Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      value: unknown = JSON.parse(text);
    if (transferEncode(value).toString("utf8") !== text) throw Error();
    const e = nativeTransferEnvelopeSchema.parse(value);
    if (
      Buffer.from(e.signature, "base64url").toString("base64url") !==
      e.signature
    )
      throw Error();
    return e;
  } catch {
    return transferFail("native_transfer_proof_invalid", 400);
  }
}
export function nativeTransferIssuer(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
) {
  try {
    const raw = env.CONTEXT_LAYER_NATIVE_TRANSFER_ISSUERS;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const list = z
      .array(
        z.strictObject({
          ownerId: z.string().min(1).max(160),
          tokenEnv: z.string().regex(/^PCL_NATIVE_TRANSFER_ISSUER_[A-Z0-9_]+$/),
        }),
      )
      .min(1)
      .max(128)
      .parse(JSON.parse(raw));
    const supplied = request.headers
      .get("authorization")
      ?.match(/^Bearer ([A-Za-z0-9_-]{32,1024})$/)?.[1];
    if (!supplied) return transferFail("unauthenticated", 401);
    const secrets = list.map((x) => {
      const t = env[x.tokenEnv];
      if (!t || !/^[A-Za-z0-9_-]{32,1024}$/.test(t)) throw Error();
      return { ...x, token: t };
    });
    if (
      new Set(list.map((x) => x.ownerId)).size !== list.length ||
      new Set(secrets.map((x) => hash(x.token))).size !== list.length
    )
      throw Error();
    const found = secrets.find((x) =>
      timingSafeEqual(
        Buffer.from(hash(x.token), "hex"),
        Buffer.from(hash(supplied), "hex"),
      ),
    );
    if (!found) return transferFail("unauthenticated", 401);
    return found.ownerId;
  } catch (e) {
    if (e instanceof DomainError) throw e;
    return transferFail("native_transfer_configuration", 503);
  }
}
export function transferConnection(
  env: NodeJS.ProcessEnv,
  actor: Actor,
  id: string,
  ordinaryPeople = false,
) {
  try {
    if (
      !ordinaryPeople &&
      env.CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION !== "owner-v1"
    )
      throw Error();
    const connection = originConnections(env).find(
      (x) => x.ownerId === actor.ownerId && x.connectionId === id,
    );
    if (!connection) throw Error();
    if (ordinaryPeople) {
      const person = personTransferConnection(
        env,
        { connection, fingerprint: hash(originConnections(env)) },
        id,
      );
      return { connection, ...person };
    }
    const raw = env.CONTEXT_LAYER_NATIVE_TRANSFER_SOURCES;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const list = z
      .array(
        z.strictObject({
          connectionId: z.string().min(1).max(160),
          url: z.string().max(2048),
          tokenEnv: z.string().regex(/^PCL_NATIVE_TRANSFER_TOKEN_[A-Z0-9_]+$/),
        }),
      )
      .min(1)
      .max(16)
      .parse(JSON.parse(raw));
    if (new Set(list.map((x) => x.connectionId)).size !== list.length)
      throw Error();
    for (const x of list) {
      const u = new URL(x.url);
      if (
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        u.pathname !== "/api/portability/native-transfer-proof"
      )
        throw Error();
    }
    const source = list.find((x) => x.connectionId === id);
    if (!source) throw Error();
    const token = env[source.tokenEnv];
    if (!token || !/^[A-Za-z0-9_-]{32,1024}$/.test(token)) throw Error();
    return {
      connection,
      source,
      token,
      fingerprint: hash({
        connections: originConnections(env),
        sources: list,
        token: hash(token),
      }),
    };
  } catch {
    return transferFail("native_transfer_configuration", 503);
  }
}
export class NativeTransferProofService {
  constructor(
    private db: Database,
    private options: ActivationAuthorizationOptions & {
      env?: NodeJS.ProcessEnv;
      ordinaryPeople?: boolean;
    } = {},
  ) {}
  private async state(tx: Database, actor: Actor) {
    return hash([
      await activationState(tx, actor.ownerId),
      (
        await tx.query(
          "SELECT to_jsonb(g) AS row FROM pcl_portability_instance g WHERE id='instance'",
        )
      ).rows,
    ]);
  }
  async issue(actor: Actor, value: unknown, signal?: AbortSignal) {
    const query = (
        this.options.ordinaryPeople
          ? personTransferQuerySchema
          : nativeTransferQuerySchema
      ).parse(value),
      env = this.options.env ?? process.env,
      gate = nativeTransferAuthorization(actor, this.options, signal),
      clock = this.options.now ?? (() => new Date()),
      key = originSigner(env, actor.ownerId);
    if (query.sourceOwnerId !== actor.ownerId)
      transferFail("native_transfer_query", 400);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await this.state(tx, actor);
      const directoryConfig = this.options.ordinaryPeople
        ? personDirectoryConfiguration(
            env,
            personTransferQuerySchema.parse(query),
          )
        : null;
      const rows = (
        await tx.query<{ command: unknown }>(
          "SELECT command FROM pcl_native_transfer_freezes WHERE owner_id=$1 AND receipt->>'freezeId'=$2",
          [actor.ownerId, query.freezeId],
        )
      ).rows;
      if (rows.length !== 1) transferFail();
      const command = nativeTransferFreezeSchema.parse(rows[0].command);
      const status = await new NativeTransferFreezeService(tx, {
          ...this.options,
          reauthorize: async (d) => gate.auth(d),
        }).status(actor, command, signal),
        receipt = status.receipt;
      if (
        receipt.freezeId !== query.freezeId ||
        receipt.packageId !== query.packageId ||
        receipt.digest !== query.digest ||
        receipt.sourceInstance !== query.sourceInstance ||
        receipt.sourcePortabilityId !== query.sourcePortabilityId ||
        receipt.target.targetOwnerId !== query.targetOwnerId ||
        receipt.target.targetInstance !== query.targetInstance ||
        receipt.target.targetPortabilityId !== query.targetPortabilityId
      )
        transferFail("native_transfer_query");
      await new PortabilityService(tx, {
        now: clock,
      }).verifyFrozenNativeTransfer(
        actor,
        receipt,
        !this.options.ordinaryPeople,
      );
      const heads = (
        await tx.query<{ revision: number; revoked_packages: unknown }>(
          "SELECT revision,revoked_packages FROM pcl_portability_seal_heads WHERE owner_id=$1",
          [actor.ownerId],
        )
      ).rows;
      if (heads.length !== 1) transferFail();
      const issued = clock().getTime();
      if (issued < Date.parse(receipt.frozenAt))
        transferFail("native_transfer_clock_changed");
      const issuedAt = new Date(issued).toISOString(),
        expiresAt = new Date(
          Math.min(
            issued + 30000,
            directoryConfig
              ? Date.parse(directoryConfig.entry.expiresAt)
              : Infinity,
          ),
        ).toISOString();
      const negative = originRevocationsEnvelopeSchema.shape.payload.parse({
        policyVersion: "portable-origin-revocations-1",
        sourceInstance: receipt.sourceInstance,
        sourcePortabilityId: receipt.sourcePortabilityId,
        sourceOwnerId: actor.ownerId,
        revision: Number(heads[0].revision),
        issuedAt,
        expiresAt,
        revokedPackages:
          originRevocationsEnvelopeSchema.shape.payload.shape.revokedPackages
            .parse(heads[0].revoked_packages)
            .sort((a, b) =>
              a.packageId < b.packageId
                ? -1
                : a.packageId > b.packageId
                  ? 1
                  : 0,
            ),
      });
      if (
        negative.revokedPackages.some(
          (r) =>
            r.packageId === receipt.packageId || r.digest === receipt.digest,
        )
      )
        transferFail("portable_origin_revoked");
      const revocationsBase64 = transferEncode({
        payload: negative,
        signature: sign(
          null,
          originRevocationSigningBytes(negative),
          key,
        ).toString("base64url"),
      }).toString("base64");
      readOriginRevocations(revocationsBase64);
      const basePayload = {
        query,
        receipt,
        issuedAt,
        expiresAt,
        revision: negative.revision,
        revocationsBase64,
      };
      const payload = this.options.ordinaryPeople
        ? personTransferPayloadSchema.parse({
            ...basePayload,
            policyVersion: "native-person-transfer-proof-1",
            directory: await issuePersonDirectory(
              tx,
              actor,
              personTransferQuerySchema.parse(query),
              receipt,
              negative.revision,
              issuedAt,
              expiresAt,
              env,
            ),
          })
        : nativeTransferPayloadSchema.parse({
            ...basePayload,
            policyVersion: "native-transfer-current-proof-1",
          });
      // The combined independently signed directory and negative ledger share one wire budget.
      if (
        this.options.ordinaryPeople &&
        transferEncode({ payload, signature: "_".repeat(86) }).byteLength >
          262144
      )
        transferFail("native_person_transfer_proof_capacity", 413);
      const bytes = this.options.ordinaryPeople
        ? Buffer.from(`pcl-native-person-transfer-proof-1\n${hash(payload)}`)
        : transferSigningBytes(nativeTransferPayloadSchema.parse(payload));
      const originalBase64 = transferEncode({
        payload,
        signature: sign(null, bytes, key).toString("base64url"),
      }).toString("base64");
      if (!this.options.ordinaryPeople) readTransferProof(originalBase64);
      await gate.auth(tx);
      const final = await new NativeTransferFreezeService(tx, {
        ...this.options,
        reauthorize: async (d) => gate.auth(d),
      }).status(actor, command, signal);
      assertActivationState(hash(receipt), hash(final.receipt));
      await gate.auth(tx);
      assertActivationState(before, await this.state(tx, actor));
      gate.check();
      if (directoryConfig)
        assertActivationState(
          hash(directoryConfig),
          hash(
            personDirectoryConfiguration(
              env,
              personTransferQuerySchema.parse(query),
            ),
          ),
        );
      if (
        clock().getTime() >= Date.parse(expiresAt) ||
        hash(createPublicKey(key).export({ type: "spki", format: "pem" })) !==
          hash(
            createPublicKey(originSigner(env, actor.ownerId)).export({
              type: "spki",
              format: "pem",
            }),
          )
      )
        transferFail();
      return { originalBase64 };
    });
  }
}
export function checkedTransferProof(
  raw: string,
  query: z.infer<typeof nativeTransferQuerySchema>,
  publicKey: string,
  at: Date,
) {
  const e = readTransferProof(raw),
    p = e.payload;
  if (
    !verify(
      null,
      transferSigningBytes(p),
      publicKey,
      Buffer.from(e.signature, "base64url"),
    )
  )
    transferFail("native_transfer_proof_mismatch");
  validateTransferProof(p, query, publicKey, at);
  return e;
}
export function validateTransferProof(
  p: z.infer<typeof nativeTransferPayloadSchema>,
  query: z.infer<typeof nativeTransferQuerySchema>,
  publicKey: string,
  at: Date,
) {
  const n = readOriginRevocations(p.revocationsBase64),
    now = at.getTime();
  if (
    hash(p.query) !== hash(query) ||
    !verify(
      null,
      originRevocationSigningBytes(n.payload),
      publicKey,
      Buffer.from(n.signature, "base64url"),
    ) ||
    !Number.isFinite(now) ||
    Date.parse(p.issuedAt) > now ||
    Date.parse(p.receipt.frozenAt) > Date.parse(p.issuedAt) ||
    Date.parse(p.expiresAt) <= now ||
    Date.parse(p.expiresAt) - Date.parse(p.issuedAt) > 30000 ||
    Date.parse(p.expiresAt) <= Date.parse(p.issuedAt) ||
    n.payload.sourceOwnerId !== query.sourceOwnerId ||
    n.payload.sourceInstance !== query.sourceInstance ||
    n.payload.sourcePortabilityId !== query.sourcePortabilityId ||
    n.payload.revision !== p.revision ||
    n.payload.issuedAt !== p.issuedAt ||
    n.payload.expiresAt !== p.expiresAt ||
    p.receipt.freezeId !== query.freezeId ||
    p.receipt.packageId !== query.packageId ||
    p.receipt.digest !== query.digest ||
    p.receipt.sourceInstance !== query.sourceInstance ||
    p.receipt.sourcePortabilityId !== query.sourcePortabilityId ||
    p.receipt.target.ownerId !== query.sourceOwnerId ||
    p.receipt.target.targetOwnerId !== query.targetOwnerId ||
    p.receipt.target.targetInstance !== query.targetInstance ||
    p.receipt.target.targetPortabilityId !== query.targetPortabilityId ||
    p.receipt.frozenWriteEpoch !== p.receipt.originalWriteEpoch + 1
  )
    transferFail("native_transfer_proof_mismatch");
}
export const newTransferChallenge = () => randomBytes(32).toString("base64url");
export const requestTransferProof = requestPortableProof;
