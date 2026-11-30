import { z } from "zod";
import { groupReferenceSchema } from "./group-use";
import {
  futureReviewTargetSchema,
  reviewFutureCandidateSchema,
} from "./future-review-validation";
const ref = futureReviewTargetSchema.shape.target;
export const responsibilityBasisSchema = z.strictObject({
  policyVersion: z.literal("future-responsibility-1"),
  mention: ref,
  decisionEvent: ref,
  group: z
    .strictObject({ use: ref, reference: groupReferenceSchema })
    .optional(),
});
export const inspectResponsibilitySchema = futureReviewTargetSchema.extend({
  writeEpoch: reviewFutureCandidateSchema.shape.writeEpoch,
  context: reviewFutureCandidateSchema.shape.context,
  mention: ref,
  groupUse: ref.optional(),
});
export const reviewResponsibilitySchema = inspectResponsibilitySchema.extend({
  assessment: z.literal("clarify_interpretation"),
  statement: reviewFutureCandidateSchema.shape.statement,
  idempotencyKey: reviewFutureCandidateSchema.shape.idempotencyKey,
});
