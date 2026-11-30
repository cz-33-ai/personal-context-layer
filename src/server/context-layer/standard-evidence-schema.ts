import { z } from "zod";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true }),
  ref = z.strictObject({ objectId: id, revision: z.number().int().positive() });
const controlSchema = z.strictObject({
  key: digest,
  anchor: digest,
  version: z.number().int().positive().max(2147483647),
  digest,
});
/** Distinct from installed Memory business Evidence; this reference never grants a permit. */
export const standardEvidenceReferenceSchema = z.strictObject({
  kind: z.literal("standard_source"),
  claim: z.literal("declare_original_release_standard"),
  sourceId: z.string().regex(/^stdsource_[0-9a-f-]{36}$/),
  originalDigest: digest,
  payloadDigest: digest,
  issuerId: id,
  keyId: id,
  target: ref,
  member: ref,
  termsHash: digest,
  originalResponsibleHash: digest,
  effectiveAt: time,
  standardRevision: z.number().int().positive().max(2147483647),
  declarerPrincipalId: id,
  releasePrincipalId: id,
  releaseCriterionHash: digest,
  completionCriterionHash: digest,
  control: controlSchema,
  declaredAt: time,
  observedAt: time,
  validUntil: time,
});
export type StandardEvidenceReference = z.infer<
  typeof standardEvidenceReferenceSchema
>;
