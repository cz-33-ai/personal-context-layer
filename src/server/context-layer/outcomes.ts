import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type {
  ContextReadReference,
  MemoryRef,
} from "../../shared/context-layer";
import type {
  ArtifactOutcomeInput,
  ArtifactReviewInput,
  OutcomeReceipt,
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
import { outcomeView, type OutcomeRow } from "./outcome-store";

const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => Boolean(value.trim()));
const contextRef = z.strictObject({
  contextId: z.uuid(),
  freshnessToken: z.string().regex(/^[\w-]{43}$/),
});
const targetRef = z.strictObject({
  objectId: identifier,
  revision: z.number().int().min(1).max(2147483647),
});
const submitSchema = z.strictObject({
  scope: z.string().min(1).max(160),
  context: contextRef,
  target: targetRef,
  operationId: identifier,
  kind: z.literal("generated_artifact"),
  artifact: z.strictObject({ title: text(200), text: text(20000) }),
  idempotencyKey: identifier,
});
const reviewSchema = z.strictObject({
  scope: z.string().min(1).max(160),
  outcomeId: z.uuid(),
  baseRevision: z.number().int().min(1).max(2),
  context: contextRef,
  decision: z.enum(["accept_artifact", "request_changes"]),
  note: text(4000),
  idempotencyKey: identifier,
});
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success)
    throw new DomainError(400, "成果反馈格式不正确。", "invalid_outcome");
  return parsed.data;
}
const conflict = (message: string) => {
  throw new DomainError(409, message, "outcome_conflict");
};

