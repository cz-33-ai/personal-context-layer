import { z } from "zod";

const key = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const epoch = z.number().int().min(1).max(2147483645);
export const nativeTransferFreezeSchema = z.strictObject({
  packageId: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  writeEpoch: epoch,
  targetId: key,
  idempotencyKey: key,
  acknowledgement: z.literal("source_stops_until_forward_repair"),
});
export const nativeTransferTargetSchema = z.strictObject({
  id: key,
  ownerId: z.string().min(1).max(256),
  targetInstance: z.uuid(),
  targetPortabilityId: z.uuid(),
  targetOwnerId: z.uuid(),
});
export const nativeTransferFreezeReceiptSchema = z.strictObject({
  protocol: z.literal("native-transfer-source-freeze-1"),
  freezeId: z.uuid(),
  packageId: z.uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  sourceInstance: z.uuid(),
  sourcePortabilityId: z.uuid(),
  sourceDatasetId: z.string().min(1).max(256),
  sourceBasis: z.string().regex(/^[a-f0-9]{64}$/),
  contentBasis: z.string().regex(/^[a-f0-9]{64}$/),
  originalWriteEpoch: epoch,
  frozenWriteEpoch: z.number().int().min(2).max(2147483646),
  target: nativeTransferTargetSchema,
  frozenAt: z.iso.datetime(),
  status: z.literal("source_frozen"),
  repairPolicy: z.literal("forward_only"),
});

export type NativeTransferFreezeReceipt = z.infer<
  typeof nativeTransferFreezeReceiptSchema
>;
