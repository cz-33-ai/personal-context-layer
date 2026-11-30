import { z } from "zod";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  epoch = z.number().int().min(1).max(2147483646);
export const issueOriginRevocationsSchema = z.strictObject({
  writeEpoch: epoch,
});
export const receiveOriginRevocationsSchema = z.strictObject({
  writeEpoch: epoch,
  connectionId: id,
  originalBase64: z.string().min(4).max(349528),
  idempotencyKey: id,
});
export type ReceiveOriginRevocations = z.infer<
  typeof receiveOriginRevocationsSchema
>;
export const originRevocationsPayloadSchema = z.strictObject({
  policyVersion: z.literal("portable-origin-revocations-1"),
  sourceInstance: z.uuid(),
  sourcePortabilityId: z.uuid(),
  sourceOwnerId: id,
  revision: epoch,
  issuedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  revokedPackages: z
    .array(z.strictObject({ packageId: z.uuid(), digest }))
    .max(1024),
});
export const originRevocationsEnvelopeSchema = z.strictObject({
  payload: originRevocationsPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type OriginRevocationsPayload = z.infer<
  typeof originRevocationsPayloadSchema
>;
export const originConnectionSchema = z.strictObject({
  connectionId: id,
  ownerId: id,
  sourceOwnerId: id,
  sourceInstance: z.uuid(),
  sourcePortabilityId: z.uuid(),
  publicKey: z.string().min(40).max(2048),
});
export type OriginConnection = z.infer<typeof originConnectionSchema>;
export const originRevocationResultSchema = z.strictObject({
  policyVersion: z.literal("portable-origin-revocation-receipt-1"),
  purpose: z.literal("portable_origin_revocations_only"),
  permission: z.literal("none"),
  canApply: z.literal(false),
  currentTrust: z.literal("pending"),
  activationAvailable: z.literal(false),
  ownerId: id,
  datasetId: id,
  writeEpoch: epoch,
  commandHash: digest,
  status: z.enum([
    "received",
    "quarantined",
    "history_found",
    "history_not_found",
  ]),
  requestStillMayBeInFlight: z.boolean(),
  sourceInstance: z.uuid().optional(),
  sourcePortabilityId: z.uuid().optional(),
  rejectedRestorations: z.number().int().min(0).max(128).optional(),
});
