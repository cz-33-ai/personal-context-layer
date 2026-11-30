import { randomUUID } from "node:crypto";
import type { Source } from "../shared/types";
import { ContextService } from "./core";
import type { Database } from "./database";
import { ExtractionError, extractSource } from "./extraction";
import {
  assertOwnerRoute,
  isRouteFence,
  lockOwnerRoute,
  requireOwnerRoute,
} from "./owner-routing";

const MAX_ATTEMPTS = 3;
const LEASE_MINUTES = 5;

interface JobRow {
  id: string;
  owner_id: string;
  source_id: string;
  attempts: number;
  title: string;
  content: string;
  scope: string;
  captured_at: Date | string;
  content_hash: string;
  source_status: string;
}

interface Claim {
  job: JobRow;
  lease: string;
  writeEpoch: number;
}
interface JobTarget {
  jobId: string;
  ownerId: string;
}

function monthlyExtractionLimit() {
  const limit = Number(process.env.CONTEXT_EXTRACTION_MONTHLY_LIMIT || 600);
  return Number.isInteger(limit) && limit > 0 ? limit : 600;
}

function asSource(job: JobRow): Source {
  return {
    id: job.source_id,
    ownerId: job.owner_id,
    title: job.title,
    content: job.content,
    scope: job.scope,
    capturedAt: new Date(job.captured_at).toISOString(),
    contentHash: job.content_hash,
    status: job.source_status,
  };
}

async function claimJob(
  db: Database,
  target?: JobTarget,
): Promise<Claim | "quota" | null> {
  return db.transaction(async (tx) => {
    const parameters = target ? [target.jobId, target.ownerId] : [];
    const candidates = await tx.query<JobRow>(
      `SELECT j.id,j.owner_id,j.source_id,j.attempts,
      s.title,s.content,s.scope,s.captured_at,s.content_hash,s.status AS source_status
      FROM context_jobs j JOIN context_sources s ON s.id=j.source_id AND s.owner_id=j.owner_id
      LEFT JOIN pcl_owner_routes r ON r.owner_id=j.owner_id
      WHERE ((j.status='queued' AND j.available_at<=now()) OR (j.status='processing' AND j.locked_at<now()-interval '${LEASE_MINUTES} minutes'))
      AND s.status='active' AND COALESCE(r.mode,'active')='active' AND COALESCE(r.backend,'legacy')='legacy'
      AND COALESCE(r.active_dataset_id,'default')='default'
      ${target ? "AND j.id=$1 AND j.owner_id=$2" : ""}
      ORDER BY j.created_at,j.id LIMIT 20`,
      parameters,
    );
    let job: JobRow | undefined;
    let writeEpoch: number | undefined;
    for (const candidate of candidates.rows) {
      const route = await lockOwnerRoute(tx, candidate.owner_id, true);
      if (
        !route ||
        route.mode !== "active" ||
        route.backend !== "legacy" ||
        route.datasetId !== "default"
      )
        continue;
      assertOwnerRoute(route, "legacy");
      await tx.query(
        "INSERT INTO context_state(owner_id) VALUES($1) ON CONFLICT DO NOTHING",
        [candidate.owner_id],
      );
      await tx.query(
        "SELECT owner_id FROM context_state WHERE owner_id=$1 FOR UPDATE",
        [candidate.owner_id],
      );
      const current = await tx.query<JobRow & { status: string }>(
        `SELECT j.id,j.owner_id,j.source_id,j.attempts,j.status,
         s.title,s.content,s.scope,s.captured_at,s.content_hash,s.status AS source_status
         FROM context_jobs j JOIN context_sources s ON s.id=j.source_id AND s.owner_id=j.owner_id
         WHERE j.id=$1 AND j.owner_id=$2 AND s.status='active'
         AND ((j.status='queued' AND j.available_at<=now()) OR (j.status='processing' AND j.locked_at<now()-interval '${LEASE_MINUTES} minutes'))
         FOR UPDATE OF j,s`,
        [candidate.id, candidate.owner_id],
      );
      if (!current.rows[0]) continue;
      if (
        current.rows[0].status === "processing" &&
        current.rows[0].attempts >= MAX_ATTEMPTS
      ) {
        await tx.query(
          "UPDATE context_jobs SET status='failed',error='Worker lease expired',lease_token=NULL,locked_at=NULL,updated_at=now() WHERE id=$1 AND owner_id=$2",
          [candidate.id, candidate.owner_id],
        );
        return null;
      }
      job = current.rows[0];
      writeEpoch = route.writeEpoch;
      break;
    }
    if (!job || writeEpoch === undefined) return null;
    const month = new Date().toISOString().slice(0, 7);
    await tx.query(
      "INSERT INTO context_usage(owner_id,month) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [job.owner_id, month],
    );
    // Reserve the attempt before any provider call. Failed requests and retries can also be billed,
    // so reservation counts attempts, not successes, and cannot leak on deletion or worker crashes.
    const reserved = await tx.query(
      `UPDATE context_usage SET extraction_used=extraction_used+1
      WHERE owner_id=$1 AND month=$2 AND extraction_used<$3 RETURNING extraction_used`,
      [job.owner_id, month, monthlyExtractionLimit()],
    );
    if (!reserved.rowCount) {
      await tx.query(
        `UPDATE context_jobs SET status='failed',error='Monthly extraction quota reached',
        updated_at=now(),lease_token=NULL,locked_at=NULL WHERE id=$1 AND owner_id=$2`,
        [job.id, job.owner_id],
      );
      return "quota";
    }
    const lease = randomUUID();
    await tx.query(
      `UPDATE context_jobs SET status='processing',attempts=attempts+1,error=NULL,
      updated_at=now(),locked_at=now(),lease_token=$3 WHERE id=$1 AND owner_id=$2`,
      [job.id, job.owner_id, lease],
    );
    return { job: { ...job, attempts: job.attempts + 1 }, lease, writeEpoch };
  });
}

