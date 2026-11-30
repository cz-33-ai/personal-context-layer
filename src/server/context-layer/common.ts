import { createHash } from "node:crypto";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import type { Database } from "../database";
import { requireOwnerRoute } from "../owner-routing";

export function requireOperation(
  actor: Actor,
  operation: "read" | "propose" | "manage",
) {
  if (!actor?.ownerId)
    throw new DomainError(401, "请先登录。", "unauthenticated");
  if (
    (!actor.operations.includes(operation) &&
      !actor.operations.includes("manage")) ||
    (operation === "manage" && Boolean(actor.clientId))
  )
    throw new DomainError(
      403,
      "当前客户端没有此操作权限。",
      "operation_denied",
    );
}

export function scopeAllowed(actor: Actor, scope: string) {
  return (
    actor.scopes.includes("all") ||
    actor.scopes.includes("*") ||
    actor.scopes.includes(scope)
  );
}

export function requireScope(actor: Actor, scope: string) {
  if (
    typeof scope !== "string" ||
    scope.length > 160 ||
    !/^(personal|work|project:[^\s]+)$/.test(scope)
  )
    throw new DomainError(400, "访问范围格式不正确。", "invalid_scope");
  if (!scopeAllowed(actor, scope))
    throw new DomainError(
      403,
      "当前客户端未获授权访问此范围。",
      "scope_denied",
    );
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, field]) => [key, canonical(field)]),
    );
  return value;
}

export function hash(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}

export function iso(value: Date | string): string {
  return new Date(value).toISOString();
}

/** Only inside an owner-route-locked transaction with owner_id bound as $1. */
export const activeDatasetSql =
  "(SELECT active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1)";

export interface LayerHead {
  datasetId: string;
  sequence: number;
  lifecycleRevision: number;
  writeEpoch: number;
}

/** Call inside a short transaction; never hold this lock over a provider call. */
export async function lockOwner(
  db: Database,
  ownerId: string,
): Promise<LayerHead> {
  const route = await requireOwnerRoute(db, ownerId, "internal_pcl");
  if (route.datasetId === "default")
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [ownerId, route.datasetId],
    );
  await db.query(
    "INSERT INTO pcl_heads(owner_id,dataset_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
    [ownerId, route.datasetId],
  );
  const result = await db.query<{
    sequence: number;
    lifecycle_revision: number;
  }>(
    "SELECT sequence,lifecycle_revision FROM pcl_heads WHERE owner_id=$1 AND dataset_id=$2 FOR UPDATE",
    [ownerId, route.datasetId],
  );
  return {
    datasetId: route.datasetId,
    sequence: Number(result.rows[0].sequence),
    lifecycleRevision: Number(result.rows[0].lifecycle_revision),
    writeEpoch: route.writeEpoch,
  };
}

/** Recheck the live grant inside the same transaction used for publication. */
export async function authorizeScope(
  tx: Database,
  actor: Actor,
  scope: string,
  operation: "read" | "propose" | "manage" = "read",
) {
  requireOperation(actor, operation);
  requireScope(actor, scope);
  if (!actor.grantId) return;
  const result = await tx.query<{ scopes: string[]; operations: string[] }>(
    `SELECT scopes,operations FROM oauth_grants WHERE id=$1 AND owner_id=$2 AND client_id=$3
     AND revoked_at IS NULL FOR SHARE`,
    [actor.grantId, actor.ownerId, actor.clientId ?? ""],
  );
  const grant = result.rows[0];
  if (!grant)
    throw new DomainError(403, "连接授权已失效。", "operation_denied");
  if (actor.dataContract === "pcl-v2") {
    const binding = await tx.query(
      "SELECT 1 FROM pcl_oauth_contracts c JOIN oauth_tokens t ON t.grant_id=c.grant_id AND t.resource=c.resource WHERE c.owner_id=$1 AND c.grant_id=$2 AND c.client_id=$3 AND c.contract='pcl-v2' AND c.resource=$4 AND t.token_hash=$5 AND t.expires_at>now() AND t.revoked_at IS NULL FOR SHARE",
      [
        actor.ownerId,
        actor.grantId,
        actor.clientId ?? "",
        actor.resource ?? "",
        actor.tokenHash ?? "",
      ],
    );
    if (!binding.rows.length)
      throw new DomainError(
        403,
        "新版本连接授权已失效，请重新连接。",
        "operation_denied",
      );
  }
  const current = {
    ...actor,
    scopes: grant.scopes,
    operations: grant.operations,
  };
  requireOperation(current, operation);
  requireScope(current, scope);
}
