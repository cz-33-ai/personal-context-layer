import { randomUUID } from "node:crypto";
import type { Actor } from "../../shared/types";
import type {
  TextProvider,
  TextProgress,
  TextUnderstanding,
} from "../../shared/text-understanding";
import type { Database } from "../database";
import { DomainError } from "../core";
import {
  isRouteFence,
  lockOwnerRoute,
  requireOwnerRoute,
  routableDatasetSql,
} from "../owner-routing";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  lockOwner,
  requireOperation,
} from "./common";
import { MemoryService } from "./memory";
import { TextUnderstandingService } from "./text";

interface Claim {
  ownerId: string;
  datasetId: string;
  captureId: string;
  revision: number;
  writeEpoch: number;
  token: string;
}
const permanent = new Set([
  "invalid_text_understanding",
  "invalid_text_input",
  "text_config_missing",
  "provider_rejected",
  "provider_refusal",
  "text_attempts_exhausted",
]);
const known = new Set([
  ...permanent,
  "provider_timeout",
  "provider_failure",
  "provider_rate_limited",
  "provider_incomplete",
  "provider_unavailable",
  "text_commit_failed",
  "text_budget_paused",
]);
const lost = (e: unknown) =>
  isRouteFence(e) ||
  (e instanceof DomainError &&
    [
      "text_lease_lost",
      "not_found",
      "revision_conflict",
      "audio_capture_managed",
    ].includes(e.code));
const readySql = `((q.status IN ('queued','deferred','retry_scheduled') AND q.available_at<=$1)
  OR (q.status='running' AND q.lease_expires_at<=$1))`;

