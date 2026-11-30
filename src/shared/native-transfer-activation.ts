import { z } from "zod";
import {
  originConnectionSchema,
  originRevocationsEnvelopeSchema,
} from "./portable-origin-revocations";
import { nativeTransferFreezeReceiptSchema } from "./native-transfer-freeze";
import { nativeRestoreReceiptSchema } from "./native-restore-activation";
const id = originConnectionSchema.shape.connectionId,
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  epoch = z.number().int().min(1).max(2147483645);
export const nativeTransferActivationSchema = z.strictObject({
  writeEpoch: epoch,
  restoreRunId: z.uuid(),
  connectionId: id,
  freezeId: z.uuid(),
  idempotencyKey: id,
  acknowledgement: z.literal("unique_truth_forward_repair_only"),
});
export const nativeTransferActivationReceiptSchema =
  nativeRestoreReceiptSchema.extend({
    trust: z.literal("cross_instance_personless_frozen_source"),
  });
export const nativeTransferQuerySchema = z.strictObject({
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  commandHash: digest,
  restoreRunId: z.uuid(),
  targetWriteEpoch: epoch,
  targetOwnerId: z.uuid(),
  targetInstance: z.uuid(),
  targetPortabilityId: z.uuid(),
  sourceOwnerId: id,
  sourceInstance: z.uuid(),
  sourcePortabilityId: z.uuid(),
  freezeId: z.uuid(),
  packageId: z.uuid(),
  digest,
});
export const nativeTransferPayloadSchema = z.strictObject({
  policyVersion: z.literal("native-transfer-current-proof-1"),
  query: nativeTransferQuerySchema,
  receipt: nativeTransferFreezeReceiptSchema,
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revocationsBase64: z.string().min(4).max(349528),
  revision: originRevocationsEnvelopeSchema.shape.payload.shape.revision,
});
export const nativeTransferEnvelopeSchema = z.strictObject({
  payload: nativeTransferPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});

// Separate owner command and admission domain; the old personless schemas stay strict.
export const nativePersonTransferActivationSchema =
  nativeTransferActivationSchema.extend({
    mode: z.literal("trusted_person_transfer"),
  });
export const nativePersonTransferReceiptSchema =
  nativeRestoreReceiptSchema.extend({
    trust: z.literal("cross_instance_person_frozen_source"),
  });
export const nativeTransferForwardReceiptSchema =
  nativeRestoreReceiptSchema.extend({
    trust: z.literal("cross_instance_personless_forward_source"),
    predecessorHash: digest,
    closureId: z.uuid(),
  });
export const nativePersonTransferForwardReceiptSchema =
  nativeTransferForwardReceiptSchema.extend({
    trust: z.literal("cross_instance_person_forward_source"),
  });
export const anyNativeTransferReceiptSchema = z.union([
  nativeTransferActivationReceiptSchema,
  nativePersonTransferReceiptSchema,
  nativeTransferForwardReceiptSchema,
  nativePersonTransferForwardReceiptSchema,
]);
