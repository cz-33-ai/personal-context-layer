import type { AmendedSupportData } from "./acceptance-amendment-support-record";
import type { AcceptanceSupportData } from "./acceptance-supports";
import {
  futureTaskRequirementsSchema,
  missingTaskFields,
  unassessedTask,
  boundTaskAssessment,
} from "./task-requirements";
import type { TaskAssessment } from "../../shared/task-requirements";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type {
  CaptureRecord,
  ContextPreparationRequest,
  ContextPreparationResult,
  ContextReadReference,
  ContextValidation,
  EvidenceRef,
  MemoryPayload,
  MemoryRef,
  InputWaitReference,
  PublishedContext,
  StateSnapshot,
} from "../../shared/context-layer";
import type { Database } from "../database";
import { DomainError } from "../core";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  lockOwner,
  requireOperation,
  requireScope,
} from "./common";
import { MemoryService } from "./memory";
import { StateService } from "./state";
import { outcomeView, type OutcomeRow } from "./outcome-store";
import {
  InputWaitService,
  inputWaitReferenceSchema,
  bindInputWait,
  type InputWaitBinding,
} from "./input-wait";
import { fixedOffsetMinutes } from "./temporal";

const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const reference = z.strictObject({
  objectId: identifier,
  revision: z.number().int().min(1).max(2_147_483_647),
});
const requestSchema = z.strictObject({
  task: z
    .string()
    .min(1)
    .max(20000)
    .refine((value) => Boolean(value.trim())),
  scope: z.string().min(1).max(160),
  budget: z.number().int().min(1).max(100000).optional(),
  requiredFuture: futureTaskRequirementsSchema.optional(),
  requiredMemory: reference.optional(),
  requiredInputs: inputWaitReferenceSchema.optional(),
});
const readSchema = z.strictObject({
  contextId: z.uuid(),
  freshnessToken: z.string().regex(/^[\w-]{43}$/),
});
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new DomainError(400, "上下文请求格式不正确。", "invalid_context");
  return result.data;
}
interface ObjectRow {
  id: string;
  revision: number;
  payload: MemoryPayload;
  source_refs: EvidenceRef[];
  source_evidence: import("../../shared/context-layer").SourceEvidenceRef[];
  derived_from: MemoryRef[];
  superseded: boolean;
}
interface CaptureRow {
  id: string;
  revision: number;
  data: CaptureRecord["data"];
}
interface AudioRow {
  id: string;
  revision: number;
  status: string;
  source_timezone: string | null;
  result_kind: string | null;
}
interface ScopeRead {
  supports: { id: string; data: AcceptanceSupportData | AmendedSupportData }[];
  amendmentMaterials: { table: string; id: string; digest: string }[];
  objects: ObjectRow[];
  captures: CaptureRow[];
  audio: AudioRow[];
  outcomes: OutcomeRow[];
  complete: boolean;
}
type BoundContextRequest = Omit<ContextPreparationRequest, "requiredInputs"> & {
  requiredInputs?: InputWaitBinding;
};
interface SavedRead {
  scope: string;
  request: BoundContextRequest;
  basis_hash: string;
  expires_at: Date | string;
  manifest: { taskAssessment?: TaskAssessment };
}
const semanticState = (state: StateSnapshot) => ({
  entries: state.entries,
  omittedCount: state.omittedCount,
  unknowns: state.unknowns,
  projectorVersion: state.projectorVersion,
  ...(state.identity ? { identity: state.identity } : {}),
});
function measure(context: PublishedContext): PublishedContext {
  for (let i = 0; i < 4; i++) {
    const length = Array.from(JSON.stringify(context)).length;
    if (length === context.approximateTokens) break;
    context.approximateTokens = length;
  }
  return context;
}

/** Internal publication boundary. Public adapters must supply a newly authenticated Actor. */
export class ContextService {
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly window: number;
  constructor(
    private readonly db: Database,
    options: { now?: () => Date; ttlMs?: number; window?: number } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.ttlMs ?? 300000;
    this.window = options.window ?? 1000;
    if (
      !Number.isInteger(this.ttlMs) ||
      this.ttlMs < 1 ||
      this.ttlMs > 3600000 ||
      !Number.isInteger(this.window) ||
      this.window < 1 ||
      this.window > 1000
    )
      throw new Error("Invalid Context publication limits");
  }

