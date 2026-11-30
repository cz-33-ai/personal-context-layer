import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { MemoryRecord } from "../../shared/context-layer";
import type { Database } from "../database";
import { DomainError } from "../core";
import { activeDatasetSql, authorizeScope, hash } from "./common";
import { inspectHandoverSchema } from "./future-handover";
import { MemoryService } from "./memory";
import { exactReleasedSuccessor, releaseEventPair } from "./release-effect";

export const consumeReleaseSchema = z.strictObject({
  input: inspectHandoverSchema,
  effect: z.literal("release_original_obligation"),
  standardSourceId: z.string().regex(/^stdsource_[0-9a-f-]{36}$/),
});
export type ConsumeRelease = z.infer<typeof consumeReleaseSchema>;
type ReleaseConsumptionResult = {
  policyVersion: "handover-release-consumption-1";
  purpose: "source_attributed_original_obligation_release";
  status: string;
  permission: "none";
  canApply: false;
  independentBusinessFactVerification: false;
  reason?: string;
  sourceId?: string;
  acceptedAt?: string;
  validUntil?: string;
  review?: ReturnType<
    typeof import("./handover-consumption-policy").assessHandoverConsumptionSemantics
  >;
};
export const releaseConsumptionResult = (
  status: string,
  reason?: string,
): ReleaseConsumptionResult => ({
  policyVersion: "handover-release-consumption-1" as const,
  purpose: "source_attributed_original_obligation_release" as const,
  status,
  permission: "none" as const,
  canApply: false as const,
  independentBusinessFactVerification: false as const,
  ...(reason ? { reason } : {}),
});

/** Canonical Memory history only: no source calls, current qualification or renewal. */
export async function releaseConsumptionHistory(
  tx: Database,
  actor: Actor,
  request: ConsumeRelease,
  effectiveAt: string,
) {
  const rows = (
    await tx.query<{ id: string }>(
      `SELECT id FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(source_evidence) e
       WHERE e->>'kind'='business_release_source' AND e->'target'=$2::jsonb) LIMIT 2`,
      [actor.ownerId, JSON.stringify(request.input.target)],
    )
  ).rows;
  if (rows.length > 1)
    throw new DomainError(
      409,
      "解除沿革存在冲突，请重新核对。",
      "release_history_conflict",
    );
  if (!rows.length) return null;
  const memory = new MemoryService(tx),
    event = await memory.getMemory(actor, rows[0].id),
    current = await memory.getMemory(actor, request.input.target.objectId),
    pair = releaseEventPair(event),
    prior = (
      await tx.query<{ snapshot: MemoryRecord }>(
        `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
        [
          actor.ownerId,
          request.input.target.objectId,
          request.input.target.revision,
        ],
      )
    ).rows[0]?.snapshot;
  await authorizeScope(tx, actor, request.input.scope);
  if (
    !pair ||
    !prior ||
    event.scope !== request.input.scope ||
    current.scope !== request.input.scope ||
    hash(pair.business.target) !== hash(request.input.target) ||
    hash(pair.business.member) !== hash(request.input.member) ||
    pair.business.effectiveAt !== effectiveAt ||
    pair.standard.sourceId !== request.standardSourceId ||
    !exactReleasedSuccessor(current, prior, event)
  )
    throw new DomainError(
      409,
      "解除沿革与所选原事项、人物或标准不匹配。",
      "release_history_mismatch",
    );
  return {
    ...releaseConsumptionResult("already_committed"),
    purpose: "history_locator_only" as const,
    event: { objectId: event.id, revision: event.revision },
    future: { objectId: current.id, revision: current.revision },
    atomicCommitImplemented: true as const,
  };
}
