import { amendmentEvidenceCurrent } from "./acceptance-amendment-current";
import { releaseEvidenceCurrent } from "./release-evidence";
import type { StandardSourceEvidenceRef } from "../../shared/context-layer";
import { businessSourceEvidenceSchema } from "./source-evidence-schema";
export {
  businessSourceEvidenceSchema,
  sourceEvidenceSchema,
  acceptanceSchema,
} from "./source-evidence-schema";
import { standardEvidenceCurrent } from "./standard-evidence";
import type {
  SourceEvidenceRef,
  BusinessSourceEvidenceRef,
} from "../../shared/context-layer";
import type { Database } from "../database";
import { activeDatasetSql, hash } from "./common";
import {
  businessReceiptKey,
  validateBusinessSourceData,
} from "./business-source-record";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
/** Historical integrity only: a signed source is not current authentication or a permit. */
export function validateSourceEvidenceMaterial(
  evidence: BusinessSourceEvidenceRef,
  input: unknown,
  ownerId: string,
  scope: string,
) {
  evidence = businessSourceEvidenceSchema.parse(evidence);
  const data = validateBusinessSourceData(input),
    p = readHandoverBusinessReceipt(Buffer.from(data.originalBase64, "base64"))
      .receipt.payload;
  if (
    data.binding.ownerId !== ownerId ||
    data.binding.scope !== scope ||
    evidence.originalDigest !== data.originalDigest ||
    evidence.payloadDigest !== data.payloadDigest ||
    evidence.issuerId !== p.issuerId ||
    !p.acceptance ||
    evidence.principalId !== p.acceptance.principalId ||
    evidence.acceptedAt !== p.acceptance.acceptedAt ||
    evidence.effectiveAt !== p.effectiveAt ||
    hash(evidence.target) !== hash(p.target) ||
    hash(evidence.member) !== hash(p.member) ||
    evidence.termsHash !== p.termsHash ||
    evidence.originalResponsibleHash !== p.originalResponsibleHash ||
    hash(evidence.controls) !== hash(data.controls) ||
    Date.parse(evidence.observedAt) < Date.parse(data.acceptedAt) ||
    Date.parse(evidence.observedAt) < Date.parse(p.effectiveAt) ||
    Date.parse(evidence.validUntil) <= Date.parse(evidence.observedAt) ||
    Date.parse(evidence.validUntil) - Date.parse(evidence.observedAt) > 30000 ||
    Date.parse(evidence.validUntil) > Date.parse(p.expiresAt)
  )
    throw Error("invalid_source_evidence");
  return { data, payload: p };
}
/** Admission retirement is separate from historical effect support. No network or renewal. */
export async function sourceEvidenceCurrent(
  tx: Database,
  ownerId: string,
  scope: string,
  evidence: SourceEvidenceRef,
  now = new Date(),
  pairedStandard?: StandardSourceEvidenceRef,
): Promise<boolean> {
  if (evidence.kind === "acceptance_amendment_source")
    return amendmentEvidenceCurrent(tx, ownerId, scope, evidence, now);
  if (evidence.kind === "business_release_source")
    return pairedStandard
      ? releaseEvidenceCurrent(
          tx,
          ownerId,
          scope,
          evidence,
          pairedStandard,
          now,
        )
      : false;
  if (evidence.kind === "standard_source")
    return standardEvidenceCurrent(tx, ownerId, scope, evidence, now);
  try {
    if (
      now.getTime() < Date.parse(evidence.observedAt) ||
      now.getTime() >= Date.parse(evidence.validUntil)
    )
      return false;
    const row = (
      await tx.query<{
        data: unknown;
        issuer_id: string;
        receipt_key: string;
        dataset_id: string;
      }>(
        `SELECT data,issuer_id,receipt_key,dataset_id FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
        [ownerId, scope, evidence.sourceId],
      )
    ).rows[0];
    if (!row) return false;
    const { data, payload } = validateSourceEvidenceMaterial(
      evidence,
      row.data,
      ownerId,
      scope,
    );
    if (
      row.issuer_id !== payload.issuerId ||
      row.receipt_key !==
        businessReceiptKey(payload.issuerId, payload.receiptId)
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
        [ownerId, businessReceiptKey(payload.issuerId, payload.receiptId)],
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
    for (const c of Object.values(evidence.controls)) {
      const current = (
        await tx.query<{
          anchor_hash: string;
          version: number;
          content_hash: string;
          revoked: boolean;
          quarantined: boolean;
        }>(
          "SELECT anchor_hash,version,content_hash,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND control_key=$3",
          [ownerId, evidence.issuerId, c.key],
        )
      ).rows[0];
      if (
        !current ||
        current.revoked ||
        current.quarantined ||
        current.anchor_hash !== c.anchor ||
        Number(current.version) !== c.version ||
        current.content_hash !== c.digest
      )
        return false;
    }
    return true;
  } catch {
    return false;
  }
}
