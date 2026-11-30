import type { Database } from "../database";
import { DomainError } from "../core";
import { activeDatasetSql } from "./common";
import { recordLegacyRestriction } from "./legacy-lifecycle";

export interface LegacyOriginBinding {
  originType: "source" | "item";
  originId: string;
  originRevision: number;
  targetKind: "capture" | "memory";
  targetId: string;
  targetRevision: number;
}

/** The caller holds the owner lock; domain mutation and origin restriction share its transaction. */
export async function recordBoundLegacyMutation(
  tx: Database,
  ownerId: string,
  kind: "capture" | "memory",
  id: string,
  deleted: boolean,
  successor?: { id: string; revision: number },
) {
  const bindings = (
    await tx.query<{
      origin_type: "source" | "item";
      origin_id: string;
      origin_revision: number;
    }>(
      `SELECT origin_type,origin_id,origin_revision FROM pcl_legacy_origin_bindings
     WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND target_kind=$2 AND target_id=$3
     ORDER BY origin_type,origin_id LIMIT 1001`,
      [ownerId, kind, id],
    )
  ).rows;
  if (bindings.length > 1000)
    throw new DomainError(
      413,
      "关联原始记录超过处理容量。",
      "legacy_origin_limit",
    );
  for (const binding of bindings) {
    await recordLegacyRestriction(
      tx,
      ownerId,
      binding.origin_type,
      binding.origin_id,
      binding.origin_revision,
      deleted,
    );
    if (successor && successor.id !== id)
      await tx.query(
        `INSERT INTO pcl_legacy_origin_bindings(owner_id,dataset_id,origin_type,origin_id,origin_revision,target_kind,target_id,target_revision)
         VALUES($1,${activeDatasetSql},$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [
          ownerId,
          binding.origin_type,
          binding.origin_id,
          binding.origin_revision,
          kind,
          successor.id,
          successor.revision,
        ],
      );
  }
}

/** Old item-import captures are echoes of the linked source, never independent evidence after its deletion. */
export async function legacyDeletionCaptures(
  tx: Database,
  ownerId: string,
  id: string,
) {
  const rows = (
    await tx.query<{ target_id: string }>(
      `SELECT DISTINCT b.target_id FROM pcl_legacy_origin_bindings b
     JOIN pcl_legacy_records r ON r.owner_id=b.owner_id AND r.dataset_id=b.dataset_id AND r.record_type='context_items' AND r.origin_id=b.origin_id
     WHERE b.owner_id=$1 AND b.dataset_id=${activeDatasetSql} AND b.origin_type='item' AND b.target_kind='capture'
       AND EXISTS (SELECT 1 FROM pcl_legacy_origin_bindings s WHERE s.owner_id=b.owner_id AND s.dataset_id=b.dataset_id AND s.target_kind='capture' AND s.target_id=$2 AND s.origin_type='source'
         AND (r.data->'source_ids' @> jsonb_build_array(s.origin_id) OR r.data->'sourceIds' @> jsonb_build_array(s.origin_id)))
     ORDER BY b.target_id LIMIT 1001`,
      [ownerId, id],
    )
  ).rows;
  if (rows.length > 1000)
    throw new DomainError(
      413,
      "关联导入依据超过删除处理容量。",
      "legacy_origin_limit",
    );
  return rows.map((row) => row.target_id).filter((target) => target !== id);
}
