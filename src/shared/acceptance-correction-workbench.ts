import { z } from "zod";
import {
  acceptanceCorrectionReviewSchema,
  type AcceptanceCorrectionReview,
  type AcceptanceCorrectionComparison,
} from "./acceptance-correction";
import type { MemoryRecord, PublishedContext } from "./context-layer";
import type {
  AcceptanceSupportOriginal,
  AcceptanceSupportChoice,
} from "./acceptance-support";
import { currentSupportOriginal } from "./acceptance-support-review";
export const correctionMembersRequestSchema =
  acceptanceCorrectionReviewSchema.pick({ input: true, future: true });
export type CorrectionMembersRequest = z.infer<
  typeof correctionMembersRequestSchema
>;
export interface CorrectionMembers {
  policyVersion: "acceptance-correction-members-1";
  purpose: "person_selection_only";
  permission: "none";
  canApply: false;
  complete: true;
  request: CorrectionMembersRequest;
  members: MemoryRecord[];
}
export function correctionSame(a: unknown, b: unknown): boolean {
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, stable(v)]),
          )
        : v;
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}
export const correctionLabels = {
  dueAt: "日期",
  deliverable: "交付物",
  completionCriterion: "完成标准",
  responsible: "责任人物",
  strength: "强度",
  changeAuthority: "变更约定",
  completionEvidence: "完成依据",
};
export type CorrectionField = keyof typeof correctionLabels;
export function correctionExpected(
  future: MemoryRecord,
  field: CorrectionField,
): unknown {
  const p = future.payload;
  if (p.kind !== "future_item" || !p.terms) throw Error("缺少准确原条款。");
  return field === "dueAt"
    ? p.dueAt
    : field === "responsible"
      ? p.terms.responsible.entity && {
          objectId: p.terms.responsible.entity.objectId,
          revision: p.terms.responsible.entity.revision,
        }
      : p.terms[field];
}
export function correctionDraft(
  input: AcceptanceCorrectionReview,
): AcceptanceCorrectionReview {
  const r = acceptanceCorrectionReviewSchema.parse(input);
  for (const c of r.changes)
    if (
      correctionSame(c.expected, c.proposed) ||
      (c.field === "dueAt" &&
        c.expected &&
        c.proposed &&
        Date.parse(c.expected) === Date.parse(c.proposed))
    )
      throw Error("拟值与原值相同，请填写实际需要纠正的理解。");
  if (new TextEncoder().encode(JSON.stringify(r)).length > 32768)
    throw Error(
      "完整更正命令超过本次请求容量，请减少本次字段长度；不会裁剪发送。",
    );
  return r;
}
export function currentCorrectionMembers(
  value: unknown,
  request: CorrectionMembersRequest,
  context: PublishedContext,
): value is CorrectionMembers {
  try {
    const r = value as CorrectionMembers;
    return (
      r.policyVersion === "acceptance-correction-members-1" &&
      r.purpose === "person_selection_only" &&
      r.permission === "none" &&
      r.canApply === false &&
      r.complete === true &&
      context.scope === request.input.scope &&
      context.contextId === request.input.context.contextId &&
      context.freshnessToken === request.input.context.freshnessToken &&
      context.freshness === "current" &&
      context.queryComplete &&
      correctionSame(r.request, request) &&
      Array.isArray(r.members) &&
      r.members.length <= 32 &&
      new Set(r.members.map((m) => m.id)).size === r.members.length &&
      new TextEncoder().encode(JSON.stringify(r)).length <= 65536 &&
      r.members.every(
        (m) =>
          m.scope === request.input.scope &&
          !m.superseded &&
          m.dependenciesValid &&
          m.payload.kind === "entity" &&
          m.payload.entityType === "person" &&
          context.selectedRefs.some(
            (ref) => ref.objectId === m.id && ref.revision === m.revision,
          ),
      )
    );
  } catch {
    return false;
  }
}
export function currentCorrectionComparison(
  value: unknown,
  request: AcceptanceCorrectionReview,
  original: AcceptanceSupportOriginal,
  choice: AcceptanceSupportChoice,
  context: PublishedContext,
  started: number,
  now: number,
): value is AcceptanceCorrectionComparison {
  try {
    const r = value as AcceptanceCorrectionComparison;
    const comparable = (p: AcceptanceSupportOriginal["comparison"]) => ({
      ...p,
      future: { ...p.future, dependenciesValid: false },
      event: { ...p.event, dependenciesValid: false },
    });
    return (
      context.scope === request.input.scope &&
      context.contextId === request.input.context.contextId &&
      context.freshnessToken === request.input.context.freshnessToken &&
      context.freshness === "current" &&
      context.queryComplete &&
      Number.isFinite(started) &&
      now >= started &&
      now < started + 10000 &&
      now < Date.parse(context.expiresAt) &&
      r.policyVersion === "acceptance-correction-comparison-1" &&
      r.purpose === "controlled_correction_comparison_only" &&
      r.permission === "none" &&
      r.canApply === false &&
      r.sourceAuthentication === "not_checked" &&
      r.qualificationRegistered === false &&
      r.ownerStatementStored === false &&
      r.effectWriteImplemented === false &&
      r.requiresNewSignedMaterialForEffect === true &&
      r.assessment === "owner_interpretation_claim_only" &&
      correctionSame(r.request, correctionDraft(request)) &&
      currentSupportOriginal(
        { ...original, comparison: r.comparison },
        request.input,
        choice,
      ) &&
      correctionSame(
        comparable(r.comparison),
        comparable(original.comparison),
      ) &&
      r.request.changes.every((c) =>
        correctionSame(
          c.expected,
          correctionExpected(original.comparison.future, c.field),
        ),
      ) &&
      Array.isArray(r.proposedMembers) &&
      r.proposedMembers.length ===
        request.changes.filter((c) => c.field === "responsible").length &&
      r.proposedMembers.every(
        (m) =>
          request.changes.some(
            (c) =>
              c.field === "responsible" &&
              c.proposed.objectId === m.id &&
              c.proposed.revision === m.revision,
          ) &&
          m.scope === request.input.scope &&
          !m.superseded &&
          m.dependenciesValid &&
          m.payload.kind === "entity" &&
          m.payload.entityType === "person" &&
          context.selectedRefs.some(
            (ref) => ref.objectId === m.id && ref.revision === m.revision,
          ),
      ) &&
      new TextEncoder().encode(JSON.stringify(r)).length <= 262144
    );
  } catch {
    return false;
  }
}
const resultSchema = z.strictObject({
  policyVersion: z.literal("acceptance-interpretation-report-consumption-1"),
  permission: z.literal("none"),
  canApply: z.literal(false),
  sourceAuthentication: z.literal("not_checked"),
  externalConsent: z.literal(false),
  realObligation: z.literal("unchanged"),
  qualificationRegistered: z.literal(false),
  purpose: z.enum(["owner_interpretation_report_only", "history_locator_only"]),
  status: z.enum(["recorded", "history_found", "history_deleted"]),
  report: z.strictObject({
    objectId: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[\w:.-]+$/),
    revision: z.literal(1),
  }),
  duplicate: z.boolean(),
  ownerStatementStored: z.literal(true).optional(),
});
export type CorrectionLocated = z.infer<typeof resultSchema>;
export function correctionLocated(
  value: unknown,
  historyOnly = false,
): value is CorrectionLocated {
  const p = resultSchema.safeParse(value);
  if (!p.success) return false;
  const r = p.data;
  return r.status === "recorded"
    ? !historyOnly &&
        r.purpose === "owner_interpretation_report_only" &&
        r.ownerStatementStored === true &&
        !r.duplicate
    : r.purpose === "history_locator_only" && r.duplicate;
}
