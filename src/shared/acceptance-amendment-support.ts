import { z } from "zod";
import { registerAcceptanceSupportSchema } from "./acceptance-support-command";
export const registerAmendedAcceptanceSupportSchema =
  registerAcceptanceSupportSchema.extend({
    future: registerAcceptanceSupportSchema.shape.future.extend({
      revision: z.literal(2),
    }),
    effect: z.literal("register_amended_acceptance_support"),
  });
export type RegisterAmendedAcceptanceSupport = z.infer<
  typeof registerAmendedAcceptanceSupportSchema
>;
