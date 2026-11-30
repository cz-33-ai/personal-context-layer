import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type {
  MemoryRecord,
  MemoryRef,
  PublishedContext,
} from "../../shared/context-layer";
import type { AcceptanceSupportOriginal } from "../../shared/acceptance-support";
import {
  acceptanceCorrectionReviewSchema,
  type AcceptanceCorrectionReview,
} from "../../shared/acceptance-correction";
import { DomainError } from "../core";
import { hash } from "./common";
import {
  acceptanceEventSource,
  exactAcceptedObligation,
} from "./acceptance-effect";
import { checkCorrectionChanges } from "./acceptance-correction";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";

const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const ref = z.strictObject({
  objectId: id,
  revision: z.number().int().positive().max(2147483647),
});
const time = z.iso.datetime({ offset: true }).max(40);
const signature = z.string().regex(/^[A-Za-z0-9_-]{86}$/);
const publicKey = z
  .string()
  .min(40)
  .max(2048)
  .regex(
    /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/,
  );
const role = z.enum(["obligation_holder_consent", "authorize_terms_change"]);
const party = z.strictObject({ role, principalId: id, keyId: id, member: ref });
export type AmendmentParty = z.infer<typeof party>;
const changes = acceptanceCorrectionReviewSchema.shape.changes.refine(
  (v) =>
    v.length <= 3 &&
    v.every((c) =>
      ["dueAt", "deliverable", "completionCriterion"].includes(c.field),
    ),
);
export const acceptanceAmendmentPayloadSchema = z.strictObject({
  policyVersion: z.literal("acceptance-terms-amendment-evidence-1"),
  effect: z.literal("amend_same_holder_terms"),
  amendmentId: id,
  issuerId: id,
  keyId: id,
  ownerId: id,
  datasetId: id,
  scope: z
    .string()
    .min(1)
    .max(160)
    .regex(/^(personal|work|project:[^\s]+)$/),
  future: ref,
  successor: ref,
  originalEffect: z.json(),
  changes,
  proposedBusiness: z.json(),
  effectiveAt: time,
  issuedAt: time,
  expiresAt: time,
  parties: z
    .array(party.extend({ consentedAt: time }))
    .length(2)
    .refine((v) => new Set(v.map((p) => p.role)).size === 2),
});
export type AcceptanceAmendmentPayload = z.infer<
  typeof acceptanceAmendmentPayloadSchema
>;
const envelope = z.strictObject({
  payload: acceptanceAmendmentPayloadSchema,
  signature,
  consentSignatures: z
    .array(party.extend({ signature }))
    .length(2)
    .refine((v) => new Set(v.map((p) => p.role)).size === 2),
});
export type AcceptanceAmendmentEnvelope = z.infer<typeof envelope>;
const verificationKeys = z.strictObject({
  policyVersion: z.literal("acceptance-amendment-verification-keys-1"),
  issuerId: id,
  keyId: id,
  publicKey,
  parties: z
    .array(
      z.strictObject({ principalId: id, keyId: id, member: ref, publicKey }),
    )
    .min(1)
    .max(2),
});
export type AmendmentVerificationKeys = z.infer<typeof verificationKeys>;
/** Independently loaded server data only. No HTTP, package, preview or Q is a substitute. */
export interface AcceptanceAmendmentContext {
  ownerId: string;
  datasetId: string;
  original: AcceptanceSupportOriginal;
  context: Pick<
    PublishedContext,
    | "scope"
    | "contextId"
    | "freshnessToken"
    | "queryComplete"
    | "selectedRefs"
    | "asOf"
    | "expiresAt"
    | "freshness"
  >;
  changes: AcceptanceCorrectionReview["changes"];
  effectiveAt: string;
  holderKeyId: string;
  authorizer: { principalId: string; keyId: string; record: MemoryRecord };
}
const invalid = (code: string): never => {
  throw new DomainError(
    400,
    "修订材料的完整绑定、签名或时点不符合要求。",
    code,
  );
};
/** Protocol-specific UTF-16 key ordering. This is not a claim to implement RFC 8785. */
function canonical(value: unknown, depth = 0): unknown {
  if (depth > 32) return invalid("acceptance_amendment_limit");
  if (Array.isArray(value)) return value.map((v) => canonical(v, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v, depth + 1)]),
    );
  return value;
}
export function acceptanceAmendmentDigest(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)), "utf8")
    .digest("hex");
}
const json = (value: unknown) =>
  z.json().parse(JSON.parse(JSON.stringify(canonical(value))));
const snapshot = (record: MemoryRecord) => {
  const {
    dependenciesValid: _valid,
    superseded: _retired,
    ...persisted
  } = record;
  void _valid;
  void _retired;
  return json(persisted);
};
const recordRef = (record: MemoryRecord): MemoryRef => ({
  objectId: record.id,
  revision: record.revision,
});
const same = (a: unknown, b: unknown) =>
  acceptanceAmendmentDigest(a) === acceptanceAmendmentDigest(b);
