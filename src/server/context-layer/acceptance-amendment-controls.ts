import {
  amendmentControlQuerySchema,
  type AmendmentControlQuery,
} from "../../shared/acceptance-amendment-query";
export {
  amendmentControlQuerySchema,
  type AmendmentControlQuery,
} from "../../shared/acceptance-amendment-query";
import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import {
  acceptanceAmendmentPayloadSchema,
  acceptanceAmendmentDigest as digest,
  type AcceptanceAmendmentPayload,
} from "./acceptance-amendment-material";
import { DomainError } from "../core";
const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const time = z.iso.datetime({ offset: true }).max(40);
const ref = z.strictObject({
  objectId: id,
  revision: z.number().int().positive().max(2147483647),
});
const role = z.enum(["obligation_holder_consent", "authorize_terms_change"]);
const pem = z
  .string()
  .min(40)
  .max(2048)
  .regex(
    /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/,
  );
const party = z.strictObject({
  role,
  principalId: id,
  keyId: id,
  member: ref,
  consentedAt: time,
});
const common = {
  query: amendmentControlQuerySchema,
  checkedAt: time,
  validUntil: time,
  revoked: z.boolean(),
};
export const amendmentAuthoritySchema = z.strictObject({
  policyVersion: z.literal("acceptance-amendment-authority-1"),
  ...common,
  revision: z.number().int().positive().max(2147483647),
  publicKey: pem,
  keyValidFrom: time,
  keyExpiresAt: time,
  bindings: z
    .array(party.extend({ publicKey: pem, validFrom: time, expiresAt: time }))
    .length(2)
    .refine((v) => new Set(v.map((p) => p.role)).size === 2),
});
export const amendmentLifecycleSchema = z.strictObject({
  policyVersion: z.literal("acceptance-amendment-lifecycle-1"),
  ...common,
  sequence: z.number().int().positive().max(2147483647),
});
export type AmendmentControlSnapshot =
  | z.infer<typeof amendmentAuthoritySchema>
  | z.infer<typeof amendmentLifecycleSchema>;
