import type { Database } from "../database";
import type { AmendmentEffectSource } from "./acceptance-amendment-evidence-schema";
import { loadAmendmentCurrentBasis } from "./acceptance-amendment-current";
import {
  validateAmendedSupportRecord,
  type AmendedSupportData,
} from "./acceptance-amendment-support-record";
import { hash, activeDatasetSql } from "./common";
import { DomainError } from "../core";
export interface AmendedSupportRow {
  id: string;
  dataset_id: string;
  scope: string;
  command_key: string;
  input_hash: string;
  source_id: string;
  history_key: string;
  event_id: string;
  future_id: string;
  original_digest: string;
  payload_digest: string;
  status: "preparing" | "registered" | "retired" | "deleted";
  data: AmendedSupportData | null;
}
export const amendedSupportKey = (key: string) =>
  hash({ policy: "acceptance-amendment-support-command-1", key });
export async function amendedSupportRows(tx: Database, owner: string) {
  const rows = (
    await tx.query<AmendedSupportRow>(
      "SELECT * FROM pcl_amended_acceptance_supports WHERE owner_id=$1 ORDER BY id LIMIT 1025",
      [owner],
    )
  ).rows;
  if (
    rows.length > 1024 ||
    new Set(rows.map((r) => r.command_key)).size !== rows.length
  )
    throw new DomainError(
      409,
      "新支撑历史容量或定位矛盾。",
      "amended_support_history_invalid",
    );
  return rows;
}
export async function currentAmendedAcceptanceSupport(
  tx: Database,
  owner: string,
  scope: string,
  evidence: AmendmentEffectSource,
  now: Date,
) {
  try {
    await amendmentSupportHistorySets(tx, owner);
    const all = await amendedSupportRows(tx, owner),
      rows = all.filter(
        (r) =>
          r.status === "registered" &&
          (r.source_id === evidence.sourceId ||
            r.history_key === evidence.historyKey ||
            r.future_id === evidence.query.future.objectId),
      );
    if (rows.length !== 1) return null;
    const row = rows[0],
      d = row.data;
    if (
      !d ||
      row.scope !== scope ||
      row.source_id !== d.sourceId ||
      row.history_key !== d.historyKey ||
      row.event_id !== d.eventId ||
      row.future_id !== d.request.future.objectId ||
      row.original_digest !== d.originalDigest ||
      row.payload_digest !== d.payloadDigest ||
      row.input_hash !== d.commandDigest ||
      row.command_key !== amendedSupportKey(d.request.idempotencyKey) ||
      d.sourceId !== evidence.sourceId ||
      d.historyKey !== evidence.historyKey ||
      now.getTime() < Date.parse(d.registeredAt) ||
      now.getTime() >= Date.parse(d.validUntil)
    )
      return null;
    const basis = await loadAmendmentCurrentBasis(
      tx,
      owner,
      scope,
      evidence,
      now,
      { observedAt: d.registeredAt, validUntil: d.validUntil },
    );
    if (
      !basis ||
      row.dataset_id !== basis.row.dataset_id ||
      row.event_id !== basis.event.id ||
      d.request.input.writeEpoch !== basis.row.data.writeEpoch ||
      d.storedRecordDigest !== hash(basis.raw.data) ||
      d.consumedRecordDigest !== hash(basis.row.data) ||
      hash(d.request.input.target) !== hash(evidence.target) ||
      hash(d.request.input.member) !== hash(evidence.member)
    )
      return null;
    const checked = validateAmendedSupportRecord(
      d,
      basis.binding,
      basis.raw.data,
    );
    if (
      !(await loadAmendmentCurrentBasis(tx, owner, scope, evidence, now, {
        observedAt: d.registeredAt,
        validUntil: d.validUntil,
        controls: checked.controls,
      }))
    )
      return null;
    const active = (
      await tx.query(
        "SELECT active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1 AND active_dataset_id=$2",
        [owner, row.dataset_id],
      )
    ).rows.length;
    return active ? { id: row.id, data: checked.data } : null;
  } catch {
    return null;
  }
}
/** Complete owner sets needed to distinguish expiry from deletion or ambiguous history. */
export async function amendmentSupportHistorySets(tx: Database, owner: string) {
  const sets: Record<string, unknown[]> = {};
  for (const table of [
    "pcl_acceptance_amendment_sources",
    "pcl_acceptance_amendment_history",
    "pcl_acceptance_amendment_consumptions",
  ]) {
    const rows = (
      await tx.query<Record<string, unknown>>(
        `SELECT * FROM ${table} WHERE owner_id=$1 ${table === "pcl_acceptance_amendment_sources" ? "AND dataset_id=" + activeDatasetSql : ""} LIMIT 129`,
        [owner],
      )
    ).rows;
    if (rows.length > 128)
      throw new DomainError(
        409,
        "完整修订历史超过容量。",
        "amended_support_history_invalid",
      );
    for (const key of table.endsWith("sources")
      ? ["id", "history_key"]
      : table.endsWith("history")
        ? ["source_id", "history_key", "command_key", "future_id"]
        : ["source_id", "history_key", "command_key", "future_id", "event_id"])
      if (new Set(rows.map((r) => r[key])).size !== rows.length)
        throw new DomainError(
          409,
          "完整修订历史定位矛盾。",
          "amended_support_history_invalid",
        );
    sets[table] = rows.sort((a, b) => hash(a).localeCompare(hash(b)));
  }
  // Keep the import independent of Memory; its recursive dependency trace remains mandatory.
  return sets;
}