async function runClaim(
  db: Database,
  { job, lease, writeEpoch }: Claim,
): Promise<void> {
  try {
    await db.transaction((tx) =>
      requireOwnerRoute(tx, job.owner_id, "legacy", writeEpoch),
    );
    const result = await extractSource(asSource(job));
    await db.transaction(async (tx) => {
      await requireOwnerRoute(tx, job.owner_id, "legacy", writeEpoch);
      // Core mutations lock owner state after the route. Match that order to avoid deletion/update deadlocks.
      const owner = await tx.query(
        "SELECT owner_id FROM context_state WHERE owner_id=$1 FOR UPDATE",
        [job.owner_id],
      );
      if (!owner.rows.length) return;
      const current = await tx.query<JobRow>(
        `SELECT j.id,j.owner_id,j.source_id,j.attempts,
        s.title,s.content,s.scope,s.captured_at,s.content_hash,s.status AS source_status
        FROM context_jobs j JOIN context_sources s ON s.id=j.source_id AND s.owner_id=j.owner_id
        WHERE j.id=$1 AND j.owner_id=$2 AND j.lease_token=$3 AND j.status='processing' AND s.status='active'
        FOR UPDATE OF j,s`,
        [job.id, job.owner_id, lease],
      );
      const source = current.rows[0];
      if (!source) return;
      if (
        source.content_hash !== job.content_hash ||
        source.scope !== job.scope
      ) {
        throw new ExtractionError(
          "Source changed while extraction was running",
          false,
        );
      }
      const core = new ContextService(tx);
      const actor = {
        ownerId: source.owner_id,
        scopes: [source.scope],
        operations: ["propose"],
      };
      for (const [index, candidate] of result.candidates.entries()) {
        await core.proposeUpdate(actor, {
          ...candidate,
          operation: "create",
          scope: source.scope,
          sourceIds: [source.source_id],
          idempotencyKey: `extract:${source.source_id}:${index}`,
        });
      }
      await tx.query(
        `UPDATE context_jobs SET status='completed',error=NULL,updated_at=now(),
        locked_at=NULL,lease_token=NULL WHERE id=$1 AND owner_id=$2 AND lease_token=$3`,
        [job.id, job.owner_id, lease],
      );
      await tx.query(
        `INSERT INTO context_audit(id,owner_id,action,entity_id,metadata) VALUES($1,$2,$3,$4,$5::jsonb)`,
        [
          randomUUID(),
          job.owner_id,
          "source.extracted",
          source.source_id,
          JSON.stringify({
            mode: result.mode,
            model: result.model,
            candidates: result.candidates.length,
          }),
        ],
      );
    });
  } catch (error) {
    if (isRouteFence(error)) return;
    const retryable = error instanceof ExtractionError ? error.retryable : true;
    const retry = retryable && job.attempts < MAX_ATTEMPTS;
    const message =
      error instanceof ExtractionError
        ? error.message
        : "Context extraction failed";
    const delaySeconds = 10 * 2 ** (job.attempts - 1);
    try {
      await db.transaction(async (tx) => {
        await requireOwnerRoute(tx, job.owner_id, "legacy", writeEpoch);
        await tx.query(
          `UPDATE context_jobs SET status=$4,error=$5,updated_at=now(),locked_at=NULL,
      lease_token=NULL,available_at=now()+($6 * interval '1 second')
      WHERE id=$1 AND owner_id=$2 AND lease_token=$3 AND status='processing'`,
          [
            job.id,
            job.owner_id,
            lease,
            retry ? "queued" : "failed",
            message,
            delaySeconds,
          ],
        );
      });
    } catch (failure) {
      if (!isRouteFence(failure)) throw failure;
    }
  }
}

/** Production worker: claims one globally queued job without trusting caller-supplied ownership. */
export async function processNextJob(db: Database): Promise<boolean> {
  const claim = await claimJob(db);
  if (!claim) return false;
  if (typeof claim !== "string") await runClaim(db, claim);
  return true;
}

/** Web development fallback: the authenticated owner may trigger one bounded job only. */
export async function processSourceJob(
  db: Database,
  jobId: string,
  ownerId: string,
): Promise<boolean> {
  const claim = await claimJob(db, { jobId, ownerId });
  if (!claim) return false;
  if (typeof claim !== "string") await runClaim(db, claim);
  return true;
}