  private async scopeRead(
    tx: Database,
    actor: Actor,
    scope: string,
  ): Promise<ScopeRead> {
    const params = [actor.ownerId, scope, this.window + 1];
    const objects = await tx.query<ObjectRow>(
      `SELECT id,revision,payload,source_refs,source_evidence,derived_from,superseded FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT $3`,
      params,
    );
    const captures = await tx.query<CaptureRow>(
      `SELECT id,revision,data FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT $3`,
      params,
    );
    const audio = await tx.query<AudioRow>(
      `SELECT id,revision,status,source_timezone,result_kind FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT $3`,
      params,
    );
    const outcomes = await tx.query<OutcomeRow>(
      `SELECT id,scope,revision,data,review FROM pcl_outcomes WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT $3`,
      [actor.ownerId, scope, Math.min(this.window, 100) + 1],
    );
    const supports = await tx.query<{
      id: string;
      data: AcceptanceSupportData;
    }>(
      `SELECT id,data FROM pcl_acceptance_supports WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND status='registered' ORDER BY id LIMIT $3`,
      params,
    );
    const amendedSupports = await tx.query<{
      id: string;
      data: AmendedSupportData;
    }>(
      `SELECT id,data FROM pcl_amended_acceptance_supports WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND status='registered' ORDER BY id LIMIT $3`,
      params,
    );
    const amendmentMaterials: ScopeRead["amendmentMaterials"] = [];
    let amendmentsComplete = true;
    for (const table of [
      "pcl_acceptance_amendment_sources",
      "pcl_acceptance_amendment_effects",
    ]) {
      const result = await tx.query<{ id: string }>(
        `SELECT * FROM ${table} WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ${table === "pcl_acceptance_amendment_sources" ? "AND id IN (SELECT source_id FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND dataset_id=" + activeDatasetSql + " AND scope=$2)" : ""} ORDER BY id LIMIT 129`,
        [actor.ownerId, scope],
      );
      if (result.rows.length > 128) amendmentsComplete = false;
      amendmentMaterials.push(
        ...result.rows
          .slice(0, 128)
          .map((row) => ({ table, id: row.id, digest: hash(row) })),
      );
    }
    return {
      supports: [...supports.rows, ...amendedSupports.rows].slice(
        0,
        this.window,
      ),
      amendmentMaterials,
      outcomes: outcomes.rows.slice(0, Math.min(this.window, 100)),
      objects: objects.rows.slice(0, this.window),
      captures: captures.rows.slice(0, this.window),
      audio: audio.rows.slice(0, this.window),
      complete:
        amendmentsComplete &&
        outcomes.rows.length <= Math.min(this.window, 100) &&
        supports.rows.length + amendedSupports.rows.length <= this.window &&
        [objects, captures, audio, supports, amendedSupports].every(
          (result) => result.rows.length <= this.window,
        ),
    };
  }

  private expiresAt(read: ScopeRead, now: Date): Date {
    let expiry = now.getTime() + this.ttlMs;
    const boundary = (instant: number) => {
      if (Number.isFinite(instant) && instant > now.getTime())
        expiry = Math.min(expiry, instant);
    };
    for (const support of read.supports)
      boundary(Date.parse(support.data.validUntil));
    for (const row of read.objects) {
      if (row.superseded) continue;
      for (const evidence of row.source_evidence ?? [])
        boundary(Date.parse(evidence.validUntil));
      if (row.payload.kind === "assertion") {
        if (row.payload.validFrom) boundary(Date.parse(row.payload.validFrom));
        if (row.payload.validUntil)
          boundary(Date.parse(row.payload.validUntil));
      }
      if (row.payload.kind === "future_item" && row.payload.status === "open") {
        const time = row.payload.terms?.time;
        if (time?.instant || row.payload.dueAt)
          boundary(Date.parse(time?.instant ?? row.payload.dueAt!) + 1);
        if (
          time?.status === "resolved" &&
          time.precision === "date" &&
          time.localDate
        ) {
          const offset = fixedOffsetMinutes(time.timezone);
          if (offset !== null)
            boundary(
              Date.parse(`${time.localDate}T00:00:00Z`) +
                86400000 -
                offset * 60000,
            );
        }
      }
    }
    return new Date(expiry);
  }

  private async saved(
    tx: Database,
    actor: Actor,
    input: ContextReadReference,
  ): Promise<SavedRead> {
    const result = await tx.query<SavedRead>(
      `SELECT scope,request,basis_hash,expires_at,manifest FROM pcl_context_reads
       WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND token_hash=$3`,
      [actor.ownerId, input.contextId, hash(input.freshnessToken)],
    );
    const row = result.rows[0];
    if (!row)
      throw new DomainError(
        404,
        "上下文读取凭据不存在或已清除，请重新读取。",
        "context_not_found",
      );
    await authorizeScope(tx, actor, row.scope);
    return row;
  }

