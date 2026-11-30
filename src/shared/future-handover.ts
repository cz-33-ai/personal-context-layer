import type { CommitReceipt, MemoryRef } from "./context-layer";
import type { FutureCandidateReview } from "./future-review";
import type { InspectFutureFields } from "./future-fields";
export interface FutureHandoverBasis {
  policyVersion: "future-handover-report-1";
  member: MemoryRef;
  decisionEvent: MemoryRef;
  effectiveAt: string;
  acceptance: "reported_accepted" | "unresolved";
  originalRelease: "reported_released" | "unresolved";
  releaseCondition: string | null;
  evidenceKind: "user_report";
  independentVerification: false;
}
export interface InspectFutureHandover extends InspectFutureFields {
  member: MemoryRef;
}
export type FutureHandoverReview = Omit<
  FutureCandidateReview,
  "policyVersion"
> & {
  policyVersion: "future-handover-report-1";
  purpose: "handover";
  member: import("./context-layer").MemoryRecord;
};
export interface ReviewFutureHandover extends InspectFutureHandover {
  assessment: "report_handover";
  reviewToken: string;
  effectiveAt: string;
  acceptance: FutureHandoverBasis["acceptance"];
  originalRelease: FutureHandoverBasis["originalRelease"];
  releaseCondition: string | null;
  statement: string;
  idempotencyKey: string;
}
export interface FutureHandoverReceipt {
  decision: CommitReceipt;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
}
export function handoverReportPrefix(
  input: Pick<
    FutureHandoverBasis,
    "effectiveAt" | "acceptance" | "originalRelease" | "releaseCondition"
  >,
): string {
  return [
    "本人报告现实接手（未独立核验）",
    `报告有效时间：${input.effectiveAt}`,
    `接手状态：${input.acceptance === "reported_accepted" ? "本人报告已接手，尚未核实" : "仍未决"}`,
    `原责任解除：${input.originalRelease === "reported_released" ? "本人报告已解除，尚未核实" : "仍未决"}`,
    `解除条件：${input.releaseCondition ?? "未明确"}`,
    "报告不替第三方承诺；原责任保留，不自动转移、解除、完成或授予权限。",
    "本人说明：",
  ].join("\n");
}
export function matchesHandoverReport(
  input: Parameters<typeof handoverReportPrefix>[0],
  text: string,
): boolean {
  const prefix = handoverReportPrefix(input),
    statement = text.slice(prefix.length);
  return (
    text.startsWith(prefix) &&
    statement.trim().length > 0 &&
    statement.length <= 2000
  );
}
