import { z } from "zod";
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const nonempty = (max: number) => z.string().trim().min(1).max(max);
export const futureReviewTargetSchema = z.strictObject({
  scope: nonempty(160),
  target: z.strictObject({
    objectId: identifier,
    revision: z.number().int().positive().max(2147483647),
  }),
});
export const reviewFutureCandidateSchema = futureReviewTargetSchema.extend({
  assessment: z.literal("clarify_interpretation"),
  writeEpoch: z.number().int().positive().max(2147483646),
  reviewToken: z.string().regex(/^[a-f0-9]{64}$/),
  context: z.strictObject({
    contextId: z.uuid(),
    freshnessToken: z.string().regex(/^[\w-]{43}$/),
  }),
  responsibility: z.enum(["self", "source_person", "unresolved"]),
  occurrence: z.enum(["this_item", "unresolved"]),
  strength: z.enum([
    "plan",
    "intention",
    "commitment",
    "expectation",
    "unresolved",
  ]),
  changeAuthority: z.enum(["self", "agreement_required", "unresolved"]),
  completionCriterion: nonempty(4000).nullable(),
  completionEvidence: z.enum(["user_report", "verified_receipt", "unresolved"]),
  deadline: z
    .strictObject({
      expression: z.string().regex(/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?$/),
      timezone: z.string().regex(/^(?:UTC|Z|[+-]\d{2}:\d{2})$/),
    })
    .nullable(),
  statement: nonempty(2000),
  idempotencyKey: identifier,
});
export const changeFutureDateSchema = futureReviewTargetSchema.extend({
  writeEpoch: reviewFutureCandidateSchema.shape.writeEpoch,
  context: reviewFutureCandidateSchema.shape.context,
  mode: z.enum(["source_correction", "real_change", "pending_agreement"]),
  deadline: reviewFutureCandidateSchema.shape.deadline.unwrap(),
  statement: nonempty(2000),
  idempotencyKey: identifier,
});

export const inspectFutureFieldsSchema = futureReviewTargetSchema.extend({
  writeEpoch: reviewFutureCandidateSchema.shape.writeEpoch,
  context: reviewFutureCandidateSchema.shape.context,
});
export const reviewFutureFieldsSchema = reviewFutureCandidateSchema.omit({
  responsibility: true,
  deadline: true,
});
