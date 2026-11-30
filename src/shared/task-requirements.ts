import type { MemoryRef } from "./context-layer";
export const taskFieldLabels = {
  responsibility: "明确责任对象（不证明接手）",
  occurrence: "明确当前现实轮次",
  strength: "明确约束强度",
  deadline: "确定日期",
  completion_criterion: "明确完成标准",
  completion_evidence: "明确完成证据要求",
  change_authority: "明确变更条件（不证明同意）",
  self_change: "本人可单方调整的个人计划",
  self_completion: "标准明确、可由本人报告完成",
} as const;
export type TaskField = keyof typeof taskFieldLabels;
export interface FutureTaskRequirement {
  target: MemoryRef;
  fields: TaskField[];
}
export type TaskGapReason =
  | "target_unavailable"
  | "field_unresolved"
  | "self_authority_unavailable"
  | "content_unavailable"
  | "query_incomplete";
export interface TaskAssessment {
  policyVersion: "explicit-future-fields-1";
  status: "meets_declared_requirements" | "blocked" | "not_evaluated";
  permission: "none";
  blockers: ("query_incomplete" | "content_unavailable")[];
  checks: {
    target: MemoryRef;
    fields: TaskField[];
    missing: { field: TaskField | "target"; reason: TaskGapReason }[];
  }[];
}
