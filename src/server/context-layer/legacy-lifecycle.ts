import { redactLegacyArchive } from "./legacy-archive";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError, ContextService as LegacyContext } from "../core";
import { lockOwnerRoute, type OwnerRoute } from "../owner-routing";
import { authorizeScope, hash, requireOperation } from "./common";
import { invalidateLegacyPreparations } from "./legacy-migration-control";
import { invalidatePortableCopies } from "./portability-control";
import type { MaintenanceTicket } from "./maintenance";

export interface LegacyRestriction {
  entity_type: "source" | "item";
  entity_id: string;
  invalid_through_revision: number;
  deleted: boolean;
  ledger_revision: number;
  recorded_at: Date | string;
}
const ticket = z.strictObject({
  token: z.uuid(),
  epoch: z.number().int().min(1).max(2147483646),
});
const deletion = z.strictObject({
  maintenance: ticket,
  entityType: z.enum(["source", "item"]),
  entityId: z.string().min(1).max(160),
  idempotencyKey: z.string().min(1).max(160),
});
export function authorizeLegacyControl(actor: Actor) {
  requireOperation(actor, "manage");
  if (actor.clientId || actor.grantId)
    throw new DomainError(
      403,
      "此操作需要本人完整管理权限。",
      "operation_denied",
    );
  if (!actor.scopes.includes("all") && !actor.scopes.includes("*"))
    throw new DomainError(403, "此操作需要本人完整管理权限。", "scope_denied");
}
export function requireLegacyMaintenance(
  route: OwnerRoute | null,
  input: MaintenanceTicket,
) {
  if (
    !route ||
    !ticket.safeParse(input).success ||
    route.backend !== "legacy" ||
    route.datasetId !== "default" ||
    route.mode !== "maintenance" ||
    route.writeEpoch !== input.epoch ||
    route.maintenanceToken !== input.token
  )
    throw new DomainError(
      409,
      "维护凭据已变化，请重新检查。",
      "migration_maintenance_lost",
    );
}
/** Under the route lock. UNION removes cycles; the cap refuses an incomplete alias closure. */
async function aliases(
  tx: Database,
  ownerId: string,
  type: string,
  ids: string[],
) {
  const result = await tx.query<{ id: string }>(
    `WITH RECURSIVE lineage(id) AS (
    SELECT unnest($3::text[]) UNION
    SELECT CASE WHEN a.original_id=l.id THEN a.local_id ELSE a.original_id END
    FROM context_restore_ids a JOIN lineage l ON (a.original_id=l.id OR a.local_id=l.id)
    WHERE a.owner_id=$1 AND a.entity_type=$2
  ) SELECT id FROM lineage LIMIT 1001`,
    [ownerId, type, ids],
  );
  if (result.rows.length > 1000)
    throw new DomainError(
      413,
      "关联恢复记录超过本次处理容量。",
      "legacy_lifecycle_limit",
    );
  return result.rows.map((r) => r.id);
}
export async function legacyLifecycleSnapshot(tx: Database, ownerId: string) {
  await tx.query(
    "INSERT INTO pcl_legacy_lifecycle_heads(owner_id) VALUES($1) ON CONFLICT DO NOTHING",
    [ownerId],
  );
  const head = (
    await tx.query<{ revision: number }>(
      "SELECT revision FROM pcl_legacy_lifecycle_heads WHERE owner_id=$1 FOR UPDATE",
      [ownerId],
    )
  ).rows[0].revision;
  const rows = (
    await tx.query<LegacyRestriction>(
      "SELECT entity_type,entity_id,invalid_through_revision,deleted,ledger_revision,recorded_at FROM pcl_legacy_restrictions WHERE owner_id=$1 ORDER BY entity_type,entity_id LIMIT 1001",
      [ownerId],
    )
  ).rows;
  if (rows.length > 1000)
    throw new DomainError(
      413,
      "当前限制记录超过检查容量。",
      "legacy_lifecycle_limit",
    );
  return { revision: head, restrictions: rows };
}
/** Persist restrictions before releasing the account lock. No source content is retained. */
export async function recordLegacyRestriction(
  tx: Database,
  ownerId: string,
  type: "source" | "item",
  id: string,
  invalidThrough: number,
  deleted: boolean,
) {
  const ids = await aliases(tx, ownerId, type, [id]);
  await tx.query(
    "INSERT INTO pcl_legacy_lifecycle_heads(owner_id) VALUES($1) ON CONFLICT DO NOTHING",
    [ownerId],
  );
  const revision = (
    await tx.query<{ revision: number }>(
      "UPDATE pcl_legacy_lifecycle_heads SET revision=revision+1 WHERE owner_id=$1 RETURNING revision",
      [ownerId],
    )
  ).rows[0].revision;
  await tx.query(
    `INSERT INTO pcl_legacy_restrictions(owner_id,entity_type,entity_id,invalid_through_revision,deleted,ledger_revision)
    SELECT $1,$2,unnest($3::text[]),$4,$5,$6
    ON CONFLICT(owner_id,entity_type,entity_id) DO UPDATE SET
    invalid_through_revision=GREATEST(pcl_legacy_restrictions.invalid_through_revision,EXCLUDED.invalid_through_revision),
    deleted=pcl_legacy_restrictions.deleted OR EXCLUDED.deleted,ledger_revision=EXCLUDED.ledger_revision,recorded_at=now()`,
    [ownerId, type, ids, invalidThrough, deleted, revision],
  );
  if (deleted) await redactLegacyArchive(tx, ownerId, type, ids);
  await invalidateLegacyPreparations(tx, ownerId);
  await invalidatePortableCopies(tx, ownerId);
  return revision;
}
/** Current control lookup through owner/type-scoped aliases; package revisions are never authority. */
export async function legacyRestrictionsForOrigin(
  tx: Database,
  ownerId: string,
  type: "source" | "item",
  id: string,
) {
  const component = await aliases(tx, ownerId, type, [id]);
  return (
    await tx.query<LegacyRestriction>(
      "SELECT entity_type,entity_id,invalid_through_revision,deleted,ledger_revision,recorded_at FROM pcl_legacy_restrictions WHERE owner_id=$1 AND entity_type=$2 AND entity_id=ANY($3::text[])",
      [ownerId, type, component],
    )
  ).rows;
}