  private async assessTask(
    tx: Database,
    actor: Actor,
    request: BoundContextRequest,
    read: ScopeRead,
  ): Promise<TaskAssessment> {
    if (!request.requiredFuture) return unassessedTask();
    const checks: TaskAssessment["checks"] = [];
    for (const requirement of request.requiredFuture) {
      const row = read.complete
        ? read.objects.find(
            (r) =>
              r.id === requirement.target.objectId &&
              r.revision === requirement.target.revision &&
              !r.superseded,
          )
        : undefined;
      const missing: TaskAssessment["checks"][number]["missing"] = row
        ? missingTaskFields(
            await new MemoryService(tx, { now: () => this.now() }).getMemory(
              actor,
              row.id,
            ),
            requirement.fields,
          )
        : [{ field: "target", reason: "target_unavailable" }];
      checks.push({ ...requirement, missing });
    }
    return boundTaskAssessment(
      {
        policyVersion: "explicit-future-fields-1",
        status: "meets_declared_requirements",
        permission: "none",
        blockers: [],
        checks,
      },
      read.complete,
      true,
    );
  }

  private async prepareInTransaction(
    tx: Database,
    actor: Actor,
    request: BoundContextRequest,
  ): Promise<ContextPreparationResult> {
    const head = await lockOwner(tx, actor.ownerId);
    await authorizeScope(tx, actor, request.scope);
    const inputWait = request.requiredInputs
      ? await new InputWaitService(tx, { now: this.now }).inspectBound(
          actor,
          request.requiredInputs,
          request.scope,
        )
      : null;
    if (inputWait && inputWait.status !== "ready")
      return {
        status: inputWait.status,
        reason: "required_inputs_not_ready",
        inputWait,
      };
    if (request.requiredMemory) {
      const current = await tx.query<{ revision: number }>(
        `SELECT revision FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND id=$3`,
        [actor.ownerId, request.scope, request.requiredMemory.objectId],
      );
      if (!current.rows[0])
        throw new DomainError(
          404,
          "所需提交引用不可用。",
          "memory_reference_unavailable",
        );
      if (current.rows[0].revision < request.requiredMemory.revision)
        return { status: "processing", reason: "required_memory_not_reached" };
    }
    const now = this.now();
    const read = await this.scopeRead(tx, actor, request.scope);
    const taskAssessment = await this.assessTask(tx, actor, request, read);
    const expires = this.expiresAt(read, now);
    if (inputWait)
      expires.setTime(
        Math.min(expires.getTime(), new Date(inputWait.expiresAt).getTime()),
      );
    const budget = request.budget ?? 1800;
    const base: PublishedContext = {
      taskAssessment,
      contextId: randomUUID(),
      freshnessToken: randomBytes(32).toString("base64url"),
      scope: request.scope,
      asOf: now.toISOString(),
      expiresAt: expires.toISOString(),
      coverage: "partial",
      freshness: "current",
      selectionPolicy: "whole_scope_conservative",
      coverageBasis: "scope_material_only",
      outcomes: [],
      closedItems: [],
      queryComplete: read.complete,
      content: "",
      selectedRefs: [],
      unknowns: [],
      budgetBasis: "unicode-json-1",
      approximateTokens: 0,
      ...(inputWait ? { inputBoundary: inputWait.boundary } : {}),
    };
    let context = base;
    let projection: ReturnType<typeof semanticState> | null = null;
    let materialBasisHash: string | null = null;
    if (read.complete) {
      const state = new StateService(tx, { now: () => now });
      projection = semanticState(await state.getState(actor, request.scope));
      materialBasisHash = hash({
        policy: "outcome-material-1",
        writeEpoch: head.writeEpoch,
        datasetId: head.datasetId,
        scope: request.scope,
        supports: read.supports,
        amendmentMaterials: read.amendmentMaterials,
        objects: read.objects,
        captures: read.captures,
        audio: read.audio,
        projection,
      });
      const closedItems: PublishedContext["closedItems"] = [];
      for (const row of read.objects) {
        if (
          row.superseded ||
          row.payload.kind !== "future_item" ||
          row.payload.status !== "done" ||
          !row.payload.completion
        )
          continue;
        const current = await new MemoryService(tx, {
          now: () => this.now(),
        }).getMemory(actor, row.id);
        if (!current.dependenciesValid) continue;
        closedItems.push({
          ref: { objectId: row.id, revision: row.revision },
          subject: row.payload.subject,
          criterion: row.payload.completion.criterion,
          evidenceKind: "user_report",
          resultEvent: row.payload.completion.resultEvent,
          independentVerification: false,
        });
      }
      const outcomes = [];
      for (const row of read.outcomes)
        outcomes.push(
          await outcomeView(tx, actor, row, materialBasisHash, now),
        );
      let requiredBudgetEstimate: number | undefined;
      let internalBudget = budget;
      for (let attempt = 0; attempt < 3; attempt++) {
        const pack = await state.getContext(actor, {
          task: request.task,
          scope: request.scope,
          budget: internalBudget,
        });
        if (pack.budgetRequirement) {
          // Include the full publication envelope; this intentionally overestimates duplicated internal metadata.
          requiredBudgetEstimate =
            pack.budgetRequirement.estimatedMinimum +
            Array.from(JSON.stringify({ ...base, outcomes, closedItems }))
              .length +
            80;
        }
        context = measure({
          ...base,
          coverage:
            pack.coverage === "ready" && taskAssessment.status === "blocked"
              ? "partial"
              : pack.coverage,
          taskAssessment: boundTaskAssessment(
            taskAssessment,
            true,
            pack.coverage !== "insufficient_budget" &&
              taskAssessment.checks.every(
                (c) =>
                  c.missing.some((m) => m.field === "target") ||
                  pack.selectedRefs.some(
                    (r) =>
                      r.objectId === c.target.objectId &&
                      r.revision === c.target.revision,
                  ),
              ),
          ),
          outcomes,
          closedItems,
          selectedRefs: pack.selectedRefs,
          ...(pack.identity ? { identity: pack.identity } : {}),
          unknowns: [
            ...pack.unknowns,
            ...(taskAssessment.status === "blocked"
              ? [
                  "本任务明确要求的事项条件尚未满足；请查看任务条件缺项，不得据材料覆盖推断执行资格。",
                ]
              : []),
          ],
          // The old internal contract retains progress counters; publication must not expose them.
          content: pack.content
            .split("\n")
            .filter((line) => !line.startsWith("Memory sequence："))
            .join("\n"),
        });
        if (
          context.approximateTokens <= budget ||
          pack.coverage === "insufficient_budget"
        )
          break;
        internalBudget = Math.max(
          1,
          internalBudget - (context.approximateTokens - budget) - 40,
        );
      }
      if (
        context.approximateTokens > budget ||
        context.coverage === "insufficient_budget"
      ) {
        requiredBudgetEstimate ??= context.approximateTokens;
        context = measure({
          ...base,
          coverage: "insufficient_budget",
          taskAssessment: boundTaskAssessment(
            taskAssessment,
            read.complete,
            false,
          ),
          ...(requiredBudgetEstimate
            ? {
                budgetRequirement: {
                  requested: budget,
                  estimatedMinimum: Math.max(
                    budget + 1,
                    requiredBudgetEstimate,
                  ),
                  basis: "unicode-json-1" as const,
                },
              }
            : {}),
          unknowns: [
            "预算不足，无法完整返回必要条件；请按所需估算增加预算后明确重读，超出客户端上限时缩小范围。",
          ],
        });
      }
    } else {
      context = measure({
        ...base,
        taskAssessment: boundTaskAssessment(taskAssessment, false, false),
        unknowns: [
          "范围查询超过受控窗口，尚未取得完整必要集合；此包没有可用正文。",
        ],
      });
      if (context.approximateTokens > budget)
        context = measure({
          ...base,
          coverage: "insufficient_budget",
          taskAssessment: boundTaskAssessment(
            taskAssessment,
            read.complete,
            false,
          ),
          unknowns: ["预算不足，且范围查询尚不完整。"],
        });
    }
    const basis = hash({
      policy: "scope-publication-1",
      ...(request.requiredFuture
        ? { requiredFuture: request.requiredFuture }
        : {}),
      writeEpoch: head.writeEpoch,
      datasetId: head.datasetId,
      read,
      projection,
    });
    const manifest = {
      policy: "scope-publication-1",
      taskAssessment: context.taskAssessment,
      scope: request.scope,
      queryComplete: read.complete,
      materialBasisHash,
      memoryRefs: read.objects.map((row) => ({
        objectId: row.id,
        revision: row.revision,
      })),
      captureRefs: read.captures.map((row) => ({
        captureId: row.id,
        revision: row.revision,
      })),
      audioRefs: read.audio.map((row) => ({
        audioId: row.id,
        revision: row.revision,
        status: row.status,
      })),
      selectedRefs: context.selectedRefs,
      outcomeRefs: read.outcomes.map((row) => ({
        outcomeId: row.id,
        revision: row.revision,
      })),
      projectionHash: hash(projection),
      budgetBasis: "unicode-json-1",
    };
    // Bounded opportunistic cleanup. Expired metadata may be retained until the next prepare.
    await tx.query(
      `DELETE FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id IN
      (SELECT id FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND expires_at<=$2 ORDER BY expires_at,id LIMIT 100)`,
      [actor.ownerId, now.toISOString()],
    );
    await tx.query(
      `INSERT INTO pcl_context_reads(dataset_id,owner_id,id,scope,token_hash,request,manifest,basis_hash,created_at,expires_at)
      VALUES(${activeDatasetSql},$1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9)`,
      [
        actor.ownerId,
        context.contextId,
        request.scope,
        hash(context.freshnessToken),
        JSON.stringify(request),
        JSON.stringify(manifest),
        basis,
        now.toISOString(),
        expires.toISOString(),
      ],
    );
    if (this.now().getTime() >= expires.getTime())
      throw new DomainError(
        409,
        "组装期间跨越了有效时间边界，请重新读取。",
        "context_expired_during_prepare",
      );
    return { status: "prepared", context };
  }

