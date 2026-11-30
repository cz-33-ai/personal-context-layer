import { z } from "zod";
import { amendmentStoreBindingSchema } from "./acceptance-amendment-store-client";
import { consumeAcceptanceAmendmentSchema } from "./acceptance-amendment-consumption";
import { amendmentStoreLocatorSchema } from "./acceptance-amendment-store-locator";
const time = z.iso.datetime({ offset: true }).max(40);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const amendmentMaterialsRequestSchema = z.strictObject({
  input: consumeAcceptanceAmendmentSchema.shape.input,
  future: amendmentStoreLocatorSchema.shape.future,
});
export const amendmentMaterialChoiceSchema = z.strictObject({
  sourceId: consumeAcceptanceAmendmentSchema.shape.sourceId,
  historyKey: digest,
  originalDigest: digest,
  payloadDigest: digest,
  storedVerifiedAt: time,
  storedValidUntil: time,
});
export type AmendmentMaterialChoice = z.infer<
  typeof amendmentMaterialChoiceSchema
>;
export const amendmentMaterialsResponseSchema = z.strictObject({
  ...amendmentStoreBindingSchema.shape,
  ...amendmentMaterialsRequestSchema.shape,
  policyVersion: z.literal("acceptance-amendment-materials-1"),
  purpose: z.literal("historical_stored_amendment_selection_only"),
  permission: z.literal("none"),
  canApply: z.literal(false),
  currentTrust: z.literal("pending"),
  complete: z.literal(true),
  checkedAt: time,
  validUntil: time,
  materialState: z.enum(["absent", "stored", "deleted"]),
  materials: z.array(amendmentMaterialChoiceSchema).max(32),
});
export type AmendmentMaterialsResponse = z.infer<
  typeof amendmentMaterialsResponseSchema
>;
const correlation = {
  ...amendmentStoreBindingSchema.shape,
  commandHash: digest,
  commandFuture: amendmentStoreLocatorSchema.shape.future,
  commandSourceId: consumeAcceptanceAmendmentSchema.shape.sourceId,
  permission: z.literal("none"),
  canApply: z.literal(false),
  effectWriteImplemented: z.literal(true),
  qualificationRegistered: z.literal(false),
};
const ref = consumeAcceptanceAmendmentSchema.shape.future;
export const amendmentConsumptionResponseSchema = z.union([
  z.strictObject({
    ...correlation,
    purpose: z.literal("acceptance_amendment_consumed"),
    status: z.literal("consumed"),
    currentTermsInstalled: z.literal(true),
    sourceId: correlation.commandSourceId,
    evidence: ref,
    future: ref,
    validUntil: time,
  }),
  z.strictObject({
    ...correlation,
    purpose: z.literal("history_locator_only"),
    status: z.enum(["history_found", "deleted"]),
    currentTermsInstalled: z.literal(false),
    sourceId: correlation.commandSourceId,
    evidence: ref,
    future: ref,
  }),
  z.strictObject({
    ...correlation,
    purpose: z.literal("history_locator_only"),
    status: z.literal("history_not_found"),
    currentTermsInstalled: z.literal(false),
    requestStillMayBeInFlight: z.literal(true),
  }),
]);
export type AmendmentConsumptionResponse = z.infer<
  typeof amendmentConsumptionResponseSchema
>;
