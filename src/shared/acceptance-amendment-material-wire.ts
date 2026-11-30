import { z } from "zod";
import { acceptanceCorrectionReviewSchema } from "./acceptance-correction";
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
export const amendmentMaterialEnvelopeSchema = z.strictObject({
  payload: acceptanceAmendmentPayloadSchema,
  signature,
  consentSignatures: z
    .array(party.extend({ signature }))
    .length(2)
    .refine((v) => new Set(v.map((p) => p.role)).size === 2),
});
export type AcceptanceAmendmentEnvelope = z.infer<
  typeof amendmentMaterialEnvelopeSchema
>;
const proof = z.string().min(1).max(87384);
export const amendmentStoredRecordSchema = z.strictObject({
  policyVersion: z.literal("acceptance-amendment-source-1"),
  qualification: z.literal("snapshot_description_only"),
  originalBase64: z.string().min(1).max(349528),
  originalDigest: z.string().regex(/^[a-f0-9]{64}$/),
  payloadDigest: z.string().regex(/^[a-f0-9]{64}$/),
  connection: z.strictObject({
    connectionId: id,
    issuerId: id,
    baseUrl: z.string().min(1).max(2048),
    controlPublicKey: z.string().min(40).max(2048),
  }),
  rounds: z
    .array(z.strictObject({ authority: proof, lifecycle: proof }))
    .length(2),
  startedAt: time,
  verifiedAt: time,
  validUntil: time,
  historicalContext: z.strictObject({
    scope: z.string().min(1).max(160),
    queryComplete: z.literal(true),
    selectedRefs: z.array(ref).max(1000),
    asOf: time,
    expiresAt: time,
  }),
});