/** A local restriction vetoes importing any claimed version; package versions are not authority. */
export async function legacyOriginRestricted(
  tx: Database,
  ownerId: string,
  type: string,
  ids: string[],
) {
  const component = await aliases(tx, ownerId, type, ids);
  const restrictions = (
    await tx.query<{ deleted: boolean }>(
      "SELECT deleted FROM pcl_legacy_restrictions WHERE owner_id=$1 AND entity_type=$2 AND entity_id=ANY($3::text[])",
      [ownerId, type, component],
    )
  ).rows;
  if (restrictions.some((r) => r.deleted)) return true;
  if (!restrictions.length) return false;
  // Keep the existing explicit conflict-review path; never insert an absent revised origin.
  if (
    type === "item" &&
    (
      await tx.query(
        "SELECT 1 FROM context_items WHERE owner_id=$1 AND id=ANY($2::text[]) LIMIT 1",
        [ownerId, ids],
      )
    ).rows.length
  )
    return false;
  return true;
}

export class LegacyLifecycleService {
  constructor(private readonly db: Database) {}
  async delete(actor: Actor, input: z.infer<typeof deletion>) {
    authorizeLegacyControl(actor);
    const parsed = deletion.safeParse(input);
    if (!parsed.success)
      throw new DomainError(
        400,
        "删除控制请求格式不正确。",
        "invalid_legacy_control",
      );
    const request = parsed.data,
      inputHash = hash(request);
    return this.db.transaction(async (tx) => {
      const route = await lockOwnerRoute(tx, actor.ownerId);
      requireLegacyMaintenance(route, request.maintenance);
      await authorizeScope(tx, actor, "work", "manage");
      await authorizeScope(tx, actor, "personal", "manage");
      const prior = (
        await tx.query<{
          input_hash: string;
          receipt: { deleted: true; lifecycleRevision: number };
        }>(
          "SELECT input_hash,receipt FROM pcl_legacy_control_requests WHERE owner_id=$1 AND key=$2",
          [actor.ownerId, request.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        if (prior.input_hash !== inputHash)
          throw new DomainError(
            409,
            "此请求键已用于不同删除。",
            "idempotency_conflict",
          );
        return { ...prior.receipt, duplicate: true };
      }
      const core = new LegacyContext(tx);
      if (request.entityType === "source")
        await core.deleteSource(actor, request.entityId, request.maintenance);
      else await core.deleteItem(actor, request.entityId, request.maintenance);
      const lifecycleRevision = (
        await tx.query<{ revision: number }>(
          "SELECT revision FROM pcl_legacy_lifecycle_heads WHERE owner_id=$1",
          [actor.ownerId],
        )
      ).rows[0].revision;
      const receipt = { deleted: true as const, lifecycleRevision };
      await tx.query(
        "INSERT INTO pcl_legacy_control_requests(owner_id,key,input_hash,receipt) VALUES($1,$2,$3,$4::jsonb)",
        [
          actor.ownerId,
          request.idempotencyKey,
          inputHash,
          JSON.stringify(receipt),
        ],
      );
      return { ...receipt, duplicate: false };
    });
  }
}