/** Artifact feedback only: no external execution or business completion authority. */
export class OutcomeService {
  constructor(
    private readonly db: Database,
    private readonly options: { now?: () => Date } = {},
  ) {}
  private async currentContext(
    tx: Database,
    actor: Actor,
    scope: string,
    context: ContextReadReference,
    target: MemoryRef,
  ) {
    const validation = await new ContextService(tx, this.options).validate(
      actor,
      context,
    );
    if (validation.status !== "current")
      conflict("上下文已变化或过期，请重新读取后提交。");
    const saved = await tx.query<{
      scope: string;
      basis_hash: string;
      manifest: { selectedRefs: MemoryRef[]; materialBasisHash: string };
    }>(
      `SELECT scope,basis_hash,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [actor.ownerId, context.contextId],
    );
    const row = saved.rows[0];
    if (
      !row ||
      row.scope !== scope ||
      !row.manifest.selectedRefs.some(
        (ref) =>
          ref.objectId === target.objectId && ref.revision === target.revision,
      )
    )
      conflict("目标不在这次读取的事项中，请重新读取。");
    return row;
  }
  private async journal(
    tx: Database,
    actor: Actor,
    id: string,
    revision: number,
    entry: unknown,
  ) {
    await tx.query(
      `INSERT INTO pcl_outcome_journal(dataset_id,owner_id,outcome_id,revision,entry,created_at) VALUES(${activeDatasetSql},$1,$2,$3,$4::jsonb,$5)`,
      [
        actor.ownerId,
        id,
        revision,
        JSON.stringify(entry),
        (this.options.now?.() ?? new Date()).toISOString(),
      ],
    );
  }
  private async stillInTime(
    tx: Database,
    actor: Actor,
    context: ContextReadReference,
  ) {
    const row = await tx.query<{ expires_at: Date | string }>(
      `SELECT expires_at FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [actor.ownerId, context.contextId],
    );
    if (
      !row.rows[0] ||
      (this.options.now?.() ?? new Date()).getTime() >=
        new Date(row.rows[0].expires_at).getTime()
    )
      conflict("提交期间跨越了有效时间边界，请重新读取。");
  }
  async record(
    actor: Actor,
    input: ArtifactOutcomeInput,
  ): Promise<OutcomeReceipt> {
    requireOperation(actor, "read");
    requireOperation(actor, "propose");
    const request = parse(submitSchema, input);
    const producer = actor.clientId ? `client:${actor.clientId}` : "owner";
    const inputHash = hash(request);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "read");
      await authorizeScope(tx, actor, request.scope, "propose");
      const existing = await tx.query<OutcomeRow>(
        `SELECT * FROM pcl_outcomes WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND producer=$2 AND idempotency_key=$3`,
        [actor.ownerId, producer, request.idempotencyKey],
      );
      if (existing.rows[0]) {
        if (
          existing.rows[0].scope !== request.scope ||
          existing.rows[0].input_hash !== inputHash
        )
          conflict("此幂等键已用于不同成果。");
        return {
          outcomeId: existing.rows[0].id,
          revision: 1,
          status: "recorded",
          duplicate: true,
        };
      }
      const saved = await this.currentContext(
        tx,
        actor,
        request.scope,
        request.context,
        request.target,
      );
      const target = await new MemoryService(tx, this.options).getMemory(
        actor,
        request.target.objectId,
      );
      if (
        target.scope !== request.scope ||
        target.revision !== request.target.revision ||
        !target.dependenciesValid ||
        target.superseded ||
        target.payload.kind !== "future_item" ||
        target.payload.status !== "open" ||
        !target.payload.terms?.completionCriterion
      )
        conflict("事项版本或完成标准不可用，请核对后继续。");
      const context = request.context;
      const data = {
        scope: request.scope,
        target: request.target,
        operationId: request.operationId,
        kind: request.kind,
        artifact: request.artifact,
      };
      const record: OutcomeRow["data"] = {
        ...data,
        contextId: context.contextId,
        basisHash: saved.basis_hash,
        materialBasisHash: saved.manifest.materialBasisHash,
        completionCriterion:
          target.payload.kind === "future_item"
            ? target.payload.terms!.completionCriterion!
            : "",
        attribution: actor.clientId ? "agent_generated" : "owner_generated",
      };
      const id = randomUUID();
      await tx.query(
        `INSERT INTO pcl_outcomes(dataset_id,owner_id,id,scope,producer,idempotency_key,input_hash,data,created_at) VALUES(${activeDatasetSql},$1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
        [
          actor.ownerId,
          id,
          request.scope,
          producer,
          request.idempotencyKey,
          inputHash,
          JSON.stringify(record),
          (this.options.now?.() ?? new Date()).toISOString(),
        ],
      );
      await this.journal(tx, actor, id, 1, {
        kind: "generated_artifact",
        attribution: record.attribution,
        contextId: context.contextId,
        target: request.target,
      });
      await this.stillInTime(tx, actor, context);
      return {
        outcomeId: id,
        revision: 1,
        status: "recorded",
        duplicate: false,
      };
    });
  }
  async review(
    actor: Actor,
    input: ArtifactReviewInput,
  ): Promise<OutcomeReceipt> {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    const request = parse(reviewSchema, input);
    const inputHash = hash(request);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const rows = await tx.query<OutcomeRow>(
        `SELECT * FROM pcl_outcomes WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
        [actor.ownerId, request.scope, request.outcomeId],
      );
      const row = rows.rows[0];
      if (!row) throw new DomainError(404, "找不到成果。", "outcome_not_found");
      const reused = await tx.query<{ id: string }>(
        `SELECT id FROM pcl_outcomes WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND review_key=$2`,
        [actor.ownerId, request.idempotencyKey],
      );
      if (reused.rows[0]) {
        if (reused.rows[0].id !== row.id || row.review_hash !== inputHash)
          conflict("此幂等键已用于不同核对。");
        return {
          outcomeId: row.id,
          revision: 2,
          status: "reviewed",
          duplicate: true,
        };
      }
      if (row.revision !== request.baseRevision || row.review)
        conflict("成果已经核对过，请读取最新结果。");
      const saved = await this.currentContext(
        tx,
        actor,
        request.scope,
        request.context,
        row.data.target,
      );
      if (
        (
          await outcomeView(
            tx,
            actor,
            row,
            saved.manifest.materialBasisHash,
            this.options.now?.() ?? new Date(),
          )
        ).validity !== "current"
      )
        conflict("事项已变化，旧成果需要重新准备。");
      const review = {
        decision: request.decision,
        note: request.note,
        contextId: request.context.contextId,
      };
      await tx.query(
        `UPDATE pcl_outcomes SET revision=2,review_key=$4,review_hash=$5,review=$6::jsonb WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
        [
          actor.ownerId,
          request.scope,
          row.id,
          request.idempotencyKey,
          inputHash,
          JSON.stringify(review),
        ],
      );
      await this.journal(tx, actor, row.id, 2, {
        ...review,
        attribution: "owner_review",
        completionEffect: "none",
      });
      await this.stillInTime(tx, actor, request.context);
      return {
        outcomeId: row.id,
        revision: 2,
        status: "reviewed",
        duplicate: false,
      };
    });
  }
}