  async prepare(
    actor: Actor,
    input: ContextPreparationRequest,
  ): Promise<ContextPreparationResult> {
    requireOperation(actor, "read");
    const request = parse(requestSchema, input);
    requireScope(actor, request.scope);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      return this.prepareInTransaction(tx, actor, {
        ...request,
        requiredInputs: request.requiredInputs
          ? bindInputWait(request.requiredInputs)
          : undefined,
      });
    });
  }

  async validate(
    actor: Actor,
    input: ContextReadReference,
  ): Promise<ContextValidation> {
    requireOperation(actor, "read");
    const parsed = parse(readSchema, input);
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      const saved = await this.saved(tx, actor, parsed);
      const now = this.now();
      if (now.getTime() >= new Date(saved.expires_at).getTime())
        return { status: "expired" };
      if (saved.request.requiredInputs) {
        const inputs = await new InputWaitService(tx, {
          now: this.now,
        }).inspectBound(actor, saved.request.requiredInputs, saved.scope);
        if (inputs.status !== "ready")
          return { status: inputs.status === "expired" ? "expired" : "stale" };
      }
      const read = await this.scopeRead(tx, actor, saved.scope);
      const projection = read.complete
        ? semanticState(
            await new StateService(tx, { now: () => now }).getState(
              actor,
              saved.scope,
            ),
          )
        : null;
      const basis = hash({
        policy: "scope-publication-1",
        ...(saved.request.requiredFuture
          ? { requiredFuture: saved.request.requiredFuture }
          : {}),
        writeEpoch: head.writeEpoch,
        datasetId: head.datasetId,
        read,
        projection,
      });
      if (this.now().getTime() >= new Date(saved.expires_at).getTime())
        return { status: "expired" };
      if (basis !== saved.basis_hash) return { status: "stale" };
      return {
        status: "current",
        ...(saved.request.requiredFuture
          ? {
              taskAssessment: saved.manifest.taskAssessment ?? unassessedTask(),
            }
          : {}),
      };
    });
  }

  async continue(
    actor: Actor,
    input: ContextReadReference & {
      budget?: number;
      requiredFuture?: ContextPreparationRequest["requiredFuture"];
      requiredMemory?: MemoryRef;
      requiredInputs?: InputWaitReference;
    },
  ): Promise<ContextPreparationResult> {
    requireOperation(actor, "read");
    const parsed = parse(
      readSchema.extend({
        budget: requestSchema.shape.budget,
        requiredFuture: futureTaskRequirementsSchema.optional(),
        requiredMemory: reference.optional(),
        requiredInputs: inputWaitReferenceSchema.optional(),
      }),
      input,
    );
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const saved = await this.saved(tx, actor, parsed);
      return this.prepareInTransaction(tx, actor, {
        ...saved.request,
        ...(parsed.budget === undefined ? {} : { budget: parsed.budget }),
        ...(parsed.requiredFuture
          ? { requiredFuture: parsed.requiredFuture }
          : {}),
        ...(parsed.requiredMemory
          ? { requiredMemory: parsed.requiredMemory }
          : {}),
        ...(parsed.requiredInputs
          ? { requiredInputs: bindInputWait(parsed.requiredInputs) }
          : {}),
      });
    });
  }
}
