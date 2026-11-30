import { z } from "zod";
import { reviewStoredAcceptanceAmendmentSchema } from "./acceptance-amendment-consumption-review";
export const consumeAcceptanceAmendmentSchema =
  reviewStoredAcceptanceAmendmentSchema.extend({
    effect: z.literal("consume_same_holder_terms_amendment"),
    idempotencyKey: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[\w:.-]+$/),
  });
export type ConsumeAcceptanceAmendment = z.infer<
  typeof consumeAcceptanceAmendmentSchema
>;
