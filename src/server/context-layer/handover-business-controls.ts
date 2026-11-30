import { z } from "zod";
import { hash } from "./common";
import {
  prepareHandoverBusinessMaterial,
  handoverReleaseCriterionHash,
  type HandoverBusinessBinding,
} from "./handover-business-evidence";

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
export const businessAuthorityQuerySchema = z.strictObject({
  ownerId: id,
  issuerId: id,
  keyId: id,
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
  releaseCriterionHash: digest.nullable(),
});
export const businessLifecycleQuerySchema = z.strictObject({
  ownerId: id,
  issuerId: id,
  receiptId: id,
  payloadDigest: digest,
});
export const businessAuthoritySchema = businessAuthorityQuerySchema.extend({
  policyVersion: z.literal("handover-business-authority-1"),
  publicKey: z
    .string()
    .min(40)
    .max(2048)
    .regex(
      /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/,
    ),
  revision: z.number().int().positive().max(2147483647),
  validFrom: time,
  expiresAt: time,
  revoked: z.boolean(),
  bindings: z
    .array(
      z.discriminatedUnion("role", [
        z.strictObject({
          role: z.literal("accept_new_obligation"),
          principalId: id,
          member: ref,
        }),
        z.strictObject({
          role: z.literal("release_original_obligation"),
          principalId: id,
          originalResponsibleHash: digest,
          criterionHash: digest,
        }),
      ]),
    )
    .min(1)
    .max(32),
});
export const businessLifecycleSchema = z.strictObject({
  policyVersion: z.literal("handover-business-lifecycle-1"),
  ownerId: id,
  issuerId: id,
  receiptId: id,
  payloadDigest: digest,
  sequence: z.number().int().positive().max(2147483647),
  checkedAt: time,
  validUntil: time,
  revoked: z.boolean(),
});
export interface HandoverBusinessProvider {
  authority(
    query: z.infer<typeof businessAuthorityQuerySchema>,
    signal: AbortSignal,
  ): Promise<unknown>;
  lifecycle(
    query: z.infer<typeof businessLifecycleQuerySchema>,
    signal: AbortSignal,
  ): Promise<unknown>;
}
/** Stable namespace: changed terms or digest must not reset a control version floor. */
export function businessControlKey(query: {
  keyId?: string;
  scope?: string;
  target?: unknown;
  receiptId?: string;
}) {
  return hash({
    policy: "handover-business-control-key-1",
    key: hash(
      query.keyId !== undefined
        ? { keyId: query.keyId, scope: query.scope, target: query.target }
        : { receiptId: query.receiptId },
    ),
  });
}
/** Pure claim comparison. Its callers must separately authenticate and reread controls. */
export function checkHandoverBusinessControlClaims(
  raw: Uint8Array,
  binding: HandoverBusinessBinding,
  authority: unknown,
  lifecycle: unknown,
  now: Date,
) {
  const a = businessAuthoritySchema.safeParse(authority),
    l = businessLifecycleSchema.safeParse(lifecycle);
  const reject = (
    reason:
      | "invalid_controls"
      | "material_invalid"
      | "binding_mismatch"
      | "role_mismatch"
      | "lifecycle_mismatch",
  ) => ({
    policyVersion: "handover-business-claims-check-1" as const,
    status: "blocked" as const,
    permission: "none" as const,
    canApply: false as const,
    sourceAuthentication: "not_checked" as const,
    reason,
  });
  if (!a.success || !l.success || !Number.isFinite(now.getTime()))
    return reject("invalid_controls");
  const auth = a.data,
    life = l.data,
    at = now.getTime();
  if (
    auth.revoked ||
    Date.parse(auth.validFrom) > at ||
    Date.parse(auth.expiresAt) <= at
  )
    return reject("invalid_controls");
  let material: ReturnType<typeof prepareHandoverBusinessMaterial>;
  try {
    material = prepareHandoverBusinessMaterial(raw, binding, auth, now);
  } catch {
    return reject("material_invalid");
  }
  const p = material.receipt.payload;
  const expected = {
    ownerId: binding.ownerId,
    issuerId: p.issuerId,
    keyId: p.keyId,
    scope: binding.scope,
    target: binding.target,
    termsHash: binding.termsHash,
    originalResponsibleHash: binding.originalResponsibleHash,
    member: binding.member,
    effectiveAt: binding.effectiveAt,
    releaseCriterionHash:
      binding.releaseCriterion === null
        ? null
        : handoverReleaseCriterionHash(binding.releaseCriterion),
  };
  if (
    hash(
      Object.fromEntries(
        Object.keys(expected).map((key) => [key, Reflect.get(auth, key)]),
      ),
    ) !== hash(expected)
  )
    return reject("binding_mismatch");
  if (
    life.revoked ||
    life.ownerId !== p.ownerId ||
    life.issuerId !== p.issuerId ||
    life.receiptId !== p.receiptId ||
    life.payloadDigest !== material.payloadDigest ||
    Date.parse(life.checkedAt) > at ||
    at - Date.parse(life.checkedAt) > 30000 ||
    Date.parse(life.validUntil) <= at ||
    Date.parse(life.validUntil) <= Date.parse(life.checkedAt) ||
    Date.parse(life.validUntil) - Date.parse(life.checkedAt) > 30000
  )
    return reject("lifecycle_mismatch");
  if (
    (p.acceptance &&
      !auth.bindings.some(
        (b) =>
          b.role === "accept_new_obligation" &&
          b.principalId === p.acceptance!.principalId &&
          hash(b.member) === hash(p.member),
      )) ||
    (p.originalRelease &&
      !auth.bindings.some(
        (b) =>
          b.role === "release_original_obligation" &&
          b.principalId === p.originalRelease!.principalId &&
          b.originalResponsibleHash === p.originalResponsibleHash &&
          b.criterionHash === p.originalRelease!.criterionHash,
      ))
  )
    return reject("role_mismatch");
  return {
    policyVersion: "handover-business-claims-check-1" as const,
    status: "matched_control_claims" as const,
    permission: "none" as const,
    canApply: false as const,
    sourceAuthentication: "not_checked" as const,
    checks: {
      acceptance: p.acceptance ? ("matched" as const) : ("missing" as const),
      originalRelease: p.originalRelease
        ? ("matched" as const)
        : ("missing" as const),
      effectiveTime: material.effectiveTime,
    },
    validUntil: new Date(
      Math.min(
        Date.parse(auth.expiresAt),
        Date.parse(life.validUntil),
        Date.parse(p.expiresAt),
      ),
    ).toISOString(),
  };
}
