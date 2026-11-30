import { amendmentEffectSourceSchema } from "./acceptance-amendment-evidence-schema";
import { releaseEvidenceReferenceSchema } from "./release-evidence-schema";
import { z } from "zod";
import { standardEvidenceReferenceSchema } from "./standard-evidence-schema";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true }),
  ref = z.strictObject({ objectId: id, revision: z.number().int().positive() }),
  control = z.strictObject({
    key: digest,
    anchor: digest,
    version: z.number().int().positive(),
    digest,
  });
export const businessSourceEvidenceSchema = z.strictObject({
  kind: z.literal("business_source"),
  sourceId: z.string().regex(/^bizsource_[0-9a-f-]{36}$/),
  originalDigest: digest,
  payloadDigest: digest,
  issuerId: id,
  claim: z.literal("accept_new_obligation"),
  principalId: id,
  acceptedAt: time,
  effectiveAt: time,
  target: ref,
  member: ref,
  differentDecision: ref,
  termsHash: digest,
  originalResponsibleHash: digest,
  controls: z.strictObject({ authority: control, lifecycle: control }),
  observedAt: time,
  validUntil: time,
});
export const sourceEvidenceSchema = z.discriminatedUnion("kind", [
  businessSourceEvidenceSchema,
  amendmentEffectSourceSchema,
  standardEvidenceReferenceSchema,
  releaseEvidenceReferenceSchema,
]);
export const acceptanceSchema = z.strictObject({
  policyVersion: z.literal("handover-acceptance-1"),
  original: ref,
  evidence: ref,
  member: ref,
  differentDecision: ref,
  effectiveAt: time,
  originalObligation: z.literal("retained"),
  independentBusinessFactVerification: z.literal(false),
});
