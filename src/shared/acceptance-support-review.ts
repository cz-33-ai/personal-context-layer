import type { InspectFutureHandover } from "./future-handover";
import type { MemoryRef } from "./context-layer";
import type {
  AcceptanceSupportChoice,
  AcceptanceSupportChoices,
  AcceptanceSupportReviewResult,
  AcceptanceSupportRegistration,
  AcceptanceSupportOriginal,
} from "./acceptance-support";
import { sameHandoverFrame } from "./standard-effect-review";
const same = (a: MemoryRef | undefined, b: MemoryRef) =>
  !!a && a.objectId === b.objectId && a.revision === b.revision;
export const supportChoiceKey = (c: AcceptanceSupportChoice) =>
  JSON.stringify(c.future);
export function currentSupportChoices(
  r: AcceptanceSupportChoices,
  input: InspectFutureHandover,
): boolean {
  return (
    r.policyVersion === "acceptance-support-effects-1" &&
    r.purpose === "historical_effect_selection_only" &&
    r.permission === "none" &&
    r.canApply === false &&
    r.complete === true &&
    sameHandoverFrame(r.input, input) &&
    Array.isArray(r.effects) &&
    r.effects.length <= 32 &&
    new Set(r.effects.map(supportChoiceKey)).size === r.effects.length &&
    r.effects.every(
      (c) =>
        c.future.revision === 1 &&
        c.event.revision === 1 &&
        !!c.subject &&
        Number.isFinite(Date.parse(c.acceptedAt)) &&
        Number.isFinite(Date.parse(c.effectiveAt)) &&
        Number.isFinite(Date.parse(c.firstEvidenceWindow.observedAt)) &&
        Number.isFinite(Date.parse(c.firstEvidenceWindow.validUntil)) &&
        [
          "first_window_current",
          "independent_support_current",
          "historical_effect_not_current",
        ].includes(c.support),
    )
  );
}
export function currentAcceptanceSupportReview(
  r: AcceptanceSupportReviewResult,
  input: InspectFutureHandover,
  choice: AcceptanceSupportChoice,
  now: number,
): boolean {
  const p = r.preview,
    end = Date.parse(r.validUntil ?? "");
  if (
    !p ||
    r.policyVersion !== "acceptance-support-review-1" ||
    r.purpose !== "acceptance_support_review_only" ||
    r.status !== "reviewed" ||
    r.permission !== "none" ||
    r.canApply !== false ||
    r.qualificationRegistered !== false ||
    !Number.isFinite(now) ||
    !Number.isFinite(end) ||
    end <= now ||
    end > now + 10000 ||
    p.role !== "historical_effect_not_current" ||
    !sameHandoverFrame(p.input, input)
  )
    return false;
  return supportComparisonMatches(p, input, choice);
}
/** Display binding only. Historical original material never becomes a current review. */
function supportComparisonMatches(
  p: NonNullable<AcceptanceSupportReviewResult["preview"]>,
  input: InspectFutureHandover,
  choice: AcceptanceSupportChoice,
): boolean {
  const a =
    p.future.payload.kind === "future_item"
      ? p.future.payload.acceptance
      : null;
  const source =
    p.event.sourceEvidence?.length === 1 ? p.event.sourceEvidence[0] : null;
  return (
    p.original.id === input.target.objectId &&
    p.original.revision === input.target.revision &&
    p.original.payload.kind === "future_item" &&
    p.original.payload.status === "open" &&
    !p.original.payload.acceptance &&
    p.member.id === input.member.objectId &&
    p.member.revision === input.member.revision &&
    p.future.id === choice.future.objectId &&
    p.future.revision === choice.future.revision &&
    p.event.id === choice.event.objectId &&
    p.event.revision === choice.event.revision &&
    !!a &&
    same(a.original, input.target) &&
    same(a.member, input.member) &&
    same(a.evidence, choice.event) &&
    a.originalObligation === "retained" &&
    a.independentBusinessFactVerification === false &&
    source?.kind === "business_source" &&
    source.sourceId === p.sourceId &&
    source.originalDigest === p.originalDigest &&
    source.acceptedAt === choice.acceptedAt &&
    source.effectiveAt === choice.effectiveAt &&
    source.observedAt === choice.firstEvidenceWindow.observedAt &&
    source.validUntil === choice.firstEvidenceWindow.validUntil &&
    same(source.differentDecision, a.differentDecision) &&
    p.differentDecision.id === a.differentDecision.objectId &&
    p.differentDecision.revision === a.differentDecision.revision &&
    p.sources.length > 0 &&
    !!p.originalBase64 &&
    /^[a-f0-9]{64}$/.test(p.originalDigest)
  );
}
export function supportRegistrationLocated(
  r: AcceptanceSupportRegistration,
): boolean {
  return (
    r.policyVersion === "existing-acceptance-support-1" &&
    r.permission === "none" &&
    r.canApply === false &&
    ["registered", "already_registered"].includes(r.status) &&
    r.purpose ===
      (r.status === "registered"
        ? "existing_effect_current_support_only"
        : "history_locator_only") &&
    /^support_[0-9a-f-]{36}$/.test(r.supportId ?? "") &&
    Number.isFinite(Date.parse(r.registeredAt ?? "")) &&
    Date.parse(r.validUntil ?? "") > Date.parse(r.registeredAt ?? "") &&
    Date.parse(r.validUntil ?? "") - Date.parse(r.registeredAt ?? "") <= 30000
  );
}

export function currentSupportOriginal(
  r: AcceptanceSupportOriginal,
  input: InspectFutureHandover,
  choice: AcceptanceSupportChoice,
): boolean {
  return (
    r.policyVersion === "acceptance-support-original-1" &&
    r.purpose === "historical_effect_comparison_only" &&
    r.permission === "none" &&
    r.canApply === false &&
    r.qualificationRegistered === false &&
    r.comparison.role === "historical_effect_not_current" &&
    sameHandoverFrame(r.comparison.input, input) &&
    supportComparisonMatches(r.comparison, input, choice)
  );
}

export function supportRegistrationRejected(
  r: AcceptanceSupportRegistration,
): boolean {
  return (
    r.policyVersion === "existing-acceptance-support-1" &&
    r.purpose === "existing_effect_current_support_only" &&
    r.permission === "none" &&
    r.canApply === false &&
    r.status === "blocked" &&
    !r.supportId
  );
}
