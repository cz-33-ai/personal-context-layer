import type { CommitReceipt, MemoryRef } from "./context-layer";
import type { FutureCandidateReview } from "./future-review";
import type { InspectFutureFields } from "./future-fields";
export interface FutureRequirementsBasis {
  policyVersion: "future-requirements-1";
  decisionEvent: MemoryRef;
  changeAuthority: "agreement_required" | "unresolved";
  completionEvidence: "verified_receipt" | "unresolved";
  evidenceKind: "user_report";
  independentVerification: false;
}
export type InspectFutureRequirements = InspectFutureFields;
export type FutureRequirementsReview = Omit<
  FutureCandidateReview,
  "policyVersion"
> & { policyVersion: "future-requirements-1"; purpose: "requirements" };
export interface ReviewFutureRequirements extends InspectFutureRequirements {
  assessment: "clarify_requirements";
  reviewToken: string;
  changeAuthority: FutureRequirementsBasis["changeAuthority"];
  completionEvidence: FutureRequirementsBasis["completionEvidence"];
  statement: string;
  idempotencyKey: string;
}
export interface FutureRequirementsReceipt {
  decision: CommitReceipt;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
}
export function requirementsReportPrefix(
  input: Pick<
    FutureRequirementsBasis,
    "changeAuthority" | "completionEvidence"
  >,
): string {
  return [
    "本人声明外部事项证据要求（未独立核验）",
    `变更条件：${input.changeAuthority === "agreement_required" ? "需要对方同意，尚未确认同意成立" : "仍未决"}`,
    `完成证据要求：${input.completionEvidence === "verified_receipt" ? "需要核验回执，尚未取得或核验" : "仍未决"}`,
    "仅澄清要求；不确认接手、同意、回执成立、本人身份、原责任解除或完成。",
    "本人说明：",
  ].join("\n");
}
export function matchesRequirementsReport(
  input: Pick<
    FutureRequirementsBasis,
    "changeAuthority" | "completionEvidence"
  >,
  text: string,
): boolean {
  const prefix = requirementsReportPrefix(input),
    statement = text.slice(prefix.length);
  return (
    text.startsWith(prefix) &&
    statement.trim().length > 0 &&
    statement.length <= 2000
  );
}
