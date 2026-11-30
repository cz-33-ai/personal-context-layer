import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { MemoryRef } from "../../shared/context-layer";
import {
  reportedCompletionText,
  type CompletionReceipt,
  type ReportedCompletionInput,
} from "../../shared/outcome";
import type { Database } from "../database";
import { DomainError } from "../core";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  lockOwner,
  requireOperation,
} from "./common";
import { ContextService } from "./context";
import { MemoryService } from "./memory";

const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const nonempty = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => Boolean(value.trim()));
const schema = z.strictObject({
  assessment: z.literal("criterion_fulfilled"),
  scope: nonempty(160),
  context: z.strictObject({
    contextId: z.uuid(),
    freshnessToken: z.string().regex(/^[\w-]{43}$/),
  }),
  target: z.strictObject({
    objectId: identifier,
    revision: z.number().int().min(1).max(2147483647),
  }),
  criterion: nonempty(4000),
  statement: nonempty(4000),
  operationId: identifier,
  idempotencyKey: identifier,
});
const conflict = (): never => {
  throw new DomainError(
    409,
    "事项、上下文或结果依据已变化，请核对后重新读取。",
    "completion_conflict",
  );
};
const ref = (r: { entityId: string; revision: number }): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});

/** A trusted owner reports completion. This is not a verified tool receipt. */
export class CompletionService {
  constructor(
    private readonly db: Database,
    private readonly options: { now?: () => Date } = {},
  ) {}
  async report(
    actor: Actor,
    input: ReportedCompletionInput,
  ): Promise<CompletionReceipt> {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    const parsed = schema.safeParse(input);
    if (!parsed.success)
      throw new DomainError(400, "完成报告格式不正确。", "invalid_completion");
    const request = parsed.data;
    const inputHash = hash(request);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      await authorizeScope(tx, actor, request.scope, "read");
      const existing = await tx.query<{
        scope: string;
        input_hash: string;
        receipt: CompletionReceipt;
      }>(
        `SELECT scope,input_hash,receipt FROM pcl_future_completions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND idempotency_key=$2`,
        [actor.ownerId, request.idempotencyKey],
      );
      if (existing.rows[0]) {
        if (
          existing.rows[0].scope !== request.scope ||
          existing.rows[0].input_hash !== inputHash
        )
          throw new DomainError(
            409,
            "此幂等键已用于不同完成报告。",
            "idempotency_conflict",
          );
        return { ...existing.rows[0].receipt, duplicate: true };
      }
      const validation = await new ContextService(tx, this.options).validate(
        actor,
        request.context,
      );
      if (validation.status !== "current") conflict();
      const reads = await tx.query<{
        scope: string;
        expires_at: Date | string;
        manifest: { selectedRefs: MemoryRef[] };
      }>(
        `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, request.context.contextId],
      );
      const read = reads.rows[0];
      if (
        !read ||
        read.scope !== request.scope ||
        !read.manifest.selectedRefs.some(
          (r) =>
            r.objectId === request.target.objectId &&
            r.revision === request.target.revision,
        )
      )
        conflict();
      const memory = new MemoryService(tx);
      const now = (this.options.now?.() ?? new Date()).toISOString();
      const prefix = `completion:${hash([actor.ownerId, request.idempotencyKey])}`;
      const text = reportedCompletionText(
        request.target,
        request.criterion,
        request.statement,
      );
      const capture = await memory.ingestCapture(actor, {
        scope: request.scope,
        streamId: prefix,
        sequence: 0,
        text,
        occurredAt: now,
        speaker: "user",
        idempotencyKey: `${prefix}:capture`,
      });
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人报告事项完成",
          text,
          occurredAt: now,
          attribution: "user",
        },
        sourceRefs: [
          {
            captureId: capture.entityId,
            revision: capture.revision,
            quote: text,
          },
        ],
        derivedFrom: [],
        idempotencyKey: `${prefix}:event`,
      });
      const result = await memory.completeReportedFuture(actor, {
        assessment: request.assessment,
        scope: request.scope,
        target: request.target,
        criterion: request.criterion,
        statement: request.statement,
        resultEvent: ref(event),
        operationId: request.operationId,
        idempotencyKey: `${prefix}:future`,
      });
      const receipt: CompletionReceipt = {
        closureId: randomUUID(),
        status: "closed",
        target: request.target,
        result: ref(result),
        evidenceKind: "user_report",
        independentVerification: false,
        duplicate: false,
      };
      await tx.query(
        `INSERT INTO pcl_future_completions(dataset_id,owner_id,id,scope,idempotency_key,input_hash,receipt,created_at) VALUES(${activeDatasetSql},$1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [
          actor.ownerId,
          receipt.closureId,
          request.scope,
          request.idempotencyKey,
          inputHash,
          JSON.stringify(receipt),
          now,
        ],
      );
      if (
        (this.options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        conflict();
      return receipt;
    });
  }
}
