import type { Database } from "../database";
import type { MemoryRecord } from "../../shared/context-layer";
import { activeDatasetSql, hash } from "./common";
import {
  amendmentEffectSourceSchema,
  obligationAmendmentSchema,
  type AmendmentEffectSource,
} from "./acceptance-amendment-evidence-schema";
import {
  amendmentEventTitle,
  amendmentEventText,
  compareAcceptanceAmendmentEffect,
} from "./acceptance-amendment-effect";
import {
  verifyAmendmentSourceRow,
  type AmendmentSourceRow,
} from "./acceptance-amendment-storage";
import type { AcceptanceAmendmentRecord } from "./acceptance-amendment-record";
import {
  amendmentControlContent,
  amendmentControlVersion,
  amendmentSnapshot,
} from "./acceptance-amendment-controls";
import { acceptanceEventSource } from "./acceptance-effect";
import { validateSourceEvidenceMaterial } from "./source-evidence";
import { acceptedRelationship } from "./handover-consumption";
import { businessReceiptKey } from "./business-source-record";
import {
  businessAuthoritySchema,
  businessLifecycleSchema,
} from "./handover-business-controls";

export interface AmendmentEffectRow {
  id: string;
  scope: string;
  history_key: string;
  source_id: string;
  future_id: string;
  status: "active" | "retired";
  data: {
    storedRecordDigest: string;
    writeEpoch: number;
    verification: Omit<AcceptanceAmendmentRecord, "originalBase64">;
  };
}
const descriptor = (r: MemoryRecord) => ({
  objectId: r.id,
  revision: r.revision,
  scope: r.scope,
  payload: r.payload,
  sourceRefs: r.sourceRefs,
  sourceEvidence: r.sourceEvidence ?? [],
  derivedFrom: r.derivedFrom,
});
/** Strict minimal historical closure, including after an explicitly deleted original. No current authentication. */
export function amendedPairShape(
  future: MemoryRecord,
  event: MemoryRecord,
  prior: MemoryRecord,
): boolean {
  try {
    if (
      future.payload.kind !== "future_item" ||
      prior.payload.kind !== "future_item" ||
      !prior.payload.terms ||
      !prior.payload.acceptance ||
      event.payload.kind !== "event"
    )
      return false;
    const p = future.payload,
      old = prior.payload,
      a = obligationAmendmentSchema.parse(p.amendment),
      s = amendmentEffectSourceSchema.parse(event.sourceEvidence?.[0]),
      q = s.query;
    const terms = {
      ...old.terms!,
      deliverable: p.terms?.deliverable,
      completionCriterion: p.terms?.completionCriterion,
      time: p.dueAt !== old.dueAt ? null : old.terms!.time,
    };
    const expected = { ...old, dueAt: p.dueAt, terms, amendment: a };
    const refs = [
      s.target,
      s.member,
      s.historicalRefs[5],
      s.historicalRefs[6],
      ...[terms.project, terms.recipient]
        .filter(Boolean)
        .map((r) => ({ objectId: r!.objectId, revision: r!.revision })),
    ];
    const current = [...new Map(refs.map((r) => [r.objectId, r])).values()];
    if (
      new Set(refs.map((r) => r.objectId)).size !==
      new Set(refs.map((r) => hash(r))).size
    )
      return false;
    return (
      future.id === prior.id &&
      prior.revision === 1 &&
      future.revision === 2 &&
      event.revision === 1 &&
      event.id !== future.id &&
      future.scope === prior.scope &&
      event.scope === prior.scope &&
      hash(p) === hash(expected) &&
      hash({ dueAt: p.dueAt, terms: p.terms }) !==
        hash({ dueAt: old.dueAt, terms: old.terms }) &&
      hash(a.prior) === hash({ objectId: prior.id, revision: 1 }) &&
      hash(a.evidence) === hash({ objectId: event.id, revision: 1 }) &&
      a.sourceId === s.sourceId &&
      a.historyKey === s.historyKey &&
      a.effectiveAt === q.effectiveAt &&
      q.future.objectId === prior.id &&
      q.future.revision === 1 &&
      q.successor.revision === 2 &&
      s.issuerId === q.issuerId &&
      s.payloadDigest === q.payloadDigest &&
      hash(s.target) === hash(old.acceptance!.original) &&
      hash(s.member) === hash(old.acceptance!.member) &&
      hash(s.historicalRefs[0]) === hash(s.target) &&
      hash(s.historicalRefs[1]) === hash(old.acceptance!.evidence) &&
      hash(s.historicalRefs[2]) === hash(a.prior) &&
      hash(s.historicalRefs[3]) === hash(s.member) &&
      hash(s.historicalRefs[5]) === hash(old.acceptance!.differentDecision) &&
      s.historyKey ===
        hash({
          policyVersion: "acceptance-amendment-material-history-1",
          scope: prior.scope,
          futureId: prior.id,
          successorRevision: 2,
        }) &&
      q.proposedBusinessDigest ===
        hash({
          subject: p.subject,
          value: p.value,
          dueAt: p.dueAt,
          terms: p.terms,
        }) &&
      event.sourceEvidence?.length === 1 &&
      event.sourceRefs.length === 0 &&
      event.payload.title === amendmentEventTitle &&
      event.payload.text === amendmentEventText &&
      event.payload.attribution === "other" &&
      event.payload.occurredAt === q.effectiveAt &&
      Object.keys(event.payload).sort().join() ===
        "attribution,kind,occurredAt,text,title" &&
      hash(event.derivedFrom) === hash(current) &&
      hash(future.derivedFrom) ===
        hash([{ objectId: event.id, revision: 1 }, ...current]) &&
      future.sourceRefs.length === 0 &&
      !future.sourceEvidence?.length
    );
  } catch {
    return false;
  }
}
export async function verifyAmendmentEffectRow(
  tx: Database,
  ownerId: string,
  datasetId: string,
  row: AmendmentEffectRow,
) {
  if (
    Object.keys(row.data).sort().join() !==
      "storedRecordDigest,verification,writeEpoch" ||
    "originalBase64" in row.data.verification ||
    !Number.isSafeInteger(row.data.writeEpoch) ||
    row.data.writeEpoch < 1
  )
    throw Error("amendment_effect_shape");
  const raw = (
    await tx.query<AmendmentSourceRow>(
      "SELECT id,scope,issuer_id,history_key,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
      [ownerId, datasetId, row.source_id],
    )
  ).rows[0];
  if (
    !raw ||
    hash(raw.data) !== row.data.storedRecordDigest ||
    row.history_key !== raw.history_key ||
    row.scope !== raw.scope
  )
    throw Error("amendment_effect_raw");
  const verification = {
    ...row.data.verification,
    originalBase64: raw.data.originalBase64,
  };
  const historical = await verifyAmendmentSourceRow(tx, ownerId, datasetId, {
    ...raw,
    data: verification,
  });
  const versions = (
    await tx.query<{ snapshot: MemoryRecord }>(
      "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND ((object_id=$3 AND revision=1) OR (object_id=$4 AND revision=2))",
      [ownerId, datasetId, row.id, row.future_id],
    )
  ).rows.map((r) => r.snapshot);
  const event = versions.find((r) => r.id === row.id),
    future = versions.find((r) => r.id === row.future_id);
  if (
    !event ||
    !future ||
    !amendedPairShape(
      future,
      event,
      historical.binding.original.comparison.future,
    ) ||
    !compareAcceptanceAmendmentEffect(
      { event: descriptor(event), successor: descriptor(future) },
      row.source_id,
      row.id,
      verification,
      historical.binding,
    ).matches
  )
    throw Error("amendment_effect_pair");
  return { raw, verification, ...historical, event, future };
}
/** Local current source support only. Recursion through exact current Memory dependencies is still required. */
export async function loadAmendmentCurrentBasis(
  tx: Database,
  ownerId: string,
  scope: string,
  evidence: AmendmentEffectSource,
  now: Date,
  renewed?: {
    controls?: AmendmentEffectSource["controls"];
    observedAt: string;
    validUntil: string;
  },
) {
  try {
    if (
      now.getTime() < Date.parse(renewed?.observedAt ?? evidence.observedAt) ||
      now.getTime() >= Date.parse(renewed?.validUntil ?? evidence.validUntil)
    )
      return false;
    const rows = (
      await tx.query<AmendmentEffectRow & { dataset_id: string }>(
        `SELECT * FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND source_id=$2 AND history_key=$3`,
        [ownerId, evidence.sourceId, evidence.historyKey],
      )
    ).rows;
    if (
      rows.length !== 1 ||
      (!renewed && rows[0].status !== "active") ||
      rows[0].scope !== scope
    )
      return false;
    const row = rows[0],
      checked = await verifyAmendmentEffectRow(
        tx,
        ownerId,
        row.dataset_id,
        row,
      );
    if (
      evidence.query.ownerId !== ownerId ||
      evidence.query.datasetId !== row.dataset_id ||
      evidence.query.scope !== scope ||
      (Date.parse(checked.verification.validUntil) >
        Date.parse(renewed?.observedAt ?? evidence.observedAt) &&
        !!renewed) ||
      hash(checked.event.sourceEvidence?.[0]) !== hash(evidence)
    )
      return false;
    const ledger = (
      await tx.query(
        "SELECT * FROM pcl_acceptance_amendment_consumptions WHERE owner_id=$1 AND (history_key=$2 OR event_id=$3 OR future_id=$4)",
        [ownerId, row.history_key, row.id, row.future_id],
      )
    ).rows;
    if (
      ledger.length !== 1 ||
      ledger[0].status !== "consumed" ||
      ledger[0].scope !== scope ||
      ledger[0].dataset_id !== row.dataset_id ||
      ledger[0].source_id !== row.source_id ||
      ledger[0].event_id !== row.id ||
      ledger[0].future_id !== row.future_id ||
      ledger[0].history_key !== row.history_key
    )
      return false;
    const stored = (
      await tx.query(
        "SELECT * FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND (history_key=$2 OR source_id=$3)",
        [ownerId, row.history_key, row.source_id],
      )
    ).rows;
    if (
      stored.length !== 1 ||
      stored[0].status !== "stored" ||
      stored[0].scope !== scope ||
      stored[0].future_id !== row.future_id ||
      stored[0].history_key !== row.history_key ||
      stored[0].source_id !== row.source_id ||
      stored[0].dataset_id !== row.dataset_id ||
      stored[0].original_digest !== evidence.originalDigest
    )
      return false;
    const route = (
      await tx.query<{ write_epoch: number }>(
        "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1 AND active_dataset_id=$2",
        [ownerId, row.dataset_id],
      )
    ).rows[0];
    if (
      !route ||
      Number(route.write_epoch) !== row.data.writeEpoch ||
      (
        await tx.query(
          "SELECT 1 FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=$2 AND ((entity_kind='amendment_source' AND entity_id=$3) OR (entity_kind='amendment_effect' AND entity_id=$4))",
          [ownerId, row.dataset_id, row.source_id, row.id],
        )
      ).rows.length
    )
      return false;
    // Exact current rows must still equal their immutable versions, not only share a revision number.
    const references = [
        ...checked.event.derivedFrom,
        {
          objectId: checked.binding.original.comparison.originalResponsible.id,
          revision:
            checked.binding.original.comparison.originalResponsible.revision,
        },
      ],
      visited = new Set<string>();
    for (const ref of references) {
      const key = `${ref.objectId}@${ref.revision}`;
      if (visited.has(key)) continue;
      if (visited.size >= 512) return false;
      visited.add(key);
      const pair = (
        await tx.query<{
          snapshot: MemoryRecord;
          current: Record<string, unknown>;
        }>(
          "SELECT v.snapshot,to_jsonb(o) AS current FROM pcl_objects o JOIN pcl_object_versions v ON v.owner_id=o.owner_id AND v.dataset_id=o.dataset_id AND v.object_id=o.id AND v.revision=o.revision WHERE o.owner_id=$1 AND o.dataset_id=$2 AND o.id=$3 AND o.revision=$4",
          [ownerId, row.dataset_id, ref.objectId, ref.revision],
        )
      ).rows[0];
      if (
        !pair ||
        pair.snapshot.id !== ref.objectId ||
        pair.snapshot.revision !== ref.revision ||
        pair.snapshot.scope !== scope ||
        pair.current.superseded ||
        pair.current.scope !== scope ||
        hash(pair.current.payload) !== hash(pair.snapshot.payload) ||
        hash(pair.current.source_refs) !== hash(pair.snapshot.sourceRefs) ||
        hash(pair.current.source_evidence ?? []) !==
          hash(pair.snapshot.sourceEvidence ?? []) ||
        hash(pair.current.derived_from) !== hash(pair.snapshot.derivedFrom) ||
        Number(pair.current.commit_sequence) !== pair.snapshot.commitSequence
      )
        return false;
      for (const source of pair.snapshot.sourceRefs) {
        const capture = (
          await tx.query<{
            current: unknown;
            historical: unknown;
            scope: string;
          }>(
            "SELECT c.data AS current,v.data AS historical,c.scope FROM pcl_captures c JOIN pcl_capture_versions v ON v.owner_id=c.owner_id AND v.dataset_id=c.dataset_id AND v.capture_id=c.id AND v.revision=c.revision WHERE c.owner_id=$1 AND c.dataset_id=$2 AND c.id=$3 AND c.revision=$4",
            [ownerId, row.dataset_id, source.captureId, source.revision],
          )
        ).rows[0];
        if (
          !capture ||
          capture.scope !== scope ||
          hash(capture.current) !== hash(capture.historical)
        )
          return false;
      }
      references.push(...pair.snapshot.derivedFrom);
    }
    const oldEvent = checked.binding.original.comparison.event,
      oldSource = acceptanceEventSource(oldEvent);
    if (!oldSource) return false;
    const oldCurrent = (
      await tx.query<{
        id: string;
        revision: number;
        payload: unknown;
        source_refs: unknown;
        source_evidence: unknown;
        derived_from: unknown;
        superseded: boolean;
        scope: string;
        commit_sequence: number;
      }>(
        `SELECT * FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [ownerId, oldEvent.id],
      )
    ).rows[0];
    if (
      !oldCurrent ||
      oldCurrent.superseded ||
      oldCurrent.revision !== oldEvent.revision ||
      Number(oldCurrent.commit_sequence) !== oldEvent.commitSequence ||
      oldCurrent.scope !== oldEvent.scope ||
      hash(oldCurrent.payload) !== hash(oldEvent.payload) ||
      hash(oldCurrent.source_refs) !== hash(oldEvent.sourceRefs) ||
      hash(oldCurrent.source_evidence ?? []) !==
        hash(oldEvent.sourceEvidence ?? []) ||
      hash(oldCurrent.derived_from) !== hash(oldEvent.derivedFrom)
    )
      return false;
    const events = (
      await tx.query<{ object_id: string }>(
        "SELECT DISTINCT object_id FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND snapshot->'sourceEvidence' @> $3::jsonb LIMIT 2",
        [
          ownerId,
          row.dataset_id,
          JSON.stringify([
            {
              kind: "business_source",
              target: oldSource.target,
              member: oldSource.member,
              effectiveAt: oldSource.effectiveAt,
            },
          ]),
        ],
      )
    ).rows;
    if (events.length !== 1 || events[0].object_id !== oldEvent.id)
      return false;
    const parent = (
      await tx.query<{
        data: unknown;
        issuer_id: string;
        receipt_key: string;
        scope: string;
      }>(
        `SELECT data,issuer_id,receipt_key,scope FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [ownerId, oldSource.sourceId],
      )
    ).rows[0];
    if (!parent || parent.scope !== scope) return false;
    const old = validateSourceEvidenceMaterial(
        oldSource,
        parent.data,
        ownerId,
        scope,
      ),
      key = businessReceiptKey(old.payload.issuerId, old.payload.receiptId);
    if (
      Date.parse(old.payload.expiresAt) <= now.getTime() ||
      parent.issuer_id !== old.payload.issuerId ||
      parent.receipt_key !== key
    )
      return false;
    const unique = await acceptedRelationship(
      tx,
      ownerId,
      row.dataset_id,
      oldSource.target,
      oldSource.member,
      oldSource.effectiveAt,
    );
    if (hash(unique) !== hash(evidence.query.future)) return false;
    const floor = (
      await tx.query(
        "SELECT * FROM pcl_handover_business_replays WHERE owner_id=$1 AND receipt_key=$2",
        [ownerId, key],
      )
    ).rows[0];
    const originalLedger = (
      await tx.query(
        "SELECT * FROM pcl_handover_consumptions WHERE owner_id=$1 AND receipt_key=$2",
        [ownerId, key],
      )
    ).rows[0];
    if (
      !floor ||
      floor.status === "deleted" ||
      floor.dataset_id !== row.dataset_id ||
      floor.source_id !== oldSource.sourceId ||
      floor.digest !== oldSource.payloadDigest ||
      floor.binding_hash !==
        hash({
          datasetId: row.dataset_id,
          binding: old.data.binding,
          controls: old.data.controls,
        }) ||
      !originalLedger ||
      originalLedger.dataset_id !== row.dataset_id ||
      originalLedger.source_id !== oldSource.sourceId ||
      originalLedger.source_digest !== oldSource.payloadDigest ||
      originalLedger.evidence_id !== oldEvent.id ||
      originalLedger.future_id !== row.future_id
    )
      return false;
    for (const plane of ["authority", "lifecycle"] as const)
      for (const [c, isNew] of [
        [(renewed?.controls ?? evidence.controls)[plane], true],
        [oldSource.controls[plane], false],
      ] as const) {
        const control = (
          await tx.query<{
            anchor_hash: string;
            version: number;
            content_hash: string;
            snapshot: unknown;
            checked_at: Date | string;
            revoked: boolean;
            quarantined: boolean;
          }>(
            "SELECT anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
            [
              ownerId,
              isNew ? evidence.issuerId : oldSource.issuerId,
              plane,
              c.key,
            ],
          )
        ).rows[0];
        if (
          !control ||
          control.revoked ||
          control.quarantined ||
          control.anchor_hash !== c.anchor ||
          (isNew && renewed && !renewed.controls
            ? Number(control.version) < c.version ||
              (Number(control.version) === c.version &&
                control.content_hash !== c.digest)
            : Number(control.version) !== c.version ||
              control.content_hash !== c.digest)
        )
          return false;
        if (isNew) {
          const snap = amendmentSnapshot(plane, control.snapshot);
          if (
            snap.revoked ||
            amendmentControlVersion(snap) !== Number(control.version) ||
            amendmentControlContent(snap) !== control.content_hash ||
            ((!renewed || renewed.controls) &&
              (amendmentControlContent(snap) !== c.digest ||
                amendmentControlVersion(snap) !== c.version)) ||
            Date.parse(snap.checkedAt) < Date.parse(c.checkedAt) ||
            Date.parse(snap.checkedAt) > now.getTime() ||
            ((!renewed || renewed.controls) &&
              Date.parse(snap.validUntil) <
                Date.parse(renewed?.validUntil ?? evidence.validUntil)) ||
            new Date(control.checked_at).getTime() !==
              Date.parse(snap.checkedAt)
          )
            return false;
        } else {
          const snap = (
            plane === "authority"
              ? businessAuthoritySchema
              : businessLifecycleSchema
          ).parse(control.snapshot);
          if (
            snap.revoked ||
            hash(
              plane === "authority"
                ? snap
                : { ...snap, checkedAt: null, validUntil: null },
            ) !== c.digest ||
            new Date(control.checked_at).getTime() > now.getTime() ||
            (plane === "lifecycle" &&
              new Date(control.checked_at).getTime() !==
                Date.parse((snap as { checkedAt: string }).checkedAt))
          )
            return false;
        }
      }
    const current = (
      await tx.query<{
        id: string;
        revision: number;
        superseded: boolean;
        scope: string;
        payload: unknown;
        source_refs: unknown;
        source_evidence: unknown;
        derived_from: unknown;
        commit_sequence: number;
      }>(
        `SELECT * FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=ANY($2::text[])`,
        [ownerId, [row.id, row.future_id]],
      )
    ).rows;
    for (const expected of [checked.event, checked.future]) {
      const actual = current.find((r) => r.id === expected.id);
      if (
        !actual ||
        actual.superseded ||
        actual.revision !== expected.revision ||
        Number(actual.commit_sequence) !== expected.commitSequence ||
        actual.scope !== expected.scope ||
        hash(actual.payload) !== hash(expected.payload) ||
        hash(actual.source_refs) !== hash(expected.sourceRefs) ||
        hash(actual.source_evidence ?? []) !==
          hash(expected.sourceEvidence ?? []) ||
        hash(actual.derived_from) !== hash(expected.derivedFrom)
      )
        return false;
    }
    return { ...checked, row };
  } catch {
    return false;
  }
}

/** Original consumption support remains bounded by its original frame. */
export async function amendmentEvidenceCurrent(
  tx: Database,
  ownerId: string,
  scope: string,
  evidence: AmendmentEffectSource,
  now: Date,
) {
  return !!(await loadAmendmentCurrentBasis(tx, ownerId, scope, evidence, now));
}
