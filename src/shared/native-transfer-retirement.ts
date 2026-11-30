import { nativePersonTransferForwardReceiptSchema } from "./native-transfer-activation";
import { nativeTransferForwardReceiptSchema } from "./native-transfer-activation";
import { nativePersonTransferReceiptSchema } from "./native-transfer-activation";
import { z } from "zod";
import { nativeTransferFreezeReceiptSchema } from "./native-transfer-freeze";
import { nativeTransferActivationReceiptSchema } from "./native-transfer-activation";
const key = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const nativeTransferRetirementSchema = z.strictObject({
  freezeId: z.uuid(),
  writeEpoch: z.number().int().min(2).max(2147483646),
  idempotencyKey: key,
  acknowledgement: z.literal("source_body_retired_forward_only"),
});
export const transferConfirmationQuerySchema = z.strictObject({
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  commandHash: digest,
  freeze: nativeTransferFreezeReceiptSchema,
});
export const transferConfirmationPayloadSchema = z.strictObject({
  policyVersion: z.literal("native-transfer-confirmation-1"),
  query: transferConfirmationQuerySchema,
  targetCommandHash: digest,
  activation: nativeTransferActivationReceiptSchema,
  targetDatasetId: z.string().min(1).max(256),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
});
export const transferConfirmationEnvelopeSchema = z.strictObject({
  payload: transferConfirmationPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export const nativeTransferRetirementReceiptSchema = z.strictObject({
  protocol: z.literal("native-transfer-source-retired-1"),
  freezeId: z.uuid(),
  commandHash: digest,
  retiredWriteEpoch: z.number().int().min(3).max(2147483647),
  retiredAt: z.iso.datetime(),
  activation: nativeTransferActivationReceiptSchema,
  targetCommandHash: digest,
  status: z.literal("source_body_retired"),
  repairPolicy: z.literal("forward_only"),
});

export const nativePersonTransferRetirementSchema =
  nativeTransferRetirementSchema.extend({
    mode: z.literal("trusted_person_transfer"),
  });
export const personTransferConfirmationQuerySchema =
  transferConfirmationQuerySchema.extend({
    mode: z.literal("trusted_person_transfer"),
  });
export const personTransferConfirmationPayloadSchema =
  transferConfirmationPayloadSchema.extend({
    policyVersion: z.literal("native-person-transfer-confirmation-1"),
    query: personTransferConfirmationQuerySchema,
    activation: nativePersonTransferReceiptSchema,
  });
export const personTransferConfirmationEnvelopeSchema =
  transferConfirmationEnvelopeSchema.extend({
    payload: personTransferConfirmationPayloadSchema,
  });
export const nativePersonTransferRetirementReceiptSchema =
  nativeTransferRetirementReceiptSchema.extend({
    protocol: z.literal("native-person-transfer-source-retired-1"),
    activation: nativePersonTransferReceiptSchema,
  });

export const nativeTransferForwardRetirementSchema =
  nativeTransferRetirementSchema.extend({
    mode: z.literal("closed_transfer_forward"),
  });
export const forwardTransferConfirmationQuerySchema =
  transferConfirmationQuerySchema.extend({
    mode: z.literal("closed_transfer_forward"),
  });
export const forwardTransferConfirmationPayloadSchema =
  transferConfirmationPayloadSchema.extend({
    policyVersion: z.literal("native-transfer-forward-confirmation-1"),
    query: forwardTransferConfirmationQuerySchema,
    activation: nativeTransferForwardReceiptSchema,
  });
export const forwardTransferConfirmationEnvelopeSchema =
  transferConfirmationEnvelopeSchema.extend({
    payload: forwardTransferConfirmationPayloadSchema,
  });
export const nativeTransferForwardRetirementReceiptSchema =
  nativeTransferRetirementReceiptSchema.extend({
    protocol: z.literal("native-transfer-forward-source-retired-1"),
    activation: nativeTransferForwardReceiptSchema,
  });

export const nativePersonTransferForwardRetirementSchema =
  nativeTransferRetirementSchema.extend({
    mode: z.literal("closed_person_transfer_forward"),
  });
export const personForwardTransferConfirmationQuerySchema =
  transferConfirmationQuerySchema.extend({
    mode: z.literal("closed_person_transfer_forward"),
  });
export const personForwardTransferConfirmationPayloadSchema =
  transferConfirmationPayloadSchema.extend({
    policyVersion: z.literal("native-person-transfer-forward-confirmation-1"),
    query: personForwardTransferConfirmationQuerySchema,
    activation: nativePersonTransferForwardReceiptSchema,
  });
export const personForwardTransferConfirmationEnvelopeSchema =
  transferConfirmationEnvelopeSchema.extend({
    payload: personForwardTransferConfirmationPayloadSchema,
  });
export const nativePersonTransferForwardRetirementReceiptSchema =
  nativeTransferRetirementReceiptSchema.extend({
    protocol: z.literal("native-person-transfer-forward-source-retired-1"),
    activation: nativePersonTransferForwardReceiptSchema,
  });