export type AmendmentControlPlane = "authority" | "lifecycle";
export const amendmentControlEnvelopeSchema = z.strictObject({
  payload: z.strictObject({
    policyVersion: z.literal("acceptance-amendment-control-1"),
    connectionId: id,
    issuerId: id,
    plane: z.enum(["authority", "lifecycle"]),
    query: amendmentControlQuerySchema,
    challenge: z.string().uuid(),
    issuedAt: time,
    expiresAt: time,
    data: z.unknown(),
  }),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type AmendmentControlEnvelope = z.infer<
  typeof amendmentControlEnvelopeSchema
>;
export function amendmentUnavailable(): never {
  throw new DomainError(
    503,
    "修订来源当前不可核验。",
    "acceptance_amendment_source_unavailable",
  );
}
export function amendmentPublicKey(value: string) {
  try {
    pem.parse(value);
    const key = createPublicKey(value);
    if (key.asymmetricKeyType !== "ed25519") return amendmentUnavailable();
    return key;
  } catch {
    return amendmentUnavailable();
  }
}
export function amendmentControlQuery(
  payload: AcceptanceAmendmentPayload,
): AmendmentControlQuery {
  const p = acceptanceAmendmentPayloadSchema.parse(payload);
  return amendmentControlQuerySchema.parse({
    ownerId: p.ownerId,
    datasetId: p.datasetId,
    issuerId: p.issuerId,
    scope: p.scope,
    future: p.future,
    successor: p.successor,
    amendmentId: p.amendmentId,
    keyId: p.keyId,
    payloadDigest: digest(p),
    originalEffectDigest: digest(p.originalEffect),
    changesDigest: digest(p.changes),
    proposedBusinessDigest: digest(p.proposedBusiness),
    effectiveAt: p.effectiveAt,
    issuedAt: p.issuedAt,
    parties: [...p.parties].sort((a, b) =>
      a.role < b.role ? -1 : a.role > b.role ? 1 : 0,
    ),
  });
}
/** Independent stable namespace: no receipt, dataset, key, revision, parties or terms reset. */
export function amendmentControlKey(query: AmendmentControlQuery) {
  const q = amendmentControlQuerySchema.parse(query);
  return digest({
    policyVersion: "acceptance-amendment-control-key-1",
    scope: q.scope,
    futureId: q.future.objectId,
  });
}
export function amendmentControlContent(snapshot: AmendmentControlSnapshot) {
  return digest({ ...snapshot, checkedAt: null, validUntil: null });
}
export function amendmentControlVersion(snapshot: AmendmentControlSnapshot) {
  return "revision" in snapshot ? snapshot.revision : snapshot.sequence;
}
export function amendmentControlSigningBytes(
  payload: AmendmentControlEnvelope["payload"],
) {
  return Buffer.from(
    `pcl-acceptance-amendment-control-1\n${digest(payload)}`,
    "utf8",
  );
}
function canonical(value: unknown, depth = 0): unknown {
  if (depth > 32) return amendmentUnavailable();
  if (Array.isArray(value)) return value.map((v) => canonical(v, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v, depth + 1)]),
    );
  return value;
}
export function encodeAmendmentControlEnvelope(
  value: AmendmentControlEnvelope,
) {
  const raw = Buffer.from(
    JSON.stringify(canonical(amendmentControlEnvelopeSchema.parse(value))),
    "utf8",
  );
  if (raw.length > 65536) return amendmentUnavailable();
  return raw;
}
export function readAmendmentControlEnvelope(
  raw: Uint8Array,
): AmendmentControlEnvelope {
  try {
    if (
      !raw.length ||
      raw.length > 65536 ||
      (raw[0] === 239 && raw[1] === 187 && raw[2] === 191)
    )
      return amendmentUnavailable();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw),
      value: unknown = JSON.parse(text);
    if (JSON.stringify(canonical(value)) !== text)
      return amendmentUnavailable();
    return amendmentControlEnvelopeSchema.parse(value);
  } catch {
    return amendmentUnavailable();
  }
}
export function amendmentSnapshot(
  plane: AmendmentControlPlane,
  value: unknown,
): AmendmentControlSnapshot {
  const parsed = (
    plane === "authority" ? amendmentAuthoritySchema : amendmentLifecycleSchema
  ).safeParse(value);
  if (!parsed.success) return amendmentUnavailable();
  return parsed.data;
}
/** Root signature and its precise claims only. This does not verify Memory/Context or material signatures. */
export function verifyAmendmentControl(
  raw: Uint8Array,
  request: Pick<
    AmendmentControlEnvelope["payload"],
    "connectionId" | "issuerId" | "plane" | "query" | "challenge"
  >,
  publicKey: string,
  now: Date,
) {
  const e = readAmendmentControlEnvelope(raw),
    p = e.payload,
    at = now.getTime(),
    start = Date.parse(p.issuedAt),
    end = Date.parse(p.expiresAt);
  if (
    !Number.isFinite(at) ||
    start > at ||
    end <= at ||
    end <= start ||
    end - start > 30000 ||
    p.connectionId !== request.connectionId ||
    p.issuerId !== request.issuerId ||
    p.plane !== request.plane ||
    p.challenge !== request.challenge ||
    digest(p.query) !== digest(request.query)
  )
    return amendmentUnavailable();
  const signature = Buffer.from(e.signature, "base64url");
  if (
    signature.length !== 64 ||
    signature.toString("base64url") !== e.signature ||
    !verify(
      null,
      amendmentControlSigningBytes(p),
      amendmentPublicKey(publicKey),
      signature,
    )
  )
    return amendmentUnavailable();
  const snapshot = amendmentSnapshot(request.plane, p.data);
  if (
    digest(snapshot.query) !== digest(request.query) ||
    snapshot.checkedAt !== p.issuedAt ||
    snapshot.validUntil !== p.expiresAt
  )
    return amendmentUnavailable();
  if (!snapshot.revoked && "bindings" in snapshot) {
    amendmentPublicKey(snapshot.publicKey);
    if (
      Date.parse(snapshot.keyValidFrom) > Date.parse(request.query.issuedAt) ||
      Date.parse(snapshot.keyValidFrom) > at ||
      Date.parse(snapshot.keyExpiresAt) <= at ||
      Date.parse(snapshot.keyExpiresAt) <= Date.parse(request.query.issuedAt)
    )
      return amendmentUnavailable();
    const keyBindings = new Map<string, string>();
    for (const binding of snapshot.bindings) {
      const identity = digest({
        principalId: binding.principalId,
        keyId: binding.keyId,
        member: binding.member,
      });
      if (
        keyBindings.has(identity) &&
        keyBindings.get(identity) !== binding.publicKey
      )
        return amendmentUnavailable();
      keyBindings.set(identity, binding.publicKey);
    }
    for (const expected of request.query.parties) {
      const binding = snapshot.bindings.find((b) => b.role === expected.role);
      if (
        !binding ||
        digest({
          role: binding.role,
          principalId: binding.principalId,
          keyId: binding.keyId,
          member: binding.member,
          consentedAt: binding.consentedAt,
        }) !== digest(expected) ||
        Date.parse(binding.validFrom) > Date.parse(expected.consentedAt) ||
        Date.parse(binding.validFrom) > at ||
        Date.parse(binding.expiresAt) <= at ||
        Date.parse(binding.expiresAt) <= Date.parse(expected.consentedAt)
      )
        return amendmentUnavailable();
      amendmentPublicKey(binding.publicKey);
    }
  }
  return { snapshot, envelope: e, validUntil: p.expiresAt };
}
