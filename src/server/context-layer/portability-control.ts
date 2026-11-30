import { activeDatasetSql } from "./common";
import type { Database } from "../database";
import { removeDanglingAmendmentSources } from "./acceptance-amendment-storage";

/** Called under the owner lock. Staging is a controlled copy, never a second truth. */
export async function invalidatePortableCopies(tx: Database, ownerId: string) {
  await removeDanglingAmendmentSources(tx, ownerId);
  await tx.query(
    "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1 AND status='valid'",
    [ownerId],
  );
  await tx.query(
    `DELETE FROM pcl_datasets WHERE owner_id=$1 AND id<>${activeDatasetSql} AND id IN
    (SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND status IN ('verified_isolated','lifecycle_pending'))`,
    [ownerId],
  );
  await tx.query(
    "UPDATE pcl_restore_runs SET status='rejected' WHERE owner_id=$1 AND status IN ('verified_isolated','lifecycle_pending')",
    [ownerId],
  );
}
