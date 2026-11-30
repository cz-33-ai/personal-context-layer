import { exactQuote } from "./mentions";
import { validateStandardSourceData } from "./standard-source-record";
import { validateBusinessSourceData } from "./business-source-record";
import type { Actor } from "../../shared/types";
import type { MemoryRecord, MemoryRef } from "../../shared/context-layer";
import type { AcceptanceInterpretationCorrection } from "../../shared/acceptance-interpretation-correction";
import type { Database } from "../database";
import { DomainError } from "../core";
import { activeDatasetSql } from "./common";
/** Complete bounded historical comparison, never selected current Memory or trust. */
export async function correctionHistoricalClosure(
  tx: Database,
  actor: Actor,
  scope: string,
  report: AcceptanceInterpretationCorrection,
) {
  const records: MemoryRecord[] = [],
    captures: unknown[] = [],
    materials: unknown[] = [],
    deleted: unknown[] = [],
    seen = new Set<string>(),
    capSeen = new Set<string>(),
    materialSeen = new Set<string>(),
    queue: MemoryRef[] = [
      report.future,
      report.evidence,
      report.original,
      report.member,
      report.differentDecision,
      ...report.changes.flatMap((c) =>
        c.field === "responsible" ? [c.proposed] : [],
      ),
    ];
  const missing = async (kind: string, id: string) => {
    const tomb = (
      await tx.query(
        `SELECT entity_kind,entity_id FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND entity_kind=$2 AND entity_id=$3`,
        [actor.ownerId, kind, id],
      )
    ).rows[0];
    if (!tomb)
      throw new DomainError(
        409,
        "完整历史对照缺失，不能补造。",
        "interpretation_correction_history_unavailable",
      );
    deleted.push(tomb);
  };
  while (queue.length) {
    const r = queue.shift()!,
      key = `${r.objectId}@${r.revision}`;
    if (seen.has(key)) continue;
    if (seen.size >= 64)
      throw new DomainError(
        409,
        "完整更正历史超过范围容量。",
        "interpretation_correction_limit",
      );
    seen.add(key);
    const old = (
      await tx.query<{ snapshot: MemoryRecord }>(
        `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
        [actor.ownerId, r.objectId, r.revision],
      )
    ).rows[0]?.snapshot;
    if (!old) {
      await missing("memory", r.objectId);
      continue;
    }
    if (old.scope !== scope)
      throw new DomainError(
        409,
        "历史对照范围不一致。",
        "interpretation_correction_history_unavailable",
      );
    records.push(old);
    queue.push(...old.derivedFrom);
    for (const source of old.sourceRefs) {
      const ck = `${source.captureId}@${source.revision}`;
      if (capSeen.has(ck)) continue;
      if (capSeen.size >= 64)
        throw new DomainError(
          409,
          "完整原文超过对照容量。",
          "interpretation_correction_limit",
        );
      capSeen.add(ck);
      const cap = (
        await tx.query<{ data: Record<string, unknown> }>(
          `SELECT data FROM pcl_capture_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND capture_id=$2 AND revision=$3`,
          [actor.ownerId, source.captureId, source.revision],
        )
      ).rows[0]?.data;
      if (!cap) {
        await missing("capture", source.captureId);
        continue;
      }
      if (
        cap.scope !== scope ||
        typeof cap.text !== "string" ||
        !exactQuote(cap.text, source)
      )
        throw new DomainError(
          409,
          "历史原文不完整。",
          "interpretation_correction_history_unavailable",
        );
      captures.push({
        captureId: source.captureId,
        revision: source.revision,
        data: cap,
      });
    }
    for (const source of old.sourceEvidence ?? []) {
      if (materialSeen.has(source.sourceId)) continue;
      materialSeen.add(source.sourceId);
      const standard = source.kind === "standard_source",
        table = standard
          ? "pcl_handover_standard_sources"
          : "pcl_handover_business_sources",
        raw = (
          await tx.query<{ data: { originalBase64: string } }>(
            `SELECT data FROM ${table} WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
            [actor.ownerId, scope, source.sourceId],
          )
        ).rows[0]?.data;
      if (!raw) {
        await missing(
          standard ? "standard_source" : "business_source",
          source.sourceId,
        );
        continue;
      }
      const checked = standard
        ? validateStandardSourceData(raw)
        : validateBusinessSourceData(raw);
      if (checked.originalDigest !== source.originalDigest)
        throw new DomainError(
          409,
          "准确历史材料摘要不一致。",
          "interpretation_correction_history_unavailable",
        );
      materials.push({
        sourceId: source.sourceId,
        role: "historical_signed_claim_not_current_authority",
        original: Buffer.from(raw.originalBase64, "base64").toString("utf8"),
      });
    }
  }
  if (!materialSeen.has(report.sourceId)) {
    const raw = (
      await tx.query<{ data: unknown }>(
        `SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
        [actor.ownerId, scope, report.sourceId],
      )
    ).rows[0]?.data;
    if (!raw) await missing("business_source", report.sourceId);
    else {
      const data = validateBusinessSourceData(raw);
      if (data.originalDigest !== report.originalDigest)
        throw new DomainError(
          409,
          "准确历史原文摘要已变化。",
          "interpretation_correction_history_unavailable",
        );
      materials.push({
        sourceId: report.sourceId,
        role: "independent_historical_material_not_authority",
        original: Buffer.from(data.originalBase64, "base64").toString("utf8"),
      });
    }
  }
  return {
    role: "historical_correction_comparison_only",
    permission: "none",
    canApply: false,
    records,
    captures,
    materials,
    deleted,
  };
}
