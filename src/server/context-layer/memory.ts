import { amendedSupportDeletionFingerprint } from "./acceptance-amendment-storage";
import { currentAmendedAcceptanceSupport } from "./acceptance-amendment-support-current";
import type { RegisterAmendedAcceptanceSupport } from "../../shared/acceptance-amendment-support";
import { describeAcceptanceAmendmentEffect } from "./acceptance-amendment-effect";
import {
  amendmentWriteState,
  expectedAmendmentRetirement,
  amendmentStateDigest,
} from "./acceptance-amendment-write-state";
import { verifyAmendmentEffectRow } from "./acceptance-amendment-current";
import {
  verifyAmendmentSourceRow,
  type AmendmentSourceRow,
} from "./acceptance-amendment-storage";
import type { AcceptanceAmendmentRecord } from "./acceptance-amendment-record";
import type { ConsumeAcceptanceAmendment } from "../../shared/acceptance-amendment-consumption";
import { amendedPairShape } from "./acceptance-amendment-current";
import { obligationAmendmentSchema } from "./acceptance-amendment-evidence-schema";
import {
  interpretationCorrectionSchema,
  interpretationCorrectionTitle,
  interpretationCorrectionText,
  recordAcceptanceCorrectionSchema,
  type RecordAcceptanceCorrection,
} from "../../shared/acceptance-interpretation-correction";
import {
  validInterpretationCorrection,
  validCorrectionOrigin,
} from "./interpretation-correction";
import { controlledCorrectionPrior } from "./controlled-correction";
import { currentAcceptanceSupport } from "./acceptance-supports";
import {
  acceptanceEventSource,
  exactAcceptedObligation,
  acceptedTerms,
  acceptanceConfidence,
  acceptanceEventTitle,
  acceptanceEventText,
} from "./acceptance-effect";
import {
  obligationReleaseSchema,
  releaseEventPair,
  exactReleasedSuccessor,
  releaseEventTitle,
  releaseEventText,
} from "./release-effect";
import {
  releaseEvidenceReferenceSchema,
  releaseEvidenceCurrent,
} from "./release-evidence";
import { handoverTermsHash } from "./handover-evidence";
import {
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
} from "./handover-business-evidence";
import { standardEvidenceReferenceSchema } from "./standard-evidence-schema";
import { standardEvidenceCurrent } from "./standard-evidence";
import {
  sourceEvidenceSchema,
  businessSourceEvidenceSchema,
  acceptanceSchema,
} from "./source-evidence-schema";
import { sourceEvidenceCurrent } from "./source-evidence";
import { retireQualifications } from "./handover-qualifications";
import { retireStandardSources } from "./standard-sources";
import {
  handoverBasisSchema,
  inspectHandoverSchema,
  reviewHandoverSchema,
} from "./future-handover";
import {
  handoverReportPrefix,
  matchesHandoverReport,
  type InspectFutureHandover,
  type ReviewFutureHandover,
  type FutureHandoverReview,
  type FutureHandoverReceipt,
} from "../../shared/future-handover";
import {
  requirementsBasisSchema,
  inspectRequirementsSchema,
  reviewRequirementsSchema,
} from "./future-requirements";
import {
  requirementsReportPrefix,
  matchesRequirementsReport,
  type InspectFutureRequirements,
  type ReviewFutureRequirements,
  type FutureRequirementsReview,
  type FutureRequirementsReceipt,
} from "../../shared/future-requirements";
import {
  futureFieldReviewText,
  type InspectFutureFields,
  type ReviewFutureFields,
  type FutureFieldReview,
  type FutureFieldReceipt,
} from "../../shared/future-fields";
import {
  responsibilityBasisSchema,
  inspectResponsibilitySchema,
  reviewResponsibilitySchema,
} from "./future-responsibility";
import type {
  InspectFutureResponsibility,
  ReviewFutureResponsibility,
  FutureResponsibilityReview,
  FutureResponsibilityReceipt,
} from "../../shared/future-responsibility";
import {
  groupUsePayloadSchema,
  groupUseRequestSchema,
  groupUseInspectionSchema,
} from "./group-use";
import type {
  GroupUsePayload,
  GroupUseRequest,
  GroupUseReceipt,
  GroupUseInspectionRequest,
  GroupUseReview,
} from "../../shared/group-use";
import { mentionExcerpt } from "../../shared/mention-selection";
import {
  exactQuote,
  textRangeSchema,
  mentionPayloadSchema,
  mentionRequestSchema,
  mentionInspectionSchema,
} from "./mentions";
import type {
  MentionBindingRequest,
  MentionInspectionRequest,
  MentionReview,
  MentionBindingReceipt,
} from "../../shared/mentions";
import {
  identityPayloadSchema,
  identityInspectionSchema,
  identityRequestSchema,
  projectIdentity,
} from "./identity";
import type {
  IdentityDecisionRequest,
  IdentityDecisionReceipt,
  IdentityInspectionRequest,
  IdentityReview,
} from "../../shared/identity";
import {
  futureDateText,
  type ChangeFutureDate,
  type FutureDateReceipt,
  futureCandidateReviewText,
  type ReviewFutureCandidate,
  type FutureCandidateReview,
  type FutureCandidateReviewReceipt,
} from "../../shared/future-review";
import {
  inspectFutureFieldsSchema,
  reviewFutureFieldsSchema,
  changeFutureDateSchema,
  futureReviewTargetSchema,
  reviewFutureCandidateSchema,
} from "./future-review-validation";
import { requireOwnerRoute } from "../owner-routing";
import { fixedOffsetMinutes } from "./temporal";
import { enqueueText } from "./text-queue";
import { randomUUID } from "node:crypto";
import {
  legacyDeletionCaptures,
  recordBoundLegacyMutation,
} from "./legacy-origin";
import { invalidatePortableCopies } from "./portability-control";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type {
  CaptureInput,
  CaptureRecord,
  CommitReceipt,
  EvidenceRef,
  MemoryPayload,
  MemoryRecord,
  MemoryRef,
  MemoryWrite,
  FutureTargetReview,
  ResolveFutureDeadline,
  FutureResolutionReceipt,
} from "../../shared/context-layer";
import {
  reportedCompletionText,
  type ReportedFutureWrite,
} from "../../shared/outcome";
import { DomainError } from "../core";
import { interpretTime } from "./temporal";
import type { Database } from "../database";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  lockOwner,
  requireOperation,
  requireScope,
  scopeAllowed,
  type LayerHead,
} from "./common";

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
const revision = z.number().int().min(1).max(2_147_483_647);
const date = z.iso.datetime({ offset: true }).max(40).nullable();
const evidenceSchema = z.strictObject({
  captureId: identifier,
  revision,
  quote: nonempty(12_000),
  textRange: textRangeSchema.optional(),
});
const refSchema = z.strictObject({ objectId: identifier, revision });
const confidenceSchema = z.strictObject({
  band: z.enum(["low", "medium", "high"]),
  reasons: z.array(nonempty(500)).min(1).max(12),
});
const captureSchema = z
  .strictObject({
    captureId: identifier.optional(),
    baseRevision: revision.optional(),
    streamId: identifier,
    sequence: z.number().int().min(0).max(2_147_483_647),
    scope: nonempty(160),
    text: nonempty(64_000),
    occurredAt: date,
    speaker: z.enum(["user", "other", "unknown"]),
    sourceLocator: z
      .strictObject({
        startMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        endMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      })
      .refine((value) => value.endMs > value.startMs)
      .optional(),
    idempotencyKey: identifier,
  })
  .refine((value) => Boolean(value.captureId) === Boolean(value.baseRevision));
const entityRefSchema = refSchema.extend({ type: z.literal("member_ref") });
const timeSchema = z.strictObject({
  expression: nonempty(500),
  source: evidenceSchema,
  timezone: nonempty(100).nullable(),
  anchor: refSchema.nullable(),
  policyVersion: z.literal("fixed-offset-1"),
  status: z.enum(["resolved", "unresolved"]),
  precision: z.enum(["date", "minute", "unknown"]),
  localDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  instant: date,
  reasons: z.array(nonempty(500)).min(1).max(12),
});
const termsSchema = z.strictObject({
  requirementsBasis: requirementsBasisSchema.optional(),
  handoverBasis: handoverBasisSchema.optional(),
  project: entityRefSchema.nullable(),
  responsible: z.strictObject({
    entity: entityRefSchema.nullable(),
    attribution: z.enum(["self", "other", "unresolved"]),
    basis: responsibilityBasisSchema.optional(),
  }),
  recipient: entityRefSchema.nullable(),
  deliverable: nonempty(4000).nullable(),
  completionCriterion: nonempty(4000).nullable(),
  completionEvidence: z
    .enum(["user_report", "verified_receipt", "unresolved"])
    .optional(),
  occurrence: identifier,
  strength: z.enum([
    "intention",
    "plan",
    "commitment",
    "expectation",
    "unresolved",
  ]),
  occurrenceStatus: z.literal("unresolved").optional(),
  changeAuthority: z.enum(["self", "agreement_required", "unresolved"]),
  time: timeSchema.nullable(),
});
const transitionSchema = z.strictObject({
  kind: z.enum(["source_correction", "real_change"]),
  prior: refSchema,
});
const payloadSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("entity"),
    entityType: z.enum(["person", "project"]),
    label: nonempty(300),
    identityStatus: z.literal("source_local").optional(),
    mention: evidenceSchema.optional(),
    epistemicKind: z.enum(["reported", "inferred"]),
    confidence: confidenceSchema,
  }),
  z.strictObject({
    kind: z.literal("future_change"),
    subject: nonempty(300),
    value: nonempty(4000),
    target: refSchema,
    proposedTerms: termsSchema,
    status: z.literal("pending_agreement"),
    epistemicKind: z.enum(["reported", "inferred"]),
    confidence: confidenceSchema,
  }),
  z.strictObject({
    kind: z.literal("event"),
    title: nonempty(300),
    text: nonempty(12_000),
    occurredAt: date,
    attribution: z.enum(["user", "other", "unknown"]),
    interpretationCorrection: interpretationCorrectionSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("assertion"),
    subject: nonempty(300),
    facet: z.enum(["project_phase", "constraint", "fact"]),
    futureProposal: z
      .strictObject({
        intent: z.enum(["change", "unclear"]),
        status: z.enum(["needs_target", "needs_classification"]),
        terms: termsSchema,
        reasons: z.array(nonempty(500)).min(1).max(12),
      })
      .optional(),
    value: nonempty(4_000),
    validFrom: date,
    validUntil: date,
    epistemicKind: z.enum(["reported", "inferred"]),
    confidence: confidenceSchema,
  }),
  z
    .strictObject({
      kind: z.literal("future_item"),
      subject: nonempty(300),
      value: nonempty(4_000),
      dueAt: date,
      status: z.enum(["open", "done", "cancelled", "released"]),
      release: obligationReleaseSchema.optional(),
      terms: termsSchema.optional(),
      acceptance: acceptanceSchema.optional(),
      amendment: obligationAmendmentSchema.optional(),
      completion: z
        .strictObject({
          kind: z.literal("user_report"),
          target: refSchema,
          criterion: nonempty(4000),
          resultEvent: refSchema,
          operationId: identifier,
          independentVerification: z.literal(false),
        })
        .optional(),
      epistemicKind: z.enum(["reported", "inferred"]),
      confidence: confidenceSchema,
    })
    .refine((p) => (p.status === "released") === Boolean(p.release))
    .refine(
      (p) =>
        !p.amendment ||
        Boolean(
          p.acceptance && p.status === "open" && !p.release && !p.completion,
        ),
    ),
  identityPayloadSchema,
  mentionPayloadSchema,
  groupUsePayloadSchema,
]);
// identity_decision is appended so the historical future payload index remains stable.
const memorySchema = z
  .strictObject({
    objectId: identifier.optional(),
    baseRevision: revision.optional(),
    scope: nonempty(160),
    payload: payloadSchema,
    sourceRefs: z.array(evidenceSchema).max(32),
    derivedFrom: z.array(refSchema).max(32),
    idempotencyKey: identifier,
    transition: transitionSchema.optional(),
  })
  .refine((value) => Boolean(value.objectId) === Boolean(value.baseRevision));
const deadlineResolutionSchema = z.strictObject({
  scope: nonempty(160),
  proposal: refSchema,
  reviewToken: z.string().regex(/^[a-f0-9]{64}$/),
  target: refSchema,
  mode: z.enum(["real_change", "pending_agreement"]),
  userEvent: refSchema,
  time: z.strictObject({
    expression: nonempty(500),
    source: evidenceSchema,
    timezone: nonempty(100).nullable(),
    anchor: refSchema.nullable(),
  }),
  idempotencyKey: identifier,
});

const reportedFutureSchema = z.strictObject({
  assessment: z.literal("criterion_fulfilled"),
  scope: nonempty(160),
  target: refSchema,
  criterion: nonempty(4000),
  statement: nonempty(4000),
  operationId: identifier,
  resultEvent: refSchema,
  idempotencyKey: identifier,
});

interface CaptureRow {
  id: string;
  scope: string;
  revision: number;
  stream_id: string;
  sequence: number;
  data: CaptureRecord["data"];
}
interface MemoryRow {
  id: string;
  scope: string;
  revision: number;
  payload: MemoryPayload;
  source_refs: EvidenceRef[];
  source_evidence?: import("../../shared/context-layer").SourceEvidenceRef[];
  derived_from: MemoryRef[];
  commit_sequence: number;
  superseded: boolean;
}
interface IdempotencyRow {
  input_hash: string;
  operation: string;
  target_id: string;
  target_revision: number;
  commit_sequence: number;
}
interface Trace {
  valid: boolean;
  roots: Set<string>;
}

function fail(status: number, message: string, code: string): never {
  throw new DomainError(status, message, code);
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    fail(400, "输入不符合 Context Layer 数据合同。", "invalid_input");
  return parsed.data;
}
function record(row: MemoryRow, dependenciesValid: boolean): MemoryRecord {
  return {
    id: row.id,
    scope: row.scope,
    revision: row.revision,
    payload: row.payload,
    sourceRefs: row.source_refs,
    ...(row.source_evidence?.length
      ? { sourceEvidence: row.source_evidence }
      : {}),
    derivedFrom: row.derived_from,
    commitSequence: row.commit_sequence,
    dependenciesValid,
    superseded: row.superseded ?? false,
  };
}

/** Deterministic archive validation without committing or inferring facts. */
const portableFuturePayloadSchema = payloadSchema.options[4].extend({
  lineage: transitionSchema.optional(),
});
export function validPortableMemoryRecord(value: unknown): boolean {
  let candidate = value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const row = value as Record<string, unknown>,
      payload = row.payload as Record<string, unknown> | undefined;
    if (payload?.kind === "future_item") {
      if (!portableFuturePayloadSchema.safeParse(payload).success) return false;
      const fields = { ...payload };
      delete fields.lineage;
      candidate = { ...row, payload: fields };
    }
  }
  return z
    .strictObject({
      id: identifier,
      scope: nonempty(160),
      revision,
      payload: payloadSchema,
      sourceRefs: z.array(evidenceSchema).max(32),
      sourceEvidence: z.array(sourceEvidenceSchema).min(1).max(2).optional(),
      derivedFrom: z.array(refSchema).max(32),
      commitSequence: revision,
      dependenciesValid: z.boolean(),
      superseded: z.boolean(),
    })
    .safeParse(candidate).success;
}
export function validPortableCapture(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (
    ["idempotencyKey", "captureId", "baseRevision"].some((key) => key in value)
  )
    return false;
  return captureSchema.safeParse({
    ...value,
    idempotencyKey: "portable:validation",
  }).success;
}

/** Explicit owner-managed submissions. This class does not infer truth from text. */
export class MemoryService {
  constructor(
    private readonly db: Database,
    private readonly options: { now?: () => Date } = {},
  ) {}

  private async capture(tx: Database, ownerId: string, id: string) {
    const result = await tx.query<CaptureRow>(
      `SELECT id,scope,revision,stream_id,sequence,data FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [ownerId, id],
    );
    return result.rows[0];
  }

  private async audioOrigin(tx: Database, ownerId: string, captureId: string) {
    const result = await tx.query<{
      audio_id: string;
      audio_revision: number;
      current: boolean;
    }>(
      `SELECT l.audio_id,l.audio_revision,(a.revision=l.audio_revision AND a.status<>'withdrawn') AS current
       FROM pcl_audio_capture_links l JOIN pcl_audio a ON a.owner_id=l.owner_id AND a.dataset_id=l.dataset_id AND a.id=l.audio_id
       WHERE l.owner_id=$1 AND l.dataset_id=${activeDatasetSql} AND l.capture_id=$2`,
      [ownerId, captureId],
    );
    const row = result.rows[0];
    return row
      ? {
          audioId: row.audio_id,
          revision: row.audio_revision,
          current: row.current,
        }
      : undefined;
  }

  private async memory(tx: Database, ownerId: string, id: string) {
    const result = await tx.query<MemoryRow>(
      `SELECT id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [ownerId, id],
    );
    return result.rows[0];
  }

  private async tombstoned(
    tx: Database,
    ownerId: string,
    kind: string,
    id: string,
  ) {
    const result = await tx.query(
      `SELECT 1 FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND entity_kind=$2 AND entity_id=$3`,
      [ownerId, kind, id],
    );
    return result.rows.length > 0;
  }

  private async existing(
    tx: Database,
    ownerId: string,
    key: string,
    inputHash: string,
  ) {
    const result = await tx.query<IdempotencyRow>(
      `SELECT input_hash,operation,target_id,target_revision,commit_sequence FROM pcl_idempotency WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND key=$2`,
      [ownerId, key],
    );
    const existing = result.rows[0];
    if (!existing) return undefined;
    if (existing.input_hash !== inputHash)
      fail(409, "此幂等键已用于不同请求。", "idempotency_conflict");
    const kind = [
      "ingest_capture",
      "ingest_owner_decision",
      "delete_capture",
    ].includes(existing.operation)
      ? "capture"
      : "memory";
    if (
      existing.operation !== "delete_capture" &&
      (await this.tombstoned(tx, ownerId, kind, existing.target_id))
    )
      fail(409, "原操作目标已删除，不能重放。", "entity_deleted");
    return {
      sequence: existing.commit_sequence,
      entityId: existing.target_id,
      revision: existing.target_revision,
      duplicate: true,
    } satisfies CommitReceipt;
  }

  private async rememberKey(
    tx: Database,
    ownerId: string,
    key: string,
    inputHash: string,
    operation: string,
    receipt: CommitReceipt,
  ) {
    await tx.query(
      `INSERT INTO pcl_idempotency(dataset_id,owner_id,key,input_hash,operation,target_id,target_revision,commit_sequence) VALUES (${activeDatasetSql},$1,$2,$3,$4,$5,$6,$7)`,
      [
        ownerId,
        key,
        inputHash,
        operation,
        receipt.entityId,
        receipt.revision,
        receipt.sequence,
      ],
    );
  }

  private async publish(
    tx: Database,
    ownerId: string,
    key: string,
    inputHash: string,
    operation: string,
    entityId: string,
    targetRevision: number,
    scope: string,
  ): Promise<CommitReceipt> {
    await tx.query(
      `UPDATE pcl_acceptance_amendment_effects SET status='retired' WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND status='active'`,
      [ownerId, scope],
    );
    await retireQualifications(tx, ownerId, { scope });
    await retireStandardSources(tx, ownerId, { scope });
    const retiredBusiness = await tx.query<{ id: string }>(
      `UPDATE pcl_handover_business_sources SET status='retired' WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND status='stored' RETURNING id`,
      [ownerId, scope],
    );
    if (retiredBusiness.rows.length)
      await tx.query(
        "UPDATE pcl_handover_business_replays SET status='retired' WHERE owner_id=$1 AND source_id=ANY($2::text[]) AND status='stored'",
        [ownerId, retiredBusiness.rows.map((r) => r.id)],
      );
    await tx.query(
      `UPDATE pcl_handover_receipt_observations SET status='retired',retirement_reason='memory_scope_changed' WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND status='recorded'`,
      [ownerId, scope],
    );
    const head = await tx.query<{ sequence: number }>(
      `UPDATE pcl_heads SET sequence=sequence+1 WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} RETURNING sequence`,
      [ownerId],
    );
    const sequence = head.rows[0].sequence;
    await invalidatePortableCopies(tx, ownerId);
    await tx.query(
      `INSERT INTO pcl_commits(dataset_id,owner_id,sequence,idempotency_key,input_hash,operation,target_id,target_revision) VALUES (${activeDatasetSql},$1,$2,$3,$4,$5,$6,$7)`,
      [ownerId, sequence, key, inputHash, operation, entityId, targetRevision],
    );
    const receipt = {
      sequence,
      entityId,
      revision: targetRevision,
      duplicate: false,
    };
    await this.rememberKey(tx, ownerId, key, inputHash, operation, receipt);
    await tx.query(
      `INSERT INTO pcl_jobs(dataset_id,owner_id,sequence,scope) VALUES (${activeDatasetSql},$1,$2,$3)`,
      [ownerId, sequence, scope],
    );
    await amendedSupportDeletionFingerprint(tx, ownerId);
    return receipt;
  }

  /** Internal prepared-Q publication; the registering owner transaction supplies the final live fence. */
  async publishAuthenticatedAmendmentSupport(
    actor: Actor,
    command: RegisterAmendedAcceptanceSupport,
    id: string,
  ) {
    this.requireReviewOwner(actor);
    const route = await requireOwnerRoute(
      this.db,
      actor.ownerId,
      "internal_pcl",
      command.input.writeEpoch,
    );
    const row = (
      await this.db.query(
        "SELECT 1 FROM pcl_amended_acceptance_supports WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND status='preparing' AND input_hash=$4",
        [actor.ownerId, route.datasetId, id, hash(command)],
      )
    ).rows;
    if (row.length !== 1)
      fail(409, "新支撑准备状态已变化。", "amended_support_write_changed");
    return this.publish(
      this.db,
      actor.ownerId,
      `context-support-change:${randomUUID()}`,
      hash({ scope: command.input.scope, nonce: randomUUID() }),
      "context_support_changed",
      `support_change_${randomUUID()}`,
      1,
      command.input.scope,
    );
  }

  async ingestCapture(
    actor: Actor,
    input: CaptureInput,
  ): Promise<CommitReceipt> {
    return this.ingestCaptureWrite(actor, input, true);
  }

