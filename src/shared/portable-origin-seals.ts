import { z } from "zod";
import { originConnectionSchema } from "./portable-origin-revocations";
const id = originConnectionSchema.shape.connectionId,
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  epoch = z.number().int().min(1).max(2147483646);
export const originSealCommandSchema = z.strictObject({
  writeEpoch: epoch,
  connectionId: id,
  restoreRunId: z.uuid(),
  idempotencyKey: id,
});
export type OriginSealCommand = z.infer<typeof originSealCommandSchema>;
export const originSealStatusInput = z.strictObject({
  writeEpoch: epoch,
  restoreRunId: z.uuid(),
});
export const originSealQuerySchema = z.strictObject({
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  targetOwnerId: id,
  targetDatasetId: id,
  targetWriteEpoch: epoch,
  restoreRunId: z.uuid(),
  sourceOwnerId: id,
  sourceInstance: z.uuid(),
  sourcePortabilityId: z.uuid(),
  packageId: z.uuid(),
  digest,
});
export type OriginSealQuery = z.infer<typeof originSealQuerySchema>;
export const originSealPayloadSchema = z.strictObject({
  policyVersion: z.literal("portable-origin-package-seal-1"),
  query: originSealQuerySchema,
  sourceDatasetId: id,
  sourceWriteEpoch: epoch,
  basisHash: digest,
  contentBasis: digest,
  lifecycleRevision: z.number().int().nonnegative(),
  revision: epoch,
  issuedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  revocationsBase64: z.string().min(4).max(349528),
});
export type OriginSealPayload = z.infer<typeof originSealPayloadSchema>;
export const originSealEnvelopeSchema = z.strictObject({
  payload: originSealPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type OriginSealEnvelope = z.infer<typeof originSealEnvelopeSchema>;
export const originSealStoredSchema = z.strictObject({
  policyVersion: z.literal("portable-origin-package-qualification-1"),
  ownerId: id,
  datasetId: id,
  command: originSealCommandSchema,
  commandHash: digest,
  registeredAt: z.iso.datetime(),
  validUntil: z.iso.datetime(),
  runHash: digest,
  contentBasis: digest,
  connectionHash: digest,
  controlHash: digest,
  proofs: z.tuple([
    z.string().min(4).max(349528),
    z.string().min(4).max(349528),
  ]),
});
export type OriginSealStored = z.infer<typeof originSealStoredSchema>;
