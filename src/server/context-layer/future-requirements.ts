import { z } from "zod";
import {
  futureReviewTargetSchema,
  inspectFutureFieldsSchema,
  reviewFutureCandidateSchema,
} from "./future-review-validation";
export const requirementsBasisSchema = z.strictObject({
  policyVersion: z.literal("future-requirements-1"),
  decisionEvent: futureReviewTargetSchema.shape.target,
  changeAuthority: z.enum(["agreement_required", "unresolved"]),
  completionEvidence: z.enum(["verified_receipt", "unresolved"]),
  evidenceKind: z.literal("user_report"),
  independentVerification: z.literal(false),
});
export const inspectRequirementsSchema = inspectFutureFieldsSchema;
export const reviewRequirementsSchema = inspectRequirementsSchema.extend({
  assessment: z.literal("clarify_requirements"),
  reviewToken: reviewFutureCandidateSchema.shape.reviewToken,
  changeAuthority: requirementsBasisSchema.shape.changeAuthority,
  completionEvidence: requirementsBasisSchema.shape.completionEvidence,
  statement: reviewFutureCandidateSchema.shape.statement,
  idempotencyKey: reviewFutureCandidateSchema.shape.idempotencyKey,
});
