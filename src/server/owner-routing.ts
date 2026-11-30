import type { Database } from "./database";
import { DomainError } from "./core";

export interface OwnerRoute {
  backend: "legacy" | "pcl";
  datasetId: string;
  mode: "active" | "maintenance" | "migrating";
  writeEpoch: number;
  maintenanceToken: string | null;
  resumedToken: string | null;
}

/** First account lock in every business transaction. Never held over a provider call. */
export async function lockOwnerRoute(
  tx: Database,
  ownerId: string,
  skipLocked = false,
): Promise<OwnerRoute | null> {
  await tx.query(
    `INSERT INTO pcl_owner_routes(owner_id)
     SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM pcl_owner_routes WHERE owner_id=$1)
     ON CONFLICT DO NOTHING`,
    [ownerId],
  );
  const row = (
    await tx.query<{
      backend: OwnerRoute["backend"];
      active_dataset_id: string;
      mode: OwnerRoute["mode"];
      write_epoch: number;
      maintenance_token: string | null;
      resumed_token: string | null;
    }>(
      `SELECT backend,active_dataset_id,mode,write_epoch,maintenance_token,resumed_token
     FROM pcl_owner_routes WHERE owner_id=$1 FOR UPDATE${skipLocked ? " SKIP LOCKED" : ""}`,
      [ownerId],
    )
  ).rows[0];
  if (!row) return null;
  return {
    backend: row.backend,
    datasetId: row.active_dataset_id,
    mode: row.mode,
    writeEpoch: Number(row.write_epoch),
    maintenanceToken: row.maintenance_token,
    resumedToken: row.resumed_token,
  };
}

export function assertOwnerRoute(
  route: OwnerRoute,
  lane: "legacy" | "internal_pcl" | "pcl",
  expectedEpoch?: number,
) {
  if (expectedEpoch !== undefined && route.writeEpoch !== expectedEpoch)
    throw new DomainError(
      409,
      "任务开始后数据入口已变化，请重新读取。",
      "write_epoch_changed",
    );
  if (route.mode !== "active")
    throw new DomainError(
      503,
      "个人数据正在维护，请稍后重试。",
      "owner_maintenance",
    );
  if (lane === "legacy" && route.backend !== "legacy")
    throw new DomainError(
      409,
      "个人数据已迁移，请使用新的入口。",
      "legacy_route_retired",
    );
  if (lane === "pcl" && route.backend !== "pcl")
    throw new DomainError(409, "新版本入口尚未启用。", "pcl_route_not_enabled");
  if (
    route.datasetId !== "default" &&
    (lane === "legacy" || route.backend !== "pcl")
  )
    throw new DomainError(
      503,
      "当前数据入口尚未启用。",
      "dataset_route_unavailable",
    );
}

// Trusted SQL fragments: d is a dataset, h a business head, r its owner route.
const nativeDatasetSql = `d.id NOT LIKE 'restore:%' AND d.id NOT LIKE 'migrate:%'
  AND NOT EXISTS (SELECT 1 FROM pcl_restore_runs x WHERE x.owner_id=d.owner_id AND x.dataset_id=d.id)
  AND NOT EXISTS (SELECT 1 FROM pcl_legacy_migration_runs x WHERE x.owner_id=d.owner_id AND x.dataset_id=d.id)
  AND NOT EXISTS (SELECT 1 FROM pcl_legacy_origin_bindings x WHERE x.owner_id=d.owner_id AND x.dataset_id=d.id)
  AND NOT EXISTS (SELECT 1 FROM pcl_legacy_records x WHERE x.owner_id=d.owner_id AND x.dataset_id=d.id)
  AND NOT EXISTS (SELECT 1 FROM pcl_restored_processing x WHERE x.owner_id=d.owner_id AND x.dataset_id=d.id)`;

// An internal activation receipt admits only its exact consumed, same-owner restore.
const admittedDatasetSql = `EXISTS (SELECT 1 FROM pcl_dataset_admissions a
 JOIN pcl_restore_runs x ON x.owner_id=a.owner_id AND x.id=a.restore_run_id AND x.dataset_id=a.dataset_id AND x.preparation_run_id=a.preparation_run_id
 JOIN pcl_legacy_migration_runs p ON p.owner_id=a.owner_id AND p.id=a.preparation_run_id
 WHERE a.owner_id=d.owner_id AND a.dataset_id=d.id AND a.status='active'
 AND x.status='activated' AND p.status='activated' AND x.digest=a.package_digest
 AND x.source_instance=a.source_instance AND x.basis_hash=a.source_basis
 AND a.activation_epoch<=(SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=d.owner_id AND backend='pcl' AND active_dataset_id=d.id))`;
