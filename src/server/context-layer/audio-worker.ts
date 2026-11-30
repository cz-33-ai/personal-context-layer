import { randomUUID } from "node:crypto";
import {
  isRouteFence,
  routableDatasetSql,
  lockOwnerRoute,
  requireOwnerRoute,
} from "../owner-routing";
import type {
  AudioJob,
  AudioProgress,
  AudioProvider,
} from "../../shared/audio";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import type { Database } from "../database";
import { AudioService } from "./audio";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  lockOwner,
  requireOperation,
} from "./common";

const permanent = new Set([
  "audio_config_missing",
  "invalid_audio",
  "invalid_transcript",
  "empty_transcript",
  "invalid_understanding",
  "no_events",
  "provider_rejected",
  "provider_refusal",
  "audio_attempts_exhausted",
]);
const schedulerErrors = new Set([
  ...permanent,
  "provider_timeout",
  "provider_failure",
  "provider_rate_limited",
  "provider_incomplete",
  "provider_unavailable",
  "audio_commit_failed",
  "audio_budget_paused",
  "audio_busy",
]);
interface Claim {
  ownerId: string;
  audioId: string;
  revision: number;
  token: string;
  writeEpoch: number;
  datasetId: string;
}

/** Internal queue runner. Its call-unit ledger is not a provider currency bill. */
export class AudioWorker {
  private readonly now: () => Date;
  private readonly monthlyCallLimit: number;
  private readonly maxConcurrent: number;
  private readonly leaseMs: number;
  private readonly model: string;
  private initialized = false;
  constructor(
    private readonly db: Database,
    private readonly provider: AudioProvider,
    options: {
      now?: () => Date;
      monthlyCallLimit?: number;
      maxConcurrent?: number;
      leaseMs?: number;
    } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.monthlyCallLimit = options.monthlyCallLimit ?? 600;
    this.maxConcurrent = options.maxConcurrent ?? 2;
    this.leaseMs = options.leaseMs ?? 600_000;
    this.model = provider.understandingModel ?? "";
    if (
      !Number.isSafeInteger(this.monthlyCallLimit) ||
      this.monthlyCallLimit < 0 ||
      this.monthlyCallLimit > 10000 ||
      !Number.isSafeInteger(this.maxConcurrent) ||
      this.maxConcurrent < 1 ||
      this.maxConcurrent > 8 ||
      !Number.isSafeInteger(this.leaseMs) ||
      this.leaseMs < 1 ||
      this.leaseMs > 3600000 ||
      !this.model.trim() ||
      this.model.length > 100
    )
      throw new Error("Invalid audio worker configuration");
  }
  async initialize() {
    if (this.initialized) return;
    const config = {
      policy: "audio-worker-v1",
      monthlyCallLimit: this.monthlyCallLimit,
      maxConcurrent: this.maxConcurrent,
      leaseMs: this.leaseMs,
      model: this.model,
      asr: "gpt-4o-transcribe-diarize",
    };
    await this.db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO pcl_audio_worker_control(id,config_hash,config) VALUES('audio-v1',$1,$2::jsonb) ON CONFLICT DO NOTHING",
        [hash(config), JSON.stringify(config)],
      );
      const current = await tx.query<{ config_hash: string }>(
        "SELECT config_hash FROM pcl_audio_worker_control WHERE id='audio-v1' FOR UPDATE",
      );
      if (current.rows[0].config_hash !== hash(config))
        throw new DomainError(
          409,
          "音频处理配置与已冻结配置不一致。",
          "audio_worker_config_mismatch",
        );
    });
    this.initialized = true;
  }
  private async claim(): Promise<Claim | null> {
    const now = this.now().toISOString();
    return this.db.transaction(async (tx) => {
      // All admissions acquire this short mutex before the account lock.
      await tx.query(
        "SELECT id FROM pcl_audio_worker_control WHERE id='audio-v1' FOR UPDATE",
      );
      const running = await tx.query(
        "SELECT run_token FROM pcl_audio_work WHERE status='running' AND lease_expires_at>$1 LIMIT $2",
        [now, this.maxConcurrent],
      );
      if (running.rows.length >= this.maxConcurrent) return null;
      const owner = await tx.query<{ owner_id: string }>(
        `SELECT h.owner_id FROM pcl_heads h LEFT JOIN pcl_owner_routes r ON r.owner_id=h.owner_id
         WHERE h.dataset_id=COALESCE(r.active_dataset_id,'default') AND COALESCE(r.mode,'active')='active' AND ${routableDatasetSql}
         AND NOT EXISTS (SELECT 1 FROM pcl_audio_work active WHERE active.owner_id=h.owner_id AND active.status='running' AND active.lease_expires_at>$1)
         AND EXISTS (SELECT 1 FROM pcl_audio_work q JOIN pcl_audio a ON a.owner_id=q.owner_id AND a.dataset_id=q.dataset_id AND a.id=q.audio_id
           WHERE q.owner_id=h.owner_id AND q.dataset_id=h.dataset_id AND q.revision=a.revision
           AND ((q.status IN ('queued','deferred','retry_scheduled') AND q.available_at<=$1) OR (q.status='running' AND q.lease_expires_at<=$1))
           AND (a.status<>'processing' OR a.lease_expires_at IS NULL OR a.lease_expires_at<=$1))
         ORDER BY h.audio_turn,h.owner_id LIMIT 20`,
        [now],
      );
      let ownerId: string | undefined;
      let writeEpoch: number | undefined;
      let datasetId: string | undefined;
      for (const candidate of owner.rows) {
        const route = await lockOwnerRoute(tx, candidate.owner_id, true);
        if (!route || route.mode !== "active") continue;
        try {
          await lockOwner(tx, candidate.owner_id);
        } catch (error) {
          if (isRouteFence(error)) continue;
          throw error;
        }
        ownerId = candidate.owner_id;
        writeEpoch = route.writeEpoch;
        datasetId = route.datasetId;
        break;
      }
      if (!ownerId || writeEpoch === undefined) return null;
      const input = await tx.query<{ audio_id: string; revision: number }>(
        `SELECT q.audio_id,q.revision FROM pcl_audio_work q JOIN pcl_audio a ON a.owner_id=q.owner_id AND a.dataset_id=q.dataset_id AND a.id=q.audio_id
         WHERE q.owner_id=$1 AND q.dataset_id=${activeDatasetSql} AND q.revision=a.revision
         AND ((q.status IN ('queued','deferred','retry_scheduled') AND q.available_at<=$2) OR (q.status='running' AND q.lease_expires_at<=$2))
         AND (a.status<>'processing' OR a.lease_expires_at IS NULL OR a.lease_expires_at<=$2)
         ORDER BY q.queued_turn,q.audio_id LIMIT 1`,
        [ownerId, now],
      );
      const source = input.rows[0];
      if (!source) return null;
      const token = randomUUID();
      await tx.query(
        `UPDATE pcl_audio_work SET status='running',run_token=$3,lease_expires_at=$4,error_code=NULL WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND audio_id=$2`,
        [
          ownerId,
          source.audio_id,
          token,
          new Date(this.now().getTime() + this.leaseMs).toISOString(),
        ],
      );
      await tx.query(
        `UPDATE pcl_heads SET audio_turn=nextval('pcl_audio_turn') WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
        [ownerId],
      );
      return {
        ownerId,
        audioId: source.audio_id,
        revision: source.revision,
        token,
        writeEpoch,
        datasetId: datasetId!,
      };
    });
  }
  private async invoke<T>(
    claim: Claim,
    stage: "transcribe" | "understand",
    call: () => Promise<T>,
  ): Promise<T> {
    const invocation = randomUUID();
    const at = this.now();
    await this.db.transaction(async (tx) => {
      await tx.query(
        "SELECT id FROM pcl_audio_worker_control WHERE id='audio-v1' FOR UPDATE",
      );
      await requireOwnerRoute(
        tx,
        claim.ownerId,
        "internal_pcl",
        claim.writeEpoch,
        claim.datasetId,
      );
      await lockOwner(tx, claim.ownerId);
      const valid = await tx.query(
        `SELECT q.audio_id FROM pcl_audio_work q JOIN pcl_audio a ON a.owner_id=q.owner_id AND a.dataset_id=q.dataset_id AND a.id=q.audio_id
         WHERE q.owner_id=$1 AND q.dataset_id=${activeDatasetSql} AND q.audio_id=$2 AND q.revision=$3 AND q.run_token=$4
         AND q.status='running' AND q.lease_expires_at>$5 AND a.revision=q.revision AND a.status='processing' AND a.lease_expires_at>$5`,
        [
          claim.ownerId,
          claim.audioId,
          claim.revision,
          claim.token,
          at.toISOString(),
        ],
      );
      if (!valid.rows.length)
        throw new DomainError(409, "处理租约已失效。", "audio_lease_lost");
      const period = at.toISOString().slice(0, 7);
      const units = await tx.query(
        "SELECT id FROM pcl_audio_invocations WHERE owner_id=$1 AND period=$2 LIMIT $3",
        [claim.ownerId, period, this.monthlyCallLimit],
      );
      if (units.rows.length >= this.monthlyCallLimit)
        throw new DomainError(
          429,
          "本月处理额度已用完，等待下月恢复。",
          "audio_budget_paused",
        );
      await tx.query(
        "INSERT INTO pcl_audio_invocations(owner_id,id,period,run_token,stage,model,status,reserved_at) VALUES($1,$2,$3,$4,$5,$6,'sent_unknown',$7)",
        [
          claim.ownerId,
          invocation,
          period,
          claim.token,
          stage,
          stage === "transcribe" ? "gpt-4o-transcribe-diarize" : this.model,
          at.toISOString(),
        ],
      );
    });
    try {
      const result = await call();
      await this.settle(claim.ownerId, invocation, "returned");
      return result;
    } catch (error) {
      await this.settle(claim.ownerId, invocation, "failed_unknown");
      throw error;
    }
  }
  private async settle(ownerId: string, invocation: string, status: string) {
    // No business lease check: late returns can only settle their own ledger row.
    await this.db.query(
      "UPDATE pcl_audio_invocations SET status=$3,settled_at=$4 WHERE owner_id=$1 AND id=$2 AND status='sent_unknown'",
      [ownerId, invocation, status, this.now().toISOString()],
    );
  }
  async processNext(): Promise<boolean> {
    await this.initialize();
    const claim = await this.claim();
    if (!claim) return false;
    const actor: Actor = {
      ownerId: claim.ownerId,
      scopes: ["all"],
      operations: ["manage", "read"],
    };
    const guarded: AudioProvider = {
      understandingModel: this.provider.understandingModel,
      transcribe: (input) =>
        this.invoke(claim, "transcribe", () => this.provider.transcribe(input)),
      understand: (input) =>
        this.invoke(claim, "understand", () => this.provider.understand(input)),
    };
    let result: AudioJob | undefined;
    let failure: string | null = null;
    try {
      result = await new AudioService(this.db, guarded, {
        now: this.now,
        allowEmptyResults: true,
        leaseMs: Math.min(240000, this.leaseMs),
      }).process(actor, claim.audioId, {
        expectedRevision: claim.revision,
        workerToken: claim.token,
        expectedWriteEpoch: claim.writeEpoch,
        expectedDatasetId: claim.datasetId,
      });
      failure = result.errorCode;
    } catch (error) {
      if (isRouteFence(error)) return true;
      if (
        error instanceof DomainError &&
        [
          "audio_source_superseded",
          "audio_lease_lost",
          "audio_not_found",
        ].includes(error.code)
      )
        return true;
      failure =
        error instanceof DomainError && schedulerErrors.has(error.code)
          ? error.code
          : "provider_failure";
    }
    try {
      await this.db.transaction(async (tx) => {
        await requireOwnerRoute(
          tx,
          claim.ownerId,
          "internal_pcl",
          claim.writeEpoch,
          claim.datasetId,
        );
        await lockOwner(tx, claim.ownerId);
        const current = await tx.query<{ attempts: number; status: string }>(
          `SELECT attempts,status FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND revision=$3`,
          [claim.ownerId, claim.audioId, claim.revision],
        );
        if (!current.rows.length) return;
        const row = current.rows[0];
        const finished = ["completed", "withdrawn"].includes(row.status);
        const deferred = failure === "audio_budget_paused";
        const terminal =
          failure && (permanent.has(failure) || row.attempts >= 3);
        const at = this.now();
        const available = deferred
          ? new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))
          : new Date(at.getTime() + 10000 * 2 ** Math.max(0, row.attempts - 1));
        await tx.query(
          `UPDATE pcl_audio_work SET status=$5,error_code=$6,available_at=$7,run_token=NULL,lease_expires_at=NULL
         WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND audio_id=$2 AND revision=$3 AND run_token=$4 AND status='running' AND lease_expires_at>$8`,
          [
            claim.ownerId,
            claim.audioId,
            claim.revision,
            claim.token,
            finished
              ? "finished"
              : deferred
                ? "deferred"
                : terminal
                  ? "failed"
                  : "retry_scheduled",
            finished ? null : failure,
            available.toISOString(),
            at.toISOString(),
          ],
        );
      });
    } catch (error) {
      if (!isRouteFence(error)) throw error;
    }
    return true;
  }
  async getProgress(actor: Actor, audioId: string): Promise<AudioProgress> {
    requireOperation(actor, "read");
    return this.db.transaction(async (tx) => {
      const source = await tx.query<{
        scope: string;
        revision: number;
        status: string;
        result_kind: AudioJob["processingResult"];
        queue_status: string;
        error_code: string | null;
        available_at: Date | string;
      }>(
        `SELECT a.scope,a.revision,a.status,a.result_kind,q.status AS queue_status,q.error_code,q.available_at
         FROM pcl_audio a JOIN pcl_audio_work q ON q.owner_id=a.owner_id AND q.dataset_id=a.dataset_id AND q.audio_id=a.id AND q.revision=a.revision
         WHERE a.owner_id=$1 AND a.dataset_id=${activeDatasetSql} AND a.id=$2`,
        [actor.ownerId, audioId],
      );
      const row = source.rows[0];
      if (!row) throw new DomainError(404, "找不到录音。", "audio_not_found");
      await authorizeScope(tx, actor, row.scope);
      const waiting = ["deferred", "retry_scheduled"].includes(
        row.queue_status,
      );
      const status: AudioProgress["status"] =
        row.status === "withdrawn"
          ? "withdrawn"
          : row.status === "completed"
            ? row.result_kind === "no_memory"
              ? "no_memory"
              : row.result_kind === "no_usable_audio"
                ? "no_usable_audio"
                : "processed"
            : row.queue_status === "failed"
              ? "failed"
              : waiting
                ? (row.queue_status as "deferred" | "retry_scheduled")
                : row.queue_status === "running" || row.status === "processing"
                  ? "processing"
                  : "saved";
      return {
        audioId,
        revision: row.revision,
        status,
        reason: row.error_code,
        resumeAt: waiting ? new Date(row.available_at).toISOString() : null,
      };
    });
  }
}
