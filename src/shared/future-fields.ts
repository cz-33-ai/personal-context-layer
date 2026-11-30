import type {
  FutureCandidateReview,
  ReviewFutureCandidate,
  FutureCandidateReviewReceipt,
} from "./future-review";
export type InspectFutureFields = Pick<
  ReviewFutureCandidate,
  "scope" | "target" | "writeEpoch" | "context"
>;
export type ReviewFutureFields = Omit<
  ReviewFutureCandidate,
  "responsibility" | "deadline"
>;
export type FutureFieldReview = FutureCandidateReview & {
  purpose: "existing_fields";
};
export type FutureFieldReceipt = FutureCandidateReviewReceipt;
export function futureFieldReviewText(input: ReviewFutureFields): string {
  return [
    "本人核对现有事项的记录理解（未独立核验）",
    input.occurrence === "this_item"
      ? "本人报告该项对应当前这一轮；不合并其他来源轮次。"
      : "现实轮次仍未决。",
    `强度：${{ plan: "计划", intention: "意向", commitment: "承诺", expectation: "期待", unresolved: "未决" }[input.strength]}`,
    `完成标准：${input.completionCriterion ?? "未明确"}`,
    `变更权威：${{ self: "本人个人计划可单方调整", agreement_required: "需要同意，尚未确认", unresolved: "未决" }[input.changeAuthority]}`,
    `完成证据要求：${{ user_report: "本人报告，未独立核验", verified_receipt: "需要核验回执，尚未取得", unresolved: "未决" }[input.completionEvidence]}`,
    "原责任归属、日期与引用依据保留；不报告接手、同意或完成。",
    input.statement,
  ].join("\n");
}
