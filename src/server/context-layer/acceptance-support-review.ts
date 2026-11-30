import type { AcceptanceSupportReviewResult } from "../../shared/acceptance-support";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import type { MemoryRecord } from "../../shared/context-layer";
import { DomainError } from "../core";
import { MemoryService } from "./memory";
import { activeDatasetSql, hash } from "./common";
import { inspectHandoverSchema } from "./future-handover";
import {
  acceptanceEventSource,
  exactAcceptedObligation,
} from "./acceptance-effect";
import { acceptedRelationship } from "./handover-consumption";
import { validateSourceEvidenceMaterial } from "./source-evidence";
import { businessReceiptKey } from "./business-source-record";

export const acceptanceSupportReviewSchema = z.strictObject({
  input: inspectHandoverSchema,
  effect: z.literal("review_existing_acceptance_support"),
  future: inspectHandoverSchema.shape.target,
});
export type AcceptanceSupportReview = z.infer<
  typeof acceptanceSupportReviewSchema
>;
export const supportReviewResult = (
  status: string,
  reason?: string,
): AcceptanceSupportReviewResult => ({
  policyVersion: "acceptance-support-review-1",
  purpose: "acceptance_support_review_only",
  status,
  permission: "none",
  canApply: false,
  qualificationRegistered: false,
  ...(reason ? { reason } : {}),
});
function fail(): never {
  throw new DomainError(
    409,
    "既有承接效果或原始依据已变化，请重新读取。",
    "acceptance_support_origin_changed",
  );
}
const originalShape = (record: MemoryRecord) => ({
  ...record,
  dependenciesValid: false,
});
/** Exact current installed records with expired effect support allowed only as historical input. */
export async function loadAcceptanceSupportOrigin(
  tx: Database,
  actor: Actor,
  datasetId: string,
  request: AcceptanceSupportReview,
  now: Date,
) {
  const mem = new MemoryService(tx, { now: () => now }),
    future = await mem.getMemory(actor, request.future.objectId);
  if (
    future.revision !== request.future.revision ||
    future.scope !== request.input.scope ||
    future.superseded ||
    future.payload.kind !== "future_item" ||
    !future.payload.acceptance
  )
    fail();
  const acceptance = future.payload.acceptance;
  if (
    hash(acceptance.original) !== hash(request.input.target) ||
    hash(acceptance.member) !== hash(request.input.member)
  )
    fail();
  const original = await mem.getMemory(actor, acceptance.original.objectId),
    event = await mem.getMemory(actor, acceptance.evidence.objectId),
    source = acceptanceEventSource(event);
  if (
    !source ||
    original.superseded ||
    !original.dependenciesValid ||
    original.revision !== acceptance.original.revision ||
    event.superseded ||
    event.revision !== acceptance.evidence.revision ||
    !exactAcceptedObligation(future, original, event)
  )
    fail();
  for (const record of [future, event, original]) {
    const snapshot = (
      await tx.query<{ snapshot: MemoryRecord }>(
        "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 AND revision=$4",
        [actor.ownerId, datasetId, record.id, record.revision],
      )
    ).rows[0]?.snapshot;
    if (
      !snapshot ||
      hash(originalShape(snapshot)) !== hash(originalShape(record))
    )
      fail();
  }
  const unique = await acceptedRelationship(
    tx,
    actor.ownerId,
    datasetId,
    source.target,
    source.member,
    source.effectiveAt,
  );
  if (hash(unique) !== hash(request.future)) fail();
  const events = await tx.query<{ object_id: string }>(
    `SELECT DISTINCT object_id FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2
     AND snapshot->'sourceEvidence' @> $3::jsonb ORDER BY object_id LIMIT 2`,
    [
      actor.ownerId,
      datasetId,
      JSON.stringify([
        {
          kind: "business_source",
          target: source.target,
          member: source.member,
          effectiveAt: source.effectiveAt,
        },
      ]),
    ],
  );
  if (events.rows.length !== 1 || events.rows[0].object_id !== event.id) fail();
  const row = (
    await tx.query<{
      data: unknown;
      issuer_id: string;
      receipt_key: string;
      scope: string;
    }>(
      `SELECT data,issuer_id,receipt_key,scope FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [actor.ownerId, source.sourceId],
    )
  ).rows[0];
  if (!row || row.scope !== request.input.scope) fail();
  const { data, payload } = validateSourceEvidenceMaterial(
      source,
      row.data,
      actor.ownerId,
      request.input.scope,
    ),
    receiptKey = businessReceiptKey(payload.issuerId, payload.receiptId);
  if (
    Date.parse(payload.expiresAt) <= now.getTime() ||
    row.issuer_id !== payload.issuerId ||
    row.receipt_key !== receiptKey
  )
    fail();
  const ledger = (
    await tx.query<{
      source_id: string;
      source_digest: string;
      evidence_id: string;
      future_id: string;
      dataset_id: string;
    }>(
      "SELECT source_id,source_digest,evidence_id,future_id,dataset_id FROM pcl_handover_consumptions WHERE owner_id=$1 AND receipt_key=$2",
      [actor.ownerId, receiptKey],
    )
  ).rows[0];
  const floor = (
    await tx.query<{
      source_id: string;
      digest: string;
      binding_hash: string;
      status: string;
      dataset_id: string;
    }>(
      "SELECT source_id,digest,binding_hash,status,dataset_id FROM pcl_handover_business_replays WHERE owner_id=$1 AND receipt_key=$2",
      [actor.ownerId, receiptKey],
    )
  ).rows[0];
  if (
    !ledger ||
    ledger.dataset_id !== datasetId ||
    ledger.source_id !== source.sourceId ||
    ledger.source_digest !== source.payloadDigest ||
    ledger.evidence_id !== event.id ||
    ledger.future_id !== future.id ||
    !floor ||
    floor.dataset_id !== datasetId ||
    floor.status === "deleted" ||
    floor.source_id !== source.sourceId ||
    floor.digest !== source.payloadDigest ||
    floor.binding_hash !==
      hash({ datasetId, binding: data.binding, controls: data.controls })
  )
    fail();
  const different = await mem.getMemory(
    actor,
    source.differentDecision.objectId,
  );
  if (
    different.scope !== request.input.scope ||
    different.revision !== source.differentDecision.revision ||
    different.superseded ||
    !different.dependenciesValid
  )
    fail();
  return {
    original,
    future,
    event,
    source,
    data,
    different,
    digest: hash({
      future: originalShape(future),
      event: originalShape(event),
      original: originalShape(original),
      source,
      different: originalShape(different),
      data,
      ledger,
      floor,
    }),
  };
}
export function boundedSupportReview(response: AcceptanceSupportReviewResult) {
  if (Buffer.byteLength(JSON.stringify(response), "utf8") > 262144)
    throw new DomainError(
      409,
      "完整原始依据超过核对容量，请缩小来源范围。",
      "acceptance_support_review_limit",
    );
  return response;
}
