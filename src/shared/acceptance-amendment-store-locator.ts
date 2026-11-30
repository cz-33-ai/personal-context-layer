import { z } from "zod";
import { storeAcceptanceAmendmentSchema } from "./acceptance-amendment-store";
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.iso.datetime({ offset: true }).max(40);
export const amendmentStoreLocatorSchema = z.strictObject({
  scope: storeAcceptanceAmendmentSchema.shape.input.shape.scope,
  writeEpoch: storeAcceptanceAmendmentSchema.shape.input.shape.writeEpoch,
  future: z.strictObject({ objectId: identifier, revision: z.literal(1) }),
  idempotencyKey: storeAcceptanceAmendmentSchema.shape.idempotencyKey,
  originalCommandHash: digest,
  originalDigest: digest,
});
export type AmendmentStoreLocator = z.infer<typeof amendmentStoreLocatorSchema>;
const common = {
  policyVersion: z.literal("acceptance-amendment-store-locator-1"),
  purpose: z.literal("history_locator_only"),
  permission: z.literal("none"),
  canApply: z.literal(false),
  materialStored: z.literal(false),
  qualificationRegistered: z.literal(false),
  currentTermsInstalled: z.literal(false),
  currentTrust: z.literal("pending"),
  ownerId: identifier,
  datasetId: identifier,
  writeEpoch: amendmentStoreLocatorSchema.shape.writeEpoch,
  locator: amendmentStoreLocatorSchema,
  checkedAt: time,
  validUntil: time,
};
const located = {
  sourceId: z.string().regex(/^amsource_[0-9a-f-]{36}$/),
  historyKey: digest,
  requestStillMayBeInFlight: z.literal(false),
};
export const amendmentStoreLocatorResponseSchema = z.discriminatedUnion(
  "status",
  [
    z.strictObject({
      ...common,
      ...located,
      status: z.literal("history_found"),
      storedVerifiedAt: time,
      storedValidUntil: time,
    }),
    z.strictObject({ ...common, ...located, status: z.literal("deleted") }),
    z.strictObject({
      ...common,
      status: z.literal("history_not_found"),
      requestStillMayBeInFlight: z.literal(true),
    }),
  ],
);
export type AmendmentStoreLocatorResponse = z.infer<
  typeof amendmentStoreLocatorResponseSchema
>;
