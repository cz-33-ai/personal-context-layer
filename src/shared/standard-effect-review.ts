import type { InspectFutureHandover } from "./future-handover";
import type {
  StandardEffect,
  StandardEffectPreview,
} from "./standard-effect-preview";
export function sameHandoverFrame(
  a: InspectFutureHandover,
  b: InspectFutureHandover,
): boolean {
  return (
    a.scope === b.scope &&
    a.writeEpoch === b.writeEpoch &&
    a.target.objectId === b.target.objectId &&
    a.target.revision === b.target.revision &&
    a.member.objectId === b.member.objectId &&
    a.member.revision === b.member.revision &&
    a.context.contextId === b.context.contextId &&
    a.context.freshnessToken === b.context.freshnessToken
  );
}
export function currentStandardEffectReview(
  result: StandardEffectPreview,
  input: InspectFutureHandover,
  effect: StandardEffect,
  sourceId: string,
  standardSourceId: string,
  now: number,
): boolean {
  const p = result.preview,
    end = Date.parse(result.validUntil ?? "");
  return (
    !!p &&
    result.policyVersion === "standard-effect-preview-1" &&
    result.status === "reviewed" &&
    result.purpose === "standard_effect_review_only" &&
    result.permission === "none" &&
    result.canApply === false &&
    result.atomicCommitImplemented === false &&
    result.independentBusinessFactVerification === false &&
    Number.isFinite(now) &&
    Number.isFinite(end) &&
    end > now &&
    end <= now + 10000 &&
    sameHandoverFrame(p.input, input) &&
    p.effect === effect &&
    p.business.sourceId === sourceId &&
    p.standard.sourceId === standardSourceId &&
    p.target.id === input.target.objectId &&
    p.target.revision === input.target.revision &&
    p.member.id === input.member.objectId &&
    p.member.revision === input.member.revision &&
    p.target.payload.kind === "future_item" &&
    p.target.payload.status === "open" &&
    !p.target.payload.acceptance &&
    p.sources.length > 0 &&
    !!p.business.originalBase64 &&
    !!p.standard.originalBase64 &&
    p.proposed.originalObligation ===
      (effect === "release_original_obligation" ? "released" : "retained") &&
    p.proposed.completion === "not_asserted" &&
    p.proposed.independentNewObligations === "unchanged"
  );
}
export function standardEffectExplanation(reason?: string): string {
  if (reason === "standard_declaration_already_recorded")
    return "这份标准已有声明沿革。无需重复登记；沿革不代表当前条件仍成立。";
  if (reason?.includes("late") || reason?.includes("expired"))
    return "核验窗口已结束，请重新核验。不会延长已有沿革的支撑期限。";
  if (reason?.includes("limit"))
    return "完整原文或来源超过本次容量，未返回部分结果。请缩小读取范围后重新核对。";
  return "当前材料或条件不足，请重新读取并核对所选业务材料和标准。原义务未因此改变。";
}