const partyIdentity = (p: AmendmentParty) =>
  party.parse({
    role: p.role,
    principalId: p.principalId,
    keyId: p.keyId,
    member: p.member,
  });
const identities = (v: AmendmentParty[]) =>
  v
    .map(partyIdentity)
    .sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0));

/** Full transcript construction only; does not authenticate Context, roles or lifecycle. */
export function buildAcceptanceAmendmentBinding(
  input: AcceptanceAmendmentContext,
  now: Date,
) {
  const o = input.original.comparison,
    source = acceptanceEventSource(o.event),
    at = now.getTime();
  if (
    !Number.isFinite(at) ||
    input.original.policyVersion !== "acceptance-support-original-1" ||
    input.original.purpose !== "historical_effect_comparison_only" ||
    input.original.permission !== "none" ||
    input.original.canApply !== false ||
    input.original.qualificationRegistered !== false ||
    !source ||
    !exactAcceptedObligation(o.future, o.original, o.event) ||
    o.future.revision !== 1 ||
    o.original.superseded ||
    o.future.superseded ||
    o.event.superseded ||
    !o.original.dependenciesValid ||
    o.original.payload.kind !== "future_item" ||
    !o.original.payload.terms?.responsible.entity ||
    o.future.payload.kind !== "future_item" ||
    !o.future.payload.terms
  )
    return invalid("acceptance_amendment_origin");
  id.parse(input.ownerId);
  id.parse(input.datasetId);
  time.parse(input.effectiveAt);
  const current = [
    o.original,
    o.member,
    o.originalResponsible,
    o.differentDecision,
    input.authorizer.record,
  ];
  if (
    input.context.scope !== o.original.scope ||
    input.context.scope !== o.input.scope ||
    input.context.freshness !== "current" ||
    !input.context.queryComplete ||
    input.context.contextId !== o.input.context.contextId ||
    input.context.freshnessToken !== o.input.context.freshnessToken ||
    !Number.isFinite(Date.parse(input.context.asOf)) ||
    Date.parse(input.context.asOf) > at ||
    Date.parse(input.context.expiresAt) <= at ||
    !Number.isFinite(Date.parse(input.context.expiresAt)) ||
    !same(o.input.target, recordRef(o.original)) ||
    !same(o.input.member, recordRef(o.member)) ||
    current.some(
      (r) =>
        r.scope !== o.original.scope ||
        r.superseded ||
        !r.dependenciesValid ||
        !input.context.selectedRefs.some((ref) => same(ref, recordRef(r))),
    )
  )
    return invalid("acceptance_amendment_context");
  for (const person of [
    o.member,
    o.originalResponsible,
    input.authorizer.record,
  ])
    if (
      person.payload.kind !== "entity" ||
      person.payload.entityType !== "person"
    )
      return invalid("acceptance_amendment_person");
  const different = o.differentDecision.payload;
  if (
    !same(recordRef(o.member), source.member) ||
    !same(recordRef(o.originalResponsible), {
      objectId: o.original.payload.terms.responsible.entity.objectId,
      revision: o.original.payload.terms.responsible.entity.revision,
    }) ||
    !same(recordRef(o.differentDecision), source.differentDecision) ||
    different.kind !== "identity_decision" ||
    different.relation !== "different_from" ||
    different.status !== "active" ||
    different.members.length !== 2 ||
    !different.members.some((r) => same(r, recordRef(o.member))) ||
    !different.members.some((r) => same(r, recordRef(o.originalResponsible)))
  )
    return invalid("acceptance_amendment_person");
  const raw = Buffer.from(o.originalBase64, "base64");
  if (
    !raw.length ||
    raw.length > 16384 ||
    raw.toString("base64") !== o.originalBase64 ||
    createHash("sha256").update(raw).digest("hex") !== source.originalDigest ||
    o.originalDigest !== source.originalDigest ||
    o.sourceId !== source.sourceId
  )
    return invalid("acceptance_amendment_origin");
  const oldReceipt = readHandoverBusinessReceipt(raw).receipt.payload;
  if (
    oldReceipt.ownerId !== input.ownerId ||
    oldReceipt.scope !== o.original.scope ||
    oldReceipt.issuerId !== source.issuerId ||
    hash(oldReceipt) !== source.payloadDigest ||
    !same(oldReceipt.target, source.target) ||
    !same(oldReceipt.member, source.member) ||
    oldReceipt.termsHash !== source.termsHash ||
    oldReceipt.originalResponsibleHash !== source.originalResponsibleHash ||
    oldReceipt.effectiveAt !== source.effectiveAt ||
    oldReceipt.acceptance?.principalId !== source.principalId ||
    oldReceipt.acceptance.acceptedAt !== source.acceptedAt ||
    !o.sources.length
  )
    return invalid("acceptance_amendment_origin");
  if (
    (input.authorizer.principalId === source.principalId) !==
    same(recordRef(input.authorizer.record), source.member)
  )
    return invalid("acceptance_amendment_person");
  const diffs = changes.parse(input.changes);
  checkCorrectionChanges(o.future, diffs);
  if (Date.parse(input.effectiveAt) < Date.parse(source.effectiveAt))
    return invalid("acceptance_amendment_time");
  const business = {
    subject: o.future.payload.subject,
    value: o.future.payload.value,
    dueAt: o.future.payload.dueAt,
    terms: structuredClone(o.future.payload.terms),
  };
  for (const c of diffs) {
    if (c.field === "dueAt") {
      business.dueAt = c.proposed;
      business.terms.time = null;
    } else if (c.field === "deliverable" || c.field === "completionCriterion")
      business.terms[c.field] = c.proposed;
  }
  const requiredParties: AmendmentParty[] = identities([
    {
      role: "obligation_holder_consent",
      principalId: source.principalId,
      keyId: input.holderKeyId,
      member: recordRef(o.member),
    },
    {
      role: "authorize_terms_change",
      principalId: input.authorizer.principalId,
      keyId: input.authorizer.keyId,
      member: recordRef(input.authorizer.record),
    },
  ]);
  const result = {
    ownerId: input.ownerId,
    datasetId: input.datasetId,
    scope: o.original.scope,
    issuerId: source.issuerId,
    future: recordRef(o.future),
    successor: { objectId: o.future.id, revision: o.future.revision + 1 },
    originalEffect: json({
      original: snapshot(o.original),
      event: snapshot(o.event),
      future: snapshot(o.future),
      member: snapshot(o.member),
      originalResponsible: snapshot(o.originalResponsible),
      differentDecision: snapshot(o.differentDecision),
      authorizer: snapshot(input.authorizer.record),
      originalBase64: o.originalBase64,
      originalDigest: o.originalDigest,
      sourceId: o.sourceId,
      sources: o.sources,
    }),
    changes: structuredClone(diffs),
    proposedBusiness: json(business),
    requiredParties,
    effectiveAt: input.effectiveAt,
  };
  if (Buffer.byteLength(JSON.stringify(canonical(result)), "utf8") > 262144)
    return invalid("acceptance_amendment_limit");
  return result;
}
export function acceptanceAmendmentSigningBytes(
  payload: AcceptanceAmendmentPayload,
): Buffer {
  return Buffer.from(
    `pcl-acceptance-terms-amendment-evidence-1\n${acceptanceAmendmentDigest(payload)}`,
    "utf8",
  );
}
export function acceptanceAmendmentConsentSigningBytes(
  payload: AcceptanceAmendmentPayload,
  approval: AcceptanceAmendmentPayload["parties"][number],
): Buffer {
  return Buffer.from(
    `pcl-acceptance-terms-amendment-consent-1\n${acceptanceAmendmentDigest(payload)}\n${acceptanceAmendmentDigest(approval)}`,
    "utf8",
  );
}
/** Fixed canonical wire encoding rejects duplicate keys and ambiguous JSON representations. */
export function encodeAcceptanceAmendmentMaterial(
  input: AcceptanceAmendmentEnvelope,
): Uint8Array {
  canonical(input);
  const value = envelope.parse(input),
    raw = Buffer.from(JSON.stringify(canonical(value)), "utf8");
  if (raw.byteLength > 262144) return invalid("acceptance_amendment_limit");
  return new Uint8Array(raw);
}
function verifySignature(pem: string, bytes: Uint8Array, encoded: string) {
  try {
    publicKey.parse(pem);
    signature.parse(encoded);
    const key = createPublicKey(pem),
      sig = Buffer.from(encoded, "base64url");
    if (
      key.asymmetricKeyType !== "ed25519" ||
      sig.length !== 64 ||
      sig.toString("base64url") !== encoded ||
      !verify(null, bytes, key, sig)
    )
      return invalid("acceptance_amendment_signature");
  } catch {
    return invalid("acceptance_amendment_signature");
  }
}
/** Bounded wire locator only; reading a payload does not authenticate it. */
export function readAcceptanceAmendmentMaterial(
  raw: Uint8Array,
): AcceptanceAmendmentEnvelope {
  if (
    !(raw instanceof Uint8Array) ||
    raw.byteLength < 1 ||
    raw.byteLength > 262144
  )
    return invalid("acceptance_amendment_limit");
  const original = new Uint8Array(raw);
  let receipt: AcceptanceAmendmentEnvelope;
  try {
    if (original[0] === 239 && original[1] === 187 && original[2] === 191)
      return invalid("acceptance_amendment_format");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(original),
      parsed: unknown = JSON.parse(text);
    if (JSON.stringify(canonical(parsed)) !== text)
      return invalid("acceptance_amendment_format");
    receipt = envelope.parse(parsed);
  } catch {
    return invalid("acceptance_amendment_format");
  }
  return receipt;
}
/** Exact local transcript comparison only, shared by preflight and full signature verification. */
export function checkAcceptanceAmendmentBinding(
  payload: AcceptanceAmendmentPayload,
  input: AcceptanceAmendmentContext,
  now: Date,
) {
  const p = acceptanceAmendmentPayloadSchema.parse(payload),
    binding = buildAcceptanceAmendmentBinding(input, now);
  const { requiredParties, ...expected } = binding;
  const {
    policyVersion: _policy,
    effect: _effect,
    amendmentId: _amendment,
    keyId: _key,
    issuedAt: _issued,
    expiresAt: _expires,
    parties,
    ...claimed
  } = p;
  void _policy;
  void _effect;
  void _amendment;
  void _key;
  void _issued;
  void _expires;
  if (!same(claimed, expected) || !same(identities(parties), requiredParties))
    return invalid("acceptance_amendment_binding");
  return binding;
}
/** Signature/material checks only. Current root, account association and roles remain unchecked. */
export function prepareAcceptanceAmendmentMaterial(
  raw: Uint8Array,
  input: AcceptanceAmendmentContext,
  keys: AmendmentVerificationKeys,
  now: Date,
) {
  const original = new Uint8Array(raw),
    receipt = readAcceptanceAmendmentMaterial(raw);
  const source = verificationKeys.parse(keys),
    binding = checkAcceptanceAmendmentBinding(receipt.payload, input, now),
    p = receipt.payload,
    at = now.getTime();
  if (p.issuerId !== source.issuerId || p.keyId !== source.keyId)
    return invalid("acceptance_amendment_binding");
  const issued = Date.parse(p.issuedAt),
    expires = Date.parse(p.expiresAt),
    effective = Date.parse(p.effectiveAt);
  if (
    issued > at ||
    issued >= expires ||
    expires <= at ||
    expires - issued > 86400000 ||
    p.parties.some(
      (party) =>
        Date.parse(party.consentedAt) > issued ||
        Date.parse(party.consentedAt) > effective,
    )
  )
    return invalid("acceptance_amendment_time");
  verifySignature(
    source.publicKey,
    acceptanceAmendmentSigningBytes(p),
    receipt.signature,
  );
  const expectedKeys = new Set(
    binding.requiredParties.map((p) =>
      hash({ principalId: p.principalId, keyId: p.keyId, member: p.member }),
    ),
  );
  const keyIdentities = source.parties.map((p) =>
    hash({ principalId: p.principalId, keyId: p.keyId, member: p.member }),
  );
  if (
    new Set(keyIdentities).size !== keyIdentities.length ||
    source.parties.length !== expectedKeys.size ||
    keyIdentities.some((key) => !expectedKeys.has(key)) ||
    !same(identities(receipt.consentSignatures), binding.requiredParties)
  )
    return invalid("acceptance_amendment_party");
  for (const approval of p.parties) {
    const proof = receipt.consentSignatures.find((p) =>
        same(partyIdentity(p), partyIdentity(approval)),
      ),
      key = source.parties.find(
        (p) =>
          p.principalId === approval.principalId &&
          p.keyId === approval.keyId &&
          same(p.member, approval.member),
      );
    if (!proof || !key) return invalid("acceptance_amendment_party");
    verifySignature(
      key.publicKey,
      acceptanceAmendmentConsentSigningBytes(p, approval),
      proof.signature,
    );
  }
  return {
    policyVersion: "acceptance-amendment-material-1" as const,
    purpose: "source_material_only" as const,
    permission: "none" as const,
    canApply: false as const,
    sourceAuthentication: "not_checked" as const,
    partyBindingAuthentication: "not_checked" as const,
    roleAuthorization: "not_checked" as const,
    lifecycle: "not_checked" as const,
    currentContextAuthentication: "not_checked" as const,
    currentDependencyAuthentication: "not_checked" as const,
    qualificationRegistered: false as const,
    effectWriteImplemented: false as const,
    currentTermsInstalled: false as const,
    realObligation: "unchanged" as const,
    effectiveTime:
      effective <= at ? ("reached" as const) : ("pending" as const),
    original,
    originalDigest: createHash("sha256").update(original).digest("hex"),
    payloadDigest: acceptanceAmendmentDigest(p),
    receipt,
  };
}
