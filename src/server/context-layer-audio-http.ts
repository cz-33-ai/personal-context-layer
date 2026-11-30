import { z } from "zod";
import type { Actor } from "../shared/types";
import type { AudioProvider } from "../shared/audio";
import type {
  NativeAudioHistory,
  NativeAudioList,
} from "../shared/native-audio";
import { nativeAudioLimits } from "../shared/native-audio";
import type { Database } from "./database";
import { DomainError } from "./core";
import { getSessionActor, assertVerifiedActor, consumeRateLimit } from "./auth";
import { requireOwnerRoute } from "./owner-routing";
import { activeDatasetSql, authorizeScope } from "./context-layer/common";
import { requireWorkspaceOwner } from "./context-layer/workspace";
import { AudioService } from "./context-layer/audio";
import { AudioWorker } from "./context-layer/audio-worker";
import { validateAudioInput } from "./context-layer/audio-provider";
const epoch = z.number().int().min(1).max(2147483646);
const revision = z.number().int().min(1).max(2147483646);
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const scope = z.string().min(1).max(160);
const uploadQuery = z.strictObject({
  scope,
  filename: z.string().min(1).max(200),
  occurredAt: z.iso.datetime({ offset: true }).max(40).optional(),
  sourceTimezone: z.string().min(1).max(100).optional(),
});
const deleteInput = z.strictObject({
  writeEpoch: epoch,
  baseRevision: revision,
});
const editInput = deleteInput.extend({
  idempotencyKey: identifier,
  segments: z.array(z.unknown()).max(1000),
});
// Management endpoints cannot invoke providers. All processing belongs to the configured worker.
const inertProvider: AudioProvider = {
  understandingModel: "http-no-provider",
  async transcribe() {
    throw new Error("HTTP cannot transcribe");
  },
  async understand() {
    throw new Error("HTTP cannot understand");
  },
};
const json = (data: unknown) =>
  Response.json(data, { headers: { "Cache-Control": "no-store" } });
