import { z } from "zod";
import { amendmentControlQuerySchema } from "../../shared/acceptance-amendment-query";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  ref = z.strictObject({ objectId: id, revision: z.number().int().positive() }),
  hash = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true }).max(40),
  sourceIdSchema = z
    .string()
    .refine(
      (v) =>
        v.startsWith("amsource_") && z.uuid().safeParse(v.slice(9)).success,
    ),
  control = z.strictObject({
    key: hash,
    anchor: hash,
    version: z.number().int().positive(),
    digest: hash,
    checkedAt: time,
    validUntil: time,
  });

/** Dedicated evidence schema. Ordinary writes remain guarded by the controlled channel. */
export const amendmentEffectSourceSchema = z.strictObject({
  kind: z.literal("acceptance_amendment_source"),
  sourceId: sourceIdSchema,
  historyKey: hash,
  originalDigest: hash,
  payloadDigest: hash,
  recordDigest: hash,
  query: amendmentControlQuerySchema,
  issuerId: id,
  target: ref,
  member: ref,
  historicalRefs: z.array(ref).length(7),
  controls: z.strictObject({ authority: control, lifecycle: control }),
  roundProofDigests: z
    .array(z.strictObject({ authority: hash, lifecycle: hash }))
    .length(2),
  observedAt: time,
  validUntil: time,
});
export type AmendmentEffectSource = z.infer<typeof amendmentEffectSourceSchema>;
export const obligationAmendmentSchema = z.strictObject({
  policyVersion: z.literal("acceptance-terms-amendment-1"),
  prior: ref,
  evidence: ref,
  sourceId: sourceIdSchema,
  historyKey: hash,
  effectiveAt: time,
  independentBusinessFactVerification: z.literal(false),
});

export type ObligationAmendment = z.infer<typeof obligationAmendmentSchema>;
