import {
  standardEvidenceReferenceSchema,
  type StandardEvidenceReference,
} from "./standard-evidence-schema";
export {
  standardEvidenceReferenceSchema,
  type StandardEvidenceReference,
} from "./standard-evidence-schema";
import type { Database } from "../database";
import { activeDatasetSql, hash } from "./common";
import {
  readStandardOriginal,
  standardReplayKey,
  validateStandardSourceData,
} from "./standard-source-record";
import {
  releaseStandardSchema,
  releaseStandardContentHash,
  type ReleaseStandard,
} from "./handover-release-standard";
const metadata = (s: ReleaseStandard) => ({
  issuerId: s.issuerId,
  keyId: s.keyId,
  target: s.target,
  member: s.member,
  termsHash: s.termsHash,
  originalResponsibleHash: s.originalResponsibleHash,
  effectiveAt: s.effectiveAt,
  standardRevision: s.revision,
  declarerPrincipalId: s.declarerPrincipalId,
  releasePrincipalId: s.releasePrincipalId,
  releaseCriterionHash: s.releaseCriterionHash,
  completionCriterionHash: s.completionCriterionHash,
});
/** Complete historical raw signature verification. No current authentication or business effect. */
export function validateStandardEvidenceMaterial(
  input: StandardEvidenceReference,
  material: unknown,
  ownerId: string,
  scope: string,
) {
  const reference = standardEvidenceReferenceSchema.parse(input),
    data = validateStandardSourceData(material),
    read = readStandardOriginal(data, new Date(data.acceptedAt)),
    at = Date.parse(reference.observedAt),
    end = Date.parse(reference.validUntil);
  if (
    read.query.ownerId !== ownerId ||
    read.query.scope !== scope ||
    reference.originalDigest !== data.originalDigest ||
    reference.payloadDigest !== data.payloadDigest ||
    reference.declaredAt !== read.standard.checkedAt ||
    hash(reference.control) !== hash(data.control) ||
    Object.entries(metadata(read.standard)).some(
      ([k, v]) => hash(Reflect.get(reference, k)) !== hash(v),
    ) ||
    at < Date.parse(data.acceptedAt) ||
    at < Date.parse(read.standard.validFrom) ||
    end <= at ||
    end - at > 30000 ||
    end > Date.parse(read.standard.expiresAt)
  )
    throw Error("invalid_standard_evidence");
  return { reference, data, ...read };
}
/** Caller independently authenticates the current root; comparison alone does not install trust. */
export function prepareStandardEvidenceReference(
  sourceId: string,
  material: unknown,
  current: ReleaseStandard,
  control: StandardEvidenceReference["control"],
  ownerId: string,
  scope: string,
  now: Date,
  limit: number,
) {
  const data = validateStandardSourceData(material),
    archived = readStandardOriginal(data, new Date(data.acceptedAt)),
    s = releaseStandardSchema.parse(current),
    at = now.getTime();
  if (
    !Number.isFinite(at) ||
    !Number.isFinite(limit) ||
    s.revoked ||
    Date.parse(s.checkedAt) > at ||
    at - Date.parse(s.checkedAt) > 30000 ||
    Date.parse(s.validUntil) <= at ||
    Date.parse(s.validUntil) <= Date.parse(s.checkedAt) ||
    Date.parse(s.validUntil) - Date.parse(s.checkedAt) > 30000 ||
    hash(control) !== hash(data.control) ||
    releaseStandardContentHash(s) !==
      releaseStandardContentHash(archived.standard)
  )
    throw Error("invalid_standard_evidence");
  const reference = standardEvidenceReferenceSchema.parse({
    kind: "standard_source",
    claim: "declare_original_release_standard",
    sourceId,
    originalDigest: data.originalDigest,
    payloadDigest: data.payloadDigest,
    ...metadata(s),
    declaredAt: archived.standard.checkedAt,
    control,
    observedAt: now.toISOString(),
    validUntil: new Date(
      Math.min(
        limit,
        at + 30000,
        Date.parse(s.validUntil),
        Date.parse(s.expiresAt),
      ),
    ).toISOString(),
  });
  validateStandardEvidenceMaterial(reference, data, ownerId, scope);
  return reference;
}
/** Final active-dataset floor/control fence only. No network, renewal, mutation or write permit. */
export async function standardEvidenceCurrent(
  tx: Database,
  ownerId: string,
  scope: string,
  input: StandardEvidenceReference,
  now = new Date(),
): Promise<boolean> {
  try {
    const reference = standardEvidenceReferenceSchema.parse(input),
      at = now.getTime();
    if (
      !Number.isFinite(at) ||
      at < Date.parse(reference.observedAt) ||
      at >= Date.parse(reference.validUntil)
    )
      return false;
    const row = (
      await tx.query<{
        data: unknown;
        standard_key: string;
        scope: string;
        issuer_id: string;
        dataset_id: string;
      }>(
        `SELECT data,standard_key,scope,issuer_id,dataset_id FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
        [ownerId, scope, reference.sourceId],
      )
    ).rows[0];
    if (!row) return false;
    const { data, query, standard } = validateStandardEvidenceMaterial(
        reference,
        row.data,
        ownerId,
        scope,
      ),
      replayKey = standardReplayKey(
        query.issuerId,
        data.control.key,
        standard.revision,
      );
    if (
      row.standard_key !== replayKey ||
      row.scope !== query.scope ||
      row.issuer_id !== query.issuerId
    )
      return false;
    const floor = (
      await tx.query<{
        status: string;
        dataset_id: string;
        source_id: string;
        digest: string;
        binding_hash: string;
      }>(
        "SELECT status,dataset_id,source_id,digest,binding_hash FROM pcl_handover_standard_replays WHERE owner_id=$1 AND standard_key=$2 FOR UPDATE",
        [ownerId, replayKey],
      )
    ).rows[0];
    if (
      !floor ||
      floor.status === "deleted" ||
      floor.dataset_id !== row.dataset_id ||
      floor.source_id !== reference.sourceId ||
      floor.digest !== data.control.digest ||
      floor.binding_hash !==
        hash({ datasetId: row.dataset_id, query, control: data.control })
    )
      return false;
    const c = reference.control,
      persisted = (
        await tx.query<{
          anchor_hash: string;
          version: number | string;
          content_hash: string;
          snapshot: unknown;
          checked_at: Date | string;
          revoked: boolean;
          quarantined: boolean;
        }>(
          "SELECT anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane='authority' AND control_key=$3 FOR UPDATE",
          [ownerId, reference.issuerId, c.key],
        )
      ).rows[0];
    if (
      !persisted ||
      persisted.revoked ||
      persisted.quarantined ||
      persisted.anchor_hash !== c.anchor ||
      Number(persisted.version) !== c.version ||
      persisted.content_hash !== c.digest
    )
      return false;
    const snapshot = releaseStandardSchema.parse(persisted.snapshot),
      checked = new Date(persisted.checked_at).getTime();
    if (
      !Number.isFinite(checked) ||
      checked !== Date.parse(snapshot.checkedAt) ||
      checked > at ||
      at - checked > 30000 ||
      snapshot.revoked ||
      releaseStandardContentHash(snapshot) !== c.digest ||
      Date.parse(snapshot.validFrom) > at ||
      Date.parse(snapshot.expiresAt) <= at ||
      Date.parse(snapshot.validUntil) <= at ||
      Date.parse(snapshot.validUntil) < Date.parse(reference.validUntil) ||
      Date.parse(snapshot.validUntil) <= checked ||
      Date.parse(snapshot.validUntil) - checked > 30000
    )
      return false;
    return true;
  } catch {
    return false;
  }
}
