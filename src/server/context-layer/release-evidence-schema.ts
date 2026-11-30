import { z } from "zod";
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
  }),
  control = z.strictObject({
    key: digest,
    anchor: digest,
    version: z.number().int().positive().max(2147483647),
    digest,
  });
const anchor = z.strictObject({
  sourceId: id,
  revision: z.number().int().positive().max(2147483647),
  digest,
});
export const releaseEvidenceReferenceSchema = z.strictObject({
  kind: z.literal("business_release_source"),
  claim: z.literal("release_original_obligation"),
  sourceId: z.string().regex(/^bizsource_[0-9a-f-]{36}$/),
  originalDigest: digest,
  payloadDigest: digest,
  issuerId: id,
  keyId: id,
  target: ref,
  member: ref,
  termsHash: digest,
  originalResponsibleHash: digest,
  effectiveAt: time,
  principalId: id,
  criterionHash: digest,
  satisfiedAt: time,
  conditionAnchors: z
    .array(anchor)
    .min(1)
    .max(8)
    .refine(
      (v) =>
        new Set(v.map((a) => `${a.sourceId}@${a.revision}@${a.digest}`))
          .size === v.length,
    ),
  controls: z.strictObject({ authority: control, lifecycle: control }),
  standard: z.strictObject({
    sourceId: z.string().regex(/^stdsource_[0-9a-f-]{36}$/),
    originalDigest: digest,
    payloadDigest: digest,
    control,
  }),
  observedAt: time,
  validUntil: time,
});
export type ReleaseEvidenceReference = z.infer<
  typeof releaseEvidenceReferenceSchema
>;
