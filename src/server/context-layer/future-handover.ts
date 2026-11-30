import { z } from "zod";
import {
  futureReviewTargetSchema,
  inspectFutureFieldsSchema,
  reviewFutureCandidateSchema,
} from "./future-review-validation";
const ref = futureReviewTargetSchema.shape.target;
const fields = {
  effectiveAt: z.iso.datetime({ offset: true }),
  acceptance: z.enum(["reported_accepted", "unresolved"]),
  originalRelease: z.enum(["reported_released", "unresolved"]),
  releaseCondition: z.string().trim().min(1).max(1000).nullable(),
};
export const handoverBasisSchema = z
  .strictObject({
    policyVersion: z.literal("future-handover-report-1"),
    member: ref,
    decisionEvent: ref,
    ...fields,
    evidenceKind: z.literal("user_report"),
    independentVerification: z.literal(false),
  })
  .refine(
    (v) =>
      v.originalRelease !== "reported_released" || v.releaseCondition !== null,
    { message: "报告原责任解除时须明确解除条件。" },
  );
export const inspectHandoverSchema = inspectFutureFieldsSchema.extend({
  member: ref,
});
export const reviewHandoverSchema = inspectHandoverSchema
  .extend({
    assessment: z.literal("report_handover"),
    reviewToken: reviewFutureCandidateSchema.shape.reviewToken,
    ...fields,
    statement: reviewFutureCandidateSchema.shape.statement,
    idempotencyKey: reviewFutureCandidateSchema.shape.idempotencyKey,
  })
  .refine(
    (v) =>
      v.originalRelease !== "reported_released" || v.releaseCondition !== null,
    { message: "报告原责任解除时须明确解除条件。" },
  );
