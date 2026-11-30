import type {
  AcceptanceCorrectionReview,
  AcceptanceCorrectionComparison,
} from "../../shared/acceptance-correction";
import type { AcceptanceSupportOriginal } from "../../shared/acceptance-support";
import type { MemoryRecord } from "../../shared/context-layer";
import { DomainError } from "../core";
import { hash } from "./common";
/** Field comparison of a separately checked origin; never authority to change it. */
export function compareAcceptanceCorrection(
  request: AcceptanceCorrectionReview,
  original: AcceptanceSupportOriginal,
  proposedMembers: MemoryRecord[],
): AcceptanceCorrectionComparison {
  const future = original.comparison.future,
    p = future.payload;
  if (
    p.kind !== "future_item" ||
    !p.acceptance ||
    !p.terms ||
    hash(request.input) !== hash(original.comparison.input) ||
    hash(request.future) !==
      hash({ objectId: future.id, revision: future.revision })
  )
    throw new DomainError(
      409,
      "准确原始事项已变化，请重新核对。",
      "acceptance_correction_conflict",
    );
  checkCorrectionChanges(future, request.changes);
  const result: AcceptanceCorrectionComparison = {
    policyVersion: "acceptance-correction-comparison-1",
    purpose: "controlled_correction_comparison_only",
    permission: "none",
    canApply: false,
    sourceAuthentication: "not_checked",
    qualificationRegistered: false,
    ownerStatementStored: false,
    effectWriteImplemented: false,
    request,
    assessment:
      request.intent === "record_interpretation"
        ? "owner_interpretation_claim_only"
        : "pending_agreement_only",
    requiresNewSignedMaterialForEffect: true,
    comparison: original.comparison,
    proposedMembers,
  };
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 262144)
    throw new DomainError(
      409,
      "完整条款与原文超过核对容量，不能裁剪。",
      "acceptance_correction_limit",
    );
  return result;
}

export function checkCorrectionChanges(
  future: MemoryRecord,
  changes: AcceptanceCorrectionReview["changes"],
) {
  const p = future.payload;
  if (p.kind !== "future_item" || !p.terms)
    throw new DomainError(
      409,
      "原字段不可用。",
      "acceptance_correction_conflict",
    );
  for (const c of changes) {
    const current =
      c.field === "dueAt"
        ? p.dueAt
        : c.field === "responsible"
          ? p.terms.responsible.entity && {
              objectId: p.terms.responsible.entity.objectId,
              revision: p.terms.responsible.entity.revision,
            }
          : p.terms[c.field];
    if (hash(current ?? null) !== hash(c.expected))
      throw new DomainError(
        409,
        "原字段与本次核对不一致，请重新查看准确原条款。",
        "acceptance_correction_expected_conflict",
      );
    if (
      hash(c.expected) === hash(c.proposed) ||
      (c.field === "dueAt" &&
        c.expected !== null &&
        c.proposed !== null &&
        Date.parse(c.expected) === Date.parse(c.proposed))
    )
      throw new DomainError(
        400,
        "拟改字段与原字段相同。",
        "acceptance_correction_no_change",
      );
  }
}