function query(request: Request) {
  const params = new URL(request.url).searchParams;
  if ([...params.keys()].some((key) => params.getAll(key).length !== 1))
    throw new DomainError(400, "条件不能重复。", "invalid_query");
  return Object.fromEntries(params);
}
async function binary(request: Request) {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/octet-stream"
  )
    throw new DomainError(415, "请上传原始音频文件。", "invalid_audio_type");
  const length = request.headers.get("content-length");
  if (
    length !== null &&
    (!/^[0-9]+$/.test(length) ||
      Number(length) > nativeAudioLimits.fileBytes ||
      Number(length) === 0)
  ) {
    await request.body?.cancel();
    throw new DomainError(
      413,
      "录音须非空且小于 25 MB。",
      "audio_upload_limit",
    );
  }
  const reader = request.body?.getReader();
  if (!reader) throw new DomainError(400, "请选择录音文件。", "invalid_audio");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > nativeAudioLimits.fileBytes) {
        await reader.cancel();
        throw new DomainError(413, "录音须小于 25 MB。", "audio_upload_limit");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size || (length !== null && Number(length) !== size))
    throw new DomainError(400, "录音接收不完整，请重新上传。", "invalid_audio");
  return Buffer.concat(chunks, size);
}
export async function handleNativeAudio(
  request: Request,
  path: string,
  db: Database,
  actor: Actor,
  readBody: () => Promise<Record<string, unknown>>,
): Promise<Response> {
  requireWorkspaceOwner(actor);
  async function guard(tx: Database, writeEpoch?: number) {
    await requireOwnerRoute(tx, actor.ownerId, "pcl", writeEpoch);
    const current = await getSessionActor(tx, request);
    if (!current || current.ownerId !== actor.ownerId)
      throw new DomainError(401, "登录已失效，请重新登录。", "unauthenticated");
    requireWorkspaceOwner(current);
    await assertVerifiedActor(tx, current);
  }
  const params = query(request);
  if (path === "/v2/audio" && request.method === "POST") {
    const metadata = uploadQuery.parse(params);
    const rawEpoch = request.headers.get("x-workspace-epoch");
    if (!rawEpoch || !/^[0-9]+$/.test(rawEpoch))
      throw new DomainError(
        400,
        "请重新读取工作台后上传。",
        "invalid_audio_request",
      );
    const writeEpoch = epoch.parse(Number(rawEpoch));
    const key = identifier.parse(request.headers.get("idempotency-key"));
    // Validate metadata before reading the body, without misclassifying synthetic bytes as a transcription.
    try {
      validateAudioInput({
        bytes: new Uint8Array([0]),
        filename: metadata.filename,
      });
    } catch {
      throw new DomainError(
        400,
        "请选择受支持的音频文件，文件名不能包含路径。",
        "invalid_audio",
      );
    }
    await consumeRateLimit(db, `native-audio:${actor.ownerId}`, 5, 60);
    await db.transaction(async (tx) => {
      await guard(tx, writeEpoch);
      await authorizeScope(tx, actor, metadata.scope);
    });
    const bytes = await binary(request);
    return db.transaction(async (tx) => {
      await guard(tx, writeEpoch);
      return json(
        await new AudioService(tx, inertProvider).ingest(actor, {
          ...metadata,
          bytes,
          occurredAt: metadata.occurredAt ?? null,
          sourceTimezone: metadata.sourceTimezone ?? null,
          idempotencyKey: key,
        }),
      );
    });
  }
  const match = path.match(
    /^\/v2\/audio\/([0-9a-f-]{36})(?:\/(media|history|transcript))?$/,
  );
  if (match) z.uuid().parse(match[1]);
  if (request.method === "GET")
    return db.transaction(async (tx) => {
      await guard(tx);
      const service = new AudioService(tx, inertProvider),
        worker = new AudioWorker(tx, inertProvider);
      if (path === "/v2/audio") {
        const input = z
          .strictObject({ scope, after: z.uuid().optional() })
          .parse(params);
        await authorizeScope(tx, actor, input.scope);
        const rows = await tx.query<{ id: string }>(
          `SELECT id FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND ($3::text IS NULL OR id>$3) ORDER BY id LIMIT 21`,
          [actor.ownerId, input.scope, input.after ?? null],
        );
        const storage = await tx.query<{ bytes: string; count: string }>(
          `SELECT COALESCE(SUM(octet_length(bytes)),0)::text AS bytes,COUNT(*)::text AS count FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
          [actor.ownerId],
        );
        const records: NativeAudioList["records"] = [];
        for (const row of rows.rows.slice(0, 20)) {
          const a = await service.get(actor, row.id);
          records.push({
            id: a.id,
            revision: a.revision,
            scope: a.scope,
            filename: a.filename,
            occurredAt: a.occurredAt,
            sourceTimezone: a.sourceTimezone,
            status: a.status,
            processingResult: a.processingResult,
            progress: await worker.getProgress(actor, a.id),
          });
        }
        return json({
          records,
          nextAfter: rows.rows.length > 20 ? records.at(-1)!.id : null,
          usedBytes: Number(storage.rows[0].bytes),
          count: Number(storage.rows[0].count),
          processingConfigured:
            process.env.CONTEXT_LAYER_AUDIO_ENABLED === "true" &&
            Boolean(process.env.OPENAI_API_KEY?.trim()),
        } satisfies NativeAudioList);
      }
      if (match) {
        const id = match[1],
          kind = match[2];
        const a = await service.get(actor, id);
        if (kind === "media") {
          const input = z
            .strictObject({ revision: z.coerce.number().int().min(1) })
            .parse(params);
          if (input.revision !== a.revision)
            throw new DomainError(
              409,
              "原音版本已变，请重新查看。",
              "revision_conflict",
            );
          const row = await tx.query<{ bytes: Uint8Array }>(
            `SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
            [actor.ownerId, id],
          );
          const bytes = new Uint8Array(row.rows[0].bytes);
          return new Response(bytes, {
            headers: {
              "Content-Type": validateAudioInput({
                bytes,
                filename: a.filename,
              }).mimeType,
              "Content-Length": String(bytes.length),
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
            },
          });
        }
        if (kind === "history") {
          const input = z
            .strictObject({ before: z.coerce.number().int().min(1).optional() })
            .parse(params);
          const rows = await tx.query<{
            revision: number;
            transcript_origin: NativeAudioHistory["transcriptOrigin"];
            status: NativeAudioHistory["status"];
            recorded_at: string | Date;
            result_kind: NativeAudioHistory["processingResult"];
          }>(
            `SELECT revision,transcript_origin,status,recorded_at,result_kind FROM pcl_audio_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND audio_id=$2 AND ($3::integer IS NULL OR revision<$3) ORDER BY revision DESC LIMIT 11`,
            [actor.ownerId, id, input.before ?? null],
          );
          return json({
            records: rows.rows.slice(0, 10).map((r) => ({
              revision: r.revision,
              transcriptOrigin: r.transcript_origin,
              status: r.status,
              recordedAt: new Date(r.recorded_at).toISOString(),
              processingResult: r.result_kind,
            })),
            nextBefore: rows.rows.length > 10 ? rows.rows[9].revision : null,
          });
        }
        if (!kind) {
          z.strictObject({}).parse(params);
          return json({
            audio: a,
            progress: await worker.getProgress(actor, id),
          });
        }
      }
      throw new DomainError(404, "找不到此录音操作。", "not_found");
    });
  if (
    match &&
    ((request.method === "PATCH" && match[2] === "transcript") ||
      (request.method === "DELETE" && !match[2]))
  ) {
    z.strictObject({}).parse(params);
    const input = (request.method === "PATCH" ? editInput : deleteInput).parse(
      await readBody(),
    );
    return db.transaction(async (tx) => {
      await guard(tx, input.writeEpoch);
      const service = new AudioService(tx, inertProvider);
      if (request.method === "DELETE") {
        await service.remove(actor, match[1], {
          baseRevision: input.baseRevision,
        });
        return json({ ok: true });
      }
      const edit = input as z.infer<typeof editInput>;
      return json(
        await service.reviseTranscript(actor, match[1], {
          baseRevision: edit.baseRevision,
          idempotencyKey: edit.idempotencyKey,
          segments: edit.segments as Parameters<
            AudioService["reviseTranscript"]
          >[2]["segments"],
        }),
      );
    });
  }
  throw new DomainError(404, "找不到此录音操作。", "not_found");
}
