import type { ContextReadReference, MemoryRef } from "./context-layer";

export interface ArtifactOutcomeInput {
  scope: string;
  context: ContextReadReference;
  target: MemoryRef;
  operationId: string;
  kind: "generated_artifact";
  artifact: { title: string; text: string };
  idempotencyKey: string;
}
export interface ArtifactReviewInput {
  scope: string;
  outcomeId: string;
  baseRevision: number;
  context: ContextReadReference;
  decision: "accept_artifact" | "request_changes";
  note: string;
  idempotencyKey: string;
}
export interface OutcomeReceipt {
  outcomeId: string;
  revision: number;
  status: "recorded" | "reviewed";
  duplicate: boolean;
}
export interface OutcomeView {
  outcomeId: string;
  revision: number;
  target: MemoryRef;
  validity: "current" | "needs_recheck" | "target_completed";
  reviewDecision: ArtifactReviewInput["decision"] | null;
  attribution: "agent_generated" | "owner_generated";
  completionEffect: "none";
  artifact?: ArtifactOutcomeInput["artifact"];
  completionCriterion?: string;
  reviewNote?: string;
}

/** Owner channel only: reports that the entire current criterion was met. */
export interface ReportedCompletionInput {
  assessment: "criterion_fulfilled";
  scope: string;
  context: ContextReadReference;
  target: MemoryRef;
  criterion: string;
  statement: string;
  operationId: string;
  idempotencyKey: string;
}
export interface ReportedFutureWrite extends Omit<
  ReportedCompletionInput,
  "context"
> {
  resultEvent: MemoryRef;
}
export interface CompletionReceipt {
  closureId: string;
  status: "closed";
  target: MemoryRef;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
  duplicate: boolean;
}
export function reportedCompletionText(
  target: MemoryRef,
  criterion: string,
  statement: string,
): string {
  return `本人报告完成事项 ${target.objectId}@${target.revision}\n完成标准：${criterion}\n结果说明：${statement}\n证据等级：本人报告，未独立核验。`;
}