  private async ingestCaptureWrite(
    actor: Actor,
    input: CaptureInput,
    enqueue: boolean,
  ): Promise<CommitReceipt> {
    const operation = enqueue ? "ingest_capture" : "ingest_owner_decision";
    requireOperation(actor, "manage");
    const parsed = parse(captureSchema, input);
    requireScope(actor, parsed.scope);
    const { idempotencyKey, captureId, baseRevision, ...data } = parsed;
    const inputHash = hash({
      operation,
      captureId,
      baseRevision,
      data,
    });
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const existing = await this.existing(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
      );
      if (existing) return existing;
      if (
        await this.tombstoned(
          tx,
          actor.ownerId,
          "capture_stream",
          hash([data.streamId, data.sequence]),
        )
      )
        fail(409, "此流片段已经删除，不能重新导入。", "entity_deleted");
      let id = captureId;
      let nextRevision = 1;
      if (id) {
        if (await this.tombstoned(tx, actor.ownerId, "capture", id))
          fail(409, "此来源已删除。", "entity_deleted");
        const current = await this.capture(tx, actor.ownerId, id);
        if (!current) fail(404, "找不到来源。", "not_found");
        requireScope(actor, current.scope);
        if (await this.audioOrigin(tx, actor.ownerId, id))
          fail(409, "音频来源须通过整份转录修订。", "audio_capture_managed");
        if (current.revision !== baseRevision)
          fail(409, "来源版本已改变。", "revision_conflict");
        if (
          current.scope !== data.scope ||
          current.stream_id !== data.streamId ||
          current.sequence !== data.sequence
        )
          fail(409, "来源流、序号和范围不能修改。", "identity_conflict");
        if (hash(current.data) === hash(data)) {
          const commits = await tx.query<{ sequence: number }>(
            `SELECT sequence FROM pcl_commits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND operation IN ('ingest_capture','ingest_owner_decision') AND target_id=$2 AND target_revision=$3`,
            [actor.ownerId, id, current.revision],
          );
          if (!commits.rows[0])
            fail(
              409,
              "此来源由其他受控渠道登记，请使用准确版本更正。",
              "capture_channel_conflict",
            );
          const receipt = {
            sequence: commits.rows[0].sequence,
            entityId: id,
            revision: current.revision,
            duplicate: true,
          };
          await this.rememberKey(
            tx,
            actor.ownerId,
            idempotencyKey,
            inputHash,
            operation,
            receipt,
          );
          return receipt;
        }
        nextRevision = current.revision + 1;
        await recordBoundLegacyMutation(
          tx,
          actor.ownerId,
          "capture",
          id,
          false,
        );
        await tx.query(
          `UPDATE pcl_captures SET revision=$3,data=$4::jsonb WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id, nextRevision, JSON.stringify(data)],
        );
      } else {
        const matches = await tx.query<CaptureRow>(
          `SELECT id,scope,revision,stream_id,sequence,data FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND stream_id=$2 AND sequence=$3`,
          [actor.ownerId, data.streamId, data.sequence],
        );
        const match = matches.rows[0];
        if (match) {
          requireScope(actor, match.scope);
          if (await this.audioOrigin(tx, actor.ownerId, match.id))
            fail(409, "音频来源须通过整份转录修订。", "audio_capture_managed");
          if (hash(match.data) !== hash(data))
            fail(
              409,
              "此流序号已有不同内容；请提交来源修订。",
              "capture_conflict",
            );
          const commits = await tx.query<{ sequence: number }>(
            `SELECT sequence FROM pcl_commits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND operation=$4 AND target_id=$2 AND target_revision=$3`,
            [actor.ownerId, match.id, match.revision, operation],
          );
          if (!commits.rows[0])
            fail(
              409,
              "此来源由其他受控渠道登记，请使用准确版本更正。",
              "capture_channel_conflict",
            );
          const receipt = {
            sequence: commits.rows[0].sequence,
            entityId: match.id,
            revision: match.revision,
            duplicate: true,
          };
          await this.rememberKey(
            tx,
            actor.ownerId,
            idempotencyKey,
            inputHash,
            operation,
            receipt,
          );
          return receipt;
        }
        id = `cap_${randomUUID()}`;
        await tx.query(
          `INSERT INTO pcl_captures(dataset_id,owner_id,id,stream_id,sequence,scope,revision,data) VALUES (${activeDatasetSql},$1,$2,$3,$4,$5,$6,$7::jsonb)`,
          [
            actor.ownerId,
            id,
            data.streamId,
            data.sequence,
            data.scope,
            nextRevision,
            JSON.stringify(data),
          ],
        );
      }
      await tx.query(
        `INSERT INTO pcl_capture_versions(dataset_id,owner_id,capture_id,revision,data) VALUES (${activeDatasetSql},$1,$2,$3,$4::jsonb)`,
        [actor.ownerId, id, nextRevision, JSON.stringify(data)],
      );
      if (enqueue && !data.sourceLocator)
        await enqueueText(tx, actor.ownerId, id!, nextRevision, data.scope);
      if (captureId) await this.retireChangedGroupUses(tx, actor, data.scope);
      return this.publish(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
        operation,
        id,
        nextRevision,
        data.scope,
      );
    });
  }

  private async trace(
    tx: Database,
    ownerId: string,
    row: MemoryRow,
    scope: string,
    ancestors = new Set<string>(),
    seen = new Set<string>(),
    blockedId?: string,
  ): Promise<Trace> {
    if (
      row.superseded ||
      (row.payload.kind === "group_use" && row.payload.status !== "active") ||
      ancestors.has(`${row.id}@${row.revision}`) ||
      row.id === blockedId ||
      ancestors.size >= 32 ||
      seen.size >= 512 ||
      row.scope !== scope
    )
      return { valid: false, roots: new Set() };
    seen.add(`${row.id}@${row.revision}`);
    const path = new Set([...ancestors, `${row.id}@${row.revision}`]);
    const roots = new Set<string>();
    if (row.payload.kind === "event" && row.payload.interpretationCorrection) {
      const c = row.payload.interpretationCorrection;
      if (!validInterpretationCorrection(record(row, true)))
        return { valid: false, roots };
      const history: MemoryRecord[] = [];
      for (const r of [c.future, c.evidence, c.original]) {
        const old = (
          await tx.query<{ snapshot: MemoryRecord }>(
            `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
            [ownerId, r.objectId, r.revision],
          )
        ).rows[0]?.snapshot;
        if (old) history.push(old);
        else if (!(await this.tombstoned(tx, ownerId, "memory", r.objectId)))
          return { valid: false, roots };
      }
      if (!validCorrectionOrigin(c, row.scope, history))
        return { valid: false, roots };
      const source = row.source_refs[0],
        cap = await this.capture(tx, ownerId, source.captureId);
      if (
        !cap ||
        cap.data.text !== row.payload.text ||
        cap.data.speaker !== "user"
      )
        return { valid: false, roots };
    }
    if (row.payload.kind === "future_item" && row.payload.lineage) {
      const prior = row.payload.lineage.prior,
        current = await this.memory(tx, ownerId, prior.objectId),
        saved =
          current?.revision === prior.revision
            ? record(current, true)
            : (
                await tx.query<{ snapshot: MemoryRecord }>(
                  `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
                  [ownerId, prior.objectId, prior.revision],
                )
              ).rows[0]?.snapshot;
      if (saved && controlledCorrectionPrior(saved))
        return { valid: false, roots };
    }
    if (row.payload.kind === "future_item" && row.payload.amendment) {
      const a = row.payload.amendment;
      const event = await this.memory(tx, ownerId, a.evidence.objectId);
      const prior = (
        await tx.query<{ snapshot: MemoryRecord }>(
          `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
          [ownerId, a.prior.objectId, a.prior.revision],
        )
      ).rows[0]?.snapshot;
      if (
        !event ||
        !prior ||
        !amendedPairShape(record(row, true), record(event, true), prior)
      )
        return { valid: false, roots };
    }
    if (
      row.payload.kind === "future_item" &&
      row.payload.acceptance &&
      !row.payload.amendment
    ) {
      const a = row.payload.acceptance,
        event = await this.memory(tx, ownerId, a.evidence.objectId),
        currentOriginal = await this.memory(tx, ownerId, a.original.objectId);
      const original =
        currentOriginal?.revision === a.original.revision
          ? record(currentOriginal, true)
          : (
              await tx.query<{ snapshot: MemoryRecord }>(
                `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
                [ownerId, a.original.objectId, a.original.revision],
              )
            ).rows[0]?.snapshot;
      if (
        !event ||
        event.revision !== a.evidence.revision ||
        !original ||
        !exactAcceptedObligation(
          record(row, true),
          original,
          record(event, true),
        )
      )
        return { valid: false, roots };
    }
    if (row.source_evidence?.length) {
      if (
        row.source_evidence.some(
          (source) => source.kind === "business_source",
        ) &&
        !acceptanceEventSource(record(row, true))
      )
        return { valid: false, roots };
      if (
        row.payload.kind !== "event" ||
        row.payload.attribution !== "other" ||
        row.source_refs.length ||
        !row.derived_from.length
      )
        return { valid: false, roots };
      for (const source of row.source_evidence) {
        if (
          !(
            source.kind === "business_source"
              ? [source.target, source.member, source.differentDecision]
              : [source.target, source.member]
          ).every((r) =>
            row.derived_from.some(
              (d) => d.objectId === r.objectId && d.revision === r.revision,
            ),
          ) ||
          !(
            (await sourceEvidenceCurrent(
              tx,
              ownerId,
              scope,
              source,
              this.options.now?.() ?? new Date(),
              source.kind === "business_release_source"
                ? releaseEventPair(record(row, true))?.standard
                : undefined,
            )) ||
            (source.kind === "acceptance_amendment_source" &&
              (await currentAmendedAcceptanceSupport(
                tx,
                ownerId,
                scope,
                source,
                this.options.now?.() ?? new Date(),
              ))) ||
            (source.kind === "business_source" &&
              (await currentAcceptanceSupport(
                tx,
                ownerId,
                scope,
                record(row, false),
                source,
                this.options.now?.() ?? new Date(),
              )))
          )
        )
          return { valid: false, roots };
        roots.add(`${source.kind}:${source.sourceId}@${source.payloadDigest}`);
      }
    }
    if (row.payload.kind === "event" && !row.source_evidence?.length) {
      if (!row.source_refs.length || row.derived_from.length)
        return { valid: false, roots };
      for (const source of row.source_refs) {
        const capture = await this.capture(tx, ownerId, source.captureId);
        const origin = await this.audioOrigin(tx, ownerId, source.captureId);
        if (
          (origin && !origin.current) ||
          !capture ||
          capture.scope !== scope ||
          capture.revision !== source.revision ||
          !exactQuote(capture.data.text, source) ||
          (row.payload.attribution === "user" &&
            capture.data.speaker !== "user")
        )
          return { valid: false, roots };
        roots.add(`${source.captureId}@${source.revision}`);
      }
      return { valid: true, roots };
    }
    if (row.source_refs.length || !row.derived_from.length)
      return { valid: false, roots };
    for (const ref of row.derived_from) {
      let dependency = await this.memory(tx, ownerId, ref.objectId);
      if (
        dependency &&
        dependency.revision !== ref.revision &&
        !row.source_evidence?.some(
          (s) => s.kind === "acceptance_amendment_source",
        ) &&
        !(row.payload.kind === "future_item" && row.payload.amendment) &&
        (row.source_evidence?.some(
          (s) =>
            s.target.objectId === ref.objectId &&
            s.target.revision === ref.revision,
        ) ||
          (row.payload.kind === "future_item" &&
            row.payload.acceptance?.original.objectId === ref.objectId &&
            row.payload.acceptance.original.revision === ref.revision))
      ) {
        const historical = (
          await tx.query<{
            snapshot: import("../../shared/context-layer").MemoryRecord;
          }>(
            `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
            [ownerId, ref.objectId, ref.revision],
          )
        ).rows[0]?.snapshot;
        const successor = record(dependency, true),
          releaseEvent =
            dependency.payload.kind === "future_item" &&
            dependency.payload.release
              ? await this.memory(
                  tx,
                  ownerId,
                  dependency.payload.release.evidence.objectId,
                )
              : undefined;
        if (
          historical &&
          releaseEvent &&
          exactReleasedSuccessor(
            successor,
            historical,
            record(releaseEvent, true),
          )
        )
          dependency = {
            id: historical.id,
            scope: historical.scope,
            revision: historical.revision,
            payload: historical.payload,
            source_refs: historical.sourceRefs,
            source_evidence: historical.sourceEvidence,
            derived_from: historical.derivedFrom,
            commit_sequence: historical.commitSequence,
            superseded: false,
          };
      }
      if (!dependency || dependency.revision !== ref.revision)
        return { valid: false, roots };
      const result = await this.trace(
        tx,
        ownerId,
        dependency,
        scope,
        path,
        seen,
        blockedId,
      );
      if (!result.valid) return { valid: false, roots };
      for (const root of result.roots) roots.add(root);
    }
    return { valid: roots.size > 0, roots };
  }

  private async historicalRoots(
    tx: Database,
    ownerId: string,
    refs: MemoryRef[],
    seen = new Set<string>(),
  ): Promise<Set<string>> {
    const roots = new Set<string>();
    for (const ref of refs) {
      const key = `${ref.objectId}@${ref.revision}`;
      if (seen.has(key) || seen.size >= 512) continue;
      seen.add(key);
      const result = await tx.query<{ snapshot: MemoryRecord }>(
        `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
        [ownerId, ref.objectId, ref.revision],
      );
      const saved = result.rows[0]?.snapshot;
      if (!saved) continue;
      for (const source of saved.sourceRefs)
        roots.add(`${source.captureId}@${source.revision}`);
      for (const root of await this.historicalRoots(
        tx,
        ownerId,
        saved.derivedFrom,
        seen,
      ))
        roots.add(root);
    }
    return roots;
  }

  private async validateStructured(
    tx: Database,
    actor: Actor,
    write: Omit<MemoryWrite, "idempotencyKey">,
    current: MemoryRow | undefined,
    allowStructuredCompletion = false,
  ) {
    const payload = write.payload;
    const transition = write.transition;
    if (
      payload.kind === "future_item" &&
      payload.completion &&
      (!allowStructuredCompletion ||
        payload.status !== "done" ||
        !payload.terms)
    )
      fail(
        409,
        "完成记录只能由可信结果渠道登记。",
        "resolution_channel_required",
      );
    if (
      payload.kind === "entity" &&
      (payload.identityStatus || payload.mention)
    ) {
      if (
        !payload.identityStatus ||
        !payload.mention ||
        !payload.mention.quote.includes(payload.label)
      )
        fail(
          400,
          "来源内实体必须保留人物/项目的字面提及。",
          "invalid_entity_mention",
        );
      const source = payload.mention;
      const roots = await this.trace(
        tx,
        actor.ownerId,
        {
          id: write.objectId ?? "validation",
          scope: write.scope,
          revision: 1,
          payload,
          source_refs: write.sourceRefs,
          derived_from: write.derivedFrom,
          commit_sequence: 0,
          superseded: false,
        },
        write.scope,
      );
      const capture = await this.capture(tx, actor.ownerId, source.captureId);
      if (
        !roots.roots.has(`${source.captureId}@${source.revision}`) ||
        !capture ||
        !exactQuote(capture.data.text, source)
      )
        fail(400, "实体提及没有当前来源依据。", "invalid_entity_mention");
    }
    if (transition && (payload.kind !== "future_item" || !payload.terms))
      fail(400, "变化标记仅用于结构化事项。", "invalid_transition");
    const terms =
      payload.kind === "future_item"
        ? payload.terms
        : payload.kind === "future_change"
          ? payload.proposedTerms
          : payload.kind === "assertion"
            ? payload.futureProposal?.terms
            : undefined;
    if (!terms) {
      if (current?.payload.kind === "future_item" && current.payload.terms)
        fail(409, "不能移除已有结构化事项的条件。", "identity_conflict");
      return;
    }
    if (
      payload.kind !== "future_item" &&
      payload.kind !== "future_change" &&
      payload.kind !== "assertion"
    )
      return;
    const deps = new Map(
      write.derivedFrom.map((ref) => [ref.objectId, ref.revision]),
    );
    const references = [
      terms.project,
      terms.responsible.entity,
      terms.recipient,
    ];
    for (const reference of references) {
      if (!reference) continue;
      const entity = await this.memory(tx, actor.ownerId, reference.objectId);
      const expected = reference === terms.project ? "project" : "person";
      if (
        !entity ||
        entity.payload.kind !== "entity" ||
        entity.payload.entityType !== expected ||
        deps.get(reference.objectId) !== reference.revision
      )
        fail(
          400,
          "实体引用必须以同范围当前成员版本作为依赖。",
          "invalid_entity_ref",
        );
    }
    if (
      terms.responsible.attribution !== "unresolved" &&
      !terms.responsible.entity
    )
      fail(400, "责任归属缺少精确人物引用。", "invalid_entity_ref");
    const basis = terms.responsible.basis;
    if (basis) {
      const binding = await this.memory(
        tx,
        actor.ownerId,
        basis.mention.objectId,
      );
      const report = await this.memory(
        tx,
        actor.ownerId,
        basis.decisionEvent.objectId,
      );
      if (
        !binding ||
        binding.payload.kind !== "mention_binding" ||
        binding.payload.status !== "active" ||
        binding.payload.entityType !== "person" ||
        binding.revision !== basis.mention.revision ||
        deps.get(binding.id) !== binding.revision ||
        !report ||
        report.payload.kind !== "event" ||
        report.payload.attribution !== "user" ||
        report.revision !== basis.decisionEvent.revision ||
        deps.get(report.id) !== report.revision ||
        (!terms.requirementsBasis &&
          (terms.changeAuthority !== "unresolved" ||
            terms.completionEvidence !== "unresolved"))
      )
        fail(
          400,
          "责任核对的准确提及、本人报告或权威不匹配。",
          "invalid_responsibility_basis",
        );
      const boundMember = binding.payload.target;
      if (basis.group) {
        const use = await this.memory(
          tx,
          actor.ownerId,
          basis.group.use.objectId,
        );
        if (
          !use ||
          use.payload.kind !== "group_use" ||
          use.payload.status !== "active" ||
          use.revision !== basis.group.use.revision ||
          deps.get(use.id) !== use.revision ||
          hash(use.payload.reference) !== hash(basis.group.reference) ||
          !basis.group.reference.members.some(
            (r) =>
              r.objectId === boundMember.objectId &&
              r.revision === boundMember.revision,
          ) ||
          terms.responsible.entity !== null ||
          terms.responsible.attribution !== "unresolved"
        )
          fail(
            400,
            "组级责任须保留完整组依据与未决归属。",
            "invalid_responsibility_basis",
          );
      } else if (
        hash(terms.responsible.entity) !== hash(binding.payload.target) ||
        terms.responsible.attribution !== "other"
      )
        fail(
          400,
          "来源人物责任不能升级成本人身份。",
          "invalid_responsibility_basis",
        );
    }
    if (terms.handoverBasis) {
      const basis = terms.handoverBasis,
        report = await this.memory(
          tx,
          actor.ownerId,
          basis.decisionEvent.objectId,
        ),
        member = await this.memory(tx, actor.ownerId, basis.member.objectId);
      if (
        write.payload.kind === "assertion" ||
        terms.occurrenceStatus === "unresolved" ||
        !member ||
        member.revision !== basis.member.revision ||
        member.payload.kind !== "entity" ||
        member.payload.entityType !== "person" ||
        deps.get(member.id) !== member.revision ||
        !report ||
        report.revision !== basis.decisionEvent.revision ||
        deps.get(report.id) !== report.revision ||
        report.payload.kind !== "event" ||
        report.payload.attribution !== "user" ||
        report.derived_from.length ||
        report.source_refs.length !== 1 ||
        !matchesHandoverReport(basis, report.payload.text)
      )
        fail(
          400,
          "接手报告须绑定准确本人表达和具体人物，不能认定已核实。",
          "invalid_handover_basis",
        );
      const source = report.source_refs[0],
        capture = await new MemoryService(tx).getCapture(
          actor,
          source.captureId,
        );
      if (
        capture.scope !== write.scope ||
        capture.revision !== source.revision ||
        capture.data.speaker !== "user" ||
        source.quote !== report.payload.text ||
        capture.data.text !== source.quote
      )
        fail(
          400,
          "接手报告必须与当前本人原文完整一致。",
          "invalid_handover_basis",
        );
    }

    if (terms.requirementsBasis) {
      const basis = terms.requirementsBasis,
        report = await this.memory(
          tx,
          actor.ownerId,
          basis.decisionEvent.objectId,
        );
      if (
        write.payload.kind === "assertion" ||
        terms.responsible.attribution === "self" ||
        basis.changeAuthority !== terms.changeAuthority ||
        basis.completionEvidence !== terms.completionEvidence ||
        !report ||
        report.revision !== basis.decisionEvent.revision ||
        deps.get(report.id) !== report.revision ||
        report.payload.kind !== "event" ||
        report.payload.attribution !== "user" ||
        report.derived_from.length ||
        report.source_refs.length !== 1 ||
        !matchesRequirementsReport(basis, report.payload.text)
      )
        fail(
          400,
          "外部要求须绑定准确本人声明，不能升级本人或已满足证据。",
          "invalid_requirements_basis",
        );
      const source = report.source_refs[0],
        capture = await new MemoryService(tx).getCapture(
          actor,
          source.captureId,
        );
      if (
        capture.scope !== write.scope ||
        capture.revision !== source.revision ||
        capture.data.speaker !== "user" ||
        source.quote !== report.payload.text ||
        capture.data.text !== source.quote
      )
        fail(
          400,
          "本人声明须与准确本人原文完整一致。",
          "invalid_requirements_basis",
        );
    }
    if (terms.time) {
      const time = terms.time;
      const roots = await this.trace(
        tx,
        actor.ownerId,
        {
          id: write.objectId ?? "validation",
          scope: write.scope,
          revision: 1,
          payload,
          source_refs: write.sourceRefs,
          derived_from: write.derivedFrom,
          commit_sequence: 0,
          superseded: false,
        },
        write.scope,
      );
      if (!roots.roots.has(`${time.source.captureId}@${time.source.revision}`))
        fail(400, "时间依据未包含在事项的来源链中。", "invalid_time_evidence");
      const source = await this.capture(
        tx,
        actor.ownerId,
        time.source.captureId,
      );
      if (!source || !exactQuote(source.data.text, time.source))
        fail(400, "时间引文不匹配来源。", "invalid_time_evidence");
      let anchorTime: string | null = null;
      if (time.anchor) {
        const anchor = await this.memory(
          tx,
          actor.ownerId,
          time.anchor.objectId,
        );
        if (
          !anchor ||
          anchor.payload.kind !== "event" ||
          deps.get(anchor.id) !== time.anchor.revision
        )
          fail(
            400,
            "时间锚点必须为显式依赖的当前 Event。",
            "invalid_time_anchor",
          );
        anchorTime = anchor.payload.occurredAt;
        // An asserted Event timestamp cannot invent a reliable source clock.
        const timestamps = await Promise.all(
          anchor.source_refs.map(
            async (ref) =>
              (await this.capture(tx, actor.ownerId, ref.captureId))?.data
                .occurredAt,
          ),
        );
        if (
          !anchorTime ||
          !timestamps.every(
            (value) => value && Date.parse(value) === Date.parse(anchorTime!),
          )
        )
          anchorTime = null;
      }
      const interpreted = interpretTime(
        {
          expression: time.expression,
          source: time.source,
          timezone: time.timezone,
          anchor: time.anchor,
        },
        anchorTime,
      );
      if (hash(interpreted) !== hash(time))
        fail(
          400,
          "时间解释与当前来源锚点不一致。",
          "invalid_time_interpretation",
        );
    }
    if (payload.kind === "assertion") {
      const proposal = payload.futureProposal!;
      if (
        payload.facet !== "fact" ||
        proposal.status !==
          (proposal.intent === "change"
            ? "needs_target"
            : "needs_classification")
      )
        fail(400, "事项提议不能成为已成立约束。", "invalid_future_proposal");
      return;
    }
    if (payload.kind === "future_item") {
      if (payload.dueAt !== (terms.time?.instant ?? null))
        fail(
          400,
          "截止时刻不能超出来源时间精度。",
          "invalid_time_interpretation",
        );
      if (payload.status !== "open") {
        if (
          !allowStructuredCompletion ||
          payload.status !== "done" ||
          !payload.completion ||
          !current ||
          current.payload.kind !== "future_item" ||
          current.payload.status !== "open" ||
          hash(current.payload.terms) !== hash(terms) ||
          payload.completion.target.objectId !== current.id ||
          payload.completion.target.revision !== current.revision ||
          payload.completion.criterion !== terms.completionCriterion ||
          deps.get(payload.completion.resultEvent.objectId) !==
            payload.completion.resultEvent.revision
        )
          fail(
            409,
            "结构化事项须通过可信结果渠道关闭。",
            "resolution_channel_required",
          );
        write.payload = {
          ...payload,
          ...(current.payload.lineage
            ? { lineage: current.payload.lineage }
            : {}),
        };
        return;
      }
      if (payload.completion)
        fail(400, "开放事项不能带完成记录。", "invalid_completion");
      if (
        current?.payload.kind === "future_item" &&
        current.payload.status !== "open"
      )
        fail(
          409,
          "已关闭事项不能直接重开；下一轮须另建事项。",
          "reopen_requires_correction",
        );
      if (current && !transition)
        fail(400, "结构化事项修改须区分纠错与现实变化。", "missing_transition");
      if (!transition) {
        const collisions = await tx.query<MemoryRow>(
          `SELECT id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND payload->>'kind'='future_item'`,
          [actor.ownerId, write.scope],
        );
        for (const candidate of collisions.rows) {
          if (
            candidate.payload.kind !== "future_item" ||
            !candidate.payload.terms
          )
            continue;
          const priorTerms = candidate.payload.terms;
          const sameProject = terms.project
            ? priorTerms.project?.objectId === terms.project.objectId
            : !priorTerms.project &&
              candidate.payload.subject === payload.subject;
          if (sameProject && terms.occurrence === priorTerms.occurrence)
            fail(
              409,
              "已有这一明确轮次的事项；应引用旧事项更正/变化，不能重新生成旧解释。",
              "occurrence_exists",
            );
        }
        return;
      }
    }
    const priorRef =
      payload.kind === "future_change" ? payload.target : transition!.prior;
    const prior = await this.memory(tx, actor.ownerId, priorRef.objectId);
    if (
      !prior ||
      prior.payload.kind !== "future_item" ||
      prior.scope !== write.scope ||
      prior.revision !== priorRef.revision
    )
      fail(409, "被变更事项已改变或不在当前范围。", "revision_conflict");
    if (prior.payload.status !== "open")
      fail(
        409,
        "已关闭事项须走显式完成纠正，不能用条件修改重开。",
        "reopen_requires_correction",
      );
    if (
      payload.kind === "future_change" &&
      deps.get(prior.id) !== prior.revision
    )
      fail(400, "待同意变化必须依赖原事项版本。", "invalid_evidence");
    if (terms.occurrence !== prior.payload.terms?.occurrence)
      fail(409, "新轮次应另建事项。", "occurrence_conflict");
    const oldRoots = await this.historicalRoots(tx, actor.ownerId, [
      { objectId: prior.id, revision: prior.revision },
    ]);
    let freshUserEvent = false;
    for (const ref of write.derivedFrom) {
      const event = await this.memory(tx, actor.ownerId, ref.objectId);
      if (
        event?.payload.kind === "event" &&
        event.payload.attribution === "user" &&
        event.source_refs.some(
          (source) => !oldRoots.has(`${source.captureId}@${source.revision}`),
        )
      )
        freshUserEvent = true;
    }
    if (!freshUserEvent)
      fail(400, "更正或变化须有新的本人表达来源。", "missing_change_evidence");
    if (payload.kind === "future_change") {
      if (write.objectId)
        fail(409, "待同意变化不能直接修写。", "invalid_transition");
      return;
    }
    if (transition!.kind === "source_correction") {
      if (write.objectId)
        fail(400, "纠错须生成新解释对象。", "invalid_transition");
      const replacements = await tx.query(
        `SELECT 1 FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND payload->'lineage'->'prior'->>'objectId'=$2 AND (payload->'lineage'->'prior'->>'revision')::int=$3 AND payload->'lineage'->>'kind'='source_correction'`,
        [actor.ownerId, prior.id, prior.revision],
      );
      if (replacements.rows.length)
        fail(
          409,
          "此错误解释已有更正；请针对最新解释继续更正。",
          "correction_superseded",
        );
      // E1 may already have retired this object; exact prior revision still records the correction link.
      write.payload = { ...payload, lineage: transition };
      return;
    }
    if (
      !current ||
      current.id !== prior.id ||
      prior.superseded ||
      !(await this.trace(tx, actor.ownerId, prior, write.scope)).valid
    )
      fail(409, "现实变化须更新有效的同一事项。", "stale_dependency");
    const oldTerms = prior.payload.terms;
    if (
      !oldTerms ||
      oldTerms.changeAuthority !== "self" ||
      oldTerms.responsible.attribution !== "self" ||
      !["plan", "intention"].includes(oldTerms.strength) ||
      hash(oldTerms.responsible) !== hash(terms.responsible) ||
      hash(oldTerms.project) !== hash(terms.project) ||
      hash(oldTerms.recipient) !== hash(terms.recipient) ||
      oldTerms.strength !== terms.strength ||
      oldTerms.changeAuthority !== terms.changeAuthority
    )
      fail(
        409,
        "单方表达只能形成待同意变化，不能替换原约定或转移责任。",
        "agreement_required",
      );
    write.payload = { ...payload, lineage: transition };
  }

  async commitMemory(actor: Actor, input: MemoryWrite): Promise<CommitReceipt> {
    return this.commitMemoryWrite(actor, input);
  }

  private async commitMemoryWrite(
    actor: Actor,
    input: MemoryWrite,
    allowStructuredCompletion = false,
    allowIdentityDecision = false,
    allowMentionBinding = false,
    allowGroupUse = false,
    allowResponsibilityReview = false,
    allowRequirementsReview = false,
    allowHandoverReport = false,
  ): Promise<CommitReceipt> {
    requireOperation(actor, "manage");
    const parsed = parse(memorySchema, input);
    if (parsed.payload.kind === "group_use" && !allowGroupUse)
      fail(
        403,
        "组引用使用只能由本人核对渠道保存。",
        "group_use_channel_required",
      );
    if (parsed.payload.kind === "identity_decision" && !allowIdentityDecision)
      fail(
        403,
        "身份决定只能由本人核对渠道保存。",
        "identity_channel_required",
      );
    if (parsed.payload.kind === "mention_binding" && !allowMentionBinding)
      fail(403, "精确指代只能由本人核对渠道保存。", "mention_channel_required");
    requireScope(actor, parsed.scope);
    const { idempotencyKey, ...write } = parsed;
    if (
      write.payload.kind === "assertion" &&
      write.payload.validFrom &&
      write.payload.validUntil &&
      Date.parse(write.payload.validFrom) >=
        Date.parse(write.payload.validUntil)
    )
      fail(400, "有效区间结束必须晚于开始。", "invalid_interval");
    const inputHash = hash({ operation: "commit_memory", ...write });
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const existing = await this.existing(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
      );
      if (existing) return existing;
      const id = write.objectId ?? `mem_${randomUUID()}`;
      if (await this.tombstoned(tx, actor.ownerId, "memory", id))
        fail(409, "此记忆已删除，不能重新写入。", "entity_deleted");
      const current = write.objectId
        ? await this.memory(tx, actor.ownerId, id)
        : undefined;
      if (write.objectId && !current) fail(404, "找不到记忆。", "not_found");
      if (
        (current?.payload.kind === "event" &&
          current.payload.interpretationCorrection) ||
        (write.payload.kind === "event" &&
          write.payload.interpretationCorrection)
      )
        fail(
          403,
          "本人承接理解更正报告须通过专门渠道保存。",
          "interpretation_correction_channel_required",
        );
      if (
        current?.source_evidence?.length ||
        (current?.payload.kind === "future_item" &&
          (current.payload.acceptance ||
            current.payload.amendment ||
            current.payload.release)) ||
        (write.payload.kind === "future_item" &&
          (write.payload.acceptance ||
            write.payload.amendment ||
            write.payload.release ||
            write.payload.status === "released"))
      )
        fail(
          409,
          "受控来源与承接沿革只能通过独立消费渠道写入。",
          "source_evidence_channel_required",
        );
      if (current) {
        requireScope(actor, current.scope);
        if (current.superseded)
          fail(409, "该记忆已被新版转录替代。", "stale_dependency");
        if (current.revision !== write.baseRevision)
          fail(409, "记忆版本已改变。", "revision_conflict");
        if (
          current.scope !== write.scope ||
          current.payload.kind !== write.payload.kind
        )
          fail(409, "记忆类型和范围不能修改。", "identity_conflict");
      }
      if (
        new Set(
          write.sourceRefs.map(
            (ref) => `${ref.captureId}@${ref.revision}:${ref.quote}`,
          ),
        ).size !== write.sourceRefs.length ||
        new Set(write.derivedFrom.map((ref) => ref.objectId)).size !==
          write.derivedFrom.length
      )
        fail(400, "依赖不能重复。", "duplicate_dependency");
      const row: MemoryRow = {
        id,
        scope: write.scope,
        revision: (current?.revision ?? 0) + 1,
        payload: write.payload,
        source_refs: write.sourceRefs,
        derived_from: write.derivedFrom,
        commit_sequence: 0,
        superseded: false,
      };
      if (write.payload.kind === "event") {
        if (!write.sourceRefs.length || write.derivedFrom.length)
          fail(
            400,
            "Event 必须引用来源原句且不能引用派生记忆。",
            "invalid_evidence",
          );
        for (const ref of write.sourceRefs) {
          const capture = await this.capture(tx, actor.ownerId, ref.captureId);
          if (!capture) fail(404, "找不到来源。", "not_found");
          requireScope(actor, capture.scope);
          if (capture.scope !== write.scope)
            fail(403, "依赖必须属于同一范围。", "scope_mismatch");
          const origin = await this.audioOrigin(
            tx,
            actor.ownerId,
            ref.captureId,
          );
          if (origin && !origin.current)
            fail(409, "该音频来源版本已被替代或撤回。", "stale_dependency");
          if (capture.revision !== ref.revision)
            fail(409, "来源版本已经失效。", "stale_dependency");
          if (!exactQuote(capture.data.text, ref))
            fail(400, "引用原句不存在于此来源版本。", "quote_mismatch");
          if (
            write.payload.attribution === "user" &&
            capture.data.speaker !== "user"
          )
            fail(400, "说话人尚不能归属于用户。", "invalid_attribution");
        }
      } else {
        if (write.sourceRefs.length || !write.derivedFrom.length)
          fail(400, "派生记忆必须通过 Event 追溯来源。", "invalid_evidence");
        for (const ref of write.derivedFrom) {
          if (ref.objectId === id)
            fail(409, "记忆不能依赖自身。", "cyclic_dependency");
          const dependency = await this.memory(tx, actor.ownerId, ref.objectId);
          if (!dependency) fail(404, "找不到依赖记忆。", "not_found");
          requireScope(actor, dependency.scope);
          if (dependency.scope !== write.scope)
            fail(403, "依赖必须属于同一范围。", "scope_mismatch");
          if (
            dependency.revision !== ref.revision ||
            !(
              await this.trace(
                tx,
                actor.ownerId,
                dependency,
                write.scope,
                new Set(),
                new Set(),
                id,
              )
            ).valid
          )
            fail(409, "依赖已改变、失效或形成循环。", "stale_dependency");
        }
        if (
          write.payload.kind === "future_item" &&
          write.payload.status !== "open"
        ) {
          if (
            !current ||
            current.payload.kind !== "future_item" ||
            current.payload.status !== "open"
          )
            fail(409, "完成或取消只能更新已有开放事项。", "invalid_transition");
          const priorRoots = (
            await this.trace(tx, actor.ownerId, current, write.scope)
          ).roots;
          let hasNewUserResult = false;
          for (const ref of write.derivedFrom) {
            if (
              current.derived_from.some(
                (old) =>
                  old.objectId === ref.objectId &&
                  old.revision === ref.revision,
              )
            )
              continue;
            const dependency = await this.memory(
              tx,
              actor.ownerId,
              ref.objectId,
            );
            if (
              dependency?.payload.kind === "event" &&
              dependency.payload.attribution === "user" &&
              dependency.source_refs.some(
                (source) =>
                  !priorRoots.has(`${source.captureId}@${source.revision}`),
              )
            )
              hasNewUserResult = true;
          }
          if (!hasNewUserResult)
            fail(
              400,
              "关闭事项需要新的本人表达事件及新来源依据。",
              "missing_resolution_evidence",
            );
        }
      }
      if (write.payload.kind === "identity_decision") {
        const p = write.payload,
          deps = new Map(
            write.derivedFrom.map((r) => [r.objectId, r.revision]),
          );
        if (
          p.members[0].objectId === p.members[1].objectId ||
          p.members.some((r) => deps.get(r.objectId) !== r.revision) ||
          deps.get(p.decisionEvent.objectId) !== p.decisionEvent.revision ||
          (p.status === "revoked") !== Boolean(p.withdrawalEvent) ||
          (p.withdrawalEvent &&
            deps.get(p.withdrawalEvent.objectId) !== p.withdrawalEvent.revision)
        )
          fail(
            400,
            "身份决定缺少准确成员或本人事件依赖。",
            "invalid_identity_evidence",
          );
        for (const contrary of p.contestedBy ?? []) {
          const d = await this.memory(tx, actor.ownerId, contrary.objectId);
          if (
            p.relation !== "same_as" ||
            deps.get(contrary.objectId) !== contrary.revision ||
            d?.payload.kind !== "identity_decision" ||
            d.payload.relation !== "different_from"
          )
            fail(
              400,
              "身份冲突须绑定不同身份反证。",
              "invalid_identity_evidence",
            );
        }
        for (const r of [
          p.decisionEvent,
          ...(p.withdrawalEvent ? [p.withdrawalEvent] : []),
        ]) {
          const e = await this.memory(tx, actor.ownerId, r.objectId);
          if (e?.payload.kind !== "event" || e.payload.attribution !== "user")
            fail(400, "身份决定缺少本人表达。", "invalid_identity_evidence");
        }
      }
      if (write.payload.kind === "mention_binding") {
        const p = write.payload;
        const has = (r: MemoryRef) =>
          write.derivedFrom.some(
            (d) => d.objectId === r.objectId && d.revision === r.revision,
          );
        const target = await this.memory(tx, actor.ownerId, p.target.objectId);
        const origin = await this.memory(
          tx,
          actor.ownerId,
          p.sourceEvent.objectId,
        );
        const report = await this.memory(
          tx,
          actor.ownerId,
          p.decisionEvent.objectId,
        );
        if (
          ![p.target, p.sourceEvent, p.decisionEvent].every(has) ||
          target?.payload.kind !== "entity" ||
          target.payload.entityType !== p.entityType ||
          origin?.payload.kind !== "event" ||
          origin.payload.text !== p.mention.quote ||
          origin.source_refs.length !== 1 ||
          hash(origin.source_refs[0]) !== hash(p.mention) ||
          report?.payload.kind !== "event" ||
          report.payload.attribution !== "user"
        )
          fail(
            400,
            "指代缺少准确原文、同类对象或本人报告依赖。",
            "invalid_mention_evidence",
          );
        if (
          current?.payload.kind === "mention_binding" &&
          (hash(current.payload.mention) !== hash(p.mention) ||
            current.payload.entityType !== p.entityType ||
            hash(current.payload.sourceEvent) !== hash(p.sourceEvent))
        )
          fail(409, "更正不能改变原始提及位置。", "mention_conflict");
      }
      if (write.payload.kind === "group_use") {
        const p = write.payload;
        const expected = [
          ...p.reference.members,
          ...p.reference.decisions,
          p.decisionEvent,
        ];
        const report = await this.memory(
          tx,
          actor.ownerId,
          p.decisionEvent.objectId,
        );
        const view = await new MemoryService(tx).getIdentityView(
          actor,
          write.scope,
        );
        if (
          current ||
          p.status !== "active" ||
          p.withdrawalEvent ||
          p.exitReason ||
          p.reference.scope !== write.scope ||
          !view.complete ||
          !view.groups.some((g) => hash(g.ref) === hash(p.reference)) ||
          hash(
            [...write.derivedFrom].sort((a, b) =>
              a.objectId.localeCompare(b.objectId),
            ),
          ) !==
            hash(
              expected.sort((a, b) => a.objectId.localeCompare(b.objectId)),
            ) ||
          report?.payload.kind !== "event" ||
          report.payload.attribution !== "user"
        )
          fail(
            400,
            "组引用使用缺少准确完整组或本人报告。",
            "invalid_group_use_evidence",
          );
      }
      const newTerms =
        write.payload.kind === "future_item"
          ? write.payload.terms
          : write.payload.kind === "future_change"
            ? write.payload.proposedTerms
            : write.payload.kind === "assertion"
              ? write.payload.futureProposal?.terms
              : undefined;
      const basis = newTerms?.responsible.basis;
      const priorRef =
        write.transition?.prior ??
        (write.payload.kind === "future_change"
          ? write.payload.target
          : undefined);
      const basisPrior = priorRef
        ? await this.memory(tx, actor.ownerId, priorRef.objectId)
        : current;
      if (
        write.transition &&
        basisPrior &&
        controlledCorrectionPrior(record(basisPrior, true))
      )
        fail(
          409,
          "受控承接的字段更正须由专门渠道保留完整沿革；本人报告不能替代另一方同意。",
          "source_evidence_channel_required",
        );
      const oldBasis =
        basisPrior?.payload.kind === "future_item"
          ? basisPrior.payload.terms?.responsible.basis
          : undefined;
      if (
        !allowResponsibilityReview &&
        hash(basis ?? null) !== hash(oldBasis ?? null)
      )
        fail(
          403,
          "责任字段依据须由本人准确核对。",
          "responsibility_channel_required",
        );
      const handoverBasis = newTerms?.handoverBasis;
      const previousHandover =
        basisPrior?.payload.kind === "future_item"
          ? basisPrior.payload.terms?.handoverBasis
          : undefined;
      if (
        handoverBasis &&
        basisPrior?.payload.kind === "future_item" &&
        hash(newTerms?.responsible) !==
          hash(basisPrior.payload.terms?.responsible)
      )
        fail(400, "接手报告不能改写原责任。", "invalid_handover_basis");
      if (
        !allowHandoverReport &&
        hash(handoverBasis ?? null) !== hash(previousHandover ?? null) &&
        !(allowResponsibilityReview && !handoverBasis)
      )
        fail(403, "接手报告须通过本人专门入口。", "handover_channel_required");
      const requirementsBasis = newTerms?.requirementsBasis;
      const oldRequirementsBasis =
        basisPrior?.payload.kind === "future_item"
          ? basisPrior.payload.terms?.requirementsBasis
          : undefined;
      if (
        !allowRequirementsReview &&
        hash(requirementsBasis ?? null) !==
          hash(oldRequirementsBasis ?? null) &&
        !(allowResponsibilityReview && !requirementsBasis)
      )
        fail(
          403,
          "外部证据要求依据只能由本人专门声明渠道保存。",
          "requirements_channel_required",
        );
      await this.validateStructured(
        tx,
        actor,
        write,
        current,
        allowStructuredCompletion,
      );
      row.payload = write.payload;
      if (current)
        await recordBoundLegacyMutation(tx, actor.ownerId, "memory", id, false);
      if (write.transition?.kind === "source_correction") {
        if (write.transition.prior.objectId !== id)
          await recordBoundLegacyMutation(
            tx,
            actor.ownerId,
            "memory",
            write.transition.prior.objectId,
            false,
            { id, revision: row.revision },
          );
        await tx.query(
          `UPDATE pcl_objects SET superseded=true WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND revision=$3`,
          [
            actor.ownerId,
            write.transition.prior.objectId,
            write.transition.prior.revision,
          ],
        );
      }
      const receipt = await this.publish(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
        "commit_memory",
        id,
        row.revision,
        row.scope,
      );
      row.commit_sequence = receipt.sequence;
      await tx.query(
        `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence) VALUES (${activeDatasetSql},$1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8) ON CONFLICT(owner_id,dataset_id,id) DO UPDATE SET revision=EXCLUDED.revision,payload=EXCLUDED.payload,source_refs=EXCLUDED.source_refs,derived_from=EXCLUDED.derived_from,commit_sequence=EXCLUDED.commit_sequence`,
        [
          actor.ownerId,
          id,
          row.scope,
          row.revision,
          JSON.stringify(row.payload),
          JSON.stringify(row.source_refs),
          JSON.stringify(row.derived_from),
          row.commit_sequence,
        ],
      );
      await tx.query(
        `INSERT INTO pcl_object_versions(dataset_id,owner_id,object_id,revision,snapshot,commit_sequence) VALUES (${activeDatasetSql},$1,$2,$3,$4::jsonb,$5)`,
        [
          actor.ownerId,
          id,
          row.revision,
          JSON.stringify(record(row, true)),
          receipt.sequence,
        ],
      );
      if (row.payload.kind !== "group_use")
        await this.retireChangedGroupUses(tx, actor, row.scope);
      return receipt;
    });
  }

  /** Internal final owner transaction only; the consumer supplies a mandatory final live-session/root fence. */
  async commitAuthenticatedAcceptanceAmendment(
    actor: Actor,
    command: ConsumeAcceptanceAmendment,
    data: AcceptanceAmendmentRecord,
    before: Awaited<ReturnType<typeof amendmentWriteState>>,
    lifecycle: {
      reauthorize: (tx: Database) => Promise<void>;
      assertCurrent: () => void;
    },
  ) {
    this.requireReviewOwner(actor);
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        command.input.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      lifecycle.assertCurrent();
      const raw = (
        await tx.query<AmendmentSourceRow>(
          "SELECT id,scope,issuer_id,history_key,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [actor.ownerId, route.datasetId, command.sourceId],
        )
      ).rows[0];
      if (!raw || raw.data.originalBase64 !== data.originalBase64)
        fail(409, "准确修订原文已变化。", "acceptance_amendment_write_changed");
      const proof = await verifyAmendmentSourceRow(
        tx,
        actor.ownerId,
        route.datasetId,
        { ...raw, data },
      );
      const historyKey = proof.historyKey,
        commandKey = hash({
          policyVersion: "acceptance-amendment-consume-command-1",
          key: command.idempotencyKey,
        }),
        commandHash = hash(command);
      const duplicate = (
        await tx.query(
          "SELECT * FROM pcl_acceptance_amendment_consumptions WHERE owner_id=$1 AND (history_key=$2 OR command_key=$3)",
          [actor.ownerId, historyKey, commandKey],
        )
      ).rows;
      if (duplicate.length)
        fail(
          409,
          "该准确修订已登记，请按原命令核对历史。",
          "acceptance_amendment_already_consumed",
        );
      if (
        Number(
          (
            await tx.query<{ n: string }>(
              "SELECT count(*) AS n FROM pcl_acceptance_amendment_consumptions WHERE owner_id=$1",
              [actor.ownerId],
            )
          ).rows[0].n,
        ) >= 128
      )
        fail(409, "修订消费历史已达容量。", "acceptance_amendment_write_limit");
      if (
        Number(
          (
            await tx.query<{ n: string }>(
              "SELECT count(*) AS n FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND dataset_id=$2",
              [actor.ownerId, route.datasetId],
            )
          ).rows[0].n,
        ) >= 128
      )
        fail(409, "修订效果封装已达容量。", "acceptance_amendment_write_limit");
      const eventId = `mem_${randomUUID()}`;
      if (
        (await this.memory(tx, actor.ownerId, eventId)) ||
        (await this.tombstoned(tx, actor.ownerId, "memory", eventId))
      )
        fail(409, "修订声明ID冲突。", "acceptance_amendment_write_changed");
      const descriptions = describeAcceptanceAmendmentEffect(
        command.sourceId,
        eventId,
        data,
        proof.binding,
      ).effects;
      if (
        amendmentStateDigest(
          await amendmentWriteState(
            tx,
            actor.ownerId,
            route.datasetId,
            command.input.scope,
            command.input.context.contextId,
          ),
        ) !== amendmentStateDigest(before)
      )
        fail(
          409,
          "写入前完整依据已变化。",
          "acceptance_amendment_write_changed",
        );
      const expected = expectedAmendmentRetirement(before);
      const prior = await this.memory(
        tx,
        actor.ownerId,
        command.future.objectId,
      );
      if (
        !prior ||
        prior.revision !== 1 ||
        prior.superseded ||
        hash(prior.payload) !==
          hash(proof.binding.original.comparison.future.payload)
      )
        fail(409, "准确首版已变化。", "acceptance_amendment_write_changed");
      const written: MemoryRow[] = [];
      for (const [index, d] of [
        descriptions.event,
        descriptions.successor,
      ].entries()) {
        const payload = parse(payloadSchema, d.payload);
        const receipt = await this.publish(
          tx,
          actor.ownerId,
          `amendment:${commandKey}:${index}`,
          commandHash,
          "consume_acceptance_amendment",
          d.objectId,
          d.revision,
          d.scope,
        );
        const row: MemoryRow = {
          id: d.objectId,
          scope: d.scope,
          revision: d.revision,
          payload,
          source_refs: [],
          source_evidence: d.sourceEvidence,
          derived_from: d.derivedFrom,
          commit_sequence: receipt.sequence,
          superseded: false,
        };
        if (index === 0)
          await tx.query(
            `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence) VALUES($1,$2,$3,$4,1,$5::jsonb,'[]'::jsonb,$6::jsonb,$7::jsonb,$8)`,
            [
              route.datasetId,
              actor.ownerId,
              row.id,
              row.scope,
              JSON.stringify(row.payload),
              JSON.stringify(row.source_evidence),
              JSON.stringify(row.derived_from),
              row.commit_sequence,
            ],
          );
        else {
          const changed = await tx.query(
            `UPDATE pcl_objects SET revision=2,payload=$4::jsonb,source_refs='[]'::jsonb,source_evidence='[]'::jsonb,derived_from=$5::jsonb,commit_sequence=$6 WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND revision=1 AND superseded=false RETURNING id`,
            [
              actor.ownerId,
              route.datasetId,
              row.id,
              JSON.stringify(row.payload),
              JSON.stringify(row.derived_from),
              row.commit_sequence,
            ],
          );
          if (changed.rows.length !== 1)
            fail(409, "首版竞争变化。", "acceptance_amendment_write_changed");
        }
        await tx.query(
          "INSERT INTO pcl_object_versions(owner_id,dataset_id,object_id,revision,snapshot,commit_sequence) VALUES($1,$2,$3,$4,$5::jsonb,$6)",
          [
            actor.ownerId,
            route.datasetId,
            row.id,
            row.revision,
            JSON.stringify(record(row, true)),
            row.commit_sequence,
          ],
        );
        written.push(row);
      }
      const { originalBase64: omitted, ...verification } = data;
      void omitted;
      const effect = {
        id: eventId,
        scope: command.input.scope,
        history_key: historyKey,
        source_id: command.sourceId,
        future_id: command.future.objectId,
        status: "active" as const,
        data: {
          storedRecordDigest: hash(raw.data),
          verification,
          writeEpoch: command.input.writeEpoch,
        },
      };
      await tx.query(
        "INSERT INTO pcl_acceptance_amendment_effects(owner_id,dataset_id,id,scope,history_key,source_id,future_id,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,'active',$8::jsonb)",
        [
          actor.ownerId,
          route.datasetId,
          eventId,
          effect.scope,
          historyKey,
          command.sourceId,
          command.future.objectId,
          JSON.stringify(effect.data),
        ],
      );
      const ledger = {
        history_key: historyKey,
        command_key: commandKey,
        command_hash: commandHash,
        dataset_id: route.datasetId,
        scope: command.input.scope,
        source_id: command.sourceId,
        event_id: eventId,
        future_id: command.future.objectId,
        status: "consumed",
      };
      await tx.query(
        "INSERT INTO pcl_acceptance_amendment_consumptions(owner_id,history_key,command_key,command_hash,dataset_id,scope,source_id,event_id,future_id,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [actor.ownerId, ...Object.values(ledger)],
      );
      // Normal publication stales the old Context. The old exact row and every original field are still fenced below.
      await lifecycle.reauthorize(tx);
      lifecycle.assertCurrent();
      const after = await amendmentWriteState(
        tx,
        actor.ownerId,
        route.datasetId,
        command.input.scope,
        command.input.context.contextId,
      );
      for (const row of written) {
        const installed = await this.memory(tx, actor.ownerId, row.id);
        const version = (
          await tx.query<{ snapshot: MemoryRecord }>(
            "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 AND revision=$4",
            [actor.ownerId, route.datasetId, row.id, row.revision],
          )
        ).rows[0]?.snapshot;
        if (
          !installed ||
          !version ||
          hash(record(installed, true)) !== hash(record(row, true)) ||
          hash(version) !== hash(record(row, true))
        )
          fail(409, "写后效果已变化。", "acceptance_amendment_write_changed");
      }
      const savedEffect = (
        await tx.query(
          "SELECT id,scope,history_key,source_id,future_id,status,data FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [actor.ownerId, route.datasetId, eventId],
        )
      ).rows[0];
      const savedLedger = (
        await tx.query(
          "SELECT history_key,command_key,command_hash,dataset_id,scope,source_id,event_id,future_id,status FROM pcl_acceptance_amendment_consumptions WHERE owner_id=$1 AND history_key=$2",
          [actor.ownerId, historyKey],
        )
      ).rows[0];
      if (
        hash(savedEffect) !== hash(effect) ||
        hash(savedLedger) !== hash(ledger)
      )
        fail(
          409,
          "效果封装或唯一历史已变化。",
          "acceptance_amendment_write_changed",
        );
      after.pcl_objects = after.pcl_objects
        .filter((r) => r.id !== eventId)
        .map((r) =>
          r.id === prior.id
            ? before.pcl_objects.find((v) => v.id === prior.id)!
            : r,
        );
      after.pcl_object_versions = after.pcl_object_versions.filter(
        (r) =>
          r.object_id !== eventId &&
          !(r.object_id === prior.id && r.revision === 2),
      );
      after.pcl_acceptance_amendment_effects =
        after.pcl_acceptance_amendment_effects.filter((r) => r.id !== eventId);
      after.pcl_acceptance_amendment_consumptions =
        after.pcl_acceptance_amendment_consumptions.filter(
          (r) => r.history_key !== historyKey,
        );
      if (amendmentStateDigest(after) !== amendmentStateDigest(expected))
        fail(
          409,
          "完整写后原始集合已变化。",
          "acceptance_amendment_write_changed",
        );
      await verifyAmendmentEffectRow(
        tx,
        actor.ownerId,
        route.datasetId,
        effect,
      );
      for (const row of written)
        if (!(await this.trace(tx, actor.ownerId, row, row.scope)).valid)
          fail(
            409,
            "写后当前支撑已变化。",
            "acceptance_amendment_write_changed",
          );
      lifecycle.assertCurrent();
      return {
        purpose: "acceptance_amendment_consumed" as const,
        status: "consumed" as const,
        permission: "none" as const,
        canApply: false as const,
        effectWriteImplemented: true as const,
        currentTermsInstalled: true as const,
        qualificationRegistered: false as const,
        sourceId: command.sourceId,
        evidence: { objectId: eventId, revision: 1 },
        future: { objectId: prior.id, revision: 2 },
        validUntil: data.validUntil,
      };
    });
  }

  /** Internal owner-report kernel only. A public consumer must add independent live-session fencing. */
  async recordAcceptanceInterpretationCorrection(
    actor: Actor,
    input: RecordAcceptanceCorrection,
    signal?: AbortSignal,
    lifecycle?: {
      reauthorize: (tx: Database) => Promise<void>;
      assertCurrent: () => void;
    },
  ) {
    this.requireReviewOwner(actor);
    const request = parse(recordAcceptanceCorrectionSchema, input),
      inputHash = hash({
        operation: "record_acceptance_interpretation_correction",
        request,
      });
    requireScope(actor, request.input.scope);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.input.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await lifecycle?.reauthorize(tx);
      lifecycle?.assertCurrent();
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay) {
        await lifecycle?.reauthorize(tx);
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "internal_pcl",
          request.input.writeEpoch,
        );
        lifecycle?.assertCurrent();
        signal?.throwIfAborted();
        return {
          report: { objectId: replay.entityId, revision: replay.revision },
          purpose: "history_locator_only" as const,
          duplicate: true,
        };
      }
      signal?.throwIfAborted();
      const { BusinessSourceService } = await import("./business-sources"),
        comparison = await new BusinessSourceService(tx, {
          now: () => this.options.now?.() ?? new Date(),
        }).reviewAcceptanceCorrection(
          actor,
          {
            input: request.input,
            future: request.future,
            intent: request.intent,
            changes: request.changes,
            statement: request.statement,
          },
          signal,
        ),
        future = comparison.comparison.future,
        evidence = comparison.comparison.event;
      if (
        future.payload.kind !== "future_item" ||
        !future.payload.acceptance ||
        evidence.sourceEvidence?.[0]?.kind !== "business_source"
      )
        fail(409, "准确承接沿革不可用。", "interpretation_correction_conflict");
      const a = future.payload.acceptance,
        source = evidence.sourceEvidence[0],
        body = interpretationCorrectionSchema.parse({
          policyVersion: "acceptance-interpretation-correction-1",
          effect: "retire_interpretation_only",
          future: request.future,
          original: a.original,
          evidence: a.evidence,
          member: a.member,
          differentDecision: a.differentDecision,
          sourceId: source.sourceId,
          originalDigest: source.originalDigest,
          changes: request.changes,
          statement: request.statement,
          recordedAt: (this.options.now?.() ?? new Date()).toISOString(),
          externalConsent: false,
          realObligation: "unchanged",
        }),
        text = interpretationCorrectionText(body);
      if (text.length > 12000 || Buffer.byteLength(text, "utf8") > 65536)
        fail(
          413,
          "完整更正报告超过保存容量，不能裁剪。",
          "interpretation_correction_limit",
        );
      const stable = (v: unknown) => hash(JSON.parse(JSON.stringify(v))),
        state = async (newReport?: string, newCapture?: string) => {
          const objects = (
              await tx.query<MemoryRow>(
                `SELECT id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT 1002`,
                [actor.ownerId, request.input.scope],
              )
            ).rows
              .filter((r) => r.id !== newReport)
              .map((r) => ({
                ...r,
                superseded: [future.id, evidence.id].includes(r.id)
                  ? false
                  : r.superseded,
              })),
            captures = (
              await tx.query<{ id: string }>(
                `SELECT id,revision,data FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT 1002`,
                [actor.ownerId, request.input.scope],
              )
            ).rows.filter((r) => r.id !== newCapture),
            audio = (
              await tx.query(
                `SELECT id,revision,status,source_timezone,result_kind FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT 1001`,
                [actor.ownerId, request.input.scope],
              )
            ).rows;
          if ([objects, captures, audio].some((rows) => rows.length > 1000))
            fail(
              409,
              "完整当前范围过大，不能省略保存后核对。",
              "interpretation_correction_limit",
            );
          const raw = (
              await tx.query(
                `SELECT id,scope,issuer_id,receipt_key,data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
                [actor.ownerId, source.sourceId],
              )
            ).rows,
            floor = (
              await tx.query(
                "SELECT * FROM pcl_handover_business_replays WHERE owner_id=$1 AND source_id=$2",
                [actor.ownerId, source.sourceId],
              )
            ).rows,
            ledger = (
              await tx.query(
                "SELECT * FROM pcl_handover_consumptions WHERE owner_id=$1 AND future_id=$2",
                [actor.ownerId, future.id],
              )
            ).rows,
            controls = (
              await tx.query(
                "SELECT * FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND control_key=ANY($3::text[]) ORDER BY control_key",
                [
                  actor.ownerId,
                  source.issuerId,
                  [
                    source.controls.authority.key,
                    source.controls.lifecycle.key,
                  ],
                ],
              )
            ).rows,
            context = (
              await tx.query<{ expires_at: Date | string }>(
                `SELECT * FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
                [actor.ownerId, request.input.context.contextId],
              )
            ).rows;
          if (
            !context[0] ||
            Date.parse(String(context[0].expires_at)) <=
              (this.options.now?.() ?? new Date()).getTime()
          )
            fail(
              409,
              "原读取在保存期间已到期。",
              "interpretation_correction_late",
            );
          const versions = (
              await tx.query<{ object_id: string }>(
                `SELECT object_id,revision,snapshot,commit_sequence FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND snapshot->>'scope'=$2 ORDER BY object_id,revision LIMIT 4098`,
                [actor.ownerId, request.input.scope],
              )
            ).rows.filter((r) => r.object_id !== newReport),
            captureVersions = (
              await tx.query<{ capture_id: string }>(
                `SELECT capture_id,revision,data FROM pcl_capture_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND data->>'scope'=$2 ORDER BY capture_id,revision LIMIT 4098`,
                [actor.ownerId, request.input.scope],
              )
            ).rows.filter((r) => r.capture_id !== newCapture),
            qualifications = (
              await tx.query<{ status: string }>(
                `SELECT id,status,data FROM pcl_acceptance_supports WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT 1025`,
                [actor.ownerId, request.input.scope],
              )
            ).rows,
            oldQualifications = (
              await tx.query<{ status: string }>(
                `SELECT id,status,data FROM pcl_handover_qualifications WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 ORDER BY id LIMIT 1025`,
                [actor.ownerId, request.input.scope],
              )
            ).rows;
          if (
            versions.length > 4096 ||
            captureVersions.length > 4096 ||
            qualifications.length + oldQualifications.length > 1024
          )
            fail(
              409,
              "完整历史超出保存后核对容量。",
              "interpretation_correction_limit",
            );
          if (
            newReport &&
            [...qualifications, ...oldQualifications].some(
              (r) => r.status === "registered",
            )
          )
            fail(
              409,
              "同范围旧资格未退出。",
              "interpretation_correction_conflict",
            );
          return {
            versions,
            captureVersions,
            qualifications: qualifications.map((r) => ({
              ...r,
              status: r.status === "registered" ? "retired" : r.status,
            })),
            oldQualifications: oldQualifications.map((r) => ({
              ...r,
              status: r.status === "registered" ? "retired" : r.status,
            })),
            objects,
            captures,
            audio,
            raw,
            floor,
            ledger,
            controls,
            context,
          };
        },
        before = await state();
      const prefix = `interpretation-correction:${hash([actor.ownerId, request.idempotencyKey])}`,
        capture = await new MemoryService(tx, this.options).ingestCaptureWrite(
          actor,
          {
            scope: request.input.scope,
            streamId: prefix,
            sequence: 0,
            text,
            speaker: "user",
            occurredAt: body.recordedAt,
            idempotencyKey: `${prefix}:capture`,
          },
          false,
        ),
        id = `mem_${randomUUID()}`;
      for (const r of [request.future, a.evidence]) {
        const retired = await tx.query(
          `UPDATE pcl_objects SET superseded=true WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND revision=$3 AND superseded=false RETURNING id`,
          [actor.ownerId, r.objectId, r.revision],
        );
        if (retired.rows.length !== 1)
          fail(409, "准确旧解释已变化。", "interpretation_correction_conflict");
      }
      const row: MemoryRow = {
        id,
        scope: request.input.scope,
        revision: 1,
        superseded: false,
        commit_sequence: 0,
        payload: {
          kind: "event",
          title: interpretationCorrectionTitle,
          text,
          occurredAt: body.recordedAt,
          attribution: "user",
          interpretationCorrection: body,
        },
        source_refs: [
          {
            captureId: capture.entityId,
            revision: capture.revision,
            quote: text,
          },
        ],
        derived_from: [],
      };
      const receipt = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "record_acceptance_interpretation_correction",
        id,
        1,
        request.input.scope,
      );
      row.commit_sequence = receipt.sequence;
      await tx.query(
        `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence) VALUES(${activeDatasetSql},$1,$2,$3,1,$4::jsonb,$5::jsonb,'[]'::jsonb,$6)`,
        [
          actor.ownerId,
          id,
          row.scope,
          JSON.stringify(row.payload),
          JSON.stringify(row.source_refs),
          row.commit_sequence,
        ],
      );
      await tx.query(
        `INSERT INTO pcl_object_versions(dataset_id,owner_id,object_id,revision,snapshot,commit_sequence) VALUES(${activeDatasetSql},$1,$2,1,$3::jsonb,$4)`,
        [
          actor.ownerId,
          id,
          JSON.stringify(record(row, true)),
          row.commit_sequence,
        ],
      );
      // The final owner session check remains inside this transaction and before every stored-data fence.
      await lifecycle?.reauthorize(tx);
      lifecycle?.assertCurrent();
      if (
        stable(await state(id, capture.entityId)) !== stable(before) ||
        !validInterpretationCorrection(record(row, true))
      )
        fail(
          409,
          "保存后原对象、材料或读取已变化，整批撤回。",
          "interpretation_correction_conflict",
        );
      const installed = await this.memory(tx, actor.ownerId, id),
        installedCapture = await this.capture(
          tx,
          actor.ownerId,
          capture.entityId,
        ),
        savedReport = (
          await tx.query<{ snapshot: MemoryRecord }>(
            `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=1`,
            [actor.ownerId, id],
          )
        ).rows[0]?.snapshot,
        savedCapture = (
          await tx.query<{ data: unknown }>(
            `SELECT data FROM pcl_capture_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND capture_id=$2 AND revision=1`,
            [actor.ownerId, capture.entityId],
          )
        ).rows[0]?.data;
      if (
        !installed ||
        stable(record(installed, true)) !== stable(record(row, true)) ||
        !savedReport ||
        stable(savedReport) !== stable(record(row, true)) ||
        !installedCapture ||
        stable(installedCapture.data) !==
          stable({
            scope: request.input.scope,
            streamId: prefix,
            sequence: 0,
            text,
            speaker: "user",
            occurredAt: body.recordedAt,
          }) ||
        !savedCapture ||
        stable(savedCapture) !== stable(installedCapture.data)
      )
        fail(
          409,
          "新报告或本人原文在保存后变化。",
          "interpretation_correction_conflict",
        );
      const retired = await tx.query<{ id: string; superseded: boolean }>(
        `SELECT id,superseded FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=ANY($2::text[])`,
        [actor.ownerId, [future.id, evidence.id]],
      );
      if (retired.rows.length !== 2 || retired.rows.some((r) => !r.superseded))
        fail(409, "旧解释退出失败。", "interpretation_correction_conflict");
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.input.writeEpoch,
      );
      lifecycle?.assertCurrent();
      signal?.throwIfAborted();
      return {
        report: { objectId: id, revision: 1 },
        purpose: "owner_interpretation_report_only" as const,
        duplicate: false,
      };
    });
  }

  /** Internal final-transaction writer. Caller must independently authenticate current source controls. */
  async commitAuthenticatedAcceptance(
    actor: Actor,
    evidence: import("../../shared/context-layer").BusinessSourceEvidenceRef,
    commandKey: string,
  ) {
    requireOperation(actor, "manage");
    evidence = businessSourceEvidenceSchema.parse(evidence);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const original = await this.memory(
        tx,
        actor.ownerId,
        evidence.target.objectId,
      );
      if (
        !original ||
        original.revision !== evidence.target.revision ||
        original.payload.kind !== "future_item" ||
        original.payload.status !== "open" ||
        !original.payload.terms ||
        original.payload.acceptance
      )
        fail(409, "原事项不符合独立承接条件。", "acceptance_target_invalid");
      await authorizeScope(tx, actor, original.scope);
      if (
        !(await sourceEvidenceCurrent(
          tx,
          actor.ownerId,
          original.scope,
          evidence,
          this.options.now?.() ?? new Date(),
        ))
      )
        fail(409, "来源当前支撑不可用。", "source_evidence_unavailable");
      const dependencies = [
        evidence.target,
        evidence.member,
        evidence.differentDecision,
      ];
      for (const r of dependencies) {
        const dep = await this.memory(tx, actor.ownerId, r.objectId);
        if (
          !dep ||
          dep.revision !== r.revision ||
          !(await this.trace(tx, actor.ownerId, dep, original.scope)).valid
        )
          fail(409, "承接依据已变化。", "stale_dependency");
      }
      const decision = await this.memory(
        tx,
        actor.ownerId,
        evidence.differentDecision.objectId,
      );
      const t = original.payload.terms;
      if (
        !t.responsible.entity ||
        t.responsible.basis?.group ||
        t.occurrenceStatus === "unresolved" ||
        !t.deliverable ||
        !t.completionCriterion ||
        decision?.payload.kind !== "identity_decision" ||
        decision.payload.relation !== "different_from" ||
        decision.payload.status !== "active" ||
        ![t.responsible.entity, evidence.member].every(
          (r) =>
            decision.payload.kind === "identity_decision" &&
            decision.payload.members.some(
              (d) => d.objectId === r.objectId && d.revision === r.revision,
            ),
        )
      )
        fail(
          409,
          "承接对象、本轮或不同主体依据不明确。",
          "acceptance_semantics_invalid",
        );
      const eventId = `mem_${randomUUID()}`,
        futureId = `mem_${randomUUID()}`;
      const event: MemoryRow = {
        id: eventId,
        scope: original.scope,
        revision: 1,
        superseded: false,
        commit_sequence: 0,
        payload: {
          kind: "event",
          title: acceptanceEventTitle,
          text: acceptanceEventText,
          occurredAt: evidence.acceptedAt,
          attribution: "other",
        },
        source_refs: [],
        source_evidence: [evidence],
        derived_from: dependencies,
      };
      const newTerms = acceptedTerms(t, evidence.member);
      const deps = new Map(
        [
          { objectId: eventId, revision: 1 },
          ...dependencies,
          ...[newTerms.project, newTerms.recipient].filter(
            (r): r is import("../../shared/context-layer").EntityRef =>
              r !== null,
          ),
        ].map((r) => [
          r.objectId,
          { objectId: r.objectId, revision: r.revision },
        ]),
      );
      const future: MemoryRow = {
        id: futureId,
        scope: original.scope,
        revision: 1,
        superseded: false,
        commit_sequence: 0,
        source_refs: [],
        derived_from: [...deps.values()],
        payload: {
          kind: "future_item",
          subject: original.payload.subject,
          value: original.payload.value,
          dueAt: original.payload.dueAt,
          status: "open",
          terms: newTerms,
          epistemicKind: "reported",
          confidence: acceptanceConfidence(),
          acceptance: {
            policyVersion: "handover-acceptance-1",
            original: evidence.target,
            evidence: { objectId: eventId, revision: 1 },
            member: evidence.member,
            differentDecision: evidence.differentDecision,
            effectiveAt: evidence.effectiveAt,
            originalObligation: "retained",
            independentBusinessFactVerification: false,
          },
        },
      };
      for (const [index, row] of [event, future].entries()) {
        const receipt = await this.publish(
          tx,
          actor.ownerId,
          `acceptance:${hash(commandKey)}:${index}`,
          hash({ commandKey, row }),
          "consume_handover_acceptance",
          row.id,
          1,
          row.scope,
        );
        row.commit_sequence = receipt.sequence;
        await tx.query(
          `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence)
          VALUES(${activeDatasetSql},$1,$2,$3,1,$4::jsonb,'[]'::jsonb,$5::jsonb,$6::jsonb,$7)`,
          [
            actor.ownerId,
            row.id,
            row.scope,
            JSON.stringify(row.payload),
            JSON.stringify(row.source_evidence ?? []),
            JSON.stringify(row.derived_from),
            row.commit_sequence,
          ],
        );
        await tx.query(
          `INSERT INTO pcl_object_versions(dataset_id,owner_id,object_id,revision,snapshot,commit_sequence)
          VALUES(${activeDatasetSql},$1,$2,1,$3::jsonb,$4)`,
          [
            actor.ownerId,
            row.id,
            JSON.stringify(record(row, true)),
            row.commit_sequence,
          ],
        );
      }
      return {
        evidence: { objectId: eventId, revision: 1 },
        future: { objectId: futureId, revision: 1 },
      };
    });
  }

  /** Internal final transaction only. Caller must independently authenticate all current roots and owner frame. */
  async commitAuthenticatedRelease(
    actor: Actor,
    input: import("../../shared/context-layer").ReleaseSourceEvidenceRef,
    standard: import("../../shared/context-layer").StandardSourceEvidenceRef,
  ) {
    requireOperation(actor, "manage");
    const evidence = releaseEvidenceReferenceSchema.parse(input);
    standard = standardEvidenceReferenceSchema.parse(standard);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const original = await this.memory(
        tx,
        actor.ownerId,
        evidence.target.objectId,
      );
      if (!original) fail(409, "原事项不可用。", "release_target_invalid");
      await authorizeScope(tx, actor, original.scope);
      if (
        original.payload.kind === "future_item" &&
        original.payload.status === "released" &&
        original.payload.release &&
        hash(original.payload.release.original) === hash(evidence.target) &&
        hash(original.payload.release.member) === hash(evidence.member) &&
        original.payload.release.effectiveAt === evidence.effectiveAt
      )
        return {
          event: original.payload.release.evidence,
          future: { objectId: original.id, revision: original.revision },
          duplicate: true,
          purpose: "history_locator_only" as const,
        };
      if (
        original.revision !== evidence.target.revision ||
        original.payload.kind !== "future_item" ||
        original.payload.status !== "open" ||
        !original.payload.terms ||
        original.payload.acceptance ||
        original.payload.release
      )
        fail(409, "原事项不符合解除条件。", "release_target_invalid");
      const t = original.payload.terms,
        now = this.options.now?.() ?? new Date();
      if (
        !t.responsible.entity ||
        t.responsible.basis?.group ||
        t.occurrenceStatus === "unresolved" ||
        !t.deliverable ||
        !t.completionCriterion ||
        !t.handoverBasis ||
        handoverTermsHash(t) !== evidence.termsHash ||
        handoverOriginalResponsibleHash(t.responsible) !==
          evidence.originalResponsibleHash ||
        hash(t.handoverBasis.member) !== hash(evidence.member) ||
        t.handoverBasis.effectiveAt !== evidence.effectiveAt ||
        handoverReleaseCriterionHash(t.handoverBasis.releaseCondition ?? "") !==
          evidence.criterionHash ||
        handoverReleaseCriterionHash(t.completionCriterion) !==
          standard.completionCriterionHash
      )
        fail(409, "原责任、轮次或标准不明确。", "release_semantics_invalid");
      const member = await this.memory(
        tx,
        actor.ownerId,
        evidence.member.objectId,
      );
      if (
        !member ||
        member.revision !== evidence.member.revision ||
        member.payload.kind !== "entity" ||
        member.payload.entityType !== "person" ||
        !(await this.trace(tx, actor.ownerId, original, original.scope))
          .valid ||
        !(await this.trace(tx, actor.ownerId, member, original.scope)).valid ||
        !(await releaseEvidenceCurrent(
          tx,
          actor.ownerId,
          original.scope,
          evidence,
          standard,
          now,
        ))
      )
        fail(
          409,
          "解除来源或原对象支撑不可用。",
          "release_evidence_unavailable",
        );
      const eventId = `mem_${randomUUID()}`;
      const event: MemoryRow = {
        id: eventId,
        scope: original.scope,
        revision: 1,
        superseded: false,
        commit_sequence: 0,
        payload: {
          kind: "event",
          title: releaseEventTitle,
          text: releaseEventText,
          occurredAt: evidence.satisfiedAt,
          attribution: "other",
        },
        source_refs: [],
        source_evidence: [evidence, standard],
        derived_from: [evidence.target, evidence.member],
      };
      const successor: MemoryRow = {
        ...original,
        revision: original.revision + 1,
        commit_sequence: 0,
        source_evidence: [],
        derived_from: [
          ...original.derived_from,
          { objectId: eventId, revision: 1 },
        ],
        payload: {
          ...original.payload,
          status: "released",
          release: {
            policyVersion: "handover-release-1",
            original: evidence.target,
            evidence: { objectId: eventId, revision: 1 },
            member: evidence.member,
            effectiveAt: evidence.effectiveAt,
            satisfiedAt: evidence.satisfiedAt,
            independentBusinessFactVerification: false,
          },
        },
      };
      if (
        !exactReleasedSuccessor(
          record(successor, true),
          record(original, true),
          record(event, true),
        )
      )
        fail(409, "解除沿革不完整。", "release_lineage_invalid");
      for (const row of [event, successor]) {
        const receipt = await this.publish(
          tx,
          actor.ownerId,
          `release:${hash({ target: evidence.target })}:${row.id === eventId ? "event" : "future"}`,
          hash({ evidence, standard, row }),
          "consume_original_obligation_release",
          row.id,
          row.revision,
          row.scope,
        );
        row.commit_sequence = receipt.sequence;
        if (row.id === eventId)
          await tx.query(
            `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence) VALUES(${activeDatasetSql},$1,$2,$3,1,$4::jsonb,'[]'::jsonb,$5::jsonb,$6::jsonb,$7)`,
            [
              actor.ownerId,
              row.id,
              row.scope,
              JSON.stringify(row.payload),
              JSON.stringify(row.source_evidence),
              JSON.stringify(row.derived_from),
              row.commit_sequence,
            ],
          );
        else
          await tx.query(
            `UPDATE pcl_objects SET revision=$3,payload=$4::jsonb,derived_from=$5::jsonb,commit_sequence=$6 WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
            [
              actor.ownerId,
              row.id,
              row.revision,
              JSON.stringify(row.payload),
              JSON.stringify(row.derived_from),
              row.commit_sequence,
            ],
          );
        await tx.query(
          `INSERT INTO pcl_object_versions(dataset_id,owner_id,object_id,revision,snapshot,commit_sequence) VALUES(${activeDatasetSql},$1,$2,$3,$4::jsonb,$5)`,
          [
            actor.ownerId,
            row.id,
            row.revision,
            JSON.stringify(record(row, true)),
            row.commit_sequence,
          ],
        );
      }
      if (
        (this.options.now?.() ?? new Date()).getTime() >=
        Math.min(
          Date.parse(evidence.validUntil),
          Date.parse(standard.validUntil),
        )
      )
        fail(409, "解除写入期限已结束。", "release_write_late");
      if (
        !(await this.trace(tx, actor.ownerId, successor, successor.scope)).valid
      )
        fail(409, "解除依赖发生变化。", "release_dependency_changed");
      return {
        event: { objectId: event.id, revision: 1 },
        future: { objectId: successor.id, revision: successor.revision },
        duplicate: false,
        purpose: "source_attributed_original_obligation_release" as const,
      };
    });
  }

  /** Internal final writer only; caller must authenticate the current root and full owner frame. */
  async commitAuthenticatedStandardDeclaration(
    actor: Actor,
    input: import("../../shared/context-layer").StandardSourceEvidenceRef,
  ) {
    requireOperation(actor, "manage");
    const evidence = standardEvidenceReferenceSchema.parse(input);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const key = `standard-evidence:${hash({ sourceId: evidence.sourceId, originalDigest: evidence.originalDigest, payloadDigest: evidence.payloadDigest })}`,
        inputHash = hash({ ...evidence, observedAt: null, validUntil: null });
      const prior = await this.existing(tx, actor.ownerId, key, inputHash);
      if (prior) {
        const historical = await this.memory(tx, actor.ownerId, prior.entityId);
        if (!historical)
          fail(409, "历史标准记录不可用。", "standard_history_unavailable");
        await authorizeScope(tx, actor, historical.scope);
        return { ...prior, purpose: "history_locator_only" as const };
      }
      const original = await this.memory(
        tx,
        actor.ownerId,
        evidence.target.objectId,
      );
      if (
        !original ||
        original.revision !== evidence.target.revision ||
        original.payload.kind !== "future_item" ||
        original.payload.status !== "open" ||
        !original.payload.terms ||
        original.payload.acceptance
      )
        fail(409, "原标准事项已经变化。", "standard_target_invalid");
      await authorizeScope(tx, actor, original.scope);
      const t = original.payload.terms;
      if (
        handoverTermsHash(t) !== evidence.termsHash ||
        handoverOriginalResponsibleHash(t.responsible) !==
          evidence.originalResponsibleHash ||
        !t.completionCriterion ||
        handoverReleaseCriterionHash(t.completionCriterion) !==
          evidence.completionCriterionHash ||
        !t.handoverBasis ||
        hash(t.handoverBasis.member) !== hash(evidence.member) ||
        t.handoverBasis.effectiveAt !== evidence.effectiveAt ||
        handoverReleaseCriterionHash(t.handoverBasis.releaseCondition ?? "") !==
          evidence.releaseCriterionHash
      )
        fail(409, "标准与准确当前条款不匹配。", "standard_target_invalid");
      const member = await this.memory(
        tx,
        actor.ownerId,
        evidence.member.objectId,
      );
      if (
        !member ||
        member.revision !== evidence.member.revision ||
        member.payload.kind !== "entity" ||
        member.payload.entityType !== "person" ||
        !(await this.trace(tx, actor.ownerId, original, original.scope))
          .valid ||
        !(await this.trace(tx, actor.ownerId, member, original.scope)).valid ||
        !(await standardEvidenceCurrent(
          tx,
          actor.ownerId,
          original.scope,
          evidence,
          this.options.now?.() ?? new Date(),
        ))
      )
        fail(
          409,
          "标准来源或准确对象支撑不可用。",
          "standard_evidence_unavailable",
        );
      const id = `mem_${randomUUID()}`,
        row: MemoryRow = {
          id,
          scope: original.scope,
          revision: 1,
          superseded: false,
          commit_sequence: 0,
          payload: {
            kind: "event",
            title: "受信来源的原责任解除标准声明",
            text: "来源声明准确原义务的解除标准；不确认条件已满足、原责任解除、接手或完成。",
            attribution: "other",
            occurredAt: evidence.declaredAt,
          },
          source_refs: [],
          source_evidence: [evidence],
          derived_from: [evidence.target, evidence.member],
        };
      const receipt = await this.publish(
        tx,
        actor.ownerId,
        key,
        inputHash,
        "record_authenticated_standard_declaration",
        id,
        1,
        row.scope,
      );
      row.commit_sequence = receipt.sequence;
      await tx.query(
        `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence) VALUES(${activeDatasetSql},$1,$2,$3,1,$4::jsonb,'[]'::jsonb,$5::jsonb,$6::jsonb,$7)`,
        [
          actor.ownerId,
          id,
          row.scope,
          JSON.stringify(row.payload),
          JSON.stringify(row.source_evidence),
          JSON.stringify(row.derived_from),
          row.commit_sequence,
        ],
      );
      await tx.query(
        `INSERT INTO pcl_object_versions(dataset_id,owner_id,object_id,revision,snapshot,commit_sequence) VALUES(${activeDatasetSql},$1,$2,1,$3::jsonb,$4)`,
        [
          actor.ownerId,
          id,
          JSON.stringify(record(row, true)),
          row.commit_sequence,
        ],
      );
      if (
        (this.options.now?.() ?? new Date()).getTime() >=
        Date.parse(evidence.validUntil)
      )
        fail(409, "标准写入期限已结束。", "standard_declaration_late");
      return {
        ...receipt,
        purpose: "source_attributed_standard_declaration" as const,
      };
    });
  }

  /** Controlled owner-report channel; general Memory writes cannot close structured Futures. */
  async completeReportedFuture(
    actor: Actor,
    input: ReportedFutureWrite,
  ): Promise<CommitReceipt> {
    requireOperation(actor, "manage");
    const request = parse(reportedFutureSchema, input);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const current = await this.memory(
        tx,
        actor.ownerId,
        request.target.objectId,
      );
      if (
        !current ||
        current.scope !== request.scope ||
        current.revision !== request.target.revision ||
        current.superseded ||
        current.payload.kind !== "future_item" ||
        current.payload.status !== "open" ||
        !(await this.trace(tx, actor.ownerId, current, request.scope)).valid
      )
        fail(409, "事项版本已变化或依据失效。", "completion_conflict");
      const terms = current.payload.terms;
      if (
        !terms ||
        terms.completionEvidence !== "user_report" ||
        !terms.completionCriterion ||
        terms.completionCriterion !== request.criterion ||
        terms.responsible.attribution !== "self" ||
        !terms.responsible.entity ||
        terms.occurrenceStatus === "unresolved" ||
        !["plan", "intention"].includes(terms.strength) ||
        terms.changeAuthority !== "self"
      )
        fail(
          409,
          "事项的标准、责任或证据要求尚不支持本人报告关闭。",
          "completion_evidence_required",
        );
      const event = await this.memory(
        tx,
        actor.ownerId,
        request.resultEvent.objectId,
      );
      const expected = reportedCompletionText(
        request.target,
        request.criterion,
        request.statement,
      );
      if (
        !event ||
        event.scope !== request.scope ||
        event.revision !== request.resultEvent.revision ||
        event.superseded ||
        event.payload.kind !== "event" ||
        event.payload.attribution !== "user" ||
        event.payload.text !== expected ||
        event.source_refs.length !== 1 ||
        event.source_refs[0].quote !== expected ||
        !(await this.trace(tx, actor.ownerId, event, request.scope)).valid
      )
        fail(
          400,
          "结果事件没有绑定本次本人表达与标准。",
          "invalid_completion_evidence",
        );
      const payload: MemoryPayload = {
        kind: "future_item",
        subject: current.payload.subject,
        value: current.payload.value,
        dueAt: current.payload.dueAt,
        status: "done",
        terms,
        epistemicKind: "reported",
        confidence: current.payload.confidence,
        completion: {
          kind: "user_report",
          target: request.target,
          criterion: request.criterion,
          resultEvent: request.resultEvent,
          operationId: request.operationId,
          independentVerification: false,
        },
      };
      return this.commitMemoryWrite(
        actor,
        {
          objectId: current.id,
          baseRevision: current.revision,
          scope: request.scope,
          payload,
          sourceRefs: [],
          derivedFrom: [...current.derived_from, request.resultEvent],
          idempotencyKey: request.idempotencyKey,
        },
        true,
      );
    });
  }

  async inspectIdentityDecision(
    actor: Actor,
    input: IdentityInspectionRequest,
    options: { now?: () => Date } = {},
  ): Promise<IdentityReview> {
    this.requireReviewOwner(actor);
    const request = parse(identityInspectionSchema, input);
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope);
      if (
        (await new ContextService(tx, options).validate(actor, request.context))
          .status !== "current"
      )
        fail(
          409,
          "读取已失效，请重新读取当前身份依据。",
          "identity_review_conflict",
        );
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: { selectedRefs: MemoryRef[] };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      const selected =
        request.action === "relate" ? request.members : [request.decision];
      if (
        !read ||
        read.scope !== request.scope ||
        selected.some(
          (r) =>
            !read.manifest.selectedRefs.some(
              (s) => s.objectId === r.objectId && s.revision === r.revision,
            ),
        )
      )
        fail(
          409,
          "本次读取没有覆盖这两项或指定决定，请重新选择范围读取。",
          "identity_review_conflict",
        );
      const memory = new MemoryService(tx);
      const decision =
        request.action === "revoke"
          ? await memory.getMemory(actor, request.decision.objectId)
          : undefined;
      if (
        decision &&
        (request.action !== "revoke" ||
          decision.revision !== request.decision.revision ||
          decision.scope !== request.scope ||
          decision.payload.kind !== "identity_decision" ||
          decision.payload.status !== "active" ||
          decision.superseded ||
          !decision.dependenciesValid)
      )
        fail(409, "这项身份决定已变化或退出。", "identity_review_conflict");
      const references =
        request.action === "relate"
          ? request.members
          : (
              decision!
                .payload as import("../../shared/identity").IdentityDecisionPayload
            ).members;
      if (references[0].objectId === references[1].objectId)
        fail(400, "请选择两个不同的来源对象。", "invalid_identity_members");
      const members = (await Promise.all(
        references.map((r) => memory.getMemory(actor, r.objectId)),
      )) as [MemoryRecord, MemoryRecord];
      if (
        members.some(
          (m, i) =>
            m.scope !== request.scope ||
            m.revision !== references[i].revision ||
            m.payload.kind !== "entity" ||
            m.superseded ||
            !m.dependenciesValid,
        )
      )
        fail(
          409,
          "身份成员或来源已变化，请重新读取。",
          "identity_review_conflict",
        );
      if (
        members[0].payload.kind !== "entity" ||
        members[1].payload.kind !== "entity" ||
        members[0].payload.entityType !== members[1].payload.entityType
      )
        fail(400, "请选择同类型的人物或项目记录。", "identity_type_conflict");
      const seen = new Set<string>(),
        allQuotes = new Map<string, EvidenceRef>();
      async function collect(target: MemoryRecord) {
        const quotes = new Map<string, EvidenceRef>(),
          visited = new Set<string>();
        async function visit(record: MemoryRecord) {
          if (visited.has(record.id)) return;
          visited.add(record.id);
          if (!seen.has(record.id) && seen.size >= 64)
            fail(
              409,
              "来源范围过大，请先明确需要核对的记录。",
              "identity_review_limit",
            );
          seen.add(record.id);
          for (const source of record.sourceRefs) {
            const capture = await memory.getCapture(actor, source.captureId);
            if (
              capture.scope !== request.scope ||
              capture.revision !== source.revision ||
              (capture.audioOrigin && !capture.audioOrigin.current) ||
              !exactQuote(capture.data.text, source)
            )
              fail(
                409,
                "原文版本已变化，请重新读取。",
                "identity_review_conflict",
              );
            const key = `${source.captureId}@${source.revision}:${source.quote}`;
            quotes.set(key, source);
            allQuotes.set(key, source);
            if (
              allQuotes.size > 16 ||
              [...allQuotes.values()].reduce(
                (sum, q) => sum + q.quote.length,
                0,
              ) > 32000
            )
              fail(
                409,
                "原文依据超出本次核对范围，请先明确记录。",
                "identity_review_limit",
              );
          }
          for (const r of record.derivedFrom) {
            const parent = await memory.getMemory(actor, r.objectId);
            if (
              parent.scope !== request.scope ||
              parent.revision !== r.revision ||
              parent.superseded ||
              !parent.dependenciesValid
            )
              fail(409, "原文依据已变化。", "identity_review_conflict");
            await visit(parent);
          }
        }
        await visit(target);
        return {
          target: { objectId: target.id, revision: target.revision },
          quotes: [...quotes.values()],
        };
      }
      const sources = [];
      for (const member of members) sources.push(await collect(member));
      if (decision) sources.push(await collect(decision));
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(
          409,
          "核对期间读取已过期，请重新读取。",
          "identity_review_conflict",
        );
      return {
        policyVersion: "identity-owner-review-1",
        scope: request.scope,
        writeEpoch: request.writeEpoch,
        contextId: request.context.contextId,
        action: request.action,
        members,
        sources,
        ...(decision ? { decision } : {}),
      };
    });
  }

  async getIdentityView(actor: Actor, scope: string) {
    requireOperation(actor, "read");
    requireScope(actor, scope);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, scope);
      return projectIdentity(
        await new MemoryService(tx).listMemory(actor, scope),
        scope,
      );
    });
  }

  /** Exact owner-selected source occurrence; no aliases, roles or arrangements are rewritten. */
  async inspectMentionBinding(
    actor: Actor,
    input: MentionInspectionRequest,
    options: { now?: () => Date } = {},
  ): Promise<MentionReview> {
    this.requireReviewOwner(actor);
    const request = parse(mentionInspectionSchema, input);
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope);
      if (
        (await new ContextService(tx, options).validate(actor, request.context))
          .status !== "current"
      )
        fail(
          409,
          "读取已变化，请重新核对这处原文。",
          "mention_review_conflict",
        );
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: {
            selectedRefs: MemoryRef[];
            captureRefs: { captureId: string; revision: number }[];
          };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      const required =
        request.action === "bind"
          ? [request.target]
          : request.action === "correct"
            ? [request.binding, request.target]
            : [request.binding];
      if (
        !read ||
        read.scope !== request.scope ||
        required.some(
          (r) =>
            !read.manifest.selectedRefs.some(
              (s) => s.objectId === r.objectId && s.revision === r.revision,
            ),
        )
      )
        fail(
          409,
          "指定对象或指代记录不在当前读取中。",
          "mention_review_conflict",
        );
      const memory = new MemoryService(tx);
      const binding =
        request.action === "bind"
          ? undefined
          : await memory.getMemory(actor, request.binding.objectId);
      if (
        binding &&
        (request.action === "bind" ||
          binding.scope !== request.scope ||
          binding.revision !== request.binding.revision ||
          binding.superseded ||
          !binding.dependenciesValid ||
          binding.payload.kind !== "mention_binding" ||
          binding.payload.status !== "active")
      )
        fail(409, "这处指代已变化或退出。", "mention_review_conflict");
      const prior =
        binding?.payload.kind === "mention_binding" ? binding.payload : null;
      const mention =
        request.action === "bind" ? request.mention : prior!.mention;
      const entityType =
        request.action === "bind" ? request.entityType : prior!.entityType;
      const wanted =
        request.action === "revoke" ? prior!.target : request.target;
      const target = await memory.getMemory(actor, wanted.objectId);
      const valid = (r: MemoryRecord, reference: MemoryRef) =>
        r.scope === request.scope &&
        r.revision === reference.revision &&
        !r.superseded &&
        r.dependenciesValid &&
        r.payload.kind === "entity" &&
        r.payload.entityType === entityType;
      if (!valid(target, wanted))
        fail(409, "对象类型、来源或版本已变化。", "mention_review_conflict");
      if (request.action === "correct" && hash(wanted) === hash(prior!.target))
        fail(409, "请选择明确的新指代对象。", "mention_unchanged");
      const priorTarget = prior
        ? await memory.getMemory(actor, prior.target.objectId)
        : undefined;
      if (priorTarget && !valid(priorTarget, prior!.target))
        fail(409, "原指代对象已变化，请重新读取。", "mention_review_conflict");
      const capture = await memory.getCapture(actor, mention.captureId);
      if (
        capture.scope !== request.scope ||
        capture.revision !== mention.revision ||
        (capture.audioOrigin && !capture.audioOrigin.current) ||
        !exactQuote(capture.data.text, mention) ||
        !read.manifest.captureRefs.some(
          (r) =>
            r.captureId === mention.captureId &&
            r.revision === mention.revision,
        )
      )
        fail(409, "原文或选区已变化，请重新选择。", "mention_review_conflict");
      const source = {
        captureId: capture.id,
        revision: capture.revision,
        ...mentionExcerpt(capture.data.text, mention.textRange),
      };
      async function collectSources(member: MemoryRecord) {
        const visited = new Set<string>(),
          quotes = new Map<string, EvidenceRef>();
        async function visit(r: MemoryRecord) {
          if (visited.has(r.id)) return;
          if (visited.size >= 32)
            fail(
              409,
              "对象来源范围过大，请先明确记录。",
              "mention_review_limit",
            );
          visited.add(r.id);
          for (const ref of r.sourceRefs) {
            const c = await memory.getCapture(actor, ref.captureId);
            if (
              c.scope !== request.scope ||
              c.revision !== ref.revision ||
              (c.audioOrigin && !c.audioOrigin.current) ||
              !exactQuote(c.data.text, ref)
            )
              fail(409, "对象来源已变化。", "mention_review_conflict");
            quotes.set(hash(ref), ref);
            if (
              quotes.size > 8 ||
              [...quotes.values()].reduce((n, q) => n + q.quote.length, 0) >
                12000
            )
              fail(
                409,
                "对象原文超出本次预览范围，请明确记录。",
                "mention_review_limit",
              );
          }
          for (const ref of r.derivedFrom) {
            const d = await memory.getMemory(actor, ref.objectId);
            if (
              d.scope !== request.scope ||
              d.revision !== ref.revision ||
              !d.dependenciesValid ||
              d.superseded
            )
              fail(409, "对象依据已变化。", "mention_review_conflict");
            await visit(d);
          }
        }
        await visit(member);
        return [...quotes.values()];
      }
      const targetSources = await collectSources(target);
      const priorTargetSources = priorTarget
        ? priorTarget.id === target.id
          ? targetSources
          : await collectSources(priorTarget)
        : undefined;
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(
          409,
          "核对期间读取已过期，请重新读取。",
          "mention_review_conflict",
        );
      return {
        policyVersion: "mention-owner-review-1",
        scope: request.scope,
        writeEpoch: request.writeEpoch,
        contextId: request.context.contextId,
        action: request.action,
        mention,
        entityType,
        source,
        target,
        targetSources,
        ...(priorTargetSources ? { priorTargetSources } : {}),
        ...(priorTarget ? { priorTarget } : {}),
        ...(binding ? { binding } : {}),
      };
    });
  }

  async recordMentionBinding(
    actor: Actor,
    input: MentionBindingRequest,
    options: { now?: () => Date } = {},
  ): Promise<MentionBindingReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(mentionRequestSchema, input);
    const inputHash = hash({ operation: "mention_binding", request });
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay)
        return {
          decision: replay,
          result: { objectId: replay.entityId, revision: replay.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      if (
        (await new ContextService(tx, options).validate(actor, request.context))
          .status !== "current"
      )
        fail(409, "读取已失效，请重新核对原文指代。", "mention_conflict");
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: {
            selectedRefs: MemoryRef[];
            captureRefs: { captureId: string; revision: number }[];
          };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      const required =
        request.action === "bind"
          ? [request.target]
          : request.action === "correct"
            ? [request.binding, request.target]
            : [request.binding];
      if (
        !read ||
        read.scope !== request.scope ||
        required.some(
          (r) =>
            !read.manifest.selectedRefs.some(
              (s) => s.objectId === r.objectId && s.revision === r.revision,
            ),
        )
      )
        fail(409, "指代目标不在这次准确读取中。", "mention_conflict");
      const memory = new MemoryService(tx);
      const original =
        request.action === "bind"
          ? null
          : await memory.getMemory(actor, request.binding.objectId);
      if (
        original &&
        (request.action === "bind" ||
          original.scope !== request.scope ||
          original.revision !== request.binding.revision ||
          original.superseded ||
          !original.dependenciesValid ||
          original.payload.kind !== "mention_binding" ||
          original.payload.status !== "active")
      )
        fail(409, "该指代已变化或退出。", "mention_conflict");
      const prior =
        original?.payload.kind === "mention_binding" ? original.payload : null;
      const mention =
        request.action === "bind" ? request.mention : prior!.mention;
      const entityType =
        request.action === "bind" ? request.entityType : prior!.entityType;
      const target =
        request.action === "revoke" ? prior!.target : request.target;
      const entity = await memory.getMemory(actor, target.objectId);
      if (
        entity.scope !== request.scope ||
        entity.revision !== target.revision ||
        !entity.dependenciesValid ||
        entity.superseded ||
        entity.payload.kind !== "entity" ||
        entity.payload.entityType !== entityType
      )
        fail(409, "目标类型、版本或来源已变化。", "mention_conflict");
      if (request.action === "correct" && hash(target) === hash(prior!.target))
        fail(409, "请选择明确的新指代对象。", "mention_unchanged");
      const source = await memory.getCapture(actor, mention.captureId);
      if (
        source.scope !== request.scope ||
        source.revision !== mention.revision ||
        !exactQuote(source.data.text, mention) ||
        !read.manifest.captureRefs.some(
          (r) =>
            r.captureId === mention.captureId &&
            r.revision === mention.revision,
        )
      )
        fail(409, "原文版本或准确位置不符，请重新选取。", "mention_conflict");
      if (request.action === "bind") {
        const rows = await tx.query<MemoryRow>(
          `SELECT id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND superseded=false AND payload->>'kind'='mention_binding' AND payload->>'status'='active' ORDER BY id LIMIT 129`,
          [actor.ownerId, request.scope],
        );
        if (rows.rows.length >= 128)
          fail(
            409,
            "指代范围达到有界上限，请先撤销不需要的绑定。",
            "mention_limit",
          );
        for (const row of rows.rows) {
          if (
            row.payload.kind === "mention_binding" &&
            row.payload.entityType === entityType &&
            hash(row.payload.mention) === hash(mention) &&
            (await this.trace(tx, actor.ownerId, row, request.scope)).valid
          )
            fail(
              409,
              "这一处已有有效指代，请明确更正或撤销该记录。",
              "mention_duplicate",
            );
        }
      }
      const prefix = `mention:${hash([actor.ownerId, request.idempotencyKey])}`;
      const now = (options.now?.() ?? new Date()).toISOString();
      const sourceEvent = prior?.sourceEvent;
      const origin: MemoryRef =
        sourceEvent ??
        (await memory
          .commitMemory(actor, {
            scope: request.scope,
            payload: {
              kind: "event",
              title: "本人选定的原文位置",
              text: mention.quote,
              occurredAt: source.data.occurredAt,
              attribution: source.data.speaker,
            },
            sourceRefs: [mention],
            derivedFrom: [],
            idempotencyKey: `${prefix}:source`,
          })
          .then((r) => ({ objectId: r.entityId, revision: r.revision })));
      const report = `本人${request.action === "revoke" ? "撤销" : request.action === "correct" ? "更正" : "登记"}当前选中这一处的原文指代\n本人说明：${request.statement}\n准确来源、位置及对象引用保存在指代记录中；只对这一处有效，不转移责任、不确认来源说话人或其他属性；本人报告，未独立核验。`;
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text: report,
          speaker: "user",
          occurredAt: now,
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人核对原文指代",
          text: report,
          occurredAt: now,
          attribution: "user",
        },
        sourceRefs: [
          {
            captureId: capture.entityId,
            revision: capture.revision,
            quote: report,
          },
        ],
        derivedFrom: [],
        idempotencyKey: `${prefix}:event`,
      });
      const decisionEvent = {
        objectId: event.entityId,
        revision: event.revision,
      };
      const result = await memory.commitMemoryWrite(
        actor,
        {
          scope: request.scope,
          ...(original
            ? { objectId: original.id, baseRevision: original.revision }
            : {}),
          payload: {
            kind: "mention_binding",
            usePolicy: "exact_mention_only",
            subject: "本人准确原文指代",
            value: request.statement,
            mention,
            entityType,
            target,
            sourceEvent: origin,
            decisionEvent,
            status: request.action === "revoke" ? "revoked" : "active",
            epistemicKind: "reported",
            confidence: {
              band: "medium",
              reasons: [
                "本人报告这一处的准确指代，未独立核验；无角色或身份组传播。",
              ],
            },
          },
          sourceRefs: [],
          derivedFrom: [
            origin,
            { objectId: target.objectId, revision: target.revision },
            decisionEvent,
          ],
          idempotencyKey: `${prefix}:result`,
        },
        false,
        false,
        true,
      );
      const decision = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "mention_binding",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "保存期间读取已过期，请重新读取。", "mention_conflict");
      return {
        decision,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  async recordIdentityDecision(
    actor: Actor,
    input: IdentityDecisionRequest,
    options: { now?: () => Date } = {},
  ): Promise<IdentityDecisionReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(identityRequestSchema, input);
    const inputHash = hash({ operation: "identity_decision", request });
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay)
        return {
          decision: replay,
          result: { objectId: replay.entityId, revision: replay.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      if (
        (await new ContextService(tx, options).validate(actor, request.context))
          .status !== "current"
      )
        fail(409, "读取已失效，请重新读取身份依据。", "identity_conflict");
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: { selectedRefs: MemoryRef[] };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      const required =
        request.action === "relate" ? request.members : [request.decision];
      if (
        !read ||
        read.scope !== request.scope ||
        required.some(
          (r) =>
            !read.manifest.selectedRefs.some(
              (s) => s.objectId === r.objectId && s.revision === r.revision,
            ),
        )
      )
        fail(409, "身份目标不在本次准确读取中。", "identity_conflict");
      const memory = new MemoryService(tx);
      const original =
        request.action === "revoke"
          ? await memory.getMemory(actor, request.decision.objectId)
          : null;
      if (
        original &&
        (request.action !== "revoke" ||
          original.revision !== request.decision.revision ||
          original.scope !== request.scope ||
          !original.dependenciesValid ||
          original.superseded ||
          original.payload.kind !== "identity_decision" ||
          original.payload.status !== "active")
      )
        fail(409, "该身份决定已变化或退出。", "identity_conflict");
      const prior =
        original?.payload.kind === "identity_decision"
          ? original.payload
          : null;
      const members =
        request.action === "relate" ? request.members : prior!.members;
      if (members[0].objectId === members[1].objectId)
        fail(400, "请选择两个不同的原对象。", "invalid_identity_members");
      const entities = await Promise.all(
        members.map((r) => memory.getMemory(actor, r.objectId)),
      );
      if (
        entities.some(
          (e, i) =>
            e.scope !== request.scope ||
            e.revision !== members[i].revision ||
            e.superseded ||
            !e.dependenciesValid ||
            e.payload.kind !== "entity",
        )
      )
        fail(409, "身份成员或来源已变化。", "identity_conflict");
      if (
        entities[0].payload.kind !== "entity" ||
        entities[1].payload.kind !== "entity" ||
        entities[0].payload.entityType !== entities[1].payload.entityType
      )
        fail(400, "两项不是同类人物或项目。", "identity_type_conflict");
      let contested: MemoryRecord[] = [];
      if (request.action === "relate") {
        const records = await memory.listMemory(actor, request.scope);
        const view = projectIdentity(records, request.scope);
        const active = records.filter(
          (r) =>
            r.payload.kind === "identity_decision" &&
            r.payload.status === "active" &&
            r.dependenciesValid &&
            !r.superseded,
        );
        if (!view.complete || active.length >= 128)
          fail(
            409,
            "身份范围过大或不完整，请先缩小或撤销旧决定。",
            "identity_limit",
          );
        if (
          active.some(
            (r) =>
              r.payload.kind === "identity_decision" &&
              r.payload.relation === request.relation &&
              r.payload.members.every((m) =>
                members.some((n) => n.objectId === m.objectId),
              ),
          )
        )
          fail(409, "已有当前有效的这项身份决定。", "identity_duplicate");
        if (request.relation === "different_from") {
          const component = [
            ...view.groups.map((g) => ({ members: g.ref.members })),
            ...view.conflicts,
          ].find((c) =>
            members.every((m) =>
              c.members.some((n) => n.objectId === m.objectId),
            ),
          );
          if (component)
            contested = active.filter(
              (r) =>
                r.payload.kind === "identity_decision" &&
                r.payload.relation === "same_as" &&
                r.payload.members.every((m) =>
                  component.members.some((n) => n.objectId === m.objectId),
                ),
            );
          if (contested.some((r) => r.derivedFrom.length >= 32))
            fail(
              409,
              "冲突组件依赖过大，请先明确撤销旧身份关系。",
              "identity_limit",
            );
        }
        if (request.relation === "same_as") {
          const prospective = projectIdentity(
            [
              ...records,
              {
                id: "identity:prospective",
                scope: request.scope,
                revision: 1,
                sourceRefs: [],
                derivedFrom: members,
                commitSequence: 1,
                dependenciesValid: true,
                superseded: false,
                payload: {
                  kind: "identity_decision",
                  usePolicy: "current_scope_view_only",
                  subject: "身份核对",
                  value: request.statement,
                  relation: request.relation,
                  members,
                  status: "active",
                  decisionEvent: {
                    objectId: "identity:pending-event",
                    revision: 1,
                  },
                  epistemicKind: "reported",
                  confidence: { band: "medium", reasons: ["仅供冲突预检"] },
                },
              },
            ],
            request.scope,
          );
          if (
            prospective.conflicts.some((c) =>
              c.members.some((m) =>
                members.some((n) => n.objectId === m.objectId),
              ),
            )
          )
            fail(
              409,
              "已有不同身份约束或冲突组件，不能通过相同关系绕过。",
              "identity_contradiction",
            );
        }
      }
      const prefix = `identity:${hash([actor.ownerId, request.idempotencyKey])}`;
      const now = (options.now?.() ?? new Date()).toISOString();
      const action =
        request.action === "revoke"
          ? "撤销此项身份决定"
          : request.relation === "same_as"
            ? "本人报告此范围内为同一对象"
            : "本人报告此范围内为不同对象";
      const report = `本人核对身份\n${entities[0].payload.label} / ${entities[1].payload.label}\n性质：${action}\n范围：${request.scope}\n本人说明：${request.statement}\n仅决定身份关系，不转移责任、不确认其他属性；本人报告，未独立核验。`;
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text: report,
          speaker: "user",
          occurredAt: now,
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title:
            request.action === "revoke" ? "本人撤销身份决定" : "本人核对身份",
          text: report,
          occurredAt: now,
          attribution: "user",
        },
        sourceRefs: [
          {
            captureId: capture.entityId,
            revision: capture.revision,
            quote: report,
          },
        ],
        derivedFrom: [],
        idempotencyKey: `${prefix}:event`,
      });
      const eventRef = { objectId: event.entityId, revision: event.revision };
      const payload: import("../../shared/identity").IdentityDecisionPayload =
        prior
          ? {
              ...prior,
              status: "revoked",
              withdrawalEvent: eventRef,
              value: `本人撤销身份决定：${request.statement}`,
            }
          : {
              kind: "identity_decision",
              usePolicy: "current_scope_view_only",
              subject: "本人身份核对",
              value: request.statement,
              relation:
                request.action === "relate" ? request.relation : "same_as",
              members,
              status: "active",
              decisionEvent: eventRef,
              epistemicKind: "reported",
              confidence: {
                band: "medium",
                reasons: ["本人在明确范围内报告身份关系，未独立核验。"],
              },
            };
      const result = await memory.commitMemoryWrite(
        actor,
        {
          scope: request.scope,
          ...(original
            ? { objectId: original.id, baseRevision: original.revision }
            : {}),
          payload,
          sourceRefs: [],
          derivedFrom: original
            ? [...original.derivedFrom, eventRef]
            : [...members, eventRef],
          idempotencyKey: `${prefix}:result`,
        },
        false,
        true,
      );
      for (const priorSame of contested) {
        if (priorSame.payload.kind !== "identity_decision") continue;
        const contrary = {
          objectId: result.entityId,
          revision: result.revision,
        };
        await memory.commitMemoryWrite(
          actor,
          {
            scope: request.scope,
            objectId: priorSame.id,
            baseRevision: priorSame.revision,
            payload: {
              ...priorSame.payload,
              contestedBy: [...(priorSame.payload.contestedBy ?? []), contrary],
            },
            sourceRefs: [],
            derivedFrom: [...priorSame.derivedFrom, contrary],
            idempotencyKey: `${prefix}:contested:${priorSame.id}`,
          },
          false,
          true,
        );
      }
      const decision = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "identity_decision",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "保存期间读取已过期，请重新读取。", "identity_conflict");
      return {
        decision,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  /** Complete current member/decision evidence, never a representative substitute. */
  async inspectGroupUse(
    actor: Actor,
    input: GroupUseInspectionRequest,
    options: { now?: () => Date } = {},
  ): Promise<GroupUseReview> {
    this.requireReviewOwner(actor);
    const request = parse(groupUseInspectionSchema, input);
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope);
      if (
        (await new ContextService(tx, options).validate(actor, request.context))
          .status !== "current"
      )
        fail(409, "读取已变化，请重新核对完整组。", "group_review_conflict");
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: { selectedRefs: MemoryRef[] };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      if (!read || read.scope !== request.scope)
        fail(409, "组不在当前范围读取中。", "group_review_conflict");
      const covered = (ref: MemoryRef) =>
        read.manifest.selectedRefs.some(
          (r) => r.objectId === ref.objectId && r.revision === ref.revision,
        );
      const memory = new MemoryService(tx);
      let use: MemoryRecord | undefined;
      if (request.action === "withdraw") {
        if (!covered(request.use))
          fail(409, "使用版本不在准确读取中。", "group_review_conflict");
        use = await memory.getMemory(actor, request.use.objectId);
        if (
          use.revision !== request.use.revision ||
          use.scope !== request.scope ||
          use.superseded ||
          !use.dependenciesValid ||
          use.payload.kind !== "group_use" ||
          use.payload.status !== "active"
        )
          fail(409, "此使用已变化或退出。", "group_review_conflict");
      }
      const reference =
        request.action === "register"
          ? request.reference
          : (use!.payload as GroupUsePayload).reference;
      if (
        reference.scope !== request.scope ||
        [...reference.members, ...reference.decisions].some((r) => !covered(r))
      )
        fail(409, "本次读取未覆盖完整组依据。", "group_review_conflict");
      const view = await memory.getIdentityView(actor, request.scope);
      if (
        !view.complete ||
        !view.groups.some((g) => hash(g.ref) === hash(reference))
      )
        fail(
          409,
          "组已变化、冲突或不完整，请重新读取。",
          "group_review_conflict",
        );
      if (request.action === "register") {
        const uses = await tx.query<MemoryRow>(
          `SELECT * FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND payload->>'kind'='group_use' AND payload->>'status'='active' ORDER BY id LIMIT 129`,
          [actor.ownerId, request.scope],
        );
        if (uses.rows.length > 128)
          fail(409, "组使用范围超过容量。", "group_review_limit");
        const matches = uses.rows.filter(
          (r) =>
            r.payload.kind === "group_use" &&
            hash(r.payload.reference) === hash(reference),
        );
        if (matches.length > 1)
          fail(409, "组使用记录存在冲突。", "group_review_conflict");
        if (matches[0]) {
          if (
            !covered({ objectId: matches[0].id, revision: matches[0].revision })
          )
            fail(
              409,
              "已有使用未被本次读取完整覆盖。",
              "group_review_conflict",
            );
          use = await memory.getMemory(actor, matches[0].id);
          if (!use.dependenciesValid || use.superseded)
            fail(409, "已有组使用依据已变化。", "group_review_conflict");
        }
      }
      const nodes = new Map<string, MemoryRecord>(),
        allQuotes = new Map<string, EvidenceRef>();
      const load = async (ref: MemoryRef) => {
        const saved = nodes.get(ref.objectId);
        const r = saved ?? (await memory.getMemory(actor, ref.objectId));
        if (
          r.scope !== request.scope ||
          r.revision !== ref.revision ||
          r.superseded ||
          !r.dependenciesValid
        )
          fail(409, "组成员、决定或原文版本已变化。", "group_review_conflict");
        if (!saved && nodes.size >= 96)
          fail(409, "完整来源超过本次核对容量。", "group_review_limit");
        nodes.set(r.id, r);
        return r;
      };
      const members = await Promise.all(reference.members.map(load)),
        decisions = await Promise.all(reference.decisions.map(load));
      const sources: GroupUseReview["sources"] = [];
      for (const target of [...members, ...decisions, ...(use ? [use] : [])]) {
        const quotes = new Map<string, EvidenceRef>(),
          seen = new Set<string>();
        const visit = async (r: MemoryRecord) => {
          if (seen.has(r.id)) return;
          seen.add(r.id);
          for (const source of r.sourceRefs) {
            const capture = await memory.getCapture(actor, source.captureId);
            if (
              capture.scope !== request.scope ||
              capture.revision !== source.revision ||
              (capture.audioOrigin && !capture.audioOrigin.current) ||
              !exactQuote(capture.data.text, source)
            )
              fail(409, "原文已变化，请重新读取。", "group_review_conflict");
            const key = hash(source);
            quotes.set(key, source);
            allQuotes.set(key, source);
            if (
              allQuotes.size > 32 ||
              [...allQuotes.values()].reduce(
                (sum, q) => sum + q.quote.length,
                0,
              ) > 48000
            )
              fail(
                409,
                "完整原文超过本次核对容量，不能截断确认。",
                "group_review_limit",
              );
          }
          for (const dep of r.derivedFrom) await visit(await load(dep));
        };
        await visit(target);
        if (!quotes.size)
          fail(409, "组依据缺少可核对的原文。", "group_review_conflict");
        sources.push({
          target: { objectId: target.id, revision: target.revision },
          quotes: [...quotes.values()],
        });
      }
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "对照期间读取已过期，请重新读取。", "group_review_conflict");
      return {
        policyVersion: "group-owner-review-1",
        scope: request.scope,
        writeEpoch: request.writeEpoch,
        contextId: request.context.contextId,
        action: request.action,
        reference,
        members,
        decisions,
        sources,
        ...(use ? { use } : {}),
      };
    });
  }

  /** Internal lifecycle hook for bulk source mutations such as audio revision. */
  async reconcileGroupUses(actor: Actor, scope: string): Promise<void> {
    requireOperation(actor, "manage");
    requireScope(actor, scope);
    await this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, scope, "manage");
      await this.retireChangedGroupUses(tx, actor, scope);
    });
  }

  /** Irreversible reference retirement. Keeps reported intent and exact historical dependencies. */
  private async retireChangedGroupUses(
    tx: Database,
    actor: Actor,
    scope: string,
  ) {
    const rows = await tx.query<MemoryRow>(
      `SELECT * FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND payload->>'kind'='group_use' AND payload->>'status'='active' ORDER BY id LIMIT 129`,
      [actor.ownerId, scope],
    );
    if (!rows.rows.length) return;
    if (rows.rows.length > 128)
      fail(409, "组引用使用超出有界范围。", "group_use_limit");
    let remaining = rows.rows;
    while (remaining.length) {
      const view = await new MemoryService(tx).getIdentityView(actor, scope);
      const keep: MemoryRow[] = [];
      let changed = false;
      for (const row of remaining) {
        if (row.payload.kind !== "group_use") continue;
        const reference = row.payload.reference;
        if (
          view.complete &&
          view.groups.some((g) => hash(g.ref) === hash(reference)) &&
          (await this.trace(tx, actor.ownerId, row, scope)).valid
        ) {
          keep.push(row);
          continue;
        }
        await this.retireGroupUse(tx, actor, row, "group_changed");
        changed = true;
      }
      if (!changed) return;
      remaining = keep;
    }
  }

  private async retireGroupUse(
    tx: Database,
    actor: Actor,
    row: MemoryRow,
    reason: "owner_withdrawal" | "group_changed",
    event?: MemoryRef,
  ): Promise<CommitReceipt> {
    if (row.payload.kind !== "group_use" || row.payload.status !== "active")
      fail(409, "此组引用使用已退出。", "group_use_conflict");
    const next: MemoryRow = {
      ...row,
      revision: row.revision + 1,
      payload: {
        ...row.payload,
        status: "retired",
        exitReason: reason,
        ...(event ? { withdrawalEvent: event } : {}),
      },
      derived_from: event ? [...row.derived_from, event] : row.derived_from,
    };
    if (next.derived_from.length > 32)
      fail(409, "使用依据超过容量。", "group_use_limit");
    const key = `group-exit:${hash([row.id, row.revision, reason, event ?? null])}`;
    const receipt = await this.publish(
      tx,
      actor.ownerId,
      key,
      hash(next),
      "retire_group_use",
      row.id,
      next.revision,
      row.scope,
    );
    next.commit_sequence = receipt.sequence;
    await recordBoundLegacyMutation(tx, actor.ownerId, "memory", row.id, false);
    await tx.query(
      `UPDATE pcl_objects SET revision=$3,payload=$4::jsonb,derived_from=$5::jsonb,commit_sequence=$6 WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [
        actor.ownerId,
        row.id,
        next.revision,
        JSON.stringify(next.payload),
        JSON.stringify(next.derived_from),
        receipt.sequence,
      ],
    );
    await tx.query(
      `INSERT INTO pcl_object_versions(dataset_id,owner_id,object_id,revision,snapshot,commit_sequence) VALUES (${activeDatasetSql},$1,$2,$3,$4::jsonb,$5)`,
      [
        actor.ownerId,
        row.id,
        next.revision,
        JSON.stringify(record(next, false)),
        receipt.sequence,
      ],
    );
    return receipt;
  }

  async recordGroupUse(
    actor: Actor,
    input: GroupUseRequest,
    options: { now?: () => Date } = {},
  ): Promise<GroupUseReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(groupUseRequestSchema, input);
    const inputHash = hash({ operation: "group_use", request });
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay)
        return {
          decision: replay,
          result: { objectId: replay.entityId, revision: replay.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      if (
        (await new ContextService(tx, options).validate(actor, request.context))
          .status !== "current"
      )
        fail(409, "读取已失效，请重新核对完整组。", "group_use_conflict");
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: { selectedRefs: MemoryRef[] };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      const required =
        request.action === "register"
          ? [...request.reference.members, ...request.reference.decisions]
          : [request.use];
      if (
        !read ||
        read.scope !== request.scope ||
        required.some(
          (r) =>
            !read.manifest.selectedRefs.some(
              (s) => s.objectId === r.objectId && s.revision === r.revision,
            ),
        )
      )
        fail(409, "完整组或使用记录不在准确读取中。", "group_use_conflict");
      const memory = new MemoryService(tx);
      const original =
        request.action === "withdraw"
          ? await this.memory(tx, actor.ownerId, request.use.objectId)
          : undefined;
      if (
        request.action === "withdraw" &&
        (!original ||
          original.scope !== request.scope ||
          original.revision !== request.use.revision ||
          original.payload.kind !== "group_use" ||
          original.payload.status !== "active" ||
          !(await this.trace(tx, actor.ownerId, original, request.scope)).valid)
      )
        fail(409, "组引用已变化或退出。", "group_use_conflict");
      if (request.action === "register") {
        const view = await memory.getIdentityView(actor, request.scope);
        if (
          request.reference.scope !== request.scope ||
          !view.complete ||
          !view.groups.some((g) => hash(g.ref) === hash(request.reference))
        )
          fail(
            409,
            "须选择当前完整、无冲突的准确组。",
            "group_reference_conflict",
          );
        // Leave one dependency slot for an explicit withdrawal report.
        if (required.length > 30)
          fail(409, "组的完整依据超过容量，不能截断使用。", "group_use_limit");
        const currentUses = await tx.query<{ payload: GroupUsePayload }>(
          `SELECT payload FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND payload->>'kind'='group_use' AND payload->>'status'='active' LIMIT 129`,
          [actor.ownerId, request.scope],
        );
        if (currentUses.rows.length >= 128)
          fail(409, "组引用使用超过有界范围。", "group_use_limit");
        if (
          currentUses.rows.some(
            (r) => hash(r.payload.reference) === hash(request.reference),
          )
        )
          fail(409, "此准确组已有活动使用记录。", "group_use_duplicate");
      }
      const prefix = `group-use:${hash([actor.ownerId, request.idempotencyKey])}`;
      const now = (options.now?.() ?? new Date()).toISOString();
      const text = `本人报告组引用${request.action === "register" ? "使用" : "撤销"}\n本人说明：${request.statement}\n只核对准确范围内组引用的可用性，不确认责任、本人归因、第三方同意或现实轮次；未独立核验。`;
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text,
          speaker: "user",
          occurredAt: now,
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人核对组引用使用",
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
      const eventRef = { objectId: event.entityId, revision: event.revision };
      const result =
        request.action === "withdraw"
          ? await memory.retireGroupUse(
              tx,
              actor,
              original!,
              "owner_withdrawal",
              eventRef,
            )
          : await memory.commitMemoryWrite(
              actor,
              {
                scope: request.scope,
                payload: {
                  kind: "group_use",
                  usePolicy: "reference_eligibility_only",
                  subject: "本人核对的组引用使用",
                  value: request.statement,
                  reference: request.reference,
                  status: "active",
                  decisionEvent: eventRef,
                  epistemicKind: "reported",
                  confidence: {
                    band: "medium",
                    reasons: [
                      "本人指定完整当前组引用；不确认成员属性、责任或轮次。",
                    ],
                  },
                },
                sourceRefs: [],
                derivedFrom: [...required, eventRef],
                idempotencyKey: `${prefix}:result`,
              },
              false,
              false,
              false,
              true,
            );
      const decision = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "group_use",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "保存期间读取已过期，请重新读取。", "group_use_conflict");
      return {
        decision,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  private async responsibilityReview(
    tx: Database,
    actor: Actor,
    request: InspectFutureResponsibility,
    options: { now?: () => Date },
  ): Promise<{
    preview: FutureResponsibilityReview;
    expiresAt: Date | string;
  }> {
    await requireOwnerRoute(
      tx,
      actor.ownerId,
      "internal_pcl",
      request.writeEpoch,
    );
    await lockOwner(tx, actor.ownerId);
    await authorizeScope(tx, actor, request.scope, "manage");
    const { ContextService } = await import("./context");
    if (
      (await new ContextService(tx, options).validate(actor, request.context))
        .status !== "current"
    )
      fail(409, "读取已失效，请重新核对责任原文。", "responsibility_conflict");
    const read = (
      await tx.query<{
        scope: string;
        expires_at: Date | string;
        manifest: { selectedRefs: MemoryRef[] };
      }>(
        `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, request.context.contextId],
      )
    ).rows[0];
    const required = [
      request.target,
      request.mention,
      ...(request.groupUse ? [request.groupUse] : []),
    ];
    if (
      !read ||
      read.scope !== request.scope ||
      required.some(
        (r) =>
          !read.manifest.selectedRefs.some(
            (s) => s.objectId === r.objectId && s.revision === r.revision,
          ),
      )
    )
      fail(
        409,
        "事项与责任依据不在当前完整读取中。",
        "responsibility_conflict",
      );
    const memory = new MemoryService(tx);
    const exact = async (ref: MemoryRef) => {
      const record = await memory.getMemory(actor, ref.objectId);
      if (
        record.scope !== request.scope ||
        record.revision !== ref.revision ||
        record.superseded ||
        !record.dependenciesValid
      )
        fail(409, "责任依据已变化。", "responsibility_conflict");
      return record;
    };
    const target = await exact(request.target);
    const binding = await exact(request.mention);
    if (
      target.payload.kind !== "future_item" ||
      target.payload.status !== "open" ||
      !target.payload.terms ||
      binding.payload.kind !== "mention_binding" ||
      binding.payload.status !== "active" ||
      binding.payload.entityType !== "person"
    )
      fail(
        409,
        "须选择开放结构化事项和准确人物提及。",
        "responsibility_conflict",
      );
    const mention = binding.payload.mention;
    const member = await exact(binding.payload.target);
    if (
      member.payload.kind !== "entity" ||
      member.payload.entityType !== "person" ||
      !read.manifest.selectedRefs.some(
        (s) => s.objectId === member.id && s.revision === member.revision,
      )
    )
      fail(409, "来源人物未在当前读取中。", "responsibility_conflict");
    const rawTarget = await this.memory(tx, actor.ownerId, target.id);
    const roots = await this.trace(
      tx,
      actor.ownerId,
      rawTarget!,
      request.scope,
    );
    if (!roots.roots.has(`${mention.captureId}@${mention.revision}`))
      fail(
        400,
        "所选位置不属于此事项的原始来源，不能自动套用责任。",
        "unrelated_responsibility_mention",
      );
    const capture = await this.capture(tx, actor.ownerId, mention.captureId);
    if (
      !capture ||
      capture.revision !== mention.revision ||
      !exactQuote(capture.data.text, mention)
    )
      fail(409, "原文位置或版本已变化。", "responsibility_conflict");
    const mentionPreview = await memory.inspectMentionBinding(
      actor,
      {
        scope: request.scope,
        writeEpoch: request.writeEpoch,
        context: request.context,
        action: "revoke",
        binding: request.mention,
      },
      options,
    );
    let group: GroupUseReview | undefined;
    if (request.groupUse) {
      const use = await exact(request.groupUse);
      if (
        use.payload.kind !== "group_use" ||
        use.payload.status !== "active" ||
        !use.payload.reference.members.some(
          (r) => r.objectId === member.id && r.revision === member.revision,
        )
      )
        fail(409, "该人物不在准确当前组使用中。", "responsibility_conflict");
      group = await memory.inspectGroupUse(
        actor,
        {
          scope: request.scope,
          writeEpoch: request.writeEpoch,
          context: request.context,
          action: "register",
          reference: use.payload.reference,
        },
        options,
      );
      if (
        group.members.some(
          (r) =>
            r.payload.kind !== "entity" || r.payload.entityType !== "person",
        )
      )
        fail(
          400,
          "责任组必须完整由人物成员构成。",
          "invalid_responsibility_basis",
        );
      if (
        !group.use ||
        group.use.id !== use.id ||
        group.use.revision !== use.revision
      )
        fail(409, "准确组使用已变化。", "responsibility_conflict");
    }
    if (
      (options.now?.() ?? new Date()).getTime() >=
      new Date(read.expires_at).getTime()
    )
      fail(409, "核对期间读取已过期。", "responsibility_conflict");
    return {
      preview: {
        policyVersion: "future-responsibility-1",
        scope: request.scope,
        writeEpoch: request.writeEpoch,
        contextId: request.context.contextId,
        target,
        binding,
        member,
        memberSources: mentionPreview.targetSources,
        mention,
        source: {
          captureId: capture.id,
          revision: capture.revision,
          ...mentionExcerpt(capture.data.text, mention.textRange),
        },
        ...(group ? { group } : {}),
      },
      expiresAt: read.expires_at,
    };
  }

  async inspectFutureResponsibility(
    actor: Actor,
    input: InspectFutureResponsibility,
    options: { now?: () => Date } = {},
  ): Promise<FutureResponsibilityReview> {
    this.requireReviewOwner(actor);
    const request = parse(inspectResponsibilitySchema, input);
    return this.db.transaction(
      async (tx) =>
        (await this.responsibilityReview(tx, actor, request, options)).preview,
    );
  }

  async reviewFutureResponsibility(
    actor: Actor,
    input: ReviewFutureResponsibility,
    options: { now?: () => Date } = {},
  ): Promise<FutureResponsibilityReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(reviewResponsibilitySchema, input);
    const inputHash = hash({
      operation: "review_future_responsibility",
      request,
    });
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const existing = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (existing)
        return {
          decision: existing,
          result: { objectId: existing.entityId, revision: existing.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      const { preview, expiresAt } = await this.responsibilityReview(
        tx,
        actor,
        request,
        options,
      );
      const original = preview.target;
      if (
        original.payload.kind !== "future_item" ||
        !original.payload.terms ||
        preview.binding.payload.kind !== "mention_binding"
      )
        fail(409, "事项或提及已变化。", "responsibility_conflict");
      const text = `本人核对事项责任字段\n性质：仅纠正记录理解，不确认现实接手、本人身份、第三方同意或完成。\n选择：${request.groupUse ? "完整组，成员归属保持未决" : "此处原文指代的来源人物"}\n本人说明：${request.statement}\n证据等级：本人报告，未独立核验。`;
      const prefix = `responsibility:${hash([actor.ownerId, request.idempotencyKey])}`;
      const memory = new MemoryService(tx);
      const now = (options.now?.() ?? new Date()).toISOString();
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text,
          speaker: "user",
          occurredAt: now,
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人核对责任字段",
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
      const decisionEvent = {
        objectId: event.entityId,
        revision: event.revision,
      };
      const basis = {
        policyVersion: "future-responsibility-1" as const,
        mention: request.mention,
        decisionEvent,
        ...(request.groupUse
          ? {
              group: {
                use: request.groupUse,
                reference: preview.group!.reference,
              },
            }
          : {}),
      };
      const previousBasis = original.payload.terms.responsible.basis;
      const replacedBasisIds = new Set(
        [
          previousBasis?.mention.objectId,
          previousBasis?.group?.use.objectId,
          original.payload.terms.handoverBasis?.member.objectId,
        ].filter(Boolean),
      );
      const originalTerms = original.payload.terms;
      const deps = new Map(
        [
          ...original.derivedFrom.filter(
            (r) =>
              !replacedBasisIds.has(r.objectId) ||
              [
                originalTerms.responsible.entity?.objectId,
                originalTerms.project?.objectId,
                originalTerms.recipient?.objectId,
              ].includes(r.objectId),
          ),
          request.mention,
          preview.binding.payload.target,
          ...(request.groupUse ? [request.groupUse] : []),
          decisionEvent,
        ].map((r) => [
          r.objectId,
          { objectId: r.objectId, revision: r.revision },
        ]),
      );
      if (deps.size > 32)
        fail(
          409,
          "事项依据超出完整依赖容量，请缩小核对范围。",
          "responsibility_capacity",
        );
      const originalPayload = { ...original.payload };
      delete originalPayload.lineage;
      const result = await memory.commitMemoryWrite(
        actor,
        {
          scope: request.scope,
          payload: {
            ...originalPayload,
            value: `本人核对责任（未独立核验）：${request.statement}`,
            terms: {
              ...original.payload.terms,
              responsible: {
                entity: request.groupUse
                  ? null
                  : preview.binding.payload.target,
                attribution: request.groupUse ? "unresolved" : "other",
                basis,
              },
              changeAuthority: "unresolved",
              completionEvidence: "unresolved",
              requirementsBasis: undefined,
              handoverBasis: undefined,
            },
            epistemicKind: "reported",
            confidence: {
              band: "medium",
              reasons: ["准确原文位置与本人字段核对；不确认现实接手或同意。"],
            },
          },
          transition: { kind: "source_correction", prior: request.target },
          sourceRefs: original.sourceRefs,
          derivedFrom: [...deps.values()],
          idempotencyKey: `${prefix}:result`,
        },
        false,
        false,
        false,
        false,
        true,
      );
      const decision = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "review_future_responsibility",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(expiresAt).getTime()
      )
        fail(
          409,
          "保存期间读取已过期，请重新读取。",
          "responsibility_conflict",
        );
      return {
        decision,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  private requireReviewOwner(actor: Actor) {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      fail(403, "请通过本人工作台核对。", "operation_denied");
  }

  private async candidateReview(
    tx: Database,
    actor: Actor,
    scope: string,
    target: MemoryRef,
    head: LayerHead,
    existingFields = false,
    purpose:
      "existing_fields" | "requirements" | "handover" = "existing_fields",
    additionalRoots: MemoryRef[] = [],
  ): Promise<FutureCandidateReview> {
    await authorizeScope(tx, actor, scope, "read");
    const memory = new MemoryService(tx);
    const current = await memory.getMemory(actor, target.objectId);
    if (
      current.scope !== scope ||
      current.revision !== target.revision ||
      !current.dependenciesValid ||
      current.superseded
    )
      fail(409, "事项或来源已变化，请重新核对。", "future_review_conflict");
    if (
      current.payload.kind !== "future_item" ||
      current.payload.status !== "open" ||
      !current.payload.terms
    )
      fail(
        409,
        "此入口只核对当前开放的结构化事项。",
        "future_review_ineligible",
      );
    const terms = current.payload.terms;
    const untouched =
      terms.occurrenceStatus === "unresolved" &&
      !terms.responsible.basis &&
      !terms.requirementsBasis &&
      !terms.handoverBasis &&
      terms.responsible.attribution === "unresolved" &&
      terms.changeAuthority === "unresolved";
    if (existingFields ? untouched : !untouched)
      fail(
        409,
        existingFields
          ? "请先通过候选核对明确这项记录。"
          : "此入口仅核对归属、轮次和权威未决的开放候选。",
        "future_review_ineligible",
      );
    const seen = new Map<string, MemoryRecord>(),
      sources = new Map<string, EvidenceRef>();
    async function visit(record: MemoryRecord) {
      if (seen.has(record.id)) return;
      if (seen.size >= 64)
        fail(409, "事项依据过大，请先缩小核对范围。", "future_review_limit");
      seen.set(record.id, record);
      for (const evidence of record.sourceRefs) {
        const capture = await memory.getCapture(actor, evidence.captureId);
        if (
          capture.scope !== scope ||
          capture.revision !== evidence.revision ||
          (capture.audioOrigin && !capture.audioOrigin.current) ||
          !capture.data.text.includes(evidence.quote)
        )
          fail(409, "来源版本已变化。", "future_review_conflict");
        sources.set(
          `${evidence.captureId}@${evidence.revision}:${evidence.quote}`,
          evidence,
        );
        if (
          sources.size > 16 ||
          [...sources.values()].reduce(
            (sum, ref) => sum + ref.quote.length,
            0,
          ) > 32000
        )
          fail(409, "事项引文过大，请先缩小核对范围。", "future_review_limit");
      }
      for (const ref of record.derivedFrom) {
        const dependency = await memory.getMemory(actor, ref.objectId);
        if (
          dependency.scope !== scope ||
          dependency.revision !== ref.revision ||
          !dependency.dependenciesValid ||
          dependency.superseded
        )
          fail(409, "事项依据已变化。", "future_review_conflict");
        await visit(dependency);
      }
    }
    await visit(current);
    for (const ref of additionalRoots) {
      const extra = await memory.getMemory(actor, ref.objectId);
      if (
        extra.scope !== scope ||
        extra.revision !== ref.revision ||
        !extra.dependenciesValid ||
        extra.superseded
      )
        fail(409, "所选对象已变化。", "handover_conflict");
      await visit(extra);
    }
    if (!sources.size)
      fail(409, "缺少可核验的原文。", "future_review_conflict");
    const values = [...sources.values()];
    return {
      policyVersion: "future-owner-review-1",
      writeEpoch: head.writeEpoch,
      target: current,
      sources: values,
      token: hash({
        policy: "future-owner-review-1",
        purpose: existingFields ? purpose : "candidate",
        ownerId: actor.ownerId,
        scope,
        head,
        target: current,
        dependencies: [...seen.values()],
        sources: values,
      }),
    };
  }

  async inspectFutureCandidate(
    actor: Actor,
    input: { scope: string; target: MemoryRef },
  ): Promise<FutureCandidateReview> {
    this.requireReviewOwner(actor);
    const parsed = parse(futureReviewTargetSchema, input);
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      return this.candidateReview(tx, actor, parsed.scope, parsed.target, head);
    });
  }

  async reviewFutureCandidate(
    actor: Actor,
    input: ReviewFutureCandidate,
    options: { now?: () => Date } = {},
  ): Promise<FutureCandidateReviewReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(reviewFutureCandidateSchema, input);
    const inputHash = hash({ operation: "review_future_candidate", request });
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      const head = await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const existing = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (existing)
        return {
          review: existing,
          result: { objectId: existing.entityId, revision: existing.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      const preview = await this.candidateReview(
        tx,
        actor,
        request.scope,
        request.target,
        head,
      );
      if (preview.token !== request.reviewToken)
        fail(409, "核对材料已变化，请重新查看。", "future_review_conflict");
      const context = new ContextService(tx, options);
      if ((await context.validate(actor, request.context)).status !== "current")
        fail(409, "当前读取已失效，请重新读取。", "future_review_conflict");
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: { selectedRefs: MemoryRef[] };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      if (
        !read ||
        read.scope !== request.scope ||
        !read.manifest.selectedRefs.some(
          (r) =>
            r.objectId === request.target.objectId &&
            r.revision === request.target.revision,
        )
      )
        fail(409, "此事项不在当前读取中。", "future_review_conflict");
      const original = preview.target;
      if (original.payload.kind !== "future_item" || !original.payload.terms)
        fail(409, "事项类型已变化。", "future_review_conflict");
      const personal =
        request.responsibility === "self" &&
        request.occurrence === "this_item" &&
        ["plan", "intention"].includes(request.strength);
      if (
        (request.changeAuthority === "self" && !personal) ||
        (request.completionEvidence === "user_report" &&
          (!personal ||
            request.changeAuthority !== "self" ||
            !request.completionCriterion))
      )
        fail(
          400,
          "本人单方变更或报告完成仅适用于标准明确的本轮个人计划。",
          "invalid_review_authority",
        );
      if (
        request.responsibility === "source_person" &&
        !original.payload.terms.responsible.entity
      )
        fail(
          400,
          "候选没有精确的来源人物，不能按名字猜测。",
          "invalid_entity_ref",
        );
      if (
        request.deadline &&
        fixedOffsetMinutes(request.deadline.timezone) === null
      )
        fail(400, "日期须选择有效固定时区偏移。", "invalid_review_time");
      const text = futureCandidateReviewText(request);
      const prefix = `future-review:${hash([actor.ownerId, request.idempotencyKey])}`;
      const now = (options.now?.() ?? new Date()).toISOString();
      const memory = new MemoryService(tx);
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text,
          occurredAt: now,
          speaker: "user",
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人核对事项记录",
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
      const eventRef = { objectId: event.entityId, revision: event.revision };
      const confidence = {
        band: "medium" as const,
        reasons: ["本人明确核对记录；原始表达及报告均保留，未独立核验。"],
      };
      const deps = [...original.derivedFrom, eventRef];
      let responsible = original.payload.terms.responsible.entity;
      if (request.responsibility === "self") {
        const person = await memory.commitMemory(actor, {
          scope: request.scope,
          payload: {
            kind: "entity",
            entityType: "person",
            label: "本人（此项责任）",
            epistemicKind: "reported",
            confidence,
          },
          sourceRefs: [],
          derivedFrom: [eventRef],
          idempotencyKey: `${prefix}:self`,
        });
        responsible = {
          type: "member_ref",
          objectId: person.entityId,
          revision: person.revision,
        };
        deps.push({ objectId: person.entityId, revision: person.revision });
      } else if (request.responsibility === "unresolved") responsible = null;
      const time = request.deadline
        ? interpretTime({
            expression: request.deadline.expression,
            timezone: request.deadline.timezone,
            anchor: null,
            source: {
              captureId: capture.entityId,
              revision: capture.revision,
              quote: text,
            },
          })
        : null;
      if (time && time.status !== "resolved")
        fail(400, "日期还不能确定，请保留未知。", "invalid_review_time");
      const terms = {
        ...original.payload.terms,
        responsible: {
          entity: responsible,
          attribution:
            request.responsibility === "source_person"
              ? ("other" as const)
              : request.responsibility === "self"
                ? ("self" as const)
                : ("unresolved" as const),
        },
        strength: request.strength,
        changeAuthority: request.changeAuthority,
        completionCriterion: request.completionCriterion,
        completionEvidence: request.completionEvidence,
        time,
      };
      if (request.occurrence === "this_item") delete terms.occurrenceStatus;
      const result = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "future_item",
          subject: original.payload.subject,
          value: `本人核对记录（未独立核验）：${request.statement}`,
          status: "open",
          dueAt: time?.instant ?? null,
          terms,
          epistemicKind: "reported",
          confidence,
        },
        transition: { kind: "source_correction", prior: request.target },
        sourceRefs: [],
        derivedFrom: deps,
        idempotencyKey: `${prefix}:result`,
      });
      const review = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "review_future_candidate",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "核对期间读取已过期，请重新读取。", "future_review_conflict");
      return {
        review,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  private async handoverReview(
    tx: Database,
    actor: Actor,
    request: InspectFutureHandover,
    head: LayerHead,
    options: { now?: () => Date },
  ): Promise<FutureHandoverReview> {
    const read = await this.requireFieldContext(tx, actor, request, options);
    if (
      !read.manifest.selectedRefs.some(
        (r) =>
          r.objectId === request.member.objectId &&
          r.revision === request.member.revision,
      )
    )
      fail(409, "拟接手对象不在当前读取中。", "handover_conflict");
    const preview = await this.candidateReview(
      tx,
      actor,
      request.scope,
      request.target,
      head,
      true,
      "handover",
      [request.member],
    );
    if (
      preview.target.payload.kind !== "future_item" ||
      preview.target.payload.terms?.occurrenceStatus === "unresolved"
    )
      fail(409, "须先明确此事项的当前现实轮次。", "handover_ineligible");
    const member = await new MemoryService(tx).getMemory(
      actor,
      request.member.objectId,
    );
    if (
      member.payload.kind !== "entity" ||
      member.payload.entityType !== "person"
    )
      fail(
        400,
        "须明确选择具体来源人物，不以组或代表代替。",
        "handover_member_invalid",
      );
    await this.requireFieldContext(tx, actor, request, options);
    return {
      ...preview,
      policyVersion: "future-handover-report-1",
      purpose: "handover",
      member,
    };
  }
  async inspectFutureHandover(
    actor: Actor,
    input: InspectFutureHandover,
    options: { now?: () => Date } = {},
  ): Promise<FutureHandoverReview> {
    this.requireReviewOwner(actor);
    const request = parse(inspectHandoverSchema, input);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      const head = await lockOwner(tx, actor.ownerId);
      return this.handoverReview(tx, actor, request, head, options);
    });
  }
  async reportFutureHandover(
    actor: Actor,
    input: ReviewFutureHandover,
    options: { now?: () => Date } = {},
  ): Promise<FutureHandoverReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(reviewHandoverSchema, input),
      inputHash = hash({ operation: "report_future_handover", request });
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      const head = await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay)
        return {
          decision: replay,
          result: { objectId: replay.entityId, revision: replay.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      const read = await this.requireFieldContext(tx, actor, request, options),
        preview = await this.handoverReview(tx, actor, request, head, options);
      if (preview.token !== request.reviewToken)
        fail(409, "接手报告依据已变化，请重新核对。", "handover_conflict");
      const original = preview.target;
      if (original.payload.kind !== "future_item" || !original.payload.terms)
        fail(409, "事项已变化。", "handover_conflict");
      const memory = new MemoryService(tx),
        prefix = `future-handover:${hash([actor.ownerId, request.idempotencyKey])}`,
        text = handoverReportPrefix(request) + request.statement,
        now = (options.now?.() ?? new Date()).toISOString();
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text,
          occurredAt: now,
          speaker: "user",
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人报告现实接手",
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
      const decisionEvent = {
          objectId: event.entityId,
          revision: event.revision,
        },
        handoverBasis = {
          policyVersion: "future-handover-report-1" as const,
          member: request.member,
          decisionEvent,
          effectiveAt: request.effectiveAt,
          acceptance: request.acceptance,
          originalRelease: request.originalRelease,
          releaseCondition: request.releaseCondition,
          evidenceKind: "user_report" as const,
          independentVerification: false as const,
        };
      const oldMember = original.payload.terms.handoverBasis?.member.objectId,
        keptMembers = new Set([
          original.payload.terms.responsible.entity?.objectId,
          original.payload.terms.project?.objectId,
          original.payload.terms.recipient?.objectId,
        ]);
      const deps = new Map(
        [
          ...original.derivedFrom.filter(
            (r) => r.objectId !== oldMember || keptMembers.has(r.objectId),
          ),
          request.member,
          decisionEvent,
        ].map((r) => [r.objectId, r]),
      );
      if (deps.size > 32)
        fail(409, "接手报告依据超过完整依赖容量。", "handover_capacity");
      const originalPayload = { ...original.payload };
      delete originalPayload.lineage;
      const result = await memory.commitMemoryWrite(
        actor,
        {
          scope: request.scope,
          payload: {
            ...originalPayload,
            value: `本人报告现实接手（未核实，原责任保留）：${request.statement}`,
            terms: { ...original.payload.terms, handoverBasis },
            epistemicKind: "reported",
            confidence: {
              band: "medium",
              reasons: ["仅本人报告；拟接手与解除仍待核实，原责任保留。"],
            },
          },
          transition: { kind: "source_correction", prior: request.target },
          sourceRefs: original.sourceRefs,
          derivedFrom: [...deps.values()],
          idempotencyKey: `${prefix}:result`,
        },
        false,
        false,
        false,
        false,
        false,
        false,
        true,
      );
      const decision = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "report_future_handover",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "保存期间读取已过期。", "handover_conflict");
      return {
        decision,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  async inspectFutureRequirements(
    actor: Actor,
    input: InspectFutureRequirements,
    options: { now?: () => Date } = {},
  ): Promise<FutureRequirementsReview> {
    this.requireReviewOwner(actor);
    const request = parse(inspectRequirementsSchema, input);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      const head = await lockOwner(tx, actor.ownerId);
      await this.requireFieldContext(tx, actor, request, options);
      const preview = await this.requirementsReview(tx, actor, request, head);
      await this.requireFieldContext(tx, actor, request, options);
      return preview;
    });
  }
  private async requirementsReview(
    tx: Database,
    actor: Actor,
    request: InspectFutureRequirements,
    head: LayerHead,
  ): Promise<FutureRequirementsReview> {
    const preview = await this.candidateReview(
      tx,
      actor,
      request.scope,
      request.target,
      head,
      true,
      "requirements",
    );
    if (
      preview.target.payload.kind !== "future_item" ||
      preview.target.payload.terms?.responsible.attribution === "self"
    )
      fail(
        409,
        "此入口只声明已核对非本人或组事项的证据要求。",
        "requirements_ineligible",
      );
    return {
      ...preview,
      policyVersion: "future-requirements-1",
      purpose: "requirements",
    };
  }
  async reviewFutureRequirements(
    actor: Actor,
    input: ReviewFutureRequirements,
    options: { now?: () => Date } = {},
  ): Promise<FutureRequirementsReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(reviewRequirementsSchema, input),
      inputHash = hash({ operation: "review_future_requirements", request });
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      const head = await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay)
        return {
          decision: replay,
          result: { objectId: replay.entityId, revision: replay.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      const read = await this.requireFieldContext(tx, actor, request, options),
        preview = await this.requirementsReview(tx, actor, request, head);
      if (preview.token !== request.reviewToken)
        fail(409, "声明材料已变化，请重新对照原文。", "requirements_conflict");
      const original = preview.target;
      if (original.payload.kind !== "future_item" || !original.payload.terms)
        fail(409, "事项已变化。", "requirements_conflict");
      const memory = new MemoryService(tx),
        prefix = `future-requirements:${hash([actor.ownerId, request.idempotencyKey])}`,
        text = requirementsReportPrefix(request) + request.statement,
        now = (options.now?.() ?? new Date()).toISOString();
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text,
          occurredAt: now,
          speaker: "user",
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人声明外部事项证据要求",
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
      const decisionEvent = {
          objectId: event.entityId,
          revision: event.revision,
        },
        requirementsBasis = {
          policyVersion: "future-requirements-1" as const,
          decisionEvent,
          changeAuthority: request.changeAuthority,
          completionEvidence: request.completionEvidence,
          evidenceKind: "user_report" as const,
          independentVerification: false as const,
        };
      const result = await memory.commitMemoryWrite(
        actor,
        {
          scope: request.scope,
          payload: {
            kind: "future_item",
            subject: original.payload.subject,
            value: `本人声明证据要求（未独立核验）：${request.statement}`,
            status: "open",
            dueAt: original.payload.dueAt,
            terms: {
              ...original.payload.terms,
              requirementsBasis,
              changeAuthority: request.changeAuthority,
              completionEvidence: request.completionEvidence,
            },
            epistemicKind: "reported",
            confidence: {
              band: "medium",
              reasons: ["本人声明证据要求；不证明接手、同意、回执成立或完成。"],
            },
          },
          transition: { kind: "source_correction", prior: request.target },
          sourceRefs: original.sourceRefs,
          derivedFrom: [...original.derivedFrom, decisionEvent],
          idempotencyKey: `${prefix}:result`,
        },
        false,
        false,
        false,
        false,
        false,
        true,
      );
      const decision = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "review_future_requirements",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "保存期间读取已过期，请重新读取。", "requirements_conflict");
      return {
        decision,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  async inspectFutureFields(
    actor: Actor,
    input: InspectFutureFields,
    options: { now?: () => Date } = {},
  ): Promise<FutureFieldReview> {
    this.requireReviewOwner(actor);
    const request = parse(inspectFutureFieldsSchema, input);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      const head = await lockOwner(tx, actor.ownerId);
      await this.requireFieldContext(tx, actor, request, options);
      const preview = await this.candidateReview(
        tx,
        actor,
        request.scope,
        request.target,
        head,
        true,
      );
      await this.requireFieldContext(tx, actor, request, options);
      return { ...preview, purpose: "existing_fields" };
    });
  }

  private async requireFieldContext(
    tx: Database,
    actor: Actor,
    request: InspectFutureFields,
    options: { now?: () => Date },
  ) {
    const { ContextService } = await import("./context");
    if (
      (await new ContextService(tx, options).validate(actor, request.context))
        .status !== "current"
    )
      fail(409, "读取已失效，请重新读取当前事项。", "future_field_conflict");
    const read = (
      await tx.query<{
        scope: string;
        expires_at: Date | string;
        manifest: { selectedRefs: MemoryRef[] };
      }>(
        `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, request.context.contextId],
      )
    ).rows[0];
    if (
      !read ||
      read.scope !== request.scope ||
      !read.manifest.selectedRefs.some(
        (r) =>
          r.objectId === request.target.objectId &&
          r.revision === request.target.revision,
      )
    )
      fail(409, "此事项不在当前读取中。", "future_field_conflict");
    return read;
  }

  async reviewFutureFields(
    actor: Actor,
    input: ReviewFutureFields,
    options: { now?: () => Date } = {},
  ): Promise<FutureFieldReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(reviewFutureFieldsSchema, input);
    const inputHash = hash({ operation: "review_future_fields", request });
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      const head = await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay)
        return {
          review: replay,
          result: { objectId: replay.entityId, revision: replay.revision },
          evidenceKind: "user_report",
          independentVerification: false,
        };
      const read = await this.requireFieldContext(tx, actor, request, options);
      const preview = await this.candidateReview(
        tx,
        actor,
        request.scope,
        request.target,
        head,
        true,
      );
      if (preview.token !== request.reviewToken)
        fail(409, "核对材料已变化，请重新查看。", "future_field_conflict");
      const original = preview.target;
      if (original.payload.kind !== "future_item" || !original.payload.terms)
        fail(409, "事项类型已变化。", "future_field_conflict");
      const oldTerms = original.payload.terms;
      const personal =
        !oldTerms.responsible.basis &&
        oldTerms.responsible.attribution === "self" &&
        request.occurrence === "this_item" &&
        ["plan", "intention"].includes(request.strength);
      if (
        (request.changeAuthority === "self" && !personal) ||
        (request.completionEvidence === "user_report" &&
          (!personal ||
            request.changeAuthority !== "self" ||
            !request.completionCriterion))
      )
        fail(
          400,
          "本人单方变更或报告完成仅适用于标准明确的本轮个人计划。",
          "invalid_review_authority",
        );
      if (
        (oldTerms.requirementsBasis &&
          (request.changeAuthority !== oldTerms.changeAuthority ||
            request.completionEvidence !== oldTerms.completionEvidence)) ||
        (oldTerms.responsible.basis &&
          !oldTerms.requirementsBasis &&
          (request.changeAuthority !== "unresolved" ||
            request.completionEvidence !== "unresolved"))
      )
        fail(
          400,
          "来源人物或组的权威及完成证据仍需专门核实，请保留未决。",
          "invalid_review_authority",
        );
      if (
        original.payload.terms.handoverBasis &&
        request.occurrence !== "this_item"
      )
        fail(
          409,
          "接手报告绑定当前现实轮次，请先更正接手报告。",
          "handover_occurrence_conflict",
        );
      const text = futureFieldReviewText(request);
      const prefix = `future-fields:${hash([actor.ownerId, request.idempotencyKey])}`;
      const now = (options.now?.() ?? new Date()).toISOString();
      const memory = new MemoryService(tx);
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text,
          occurredAt: now,
          speaker: "user",
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title: "本人核对现有事项字段",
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
      const terms = {
        ...oldTerms,
        strength: request.strength,
        changeAuthority: request.changeAuthority,
        completionCriterion: request.completionCriterion,
        completionEvidence: request.completionEvidence,
      };
      if (request.occurrence === "this_item") delete terms.occurrenceStatus;
      else terms.occurrenceStatus = "unresolved";
      const result = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "future_item",
          subject: original.payload.subject,
          value: `本人核对字段（未独立核验）：${request.statement}`,
          status: "open",
          dueAt: original.payload.dueAt,
          terms,
          epistemicKind: "reported",
          confidence: {
            band: "medium",
            reasons: ["本人核对记录理解；不证明接手、同意或完成。"],
          },
        },
        transition: { kind: "source_correction", prior: request.target },
        sourceRefs: original.sourceRefs,
        derivedFrom: [
          ...original.derivedFrom,
          { objectId: event.entityId, revision: event.revision },
        ],
        idempotencyKey: `${prefix}:result`,
      });
      const review = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "review_future_fields",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "保存期间读取已过期，请重新读取。", "future_field_conflict");
      return {
        review,
        result: { objectId: result.entityId, revision: result.revision },
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  async changeFutureDate(
    actor: Actor,
    input: ChangeFutureDate,
    options: { now?: () => Date } = {},
  ): Promise<FutureDateReceipt> {
    this.requireReviewOwner(actor);
    const request = parse(changeFutureDateSchema, input);
    const inputHash = hash({ operation: "change_future_date", request });
    const { ContextService } = await import("./context");
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        request.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, request.scope, "manage");
      const replay = await this.existing(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
      );
      if (replay)
        return {
          decision: replay,
          result: { objectId: replay.entityId, revision: replay.revision },
          mode: request.mode,
          evidenceKind: "user_report",
          independentVerification: false,
        };
      if (
        (await new ContextService(tx, options).validate(actor, request.context))
          .status !== "current"
      )
        fail(409, "读取已失效，请重新读取当前事项。", "future_date_conflict");
      const read = (
        await tx.query<{
          scope: string;
          expires_at: Date | string;
          manifest: { selectedRefs: MemoryRef[] };
        }>(
          `SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, request.context.contextId],
        )
      ).rows[0];
      if (
        !read ||
        read.scope !== request.scope ||
        !read.manifest.selectedRefs.some(
          (ref) =>
            ref.objectId === request.target.objectId &&
            ref.revision === request.target.revision,
        )
      )
        fail(409, "此事项不在当前读取中。", "future_date_conflict");
      const memory = new MemoryService(tx),
        target = await memory.getMemory(actor, request.target.objectId);
      if (
        target.scope !== request.scope ||
        target.revision !== request.target.revision ||
        !target.dependenciesValid ||
        target.superseded ||
        target.payload.kind !== "future_item" ||
        target.payload.status !== "open" ||
        !target.payload.terms ||
        target.payload.terms.occurrenceStatus === "unresolved"
      )
        fail(
          409,
          "事项、来源或轮次仍需核对，不能提交日期变化。",
          "future_date_conflict",
        );
      const prior = target.payload,
        oldTerms = prior.terms!;
      if (
        request.mode === "real_change" &&
        (oldTerms.responsible.attribution !== "self" ||
          !oldTerms.responsible.entity ||
          oldTerms.changeAuthority !== "self" ||
          !["plan", "intention"].includes(oldTerms.strength))
      )
        fail(
          409,
          "此安排需要对方同意，请保留原约定并提出新日期。",
          "agreement_required",
        );
      if (fixedOffsetMinutes(request.deadline.timezone) === null)
        fail(400, "日期须使用有效固定时区偏移。", "invalid_review_time");
      const extra = request.mode === "pending_agreement" ? 2 : 1;
      if (target.derivedFrom.length + extra > 32)
        fail(
          409,
          "事项依赖已达上限，不能删掉原依据来保存。",
          "future_date_limit",
        );
      const prefix = `future-date:${hash([actor.ownerId, request.idempotencyKey])}`,
        text = futureDateText(request),
        now = (options.now?.() ?? new Date()).toISOString();
      const capture = await memory.ingestCaptureWrite(
        actor,
        {
          scope: request.scope,
          streamId: prefix,
          sequence: 0,
          text,
          speaker: "user",
          occurredAt: now,
          idempotencyKey: `${prefix}:capture`,
        },
        false,
      );
      const event = await memory.commitMemory(actor, {
        scope: request.scope,
        payload: {
          kind: "event",
          title:
            request.mode === "source_correction"
              ? "本人纠正日期理解"
              : request.mode === "real_change"
                ? "本人调整计划日期"
                : "本人提出新日期",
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
      const time = interpretTime({
        expression: request.deadline.expression,
        timezone: request.deadline.timezone,
        anchor: null,
        source: {
          captureId: capture.entityId,
          revision: capture.revision,
          quote: text,
        },
      });
      if (time.status !== "resolved")
        fail(400, "新日期尚未确定，不能替换当前日期。", "invalid_review_time");
      const terms = { ...oldTerms, time },
        dependencies = [
          ...target.derivedFrom,
          { objectId: event.entityId, revision: event.revision },
        ];
      const confidence = {
        band: "medium" as const,
        reasons: ["本人明确登记日期变化；原始表达保留，未独立核验。"],
      };
      const result = await memory.commitMemory(actor, {
        scope: request.scope,
        ...(request.mode === "real_change"
          ? { objectId: target.id, baseRevision: target.revision }
          : {}),
        ...(request.mode !== "pending_agreement"
          ? { transition: { kind: request.mode, prior: request.target } }
          : {}),
        payload:
          request.mode === "pending_agreement"
            ? {
                kind: "future_change",
                subject: prior.subject,
                value: `待对方同意的新日期 ${request.deadline.expression}：${request.statement}`,
                target: request.target,
                proposedTerms: terms,
                status: "pending_agreement",
                epistemicKind: "reported",
                confidence,
              }
            : {
                kind: "future_item",
                subject: prior.subject,
                value: `${request.mode === "source_correction" ? "本人纠正日期理解" : "本人报告调整计划"}（未独立核验），日期 ${request.deadline.expression}：${request.statement}`,
                status: "open",
                dueAt: time.instant,
                terms,
                epistemicKind: "reported",
                confidence,
              },
        sourceRefs: [],
        derivedFrom:
          request.mode === "pending_agreement"
            ? [...dependencies, request.target]
            : dependencies,
        idempotencyKey: `${prefix}:result`,
      });
      const decision = await this.publish(
        tx,
        actor.ownerId,
        request.idempotencyKey,
        inputHash,
        "change_future_date",
        result.entityId,
        result.revision,
        request.scope,
      );
      if (
        (options.now?.() ?? new Date()).getTime() >=
        new Date(read.expires_at).getTime()
      )
        fail(409, "保存期间读取已过期，请重新读取。", "future_date_conflict");
      return {
        decision,
        result: { objectId: result.entityId, revision: result.revision },
        mode: request.mode,
        evidenceKind: "user_report",
        independentVerification: false,
      };
    });
  }

  private async targetReview(
    tx: Database,
    actor: Actor,
    scope: string,
    proposalRef: MemoryRef,
    head: LayerHead,
  ): Promise<FutureTargetReview> {
    const proposal = await this.memory(tx, actor.ownerId, proposalRef.objectId);
    if (!proposal) fail(404, "找不到变更提议。", "not_found");
    requireScope(actor, proposal.scope);
    if (
      proposal.scope !== scope ||
      proposal.revision !== proposalRef.revision ||
      !(await this.trace(tx, actor.ownerId, proposal, scope)).valid
    )
      fail(409, "变更提议已失效或不在当前范围。", "stale_proposal");
    if (
      proposal.payload.kind !== "assertion" ||
      proposal.payload.futureProposal?.status !== "needs_target"
    )
      fail(400, "该提议尚不能进入变更目标定位。", "invalid_future_proposal");
    const now = Date.now();
    if (
      (proposal.payload.validFrom &&
        Date.parse(proposal.payload.validFrom) > now) ||
      (proposal.payload.validUntil &&
        Date.parse(proposal.payload.validUntil) <= now)
    )
      fail(409, "提议不在当前有效区间。", "inactive_proposal");
    const rows = await tx.query<MemoryRow>(
      `SELECT id,scope,revision,payload,source_refs,derived_from,commit_sequence,superseded
       FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2
       AND superseded=false AND payload->>'kind'='future_item'
       AND payload->>'status'='open' AND payload->'terms' IS NOT NULL
       ORDER BY id LIMIT 101`,
      [actor.ownerId, scope],
    );
    const candidates: MemoryRecord[] = [];
    for (const row of rows.rows.slice(0, 100)) {
      if ((await this.trace(tx, actor.ownerId, row, scope)).valid)
        candidates.push(record(row, true));
    }
    const complete = rows.rows.length <= 100;
    return {
      scope,
      proposal: proposalRef,
      complete,
      selection: "explicit_target_required",
      candidates,
      token: hash({
        contract: "future-target-review-1",
        ownerId: actor.ownerId,
        scope,
        proposal: proposalRef,
        head,
        complete,
        candidates,
      }),
    };
  }

  async reviewFutureTargets(
    actor: Actor,
    input: { scope: string; proposal: MemoryRef },
  ): Promise<FutureTargetReview> {
    requireOperation(actor, "read");
    const parsed = parse(
      z.strictObject({ scope: nonempty(160), proposal: refSchema }),
      input,
    );
    requireScope(actor, parsed.scope);
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      return this.targetReview(tx, actor, parsed.scope, parsed.proposal, head);
    });
  }

  /** Explicit owner binding, followed by the same authority/evidence rules as any Memory write. */
  async resolveFutureDeadline(
    actor: Actor,
    input: ResolveFutureDeadline,
  ): Promise<FutureResolutionReceipt> {
    requireOperation(actor, "manage");
    const parsed = parse(deadlineResolutionSchema, input);
    requireScope(actor, parsed.scope);
    const { idempotencyKey, ...request } = parsed;
    const inputHash = hash({
      operation: "resolve_future_proposal",
      ...request,
    });
    const resultKey = `target-result:${hash([actor.ownerId, idempotencyKey])}`;
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      const replay = await this.existing(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
      );
      if (replay) {
        const saved = await tx.query<IdempotencyRow>(
          `SELECT input_hash,operation,target_id,target_revision,commit_sequence FROM pcl_idempotency WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND key=$2`,
          [actor.ownerId, resultKey],
        );
        const result = saved.rows[0];
        if (!result || result.operation !== "commit_memory")
          fail(409, "原解决记录不完整。", "resolution_conflict");
        const receipt = await this.existing(
          tx,
          actor.ownerId,
          resultKey,
          result.input_hash,
        );
        return { resolution: replay, result: receipt! };
      }
      const review = await this.targetReview(
        tx,
        actor,
        parsed.scope,
        parsed.proposal,
        head,
      );
      if (review.token !== parsed.reviewToken)
        fail(409, "上下文已变化，请重新读取目标清单。", "stale_target_review");
      if (!review.complete)
        fail(409, "目标清单不完整，不能据此提交。", "incomplete_target_review");
      const target = review.candidates.find(
        (candidate) =>
          candidate.id === parsed.target.objectId &&
          candidate.revision === parsed.target.revision,
      );
      if (
        !target ||
        target.payload.kind !== "future_item" ||
        !target.payload.terms
      )
        fail(409, "目标不在此次审阅清单中。", "target_not_reviewed");
      const proposal = (await this.memory(
        tx,
        actor.ownerId,
        parsed.proposal.objectId,
      ))!;
      const proposed =
        proposal.payload.kind === "assertion"
          ? proposal.payload.futureProposal!.terms
          : undefined;
      if (
        !proposed ||
        proposed.project ||
        proposed.responsible.entity ||
        proposed.responsible.attribution !== "unresolved" ||
        proposed.recipient ||
        proposed.deliverable ||
        proposed.completionCriterion ||
        proposed.strength !== "unresolved" ||
        proposed.changeAuthority !== "unresolved" ||
        proposed.occurrenceStatus !== "unresolved"
      )
        fail(
          409,
          "提议包含日期之外的条件，须先完成分类/身份核对。",
          "mixed_change_proposal",
        );
      const event = await this.memory(
        tx,
        actor.ownerId,
        parsed.userEvent.objectId,
      );
      if (
        !event ||
        event.scope !== parsed.scope ||
        event.revision !== parsed.userEvent.revision ||
        event.payload.kind !== "event" ||
        event.payload.attribution !== "user" ||
        !(await this.trace(tx, actor.ownerId, event, parsed.scope)).valid ||
        !event.source_refs.some(
          (ref) =>
            ref.captureId === parsed.time.source.captureId &&
            ref.revision === parsed.time.source.revision &&
            ref.quote.includes(parsed.time.source.quote),
        )
      )
        fail(
          400,
          "新日期必须由当前本人 Event 的原句支持。",
          "missing_change_evidence",
        );
      const oldRoots = await this.historicalRoots(tx, actor.ownerId, [
        parsed.target,
      ]);
      if (
        oldRoots.has(
          `${parsed.time.source.captureId}@${parsed.time.source.revision}`,
        )
      )
        fail(400, "日期变化不能复用原事项的表达。", "missing_change_evidence");
      if (
        parsed.time.anchor &&
        hash(parsed.time.anchor) !== hash(parsed.userEvent)
      )
        fail(400, "相对日期须以此次本人 Event 为锚点。", "invalid_time_anchor");
      const clocks = await Promise.all(
        event.source_refs.map(
          async (ref) =>
            (await this.capture(tx, actor.ownerId, ref.captureId))?.data
              .occurredAt,
        ),
      );
      const eventTime = event.payload.occurredAt;
      const anchorTime =
        eventTime &&
        clocks.every(
          (clock) => clock && Date.parse(clock) === Date.parse(eventTime),
        )
          ? eventTime
          : null;
      const time = interpretTime(parsed.time, anchorTime);
      if (parsed.mode === "real_change" && time.status !== "resolved")
        fail(
          409,
          "新日期尚未解析，不能替换当前日期。",
          "unresolved_change_time",
        );
      const terms = { ...target.payload.terms, time };
      const dependencies = new Map<string, MemoryRef>();
      for (const ref of [
        ...target.derivedFrom,
        ...proposal.derived_from,
        parsed.userEvent,
        ...(parsed.mode === "pending_agreement" ? [parsed.target] : []),
      ]) {
        const prior = dependencies.get(ref.objectId);
        if (prior && prior.revision !== ref.revision)
          fail(409, "提议与目标的依据版本冲突。", "stale_dependency");
        dependencies.set(ref.objectId, ref);
      }
      const result = await new MemoryService(tx).commitMemory(actor, {
        scope: parsed.scope,
        ...(parsed.mode === "real_change"
          ? {
              objectId: target.id,
              baseRevision: target.revision,
              transition: {
                kind: "real_change" as const,
                prior: parsed.target,
              },
            }
          : {}),
        payload:
          parsed.mode === "real_change"
            ? {
                kind: "future_item",
                subject: target.payload.subject,
                status: "open",
                epistemicKind: target.payload.epistemicKind,
                confidence: target.payload.confidence,
                value: parsed.time.source.quote,
                dueAt: time.instant,
                terms,
              }
            : {
                kind: "future_change",
                subject: target.payload.subject,
                value: parsed.time.source.quote,
                target: parsed.target,
                proposedTerms: terms,
                status: "pending_agreement",
                epistemicKind: "reported",
                confidence: target.payload.confidence,
              },
        sourceRefs: [],
        derivedFrom: [...dependencies.values()],
        idempotencyKey: resultKey,
      });
      await tx.query(
        `UPDATE pcl_objects SET superseded=true WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND revision=$3`,
        [actor.ownerId, proposal.id, proposal.revision],
      );
      const resolution = await this.publish(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
        "resolve_future_proposal",
        proposal.id,
        proposal.revision,
        proposal.scope,
      );
      return { resolution, result };
    });
  }

  async getHistory(actor: Actor, id: string): Promise<MemoryRecord[]> {
    requireOperation(actor, "read");
    parse(identifier, id);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const current = await this.memory(tx, actor.ownerId, id);
      if (!current) fail(404, "找不到记忆。", "not_found");
      await authorizeScope(tx, actor, current.scope);
      const versions = await tx.query<{ snapshot: MemoryRecord }>(
        `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 ORDER BY revision`,
        [actor.ownerId, id],
      );
      // Historical snapshots are provenance only; never a claim of current dependency validity.
      return versions.rows.map(({ snapshot }) => ({
        ...snapshot,
        dependenciesValid: false,
      }));
    });
  }

  async getSupportRoots(actor: Actor, id: string): Promise<string[]> {
    requireOperation(actor, "read");
    parse(identifier, id);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const row = await this.memory(tx, actor.ownerId, id);
      if (!row) fail(404, "找不到记忆。", "not_found");
      await authorizeScope(tx, actor, row.scope);
      const traced = await this.trace(tx, actor.ownerId, row, row.scope);
      if (!traced.valid) return [];
      const grouped = new Set<string>();
      for (const root of traced.roots) {
        if (root.startsWith("business_source:")) {
          grouped.add(root.slice(0, root.lastIndexOf("@")));
          continue;
        }
        const captureId = root.slice(0, root.lastIndexOf("@"));
        const origin = await this.audioOrigin(tx, actor.ownerId, captureId);
        grouped.add(
          origin ? `audio:${origin.audioId}` : `capture:${captureId}`,
        );
      }
      return [...grouped].sort();
    });
  }

  async getCapture(actor: Actor, id: string): Promise<CaptureRecord> {
    requireOperation(actor, "read");
    parse(identifier, id);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const row = await this.capture(tx, actor.ownerId, id);
      if (!row) fail(404, "找不到来源。", "not_found");
      await authorizeScope(tx, actor, row.scope);
      const decision = await tx.query(
        `SELECT 1 FROM pcl_commits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND target_id=$2 AND target_revision=$3 AND operation='ingest_owner_decision' LIMIT 1`,
        [actor.ownerId, row.id, row.revision],
      );
      return {
        ...(decision.rows.length ? { ownerDecision: true as const } : {}),
        id: row.id,
        scope: row.scope,
        revision: row.revision,
        data: row.data,
        audioOrigin: await this.audioOrigin(tx, actor.ownerId, id),
      };
    });
  }

  async getMemory(actor: Actor, id: string): Promise<MemoryRecord> {
    requireOperation(actor, "read");
    parse(identifier, id);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const row = await this.memory(tx, actor.ownerId, id);
      if (!row) fail(404, "找不到记忆。", "not_found");
      await authorizeScope(tx, actor, row.scope);
      return record(
        row,
        (await this.trace(tx, actor.ownerId, row, row.scope)).valid,
      );
    });
  }

  async listMemory(actor: Actor, scope?: string): Promise<MemoryRecord[]> {
    requireOperation(actor, "read");
    if (scope !== undefined) requireScope(actor, scope);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      if (scope !== undefined) await authorizeScope(tx, actor, scope);
      const rows = await tx.query<MemoryRow>(
        `SELECT id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects
         WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND ($2::text IS NULL OR scope=$2)
         AND ($3::boolean OR scope=ANY($4::text[])) ORDER BY commit_sequence,id`,
        [
          actor.ownerId,
          scope ?? null,
          actor.scopes.includes("all") || actor.scopes.includes("*"),
          actor.scopes,
        ],
      );
      const results: MemoryRecord[] = [];
      for (const row of rows.rows) {
        if (
          (scope !== undefined && row.scope !== scope) ||
          !scopeAllowed(actor, row.scope)
        )
          continue;
        await authorizeScope(tx, actor, row.scope);
        results.push(
          record(
            row,
            (await this.trace(tx, actor.ownerId, row, row.scope)).valid,
          ),
        );
      }
      return results;
    });
  }

  async deleteCapture(
    actor: Actor,
    id: string,
    idempotencyKey: string,
    guard?: { baseRevision: number; denyAudio: true },
  ): Promise<CommitReceipt> {
    requireOperation(actor, "manage");
    parse(identifier, id);
    parse(identifier, idempotencyKey);
    if (guard)
      parse(
        z.strictObject({ baseRevision: revision, denyAudio: z.literal(true) }),
        guard,
      );
    const inputHash = hash({
      operation: "delete_capture",
      id,
      ...(guard ? { guard } : {}),
    });
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const existing = await this.existing(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
      );
      if (existing) return existing;
      const capture = await this.capture(tx, actor.ownerId, id);
      if (!capture) fail(404, "找不到来源。", "not_found");
      requireScope(actor, capture.scope);
      if (guard && capture.revision !== guard.baseRevision)
        fail(409, "来源已变化，请重新读取。", "revision_conflict");
      if (guard && (await this.audioOrigin(tx, actor.ownerId, id)))
        fail(409, "请通过整份音频管理此来源。", "audio_capture_managed");
      for (const related of await legacyDeletionCaptures(tx, actor.ownerId, id))
        if (await this.capture(tx, actor.ownerId, related))
          await new MemoryService(tx).deleteCapture(
            actor,
            related,
            `origin-delete:${hash([id, idempotencyKey, related])}`,
          );
      await tx.query(
        `DELETE FROM pcl_input_waits WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND boundary->>'processorVersion'='text-candidates-1'`,
        [actor.ownerId, capture.scope],
      );
      // Include historical dependencies: removing only the current version leaves old text recoverable.
      await tx.query(
        `DELETE FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
        [actor.ownerId, capture.scope],
      );
      await tx.query(
        `DELETE FROM pcl_outcomes WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
        [actor.ownerId, capture.scope],
      );
      await tx.query(
        `DELETE FROM pcl_future_completions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2`,
        [actor.ownerId, capture.scope],
      );
      const versions = await tx.query<{
        object_id: string;
        snapshot: MemoryRecord;
      }>(
        `SELECT object_id,snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
        [actor.ownerId],
      );
      const deleted = new Set<string>();
      let changed = true;
      while (changed) {
        changed = false;
        for (const version of versions.rows) {
          if (deleted.has(version.object_id)) continue;
          if (
            version.snapshot.sourceRefs.some((ref) => ref.captureId === id) ||
            version.snapshot.derivedFrom.some((ref) =>
              deleted.has(ref.objectId),
            )
          ) {
            deleted.add(version.object_id);
            changed = true;
          }
        }
      }
      await recordBoundLegacyMutation(tx, actor.ownerId, "capture", id, true);
      for (const objectId of deleted) {
        await recordBoundLegacyMutation(
          tx,
          actor.ownerId,
          "memory",
          objectId,
          true,
        );
        await tx.query(
          `INSERT INTO pcl_tombstones(dataset_id,owner_id,entity_kind,entity_id) VALUES (${activeDatasetSql},$1,'memory',$2) ON CONFLICT DO NOTHING`,
          [actor.ownerId, objectId],
        );
        await tx.query(
          `DELETE FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, objectId],
        );
      }
      await tx.query(
        `INSERT INTO pcl_tombstones(dataset_id,owner_id,entity_kind,entity_id) VALUES (${activeDatasetSql},$1,'capture',$2),(${activeDatasetSql},$1,'capture_stream',$3) ON CONFLICT DO NOTHING`,
        [actor.ownerId, id, hash([capture.stream_id, capture.sequence])],
      );
      await tx.query(
        `DELETE FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, id],
      );
      await tx.query(
        `DELETE FROM pcl_state WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
        [actor.ownerId],
      );
      await tx.query(
        `UPDATE pcl_heads SET lifecycle_revision=lifecycle_revision+1 WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
        [actor.ownerId],
      );
      await this.retireChangedGroupUses(tx, actor, capture.scope);
      return this.publish(
        tx,
        actor.ownerId,
        idempotencyKey,
        inputHash,
        "delete_capture",
        id,
        capture.revision + 1,
        capture.scope,
      );
    });
  }
}