const nativeRestoreDatasetSql = `EXISTS (SELECT 1 FROM pcl_native_restore_admissions a
 JOIN pcl_restore_runs x ON x.owner_id=a.owner_id AND x.id=a.restore_run_id AND x.dataset_id=a.dataset_id
 JOIN pcl_portability_owners p ON p.owner_id=a.owner_id AND p.portability_id=a.source_portability_id
 JOIN pcl_portability_instance i ON i.id='instance' AND i.instance_id=a.source_instance
 WHERE a.owner_id=d.owner_id AND a.dataset_id=d.id AND a.status='active'
 AND x.status='activated' AND x.preparation_run_id IS NULL AND x.digest=a.package_digest
 AND x.source_instance=a.source_instance AND x.source_portability_id=a.source_portability_id
 AND x.source_package_id=a.package_id AND x.basis_hash=a.source_basis
 AND a.dataset_id='restore:'||a.restore_run_id
 AND a.transfer_authority IS NULL
 AND a.activation_epoch<=(SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=d.owner_id AND backend='pcl' AND active_dataset_id=d.id))`;
const transferDatasetSql = `EXISTS (SELECT 1 FROM pcl_native_restore_admissions a
 JOIN pcl_restore_runs x ON x.owner_id=a.owner_id AND x.id=a.restore_run_id AND x.dataset_id=a.dataset_id
 JOIN pcl_portability_instance i ON i.id='instance'
 JOIN pcl_portability_owners p ON p.owner_id=a.owner_id
 JOIN pcl_native_transfer_commands c ON c.owner_id=a.owner_id AND c.idempotency_key=a.idempotency_key
 WHERE a.owner_id=d.owner_id AND a.dataset_id=d.id AND a.status='active' AND x.status='activated'
 AND x.preparation_run_id IS NULL AND x.digest=a.package_digest AND x.source_instance=a.source_instance
 AND x.source_portability_id=a.source_portability_id AND x.source_package_id=a.package_id AND x.basis_hash=a.source_basis
 AND a.dataset_id='restore:'||a.restore_run_id AND c.status='activated' AND c.input_hash=a.input_hash
 AND c.receipt=a.receipt AND c.freeze_id=a.transfer_authority->>'freezeId'
 AND ((a.transfer_authority->>'protocol'='native-transfer-admission-1' AND a.receipt->>'trust'='cross_instance_personless_frozen_source' AND NOT (c.command ? 'mode')) OR
 (a.transfer_authority->>'protocol'='native-person-transfer-admission-1' AND a.receipt->>'trust'='cross_instance_person_frozen_source' AND c.command->>'mode'='trusted_person_transfer'))
 AND a.transfer_authority->>'targetOwnerId'=a.owner_id
 AND a.transfer_authority->>'targetInstance'=i.instance_id
 AND a.transfer_authority->>'targetPortabilityId'=p.portability_id
 AND a.transfer_authority->>'commandHash'=a.input_hash
 AND a.activation_epoch<=(SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=d.owner_id AND backend='pcl' AND active_dataset_id=d.id))`;
