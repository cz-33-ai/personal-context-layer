import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  AudioInput,
  AudioJob,
  AudioProvider,
  AudioTranscript,
  AudioUnderstanding,
  AudioVersion,
  AudioRevisionReceipt,
  TranscriptRevisionInput,
} from "../../shared/audio";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import type { Database } from "../database";
import {
  activeDatasetSql,
  hash,
  iso,
  lockOwner,
  requireOperation,
  requireScope,
} from "./common";
import { isRouteFence, requireOwnerRoute } from "../owner-routing";
import {
  audioErrorCodes,
  validateAudioInput,
  validateTranscript,
  validateUnderstanding,
} from "./audio-provider";
import { MemoryService } from "./memory";
import { invalidatePortableCopies } from "./portability-control";
import { nativeAudioLimits } from "../../shared/native-audio";
import { commitAudioFuture } from "./audio-candidates";

interface AudioRow {
  id: string;
  revision: number;
  transcript_origin: AudioJob["transcriptOrigin"];
  scope: string;
  filename: string;
  occurred_at: Date | string | null;
  source_timezone: string | null;
  key_hash: string;
  input_hash: string;
  status: AudioJob["status"];
  attempts: number;
  processor_version: string;
  understanding_model: string | null;
  lease_token: string | null;
  lease_expires_at: Date | string | null;
  error_code: string | null;
  transcript: AudioTranscript | null;
  understanding: AudioUnderstanding | null;
  capture_ids: string[];
  memory_ids: string[];
  result_kind: AudioJob["processingResult"];
}
const columns =
  "id,revision,transcript_origin,scope,filename,occurred_at,source_timezone,key_hash,input_hash,status,attempts,processor_version,understanding_model,lease_token,lease_expires_at,error_code,transcript,understanding,capture_ids,memory_ids,result_kind";
const inputSchema = z.strictObject({
  bytes: z.instanceof(Uint8Array),
  filename: z.string(),
  scope: z.string(),
  occurredAt: z.iso.datetime({ offset: true }).max(40).nullable(),
  sourceTimezone: z.string().trim().min(1).max(100).nullable().optional(),
  idempotencyKey: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
});
const jobId = z.string().uuid();
function fail(
  status: number,
  code: string,
  message = "音频作业无法继续，请检查状态后重试。",
): never {
  throw new DomainError(status, message, code);
}
function job(row: AudioRow): AudioJob {
  return {
    id: row.id,
    revision: row.revision,
    transcriptOrigin: row.transcript_origin,
    scope: row.scope,
    filename: row.filename,
    occurredAt: row.occurred_at ? iso(row.occurred_at) : null,
    sourceTimezone: row.source_timezone,
    status: row.status,
    attempts: row.attempts,
    errorCode: row.error_code,
    processorVersion: row.processor_version,
    understandingModel: row.understanding_model,
    transcript: row.transcript,
    understanding: row.understanding,
    captureIds: row.capture_ids,
    memoryIds: row.memory_ids,
    processingResult: row.result_kind,
  };
}

