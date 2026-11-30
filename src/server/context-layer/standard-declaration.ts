import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { activeDatasetSql, authorizeScope, hash } from "./common";
import { inspectHandoverSchema } from "./future-handover";
import { standardEvidenceReferenceSchema } from "./standard-evidence-schema";

export const consumeStandardDeclarationSchema = z.strictObject({
  input: inspectHandoverSchema,
  effect: z.literal("declare_original_release_standard"),
  standardSourceId: z.string().regex(/^stdsource_[0-9a-f-]{36}$/),
});
export type ConsumeStandardDeclaration = z.infer<
  typeof consumeStandardDeclarationSchema
>;
type StandardDeclarationResult = {
  policyVersion: "handover-standard-declaration-consumption-1";
  purpose: "source_attributed_standard_declaration";
  status: string;
  permission: "none";
  canApply: false;
  originalObligation: "retained";
  independentBusinessFactVerification: false;
  reason?: string;
  sourceId?: string;
  acceptedAt?: string;
  validUntil?: string;
  review?: ReturnType<
    typeof import("./handover-consumption-policy").assessHandoverConsumptionSemantics
  >;
};
export const standardDeclarationResult = (
  status: string,
  reason?: string,
): StandardDeclarationResult => ({
  policyVersion: "handover-standard-declaration-consumption-1" as const,
  purpose: "source_attributed_standard_declaration" as const,
  status,
  permission: "none" as const,
  canApply: false as const,
  originalObligation: "retained" as const,
  independentBusinessFactVerification: false as const,
  ...(reason ? { reason } : {}),
});

/** Exact Memory history only. Does not assert current source support or use an old read to write. */
export async function standardDeclarationHistory(
  tx: Database,
  actor: Actor,
  request: ConsumeStandardDeclaration,
) {
  const rows = (
    await tx.query<{
      id: string;
      revision: number;
      scope: string;
      source_evidence: unknown[];
    }>(
      `SELECT id,revision,scope,source_evidence FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}
     AND jsonb_array_length(source_evidence)=1
     AND EXISTS(SELECT 1 FROM jsonb_array_elements(source_evidence) e WHERE e->>'kind'='standard_source' AND e->>'sourceId'=$2) LIMIT 2`,
      [actor.ownerId, request.standardSourceId],
    )
  ).rows;
  if (rows.length > 1)
    throw new DomainError(
      409,
      "标准沿革存在冲突，请重新核对。",
      "standard_history_conflict",
    );
  if (!rows.length) return null;
  const row = rows[0],
    evidence = standardEvidenceReferenceSchema.parse(row.source_evidence[0]);
  await authorizeScope(tx, actor, row.scope);
  if (
    row.scope !== request.input.scope ||
    hash(evidence.target) !== hash(request.input.target) ||
    hash(evidence.member) !== hash(request.input.member)
  )
    throw new DomainError(
      409,
      "标准沿革与所选事项不匹配。",
      "standard_history_mismatch",
    );
  return {
    ...standardDeclarationResult("already_committed"),
    purpose: "history_locator_only" as const,
    event: { objectId: row.id, revision: row.revision },
    atomicCommitImplemented: true as const,
  };
}
