import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type { MemoryRef } from "../../shared/context-layer";
import { DomainError } from "../core";
import { hash } from "./common";

const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true }),
  ref = z.strictObject({
    objectId: id,
    revision: z.number().int().positive().max(2147483647),
  });
const anchor = z.strictObject({
  sourceId: id,
  revision: z.number().int().positive().max(2147483647),
  digest,
  statement: z
    .string()
    .min(1)
    .max(1000)
    .refine((v) => !!v.trim()),
});
export const handoverBusinessPayloadSchema = z
  .strictObject({
    policyVersion: z.literal("handover-business-evidence-1"),
    receiptId: id,
    issuerId: id,
    keyId: id,
    ownerId: id,
    scope: z
      .string()
      .min(1)
      .max(160)
      .regex(/^(personal|work|project:[^\s]+)$/),
    target: ref,
    termsHash: digest,
    originalResponsibleHash: digest,
    member: ref,
    effectiveAt: time,
    issuedAt: time,
    expiresAt: time,
    acceptance: z
      .strictObject({
        effect: z.literal("accept_new_obligation"),
        principalId: id,
        acceptedAt: time,
      })
      .optional(),
    originalRelease: z
      .strictObject({
        effect: z.literal("release_original_obligation"),
        principalId: id,
        criterion: z
          .string()
          .min(1)
          .max(1000)
          .refine((v) => !!v.trim()),
        criterionHash: digest,
        condition: z.literal("condition_satisfied"),
        satisfiedAt: time,
        evidence: z
          .array(anchor)
          .min(1)
          .max(8)
          .refine((values) => {
            // A source revision cannot become two independent anchors by changing its digest.
            const keys = values.map((v) => `${v.sourceId}:${v.revision}`);
            return new Set(keys).size === keys.length;
          }),
      })
      .optional(),
  })
  .refine((value) => !!(value.acceptance || value.originalRelease));
const envelopeSchema = z.strictObject({
  payload: handoverBusinessPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type HandoverBusinessPayload = z.infer<
  typeof handoverBusinessPayloadSchema
>;

/** These values must come from current server data, never from an uploaded package. */
export interface HandoverBusinessBinding {
  ownerId: string;
  scope: string;
  target: MemoryRef;
  termsHash: string;
  originalResponsibleHash: string;
  member: MemoryRef;
  effectiveAt: string;
  releaseCriterion: string | null;
}
export function handoverReleaseCriterionHash(criterion: string): string {
  return hash({ policy: "handover-release-criterion-1", criterion });
}
export function handoverOriginalResponsibleHash(responsible: unknown): string {
  return hash({ policy: "handover-original-responsible-1", responsible });
}
export function handoverBusinessSigningBytes(
  payload: HandoverBusinessPayload,
): Buffer {
  return Buffer.from(
    `pcl-handover-business-evidence-1\n${hash(payload)}`,
    "utf8",
  );
}
function invalid(code: string): never {
  throw new DomainError(400, "业务证据格式、签名或当前绑定不符合要求。", code);
}

/** Decode only; no signature, role, lifecycle or trust decision. */
export function readHandoverBusinessReceipt(raw: Uint8Array) {
  if (
    !(raw instanceof Uint8Array) ||
    raw.byteLength < 1 ||
    raw.byteLength > 16384
  )
    invalid("handover_business_material_invalid");
  // Own the bytes: later caller mutation must not change the archived original.
  const original = new Uint8Array(raw);
  let receipt: z.infer<typeof envelopeSchema>;
  try {
    receipt = envelopeSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(original)),
    );
  } catch {
    invalid("handover_business_material_invalid");
  }
  return { original, receipt };
}

/** Complete source material only. Signature validity is not current business authority. */
export function prepareHandoverBusinessMaterial(
  raw: Uint8Array,
  binding: HandoverBusinessBinding,
  source: { issuerId: string; keyId: string; publicKey: string },
  now: Date,
) {
  const { original, receipt } = readHandoverBusinessReceipt(raw);
  const p = receipt.payload,
    at = now.getTime(),
    issued = Date.parse(p.issuedAt),
    expires = Date.parse(p.expiresAt);
  if (
    !Number.isFinite(at) ||
    issued > at ||
    issued >= expires ||
    expires <= at ||
    expires - issued > 86400000 ||
    (p.acceptance && Date.parse(p.acceptance.acceptedAt) > issued) ||
    (p.originalRelease && Date.parse(p.originalRelease.satisfiedAt) > issued)
  )
    invalid("handover_business_material_time");
  if (
    p.ownerId !== binding.ownerId ||
    p.scope !== binding.scope ||
    hash(p.target) !== hash(binding.target) ||
    p.termsHash !== binding.termsHash ||
    p.originalResponsibleHash !== binding.originalResponsibleHash ||
    hash(p.member) !== hash(binding.member) ||
    p.effectiveAt !== binding.effectiveAt ||
    p.issuerId !== source.issuerId ||
    p.keyId !== source.keyId ||
    (p.originalRelease &&
      (binding.releaseCriterion === null ||
        p.originalRelease.criterion !== binding.releaseCriterion ||
        p.originalRelease.criterionHash !==
          handoverReleaseCriterionHash(binding.releaseCriterion)))
  )
    invalid("handover_business_material_binding");
  try {
    if (
      !/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/.test(
        source.publicKey,
      ) ||
      source.publicKey.length > 2048
    )
      invalid("handover_business_material_signature");
    const key = createPublicKey(source.publicKey),
      signature = Buffer.from(receipt.signature, "base64url");
    if (
      key.asymmetricKeyType !== "ed25519" ||
      signature.byteLength !== 64 ||
      signature.toString("base64url") !== receipt.signature ||
      !verify(null, handoverBusinessSigningBytes(p), key, signature)
    )
      invalid("handover_business_material_signature");
  } catch {
    invalid("handover_business_material_signature");
  }
  return {
    policyVersion: "handover-business-material-1" as const,
    purpose: "source_material_only" as const,
    permission: "none" as const,
    canApply: false as const,
    roleAuthorization: "not_checked" as const,
    lifecycle: "not_checked" as const,
    effectiveTime:
      Date.parse(p.effectiveAt) <= at
        ? ("reached" as const)
        : ("pending" as const),
    original,
    originalDigest: createHash("sha256").update(original).digest("hex"),
    payloadDigest: hash(p),
    receipt,
  };
}