/** Versioned audio truth; owner HTTP adds bounded transport and live session checks. */
export class AudioService {
  private readonly now: () => Date;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;
  private readonly allowEmptyResults: boolean;
  constructor(
    private readonly db: Database,
    private readonly provider: AudioProvider,
    options: {
      now?: () => Date;
      leaseMs?: number;
      maxAttempts?: number;
      allowEmptyResults?: boolean;
    } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.leaseMs = options.leaseMs ?? 240_000;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.allowEmptyResults = options.allowEmptyResults ?? false;
    if (
      !Number.isSafeInteger(this.leaseMs) ||
      this.leaseMs < 1 ||
      !Number.isSafeInteger(this.maxAttempts) ||
      this.maxAttempts < 1 ||
      this.maxAttempts > 10
    )
      throw new Error("Invalid audio lease/retry configuration");
  }
  private async row(db: Database, actor: Actor, id: string): Promise<AudioRow> {
    if (!jobId.safeParse(id).success) fail(400, "invalid_audio_id");
    const result = await db.query<AudioRow>(
      `SELECT ${columns} FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [actor.ownerId, id],
    );
    const row = result.rows[0];
    if (!row) fail(404, "audio_not_found", "找不到录音，可能已被删除。");
    requireScope(actor, row.scope);
    return row;
  }
  private async ownedLease(
    tx: Database,
    actor: Actor,
    id: string,
    token: string,
    revision: number,
    workerToken?: string,
    expectedEpoch?: number,
    expectedDatasetId?: string,
  ) {
    await requireOwnerRoute(
      tx,
      actor.ownerId,
      "internal_pcl",
      expectedEpoch,
      expectedDatasetId,
    );
    await lockOwner(tx, actor.ownerId);
    const row = await this.row(tx, actor, id);
    if (
      row.revision !== revision ||
      row.status !== "processing" ||
      row.lease_token !== token ||
      !row.lease_expires_at ||
      new Date(row.lease_expires_at).getTime() <= this.now().getTime()
    )
      fail(409, "audio_lease_lost", "该处理租约已失效，迟到结果未提交。");
    await this.assertWorkerLease(tx, actor, id, revision, workerToken);
    return row;
  }

  private async assertWorkerLease(
    tx: Database,
    actor: Actor,
    id: string,
    revision: number,
    token?: string,
  ) {
    if (!token) return;
    const active = await tx.query(
      `SELECT audio_id FROM pcl_audio_work WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND audio_id=$2 AND revision=$3 AND status='running' AND run_token=$4 AND lease_expires_at>$5`,
      [actor.ownerId, id, revision, token, this.now().toISOString()],
    );
    if (!active.rows.length) fail(409, "audio_lease_lost");
  }

  private async enqueue(tx: Database, actor: Actor, id: string) {
    await tx.query(
      `INSERT INTO pcl_audio_work(dataset_id,owner_id,audio_id,revision,status)
      SELECT dataset_id,owner_id,id,revision,CASE WHEN status IN ('completed','withdrawn') THEN 'finished' ELSE 'queued' END
      FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2
      ON CONFLICT(owner_id,dataset_id,audio_id) DO UPDATE SET revision=EXCLUDED.revision,status=EXCLUDED.status,
      available_at='-infinity',run_token=NULL,lease_expires_at=NULL,error_code=NULL,queued_turn=nextval('pcl_audio_enqueue_turn')`,
      [actor.ownerId, id],
    );
  }
  async ingest(actor: Actor, input: AudioInput): Promise<AudioJob> {
    requireOperation(actor, "manage");
    const parsed = inputSchema.safeParse(input);
    if (!parsed.success) fail(400, "invalid_audio");
    requireScope(actor, input.scope);
    validateAudioInput(input);
    // Own a copy before hashing or awaiting; caller mutation cannot change stored evidence.
    const bytes = Buffer.from(input.bytes);
    const metadata = {
      filename: input.filename,
      scope: input.scope,
      occurredAt: input.occurredAt ? iso(input.occurredAt) : null,
    };
    const sourceTimezone = parsed.data.sourceTimezone ?? null;
    const inputHash = hash({
      ...metadata,
      ...(sourceTimezone === null ? {} : { sourceTimezone }),
      contentHash: createHash("sha256").update(bytes).digest("hex"),
    });
    const keyHash = hash(input.idempotencyKey);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const deleted = await tx.query(
        `SELECT entity_id FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND entity_kind='audio_key' AND entity_id=$2`,
        [actor.ownerId, keyHash],
      );
      if (deleted.rows.length)
        fail(409, "audio_deleted", "此录音提交已删除，旧重试不能恢复。");
      const existing = await tx.query<AudioRow>(
        `SELECT ${columns} FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND key_hash=$2`,
        [actor.ownerId, keyHash],
      );
      if (existing.rows[0]) {
        requireScope(actor, existing.rows[0].scope);
        if (existing.rows[0].input_hash !== inputHash)
          fail(409, "idempotency_conflict");
        return job(existing.rows[0]);
      }
      const storage = await tx.query<{ bytes: string; count: string }>(
        `SELECT COALESCE(SUM(octet_length(bytes)),0)::text AS bytes,COUNT(*)::text AS count FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
        [actor.ownerId],
      );
      if (
        Number(storage.rows[0].bytes) + bytes.byteLength >
          nativeAudioLimits.mediaBytes ||
        Number(storage.rows[0].count) >= nativeAudioLimits.files
      )
        fail(
          413,
          "audio_storage_limit",
          "录音保存空间已满，请导出并删除不再需要的录音后重试。",
        );
      const id = randomUUID();
      await tx.query(
        `INSERT INTO pcl_audio(dataset_id,owner_id,id,scope,filename,occurred_at,bytes,key_hash,input_hash,source_timezone) VALUES(${activeDatasetSql},$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          actor.ownerId,
          id,
          metadata.scope,
          metadata.filename,
          metadata.occurredAt,
          bytes,
          keyHash,
          inputHash,
          sourceTimezone,
        ],
      );
      await this.saveVersion(tx, actor, id);
      await this.enqueue(tx, actor, id);
      await invalidatePortableCopies(tx, actor.ownerId);
      return job(await this.row(tx, actor, id));
    });
  }
  async get(actor: Actor, id: string): Promise<AudioJob> {
    requireOperation(actor, "read");
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      return job(await this.row(tx, actor, id));
    });
  }

  private async saveVersion(tx: Database, actor: Actor, id: string) {
    await tx.query(
      `INSERT INTO pcl_audio_versions(dataset_id,owner_id,audio_id,revision,transcript_origin,status,attempts,error_code,transcript,understanding,capture_ids,memory_ids,processor_version,understanding_model,source_timezone,result_kind)
       SELECT dataset_id,owner_id,id,revision,transcript_origin,status,attempts,error_code,transcript,understanding,capture_ids,memory_ids,processor_version,understanding_model,source_timezone,result_kind
       FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2
       ON CONFLICT(owner_id,dataset_id,audio_id,revision) DO UPDATE SET
         status=EXCLUDED.status,attempts=EXCLUDED.attempts,error_code=EXCLUDED.error_code,
         transcript=EXCLUDED.transcript,understanding=EXCLUDED.understanding,
         capture_ids=EXCLUDED.capture_ids,memory_ids=EXCLUDED.memory_ids,
         processor_version=EXCLUDED.processor_version,understanding_model=EXCLUDED.understanding_model,result_kind=EXCLUDED.result_kind`,
      [actor.ownerId, id],
    );
  }

  async history(actor: Actor, id: string): Promise<AudioVersion[]> {
    requireOperation(actor, "read");
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await this.row(tx, actor, id);
      const versions = await tx.query<
        AudioRow & { recorded_at: Date | string }
      >(
        `SELECT audio_id AS id,revision,transcript_origin,status,attempts,error_code,transcript,understanding,capture_ids,memory_ids,processor_version,understanding_model,source_timezone,result_kind,recorded_at FROM pcl_audio_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND audio_id=$2 ORDER BY revision`,
        [actor.ownerId, id],
      );
      return versions.rows.map((row) => ({
        id: row.id,
        revision: row.revision,
        transcriptOrigin: row.transcript_origin,
        status: row.status,
        attempts: row.attempts,
        errorCode: row.error_code,
        transcript: row.transcript,
        understanding: row.understanding,
        captureIds: row.capture_ids,
        memoryIds: row.memory_ids,
        processingResult: row.result_kind,
        processorVersion: row.processor_version,
        understandingModel: row.understanding_model,
        sourceTimezone: row.source_timezone,
        recordedAt: iso(row.recorded_at),
      }));
    });
  }

  async reviseTranscript(
    actor: Actor,
    id: string,
    input: TranscriptRevisionInput,
  ): Promise<AudioRevisionReceipt> {
    requireOperation(actor, "manage");
    const parsed = z
      .strictObject({
        baseRevision: z.number().int().min(1).max(2_147_483_646),
        segments: z.array(z.unknown()).max(1000),
        idempotencyKey: inputSchema.shape.idempotencyKey,
      })
      .safeParse(input);
    if (!parsed.success) fail(400, "invalid_transcript_revision");
    let segments: AudioTranscript["segments"];
    try {
      segments = parsed.data.segments.length
        ? validateTranscript({
            model: "user-correction",
            segments: parsed.data.segments,
          }).segments
        : [];
    } catch {
      fail(400, "invalid_transcript_revision");
    }
    const inputHash = hash({
      audioId: id,
      baseRevision: parsed.data.baseRevision,
      segments,
    });
    const keyHash = hash(parsed.data.idempotencyKey);
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      const row = await this.row(tx, actor, id);
      const previous = await tx.query<{
        input_hash: string;
        audio_id: string;
        revision: number;
        memory_sequence: number;
        changed: boolean;
      }>(
        `SELECT input_hash,audio_id,revision,memory_sequence,changed FROM pcl_audio_edits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND key_hash=$2`,
        [actor.ownerId, keyHash],
      );
      const edit = previous.rows[0];
      if (edit) {
        if (edit.input_hash !== inputHash) fail(409, "idempotency_conflict");
        return {
          audioId: edit.audio_id,
          revision: edit.revision,
          memorySequence: edit.memory_sequence,
          changed: edit.changed,
          duplicate: true,
        };
      }
      if (row.revision !== parsed.data.baseRevision)
        fail(409, "revision_conflict");
      if (!row.transcript)
        fail(409, "transcript_unavailable", "有转录检查点后才能提交更正。");
      let transcript: AudioTranscript;
      try {
        transcript = segments.length
          ? validateTranscript({ model: row.transcript.model, segments })
          : { model: row.transcript.model, segments: [] };
      } catch {
        fail(400, "invalid_transcript_revision");
      }
      const changed =
        hash(row.transcript.segments) !== hash(transcript.segments);
      let memorySequence = head.sequence;
      let revision = row.revision;
      if (changed) {
        await this.saveVersion(tx, actor, id);
        revision++;
        await tx.query(
          `UPDATE pcl_objects SET superseded=true WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id IN
           (SELECT memory_id FROM pcl_audio_memory_links WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND audio_id=$2)`,
          [actor.ownerId, id],
        );
        await tx.query(
          `UPDATE pcl_audio SET revision=$3,transcript_origin='user',transcript=$4::jsonb,status=$5,attempts=0,error_code=NULL,understanding=NULL,capture_ids='[]',memory_ids='[]',lease_token=NULL,lease_expires_at=NULL,processor_version='audio-v3',understanding_model=NULL,result_kind=NULL WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [
            actor.ownerId,
            id,
            revision,
            JSON.stringify(transcript),
            segments.length ? "queued" : "withdrawn",
          ],
        );
        const updated = await tx.query<{ sequence: number }>(
          `UPDATE pcl_heads SET sequence=sequence+1,lifecycle_revision=lifecycle_revision+1 WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} RETURNING sequence`,
          [actor.ownerId],
        );
        memorySequence = updated.rows[0].sequence;
        await invalidatePortableCopies(tx, actor.ownerId);
        await tx.query(
          `INSERT INTO pcl_commits(dataset_id,owner_id,sequence,idempotency_key,input_hash,operation,target_id,target_revision) VALUES(${activeDatasetSql},$1,$2,$3,$4,'revise_audio',$5,$6)`,
          [
            actor.ownerId,
            memorySequence,
            `audio:${id}:edit:${keyHash}`,
            inputHash,
            id,
            revision,
          ],
        );
        await tx.query(
          `INSERT INTO pcl_jobs(dataset_id,owner_id,sequence,scope) VALUES(${activeDatasetSql},$1,$2,$3)`,
          [actor.ownerId, memorySequence, row.scope],
        );
        await tx.query(
          `DELETE FROM pcl_state WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
          [actor.ownerId, row.scope],
        );
        await this.saveVersion(tx, actor, id);
        await this.enqueue(tx, actor, id);
        await new MemoryService(tx).reconcileGroupUses(actor, row.scope);
        memorySequence = (await lockOwner(tx, actor.ownerId)).sequence;
      }
      await tx.query(
        `INSERT INTO pcl_audio_edits(dataset_id,owner_id,key_hash,input_hash,audio_id,revision,memory_sequence,changed) VALUES(${activeDatasetSql},$1,$2,$3,$4,$5,$6,$7)`,
        [
          actor.ownerId,
          keyHash,
          inputHash,
          id,
          revision,
          memorySequence,
          changed,
        ],
      );
      return {
        audioId: id,
        revision,
        memorySequence,
        changed,
        duplicate: false,
      };
    });
  }

  async process(
    actor: Actor,
    id: string,
    execution: {
      expectedRevision?: number;
      workerToken?: string;
      expectedWriteEpoch?: number;
      expectedDatasetId?: string;
    } = {},
  ): Promise<AudioJob> {
    requireOperation(actor, "manage");
    const claimed = await this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        execution.expectedWriteEpoch,
        execution.expectedDatasetId,
      );
      const head = await lockOwner(tx, actor.ownerId);
      const row = await this.row(tx, actor, id);
      if (
        execution.expectedRevision !== undefined &&
        row.revision !== execution.expectedRevision
      )
        fail(409, "audio_source_superseded");
      await this.assertWorkerLease(
        tx,
        actor,
        id,
        row.revision,
        execution.workerToken,
      );
      if (row.status === "completed" || row.status === "withdrawn")
        return {
          row,
          token: null,
          bytes: null,
          datasetId: head.datasetId,
          writeEpoch: head.writeEpoch,
        };
      const now = this.now();
      if (
        row.status === "processing" &&
        row.lease_expires_at &&
        new Date(row.lease_expires_at) > now
      )
        fail(409, "audio_busy");
      if (row.attempts >= this.maxAttempts && execution.workerToken) {
        await tx.query(
          `UPDATE pcl_audio SET status='failed',error_code='audio_attempts_exhausted',lease_token=NULL,lease_expires_at=NULL WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id],
        );
        await this.saveVersion(tx, actor, id);
        return {
          row: await this.row(tx, actor, id),
          token: null,
          bytes: null,
          datasetId: head.datasetId,
          writeEpoch: head.writeEpoch,
        };
      }
      if (row.attempts >= this.maxAttempts)
        fail(409, "audio_attempts_exhausted", "此作业已达到重试上限。");
      const token = randomUUID();
      await tx.query(
        `UPDATE pcl_audio SET status='processing',attempts=attempts+1,lease_token=$3,lease_expires_at=$4,error_code=NULL,understanding_model=$5,processor_version='audio-v3' WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [
          actor.ownerId,
          id,
          token,
          new Date(now.getTime() + this.leaseMs).toISOString(),
          this.provider.understandingModel ?? null,
        ],
      );
      await this.saveVersion(tx, actor, id);
      const media = await tx.query<{ bytes: Uint8Array }>(
        `SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, id],
      );
      return {
        row,
        token,
        bytes: media.rows[0].bytes,
        datasetId: head.datasetId,
        writeEpoch: head.writeEpoch,
      };
    });
    if (!claimed.token || !claimed.bytes) return job(claimed.row);
    const token = claimed.token;
    const revision = claimed.row.revision;
    let committing = false;
    try {
      let transcript = claimed.row.transcript;
      if (!transcript) {
        transcript = validateTranscript(
          await this.provider.transcribe({
            bytes: claimed.bytes,
            filename: claimed.row.filename,
          }),
          { allowEmpty: this.allowEmptyResults },
        );
        await this.db.transaction(async (tx) => {
          await this.ownedLease(
            tx,
            actor,
            id,
            token,
            revision,
            execution.workerToken,
            claimed.writeEpoch,
            claimed.datasetId,
          );
          await tx.query(
            `UPDATE pcl_audio SET transcript=$3::jsonb,lease_expires_at=$4 WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
            [
              actor.ownerId,
              id,
              JSON.stringify(transcript),
              new Date(this.now().getTime() + this.leaseMs).toISOString(),
            ],
          );
          await this.saveVersion(tx, actor, id);
        });
      }
      transcript = validateTranscript(transcript, {
        allowEmpty: this.allowEmptyResults,
      });
      await this.db.transaction(async (tx) => {
        await this.ownedLease(
          tx,
          actor,
          id,
          token,
          revision,
          execution.workerToken,
          claimed.writeEpoch,
          claimed.datasetId,
        );
      });
      const understanding = transcript.segments.length
        ? validateUnderstanding(
            await this.provider.understand(structuredClone(transcript)),
            transcript,
            { allowEmpty: this.allowEmptyResults },
          )
        : { events: [] };
      const resultKind = !transcript.segments.length
        ? "no_usable_audio"
        : understanding.events.length
          ? "memory_created"
          : "no_memory";
      committing = true;
      return await this.db.transaction(async (tx) => {
        const row = await this.ownedLease(
          tx,
          actor,
          id,
          token,
          revision,
          execution.workerToken,
          claimed.writeEpoch,
          claimed.datasetId,
        );
        const memory = new MemoryService(tx);
        const captureIds: string[] = [];
        const memoryIds: string[] = [];
        const timeAt = (offset: number) =>
          row.occurred_at
            ? new Date(
                new Date(row.occurred_at).getTime() + offset,
              ).toISOString()
            : null;
        for (const [index, segment] of transcript.segments.entries()) {
          const capture = await memory.ingestCapture(actor, {
            streamId: `audio:${id}:v${revision}`,
            sequence: index,
            scope: row.scope,
            text: segment.text,
            occurredAt: timeAt(segment.startMs),
            speaker: "unknown",
            sourceLocator: { startMs: segment.startMs, endMs: segment.endMs },
            idempotencyKey: `audio:${id}:v${revision}:capture:${index}`,
          });
          captureIds.push(capture.entityId);
          await tx.query(
            `INSERT INTO pcl_audio_capture_links(dataset_id,owner_id,audio_id,audio_revision,capture_id,capture_revision,segment_index) VALUES(${activeDatasetSql},$1,$2,$3,$4,$5,$6)`,
            [
              actor.ownerId,
              id,
              revision,
              capture.entityId,
              capture.revision,
              index,
            ],
          );
        }
        for (const [index, event] of understanding.events.entries()) {
          const receipt = await memory.commitMemory(actor, {
            scope: row.scope,
            payload: {
              kind: "event",
              title: `录音表达：${event.title}`,
              text: `录音中的表达（未经事实核验）：${event.summary}`,
              occurredAt: timeAt(
                Math.min(
                  ...event.evidence.map(
                    (e) => transcript.segments[e.segmentIndex].startMs,
                  ),
                ),
              ),
              attribution: "unknown",
            },
            sourceRefs: event.evidence.map((e) => ({
              captureId: captureIds[e.segmentIndex],
              revision: 1,
              quote: e.quote,
            })),
            derivedFrom: [],
            idempotencyKey: `audio:${id}:v${revision}:event:${index}`,
          });
          memoryIds.push(receipt.entityId);
          for (const [
            observationIndex,
            observation,
          ] of event.observations.entries()) {
            if (observation.kind === "open_loop" && "future" in observation) {
              memoryIds.push(
                ...(await commitAudioFuture(memory, actor, {
                  audioId: id,
                  revision,
                  eventIndex: index,
                  observationIndex,
                  scope: row.scope,
                  eventRef: {
                    objectId: receipt.entityId,
                    revision: receipt.revision,
                  },
                  captureIds,
                  sourceTimezone: row.source_timezone,
                  subject: observation.subject,
                  value: observation.value,
                  future: observation.future ?? {
                    intent: "unclear",
                    evidence: event.evidence[0],
                    project: null,
                    responsible: null,
                    recipient: null,
                    deliverable: null,
                    completionCriterion: null,
                    deadline: null,
                    strength: null,
                  },
                })),
              );
              continue;
            }
            const common = {
              subject: observation.subject,
              value: `录音推断（说话人归属未定）：${observation.value}`,
              epistemicKind: "inferred" as const,
              confidence: {
                band: "low" as const,
                reasons: [
                  row.transcript_origin === "user"
                    ? "转录文字经本人修订，模型语义抽取及事实仍未经核验"
                    : "语音转录与模型抽取均未经核对",
                  "说话人身份及其与用户的关系未知",
                  "日期与有效期尚未归一化",
                ],
              },
            };
            const result = await memory.commitMemory(actor, {
              scope: row.scope,
              payload:
                observation.kind === "open_loop"
                  ? {
                      ...common,
                      kind: "future_item",
                      status: "open",
                      dueAt: null,
                    }
                  : {
                      ...common,
                      kind: "assertion",
                      facet: observation.kind,
                      validFrom: null,
                      validUntil: null,
                    },
              sourceRefs: [],
              derivedFrom: [
                { objectId: receipt.entityId, revision: receipt.revision },
              ],
              idempotencyKey: `audio:${id}:v${revision}:observation:${index}:${observationIndex}`,
            });
            memoryIds.push(result.entityId);
          }
        }
        for (const memoryId of memoryIds)
          await tx.query(
            `INSERT INTO pcl_audio_memory_links(dataset_id,owner_id,audio_id,audio_revision,memory_id) VALUES(${activeDatasetSql},$1,$2,$3,$4)`,
            [actor.ownerId, id, revision, memoryId],
          );
        // A bounded batch can still outlive its lease while writing provenance.
        // Recheck at publication so all tentative Memory writes roll back together.
        await this.ownedLease(
          tx,
          actor,
          id,
          token,
          revision,
          execution.workerToken,
          claimed.writeEpoch,
          claimed.datasetId,
        );
        await invalidatePortableCopies(tx, actor.ownerId);
        await tx.query(
          `UPDATE pcl_audio SET status='completed',understanding=$3::jsonb,capture_ids=$4::jsonb,memory_ids=$5::jsonb,lease_token=NULL,lease_expires_at=NULL,error_code=NULL,result_kind=$6 WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [
            actor.ownerId,
            id,
            JSON.stringify(understanding),
            JSON.stringify(captureIds),
            JSON.stringify(memoryIds),
            resultKind,
          ],
        );
        await this.saveVersion(tx, actor, id);
        return job(await this.row(tx, actor, id));
      });
    } catch (error) {
      if (isRouteFence(error)) throw error;
      // Only known codes survive. Provider text, file contents and arbitrary errors never enter the row.
      const code =
        error instanceof DomainError && audioErrorCodes.has(error.code)
          ? error.code
          : committing
            ? "audio_commit_failed"
            : "provider_failure";
      await this.db.transaction(async (tx) => {
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "internal_pcl",
          claimed.writeEpoch,
          claimed.datasetId,
        );
        await lockOwner(tx, actor.ownerId);
        const updated = await tx.query(
          `UPDATE pcl_audio SET status=CASE WHEN $4='audio_budget_paused' THEN 'queued' ELSE 'failed' END,attempts=attempts-CASE WHEN $4='audio_budget_paused' THEN 1 ELSE 0 END,error_code=$4,lease_token=NULL,lease_expires_at=NULL WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND lease_token=$3 AND status='processing' AND lease_expires_at>$5 AND revision=$6 AND ($7::text IS NULL OR EXISTS (SELECT 1 FROM pcl_audio_work q WHERE q.owner_id=$1 AND q.dataset_id=${activeDatasetSql} AND q.audio_id=$2 AND q.revision=$6 AND q.status='running' AND q.run_token=$7 AND q.lease_expires_at>$5)) RETURNING id`,
          [
            actor.ownerId,
            id,
            token,
            code,
            this.now().toISOString(),
            revision,
            execution.workerToken ?? null,
          ],
        );
        if (updated.rows.length) await this.saveVersion(tx, actor, id);
      });
      if (
        error instanceof DomainError &&
        ["audio_not_found", "audio_lease_lost"].includes(error.code)
      )
        throw error;
      // Revalidate before returning, so an old worker cannot return a new worker's result as its own.
      const current = await this.db.transaction(async (tx) => {
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "internal_pcl",
          claimed.writeEpoch,
          claimed.datasetId,
        );
        return this.row(tx, actor, id);
      });
      if (
        current.revision !== revision ||
        current.status !==
          (code === "audio_budget_paused" ? "queued" : "failed") ||
        current.lease_token !== null ||
        current.attempts !==
          claimed.row.attempts + (code === "audio_budget_paused" ? 0 : 1)
      )
        fail(409, "audio_lease_lost");
      return job(current);
    }
  }

  async remove(
    actor: Actor,
    id: string,
    options?: { baseRevision: number },
  ): Promise<void> {
    requireOperation(actor, "manage");
    await this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const row = await this.row(tx, actor, id);
      if (
        options &&
        (!Number.isSafeInteger(options.baseRevision) ||
          options.baseRevision !== row.revision)
      )
        fail(409, "revision_conflict", "录音已有新版本，请重新查看后删除。");
      await invalidatePortableCopies(tx, actor.ownerId);
      await tx.query(
        `DELETE FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
        [actor.ownerId, row.scope],
      );
      await tx.query(
        `DELETE FROM pcl_input_waits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
        [actor.ownerId, row.scope],
      );
      await tx.query(
        `DELETE FROM pcl_outcomes WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
        [actor.ownerId, row.scope],
      );
      await tx.query(
        `DELETE FROM pcl_future_completions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
        [actor.ownerId, row.scope],
      );
      const memory = new MemoryService(tx);
      const linked = await tx.query<{ capture_id: string }>(
        `SELECT capture_id FROM pcl_audio_capture_links WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND audio_id=$2`,
        [actor.ownerId, id],
      );
      for (const captureId of new Set([
        ...row.capture_ids,
        ...linked.rows.map((link) => link.capture_id),
      ])) {
        const exists = await tx.query(
          `SELECT id FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, captureId],
        );
        if (exists.rows.length)
          await memory.deleteCapture(
            actor,
            captureId,
            `audio:${id}:delete:${captureId}`,
          );
      }
      await tx.query(
        `INSERT INTO pcl_tombstones(dataset_id,owner_id,entity_kind,entity_id) VALUES(${activeDatasetSql},$1,'audio',$2),(${activeDatasetSql},$1,'audio_key',$3) ON CONFLICT DO NOTHING`,
        [actor.ownerId, id, row.key_hash],
      );
      await tx.query(
        `DELETE FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, id],
      );
    });
  }
}
