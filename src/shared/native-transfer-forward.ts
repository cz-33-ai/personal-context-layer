import { z } from "zod";
import { nativeTransferActivationSchema } from "./native-transfer-activation";
import { nativeTransferClosureSchema } from "./native-transfer-closure";
export const nativeTransferForwardSchema = nativeTransferActivationSchema
  .extend({
    mode: z.literal("closed_transfer_forward"),
    acknowledgement: z.literal("closed_transfer_fresh_forward_only"),
    originalClosure: nativeTransferClosureSchema,
  })
  .superRefine((c, ctx) => {
    const o = c.originalClosure.originalCommand;
    if (
      "mode" in o ||
      c.freezeId !== o.freezeId ||
      c.restoreRunId !== o.restoreRunId ||
      c.connectionId !== o.connectionId ||
      c.writeEpoch < o.writeEpoch ||
      c.idempotencyKey === o.idempotencyKey ||
      c.idempotencyKey === c.originalClosure.idempotencyKey
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Forward activation requires the exact closed personless predecessor and a distinct new command.",
      });
  });

/** New person domain; never accepted by the original or personless forward schemas. */
export const nativePersonTransferForwardSchema = nativeTransferActivationSchema
  .extend({
    mode: z.literal("closed_person_transfer_forward"),
    acknowledgement: z.literal("closed_person_transfer_fresh_forward_only"),
    originalClosure: nativeTransferClosureSchema,
  })
  .superRefine((c, ctx) => {
    const o = c.originalClosure.originalCommand;
    if (
      !("mode" in o) ||
      o.mode !== "trusted_person_transfer" ||
      c.freezeId !== o.freezeId ||
      c.restoreRunId !== o.restoreRunId ||
      c.connectionId !== o.connectionId ||
      c.writeEpoch < o.writeEpoch ||
      c.idempotencyKey === o.idempotencyKey ||
      c.idempotencyKey === c.originalClosure.idempotencyKey
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Person forward activation requires the exact closed person predecessor and a distinct new command.",
      });
  });
export const anyNativeTransferForwardSchema = z.union([
  nativeTransferForwardSchema,
  nativePersonTransferForwardSchema,
]);
