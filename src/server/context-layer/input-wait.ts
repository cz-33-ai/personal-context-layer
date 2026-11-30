import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type {
  AudioInputReference,
  InputBoundary,
  InputProcessingProgress,
  InputWaitReference,
  InputWaitResult,
  MemoryRef,
  TextInputReference,
} from "../../shared/context-layer";
import { DomainError } from "../core";
import type { Database } from "../database";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  iso,
  lockOwner,
  requireOperation,
  requireScope,
} from "./common";

export const inputWaitReferenceSchema = z.strictObject({
  waitId: z.string().uuid(),
  waitToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
/** Server-held binding only; not a client credential or an access grant. */
export interface InputWaitBinding {
  waitId: string;
  waitTokenHash: string;
}
export function bindInputWait(reference: InputWaitReference): InputWaitBinding {
  return { waitId: reference.waitId, waitTokenHash: hash(reference.waitToken) };
}
const bindingSchema = z.strictObject({
  waitId: z.string().uuid(),
  waitTokenHash: z.string().regex(/^[a-f0-9]{64}$/),
});
const sourceSchema = z.strictObject({
  audioId: z.string().uuid(),
  revision: z.number().int().min(1).max(2147483647),
});
const createSchema = z.strictObject({
  scope: z.string().min(1).max(160),
  inputs: z.array(sourceSchema).min(1).max(16),
});
const textSourceSchema = z.strictObject({
  captureId: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  revision: z.number().int().min(1).max(2147483647),
});
export const textInputWaitCreateSchema = z.strictObject({
  scope: z.string().min(1).max(160),
  inputs: z.array(textSourceSchema).min(1).max(16),
});
const boundarySchema = z.discriminatedUnion("processorVersion", [
  z.strictObject({
    stage: z.literal("first_memory_processing"),
    processorVersion: z.literal("audio-v3"),
    inputs: z.array(sourceSchema).min(1).max(16),
  }),
  z.strictObject({
    stage: z.literal("first_memory_processing"),
    processorVersion: z.literal("text-candidates-1"),
    inputs: z.array(textSourceSchema).min(1).max(16),
  }),
]);
const outputRefsSchema = z
  .array(
    z.strictObject({
      objectId: z.string().min(1).max(160),
      revision: z.number().int().min(1).max(2147483647),
    }),
  )
  .max(784);
interface TextSourceRow {
  revision: number;
  data: unknown;
  policy_version: string | null;
  source_hash: string | null;
  result_kind: string | null;
  memory_refs: unknown;
  queue_status: string | null;
  available_at: Date | string | null;
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new DomainError(400, "等待引用格式不正确。", "invalid_input_wait");
  return result.data;
}
function unavailable(): never {
  throw new DomainError(
    404,
    "等待引用不可用，请重新选择输入。",
    "input_wait_not_found",
  );
}
interface SourceRow {
  revision: number;
  status: string;
  processor_version: string;
  result_kind: "memory_created" | "no_memory" | "no_usable_audio" | null;
  memory_ids: string[];
  queue_status: string | null;
  available_at: Date | string | null;
}

/** Fixed, bounded source generations. Checking never schedules provider work. */
export class InputWaitService {
  private readonly now: () => Date;
  private readonly ttlMs: number;
  constructor(
    private readonly db: Database,
    options: { now?: () => Date; ttlMs?: number } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.ttlMs ?? 86400000;
    if (
      !Number.isSafeInteger(this.ttlMs) ||
      this.ttlMs < 1 ||
      this.ttlMs > 604800000
    )
      throw new Error("Invalid input wait TTL");
  }
  private async source(
    tx: Database,
    actor: Actor,
    scope: string,
    input: AudioInputReference,
  ): Promise<SourceRow> {
    const result = await tx.query<SourceRow>(
      `SELECT a.revision,a.status,a.processor_version,a.result_kind,a.memory_ids,
        q.status AS queue_status,q.available_at
       FROM pcl_audio a LEFT JOIN pcl_audio_work q ON q.owner_id=a.owner_id AND q.dataset_id=a.dataset_id
         AND q.audio_id=a.id AND q.revision=a.revision
       WHERE a.owner_id=$1 AND a.dataset_id=${activeDatasetSql} AND a.id=$2 AND a.scope=$3`,
      [actor.ownerId, input.audioId, scope],
    );
    if (!result.rows[0]) unavailable();
    return result.rows[0];
  }
  async create(
    actor: Actor,
    input: { scope: string; inputs: AudioInputReference[] },
  ): Promise<{ reference: InputWaitReference; expiresAt: string }> {
    requireOperation(actor, "read");
    const request = parse(createSchema, input);
    requireScope(actor, request.scope);
    if (
      new Set(request.inputs.map((source) => source.audioId)).size !==
      request.inputs.length
    )
      throw new DomainError(
        400,
        "不能重复等待同一录音。",
        "invalid_input_wait",
      );
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope);
      for (const input of request.inputs) {
        const row = await this.source(tx, actor, request.scope, input);
        if (row.revision !== input.revision)
          throw new DomainError(
            409,
            "录音版本已更正，请明确选择当前版本。",
            "input_source_superseded",
          );
      }
      return this.store(tx, actor, request.scope, head.writeEpoch, {
        stage: "first_memory_processing",
        processorVersion: "audio-v3",
        inputs: request.inputs,
      });
    });
  }
  private async store(
    tx: Database,
    actor: Actor,
    scope: string,
    writeEpoch: number,
    boundary: InputBoundary,
  ): Promise<{ reference: InputWaitReference; expiresAt: string }> {
    const now = this.now();
    const expiresAt = new Date(now.getTime() + this.ttlMs).toISOString();
    const ref = {
      waitId: randomUUID(),
      waitToken: randomBytes(32).toString("base64url"),
    };
    await tx.query(
      `DELETE FROM pcl_input_waits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id IN
          (SELECT id FROM pcl_input_waits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND expires_at<=$2 ORDER BY expires_at,id LIMIT 100)`,
      [actor.ownerId, now.toISOString()],
    );
    if (boundary.processorVersion === "text-candidates-1") {
      const active = await tx.query(
        `SELECT id FROM pcl_input_waits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND boundary->>'processorVersion'='text-candidates-1' AND expires_at>$2 LIMIT 100`,
        [actor.ownerId, now.toISOString()],
      );
      if (active.rows.length >= 100)
        throw new DomainError(
          429,
          "等待引用已达上限，请复用已有等待或稍后重试。",
          "input_wait_limit_exceeded",
        );
    }
    await tx.query(
      `INSERT INTO pcl_input_waits(dataset_id,owner_id,id,scope,token_hash,boundary,created_at,expires_at,write_epoch)
         VALUES(${activeDatasetSql},$1,$2,$3,$4,$5::jsonb,$6,$7,$8)`,
      [
        actor.ownerId,
        ref.waitId,
        scope,
        hash(ref.waitToken),
        JSON.stringify(boundary),
        now.toISOString(),
        expiresAt,
        writeEpoch,
      ],
    );
    return { reference: ref, expiresAt };
  }
  private async textSource(
    tx: Database,
    actor: Actor,
    scope: string,
    input: TextInputReference,
  ): Promise<TextSourceRow> {
    const result = await tx.query<TextSourceRow>(
      `SELECT c.revision,c.data,b.policy_version,b.source_hash,b.result_kind,b.memory_refs,q.status AS queue_status,q.available_at
       FROM pcl_captures c LEFT JOIN pcl_text_interpretations b ON b.owner_id=c.owner_id AND b.dataset_id=c.dataset_id AND b.capture_id=c.id AND b.capture_revision=c.revision
       LEFT JOIN pcl_text_work q ON q.owner_id=c.owner_id AND q.dataset_id=c.dataset_id AND q.capture_id=c.id AND q.revision=c.revision
       WHERE c.owner_id=$1 AND c.dataset_id=${activeDatasetSql} AND c.id=$2 AND c.scope=$3 AND c.data->'sourceLocator' IS NULL
       AND NOT EXISTS(SELECT 1 FROM pcl_audio_capture_links a WHERE a.owner_id=c.owner_id AND a.dataset_id=c.dataset_id AND a.capture_id=c.id)`,
      [actor.ownerId, input.captureId, scope],
    );
    if (!result.rows[0]) unavailable();
    return result.rows[0];
  }
  async createText(
    actor: Actor,
    input: { scope: string; inputs: TextInputReference[] },
  ): Promise<{ reference: InputWaitReference; expiresAt: string }> {
    requireOperation(actor, "read");
    const request = parse(textInputWaitCreateSchema, input);
    requireScope(actor, request.scope);
    if (
      new Set(request.inputs.map((i) => i.captureId)).size !==
      request.inputs.length
    )
      throw new DomainError(
        400,
        "不能重复等待同一原文。",
        "invalid_input_wait",
      );
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope);
      for (const input of request.inputs) {
        const source = await this.textSource(tx, actor, request.scope, input);
        if (source.revision !== input.revision)
          throw new DomainError(
            409,
            "原文已有新版本，请明确选择当前版本。",
            "input_source_superseded",
          );
      }
      return this.store(tx, actor, request.scope, head.writeEpoch, {
        stage: "first_memory_processing",
        processorVersion: "text-candidates-1",
        inputs: request.inputs,
      });
    });
  }
  private async textProgress(
    tx: Database,
    actor: Actor,
    scope: string,
    source: TextInputReference,
  ): Promise<InputProcessingProgress> {
    const row = await this.textSource(tx, actor, scope, source),
      base = { source, reason: null, resumeAt: null };
    if (row.revision !== source.revision)
      return {
        ...base,
        status: "superseded",
        replacement: { captureId: source.captureId, revision: row.revision },
      };
    if (row.result_kind !== null) {
      const parsed = outputRefsSchema.safeParse(row.memory_refs);
      if (
        row.policy_version !== "text-candidates-1" ||
        row.source_hash !== hash(row.data) ||
        !parsed.success ||
        !["memory_created", "no_memory"].includes(row.result_kind) ||
        new Set(parsed.data.map((r) => `${r.objectId}@${r.revision}`)).size !==
          parsed.data.length ||
        (row.result_kind === "no_memory") !== (parsed.data.length === 0)
      )
        return {
          ...base,
          status: "blocked",
          reason: "processing_result_unverified",
        };
      const refs = parsed.data;
      const present = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pcl_object_versions v JOIN jsonb_to_recordset($2::jsonb) r("objectId" TEXT,revision INTEGER) ON v.object_id=r."objectId" AND v.revision=r.revision
         WHERE v.owner_id=$1 AND v.dataset_id=${activeDatasetSql} AND v.snapshot->>'scope'=$3`,
        [actor.ownerId, JSON.stringify(refs), scope],
      );
      if (present.rows[0].n !== refs.length)
        return {
          ...base,
          status: "blocked",
          reason: "processing_output_unavailable",
        };
      return {
        ...base,
        status: "ready",
        result: row.result_kind as "memory_created" | "no_memory",
        memoryRefs: refs,
      };
    }
    if (row.queue_status === "failed")
      return { ...base, status: "blocked", reason: "processing_failed" };
    if (!row.queue_status)
      return { ...base, status: "blocked", reason: "processing_unavailable" };
    if (row.queue_status === "finished")
      return {
        ...base,
        status: "blocked",
        reason: "processing_result_unverified",
      };
    const scheduled = ["deferred", "retry_scheduled"].includes(
      row.queue_status,
    );
    return {
      ...base,
      status: "processing",
      reason:
        row.queue_status === "deferred"
          ? "processing_deferred"
          : row.queue_status === "retry_scheduled"
            ? "processing_retry_scheduled"
            : null,
      resumeAt: scheduled && row.available_at ? iso(row.available_at) : null,
    };
  }
  async inspect(
    actor: Actor,
    input: InputWaitReference,
    scope?: string,
  ): Promise<InputWaitResult> {
    requireOperation(actor, "read");
    const ref = parse(inputWaitReferenceSchema, input);
    return this.inspectBound(actor, bindInputWait(ref), scope);
  }
  /** Context stores this binding, never the original wait token. Reauthorize on every use. */
  async inspectBound(
    actor: Actor,
    input: InputWaitBinding,
    scope?: string,
  ): Promise<InputWaitResult> {
    requireOperation(actor, "read");
    const ref = parse(bindingSchema, input);
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      const result = await tx.query<{
        scope: string;
        boundary: unknown;
        expires_at: Date | string;
        write_epoch: number;
      }>(
        `SELECT scope,boundary,expires_at,write_epoch FROM pcl_input_waits
         WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND token_hash=$3`,
        [actor.ownerId, ref.waitId, ref.waitTokenHash],
      );
      const saved = result.rows[0];
      if (
        !saved ||
        saved.write_epoch !== head.writeEpoch ||
        (scope !== undefined && scope !== saved.scope)
      )
        unavailable();
      await authorizeScope(tx, actor, saved.scope);
      if (this.now().getTime() >= new Date(saved.expires_at).getTime())
        return { status: "expired" };
      const decoded = boundarySchema.safeParse(saved.boundary);
      if (!decoded.success) unavailable();
      const boundary = decoded.data;
      const progress: InputProcessingProgress[] = [];
      if (boundary.processorVersion === "text-candidates-1") {
        for (const source of boundary.inputs)
          progress.push(
            await this.textProgress(tx, actor, saved.scope, source),
          );
      } else {
        for (const source of boundary.inputs) {
          const row = await this.source(tx, actor, saved.scope, source);
          const base = { source, reason: null, resumeAt: null };
          if (row.revision !== source.revision) {
            progress.push({
              ...base,
              status: "superseded",
              replacement: { audioId: source.audioId, revision: row.revision },
            });
          } else if (row.status === "withdrawn") {
            progress.push({
              ...base,
              status: "blocked",
              reason: "source_withdrawn",
            });
          } else if (row.status === "completed") {
            if (
              row.processor_version !== boundary.processorVersion ||
              !row.result_kind ||
              row.result_kind === "no_usable_audio"
            ) {
              progress.push({
                ...base,
                status: "blocked",
                reason:
                  row.result_kind === "no_usable_audio"
                    ? "no_usable_audio"
                    : "processing_result_unverified",
              });
              continue;
            }
            // Initial versions are the processing receipt; later edits remain latest Memory, not a new source generation.
            const outputs = await tx.query<MemoryRef>(
              `SELECT object_id AS "objectId",min(revision)::int AS revision FROM pcl_object_versions
             WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=ANY($2::text[]) GROUP BY object_id ORDER BY object_id`,
              [actor.ownerId, row.memory_ids],
            );
            if (
              row.result_kind === "memory_created" &&
              (!row.memory_ids.length ||
                outputs.rows.length !== row.memory_ids.length)
            ) {
              progress.push({
                ...base,
                status: "blocked",
                reason: "processing_output_unavailable",
              });
            } else {
              progress.push({
                ...base,
                status: "ready",
                result: row.result_kind,
                memoryRefs: outputs.rows,
              });
            }
          } else if (row.queue_status === "failed") {
            progress.push({
              ...base,
              status: "blocked",
              reason: "processing_failed",
            });
          } else {
            const scheduled = ["deferred", "retry_scheduled"].includes(
              row.queue_status ?? "",
            );
            progress.push({
              ...base,
              status: "processing",
              reason:
                row.queue_status === "deferred"
                  ? "processing_deferred"
                  : row.queue_status === "retry_scheduled"
                    ? "processing_retry_scheduled"
                    : null,
              resumeAt:
                scheduled && row.available_at ? iso(row.available_at) : null,
            });
          }
        }
      }
      // Do not publish a receipt that crossed its own expiry while inspecting outputs.
      if (this.now().getTime() >= new Date(saved.expires_at).getTime())
        return { status: "expired" };
      const status = progress.some((p) => p.status === "superseded")
        ? "superseded"
        : progress.some((p) => p.status === "blocked")
          ? "blocked"
          : progress.some((p) => p.status === "processing")
            ? "processing"
            : "ready";
      return {
        status,
        boundary,
        expiresAt: iso(saved.expires_at),
        progress,
      };
    });
  }
}
