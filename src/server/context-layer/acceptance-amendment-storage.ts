import { readAmendmentControlEnvelope } from "./acceptance-amendment-controls";
import { createHash } from "node:crypto";
import type { Database } from "../database";
import { DomainError } from "../core";
import { activeDatasetSql, hash } from "./common";
import { readAcceptanceAmendmentMaterial } from "./acceptance-amendment-material";
import { type AcceptanceAmendmentRecord } from "./acceptance-amendment-record";
import {
  amendmentHistoryReferences,
  rebuildAmendmentHistory,
} from "./acceptance-amendment-history";
import type { MemoryRecord } from "../../shared/context-layer";
import type { StoreAcceptanceAmendment } from "../../shared/acceptance-amendment-store";
export const amendmentCommandKey = (key: string) =>
  hash({ policy: "acceptance-amendment-command-1", key });
export const amendmentCommandHash = (command: StoreAcceptanceAmendment) =>
  hash(command);
export interface AmendmentSourceRow {
  id: string;
  scope: string;
  issuer_id: string;
  history_key: string;
  parent_source_id: string;
  history_refs: unknown;
  data: AcceptanceAmendmentRecord;
}
export const amendmentStoredResult = (status: string, sourceId?: string) => ({
  policyVersion: "acceptance-amendment-storage-1" as const,
  purpose: "amendment_material_history_only" as const,
  status,
  permission: "none" as const,
  canApply: false as const,
  sourceId,
  qualificationRegistered: false as const,
  effectWriteImplemented: false as const,
  materialStored: status === "stored",
  requestStillMayBeInFlight: status === "history_not_found",
  currentTrust: "pending" as const,
});
export async function verifyAmendmentSourceRow(
  tx: Database,
  ownerId: string,
  datasetId: string,
  row: AmendmentSourceRow,
) {
  const [versions, captures, parent] = await Promise.all([
    tx.query<{ snapshot: MemoryRecord }>(
      "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND snapshot->>'scope'=$3 LIMIT 4097",
      [ownerId, datasetId, row.scope],
    ),
    tx.query<{
      capture_id: string;
      revision: number;
      data: { scope: string; text: string };
    }>(
      "SELECT capture_id,revision,data FROM pcl_capture_versions WHERE owner_id=$1 AND dataset_id=$2 AND data->>'scope'=$3 LIMIT 4097",
      [ownerId, datasetId, row.scope],
    ),
    tx.query<{
      id: string;
      data: unknown;
      scope: string;
      issuer_id: string;
      receipt_key: string;
    }>(
      "SELECT id,data,scope,issuer_id,receipt_key FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
      [ownerId, datasetId, row.parent_source_id],
    ),
  ]);
  if (
    versions.rows.length > 4096 ||
    captures.rows.length > 4096 ||
    !parent.rows[0]
  )
    throw new DomainError(
      409,
      "修订原始历史缺失。",
      "acceptance_amendment_history_invalid",
    );
  const m = new Map(
      versions.rows.map((r) => [
        `${r.snapshot.id}@${r.snapshot.revision}`,
        r.snapshot,
      ]),
    ),
    c = new Map(
      captures.rows.map((r) => [`${r.capture_id}@${r.revision}`, r.data]),
    );
  const result = rebuildAmendmentHistory(row.data, parent.rows[0], {
    memory: (r) => m.get(`${r.objectId}@${r.revision}`),
    capture: (r) => c.get(`${r.captureId}@${r.revision}`),
  });
  const p = readAcceptanceAmendmentMaterial(
    Buffer.from(row.data.originalBase64, "base64"),
  ).payload;
  if (
    result.historyKey !== row.history_key ||
    row.scope !== p.scope ||
    row.issuer_id !== p.issuerId ||
    hash(result.refs) !== hash(row.history_refs) ||
    !/^amsource_[0-9a-f-]{36}$/.test(row.id)
  )
    throw new DomainError(
      409,
      "修订记录定位矛盾。",
      "acceptance_amendment_history_invalid",
    );
  return result;
}
export async function removeAmendmentSource(
  tx: Database,
  ownerId: string,
  id: string,
) {
  const row = (
    await tx.query<{
      history_key: string;
      raw: string | null;
      payload_digest: string | null;
    }>(
      `SELECT history_key,data->>'originalBase64' AS raw,data->>'payloadDigest' AS payload_digest FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [ownerId, id],
    )
  ).rows[0];
  const key = row?.history_key ?? null,
    raw = row?.raw ?? null;
  await tx.query(
    `INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id)
    SELECT $1,${activeDatasetSql},'amendment_source',id FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND (id=$2 OR history_key=$3 OR ($4::text IS NOT NULL AND data->>'originalBase64'=$4)) ON CONFLICT DO NOTHING`,
    [ownerId, id, key, raw],
  );
  await tx.query(
    `INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) VALUES($1,${activeDatasetSql},'amendment_source',$2) ON CONFLICT DO NOTHING`,
    [ownerId, id],
  );
  await tx.query(
    "UPDATE pcl_acceptance_amendment_history SET status='deleted' WHERE owner_id=$1 AND (source_id=$2 OR history_key=$3)",
    [ownerId, id, key],
  );
  const rawDigest = raw
    ? createHash("sha256").update(Buffer.from(raw, "base64")).digest("hex")
    : null;
  const copyIds = (
    await tx.query<{ id: string }>(
      "SELECT id FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND (id=$2 OR history_key=$3 OR ($4::text IS NOT NULL AND data->>'originalBase64'=$4))",
      [ownerId, id, key, raw],
    )
  ).rows.map((r) => r.id);
  await tx.query(
    "UPDATE pcl_acceptance_amendment_history SET status='deleted' WHERE owner_id=$1 AND (source_id=$2 OR source_id=ANY($3::text[]) OR history_key=$4 OR original_digest=$5)",
    [ownerId, id, copyIds, key, rawDigest],
  );
  await tx.query(
    `INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) SELECT $1,${activeDatasetSql},'amendment_effect',id FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND (source_id=$2 OR source_id=ANY($3::text[]) OR history_key=$4 OR data->'verification'->>'originalDigest'=$5) ON CONFLICT DO NOTHING`,
    [ownerId, id, copyIds, key, rawDigest],
  );
  await tx.query(
    "UPDATE pcl_acceptance_amendment_consumptions SET status='deleted' WHERE owner_id=$1 AND (source_id=$2 OR source_id=ANY($3::text[]) OR history_key=$4 OR event_id IN (SELECT id FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND data->'verification'->>'originalDigest'=$5))",
    [ownerId, id, copyIds, key, rawDigest],
  );
  const proofs = (
    await tx.query<{
      id: string;
      source_id: string;
      history_key: string;
      payload_digest: string;
      data: { rounds?: { authority?: string; lifecycle?: string }[] } | null;
    }>(
      "SELECT id,source_id,history_key,payload_digest,data FROM pcl_amended_acceptance_supports WHERE owner_id=$1 LIMIT 1025",
      [ownerId],
    )
  ).rows;
  if (proofs.length > 1024)
    throw new DomainError(
      409,
      "完整支撑删除集合超过容量。",
      "amended_support_delete_limit",
    );
  const digests = new Set(
    [
      row?.payload_digest,
      ...proofs
        .filter((p) => p.source_id === id || p.history_key === key)
        .map((p) => p.payload_digest),
    ].filter((d): d is string => !!d),
  );
  const matching: string[] = [];
  for (const p of proofs) {
    if (digests.has(p.payload_digest)) matching.push(p.id);
    else
      for (const round of p.data?.rounds ?? [])
        for (const encoded of [round.authority, round.lifecycle]) {
          if (typeof encoded !== "string") continue;
          try {
            if (
              digests.has(
                readAmendmentControlEnvelope(Buffer.from(encoded, "base64"))
                  .payload.query.payloadDigest,
              )
            )
              matching.push(p.id);
          } catch {
            /* A malformed root cannot authenticate or create an independent body copy. */
          }
        }
  }
  if (matching.length)
    await tx.query(
      "UPDATE pcl_amended_acceptance_supports SET status='deleted',data=NULL WHERE owner_id=$1 AND id=ANY($2::text[])",
      [ownerId, [...new Set(matching)]],
    );
  await tx.query(
    "UPDATE pcl_amended_acceptance_supports SET status='deleted',data=NULL WHERE owner_id=$1 AND (source_id=$2 OR source_id=ANY($3::text[]) OR history_key=$4 OR original_digest=$5 OR data->>'originalDigest'=$5)",
    [ownerId, id, copyIds, key, rawDigest],
  );
  await tx.query(
    "DELETE FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND (source_id=$2 OR source_id=ANY($3::text[]) OR history_key=$4 OR data->'verification'->>'originalDigest'=$5)",
    [ownerId, id, copyIds, key, rawDigest],
  );
  await tx.query(
    "DELETE FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND (id=$2 OR history_key=$3 OR ($4::text IS NOT NULL AND data->>'originalBase64'=$4))",
    [ownerId, id, key, raw],
  );
}
/** Same owner transaction as source/Memory deletion and portable-copy invalidation. Never performs network work. */
export async function removeDanglingAmendmentSources(
  tx: Database,
  ownerId: string,
) {
  const rows = (
    await tx.query<AmendmentSourceRow>(
      `SELECT * FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} ORDER BY id LIMIT 129`,
      [ownerId],
    )
  ).rows;
  if (rows.length > 128)
    throw new DomainError(
      409,
      "修订材料容量矛盾。",
      "acceptance_amendment_limit",
    );
  for (const row of rows) {
    let remove = false;
    try {
      const refs = amendmentHistoryReferences(row.data),
        p = readAcceptanceAmendmentMaterial(
          Buffer.from(row.data.originalBase64, "base64"),
        ).payload;
      const parent = (p.originalEffect as { sourceId: string }).sourceId;
      if (
        parent !== row.parent_source_id ||
        hash(refs) !== hash(row.history_refs)
      )
        remove = true;
      else {
        const missing = await tx.query(
          `SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2)
          OR EXISTS(SELECT 1 FROM jsonb_array_elements($3::jsonb) r WHERE NOT EXISTS(SELECT 1 FROM pcl_object_versions v WHERE v.owner_id=$1 AND v.dataset_id=${activeDatasetSql} AND v.object_id=r->>'objectId' AND v.revision=(r->>'revision')::int))`,
          [ownerId, parent, JSON.stringify(refs)],
        );
        remove = missing.rows.length > 0;
      }
    } catch {
      remove = true;
    }
    if (remove) await removeAmendmentSource(tx, ownerId, row.id);
  }
}
/** Negative deletion closure only. Root claims never authenticate or install current support. */
export async function amendedSupportDeletionFingerprint(
  tx: Database,
  ownerId: string,
) {
  const rows = (
    await tx.query<{
      id: string;
      status: string;
      original_digest: string;
      payload_digest: string;
      data: {
        originalDigest?: string;
        payloadDigest?: string;
        rounds?: { authority?: string; lifecycle?: string }[];
      } | null;
    }>(
      "SELECT * FROM pcl_amended_acceptance_supports WHERE owner_id=$1 ORDER BY id LIMIT 1025",
      [ownerId],
    )
  ).rows;
  if (rows.length > 1024)
    throw new DomainError(
      409,
      "完整支撑删除集合超过容量。",
      "amended_support_delete_limit",
    );
  const deleted = rows.filter((r) => r.status === "deleted"),
    payloads = new Set(deleted.map((r) => r.payload_digest)),
    originals = new Set(deleted.map((r) => r.original_digest));
  if (!deleted.length) return hash(rows);
  for (const row of rows) {
    if (row.status === "deleted") continue;
    let matches =
      payloads.has(row.payload_digest) ||
      originals.has(row.original_digest) ||
      (!!row.data?.payloadDigest && payloads.has(row.data.payloadDigest)) ||
      (!!row.data?.originalDigest && originals.has(row.data.originalDigest));
    for (const round of row.data?.rounds ?? [])
      for (const encoded of [round.authority, round.lifecycle])
        if (typeof encoded === "string") {
          try {
            matches ||= payloads.has(
              readAmendmentControlEnvelope(Buffer.from(encoded, "base64"))
                .payload.query.payloadDigest,
            );
          } catch {
            /* Invalid roots provide no positive qualification. */
          }
        }
    if (matches)
      throw new DomainError(
        409,
        "删除后支撑证明集合又发生变化。",
        "amended_support_delete_changed",
      );
  }
  return hash(rows);
}
