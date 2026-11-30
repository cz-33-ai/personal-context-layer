import { z } from "zod";
import { reviewAcceptanceAmendmentSchema } from "./acceptance-amendment-review";
export const storeAcceptanceAmendmentSchema =
  reviewAcceptanceAmendmentSchema.extend({
    effect: z.literal("store_same_holder_terms_amendment"),
    idempotencyKey: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[\w:.-]+$/),
  });
export type StoreAcceptanceAmendment = z.infer<
  typeof storeAcceptanceAmendmentSchema
>;
