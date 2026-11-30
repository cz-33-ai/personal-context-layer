import { compareReleaseStandard } from "./handover-release-standard";
import { handoverBusinessPayloadSchema } from "./handover-business-evidence";
import { z } from "zod";
import type { MemoryRecord, MemoryRef } from "../../shared/context-layer";
import type { IdentityView } from "../../shared/identity";
import { inspectHandoverSchema } from "./future-handover";
import { handoverTermsHash } from "./handover-evidence";
import {
  handoverOriginalResponsibleHash,
  type HandoverBusinessPayload,
} from "./handover-business-evidence";
export const consumptionEffectSchema = z.enum([
  "accept_new_obligation",
  "release_original_obligation",
]);
export const assessConsumptionSchema = z.strictObject({
  input: inspectHandoverSchema,
  effects: z
    .array(consumptionEffectSchema)
    .min(1)
    .max(2)
    .refine((v) => new Set(v).size === v.length),
});
export type ConsumptionEffect = z.infer<typeof consumptionEffectSchema>;
const sameRef = (a: MemoryRef, b: MemoryRef) =>
  a.objectId === b.objectId && a.revision === b.revision;
/** Pure semantic review: deliberately does not authenticate controls or grant write authority. */
export function assessHandoverConsumptionSemantics(
  target: MemoryRecord,
  member: MemoryRecord,
  payload: HandoverBusinessPayload,
  identity: IdentityView,
  effects: ConsumptionEffect[],
  now: Date,
  releaseStandard?: unknown,
) {
  payload = handoverBusinessPayloadSchema.parse(payload);
  const parsed = z
    .array(consumptionEffectSchema)
    .min(1)
    .max(2)
    .refine((v) => new Set(v).size === v.length)
    .parse(effects);
  const common: string[] = [];
  const terms =
    target.payload.kind === "future_item" ? target.payload.terms : undefined;
  if (!Number.isFinite(now.getTime())) common.push("invalid_time");
  if (
    target.payload.kind !== "future_item" ||
    target.payload.status !== "open" ||
    target.superseded ||
    !target.dependenciesValid
  )
    common.push("target_not_current_open");
  if (!terms || terms.occurrenceStatus === "unresolved")
    common.push("real_occurrence_unresolved");
  if (!terms?.deliverable?.trim()) common.push("deliverable_unresolved");
  if (!terms?.completionCriterion?.trim())
    common.push("completion_standard_unresolved");
  if (
    member.payload.kind !== "entity" ||
    member.payload.entityType !== "person" ||
    member.superseded ||
    !member.dependenciesValid
  )
    common.push("individual_member_required");
  if (
    target.scope !== payload.scope ||
    member.scope !== payload.scope ||
    !sameRef(
      { objectId: target.id, revision: target.revision },
      payload.target,
    ) ||
    !sameRef(
      { objectId: member.id, revision: member.revision },
      payload.member,
    ) ||
    !terms ||
    handoverTermsHash(terms) !== payload.termsHash ||
    handoverOriginalResponsibleHash(terms.responsible) !==
      payload.originalResponsibleHash
  )
    common.push("binding_mismatch");
  if (
    !terms?.handoverBasis ||
    !sameRef(terms.handoverBasis.member, payload.member) ||
    terms.handoverBasis.effectiveAt !== payload.effectiveAt
  )
    common.push("handover_report_binding_mismatch");
  if (Date.parse(payload.effectiveAt) > now.getTime())
    common.push("effective_time_pending");
  if (
    !Number.isFinite(Date.parse(payload.effectiveAt)) ||
    Date.parse(payload.issuedAt) > now.getTime() ||
    Date.parse(payload.expiresAt) <= now.getTime()
  )
    common.push("source_time_invalid");
  const original = terms?.responsible.entity;
  const acceptanceReasons = [...common];
  let differentDecision: MemoryRef | undefined;
  if (!original || terms?.responsible.basis?.group)
    acceptanceReasons.push("original_individual_subject_unresolved");
  else if (sameRef(original, payload.member))
    acceptanceReasons.push("same_subject_no_new_obligation");
  else {
    if (!identity.complete || identity.scope !== target.scope)
      acceptanceReasons.push("identity_view_incomplete");
    else {
      const conflict = identity.conflicts.some((c) =>
        c.members.some(
          (m) => sameRef(m, original) || sameRef(m, payload.member),
        ),
      );
      const sameGroup = identity.groups.some(
        (g) =>
          g.ref.members.some((m) => sameRef(m, original)) &&
          g.ref.members.some((m) => sameRef(m, payload.member)),
      );
      if (conflict || sameGroup)
        acceptanceReasons.push("identity_conflict_or_same_subject");
      else {
        const exclusions = identity.exclusions.filter(
          (e) =>
            e.members.some((m) => sameRef(m, original)) &&
            e.members.some((m) => sameRef(m, payload.member)),
        );
        // Ambiguous supporting decisions are not selected by recency or first result.
        if (exclusions.length !== 1)
          acceptanceReasons.push("different_subject_basis_required");
        else differentDecision = exclusions[0].decision;
      }
    }
  }
  if (!payload.acceptance) acceptanceReasons.push("acceptance_claim_missing");
  const releaseReasons = [...common];
  if (!payload.originalRelease) releaseReasons.push("release_claim_missing");
  releaseReasons.push(
    ...compareReleaseStandard(
      payload,
      terms?.completionCriterion,
      releaseStandard,
      now,
    ),
  );
  const items = parsed.map((effect) => ({
    effect,
    status: (effect === "accept_new_obligation"
      ? acceptanceReasons
      : releaseReasons
    ).length
      ? ("blocked" as const)
      : ("matching_source_semantics" as const),
    reasons:
      effect === "accept_new_obligation" ? acceptanceReasons : releaseReasons,
    ...(effect === "accept_new_obligation" && !acceptanceReasons.length
      ? {
          proposedRelationship: {
            kind: "independent_obligation_acceptance" as const,
            original: payload.target,
            member: payload.member,
            originalResponsibleHash: payload.originalResponsibleHash,
            differentDecision: { ...differentDecision! },
            termsHash: payload.termsHash,
          },
        }
      : {}),
  }));
  return {
    policyVersion: "handover-consumption-semantics-1" as const,
    purpose: "source_claim_condition_review_only" as const,
    sourceAuthentication: "not_checked" as const,
    permission: "none" as const,
    canApply: false as const,
    atomicCommitImplemented: false as const,
    originalObligation: "retained" as const,
    items,
    complete: items.every(
      (item) => item.status === "matching_source_semantics",
    ),
    independentBusinessFactVerification: false as const,
  };
}
