import { z } from "zod";
import { registerAcceptanceSupportSchema } from "./acceptance-support-command";
export const reviewAcceptanceAmendmentSchema = z.strictObject({
  input: registerAcceptanceSupportSchema.shape.input,
  future: registerAcceptanceSupportSchema.shape.future,
  effect: z.literal("review_same_holder_terms_amendment"),
  originalBase64: z.string().min(1).max(349528),
});
export type ReviewAcceptanceAmendment = z.infer<
  typeof reviewAcceptanceAmendmentSchema
>;
