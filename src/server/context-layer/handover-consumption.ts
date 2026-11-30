import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
import { inspectHandoverSchema } from "./future-handover";
export const consumeAcceptanceSchema = z.strictObject({
  input: inspectHandoverSchema,
  effect: z.literal("accept_new_obligation"),
  idempotencyKey: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
});
export type ConsumeAcceptance = z.infer<typeof consumeAcceptanceSchema>;
export type ConsumptionResult = {
  policyVersion: "handover-acceptance-1";
  status: string;
  permission: "none";
  canApply: false;
  originalObligation: "retained";
  independentBusinessFactVerification: false;
  reason?: string;
  evidence?: import("../../shared/context-layer").MemoryRef;
  future?: import("../../shared/context-layer").MemoryRef;
  purpose?: string;
  atomicCommitImplemented?: boolean;
  requiresCurrentRecheck?: boolean;
  preview?: import("../../shared/handover-acceptance").AcceptancePreviewDetails;
  sourceId?: string;
  acceptedAt?: string;
  validUntil?: string;
  registeredAt?: string;
  qualificationId?: string;
  review?: ReturnType<
    typeof import("./handover-consumption-policy").assessHandoverConsumptionSemantics
  >;
};
export const consumptionResult = (
  status: string,
  reason?: string,
): ConsumptionResult => ({
  policyVersion: "handover-acceptance-1" as const,
  status,
  permission: "none" as const,
  canApply: false as const,
  originalObligation: "retained" as const,
  independentBusinessFactVerification: false as const,
  ...(reason ? { reason } : {}),
});
/** Owner-level minimal replay/command locator, never a second obligation store. */
export async function consumedCommand(
  tx: Database,
  actor: Actor,
  datasetId: string,
  sourceId: string,
  request: ConsumeAcceptance,
) {
  const prior = (
    await tx.query<{
      dataset_id: string;
      input_hash: string;
      evidence_id: string;
      future_id: string;
    }>(
      "SELECT dataset_id,input_hash,evidence_id,future_id FROM pcl_handover_consumptions WHERE owner_id=$1 AND command_key=$2 FOR UPDATE",
      [actor.ownerId, request.idempotencyKey],
    )
  ).rows[0];
  if (!prior) return null;
  if (
    prior.dataset_id !== datasetId ||
    prior.input_hash !== hash({ sourceId, request })
  )
    throw new DomainError(
      409,
      "此消费命令已用于另一请求。",
      "consumption_command_conflict",
    );
  return {
    ...consumptionResult("already_committed"),
    purpose: "history_locator_only" as const,
    evidence: { objectId: prior.evidence_id, revision: 1 },
    future: { objectId: prior.future_id, revision: 1 },
    requiresCurrentRecheck: true as const,
  };
}

/** Different receipts do not establish different obligations at the same exact business anchor. */
export async function acceptedRelationship(
  tx: Database,
  ownerId: string,
  datasetId: string,
  original: import("../../shared/context-layer").MemoryRef,
  member: import("../../shared/context-layer").MemoryRef,
  effectiveAt: string,
) {
  const rows = await tx.query<{ object_id: string }>(
    `SELECT DISTINCT object_id FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2
    AND snapshot->'payload'->'acceptance'->>'policyVersion'='handover-acceptance-1'
    AND snapshot->'payload'->'acceptance'->'original'=$3::jsonb AND snapshot->'payload'->'acceptance'->'member'=$4::jsonb
    AND snapshot->'payload'->'acceptance'->>'effectiveAt'=$5 ORDER BY object_id LIMIT 2`,
    [
      ownerId,
      datasetId,
      JSON.stringify(original),
      JSON.stringify(member),
      effectiveAt,
    ],
  );
  if (rows.rows.length > 1)
    throw new DomainError(
      409,
      "准确承接历史存在冲突，不能选取最近一项。",
      "acceptance_history_conflict",
    );
  return rows.rows[0]
    ? { objectId: rows.rows[0].object_id, revision: 1 }
    : null;
}