/** Internal runner; explicit provider construction is required, never triggered by reads. */
export class TextWorker {
  private readonly now: () => Date;
  private readonly monthlyCallLimit: number;
  private readonly maxConcurrent: number;
  private readonly leaseMs: number;
  private readonly model: string;
  private initialized = false;
  constructor(
    private readonly db: Database,
    private readonly provider: TextProvider,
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
    this.leaseMs = options.leaseMs ?? 240000;
    this.model = provider.understandingModel;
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
      typeof this.model !== "string" ||
      !this.model.trim() ||
      this.model !== this.model.trim() ||
      this.model.length > 100
    )
      throw new Error("Invalid text worker configuration");
  }
  async initialize() {
    if (this.initialized) return;
    const config = {
      policy: "text-worker-v1",
      monthlyCallLimit: this.monthlyCallLimit,
      maxConcurrent: this.maxConcurrent,
      leaseMs: this.leaseMs,
      model: this.model,
    };
    await this.db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO pcl_text_worker_control(id,config_hash,config) VALUES('text-v1',$1,$2::jsonb) ON CONFLICT DO NOTHING",
        [hash(config), JSON.stringify(config)],
      );
      const r = await tx.query<{ config_hash: string }>(
        "SELECT config_hash FROM pcl_text_worker_control WHERE id='text-v1' FOR UPDATE",
      );
      if (r.rows[0].config_hash !== hash(config))
        throw new DomainError(
          409,
          "文字处理配置与已冻结配置不一致。",
          "text_worker_config_mismatch",
        );
    });
    this.initialized = true;
  }
  private async claim(): Promise<Claim | null> {
    const at = this.now();
    return this.db.transaction(async (tx) => {
      await tx.query(
        "SELECT id FROM pcl_text_worker_control WHERE id='text-v1' FOR UPDATE",
      );
      const running = await tx.query(
        "SELECT capture_id FROM pcl_text_work WHERE status='running' AND lease_expires_at>$1 LIMIT $2",
        [at.toISOString(), this.maxConcurrent],
      );
      if (running.rows.length >= this.maxConcurrent) return null;
      const candidates = await tx.query<{ owner_id: string }>(
        `SELECT h.owner_id FROM pcl_heads h JOIN pcl_owner_routes r ON r.owner_id=h.owner_id
         LEFT JOIN pcl_text_scheduler s ON s.owner_id=h.owner_id
         WHERE r.backend='pcl' AND r.mode='active' AND h.dataset_id=r.active_dataset_id AND ${routableDatasetSql}
         AND NOT EXISTS(SELECT 1 FROM pcl_text_work a WHERE a.owner_id=h.owner_id AND a.status='running' AND a.lease_expires_at>$1)
         AND EXISTS(SELECT 1 FROM pcl_text_work q JOIN pcl_captures c ON c.owner_id=q.owner_id AND c.dataset_id=q.dataset_id AND c.id=q.capture_id AND c.revision=q.revision
          WHERE q.owner_id=h.owner_id AND q.dataset_id=h.dataset_id AND c.data->'sourceLocator' IS NULL AND ${readySql}
          AND NOT EXISTS(SELECT 1 FROM pcl_audio_capture_links l WHERE l.owner_id=c.owner_id AND l.dataset_id=c.dataset_id AND l.capture_id=c.id))
         ORDER BY COALESCE(s.last_turn,0),h.owner_id LIMIT 20`,
        [at.toISOString()],
      );
      for (const candidate of candidates.rows) {
        const route = await lockOwnerRoute(tx, candidate.owner_id, true);
        if (!route || route.backend !== "pcl" || route.mode !== "active")
          continue;
        try {
          await requireOwnerRoute(
            tx,
            candidate.owner_id,
            "pcl",
            route.writeEpoch,
            route.datasetId,
          );
          await lockOwner(tx, candidate.owner_id);
        } catch (e) {
          if (isRouteFence(e)) continue;
          throw e;
        }
        const row = (
          await tx.query<{ capture_id: string; revision: number }>(
            `SELECT q.capture_id,q.revision FROM pcl_text_work q JOIN pcl_captures c ON c.owner_id=q.owner_id AND c.dataset_id=q.dataset_id AND c.id=q.capture_id AND c.revision=q.revision
           WHERE q.owner_id=$2 AND q.dataset_id=$3 AND c.data->'sourceLocator' IS NULL AND ${readySql}
           AND NOT EXISTS(SELECT 1 FROM pcl_audio_capture_links l WHERE l.owner_id=c.owner_id AND l.dataset_id=c.dataset_id AND l.capture_id=c.id)
           ORDER BY q.queued_turn,q.capture_id LIMIT 1`,
            [at.toISOString(), candidate.owner_id, route.datasetId],
          )
        ).rows[0];
        if (!row) continue;
        const token = randomUUID();
        await tx.query(
          "UPDATE pcl_text_work SET status='running',run_token=$4,lease_expires_at=$5,error_code=NULL WHERE owner_id=$1 AND dataset_id=$2 AND capture_id=$3",
          [
            candidate.owner_id,
            route.datasetId,
            row.capture_id,
            token,
            new Date(at.getTime() + this.leaseMs).toISOString(),
          ],
        );
        await tx.query(
          "INSERT INTO pcl_text_scheduler(owner_id,last_turn) VALUES($1,nextval('pcl_text_turn')) ON CONFLICT(owner_id) DO UPDATE SET last_turn=EXCLUDED.last_turn",
          [candidate.owner_id],
        );
        return {
          ownerId: candidate.owner_id,
          datasetId: route.datasetId,
          captureId: row.capture_id,
          revision: row.revision,
          writeEpoch: route.writeEpoch,
          token,
        };
      }
      return null;
    });
  }
  private actor(c: Claim): Actor {
    return {
      ownerId: c.ownerId,
      scopes: ["all"],
      operations: ["read", "manage"],
    };
  }
  private async guard(tx: Database, c: Claim) {
    await requireOwnerRoute(tx, c.ownerId, "pcl", c.writeEpoch, c.datasetId);
    await lockOwner(tx, c.ownerId);
    const row = (
      await tx.query<{ attempts: number; lease_expires_at: Date | string }>(
        `SELECT q.attempts,q.lease_expires_at FROM pcl_text_work q JOIN pcl_captures s ON s.owner_id=q.owner_id AND s.dataset_id=q.dataset_id AND s.id=q.capture_id AND s.revision=q.revision
       WHERE q.owner_id=$1 AND q.dataset_id=$2 AND q.capture_id=$3 AND q.revision=$4 AND q.run_token=$5 AND q.status='running' AND q.lease_expires_at>$6`,
        [
          c.ownerId,
          c.datasetId,
          c.captureId,
          c.revision,
          c.token,
          this.now().toISOString(),
        ],
      )
    ).rows[0];
    if (!row)
      throw new DomainError(409, "文字处理租约已失效。", "text_lease_lost");
    return row;
  }
  private async hasBatch(tx: Database, c: Claim) {
    return (
      (
        await tx.query(
          "SELECT capture_id FROM pcl_text_interpretations WHERE owner_id=$1 AND dataset_id=$2 AND capture_id=$3 AND capture_revision=$4",
          [c.ownerId, c.datasetId, c.captureId, c.revision],
        )
      ).rows.length > 0
    );
  }
  private async finish(tx: Database, c: Claim) {
    const row = await this.guard(tx, c);
    await tx.query(
      "UPDATE pcl_text_work SET status='finished',run_token=NULL,lease_expires_at=NULL,error_code=NULL WHERE owner_id=$1 AND dataset_id=$2 AND capture_id=$3",
      [c.ownerId, c.datasetId, c.captureId],
    );
    if (this.now().getTime() >= new Date(row.lease_expires_at).getTime())
      throw new DomainError(409, "文字处理租约已失效。", "text_lease_lost");
  }
  private async reserve(c: Claim): Promise<{
    id: string;
    input: { text: string; occurredAt: string | null };
  } | null> {
    return this.db.transaction(async (tx) => {
      await tx.query(
        "SELECT id FROM pcl_text_worker_control WHERE id='text-v1' FOR UPDATE",
      );
      const row = await this.guard(tx, c);
      if (await this.hasBatch(tx, c)) {
        await this.finish(tx, c);
        return null;
      }
      if (row.attempts >= 3)
        throw new DomainError(
          409,
          "本版本处理尝试已用完。",
          "text_attempts_exhausted",
        );
      const source = await new MemoryService(tx).getCapture(
        this.actor(c),
        c.captureId,
      );
      if (source.audioOrigin || source.data.sourceLocator)
        throw new DomainError(
          409,
          "请通过整份来源处理。",
          "audio_capture_managed",
        );
      const at = this.now(),
        period = at.toISOString().slice(0, 7);
      const units = await tx.query(
        "SELECT id FROM pcl_text_invocations WHERE owner_id=$1 AND period=$2 LIMIT $3",
        [c.ownerId, period, this.monthlyCallLimit],
      );
      if (units.rows.length >= this.monthlyCallLimit)
        throw new DomainError(
          429,
          "本月文字处理额度已用完。",
          "text_budget_paused",
        );
      const id = randomUUID();
      await tx.query(
        "INSERT INTO pcl_text_invocations(owner_id,id,period,model,status,reserved_at) VALUES($1,$2,$3,$4,'sent_unknown',$5)",
        [c.ownerId, id, period, this.model, at.toISOString()],
      );
      await tx.query(
        "UPDATE pcl_text_work SET attempts=attempts+1 WHERE owner_id=$1 AND dataset_id=$2 AND capture_id=$3",
        [c.ownerId, c.datasetId, c.captureId],
      );
      await this.guard(tx, c);
      return {
        id,
        input: { text: source.data.text, occurredAt: source.data.occurredAt },
      };
    });
  }
  private async settle(
    c: Claim,
    id: string,
    status: "returned" | "failed_unknown",
  ) {
    await this.db.query(
      "UPDATE pcl_text_invocations SET status=$3,settled_at=$4 WHERE owner_id=$1 AND id=$2 AND status='sent_unknown'",
      [c.ownerId, id, status, this.now().toISOString()],
    );
  }
  private async failure(c: Claim, code: string) {
    await this.db.transaction(async (tx) => {
      const row = await this.guard(tx, c);
      if (await this.hasBatch(tx, c)) {
        await this.finish(tx, c);
        return;
      }
      const at = this.now(),
        deferred = code === "text_budget_paused",
        terminal = permanent.has(code) || row.attempts >= 3;
      const available = deferred
        ? new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))
        : new Date(at.getTime() + 10000 * 2 ** Math.max(0, row.attempts - 1));
      await tx.query(
        "UPDATE pcl_text_work SET status=$4,error_code=$5,available_at=$6,run_token=NULL,lease_expires_at=NULL WHERE owner_id=$1 AND dataset_id=$2 AND capture_id=$3",
        [
          c.ownerId,
          c.datasetId,
          c.captureId,
          deferred ? "deferred" : terminal ? "failed" : "retry_scheduled",
          code,
          available.toISOString(),
        ],
      );
      if (this.now().getTime() >= new Date(row.lease_expires_at).getTime())
        throw new DomainError(409, "文字处理租约已失效。", "text_lease_lost");
    });
  }
  async processNext(): Promise<boolean> {
    await this.initialize();
    const c = await this.claim();
    if (!c) return false;
    try {
      const call = await this.reserve(c);
      if (!call) return true;
      let understanding: TextUnderstanding;
      try {
        understanding = await this.provider.understand(
          structuredClone(call.input),
        );
      } catch (e) {
        await this.settle(c, call.id, "failed_unknown");
        throw e;
      }
      await this.settle(c, call.id, "returned");
      await this.db.transaction(async (tx) => {
        await this.guard(tx, c);
        if (!(await this.hasBatch(tx, c)))
          await new TextUnderstandingService(tx).apply(this.actor(c), {
            captureId: c.captureId,
            baseRevision: c.revision,
            writeEpoch: c.writeEpoch,
            model: this.model,
            understanding,
          });
        await this.finish(tx, c);
      });
    } catch (e) {
      if (lost(e)) return true;
      const code =
        e instanceof DomainError && known.has(e.code)
          ? e.code
          : "provider_failure";
      try {
        await this.failure(c, code);
      } catch (error) {
        if (!lost(error)) throw error;
      }
    }
    return true;
  }
  async getProgress(actor: Actor, captureId: string): Promise<TextProgress> {
    return getTextProgress(this.db, actor, captureId);
  }
}
/** Shared read-only progress path; no Provider construction or initialization. */
export async function getTextProgress(
  db: Database,
  actor: Actor,
  captureId: string,
): Promise<TextProgress> {
  requireOperation(actor, "read");
  return db.transaction(async (tx) => {
    await requireOwnerRoute(tx, actor.ownerId, "internal_pcl");
    await lockOwner(tx, actor.ownerId);
    const source = await new MemoryService(tx).getCapture(actor, captureId);
    await authorizeScope(tx, actor, source.scope);
    const q = (
      await tx.query<{
        status: string;
        error_code: string | null;
        available_at: Date | string;
      }>(
        `SELECT status,error_code,available_at FROM pcl_text_work WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND capture_id=$2 AND revision=$3`,
        [actor.ownerId, captureId, source.revision],
      )
    ).rows[0];
    const batch = (
      await tx.query<{ result_kind: "memory_created" | "no_memory" }>(
        `SELECT result_kind FROM pcl_text_interpretations WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND capture_id=$2 AND capture_revision=$3`,
        [actor.ownerId, captureId, source.revision],
      )
    ).rows[0];
    if (source.audioOrigin || source.data.sourceLocator || (!q && !batch))
      throw new DomainError(
        404,
        "没有文字处理记录。",
        "text_processing_not_found",
      );
    const waiting = q && ["deferred", "retry_scheduled"].includes(q.status);
    return {
      captureId,
      revision: source.revision,
      status: batch
        ? batch.result_kind === "no_memory"
          ? "no_memory"
          : "processed"
        : q!.status === "running"
          ? "processing"
          : waiting
            ? (q!.status as "deferred" | "retry_scheduled")
            : q!.status === "failed"
              ? "failed"
              : "saved",
      reason: batch ? null : q!.error_code,
      resumeAt:
        !batch && waiting ? new Date(q!.available_at).toISOString() : null,
    };
  });
}
