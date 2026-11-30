import { z } from "zod";
import { reviewAcceptanceAmendmentSchema } from "./acceptance-amendment-review";

/** Exact stored material locator only; never a write or reusable verification permit. */
export const reviewStoredAcceptanceAmendmentSchema = z.strictObject({
  input: reviewAcceptanceAmendmentSchema.shape.input,
  future: reviewAcceptanceAmendmentSchema.shape.future,
  sourceId: z
    .string()
    .refine(
      (v) =>
        v.startsWith("amsource_") && z.uuid().safeParse(v.slice(9)).success,
    ),
  effect: z.literal("review_stored_same_holder_terms_amendment"),
});
export type ReviewStoredAcceptanceAmendment = z.infer<
  typeof reviewStoredAcceptanceAmendmentSchema
>;
