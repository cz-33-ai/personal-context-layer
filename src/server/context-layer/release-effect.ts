import { z } from "zod";
import type {
  MemoryRecord,
  ReleaseSourceEvidenceRef,
  StandardSourceEvidenceRef,
} from "../../shared/context-layer";
import { hash } from "./common";
import { releaseEvidenceReferenceSchema } from "./release-evidence-schema";
import { standardEvidenceReferenceSchema } from "./standard-evidence-schema";
const ref = z.strictObject({
    objectId: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[\w:.-]+$/),
    revision: z.number().int().positive(),
  }),
  time = z.iso.datetime({ offset: true });
export const obligationReleaseSchema = z.strictObject({
  policyVersion: z.literal("handover-release-1"),
  original: ref,
  evidence: ref,
  member: ref,
  effectiveAt: time,
  satisfiedAt: time,
  independentBusinessFactVerification: z.literal(false),
});
export const releaseEventTitle = "受信来源的原责任解除声明";
export const releaseEventText =
  "来源明确声明准确原义务解除；不是事项完成或新责任已接受，未独立核实外部业务事实。";
/** Exact installed pair and fixed nature; never an authentication or write permit. */
export function releaseEventPair(event: MemoryRecord): {
  business: ReleaseSourceEvidenceRef;
  standard: StandardSourceEvidenceRef;
} | null {
  try {
    if (
      event.payload.kind !== "event" ||
      event.payload.title !== releaseEventTitle ||
      event.payload.text !== releaseEventText ||
      event.payload.attribution !== "other" ||
      event.sourceRefs.length ||
      event.sourceEvidence?.length !== 2
    )
      return null;
    const business = releaseEvidenceReferenceSchema.parse(
        event.sourceEvidence.find((s) => s.kind === "business_release_source"),
      ),
      standard = standardEvidenceReferenceSchema.parse(
        event.sourceEvidence.find((s) => s.kind === "standard_source"),
      );
    if (
      event.payload.occurredAt !== business.satisfiedAt ||
      hash(business.target) !== hash(standard.target) ||
      hash(business.member) !== hash(standard.member) ||
      business.principalId !== standard.releasePrincipalId ||
      business.criterionHash !== standard.releaseCriterionHash ||
      business.termsHash !== standard.termsHash ||
      business.originalResponsibleHash !== standard.originalResponsibleHash ||
      business.effectiveAt !== standard.effectiveAt ||
      hash(business.standard) !==
        hash({
          sourceId: standard.sourceId,
          originalDigest: standard.originalDigest,
          payloadDigest: standard.payloadDigest,
          control: standard.control,
        }) ||
      event.derivedFrom.length !== 2 ||
      ![business.target, business.member].every((r) =>
        event.derivedFrom.some((d) => hash(d) === hash(r)),
      )
    )
      return null;
    return { business, standard };
  } catch {
    return null;
  }
}
/** Only this preserved same-object released successor permits its exact historical obligation origin. */
export function exactReleasedSuccessor(
  current: MemoryRecord,
  prior: MemoryRecord,
  event?: MemoryRecord,
): boolean {
  if (
    current.superseded ||
    current.scope !== prior.scope ||
    current.id !== prior.id ||
    current.revision !== prior.revision + 1 ||
    current.payload.kind !== "future_item" ||
    current.payload.status !== "released" ||
    !current.payload.release ||
    prior.payload.kind !== "future_item" ||
    prior.payload.status !== "open" ||
    prior.payload.release ||
    prior.payload.acceptance
  )
    return false;
  const release = obligationReleaseSchema.safeParse(current.payload.release);
  if (!release.success) return false;
  const r = release.data,
    expectedDeps = [...prior.derivedFrom, r.evidence];
  if (
    hash(r.original) !==
      hash({ objectId: prior.id, revision: prior.revision }) ||
    hash(current.payload) !==
      hash({ ...prior.payload, status: "released", release: r }) ||
    hash(current.sourceRefs) !== hash(prior.sourceRefs) ||
    current.sourceEvidence?.length ||
    current.derivedFrom.length !== expectedDeps.length ||
    !expectedDeps.every((d) =>
      current.derivedFrom.some((c) => hash(c) === hash(d)),
    )
  )
    return false;
  if (event) {
    const pair = releaseEventPair(event);
    if (
      !pair ||
      hash(r.evidence) !==
        hash({ objectId: event.id, revision: event.revision }) ||
      hash(r.original) !== hash(pair.business.target) ||
      hash(r.member) !== hash(pair.business.member) ||
      r.effectiveAt !== pair.business.effectiveAt ||
      r.satisfiedAt !== pair.business.satisfiedAt
    )
      return false;
  }
  return true;
}
