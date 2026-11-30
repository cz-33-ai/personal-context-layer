import { z } from "zod";
import { acceptanceCorrectionReviewSchema } from "./acceptance-correction";
const ref = acceptanceCorrectionReviewSchema.shape.future;
export const recordAcceptanceCorrectionSchema =
  acceptanceCorrectionReviewSchema.extend({
    intent: z.literal("record_interpretation"),
    idempotencyKey: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[\w:.-]+$/),
  });
export type RecordAcceptanceCorrection = z.infer<
  typeof recordAcceptanceCorrectionSchema
>;
export const interpretationCorrectionSchema = z.strictObject({
  policyVersion: z.literal("acceptance-interpretation-correction-1"),
  effect: z.literal("retire_interpretation_only"),
  future: ref,
  original: ref,
  evidence: ref,
  member: ref,
  differentDecision: ref,
  sourceId: z.string().regex(/^bizsource_[0-9a-f-]{36}$/),
  originalDigest: z.string().regex(/^[a-f0-9]{64}$/),
  changes: acceptanceCorrectionReviewSchema.shape.changes,
  statement: acceptanceCorrectionReviewSchema.shape.statement,
  recordedAt: z.iso.datetime(),
  externalConsent: z.literal(false),
  realObligation: z.literal("unchanged"),
});
export type AcceptanceInterpretationCorrection = z.infer<
  typeof interpretationCorrectionSchema
>;
export const interpretationCorrectionTitle = "本人纠正承接记录理解";
export function interpretationCorrectionText(
  c: AcceptanceInterpretationCorrection,
): string {
  const labels = {
    dueAt: "日期",
    deliverable: "交付物",
    completionCriterion: "完成标准",
    responsible: "准确责任人物引用",
    strength: "强度",
    changeAuthority: "变更权威",
    completionEvidence: "完成证据要求",
  };
  return [
    "本人认为记录理解有误；仅本人报告，未独立核实。",
    "旧解释退出当前使用；原承诺沿革保留，不表示现实承诺取消、解除、完成或另一方同意新条款。",
    ...c.changes.map(
      (v) =>
        `${labels[v.field]}：原记录 ${JSON.stringify(v.expected)}；本人认为应为 ${JSON.stringify(v.proposed)}`,
    ),
    `本人说明：${c.statement}`,
  ].join("\n");
}
