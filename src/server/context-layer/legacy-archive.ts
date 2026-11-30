import { z } from "zod";
import type { Database } from "../database";
import { DomainError } from "../core";
import { activeDatasetSql } from "./common";

export const legacyTables = [
  "context_state",
  "context_sources",
  "context_items",
  "context_proposals",
  "context_revisions",
  "context_tombstones",
  "context_audit",
  "context_jobs",
  "context_idempotency",
  "context_restore_ids",
  "context_usage",
] as const;
export const legacyArchiveSchema = z.strictObject({
  ordinal: z.number().int().nonnegative(),
  record_type: z.enum(legacyTables),
  origin_id: z.string().min(1).max(160),
  disposition: z.enum(["mapped", "preserved_pending", "excluded", "conflict"]),
  data: z.record(z.string(), z.unknown()),
  mapping: z.record(z.string(), z.unknown()),
  reasons: z.array(z.string().max(2000)).max(100),
});
export type LegacyArchiveRow = z.infer<typeof legacyArchiveSchema>;
export const legacyBindingSchema = z.strictObject({
  origin_type: z.enum(["source", "item"]),
  origin_id: z.string().min(1).max(160),
  origin_revision: z.number().int().positive(),
  target_kind: z.enum(["capture", "memory"]),
  target_id: z.string().min(1).max(160),
  target_revision: z.number().int().positive(),
});
const refs = (data: Record<string, unknown>) =>
  Array.isArray(data.source_ids ?? data.sourceIds)
    ? (data.source_ids ?? (data.sourceIds as string[]))
    : [];
const includes = (data: Record<string, unknown>, ids: Set<string>) =>
  (refs(data) as unknown[]).some((id) => typeof id === "string" && ids.has(id));
/** Includes archival caches whose free-form payload cannot prove independence from a deleted source. */
export function affectedLegacyArchives(
  rows: LegacyArchiveRow[],
  type: "source" | "item",
  ids: readonly string[],
) {
  const sources = new Set(type === "source" ? ids : []),
    items = new Set(type === "item" ? ids : []);
  for (const r of rows)
    if (r.record_type === "context_items" && includes(r.data, sources))
      items.add(r.origin_id);
  return rows.filter((r) => {
    const d = r.data;
    if (["context_audit", "context_idempotency"].includes(r.record_type))
      return true;
    if (r.record_type === "context_sources") return sources.has(r.origin_id);
    if (r.record_type === "context_items")
      return items.has(r.origin_id) || includes(d, sources);
    if (r.record_type === "context_jobs")
      return sources.has(String(d.source_id));
    if (["context_revisions", "context_proposals"].includes(r.record_type)) {
      const payload = d.snapshot ?? d.payload;
      return (
        items.has(String(d.item_id)) ||
        Boolean(
          payload &&
          typeof payload === "object" &&
          !Array.isArray(payload) &&
          includes(payload as Record<string, unknown>, sources),
        )
      );
    }
    return false;
  });
}
const redactionKeys = new Set([
  "id",
  "revision",
  "scope",
  "redaction",
  "action",
  "entity_id",
  "created_at",
  "key",
  "input_hash",
  "metadata",
]);
const redactionReasons = new Set([
  "lifecycle_deleted",
  "来源已有删除记录，正文不进入准备。",
  "条目或依赖来源已有删除记录，旧正文不恢复。",
  "历史已受删除影响，旧正文不进入准备。",
  "提议依赖已有删除记录，正文不恢复。",
  "旧处理记录依赖已删除来源，错误正文不恢复。",
  "受删除影响的审核元数据正文已排除。",
  "仅保留处理描述；旧 completed 不代表新理解已完成。",
]);
export function isRedactedLegacyArchive(row: LegacyArchiveRow) {
  return (
    row.disposition === "excluded" &&
    row.reasons.every((reason) => redactionReasons.has(reason)) &&
    (row.data.redaction === "lifecycle_deleted" ||
      (row.data.metadata as Record<string, unknown>)?.redaction ===
        "lifecycle_deleted") &&
    Object.keys(row.data).every((key) => redactionKeys.has(key)) &&
    (!("metadata" in row.data) ||
      JSON.stringify(row.data.metadata) === '{"redaction":"lifecycle_deleted"}')
  );
}
/** Persist removal before acknowledging deletion; never hide retained archive bodies only at export. */
export async function redactLegacyArchive(
  tx: Database,
  ownerId: string,
  type: "source" | "item",
  ids: string[],
) {
  const size = (
    await tx.query<{ n: number; bytes: number }>(
      `SELECT count(*)::int AS n,COALESCE(sum(octet_length(to_jsonb(t)::text)),0)::bigint AS bytes FROM
     (SELECT * FROM pcl_legacy_records WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} LIMIT 2001) t`,
      [ownerId],
    )
  ).rows[0];
  if (size.n > 2000 || Number(size.bytes) > 16777216)
    throw new DomainError(
      413,
      "旧归档超过删除处理容量。",
      "legacy_archive_limit",
    );
  const rows = (
    await tx.query<LegacyArchiveRow>(
      `SELECT ordinal,record_type,origin_id,disposition,data,mapping,reasons FROM pcl_legacy_records WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} ORDER BY ordinal LIMIT 2001`,
      [ownerId],
    )
  ).rows;
  for (const row of affectedLegacyArchives(rows, type, ids)) {
    const data: Record<string, unknown> = { redaction: "lifecycle_deleted" };
    for (const key of redactionKeys)
      if (!["redaction", "metadata"].includes(key) && key in row.data)
        data[key] = row.data[key];
    await tx.query(
      `UPDATE pcl_legacy_records SET disposition='excluded',data=$3::jsonb,reasons='["lifecycle_deleted"]'::jsonb WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND ordinal=$2`,
      [ownerId, row.ordinal, JSON.stringify(data)],
    );
  }
}
