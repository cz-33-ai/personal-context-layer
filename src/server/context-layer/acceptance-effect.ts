import type {
  BusinessSourceEvidenceRef,
  MemoryRecord,
  MemoryRef,
  FutureTerms,
} from "../../shared/context-layer";
import { hash } from "./common";
import {
  acceptanceSchema,
  businessSourceEvidenceSchema,
} from "./source-evidence-schema";
import { handoverTermsHash } from "./handover-evidence";
import { handoverOriginalResponsibleHash } from "./handover-business-evidence";
export const acceptanceEventTitle = "受信来源的独立承接声明";
export const acceptanceEventText =
  "来源声明准确人物接受独立新义务；原义务保留，未独立核实外部业务事实。";
export const acceptanceConfidence = () => ({
  band: "medium" as const,
  reasons: ["受信来源的准确承接声明；原义务保留，未独立核实外部业务事实。"],
});
/** Exact original event shape only. No current authentication or reusable permit. */
export function acceptanceEventSource(
  event: MemoryRecord,
): BusinessSourceEvidenceRef | null {
  try {
    if (
      event.revision !== 1 ||
      event.payload.kind !== "event" ||
      event.sourceRefs.length ||
      event.sourceEvidence?.length !== 1
    )
      return null;
    const source = businessSourceEvidenceSchema.parse(event.sourceEvidence[0]);
    if (
      hash(event.payload) !==
        hash({
          kind: "event",
          title: acceptanceEventTitle,
          text: acceptanceEventText,
          occurredAt: source.acceptedAt,
          attribution: "other",
        }) ||
      hash(event.derivedFrom) !==
        hash([source.target, source.member, source.differentDecision])
    )
      return null;
    return source;
  } catch {
    return null;
  }
}
export function acceptedTerms(
  original: FutureTerms,
  member: MemoryRef,
): FutureTerms {
  const terms = structuredClone(original);
  delete terms.handoverBasis;
  delete terms.requirementsBasis;
  terms.responsible = {
    entity: { type: "member_ref", ...member },
    attribution: "other",
  };
  terms.changeAuthority = "unresolved";
  terms.completionEvidence = "unresolved";
  return terms;
}
/** Fixed installed envelope, also usable for raw-free tombstone archives. Not current trust. */
export function acceptedObligationShape(
  future: MemoryRecord,
  event?: MemoryRecord,
): boolean {
  try {
    if (
      future.revision !== 1 ||
      future.sourceRefs.length ||
      future.sourceEvidence?.length ||
      future.payload.kind !== "future_item" ||
      !future.payload.terms
    )
      return false;
    const p = future.payload,
      t = p.terms!,
      a = acceptanceSchema.parse(p.acceptance);
    if (
      future.id === a.original.objectId ||
      future.id === a.evidence.objectId ||
      a.original.objectId === a.evidence.objectId
    )
      return false;
    if (event) {
      const source = acceptanceEventSource(event);
      if (
        !source ||
        event.scope !== future.scope ||
        hash(a) !==
          hash({
            policyVersion: "handover-acceptance-1",
            original: source.target,
            evidence: { objectId: event.id, revision: event.revision },
            member: source.member,
            differentDecision: source.differentDecision,
            effectiveAt: source.effectiveAt,
            originalObligation: "retained",
            independentBusinessFactVerification: false,
          })
      )
        return false;
    }
    const dependencies = [
      ...new Map(
        [
          a.evidence,
          a.original,
          a.member,
          a.differentDecision,
          ...[t.project, t.recipient].filter(
            (r): r is NonNullable<typeof r> => r !== null,
          ),
        ].map((r) => [
          r.objectId,
          { objectId: r.objectId, revision: r.revision },
        ]),
      ).values(),
    ];
    return (
      hash(p) ===
        hash({
          kind: "future_item",
          subject: p.subject,
          value: p.value,
          dueAt: p.dueAt,
          status: "open",
          terms: t,
          epistemicKind: "reported",
          confidence: acceptanceConfidence(),
          acceptance: a,
        }) && hash(future.derivedFrom) === hash(dependencies)
    );
  } catch {
    return false;
  }
}
/** Original installed pair only; expired support and invalid current dependencies remain invalid. */
export function exactAcceptedObligation(
  future: MemoryRecord,
  original: MemoryRecord,
  event: MemoryRecord,
): boolean {
  try {
    const source = acceptanceEventSource(event);
    if (
      !source ||
      !acceptedObligationShape(future, event) ||
      future.scope !== original.scope ||
      original.payload.kind !== "future_item" ||
      original.payload.status !== "open" ||
      original.payload.acceptance ||
      original.payload.release ||
      !original.payload.terms ||
      future.payload.kind !== "future_item"
    )
      return false;
    const t = original.payload.terms;
    return (
      hash(source.target) ===
        hash({ objectId: original.id, revision: original.revision }) &&
      handoverTermsHash(t) === source.termsHash &&
      handoverOriginalResponsibleHash(t.responsible) ===
        source.originalResponsibleHash &&
      !!t.responsible.entity &&
      !t.responsible.basis?.group &&
      t.occurrenceStatus !== "unresolved" &&
      !!t.deliverable &&
      !!t.completionCriterion &&
      !!t.handoverBasis &&
      hash(t.handoverBasis.member) === hash(source.member) &&
      t.handoverBasis.effectiveAt === source.effectiveAt &&
      hash(future.payload.terms) === hash(acceptedTerms(t, source.member)) &&
      future.payload.subject === original.payload.subject &&
      future.payload.value === original.payload.value &&
      future.payload.dueAt === original.payload.dueAt
    );
  } catch {
    return false;
  }
}
