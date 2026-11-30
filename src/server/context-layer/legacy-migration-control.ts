import { activeDatasetSql } from "./common";
import type { Database } from "../database";

/** Revoke only formal packages/copies bound to preparation; ordinary archives retain their own rules. */
export async function invalidatePreparationPackages(
  tx: Database,
  ownerId: string,
  runId?: string,
) {
  const params = [ownerId, runId ?? null];
  await tx.query(
    "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1 AND preparation_run_id IS NOT NULL AND ($2::text IS NULL OR preparation_run_id=$2)",
    params,
  );
  await tx.query(
    `DELETE FROM pcl_datasets WHERE owner_id=$1 AND id<>${activeDatasetSql} AND id IN
    (SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND preparation_run_id IS NOT NULL AND ($2::text IS NULL OR preparation_run_id=$2) AND status IN ('verified_isolated','lifecycle_pending'))`,
    params,
  );
  await tx.query(
    "UPDATE pcl_restore_runs SET status='rejected' WHERE owner_id=$1 AND preparation_run_id IS NOT NULL AND ($2::text IS NULL OR preparation_run_id=$2) AND status IN ('verified_isolated','lifecycle_pending')",
    params,
  );
}

/** Under the owner route lock, before accepting a legacy mutation or exiting maintenance. */
export async function invalidateLegacyPreparations(
  tx: Database,
  ownerId: string,
) {
  await invalidatePreparationPackages(tx, ownerId);
  await tx.query(
    "UPDATE pcl_legacy_exports SET status='revoked' WHERE owner_id=$1 AND status='valid'",
    [ownerId],
  );
  await tx.query(
    `DELETE FROM pcl_datasets WHERE owner_id=$1 AND id<>${activeDatasetSql} AND id IN
    (SELECT dataset_id FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND status='prepared_isolated')`,
    [ownerId],
  );
  await tx.query(
    "UPDATE pcl_legacy_migration_runs SET status='stale',report=jsonb_set(jsonb_set(report,'{details}','[]'::jsonb),'{detailsComplete}','false'::jsonb) WHERE owner_id=$1 AND status='prepared_isolated'",
    [ownerId],
  );
}
