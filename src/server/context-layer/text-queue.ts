import type { Database } from "../database";
import { activeDatasetSql } from "./common";

/** Called only within the source-version commit under the owner route lock. */
export async function enqueueText(
  tx: Database,
  ownerId: string,
  captureId: string,
  revision: number,
  scope: string,
) {
  await tx.query(
    `INSERT INTO pcl_text_work(owner_id,dataset_id,capture_id,revision,scope) VALUES($1,${activeDatasetSql},$2,$3,$4)
     ON CONFLICT(owner_id,dataset_id,capture_id) DO UPDATE SET revision=EXCLUDED.revision,scope=EXCLUDED.scope,
       status='queued',attempts=0,error_code=NULL,available_at=now(),run_token=NULL,lease_expires_at=NULL,
       queued_turn=nextval('pcl_text_work_queued_turn_seq')`,
    [ownerId, captureId, revision, scope],
  );
}
