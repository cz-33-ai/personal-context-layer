import {
  releaseEvidenceReferenceSchema,
  type ReleaseEvidenceReference,
} from "./release-evidence-schema";
export {
  releaseEvidenceReferenceSchema,
  type ReleaseEvidenceReference,
} from "./release-evidence-schema";
import type { Database } from "../database";
import { activeDatasetSql, hash } from "./common";
import {
  businessReceiptKey,
  validateBusinessSourceData,
} from "./business-source-record";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
import {
  businessAuthoritySchema,
  businessLifecycleSchema,
} from "./handover-business-controls";
import {
  validateStandardEvidenceMaterial,
  standardEvidenceCurrent,
  type StandardEvidenceReference,
} from "./standard-evidence";
const conditionAnchors = (
  p: NonNullable<
    ReturnType<
      typeof readHandoverBusinessReceipt
    >["receipt"]["payload"]["originalRelease"]
  >,
) =>
  p.evidence.map(({ sourceId, revision, digest }) => ({
    sourceId,
    revision,
    digest,
  }));

/** Complete original source comparison only; never independent verification, authentication or write authority. */
export function validateReleaseEvidenceMaterial(
  input: ReleaseEvidenceReference,
  business: unknown,
  standard: StandardEvidenceReference,
  standardMaterial: unknown,
  ownerId: string,
  scope: string,
) {
  const evidence = releaseEvidenceReferenceSchema.parse(input),
    data = validateBusinessSourceData(business),
    p = readHandoverBusinessReceipt(Buffer.from(data.originalBase64, "base64"))
      .receipt.payload,
    s = validateStandardEvidenceMaterial(
      standard,
      standardMaterial,
      ownerId,
      scope,
    ),
    release = p.originalRelease,
    at = Date.parse(evidence.observedAt),
    end = Date.parse(evidence.validUntil);
  if (
    !release ||
    data.binding.ownerId !== ownerId ||
    data.binding.scope !== scope ||
    evidence.issuerId !== p.issuerId ||
    evidence.keyId !== p.keyId ||
    evidence.originalDigest !== data.originalDigest ||
    evidence.payloadDigest !== data.payloadDigest ||
    hash(evidence.target) !== hash(p.target) ||
    hash(evidence.member) !== hash(p.member) ||
    evidence.termsHash !== p.termsHash ||
    evidence.originalResponsibleHash !== p.originalResponsibleHash ||
    evidence.effectiveAt !== p.effectiveAt ||
    evidence.principalId !== release.principalId ||
    evidence.criterionHash !== release.criterionHash ||
    evidence.satisfiedAt !== release.satisfiedAt ||
    hash(evidence.conditionAnchors) !== hash(conditionAnchors(release)) ||
    hash(evidence.controls) !== hash(data.controls) ||
    hash(evidence.standard) !==
      hash({
        sourceId: standard.sourceId,
        originalDigest: standard.originalDigest,
        payloadDigest: standard.payloadDigest,
        control: standard.control,
      }) ||
    p.issuerId !== standard.issuerId ||
    p.keyId !== standard.keyId ||
    hash(p.target) !== hash(standard.target) ||
    hash(p.member) !== hash(standard.member) ||
    p.termsHash !== standard.termsHash ||
    p.originalResponsibleHash !== standard.originalResponsibleHash ||
    p.effectiveAt !== standard.effectiveAt ||
    release.principalId !== standard.releasePrincipalId ||
    release.criterionHash !== standard.releaseCriterionHash ||
    release.criterion !== s.standard.criterion ||
    release.condition !== "condition_satisfied" ||
    at < Date.parse(data.acceptedAt) ||
    at < Date.parse(p.effectiveAt) ||
    at < Date.parse(release.satisfiedAt) ||
    at < Date.parse(standard.observedAt) ||
    end <= at ||
    end - at > 30000 ||
    end > Date.parse(p.expiresAt) ||
    end > Date.parse(standard.validUntil)
  )
    throw Error("invalid_release_evidence");
  return {
    reference: evidence,
    data,
    payload: p,
    standard: s,
    policyVersion: "handover-release-source-review-1" as const,
    purpose: "release_source_material_only" as const,
    sourceAuthentication: "not_checked" as const,
    permission: "none" as const,
    canApply: false as const,
    independentBusinessFactVerification: false as const,
  };
}
export function prepareReleaseEvidenceReference(
  sourceId: string,
  business: unknown,
  standard: StandardEvidenceReference,
  standardMaterial: unknown,
  ownerId: string,
  scope: string,
  now: Date,
  limit: number,
) {
  const data = validateBusinessSourceData(business),
    p = readHandoverBusinessReceipt(Buffer.from(data.originalBase64, "base64"))
      .receipt.payload,
    release = p.originalRelease;
  if (!release || !Number.isFinite(now.getTime()) || !Number.isFinite(limit))
    throw Error("invalid_release_evidence");
  const reference = releaseEvidenceReferenceSchema.parse({
    kind: "business_release_source",
    claim: "release_original_obligation",
    sourceId,
    originalDigest: data.originalDigest,
    payloadDigest: data.payloadDigest,
    issuerId: p.issuerId,
    keyId: p.keyId,
    target: p.target,
    member: p.member,
    termsHash: p.termsHash,
    originalResponsibleHash: p.originalResponsibleHash,
    effectiveAt: p.effectiveAt,
    principalId: release.principalId,
    criterionHash: release.criterionHash,
    satisfiedAt: release.satisfiedAt,
    conditionAnchors: conditionAnchors(release),
    controls: data.controls,
    standard: {
      sourceId: standard.sourceId,
      originalDigest: standard.originalDigest,
      payloadDigest: standard.payloadDigest,
      control: standard.control,
    },
    observedAt: now.toISOString(),
    validUntil: new Date(
      Math.min(
        limit,
        now.getTime() + 30000,
        Date.parse(p.expiresAt),
        Date.parse(standard.validUntil),
      ),
    ).toISOString(),
  });
  validateReleaseEvidenceMaterial(
    reference,
    data,
    standard,
    standardMaterial,
    ownerId,
    scope,
  );
  return reference;
}
/** Final active-dataset original/floor/control fence only. True is not a permit; no network, renewal or mutation. */
export async function releaseEvidenceCurrent(
  tx: Database,
  ownerId: string,
  scope: string,
  evidence: ReleaseEvidenceReference,
  standard: StandardEvidenceReference,
  now = new Date(),
): Promise<boolean> {
  try {
    const at = now.getTime();
    if (
      !Number.isFinite(at) ||
      at < Date.parse(evidence.observedAt) ||
      at >= Date.parse(evidence.validUntil)
    )
      return false;
    const row = (
        await tx.query<{
          data: unknown;
          receipt_key: string;
          issuer_id: string;
          dataset_id: string;
        }>(
          `SELECT data,receipt_key,issuer_id,dataset_id FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
          [ownerId, scope, evidence.sourceId],
        )
      ).rows[0],
      std = (
        await tx.query<{ data: unknown }>(
          `SELECT data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
          [ownerId, scope, standard.sourceId],
        )
      ).rows[0];
    if (!row || !std) return false;
    const { data, payload } = validateReleaseEvidenceMaterial(
        evidence,
        row.data,
        standard,
        std.data,
        ownerId,
        scope,
      ),
      key = businessReceiptKey(payload.issuerId, payload.receiptId);
    if (
      row.receipt_key !== key ||
      row.issuer_id !== payload.issuerId ||
      !(await standardEvidenceCurrent(tx, ownerId, scope, standard, now))
    )
      return false;
    const floor = (
      await tx.query<{
        status: string;
        source_id: string;
        digest: string;
        binding_hash: string;
      }>(
        `SELECT status,source_id,digest,binding_hash FROM pcl_handover_business_replays WHERE owner_id=$1 AND receipt_key=$2 AND dataset_id=${activeDatasetSql}`,
        [ownerId, key],
      )
    ).rows[0];
    if (
      !floor ||
      floor.status === "deleted" ||
      floor.source_id !== evidence.sourceId ||
      floor.digest !== data.payloadDigest ||
      floor.binding_hash !==
        hash({
          datasetId: row.dataset_id,
          binding: data.binding,
          controls: data.controls,
        })
    )
      return false;
    for (const [plane, c] of Object.entries(evidence.controls)) {
      const current = (
        await tx.query<{
          anchor_hash: string;
          version: number;
          content_hash: string;
          checked_at: Date | string;
          snapshot: unknown;
          revoked: boolean;
          quarantined: boolean;
        }>(
          "SELECT anchor_hash,version,content_hash,checked_at,snapshot,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
          [ownerId, evidence.issuerId, plane, c.key],
        )
      ).rows[0];
      if (
        !current ||
        current.revoked ||
        current.quarantined ||
        current.anchor_hash !== c.anchor ||
        Number(current.version) !== c.version ||
        current.content_hash !== c.digest ||
        new Date(current.checked_at).getTime() > at ||
        at - new Date(current.checked_at).getTime() > 30000
      )
        return false;
      if (plane === "authority") {
        const a = businessAuthoritySchema.parse(current.snapshot);
        if (
          a.revision !== c.version ||
          hash(a) !== c.digest ||
          Date.parse(a.expiresAt) <= at
        )
          return false;
      } else {
        const life = businessLifecycleSchema.parse(current.snapshot);
        if (
          life.sequence !== c.version ||
          hash({ ...life, checkedAt: null, validUntil: null }) !== c.digest ||
          life.revoked ||
          Date.parse(life.checkedAt) !==
            new Date(current.checked_at).getTime() ||
          Date.parse(life.validUntil) <= at ||
          Date.parse(life.validUntil) <= Date.parse(life.checkedAt) ||
          Date.parse(life.validUntil) - Date.parse(life.checkedAt) > 30000
        )
          return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
