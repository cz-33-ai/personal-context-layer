import { z } from "zod";
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const reference = z.strictObject({
  objectId: identifier,
  revision: z.number().int().min(1).max(2147483647),
});
export const registerAcceptanceSupportSchema = z.strictObject({
  input: z.strictObject({
    scope: z.string().trim().min(1).max(160),
    writeEpoch: z.number().int().min(1).max(2147483646),
    target: reference,
    member: reference,
    context: z.strictObject({
      contextId: z.uuid(),
      freshnessToken: z.string().regex(/^[\w-]{43}$/),
    }),
  }),
  future: reference,
  effect: z.literal("register_existing_acceptance_support"),
  idempotencyKey: identifier,
});
export type RegisterAcceptanceSupport = z.infer<
  typeof registerAcceptanceSupportSchema
>;
