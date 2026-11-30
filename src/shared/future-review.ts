import type {
  ContextReadReference,
  MemoryRef,
  MemoryRecord,
  EvidenceRef,
  CommitReceipt,
} from "./context-layer";
export interface FutureCandidateReview {
  policyVersion: "future-owner-review-1";
  writeEpoch: number;
  token: string;
  target: MemoryRecord;
  sources: EvidenceRef[];
}
export interface ReviewFutureCandidate {
  assessment: "clarify_interpretation";
  scope: string;
  writeEpoch: number;
  target: MemoryRef;
  reviewToken: string;
  context: ContextReadReference;
  responsibility: "self" | "source_person" | "unresolved";
  occurrence: "this_item" | "unresolved";
  strength: "plan" | "intention" | "commitment" | "expectation" | "unresolved";
  changeAuthority: "self" | "agreement_required" | "unresolved";
  completionCriterion: string | null;
  completionEvidence: "user_report" | "verified_receipt" | "unresolved";
  deadline: { expression: string; timezone: string } | null;
  statement: string;
  idempotencyKey: string;
}
export interface FutureCandidateReviewReceipt {
  review: CommitReceipt;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
}
/** A bounded structured expression from the owner, not a model-generated confirmation. */
export function futureCandidateReviewText(
  input: ReviewFutureCandidate,
): string {
  const responsibility = {
    self: "本人",
    source_person: "此候选引用的来源人物",
    unresolved: "未知",
  };
  const strength = {
    plan: "计划",
    intention: "意愿",
    commitment: "承诺表达",
    expectation: "期待",
    unresolved: "未知",
  };
  const authority = {
    self: "本人可单方调整的个人计划",
    agreement_required: "需对方同意",
    unresolved: "未知",
  };
  const evidence = {
    user_report: "本人报告，未独立核验",
    verified_receipt: "仍需外部可核验回执",
    unresolved: "未知",
  };
  return `本人核对事项记录 ${input.target.objectId}@${input.target.revision}\n此次仅澄清记录的理解，不宣称现实改期或第三方接手。\n责任：${responsibility[input.responsibility]}\n现实轮次：${input.occurrence === "this_item" ? "明确为此项的当前这一轮" : "未知"}\n强度：${strength[input.strength]}\n变更条件：${authority[input.changeAuthority]}\n完成标准：${input.completionCriterion ?? "未知"}\n完成证据要求：${evidence[input.completionEvidence]}\n日期：${input.deadline?.expression ?? "未知"}\n固定时区偏移：${input.deadline?.timezone ?? "未知"}\n本人说明：${input.statement}\n证据等级：本人报告，未独立核验。`;
}

export interface ChangeFutureDate {
  scope: string;
  writeEpoch: number;
  target: MemoryRef;
  context: ContextReadReference;
  mode: "source_correction" | "real_change" | "pending_agreement";
  deadline: { expression: string; timezone: string };
  statement: string;
  idempotencyKey: string;
}
export interface FutureDateReceipt {
  decision: CommitReceipt;
  result: MemoryRef;
  mode: ChangeFutureDate["mode"];
  evidenceKind: "user_report";
  independentVerification: false;
}
export function futureDateText(input: ChangeFutureDate): string {
  const mode = {
    source_correction: "纠正记录中的日期理解，不表示现实改期",
    real_change: "本人调整本轮个人计划的日期",
    pending_agreement: "提出新日期，等待对方同意，原约定继续有效",
  };
  return `本人登记事项日期 ${input.target.objectId}@${input.target.revision}\n模式：${mode[input.mode]}\n新日期：${input.deadline.expression}\n固定时区偏移：${input.deadline.timezone}\n本人说明：${input.statement}\n证据等级：本人报告，未独立核验。`;
}
