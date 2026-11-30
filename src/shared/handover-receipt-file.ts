import { z } from "zod";
import type { CheckHandoverEvidence } from "./handover-evidence";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  time = z.iso.datetime({ offset: true }),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  ref = z.strictObject({
    objectId: id,
    revision: z.number().int().positive().max(2147483647),
  });
export const sourceReceiptSchema = z
  .strictObject({
    policyVersion: z.literal("handover-source-receipt-1"),
    receiptId: id,
    issuerId: id,
    keyId: id,
    ownerId: id,
    scope: z.string().trim().min(1).max(160),
    target: ref,
    termsHash: digest,
    effectiveAt: time,
    issuedAt: time,
    expiresAt: time,
    acceptance: z.strictObject({ principalId: id, member: ref }).optional(),
    originalRelease: z
      .strictObject({ principalId: id, condition: z.string().min(1).max(1000) })
      .optional(),
  })
  .refine((r) => !!(r.acceptance || r.originalRelease));
export const handoverReceiptEnvelopeSchema = z.strictObject({
  payload: sourceReceiptSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export function parseHandoverReceiptText(
  text: string,
): CheckHandoverEvidence["receipt"] {
  if (new TextEncoder().encode(text).byteLength > 16384)
    throw Error("凭据文件超过可核验容量，请向来源服务获取一份完整的小文件。");
  try {
    return handoverReceiptEnvelopeSchema.parse(JSON.parse(text));
  } catch {
    throw Error("凭据文件格式不符合要求，请选择来源服务给出的签名凭据。");
  }
}
export function handoverEvidenceExplanation(
  reason: import("./handover-evidence").HandoverEvidenceResult["reason"],
): string {
  const messages = {
    provider_unavailable:
      "外部来源尚未连接。请联系来源维护者完成连接，再重新核验；本人报告仍保留。",
    invalid_source: "来源授权或凭据期限不符合要求。请向来源服务获取当前凭据。",
    invalid_signature: "凭据签名未通过。请重新获取原始凭据文件。",
    binding_mismatch:
      "凭据与当前事项、人物或条件不一致。请重新读取，再获取对应凭据。",
    principal_not_authorized:
      "签署者没有这项接手或解除条件的当前授权。请联系来源维护者核对。",
    lifecycle_unavailable: "无法取得来源的最新有效状态。请稍后重新核验。",
    control_changed: "核验期间来源授权已变化。请重新读取并核验。",
    control_unregistered:
      "当前来源授权尚未通过连接登记。请联系来源维护者核对。",
    receipt_retired: "这份观察记录已退出或过期。请获取新的凭据并重新读取。",
    receipt_conflict:
      "同一凭据编号已有不同内容或依据。请获取新的凭据，不要覆盖旧记录。",
    receipt_limit: "此账户已达到凭据观察容量，无法登记。请联系服务维护者处理。",
  };
  return reason ? messages[reason] : "本次核验未能匹配全部依据，请重新读取。";
}
/** The first observation deadline remains binding even after a fresh idempotent check. */
export function handoverEvidenceDeadline(
  result: import("./handover-evidence").HandoverReceiptRecordResult | null,
): number | null {
  if (result?.status !== "matched_source_claims" || !result.validUntil)
    return null;
  const values = [
    Date.parse(result.validUntil),
    ...(result.record ? [Date.parse(result.record.expiresAt)] : []),
  ];
  return values.every(Number.isFinite) ? Math.min(...values) : null;
}
