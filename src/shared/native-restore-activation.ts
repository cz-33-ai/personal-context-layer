import { z } from "zod";

export const nativeRestoreActivationSchema = z.strictObject({
  restoreRunId: z.uuid(),
  writeEpoch: z.number().int().min(1).max(2147483645),
  idempotencyKey: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  acknowledgement: z.literal("unique_truth_forward_repair_only"),
});
export const nativeRestoreReceiptSchema = z.strictObject({
  activationId: z.uuid(),
  restoreRunId: z.uuid(),
  writeEpoch: z.number().int().min(2).max(2147483646),
  status: z.literal("activated"),
  trust: z.literal("same_instance_native_current_control"),
  repairPolicy: z.literal("forward_only"),
});
