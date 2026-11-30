import { z } from "zod";
import { registerAmendedAcceptanceSupportSchema } from "./acceptance-amendment-support";

const command = registerAmendedAcceptanceSupportSchema;
const id = command.shape.future.shape.objectId;
const ref = command.shape.input.shape.target;
const time = z.iso.datetime({ offset: true });
export const AMENDED_SUPPORT_CHOICES_BYTES = 65536;
export const AMENDED_SUPPORT_ORIGINAL_BYTES = 786432;
export const amendedSupportChoicesRequestSchema = z.strictObject({
  input: command.shape.input,
});
export const amendedSupportOriginalRequestSchema =
  amendedSupportChoicesRequestSchema.extend({ future: command.shape.future });
const boundary = {
  purpose: z.literal("historical_amended_effect_comparison_only"),
  permission: z.literal("none"),
  canApply: z.literal(false),
  qualificationRegistered: z.literal(false),
  currentTermsInstalled: z.literal(false),
  ownerId: id,
  datasetId: id,
  writeEpoch: command.shape.input.shape.writeEpoch,
  input: command.shape.input,
  checkedAt: time,
  validUntil: time,
};
const choice = z.strictObject({
  future: command.shape.future,
  event: ref,
  sourceId: id,
  historyKey: id,
  subject: z.string().min(1),
  acceptedAt: time,
  effectiveAt: time,
  firstEvidenceWindow: z.strictObject({ observedAt: time, validUntil: time }),
  role: z.literal("historical_amended_effect_not_current_permission"),
});
export const amendedSupportChoicesResponseSchema = z.strictObject({
  ...boundary,
  policyVersion: z.literal("acceptance-amendment-support-effects-1"),
  complete: z.literal(true),
  effects: z.array(choice).max(32),
});
// Complete historical snapshots. Payloads and evidence retain their existing domain schemas;
// this transport boundary must not project away fields or treat flags as current authority.
const record = z.strictObject({
  id,
  scope: command.shape.input.shape.scope,
  revision: ref.shape.revision,
  payload: z.json(),
  sourceRefs: z.array(z.json()),
  sourceEvidence: z.array(z.json()).optional(),
  derivedFrom: z.array(ref),
  commitSequence: z.number().int().nonnegative(),
  dependenciesValid: z.boolean(),
  superseded: z.boolean(),
});
const signedOriginal = z.strictObject({
  originalBase64: z
    .string()
    .min(4)
    .max(349528)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  originalDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
export const amendedSupportOriginalResponseSchema = z.strictObject({
  ...boundary,
  policyVersion: z.literal("acceptance-amendment-support-original-1"),
  future: command.shape.future,
  sourceId: id,
  historyKey: id,
  event: ref,
  role: z.literal("historical_amended_effect_not_current_permission"),
  originalAcceptance: signedOriginal,
  amendment: signedOriginal,
  records: z.strictObject({
    original: record,
    acceptanceEvent: record,
    prior: record,
    member: record,
    originalResponsible: record,
    differentDecision: record,
    authorizer: record,
    event: record,
    future: record,
  }),
  sources: z.array(z.json()),
});
export type AmendedSupportChoicesRequest = z.infer<
  typeof amendedSupportChoicesRequestSchema
>;
export type AmendedSupportOriginalRequest = z.infer<
  typeof amendedSupportOriginalRequestSchema
>;
export type AmendedSupportChoicesResponse = z.infer<
  typeof amendedSupportChoicesResponseSchema
>;
export type AmendedSupportOriginalResponse = z.infer<
  typeof amendedSupportOriginalResponseSchema
>;
