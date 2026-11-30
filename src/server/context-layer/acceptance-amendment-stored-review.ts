import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
import {
  readAcceptanceAmendmentMaterial,
  acceptanceAmendmentDigest,
} from "./acceptance-amendment-material";
import { acceptanceAmendmentHistoryKey } from "./acceptance-amendment-record";
import {
  verifyAmendmentSourceRow,
  type AmendmentSourceRow,
} from "./acceptance-amendment-storage";
import type { ReviewStoredAcceptanceAmendment } from "../../shared/acceptance-amendment-consumption-review";

const invalid = (): never => {
  throw new DomainError(
    409,
    "已存修订原文或唯一沿革已变化。",
    "acceptance_amendment_stored_changed",
  );
};
/** Reads actual owner history independently; does not install a trust or write permit. */
export async function loadStoredAmendmentReview(
  tx: Database,
  ownerId: string,
  datasetId: string,
  request: ReviewStoredAcceptanceAmendment,
) {
  const sources = (
    await tx.query<AmendmentSourceRow>(
      "SELECT id,scope,issuer_id,history_key,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 ORDER BY id LIMIT 129",
      [ownerId, datasetId],
    )
  ).rows;
  const history = (
    await tx.query<{
      history_key: string;
      command_key: string;
      command_hash: string;
      scope: string;
      future_id: string;
      source_id: string;
      dataset_id: string;
      original_digest: string;
      status: string;
    }>(
      "SELECT history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1 ORDER BY history_key LIMIT 129",
      [ownerId],
    )
  ).rows;
  if (sources.length > 128 || history.length > 128) return invalid();
  const row = sources.find((r) => r.id === request.sourceId);
  if (!row || row.scope !== request.input.scope) return invalid();
  const payload = readAcceptanceAmendmentMaterial(
    Buffer.from(row.data.originalBase64, "base64"),
  ).payload;
  const ledger = history.filter(
    (r) => r.history_key === row.history_key || r.source_id === row.id,
  );
  const h = ledger[0];
  if (
    ledger.length !== 1 ||
    h.status !== "stored" ||
    h.dataset_id !== datasetId ||
    h.source_id !== row.id ||
    h.history_key !== row.history_key ||
    h.scope !== row.scope ||
    h.future_id !== request.future.objectId ||
    h.original_digest !== row.data.originalDigest ||
    payload.ownerId !== ownerId ||
    payload.datasetId !== datasetId ||
    payload.scope !== request.input.scope ||
    acceptanceAmendmentDigest(payload.future) !==
      acceptanceAmendmentDigest(request.future) ||
    acceptanceAmendmentHistoryKey(payload) !== row.history_key ||
    (
      await tx.query(
        "SELECT 1 FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=$2 AND entity_kind='amendment_source' AND entity_id=$3",
        [ownerId, datasetId, row.id],
      )
    ).rows.length
  )
    return invalid();
  await verifyAmendmentSourceRow(tx, ownerId, datasetId, row);
  return { row, fingerprint: hash({ sources, history }) };
}
