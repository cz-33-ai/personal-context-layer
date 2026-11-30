import { z } from "zod";
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const revision = z.number().int().min(1).max(2147483647);
const ref = z.strictObject({ objectId: identifier, revision });
export const groupReferenceSchema = z.strictObject({
  type: z.literal("group_ref"),
  policyVersion: z.literal("identity-scope-1"),
  scope: z.string().min(1).max(160),
  members: z.array(ref).min(2).max(30),
  decisions: z.array(ref).min(1).max(29),
});
export const groupUsePayloadSchema = z.strictObject({
  kind: z.literal("group_use"),
  usePolicy: z.literal("reference_eligibility_only"),
  subject: z.string().min(1).max(300),
  value: z.string().min(1).max(4000),
  reference: groupReferenceSchema,
  status: z.enum(["active", "retired"]),
  decisionEvent: ref,
  withdrawalEvent: ref.optional(),
  exitReason: z.enum(["owner_withdrawal", "group_changed"]).optional(),
  epistemicKind: z.literal("reported"),
  confidence: z.strictObject({
    band: z.enum(["low", "medium", "high"]),
    reasons: z.array(z.string().min(1).max(500)).min(1).max(12),
  }),
});
const base = {
  scope: z.string().trim().min(1).max(160),
  writeEpoch: revision,
  context: z.strictObject({
    contextId: z.uuid(),
    freshnessToken: z.string().regex(/^[\w-]{43}$/),
  }),
  statement: z.string().trim().min(1).max(2000),
  idempotencyKey: identifier,
};
export const groupUseRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...base,
    action: z.literal("register"),
    reference: groupReferenceSchema,
  }),
  z.strictObject({ ...base, action: z.literal("withdraw"), use: ref }),
]);
export const groupUseInspectionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    scope: base.scope,
    writeEpoch: base.writeEpoch,
    context: base.context,
    action: z.literal("register"),
    reference: groupReferenceSchema,
  }),
  z.strictObject({
    scope: base.scope,
    writeEpoch: base.writeEpoch,
    context: base.context,
    action: z.literal("withdraw"),
    use: ref,
  }),
]);
