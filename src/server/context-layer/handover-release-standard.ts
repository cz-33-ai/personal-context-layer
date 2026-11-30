import { z } from "zod";
import { hash } from "./common";
import { businessAuthorityQuerySchema } from "./handover-business-controls";
import {
  handoverReleaseCriterionHash,
  type HandoverBusinessPayload,
} from "./handover-business-evidence";

const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const time = z.iso.datetime({ offset: true });
export const releaseStandardQuerySchema = businessAuthorityQuerySchema.extend({
  releaseCriterionHash: z.string().regex(/^[a-f0-9]{64}$/),
  completionCriterionHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export const releaseStandardSchema = releaseStandardQuerySchema.extend({
  policyVersion: z.literal("handover-release-standard-1"),
  role: z.literal("declare_original_release_standard"),
  declarerPrincipalId: id,
  releasePrincipalId: id,
  criterion: z
    .string()
    .min(1)
    .max(4000)
    .refine((v) => !!v.trim()),
  revision: z.number().int().positive().max(2147483647),
  validFrom: time,
  expiresAt: time,
  checkedAt: time,
  validUntil: time,
  revoked: z.boolean(),
});
export type ReleaseStandard = z.infer<typeof releaseStandardSchema>;
export type StandardOriginalMaterial = {
  originalBase64: string;
  source: {
    connectionId: string;
    issuerId: string;
    baseUrl: string;
    controlPublicKey: string;
  };
};
export interface HandoverReleaseStandardProvider {
  material?(
    query: z.infer<typeof releaseStandardQuerySchema>,
    signal: AbortSignal,
  ): Promise<StandardOriginalMaterial>;
  declaration(
    query: z.infer<typeof releaseStandardQuerySchema>,
    signal: AbortSignal,
  ): Promise<unknown>;
}
/** Version floors survive changed key, terms, standard and exact target revision. */
export function releaseStandardControlKey(query: {
  scope: string;
  target: { objectId: string };
}) {
  return hash({
    policy: "handover-release-standard-key-1",
    scope: query.scope,
    targetId: query.target.objectId,
  });
}
/** Pure comparison, never authenticates the declaring principal or grants write permission. */
export function compareReleaseStandard(
  payload: HandoverBusinessPayload,
  completionCriterion: string | null | undefined,
  declaration: unknown,
  now: Date,
): string[] {
  const parsed = releaseStandardSchema.safeParse(declaration);
  if (!parsed.success) return ["release_standard_declaration_unavailable"];
  const s = parsed.data,
    r = payload.originalRelease,
    at = now.getTime();
  if (
    !Number.isFinite(at) ||
    s.revoked ||
    Date.parse(s.validFrom) > at ||
    Date.parse(s.expiresAt) <= at ||
    Date.parse(s.expiresAt) <= Date.parse(s.validFrom) ||
    Date.parse(s.checkedAt) > at ||
    at - Date.parse(s.checkedAt) > 30000 ||
    Date.parse(s.validUntil) <= at ||
    Date.parse(s.validUntil) <= Date.parse(s.checkedAt) ||
    Date.parse(s.validUntil) - Date.parse(s.checkedAt) > 30000
  )
    return ["release_standard_not_current"];
  if (!r) return ["release_claim_missing"];
  const expected = {
    ownerId: payload.ownerId,
    issuerId: payload.issuerId,
    keyId: payload.keyId,
    scope: payload.scope,
    target: payload.target,
    termsHash: payload.termsHash,
    originalResponsibleHash: payload.originalResponsibleHash,
    member: payload.member,
    effectiveAt: payload.effectiveAt,
    releaseCriterionHash: r.criterionHash,
    completionCriterionHash: completionCriterion
      ? handoverReleaseCriterionHash(completionCriterion)
      : null,
  };
  if (
    Object.keys(expected).some(
      (k) => hash(Reflect.get(s, k)) !== hash(Reflect.get(expected, k)),
    ) ||
    s.releasePrincipalId !== r.principalId ||
    s.criterion !== r.criterion ||
    handoverReleaseCriterionHash(s.criterion) !== s.releaseCriterionHash
  )
    return ["release_standard_binding_mismatch"];
  if (Date.parse(r.satisfiedAt) < Date.parse(s.validFrom))
    return ["release_condition_predates_standard"];
  return [];
}

export function releaseStandardContentHash(s: ReleaseStandard) {
  return hash({ ...s, checkedAt: null, validUntil: null });
}
