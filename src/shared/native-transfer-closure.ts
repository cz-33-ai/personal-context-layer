import { z } from "zod";
import {
  nativeTransferActivationSchema,
  nativePersonTransferActivationSchema,
} from "./native-transfer-activation";
export const originalTransferCommandSchema = z.union([
  nativeTransferActivationSchema,
  nativePersonTransferActivationSchema,
]);
export const nativeTransferClosureSchema = z.strictObject({
  originalCommand: originalTransferCommandSchema,
  idempotencyKey: nativeTransferActivationSchema.shape.idempotencyKey,
  acknowledgement: z.literal("stop_original_activation_keep_source_frozen"),
});
export const nativeTransferClosureReceiptSchema = z.strictObject({
  protocol: z.literal("native-transfer-command-closed-1"),
  closureId: z.uuid(),
  ownerId: z.uuid(),
  commandHash: z.string().regex(/^[a-f0-9]{64}$/),
  originalCommandHash: z.string().regex(/^[a-f0-9]{64}$/),
  freezeId: z.uuid(),
  restoreRunId: z.uuid(),
  writeEpoch: nativeTransferActivationSchema.shape.writeEpoch,
  closedAt: z.iso.datetime(),
  status: z.literal("original_activation_closed"),
  originalActivationCanComplete: z.literal(false),
  sourcePolicy: z.literal("remains_frozen"),
});
