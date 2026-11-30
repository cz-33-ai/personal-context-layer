import { z } from "zod";
import { registerAcceptanceSupportSchema } from "./acceptance-support-command";
import type { AcceptanceSupportOriginal } from "./acceptance-support";
import type { MemoryRecord } from "./context-layer";
const ref = registerAcceptanceSupportSchema.shape.future;
const text = z
  .string()
  .min(1)
  .max(4000)
  .refine((v) => v.trim().length > 0)
  .nullable();
const date = z.iso.datetime({ offset: true }).nullable();
const strength = z.enum([
  "plan",
  "intention",
  "commitment",
  "expectation",
  "unresolved",
]);
const authority = z.enum(["self", "agreement_required", "unresolved"]);
const evidence = z.enum(["user_report", "verified_receipt", "unresolved"]);
const change = z.discriminatedUnion("field", [
  z.strictObject({ field: z.literal("dueAt"), expected: date, proposed: date }),
  z.strictObject({
    field: z.literal("deliverable"),
    expected: text,
    proposed: text,
  }),
  z.strictObject({
    field: z.literal("completionCriterion"),
    expected: text,
    proposed: text,
  }),
  z.strictObject({
    field: z.literal("responsible"),
    expected: ref,
    proposed: ref,
  }),
  z.strictObject({
    field: z.literal("strength"),
    expected: strength,
    proposed: strength,
  }),
  z.strictObject({
    field: z.literal("changeAuthority"),
    expected: authority,
    proposed: authority,
  }),
  z.strictObject({
    field: z.literal("completionEvidence"),
    expected: evidence,
    proposed: evidence,
  }),
]);
export const acceptanceCorrectionReviewSchema = z.strictObject({
  input: registerAcceptanceSupportSchema.shape.input,
  future: ref,
  intent: z.enum(["record_interpretation", "propose_terms_change"]),
  changes: z
    .array(change)
    .min(1)
    .max(7)
    .refine((v) => new Set(v.map((c) => c.field)).size === v.length),
  statement: z
    .string()
    .min(1)
    .max(2000)
    .refine((v) => v.trim().length > 0),
});
export type AcceptanceCorrectionReview = z.infer<
  typeof acceptanceCorrectionReviewSchema
>;
export interface AcceptanceCorrectionComparison {
  policyVersion: "acceptance-correction-comparison-1";
  purpose: "controlled_correction_comparison_only";
  permission: "none";
  canApply: false;
  sourceAuthentication: "not_checked";
  qualificationRegistered: false;
  ownerStatementStored: false;
  effectWriteImplemented: false;
  request: AcceptanceCorrectionReview;
  assessment: "owner_interpretation_claim_only" | "pending_agreement_only";
  requiresNewSignedMaterialForEffect: true;
  comparison: AcceptanceSupportOriginal["comparison"];
  proposedMembers: MemoryRecord[];
}