const forwardTransferDatasetSql = `EXISTS (SELECT 1 FROM pcl_native_restore_admissions a
 JOIN pcl_restore_runs x ON x.owner_id=a.owner_id AND x.id=a.restore_run_id AND x.dataset_id=a.dataset_id
 JOIN pcl_portability_instance i ON i.id='instance'
 JOIN pcl_portability_owners p ON p.owner_id=a.owner_id
 JOIN pcl_native_transfer_forward_commands c ON c.owner_id=a.owner_id AND c.idempotency_key=a.idempotency_key
 JOIN pcl_native_transfer_closures q ON q.owner_id=c.owner_id AND q.idempotency_key=c.command->'originalClosure'->>'idempotencyKey'
 JOIN pcl_native_transfer_commands old ON old.owner_id=q.owner_id AND old.idempotency_key=q.original_key
 WHERE a.owner_id=d.owner_id AND a.dataset_id=d.id AND a.status='active' AND x.status='activated'
 AND x.preparation_run_id IS NULL AND x.digest=a.package_digest AND x.source_instance=a.source_instance
 AND x.source_portability_id=a.source_portability_id AND x.source_package_id=a.package_id AND x.basis_hash=a.source_basis
 AND a.dataset_id='restore:'||a.restore_run_id AND c.status='activated' AND c.input_hash=a.input_hash
 AND c.receipt=a.receipt AND c.freeze_id=a.transfer_authority->>'freezeId'
 AND ((c.command->>'mode'='closed_transfer_forward' AND c.command->>'acknowledgement'='closed_transfer_fresh_forward_only'
 AND a.transfer_authority->>'protocol'='native-transfer-forward-admission-1'
 AND a.receipt->>'trust'='cross_instance_personless_forward_source' AND NOT(old.command ? 'mode')) OR
 (c.command->>'mode'='closed_person_transfer_forward' AND c.command->>'acknowledgement'='closed_person_transfer_fresh_forward_only'
 AND a.transfer_authority->>'protocol'='native-person-transfer-forward-admission-1'
 AND a.receipt->>'trust'='cross_instance_person_forward_source' AND old.command->>'mode'='trusted_person_transfer'))
 AND q.command=c.command->'originalClosure' AND q.input_hash=a.receipt->>'predecessorHash'
 AND q.receipt=a.transfer_authority->'predecessor' AND q.receipt->>'closureId'=a.receipt->>'closureId'
 AND q.receipt->>'commandHash'=q.input_hash AND q.receipt->>'originalCommandHash'=q.original_hash
 AND q.receipt->>'status'='original_activation_closed' AND old.status='reserved' AND old.receipt IS NULL
 AND old.input_hash=q.original_hash AND old.command=q.command->'originalCommand'
 AND old.freeze_id=c.freeze_id AND c.command->>'freezeId'=old.freeze_id
 AND c.command->>'connectionId'=old.command->>'connectionId'
 AND a.transfer_authority->>'targetOwnerId'=a.owner_id AND a.transfer_authority->>'targetInstance'=i.instance_id
 AND a.transfer_authority->>'targetPortabilityId'=p.portability_id AND a.transfer_authority->>'commandHash'=a.input_hash
 AND a.activation_epoch<=(SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=d.owner_id AND backend='pcl' AND active_dataset_id=d.id))`;
const usableDatasetSql = `(${nativeDatasetSql} OR ${admittedDatasetSql} OR ${nativeRestoreDatasetSql} OR ${transferDatasetSql} OR ${forwardTransferDatasetSql})`;

/** Filter before a bounded candidate LIMIT; the owner lock still revalidates admission. */
export const routableDatasetSql = `(COALESCE(r.active_dataset_id,'default')='default' OR
  (r.backend='pcl' AND EXISTS (SELECT 1 FROM pcl_datasets d
    WHERE d.owner_id=h.owner_id AND d.id=r.active_dataset_id AND ${usableDatasetSql})))`;

export async function requireOwnerRoute(
  tx: Database,
  ownerId: string,
  lane: "legacy" | "internal_pcl" | "pcl",
  expectedEpoch?: number,
  expectedDatasetId?: string,
) {
  const route = await lockOwnerRoute(tx, ownerId);
  if (!route) throw new DomainError(404, "账户不可用。", "not_found");
  assertOwnerRoute(route, lane, expectedEpoch);
  if (expectedDatasetId !== undefined && route.datasetId !== expectedDatasetId)
    throw new DomainError(
      409,
      "任务的数据入口已变化，请重新读取。",
      "write_epoch_changed",
    );
  if (route.datasetId !== "default") {
    const available = await tx.query(
      `SELECT 1 FROM pcl_datasets d WHERE d.owner_id=$1 AND d.id=$2
       AND ${usableDatasetSql}`,
      [ownerId, route.datasetId],
    );
    if (!available.rows.length)
      throw new DomainError(
        503,
        "当前数据入口尚未启用。",
        "dataset_route_unavailable",
      );
  }
  return route;
}

export function isRouteFence(error: unknown) {
  return (
    error instanceof DomainError &&
    [
      "write_epoch_changed",
      "owner_maintenance",
      "legacy_route_retired",
      "pcl_route_not_enabled",
      "dataset_route_unavailable",
    ].includes(error.code)
  );
}
