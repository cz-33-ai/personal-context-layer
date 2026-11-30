import { amendedSupportDeletionFingerprint } from "./acceptance-amendment-storage";
import {
  correctionMembersRequestSchema,
  type CorrectionMembersRequest,
  type CorrectionMembers,
} from "../../shared/acceptance-correction-workbench";
import { AcceptanceCorrectionConsumer } from "./acceptance-correction-consumption";
import type { RecordAcceptanceCorrection } from "../../shared/acceptance-interpretation-correction";
import {
  acceptanceCorrectionReviewSchema,
  type AcceptanceCorrectionReview,
  type AcceptanceCorrectionComparison,
} from "../../shared/acceptance-correction";
import { compareAcceptanceCorrection } from "./acceptance-correction";
import type { MemoryRecord, MemoryRef } from "../../shared/context-layer";
import {
  registerAcceptanceSupportSchema,
  type RegisterAcceptanceSupport,
} from "../../shared/acceptance-support-command";
import type {
  AcceptanceSupportReviewResult,
  AcceptanceSupportChoices,
  AcceptanceSupportOriginal,
} from "../../shared/acceptance-support";
import {
  acceptanceSupportHistory,
  prepareAcceptanceSupport,
  publishAcceptanceSupport,
  acceptanceSupportResult,
  supportRecordHash,
} from "./acceptance-supports";
import {
  acceptanceSupportReviewSchema,
  loadAcceptanceSupportOrigin,
  supportReviewResult,
  boundedSupportReview,
  type AcceptanceSupportReview,
} from "./acceptance-support-review";
import type {
  StandardEffectBusinessChoice,
  StandardEffectStandardChoice,
  StandardEffectPreview,
} from "../../shared/standard-effect-preview";
import {
  previewStandardEffectSchema,
  standardEffectPreviewResult,
  buildStandardEffectPreview,
  selectedBusinessMaterial,
  selectedBusinessStillPresent,
  standardEffectMaterialList,
  type PreviewStandardEffect,
} from "./standard-effect-preview";
import {
  consumeReleaseSchema,
  releaseConsumptionHistory,
  releaseConsumptionResult,
  type ConsumeRelease,
} from "./release-consumption";
import {
  prepareReleaseEvidenceReference,
  releaseEvidenceCurrent,
} from "./release-evidence";
import {
  consumeStandardDeclarationSchema,
  standardDeclarationHistory,
  standardDeclarationResult,
  type ConsumeStandardDeclaration,
} from "./standard-declaration";
import {
  prepareStandardEvidenceReference,
  standardEvidenceCurrent,
} from "./standard-evidence";
import type {
  AcceptancePreview,
  AcceptanceSourceList,
} from "../../shared/handover-acceptance";
import {
  consumeAcceptanceSchema,
  consumedCommand,
  acceptedRelationship,
  consumptionResult,
  type ConsumeAcceptance,
  type ConsumptionResult,
} from "./handover-consumption";
import {
  qualifyHandoverSchema,
  qualificationResult,
  registerQualification,
  retireQualifications,
  type QualifyHandover,
} from "./handover-qualifications";
import { validateStandardSourceData } from "./standard-source-record";
import {
  storeVerifiedStandard,
  standardSourceResult,
} from "./standard-sources";
import {
  readStandardOriginal,
  standardReplayKey,
} from "./standard-source-record";
import type { StandardOriginalMaterial } from "./handover-release-standard";
import {
  releaseStandardSchema,
  compareReleaseStandard,
  releaseStandardContentHash,
  releaseStandardControlKey,
  type HandoverReleaseStandardProvider,
  type ReleaseStandard,
} from "./handover-release-standard";
import {
  assessConsumptionSchema,
  assessHandoverConsumptionSemantics,
  type ConsumptionEffect,
} from "./handover-consumption-policy";
import { randomUUID } from "node:crypto";
import type { Actor } from "../../shared/types";
import type { InspectFutureHandover } from "../../shared/future-handover";
import type { Database } from "../database";
import { DomainError } from "../core";
import { AuthError } from "../auth";
import { requireOwnerRoute } from "../owner-routing";
import { MemoryService } from "./memory";
import {
  hash,
  activeDatasetSql,
  authorizeScope,
  requireOperation,
} from "./common";
import { inspectHandoverSchema } from "./future-handover";
import {
  configuredHandoverBusinessProvider,
  configuredHandoverReleaseStandardProvider,
} from "./handover-source";
import {
  businessControlKey,
  businessAuthoritySchema,
  businessLifecycleSchema,
  checkHandoverBusinessControlClaims,
  type HandoverBusinessProvider,
} from "./handover-business-controls";
import { handoverTermsHash } from "./handover-evidence";
import {
  readHandoverBusinessReceipt,
  prepareHandoverBusinessMaterial,
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
  type HandoverBusinessBinding,
} from "./handover-business-evidence";
import {
  businessReceiptKey,
  validateBusinessSourceData,
  type BusinessSourceData,
} from "./business-source-record";
import { invalidatePortableCopies } from "./portability-control";

type ProviderFactory = (
  db: Database,
  ownerId: string,
  writeEpoch: number,
) => HandoverBusinessProvider | null;
type Control = {
  anchor_hash: string;
  version: number | string;
  content_hash: string;
  checked_at: Date | string;
  snapshot: unknown;
  revoked: boolean;
  quarantined: boolean;
};
type StoredRow = {
  id: string;
  scope: string;
  status: "stored" | "retired";
  data: BusinessSourceData;
};
function fail(code: string): never {
  throw new DomainError(
    409,
    "业务材料或当前依据已变化，请重新读取并核验。",
    code,
  );
}
type Admission = {
  policyVersion: "handover-business-admission-1";
  status: string;
  purpose: "source_material_only";
  permission: "none";
  canApply: false;
  reason?: string;
  sourceId?: string;
  acceptedAt?: string;
  validUntil?: string;
  review?: ReturnType<typeof assessHandoverConsumptionSemantics>;
};
const result = (status: string, reason?: string): Admission => ({
  policyVersion: "handover-business-admission-1" as const,
  status,
  purpose: "source_material_only" as const,
  permission: "none" as const,
  canApply: false as const,
  ...(reason ? { reason } : {}),
});
/** Signed business material, guarded owner consumers and read-only comparisons. */
export class BusinessSourceService {
  constructor(
    private db: Database,
    private options: {
      now?: () => Date;
      timeoutMs?: number;
      providerFactory?: ProviderFactory;
      standardProviderFactory?: (
        db: Database,
        ownerId: string,
        writeEpoch: number,
      ) => HandoverReleaseStandardProvider | null;
      reauthorize?: (db: Database, actor: Actor) => Promise<void>;
    } = {},
  ) {}
  private now() {
    return this.options.now?.() ?? new Date();
  }
  private provider(actor: Actor, epoch: number) {
    return this.options.providerFactory
      ? this.options.providerFactory(this.db, actor.ownerId, epoch)
      : configuredHandoverBusinessProvider(
          this.db,
          {
            ownerId: actor.ownerId,
            writeEpoch: epoch,
            reauthorize: (tx) =>
              this.options.reauthorize?.(tx, actor) ?? Promise.resolve(),
          },
          { now: () => this.now() },
        );
  }
  private standardProvider(actor: Actor, epoch: number) {
    return this.options.standardProviderFactory
      ? this.options.standardProviderFactory(this.db, actor.ownerId, epoch)
      : configuredHandoverReleaseStandardProvider(
          this.db,
          {
            ownerId: actor.ownerId,
            writeEpoch: epoch,
            reauthorize: (tx) =>
              this.options.reauthorize?.(tx, actor) ?? Promise.resolve(),
          },
          { now: () => this.now() },
        );
  }
  async save(
    actor: Actor,
    input: InspectFutureHandover,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ) {
    return this.verify(actor, input, bytes, signal);
  }
  /** Fresh observation only. Never renews an admission or grants business effect authority. */
  async checkCurrent(
    actor: Actor,
    id: string,
    input: InspectFutureHandover,
    signal?: AbortSignal,
  ) {
    const stored = await this.get(actor, id);
    if (
      stored.status !== "stored" ||
      Date.parse(stored.validUntil) <= this.now().getTime()
    )
      return {
        ...result("blocked", "source_not_current"),
        policyVersion: "handover-business-current-check-1" as const,
        purpose: "current_source_observation_only" as const,
      };
    const checked = await this.verify(
      actor,
      input,
      stored.original,
      signal,
      id,
    );
    return {
      ...checked,
      policyVersion: "handover-business-current-check-1" as const,
      purpose: "current_source_observation_only" as const,
    };
  }
  /** Independently reauthenticates material; semantic observations are not write permits. */
  async assessConsumption(
    actor: Actor,
    id: string,
    input: InspectFutureHandover,
    effects: ConsumptionEffect[],
    signal?: AbortSignal,
  ) {
    const request = assessConsumptionSchema.parse({ input, effects });
    const stored = await this.get(actor, id);
    if (
      stored.status !== "stored" ||
      Date.parse(stored.validUntil) <= this.now().getTime()
    )
      return {
        ...result("blocked", "source_not_current"),
        policyVersion: "handover-consumption-assessment-1" as const,
        purpose: "source_claim_condition_review_only" as const,
        atomicCommitImplemented: false as const,
      };
    const assessed = await this.verify(
      actor,
      request.input,
      stored.original,
      signal,
      id,
      request.effects,
    );
    return {
      ...assessed,
      policyVersion: "handover-consumption-assessment-1" as const,
      purpose: "source_claim_condition_review_only" as const,
      atomicCommitImplemented: false as const,
    };
  }
  async saveStandard(
    actor: Actor,
    id: string,
    input: InspectFutureHandover,
    signal?: AbortSignal,
  ) {
    const request = inspectHandoverSchema.parse(input),
      stored = await this.get(actor, id);
    if (
      stored.status !== "stored" ||
      Date.parse(stored.validUntil) <= this.now().getTime()
    )
      return standardSourceResult("blocked", "source_not_current");
    const saved = await this.verify(
      actor,
      request,
      stored.original,
      signal,
      id,
      ["release_original_obligation"],
      true,
    );
    return {
      ...saved,
      policyVersion: "handover-standard-admission-1" as const,
    };
  }
  /** Explicit owner command; only records a source standard declaration, never releases an obligation. */
  async consumeStandardDeclaration(
    actor: Actor,
    id: string,
    request: ConsumeStandardDeclaration,
    signal?: AbortSignal,
  ) {
    request = consumeStandardDeclarationSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const stored = await this.get(actor, id);
    const p = readHandoverBusinessReceipt(stored.original).receipt.payload;
    if (
      hash(p.target) !== hash(request.input.target) ||
      hash(p.member) !== hash(request.input.member) ||
      p.scope !== request.input.scope
    )
      fail("standard_history_mismatch");
    const history = await this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope);
      const prior = await standardDeclarationHistory(tx, actor, request);
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      return prior;
    });
    if (history) return history;
    if (Date.parse(p.expiresAt) <= this.now().getTime())
      return standardDeclarationResult("blocked", "signed_material_expired");
    const assessed = await this.verify(
      actor,
      request.input,
      stored.original,
      signal,
      id,
      undefined,
      false,
      undefined,
      undefined,
      false,
      request,
    );
    return {
      ...assessed,
      policyVersion: "handover-standard-declaration-consumption-1" as const,
      originalObligation: "retained" as const,
      independentBusinessFactVerification: false as const,
    };
  }
  /** Explicit owner release; qualification and declaration metadata are never write permits. */
  async consumeRelease(
    actor: Actor,
    id: string,
    request: ConsumeRelease,
    signal?: AbortSignal,
  ) {
    request = consumeReleaseSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const stored = await this.get(actor, id),
      p = readHandoverBusinessReceipt(stored.original).receipt.payload;
    if (
      hash(p.target) !== hash(request.input.target) ||
      hash(p.member) !== hash(request.input.member) ||
      p.scope !== request.input.scope
    )
      fail("release_history_mismatch");
    const history = await this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope);
      const prior = await releaseConsumptionHistory(
        tx,
        actor,
        request,
        p.effectiveAt,
      );
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      return prior;
    });
    if (history) return history;
    if (Date.parse(p.expiresAt) <= this.now().getTime())
      return releaseConsumptionResult("blocked", "signed_material_expired");
    const assessed = await this.verify(
      actor,
      request.input,
      stored.original,
      signal,
      id,
      ["release_original_obligation"],
      false,
      undefined,
      undefined,
      false,
      undefined,
      request,
    );
    return {
      ...assessed,
      policyVersion: "handover-release-consumption-1" as const,
      independentBusinessFactVerification: false as const,
    };
  }
  async qualify(
    actor: Actor,
    id: string,
    request: QualifyHandover,
    signal?: AbortSignal,
  ) {
    request = qualifyHandoverSchema.parse(request);
    const stored = await this.get(actor, id);
    const p = readHandoverBusinessReceipt(stored.original).receipt.payload;
    if (Date.parse(p.expiresAt) <= this.now().getTime())
      return qualificationResult("blocked", "signed_material_expired");
    const assessed = await this.verify(
      actor,
      request.input,
      stored.original,
      signal,
      id,
      request.effects,
      false,
      request,
    );
    return {
      ...assessed,
      policyVersion: "handover-current-qualification-1" as const,
      purpose: "authenticated_consumer_input_only" as const,
      atomicCommitImplemented: false as const,
    };
  }
  /** Explicit acceptance only; old check/qualification metadata never grants write authority. */
  async consumeAcceptance(
    actor: Actor,
    id: string,
    request: ConsumeAcceptance,
    signal?: AbortSignal,
  ): Promise<ConsumptionResult> {
    request = consumeAcceptanceSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    const prior = await this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope);
      return consumedCommand(tx, actor, route.datasetId, id, request);
    });
    if (prior) return prior;
    const stored = await this.get(actor, id);
    const p = readHandoverBusinessReceipt(stored.original).receipt.payload;
    if (Date.parse(p.expiresAt) <= this.now().getTime())
      return consumptionResult("blocked", "signed_material_expired");
    const alreadyAccepted = await this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await new MemoryService(tx).inspectFutureHandover(actor, request.input, {
        now: () => this.now(),
      });
      if (
        hash(p.target) !== hash(request.input.target) ||
        hash(p.member) !== hash(request.input.member)
      )
        fail("business_source_member_mismatch");
      if (
        (
          await tx.query(
            "SELECT 1 FROM pcl_handover_consumptions WHERE owner_id=$1 AND receipt_key=$2",
            [actor.ownerId, businessReceiptKey(p.issuerId, p.receiptId)],
          )
        ).rows.length
      )
        return { reason: "receipt_already_consumed", future: undefined };
      const existing = await acceptedRelationship(
        tx,
        actor.ownerId,
        route.datasetId,
        p.target,
        p.member,
        p.effectiveAt,
      );
      return existing
        ? { reason: "acceptance_already_recorded", future: existing }
        : null;
    });
    if (alreadyAccepted)
      return {
        ...consumptionResult("blocked", alreadyAccepted.reason),
        future: alreadyAccepted.future,
        purpose: "history_locator_only",
      };
    const assessed = await this.verify(
      actor,
      request.input,
      stored.original,
      signal,
      id,
      ["accept_new_obligation"],
      false,
      {
        input: request.input,
        effects: ["accept_new_obligation"],
        standardSourceId: null,
        idempotencyKey: request.idempotencyKey,
      },
      request,
    );
    return {
      ...assessed,
      preview: undefined,
      policyVersion: "handover-acceptance-1" as const,
      originalObligation: "retained" as const,
      independentBusinessFactVerification: false as const,
    };
  }
  async acceptanceSources(
    actor: Actor,
    input: InspectFutureHandover,
  ): Promise<AcceptanceSourceList> {
    const frame = inspectHandoverSchema.parse(input);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    const initial = await new MemoryService(this.db).inspectFutureHandover(
      actor,
      frame,
      { now: () => this.now() },
    );
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch);
      const final = await new MemoryService(tx).inspectFutureHandover(
        actor,
        frame,
        { now: () => this.now() },
      );
      if (initial.token !== final.token)
        fail("business_source_context_changed");
      const rows = await tx.query<StoredRow & { consumed: boolean }>(
        `SELECT s.id,s.scope,s.status,s.data,EXISTS(SELECT 1 FROM pcl_handover_consumptions c WHERE c.owner_id=s.owner_id AND c.receipt_key=s.receipt_key) AS consumed
        FROM pcl_handover_business_sources s WHERE s.owner_id=$1 AND s.dataset_id=${activeDatasetSql} AND s.scope=$2
        AND s.data->'binding'->'target'=$3::jsonb AND s.data->'binding'->'member'=$4::jsonb ORDER BY s.id LIMIT 33`,
        [
          actor.ownerId,
          frame.scope,
          JSON.stringify(frame.target),
          JSON.stringify(frame.member),
        ],
      );
      if (rows.rows.length > 32) fail("acceptance_source_list_limit");
      const relationship =
        final.target.payload.kind === "future_item" &&
        final.target.payload.terms?.handoverBasis
          ? await acceptedRelationship(
              tx,
              actor.ownerId,
              (
                await requireOwnerRoute(
                  tx,
                  actor.ownerId,
                  "pcl",
                  frame.writeEpoch,
                )
              ).datasetId,
              frame.target,
              frame.member,
              final.target.payload.terms.handoverBasis.effectiveAt,
            )
          : null;
      const sources = rows.rows.map((row) => {
        const data = validateBusinessSourceData(row.data),
          p = readHandoverBusinessReceipt(
            Buffer.from(data.originalBase64, "base64"),
          ).receipt.payload;
        return {
          sourceId: row.id,
          issuerId: p.issuerId,
          principalId: p.acceptance?.principalId ?? null,
          acceptedAt: p.acceptance?.acceptedAt ?? null,
          effectiveAt: p.effectiveAt,
          expiresAt: p.expiresAt,
          status: row.consumed
            ? ("consumed" as const)
            : relationship
              ? ("related_history" as const)
              : row.status,
          originalDigest: data.originalDigest,
        };
      });
      await this.options.reauthorize?.(tx, actor);
      return {
        policyVersion: "handover-acceptance-sources-1",
        scope: frame.scope,
        target: frame.target,
        member: frame.member,
        contextId: frame.context.contextId,
        writeEpoch: frame.writeEpoch,
        sources,
        complete: true,
      };
    });
  }
  async standardEffectSources(
    actor: Actor,
    input: InspectFutureHandover,
    signal?: AbortSignal,
  ) {
    const frame = inspectHandoverSchema.parse(input);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const initial = await new MemoryService(this.db).inspectFutureHandover(
      actor,
      frame,
      { now: () => this.now() },
    );
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch);
      const current = await new MemoryService(tx).inspectFutureHandover(
        actor,
        frame,
        { now: () => this.now() },
      );
      if (initial.token !== current.token)
        fail("standard_effect_preview_changed");
      const rows = (
        await tx.query<StoredRow & { issuer_id: string; receipt_key: string }>(
          `SELECT id,scope,status,data,issuer_id,receipt_key FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND data->'binding'->'target'=$3::jsonb AND data->'binding'->'member'=$4::jsonb ORDER BY id LIMIT 33`,
          [
            actor.ownerId,
            frame.scope,
            JSON.stringify(frame.target),
            JSON.stringify(frame.member),
          ],
        )
      ).rows;
      if (rows.length > 32) fail("standard_effect_source_list_limit");
      const choices: StandardEffectBusinessChoice[] = rows.map((row) => {
        const { data, p } = selectedBusinessMaterial(
          row,
          actor,
          frame,
          current.target,
        );
        return {
          sourceId: row.id,
          issuerId: p.issuerId,
          keyId: p.keyId,
          originalDigest: data.originalDigest,
          status: row.status,
          effectiveAt: p.effectiveAt,
          expiresAt: p.expiresAt,
          hasReleaseClaim: !!p.originalRelease,
        };
      });
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      await requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch);
      signal?.throwIfAborted();
      const final = await new MemoryService(tx).inspectFutureHandover(
        actor,
        frame,
        { now: () => this.now() },
      );
      if (current.token !== final.token)
        fail("standard_effect_preview_changed");
      return standardEffectMaterialList(frame, choices);
    });
  }
  async standardEffectStandards(
    actor: Actor,
    id: string,
    input: InspectFutureHandover,
    signal?: AbortSignal,
  ) {
    const frame = inspectHandoverSchema.parse(input);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const initial = await new MemoryService(this.db).inspectFutureHandover(
      actor,
      frame,
      { now: () => this.now() },
    );
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch);
      const current = await new MemoryService(tx).inspectFutureHandover(
        actor,
        frame,
        { now: () => this.now() },
      );
      if (current.token !== initial.token)
        fail("standard_effect_preview_changed");
      const business = (
        await tx.query<StoredRow & { issuer_id: string; receipt_key: string }>(
          `SELECT id,scope,status,data,issuer_id,receipt_key FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!business) fail("standard_effect_material_mismatch");
      const { p } = selectedBusinessMaterial(
        business,
        actor,
        frame,
        current.target,
      );
      if (
        current.target.payload.kind !== "future_item" ||
        !current.target.payload.terms?.completionCriterion ||
        !current.target.payload.terms.handoverBasis?.releaseCondition
      )
        fail("standard_effect_material_mismatch");
      const t = current.target.payload.terms;
      const query = {
        ownerId: actor.ownerId,
        issuerId: p.issuerId,
        keyId: p.keyId,
        scope: frame.scope,
        target: frame.target,
        member: frame.member,
        termsHash: p.termsHash,
        originalResponsibleHash: p.originalResponsibleHash,
        effectiveAt: p.effectiveAt,
        releaseCriterionHash: handoverReleaseCriterionHash(
          t.handoverBasis!.releaseCondition!,
        ),
        completionCriterionHash: handoverReleaseCriterionHash(
          t.completionCriterion!,
        ),
      };
      const rows = (
        await tx.query<{
          id: string;
          scope: string;
          issuer_id: string;
          standard_key: string;
          status: "stored" | "retired";
          data: unknown;
        }>(
          `SELECT id,scope,issuer_id,standard_key,status,data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} ORDER BY id LIMIT 129`,
          [actor.ownerId],
        )
      ).rows;
      if (rows.length > 128) fail("standard_effect_dataset_limit");
      const choices: StandardEffectStandardChoice[] = [];
      for (const row of rows) {
        const data = validateStandardSourceData(row.data),
          original = readStandardOriginal(data, new Date(data.acceptedAt));
        if (
          row.scope !== original.query.scope ||
          row.issuer_id !== original.query.issuerId ||
          row.standard_key !==
            standardReplayKey(
              original.query.issuerId,
              data.control.key,
              original.standard.revision,
            )
        )
          fail("standard_effect_material_mismatch");
        if (row.scope !== frame.scope || hash(original.query) !== hash(query))
          continue;
        const history = await standardDeclarationHistory(tx, actor, {
          input: frame,
          effect: "declare_original_release_standard",
          standardSourceId: row.id,
        });
        choices.push({
          sourceId: row.id,
          issuerId: original.query.issuerId,
          keyId: original.query.keyId,
          originalDigest: data.originalDigest,
          status: row.status,
          standardRevision: original.standard.revision,
          declaredAt: original.standard.checkedAt,
          expiresAt: original.standard.expiresAt,
          declarerPrincipalId: original.standard.declarerPrincipalId,
          releasePrincipalId: original.standard.releasePrincipalId,
          declarationRecorded: !!history,
        });
      }
      if (choices.length > 32) fail("standard_effect_standard_list_limit");
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      await requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch);
      signal?.throwIfAborted();
      const final = await new MemoryService(tx).inspectFutureHandover(
        actor,
        frame,
        { now: () => this.now() },
      );
      if (final.token !== current.token)
        fail("standard_effect_preview_changed");
      return {
        ...standardEffectMaterialList(frame, choices),
        businessSourceId: id,
      };
    });
  }
  async previewStandardEffect(
    actor: Actor,
    id: string,
    request: PreviewStandardEffect,
    signal?: AbortSignal,
  ): Promise<StandardEffectPreview> {
    request = previewStandardEffectSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const stored = await this.get(actor, id),
      p = readHandoverBusinessReceipt(stored.original).receipt.payload;
    if (Date.parse(p.expiresAt) <= this.now().getTime())
      return standardEffectPreviewResult("blocked", "signed_material_expired");
    await new MemoryService(this.db).inspectFutureHandover(
      actor,
      request.input,
      { now: () => this.now() },
    );
    if (request.effect === "declare_original_release_standard") {
      const prior = await this.db.transaction(async (tx) => {
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          request.input.writeEpoch,
        );
        const history = await standardDeclarationHistory(tx, actor, {
          ...request,
          effect: "declare_original_release_standard",
        });
        await this.options.reauthorize?.(tx, actor);
        signal?.throwIfAborted();
        return history;
      });
      if (prior)
        return standardEffectPreviewResult(
          "blocked",
          "standard_declaration_already_recorded",
        );
    }
    const result = await this.verify(
      actor,
      request.input,
      stored.original,
      signal,
      id,
      request.effect === "release_original_obligation"
        ? ["release_original_obligation"]
        : undefined,
      false,
      undefined,
      undefined,
      false,
      request.effect === "declare_original_release_standard"
        ? { ...request, effect: "declare_original_release_standard" }
        : undefined,
      request.effect === "release_original_obligation"
        ? { ...request, effect: "release_original_obligation" }
        : undefined,
      true,
    );
    const response = standardEffectPreviewResult(result.status, result.reason);
    if ("preview" in result && result.preview) {
      if (!("standard" in result.preview))
        fail("standard_effect_preview_protocol");
      response.preview = result.preview;
      response.validUntil = result.validUntil;
    }
    return response;
  }
  async recordAcceptanceCorrection(
    actor: Actor,
    request: RecordAcceptanceCorrection,
    signal?: AbortSignal,
  ) {
    return new AcceptanceCorrectionConsumer(this.db, this.options).record(
      actor,
      request,
      signal,
    );
  }
  async acceptanceCorrectionHistory(
    actor: Actor,
    request: RecordAcceptanceCorrection,
    signal?: AbortSignal,
  ) {
    return new AcceptanceCorrectionConsumer(this.db, this.options).history(
      actor,
      request,
      signal,
    );
  }
  async acceptanceCorrectionMembers(
    actor: Actor,
    request: CorrectionMembersRequest,
    signal?: AbortSignal,
  ): Promise<CorrectionMembers> {
    request = correctionMembersRequestSchema.parse(request);
    requireOperation(actor, "manage");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台操作。", "operation_denied");
    const reauthorize = this.options.reauthorize;
    if (!reauthorize)
      throw new DomainError(
        503,
        "无法核对本人会话。",
        "acceptance_correction_session_unavailable",
      );
    const started = this.now().getTime();
    const guard = () => {
      signal?.throwIfAborted();
      const now = this.now().getTime();
      if (now < started || now >= started + 10000)
        fail("acceptance_correction_members_late");
    };
    await reauthorize(this.db, actor);
    guard();
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          request.input.writeEpoch,
        ),
        service = new BusinessSourceService(tx, this.options),
        mem = new MemoryService(tx, { now: () => this.now() });
      const originRequest = {
        ...request,
        effect: "review_existing_acceptance_support" as const,
      };
      const original = await service.acceptanceSupportOriginal(
        actor,
        originRequest,
        signal,
      );
      const read = async () => {
        const selected = (
          await tx.query<{ manifest: { selectedRefs: MemoryRef[] } }>(
            `SELECT manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND scope=$4`,
            [
              actor.ownerId,
              route.datasetId,
              request.input.context.contextId,
              request.input.scope,
            ],
          )
        ).rows[0]?.manifest.selectedRefs;
        if (!selected) fail("acceptance_correction_members_changed");
        const rows = (
          await tx.query<{ id: string; revision: number }>(
            `SELECT id,revision FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 AND superseded=false AND payload->>'kind'='entity' AND payload->>'entityType'='person' AND EXISTS (SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS r("objectId" text, revision integer) WHERE r."objectId"=pcl_objects.id AND r.revision=pcl_objects.revision) ORDER BY id LIMIT 33`,
            [
              actor.ownerId,
              route.datasetId,
              request.input.scope,
              JSON.stringify(selected),
            ],
          )
        ).rows;
        if (rows.length > 32) fail("acceptance_correction_members_limit");
        const result: MemoryRecord[] = [];
        for (const row of rows) {
          const m = await mem.getMemory(actor, row.id);
          if (
            m.scope !== request.input.scope ||
            m.revision !== row.revision ||
            m.superseded ||
            !m.dependenciesValid ||
            m.payload.kind !== "entity" ||
            m.payload.entityType !== "person"
          )
            fail("acceptance_correction_members_changed");
          result.push(m);
        }
        return result;
      };
      const members = await read();
      const result: CorrectionMembers = {
        policyVersion: "acceptance-correction-members-1",
        purpose: "person_selection_only",
        permission: "none",
        canApply: false,
        complete: true,
        request,
        members,
      };
      if (Buffer.byteLength(JSON.stringify(result), "utf8") > 65536)
        fail("acceptance_correction_members_limit");
      await reauthorize(tx, actor);
      guard();
      const latest = await service.acceptanceSupportOriginal(
        actor,
        originRequest,
        signal,
      );
      if (
        hash(original) !== hash(latest) ||
        hash(members) !== hash(await read())
      )
        fail("acceptance_correction_members_changed");
      await mem.inspectFutureHandover(actor, request.input, {
        now: () => this.now(),
      });
      const current = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      if (hash(current) !== hash(route))
        fail("acceptance_correction_members_changed");
      guard();
      return result;
    });
  }
  async reviewAcceptanceCorrection(
    actor: Actor,
    request: AcceptanceCorrectionReview,
    signal?: AbortSignal,
  ): Promise<AcceptanceCorrectionComparison> {
    request = acceptanceCorrectionReviewSchema.parse(request);
    requireOperation(actor, "manage");
    signal?.throwIfAborted();
    return this.db.transaction(async (tx) => {
      // Nested services keep this same owner transaction/lock; neither requests roots.
      const service = new BusinessSourceService(tx, this.options),
        originRequest: AcceptanceSupportReview = {
          input: request.input,
          future: request.future,
          effect: "review_existing_acceptance_support",
        },
        original = await service.acceptanceSupportOriginal(
          actor,
          originRequest,
          signal,
        ),
        mem = new MemoryService(tx, { now: () => this.now() });
      const members = async (): Promise<MemoryRecord[]> => {
        const selected = (
          await tx.query<{ manifest: { selectedRefs: MemoryRef[] } }>(
            `SELECT manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND scope=$3`,
            [
              actor.ownerId,
              request.input.context.contextId,
              request.input.scope,
            ],
          )
        ).rows[0]?.manifest.selectedRefs;
        const result: MemoryRecord[] = [];
        for (const change of request.changes) {
          if (change.field !== "responsible") continue;
          const candidate = await mem.getMemory(
            actor,
            change.proposed.objectId,
          );
          if (
            !selected?.some((r) => hash(r) === hash(change.proposed)) ||
            candidate.scope !== request.input.scope ||
            candidate.revision !== change.proposed.revision ||
            candidate.superseded ||
            !candidate.dependenciesValid ||
            candidate.payload.kind !== "entity" ||
            candidate.payload.entityType !== "person"
          )
            fail("acceptance_correction_member_conflict");
          result.push(candidate);
        }
        return result;
      };
      const proposedMembers = await members(),
        result = compareAcceptanceCorrection(
          request,
          original,
          proposedMembers,
        ),
        latest = await service.acceptanceSupportOriginal(
          actor,
          originRequest,
          signal,
        );
      const fingerprint = (value: AcceptanceSupportOriginal) =>
        hash({
          ...value.comparison,
          future: { ...value.comparison.future, dependenciesValid: false },
          event: { ...value.comparison.event, dependenciesValid: false },
        });
      if (
        fingerprint(latest) !== fingerprint(original) ||
        hash(await members()) !== hash(proposedMembers)
      )
        fail("acceptance_correction_conflict");
      // Recheck Context after the last proposed-person read, including elapsed time.
      await mem.inspectFutureHandover(actor, request.input, {
        now: () => this.now(),
      });
      signal?.throwIfAborted();
      return result;
    });
  }
  async acceptanceSupportOriginal(
    actor: Actor,
    request: AcceptanceSupportReview,
    signal?: AbortSignal,
  ): Promise<AcceptanceSupportOriginal> {
    request = acceptanceSupportReviewSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const initial = await new MemoryService(this.db).inspectFutureHandover(
      actor,
      request.input,
      { now: () => this.now() },
    );
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          request.input.writeEpoch,
        ),
        mem = new MemoryService(tx, { now: () => this.now() });
      const current = await mem.inspectFutureHandover(actor, request.input, {
        now: () => this.now(),
      });
      if (current.token !== initial.token)
        fail("acceptance_support_original_changed");
      const o = await loadAcceptanceSupportOrigin(
        tx,
        actor,
        route.datasetId,
        request,
        this.now(),
      );
      if (
        o.original.payload.kind !== "future_item" ||
        !o.original.payload.terms?.responsible.entity
      )
        fail("acceptance_support_original_changed");
      const different = await mem.inspectIdentityDecision(
        actor,
        {
          action: "revoke",
          decision: o.source.differentDecision,
          scope: request.input.scope,
          context: request.input.context,
          writeEpoch: request.input.writeEpoch,
        },
        { now: () => this.now() },
      );
      const originalResponsible = await mem.getMemory(
        actor,
        o.original.payload.terms.responsible.entity.objectId,
      );
      const response: AcceptanceSupportOriginal = {
        policyVersion: "acceptance-support-original-1",
        purpose: "historical_effect_comparison_only",
        permission: "none",
        canApply: false,
        qualificationRegistered: false,
        comparison: {
          input: request.input,
          role: "historical_effect_not_current",
          original: o.original,
          future: o.future,
          event: o.event,
          member: current.member,
          differentDecision: o.different,
          originalResponsible,
          sources: [
            ...new Map(
              [
                ...current.sources,
                ...different.sources.flatMap((s) => s.quotes),
              ].map((s) => [hash(s), s]),
            ).values(),
          ],
          sourceId: o.source.sourceId,
          originalBase64: o.data.originalBase64,
          originalDigest: o.data.originalDigest,
        },
      };
      if (Buffer.byteLength(JSON.stringify(response), "utf8") > 262144)
        fail("acceptance_support_original_limit");
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      signal?.throwIfAborted();
      const final = await mem.inspectFutureHandover(actor, request.input, {
          now: () => this.now(),
        }),
        latest = await loadAcceptanceSupportOrigin(
          tx,
          actor,
          route.datasetId,
          request,
          this.now(),
        );
      if (final.token !== current.token || latest.digest !== o.digest)
        fail("acceptance_support_original_changed");
      signal?.throwIfAborted();
      return response;
    });
  }
  async acceptanceSupportRegistrationHistory(
    actor: Actor,
    request: RegisterAcceptanceSupport,
    signal?: AbortSignal,
  ) {
    request = registerAcceptanceSupportSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope, "manage");
      const prior = await acceptanceSupportHistory(
        tx,
        actor,
        route.datasetId,
        request,
      );
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      signal?.throwIfAborted();
      return (
        prior ?? {
          ...acceptanceSupportResult("history_not_found"),
          purpose: "history_locator_only",
        }
      );
    });
  }
  async acceptanceSupportEffects(
    actor: Actor,
    input: InspectFutureHandover,
    signal?: AbortSignal,
  ): Promise<AcceptanceSupportChoices> {
    const frame = inspectHandoverSchema.parse(input);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const initial = await new MemoryService(this.db).inspectFutureHandover(
      actor,
      frame,
      { now: () => this.now() },
    );
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        frame.writeEpoch,
      );
      const current = await new MemoryService(tx).inspectFutureHandover(
        actor,
        frame,
        { now: () => this.now() },
      );
      if (current.token !== initial.token)
        fail("acceptance_support_list_changed");
      const rows = (
        await tx.query<{ id: string; revision: number }>(
          `SELECT id,revision FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 AND superseded=false AND payload->>'kind'='future_item' AND payload->'acceptance'->'original'=$4::jsonb AND payload->'acceptance'->'member'=$5::jsonb ORDER BY id LIMIT 33`,
          [
            actor.ownerId,
            route.datasetId,
            frame.scope,
            JSON.stringify(frame.target),
            JSON.stringify(frame.member),
          ],
        )
      ).rows;
      if (rows.length > 32) fail("acceptance_support_list_limit");
      const origins = [];
      for (const row of rows)
        origins.push(
          await loadAcceptanceSupportOrigin(
            tx,
            actor,
            route.datasetId,
            {
              input: frame,
              effect: "review_existing_acceptance_support",
              future: { objectId: row.id, revision: row.revision },
            },
            this.now(),
          ),
        );
      const response: AcceptanceSupportChoices = {
        policyVersion: "acceptance-support-effects-1",
        purpose: "historical_effect_selection_only",
        permission: "none",
        canApply: false,
        complete: true,
        input: frame,
        effects: origins.map((o) => ({
          future: { objectId: o.future.id, revision: o.future.revision },
          event: { objectId: o.event.id, revision: o.event.revision },
          subject:
            o.future.payload.kind === "future_item"
              ? o.future.payload.subject
              : "",
          acceptedAt: o.source.acceptedAt,
          effectiveAt: o.source.effectiveAt,
          firstEvidenceWindow: {
            observedAt: o.source.observedAt,
            validUntil: o.source.validUntil,
          },
          support: o.future.dependenciesValid
            ? Date.parse(o.source.validUntil) > this.now().getTime()
              ? "first_window_current"
              : "independent_support_current"
            : "historical_effect_not_current",
        })),
      };
      if (Buffer.byteLength(JSON.stringify(response), "utf8") > 65536)
        fail("acceptance_support_list_limit");
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      await requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch);
      signal?.throwIfAborted();
      const final = await new MemoryService(tx).inspectFutureHandover(
        actor,
        frame,
        { now: () => this.now() },
      );
      if (final.token !== current.token)
        fail("acceptance_support_list_changed");
      for (let i = 0; i < rows.length; i++) {
        const latest = await loadAcceptanceSupportOrigin(
          tx,
          actor,
          route.datasetId,
          {
            input: frame,
            effect: "review_existing_acceptance_support",
            future: { objectId: rows[i].id, revision: rows[i].revision },
          },
          this.now(),
        );
        if (
          latest.digest !== origins[i].digest ||
          latest.future.dependenciesValid !==
            origins[i].future.dependenciesValid
        )
          fail("acceptance_support_list_changed");
      }
      signal?.throwIfAborted();
      return response;
    });
  }
  /** A new explicit command always authenticates again; a prior review is never authority. */
  async registerAcceptanceSupport(
    actor: Actor,
    request: RegisterAcceptanceSupport,
    signal?: AbortSignal,
  ) {
    request = registerAcceptanceSupportSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    const history = await this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope, "manage");
      const prior = await acceptanceSupportHistory(
        tx,
        actor,
        route.datasetId,
        request,
      );
      await this.options.reauthorize?.(tx, actor);
      signal?.throwIfAborted();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      signal?.throwIfAborted();
      return prior;
    });
    if (history) return history;
    const reviewRequest = {
      input: request.input,
      effect: "review_existing_acceptance_support" as const,
      future: request.future,
    };
    await new MemoryService(this.db).inspectFutureHandover(
      actor,
      request.input,
      { now: () => this.now() },
    );
    const origin = await this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      return loadAcceptanceSupportOrigin(
        tx,
        actor,
        route.datasetId,
        reviewRequest,
        this.now(),
      );
    });
    if (Date.parse(origin.source.validUntil) > this.now().getTime())
      return acceptanceSupportResult("blocked", "first_support_still_current");
    const outcome = await this.verify(
      actor,
      request.input,
      Buffer.from(origin.data.originalBase64, "base64"),
      signal,
      origin.source.sourceId,
      ["accept_new_obligation"],
      false,
      {
        input: request.input,
        effects: ["accept_new_obligation"],
        standardSourceId: null,
        idempotencyKey: "existing-acceptance-support-registration",
      },
      undefined,
      false,
      undefined,
      undefined,
      false,
      { request: reviewRequest, digest: origin.digest, registration: request },
    );
    if ("supportRegistration" in outcome && outcome.supportRegistration)
      return outcome.supportRegistration as Awaited<
        ReturnType<typeof publishAcceptanceSupport>
      >;
    return acceptanceSupportResult(outcome.status, outcome.reason);
  }
  /** Existing exact effect review only: never refreshes the effect or registers a qualification. */
  async reviewAcceptanceSupport(
    actor: Actor,
    request: AcceptanceSupportReview,
    signal?: AbortSignal,
  ): Promise<AcceptanceSupportReviewResult> {
    request = acceptanceSupportReviewSchema.parse(request);
    requireOperation(actor, "manage");
    await this.options.reauthorize?.(this.db, actor);
    signal?.throwIfAborted();
    await new MemoryService(this.db).inspectFutureHandover(
      actor,
      request.input,
      { now: () => this.now() },
    );
    const origin = await this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope, "manage");
      return loadAcceptanceSupportOrigin(
        tx,
        actor,
        route.datasetId,
        request,
        this.now(),
      );
    });
    const outcome = await this.verify(
      actor,
      request.input,
      Buffer.from(origin.data.originalBase64, "base64"),
      signal,
      origin.source.sourceId,
      ["accept_new_obligation"],
      false,
      {
        input: request.input,
        effects: ["accept_new_obligation"],
        standardSourceId: null,
        idempotencyKey: "existing-acceptance-support-review",
      },
      undefined,
      false,
      undefined,
      undefined,
      false,
      { request, digest: origin.digest },
    );
    if ("supportReview" in outcome && outcome.supportReview)
      return outcome.supportReview as AcceptanceSupportReviewResult;
    return supportReviewResult(outcome.status, outcome.reason);
  }
  /** Fresh read-only source review. Does not create qualifications, Evidence or effects. */
  async previewAcceptance(
    actor: Actor,
    id: string,
    input: InspectFutureHandover,
    signal?: AbortSignal,
  ): Promise<AcceptancePreview> {
    const frame = inspectHandoverSchema.parse(input),
      stored = await this.get(actor, id);
    const p = readHandoverBusinessReceipt(stored.original).receipt.payload;
    const blocked = (reason: string): AcceptancePreview => ({
      policyVersion: "handover-acceptance-preview-1",
      purpose: "acceptance_review_only",
      status: "blocked",
      reason,
      permission: "none",
      canApply: false,
    });
    if (Date.parse(p.expiresAt) <= this.now().getTime())
      return blocked("signed_material_expired");
    const result = await this.verify(
      actor,
      frame,
      stored.original,
      signal,
      id,
      ["accept_new_obligation"],
      false,
      {
        input: frame,
        effects: ["accept_new_obligation"],
        standardSourceId: null,
        idempotencyKey: "acceptance-preview",
      },
      undefined,
      true,
    );
    let preview: AcceptancePreview["preview"];
    if ("preview" in result && result.preview) {
      if (!("differentDecision" in result.preview))
        fail("acceptance_preview_protocol");
      preview = result.preview;
    }
    return {
      policyVersion: "handover-acceptance-preview-1",
      purpose: "acceptance_review_only",
      status: result.status,
      permission: "none",
      canApply: false,
      reason: result.reason,
      validUntil: result.validUntil,
      preview,
    };
  }
  private async verify(
    actor: Actor,
    input: InspectFutureHandover,
    bytes: Uint8Array,
    signal?: AbortSignal,
    checkedSourceId?: string,
    assessmentEffects?: ConsumptionEffect[],
    persistStandard = false,
    qualification?: QualifyHandover,
    consumption?: ConsumeAcceptance,
    acceptancePreview = false,
    standardDeclaration?: ConsumeStandardDeclaration,
    releaseConsumption?: ConsumeRelease,
    standardEffectPreview = false,
    supportReview?: {
      request: AcceptanceSupportReview;
      digest: string;
      registration?: RegisterAcceptanceSupport;
    },
  ) {
    requireOperation(actor, "manage");
    const read = readHandoverBusinessReceipt(bytes),
      raw = read.original;
    await this.options.reauthorize?.(this.db, actor);
    const frame = inspectHandoverSchema.parse(input);
    await this.db.transaction((tx) =>
      requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch),
    );
    const initial = await new MemoryService(this.db).inspectFutureHandover(
      actor,
      frame,
      { now: () => this.now() },
    );
    if (
      initial.target.payload.kind !== "future_item" ||
      !initial.target.payload.terms?.handoverBasis
    )
      fail("business_source_ineligible");
    const terms = initial.target.payload.terms,
      basis = terms.handoverBasis!;
    if (hash(basis.member) !== hash(frame.member))
      fail("business_source_member_mismatch");
    const binding: HandoverBusinessBinding = {
      ownerId: actor.ownerId,
      scope: frame.scope,
      target: frame.target,
      termsHash: handoverTermsHash(terms),
      originalResponsibleHash: handoverOriginalResponsibleHash(
        terms.responsible,
      ),
      member: frame.member,
      effectiveAt: basis.effectiveAt,
      releaseCriterion: basis.releaseCondition,
    };
    const p = read.receipt.payload;
    if (
      p.ownerId !== actor.ownerId ||
      p.scope !== frame.scope ||
      hash(p.target) !== hash(frame.target) ||
      hash(p.member) !== hash(frame.member)
    )
      return result("blocked", "binding_mismatch");
    const firstProvider = this.provider(actor, frame.writeEpoch);
    if (!firstProvider) return result("unavailable", "provider_unavailable");
    signal?.throwIfAborted();
    const controller = new AbortController(),
      started = this.now().getTime(),
      deadline =
        started + Math.min(10000, Math.max(1, this.options.timeoutMs ?? 10000));
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          controller.abort();
          reject(new Error("source_timeout"));
        },
        Math.min(10000, Math.max(1, this.options.timeoutMs ?? 10000)),
      );
    });
    const query = {
      ownerId: actor.ownerId,
      issuerId: p.issuerId,
      keyId: p.keyId,
      scope: frame.scope,
      target: frame.target,
      termsHash: binding.termsHash,
      originalResponsibleHash: binding.originalResponsibleHash,
      member: frame.member,
      effectiveAt: binding.effectiveAt,
      releaseCriterionHash:
        binding.releaseCriterion === null
          ? null
          : handoverReleaseCriterionHash(binding.releaseCriterion),
    };
    const lifeQuery = {
      ownerId: actor.ownerId,
      issuerId: p.issuerId,
      receiptId: p.receiptId,
      payloadDigest: hash(p),
    };
    const standardQuery =
      (standardDeclaration ||
        releaseConsumption ||
        (assessmentEffects?.includes("release_original_obligation") &&
          p.originalRelease)) &&
      query.releaseCriterionHash &&
      initial.target.payload.kind === "future_item" &&
      initial.target.payload.terms?.completionCriterion
        ? {
            ...query,
            releaseCriterionHash: query.releaseCriterionHash,
            completionCriterionHash: handoverReleaseCriterionHash(
              initial.target.payload.terms.completionCriterion,
            ),
          }
        : undefined;
    const run = async () => {
      let firstOriginal: StandardOriginalMaterial | undefined;
      const loadStandard = async (): Promise<ReleaseStandard | undefined> => {
        if (!standardQuery) return undefined;
        const provider = this.standardProvider(actor, frame.writeEpoch);
        if (!provider) return undefined;
        if (persistStandard) {
          if (!provider.material)
            throw new Error("standard_original_unavailable");
          const original = structuredClone(
            await provider.material(standardQuery, controller.signal),
          );
          const read = readStandardOriginal(original, this.now());
          if (hash(read.query) !== hash(standardQuery))
            fail("business_release_standard_changed");
          firstOriginal ??= original;
          return read.standard;
        }
        return releaseStandardSchema.parse(
          await provider.declaration(standardQuery, controller.signal),
        );
      };
      const load = async (provider: HandoverBusinessProvider) => {
        const [a, l] = await Promise.all([
          provider.authority(query, controller.signal),
          provider.lifecycle(lifeQuery, controller.signal),
        ]);
        return {
          a: businessAuthoritySchema.parse(a),
          l: businessLifecycleSchema.parse(l),
        };
      };
      const first = await load(firstProvider),
        check = checkHandoverBusinessControlClaims(
          raw,
          binding,
          first.a,
          first.l,
          this.now(),
        );
      if (check.status !== "matched_control_claims")
        return result("blocked", check.reason);
      const firstStandard = await loadStandard();
      if (persistStandard && (!firstStandard || !firstOriginal))
        return standardSourceResult(
          "unavailable",
          "standard_original_unavailable",
        );
      const firstStandardControl = firstStandard
        ? await this.db.transaction((tx) =>
            this.standardControl(tx, actor, firstStandard),
          )
        : undefined;
      const until = Math.min(
        deadline,
        Date.parse(check.validUntil!),
        firstStandard
          ? Math.min(
              Date.parse(firstStandard.expiresAt),
              Date.parse(firstStandard.validUntil),
            )
          : Infinity,
      );
      const material = prepareHandoverBusinessMaterial(
        raw,
        binding,
        first.a,
        this.now(),
      );
      const keys = {
        authority: businessControlKey(query),
        lifecycle: businessControlKey(lifeQuery),
      };
      const controls = await this.db.transaction((tx) =>
        this.controls(tx, actor, frame.writeEpoch, p.issuerId, keys, first),
      );
      const secondProvider = this.provider(actor, frame.writeEpoch);
      if (!secondProvider) fail("business_source_controls_changed");
      const second = await load(secondProvider);
      const secondStandard = await loadStandard();
      if (
        (firstStandard ? releaseStandardContentHash(firstStandard) : null) !==
        (secondStandard ? releaseStandardContentHash(secondStandard) : null)
      )
        fail("business_release_standard_changed");
      if (
        hash(first.a) !== hash(second.a) ||
        hash({ ...first.l, checkedAt: null, validUntil: null }) !==
          hash({ ...second.l, checkedAt: null, validUntil: null })
      )
        fail("business_source_controls_changed");
      return this.db.transaction(async (tx) => {
        controller.signal.throwIfAborted();
        await this.options.reauthorize?.(tx, actor);
        const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          frame.writeEpoch,
        );
        const final = await new MemoryService(tx).inspectFutureHandover(
          actor,
          frame,
          { now: () => this.now() },
        );
        if (final.token !== initial.token)
          fail("business_source_context_changed");
        const current = await this.controls(
          tx,
          actor,
          frame.writeEpoch,
          p.issuerId,
          keys,
          second,
        );
        const standardControl = secondStandard
          ? await this.standardControl(tx, actor, secondStandard)
          : undefined;
        if (
          hash(standardControl ?? null) !== hash(firstStandardControl ?? null)
        )
          fail("business_release_standard_changed");
        if (hash(current) !== hash(controls) || this.now().getTime() >= until)
          fail("business_source_controls_changed");
        const key = businessReceiptKey(p.issuerId, p.receiptId),
          bindingHash = hash({ datasetId: route.datasetId, binding, controls });
        const prior = (
          await tx.query<{
            digest: string;
            binding_hash: string;
            source_id: string;
            dataset_id: string;
            status: string;
            expires_at: Date | string;
          }>(
            "SELECT digest,binding_hash,source_id,dataset_id,status,expires_at FROM pcl_handover_business_replays WHERE owner_id=$1 AND receipt_key=$2 FOR UPDATE",
            [actor.ownerId, key],
          )
        ).rows[0];
        if (checkedSourceId) {
          const stored = (
            await tx.query<StoredRow>(
              `SELECT id,scope,status,data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 FOR UPDATE`,
              [actor.ownerId, checkedSourceId],
            )
          ).rows[0];
          if (
            !prior ||
            !stored ||
            (!qualification &&
              !standardDeclaration &&
              !releaseConsumption &&
              stored.status !== "stored") ||
            (!qualification &&
              !standardDeclaration &&
              !releaseConsumption &&
              prior.status !== "stored") ||
            prior.status === "deleted" ||
            prior.source_id !== stored.id ||
            prior.dataset_id !== route.datasetId ||
            prior.digest !== material.payloadDigest ||
            (!qualification &&
              !standardDeclaration &&
              !releaseConsumption &&
              prior.binding_hash !== bindingHash)
          )
            return result("blocked", "source_not_current");
          const data = validateBusinessSourceData(stored.data);
          const limit =
            qualification || standardDeclaration || releaseConsumption
              ? until
              : Math.min(
                  until,
                  Date.parse(data.validUntil),
                  new Date(prior.expires_at).getTime(),
                );
          if (
            (qualification || standardDeclaration || releaseConsumption) &&
            (prior.binding_hash !==
              hash({
                datasetId: route.datasetId,
                binding: data.binding,
                controls: data.controls,
              }) ||
              data.controls.authority.anchor !== current.authority.anchor ||
              data.controls.lifecycle.anchor !== current.lifecycle.anchor)
          )
            return qualificationResult("blocked", "source_history_mismatch");
          if (
            data.originalDigest !== material.originalDigest ||
            data.payloadDigest !== material.payloadDigest ||
            hash(data.binding) !== hash(binding) ||
            (!qualification &&
              !standardDeclaration &&
              !releaseConsumption &&
              hash(data.controls) !== hash(current)) ||
            this.now().getTime() >= limit
          )
            return result("blocked", "source_not_current");
          await this.options.reauthorize?.(tx, actor);
          controller.signal.throwIfAborted();
          if (this.now().getTime() >= limit) fail("business_source_late");
          if (persistStandard) {
            if (
              !firstOriginal ||
              !secondStandard ||
              !standardControl ||
              !firstStandard
            )
              fail("business_release_standard_changed");
            const firstRead = readStandardOriginal(firstOriginal, this.now());
            if (
              firstRead.anchor !== standardControl.anchor ||
              releaseStandardContentHash(firstRead.standard) !==
                standardControl.digest ||
              compareReleaseStandard(
                p,
                final.target.payload.kind === "future_item"
                  ? final.target.payload.terms?.completionCriterion
                  : null,
                secondStandard,
                this.now(),
              ).length
            )
              fail("business_release_standard_changed");
            const storedStandard = await storeVerifiedStandard(
              tx,
              actor,
              route.datasetId,
              firstOriginal,
              standardControl,
              Math.min(limit, Date.parse(firstStandard.validUntil)),
              this.now(),
            );
            await this.options.reauthorize?.(tx, actor);
            controller.signal.throwIfAborted();
            if (
              this.now().getTime() >=
              Math.min(limit, Date.parse(firstStandard.validUntil))
            )
              fail("business_source_late");
            return storedStandard;
          }
          if (standardDeclaration) {
            if (
              !standardQuery ||
              !firstStandard ||
              !secondStandard ||
              !standardControl
            )
              return standardDeclarationResult(
                "unavailable",
                "standard_declaration_unavailable",
              );
            if (hash(data.controls) !== hash(current))
              return standardDeclarationResult(
                "blocked",
                "original_control_material_mismatch",
              );
            const row = (
              await tx.query<{ data: unknown }>(
                `SELECT data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 FOR UPDATE`,
                [actor.ownerId, standardDeclaration.standardSourceId],
              )
            ).rows[0];
            if (!row)
              return standardDeclarationResult(
                "blocked",
                "standard_original_unavailable",
              );
            const saved = validateStandardSourceData(row.data),
              original = readStandardOriginal(
                saved,
                new Date(saved.acceptedAt),
              );
            if (hash(original.query) !== hash(standardQuery))
              return standardDeclarationResult(
                "blocked",
                "standard_history_mismatch",
              );
            let reference;
            try {
              reference = prepareStandardEvidenceReference(
                standardDeclaration.standardSourceId,
                saved,
                secondStandard,
                standardControl,
                actor.ownerId,
                frame.scope,
                this.now(),
                Math.min(
                  Date.parse(check.validUntil!),
                  Date.parse(firstStandard.validUntil),
                  Date.parse(second.l.validUntil),
                  Date.parse(p.expiresAt),
                ),
              );
              if (
                !(await standardEvidenceCurrent(
                  tx,
                  actor.ownerId,
                  frame.scope,
                  reference,
                  this.now(),
                ))
              )
                return standardDeclarationResult(
                  "blocked",
                  "standard_history_mismatch",
                );
            } catch {
              return standardDeclarationResult(
                "blocked",
                "standard_history_mismatch",
              );
            }
            const repeated = await standardDeclarationHistory(
              tx,
              actor,
              standardDeclaration,
            );
            if (repeated)
              return standardEffectPreview
                ? standardEffectPreviewResult(
                    "blocked",
                    "standard_declaration_already_recorded",
                  )
                : repeated;
            if (standardEffectPreview) {
              if (
                final.target.payload.kind !== "future_item" ||
                final.target.payload.acceptance
              )
                return standardEffectPreviewResult(
                  "blocked",
                  "original_target_required",
                );
              const preview = await buildStandardEffectPreview(
                tx,
                actor,
                standardDeclaration,
                final,
                stored.id,
                data,
                saved,
                reference,
                limit,
              );
              await this.options.reauthorize?.(tx, actor);
              controller.signal.throwIfAborted();
              await requireOwnerRoute(
                tx,
                actor.ownerId,
                "pcl",
                frame.writeEpoch,
              );
              controller.signal.throwIfAborted();
              const last = await new MemoryService(tx).inspectFutureHandover(
                actor,
                frame,
                { now: () => this.now() },
              );
              if (
                !(await selectedBusinessStillPresent(
                  tx,
                  actor,
                  frame,
                  last.target,
                  stored.id,
                  data,
                )) ||
                last.token !== final.token ||
                !(await standardEvidenceCurrent(
                  tx,
                  actor.ownerId,
                  frame.scope,
                  reference,
                  this.now(),
                ))
              )
                fail("standard_effect_preview_changed");
              await this.controls(
                tx,
                actor,
                frame.writeEpoch,
                p.issuerId,
                keys,
                second,
              );
              await this.options.reauthorize?.(tx, actor);
              controller.signal.throwIfAborted();
              await requireOwnerRoute(
                tx,
                actor.ownerId,
                "pcl",
                frame.writeEpoch,
              );
              controller.signal.throwIfAborted();
              if (this.now().getTime() >= limit)
                fail("standard_effect_preview_late");
              return preview;
            }
            const written = await new MemoryService(tx, {
              now: () => this.now(),
            }).commitAuthenticatedStandardDeclaration(actor, reference);
            await this.options.reauthorize?.(tx, actor);
            controller.signal.throwIfAborted();
            const afterRoute = await requireOwnerRoute(
              tx,
              actor.ownerId,
              "pcl",
              frame.writeEpoch,
            );
            const afterControls = await this.controls(
              tx,
              actor,
              frame.writeEpoch,
              p.issuerId,
              keys,
              second,
            );
            const afterSource = (
              await tx.query<{ data: unknown }>(
                `SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
                [actor.ownerId, stored.id],
              )
            ).rows[0];
            const afterStandard = (
              await tx.query<{ data: unknown }>(
                `SELECT data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
                [actor.ownerId, standardDeclaration.standardSourceId],
              )
            ).rows[0];
            if (
              !afterStandard ||
              hash(afterStandard.data) !== hash(saved) ||
              afterRoute.datasetId !== route.datasetId ||
              hash(afterControls) !== hash(current) ||
              !afterSource ||
              hash(afterSource.data) !== hash(data) ||
              !(await standardEvidenceCurrent(
                tx,
                actor.ownerId,
                frame.scope,
                reference,
                this.now(),
              )) ||
              !(
                await new MemoryService(tx, {
                  now: () => this.now(),
                }).getMemory(actor, written.entityId)
              ).dependenciesValid
            )
              fail("standard_consumption_changed");
            if (this.now().getTime() >= limit)
              fail("standard_consumption_late");
            return {
              ...standardDeclarationResult(
                written.duplicate ? "already_committed" : "committed",
              ),
              purpose: written.purpose,
              event: { objectId: written.entityId, revision: written.revision },
              atomicCommitImplemented: true as const,
            };
          }
          if (releaseConsumption) {
            if (
              !standardQuery ||
              !firstStandard ||
              !secondStandard ||
              !standardControl
            )
              return releaseConsumptionResult(
                "unavailable",
                "standard_declaration_unavailable",
              );
            if (hash(data.controls) !== hash(current))
              return releaseConsumptionResult(
                "blocked",
                "original_control_material_mismatch",
              );
            const identity = await new MemoryService(tx).getIdentityView(
              actor,
              frame.scope,
            );
            const review = assessHandoverConsumptionSemantics(
              final.target,
              final.member,
              p,
              identity,
              ["release_original_obligation"],
              this.now(),
              secondStandard,
            );
            if (!review.complete)
              return {
                ...releaseConsumptionResult(
                  "blocked",
                  "semantic_conditions_incomplete",
                ),
                review,
              };
            const row = (
              await tx.query<{ data: unknown }>(
                `SELECT data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 FOR UPDATE`,
                [actor.ownerId, releaseConsumption.standardSourceId],
              )
            ).rows[0];
            if (!row)
              return releaseConsumptionResult(
                "blocked",
                "standard_original_unavailable",
              );
            const saved = validateStandardSourceData(row.data),
              original = readStandardOriginal(
                saved,
                new Date(saved.acceptedAt),
              );
            if (hash(original.query) !== hash(standardQuery))
              return releaseConsumptionResult(
                "blocked",
                "standard_history_mismatch",
              );
            let reference;
            try {
              reference = prepareStandardEvidenceReference(
                releaseConsumption.standardSourceId,
                saved,
                secondStandard,
                standardControl,
                actor.ownerId,
                frame.scope,
                this.now(),
                Math.min(
                  Date.parse(check.validUntil!),
                  Date.parse(firstStandard.validUntil),
                  Date.parse(second.l.validUntil),
                  Date.parse(p.expiresAt),
                ),
              );
              if (
                !(await standardEvidenceCurrent(
                  tx,
                  actor.ownerId,
                  frame.scope,
                  reference,
                  this.now(),
                ))
              )
                return releaseConsumptionResult(
                  "blocked",
                  "standard_history_mismatch",
                );
            } catch {
              return releaseConsumptionResult(
                "blocked",
                "standard_history_mismatch",
              );
            }
            let release;
            try {
              release = prepareReleaseEvidenceReference(
                stored.id,
                data,
                reference,
                saved,
                actor.ownerId,
                frame.scope,
                this.now(),
                limit,
              );
              if (
                !(await releaseEvidenceCurrent(
                  tx,
                  actor.ownerId,
                  frame.scope,
                  release,
                  reference,
                  this.now(),
                ))
              )
                return releaseConsumptionResult(
                  "blocked",
                  "release_history_mismatch",
                );
            } catch {
              return releaseConsumptionResult(
                "blocked",
                "release_history_mismatch",
              );
            }
            const repeated = await releaseConsumptionHistory(
              tx,
              actor,
              releaseConsumption,
              p.effectiveAt,
            );
            if (repeated)
              return standardEffectPreview
                ? standardEffectPreviewResult(
                    "blocked",
                    "release_already_recorded",
                  )
                : repeated;
            if (standardEffectPreview) {
              if (
                final.target.payload.kind !== "future_item" ||
                final.target.payload.acceptance ||
                !final.target.payload.terms?.responsible.entity ||
                final.target.payload.terms.responsible.basis?.group
              )
                return standardEffectPreviewResult(
                  "blocked",
                  "original_individual_subject_unresolved",
                );
              const preview = await buildStandardEffectPreview(
                tx,
                actor,
                releaseConsumption,
                final,
                stored.id,
                data,
                saved,
                reference,
                limit,
                release,
              );
              await this.options.reauthorize?.(tx, actor);
              controller.signal.throwIfAborted();
              await requireOwnerRoute(
                tx,
                actor.ownerId,
                "pcl",
                frame.writeEpoch,
              );
              controller.signal.throwIfAborted();
              const last = await new MemoryService(tx).inspectFutureHandover(
                actor,
                frame,
                { now: () => this.now() },
              );
              if (
                !(await selectedBusinessStillPresent(
                  tx,
                  actor,
                  frame,
                  last.target,
                  stored.id,
                  data,
                )) ||
                last.token !== final.token ||
                !(await releaseEvidenceCurrent(
                  tx,
                  actor.ownerId,
                  frame.scope,
                  release,
                  reference,
                  this.now(),
                ))
              )
                fail("standard_effect_preview_changed");
              await this.controls(
                tx,
                actor,
                frame.writeEpoch,
                p.issuerId,
                keys,
                second,
              );
              await this.options.reauthorize?.(tx, actor);
              controller.signal.throwIfAborted();
              await requireOwnerRoute(
                tx,
                actor.ownerId,
                "pcl",
                frame.writeEpoch,
              );
              controller.signal.throwIfAborted();
              if (this.now().getTime() >= limit)
                fail("standard_effect_preview_late");
              return preview;
            }
            const written = await new MemoryService(tx, {
              now: () => this.now(),
            }).commitAuthenticatedRelease(actor, release, reference);
            await this.options.reauthorize?.(tx, actor);
            controller.signal.throwIfAborted();
            if (this.now().getTime() >= limit) fail("release_consumption_late");
            const afterRoute = await requireOwnerRoute(
              tx,
              actor.ownerId,
              "pcl",
              frame.writeEpoch,
            );
            const afterControls = await this.controls(
              tx,
              actor,
              frame.writeEpoch,
              p.issuerId,
              keys,
              second,
            );
            const afterSource = (
              await tx.query<{ data: unknown }>(
                `SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
                [actor.ownerId, stored.id],
              )
            ).rows[0];
            const afterStandard = (
              await tx.query<{ data: unknown }>(
                `SELECT data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
                [actor.ownerId, releaseConsumption.standardSourceId],
              )
            ).rows[0];
            if (
              !afterStandard ||
              hash(afterStandard.data) !== hash(saved) ||
              afterRoute.datasetId !== route.datasetId ||
              hash(afterControls) !== hash(current) ||
              !afterSource ||
              hash(afterSource.data) !== hash(data) ||
              !(await standardEvidenceCurrent(
                tx,
                actor.ownerId,
                frame.scope,
                reference,
                this.now(),
              )) ||
              !(
                await new MemoryService(tx, {
                  now: () => this.now(),
                }).getMemory(actor, written.future.objectId)
              ).dependenciesValid
            )
              fail("release_consumption_changed");
            if (
              !(await releaseEvidenceCurrent(
                tx,
                actor.ownerId,
                frame.scope,
                release,
                reference,
                this.now(),
              ))
            )
              fail("release_consumption_changed");
            const installed = await releaseConsumptionHistory(
              tx,
              actor,
              releaseConsumption,
              p.effectiveAt,
            );
            if (
              !installed ||
              hash(installed.event) !== hash(written.event) ||
              hash(installed.future) !== hash(written.future)
            )
              fail("release_consumption_changed");
            await this.options.reauthorize?.(tx, actor);
            controller.signal.throwIfAborted();
            await requireOwnerRoute(tx, actor.ownerId, "pcl", frame.writeEpoch);
            controller.signal.throwIfAborted();
            if (this.now().getTime() >= limit) fail("release_consumption_late");
            return {
              ...releaseConsumptionResult(
                written.duplicate ? "already_committed" : "committed",
              ),
              purpose: written.purpose,
              event: written.event,
              future: written.future,
              atomicCommitImplemented: true as const,
            };
          }
          if (assessmentEffects) {
            const identity = await new MemoryService(tx).getIdentityView(
              actor,
              frame.scope,
            );
            const review = assessHandoverConsumptionSemantics(
              final.target,
              final.member,
              p,
              identity,
              assessmentEffects,
              this.now(),
              secondStandard,
            );
            const selected =
              (
                await tx.query<{
                  manifest: {
                    selectedRefs: { objectId: string; revision: number }[];
                  };
                }>(
                  `SELECT manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
                  [actor.ownerId, frame.context.contextId],
                )
              ).rows[0]?.manifest.selectedRefs ?? [];
            for (const item of review.items) {
              const supporting = item.proposedRelationship?.differentDecision;
              if (
                supporting &&
                !selected.some(
                  (r) =>
                    r.objectId === supporting.objectId &&
                    r.revision === supporting.revision,
                )
              ) {
                item.status = "blocked";
                item.reasons.push("identity_decision_outside_current_context");
                delete item.proposedRelationship;
              }
            }
            review.complete = review.items.every(
              (item) => item.status === "matching_source_semantics",
            );
            if (qualification) {
              if (!review.complete)
                return {
                  ...qualificationResult(
                    "blocked",
                    "semantic_conditions_incomplete",
                  ),
                  review,
                };
              if (
                acceptancePreview &&
                (
                  await tx.query(
                    "SELECT 1 FROM pcl_handover_consumptions WHERE owner_id=$1 AND receipt_key=$2",
                    [actor.ownerId, key],
                  )
                ).rows.length
              )
                return consumptionResult("blocked", "receipt_already_consumed");
              if (supportReview) {
                const origin = await loadAcceptanceSupportOrigin(
                    tx,
                    actor,
                    route.datasetId,
                    supportReview.request,
                    this.now(),
                  ),
                  supporting =
                    review.items[0].proposedRelationship?.differentDecision;
                if (
                  origin.digest !== supportReview.digest ||
                  origin.source.sourceId !== stored.id ||
                  !supporting ||
                  hash(supporting) !== hash(origin.source.differentDecision) ||
                  hash(current) !== hash(origin.source.controls) ||
                  hash(data) !== hash(origin.data)
                )
                  fail("acceptance_support_origin_changed");
                const mem = new MemoryService(tx, { now: () => this.now() }),
                  different = await mem.inspectIdentityDecision(
                    actor,
                    {
                      action: "revoke",
                      decision: supporting,
                      scope: frame.scope,
                      context: frame.context,
                      writeEpoch: frame.writeEpoch,
                    },
                    { now: () => this.now() },
                  );
                if (
                  final.target.payload.kind !== "future_item" ||
                  !final.target.payload.terms?.responsible.entity
                )
                  fail("acceptance_support_origin_changed");
                const originalResponsible = await mem.getMemory(
                    actor,
                    final.target.payload.terms.responsible.entity.objectId,
                  ),
                  sources = [
                    ...new Map(
                      [
                        ...final.sources,
                        ...different.sources.flatMap((s) => s.quotes),
                      ].map((q) => [hash(q), q]),
                    ).values(),
                  ];
                const response = boundedSupportReview({
                  ...supportReviewResult("reviewed"),
                  validUntil: new Date(limit).toISOString(),
                  preview: {
                    input: frame,
                    role: "historical_effect_not_current",
                    original: final.target,
                    future: origin.future,
                    event: origin.event,
                    member: final.member,
                    differentDecision: origin.different,
                    originalResponsible,
                    sources,
                    sourceId: stored.id,
                    originalBase64: data.originalBase64,
                    originalDigest: data.originalDigest,
                  },
                });
                const pending = supportReview.registration
                  ? await prepareAcceptanceSupport(
                      tx,
                      actor,
                      route.datasetId,
                      {
                        policyVersion: "existing-acceptance-support-1",
                        request: supportReview.registration,
                        event: {
                          objectId: origin.event.id,
                          revision: origin.event.revision,
                        },
                        source: origin.source,
                        controls: current,
                        shapes: {
                          original: supportRecordHash(origin.original),
                          future: supportRecordHash(origin.future),
                          event: supportRecordHash(origin.event),
                        },
                        registeredAt: this.now().toISOString(),
                        validUntil: new Date(
                          Math.min(
                            Date.parse(check.validUntil!),
                            Date.parse(second.l.validUntil),
                            Date.parse(p.expiresAt),
                          ),
                        ).toISOString(),
                      },
                      this.now(),
                    )
                  : null;
                await this.options.reauthorize?.(tx, actor);
                controller.signal.throwIfAborted();
                await requireOwnerRoute(
                  tx,
                  actor.ownerId,
                  "pcl",
                  frame.writeEpoch,
                );
                controller.signal.throwIfAborted();
                const checked = await new MemoryService(
                    tx,
                  ).inspectFutureHandover(actor, frame, {
                    now: () => this.now(),
                  }),
                  latest = await loadAcceptanceSupportOrigin(
                    tx,
                    actor,
                    route.datasetId,
                    supportReview.request,
                    this.now(),
                  ),
                  latestControls = await this.controls(
                    tx,
                    actor,
                    frame.writeEpoch,
                    p.issuerId,
                    keys,
                    second,
                  );
                if (
                  checked.token !== final.token ||
                  latest.digest !== origin.digest ||
                  hash(latestControls) !== hash(current) ||
                  this.now().getTime() >= limit
                )
                  fail("acceptance_support_review_changed");
                controller.signal.throwIfAborted();
                if (pending) {
                  const installed = await publishAcceptanceSupport(
                    tx,
                    actor,
                    route.datasetId,
                    pending,
                  );
                  controller.signal.throwIfAborted();
                  await requireOwnerRoute(
                    tx,
                    actor.ownerId,
                    "pcl",
                    frame.writeEpoch,
                  );
                  controller.signal.throwIfAborted();
                  if (
                    this.now().getTime() >= limit ||
                    this.now().getTime() >= Date.parse(pending.data.validUntil)
                  )
                    fail("acceptance_support_registration_late");
                  return {
                    ...result("registered"),
                    supportRegistration: installed,
                  };
                }
                return { ...result("reviewed"), supportReview: response };
              }
              if (acceptancePreview || consumption) {
                const priorRelationship = await acceptedRelationship(
                  tx,
                  actor.ownerId,
                  route.datasetId,
                  p.target,
                  p.member,
                  p.effectiveAt,
                );
                if (priorRelationship)
                  return {
                    ...consumptionResult(
                      "blocked",
                      "acceptance_already_recorded",
                    ),
                    future: priorRelationship,
                    purpose: "history_locator_only",
                  };
              }
              if (acceptancePreview) {
                if (!p.acceptance || hash(current) !== hash(data.controls))
                  return consumptionResult(
                    "blocked",
                    "original_control_material_mismatch",
                  );
                if (
                  (
                    await tx.query(
                      "SELECT 1 FROM pcl_handover_consumptions WHERE owner_id=$1 AND receipt_key=$2",
                      [actor.ownerId, key],
                    )
                  ).rows.length
                )
                  return consumptionResult(
                    "blocked",
                    "receipt_already_consumed",
                  );
                const supporting =
                    review.items[0].proposedRelationship!.differentDecision,
                  mem = new MemoryService(tx, { now: () => this.now() }),
                  different = await mem.inspectIdentityDecision(
                    actor,
                    {
                      action: "revoke",
                      decision: supporting,
                      scope: frame.scope,
                      context: frame.context,
                      writeEpoch: frame.writeEpoch,
                    },
                    { now: () => this.now() },
                  );
                if (
                  final.target.payload.kind !== "future_item" ||
                  !final.target.payload.terms?.responsible.entity
                )
                  fail("acceptance_semantics_invalid");
                const originalResponsible = await mem.getMemory(
                    actor,
                    final.target.payload.terms.responsible.entity.objectId,
                  ),
                  differentDecision = await mem.getMemory(
                    actor,
                    supporting.objectId,
                  );
                const sources = [
                  ...new Map(
                    [
                      ...final.sources,
                      ...different.sources.flatMap((s) => s.quotes),
                    ].map((q) => [hash(q), q]),
                  ).values(),
                ];
                if (
                  sources.length > 32 ||
                  sources.reduce((n, q) => n + q.quote.length, 0) +
                    raw.byteLength >
                    48000
                )
                  fail("acceptance_preview_limit");
                await this.options.reauthorize?.(tx, actor);
                controller.signal.throwIfAborted();
                if (this.now().getTime() >= limit) fail("business_source_late");
                return {
                  ...consumptionResult("reviewed"),
                  validUntil: new Date(limit).toISOString(),
                  preview: {
                    input: frame,
                    target: final.target,
                    member: final.member,
                    originalResponsible,
                    differentDecision,
                    sources,
                    sourceId: stored.id,
                    issuerId: p.issuerId,
                    principalId: p.acceptance.principalId,
                    originalBase64: data.originalBase64,
                    originalDigest: data.originalDigest,
                    effectiveAt: p.effectiveAt,
                    acceptedAt: p.acceptance.acceptedAt,
                  },
                };
              }
              if (consumption) {
                if (!p.acceptance || hash(current) !== hash(data.controls))
                  return consumptionResult(
                    "blocked",
                    "original_control_material_mismatch",
                  );
                const duplicate = await consumedCommand(
                  tx,
                  actor,
                  route.datasetId,
                  stored.id,
                  consumption,
                );
                if (duplicate) return duplicate;
                const used = await tx.query(
                  "SELECT 1 FROM pcl_handover_consumptions WHERE owner_id=$1 AND receipt_key=$2",
                  [actor.ownerId, key],
                );
                if (used.rows.length)
                  return consumptionResult(
                    "blocked",
                    "receipt_already_consumed",
                  );
                const count = (
                  await tx.query<{ n: number }>(
                    "SELECT count(*)::int AS n FROM pcl_handover_consumptions WHERE owner_id=$1",
                    [actor.ownerId],
                  )
                ).rows[0].n;
                if (count >= 4096)
                  return consumptionResult(
                    "blocked",
                    "consumption_history_limit",
                  );
                const relationship = review.items[0].proposedRelationship!;
                const written = await new MemoryService(tx, {
                  now: () => this.now(),
                }).commitAuthenticatedAcceptance(
                  actor,
                  {
                    kind: "business_source",
                    sourceId: stored.id,
                    originalDigest: data.originalDigest,
                    payloadDigest: data.payloadDigest,
                    issuerId: p.issuerId,
                    claim: "accept_new_obligation",
                    principalId: p.acceptance.principalId,
                    acceptedAt: p.acceptance.acceptedAt,
                    effectiveAt: p.effectiveAt,
                    target: p.target,
                    member: p.member,
                    differentDecision: relationship.differentDecision,
                    termsHash: p.termsHash,
                    originalResponsibleHash: p.originalResponsibleHash,
                    controls: current,
                    observedAt: this.now().toISOString(),
                    validUntil: new Date(
                      Math.min(
                        Date.parse(check.validUntil!),
                        Date.parse(second.l.validUntil),
                        Date.parse(p.expiresAt),
                      ),
                    ).toISOString(),
                  },
                  consumption.idempotencyKey,
                );
                await tx.query(
                  `INSERT INTO pcl_handover_consumptions(owner_id,receipt_key,command_key,input_hash,dataset_id,source_id,source_digest,evidence_id,future_id)
                  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                  [
                    actor.ownerId,
                    key,
                    consumption.idempotencyKey,
                    hash({ sourceId: stored.id, request: consumption }),
                    route.datasetId,
                    stored.id,
                    data.payloadDigest,
                    written.evidence.objectId,
                    written.future.objectId,
                  ],
                );
                await this.options.reauthorize?.(tx, actor);
                controller.signal.throwIfAborted();
                if (this.now().getTime() >= limit) fail("consumption_late");
                return {
                  ...consumptionResult("committed"),
                  ...written,
                  atomicCommitImplemented: true as const,
                  purpose: "source_attributed_obligation_acceptance" as const,
                };
              }
              let standard: Parameters<
                typeof registerQualification
              >[3]["standard"] = null;
              if (qualification.standardSourceId) {
                const row = (
                  await tx.query<{ data: unknown; standard_key: string }>(
                    `SELECT data,standard_key FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 FOR UPDATE`,
                    [actor.ownerId, qualification.standardSourceId],
                  )
                ).rows[0];
                if (!row || !secondStandard || !standardControl)
                  return qualificationResult(
                    "blocked",
                    "standard_original_unavailable",
                  );
                const saved = validateStandardSourceData(row.data),
                  original = readStandardOriginal(
                    saved,
                    new Date(saved.acceptedAt),
                  );
                let reference;
                try {
                  reference = prepareStandardEvidenceReference(
                    qualification.standardSourceId,
                    saved,
                    secondStandard,
                    standardControl,
                    actor.ownerId,
                    frame.scope,
                    this.now(),
                    limit,
                  );
                  if (
                    hash(original.query) !== hash(standardQuery) ||
                    !(await standardEvidenceCurrent(
                      tx,
                      actor.ownerId,
                      frame.scope,
                      reference,
                      this.now(),
                    ))
                  )
                    return qualificationResult(
                      "blocked",
                      "standard_history_mismatch",
                    );
                } catch {
                  return qualificationResult(
                    "blocked",
                    "standard_history_mismatch",
                  );
                }
                if (
                  qualification.effects.includes("release_original_obligation")
                ) {
                  try {
                    const release = prepareReleaseEvidenceReference(
                      stored.id,
                      data,
                      reference,
                      saved,
                      actor.ownerId,
                      frame.scope,
                      this.now(),
                      limit,
                    );
                    if (
                      !(await releaseEvidenceCurrent(
                        tx,
                        actor.ownerId,
                        frame.scope,
                        release,
                        reference,
                        this.now(),
                      ))
                    )
                      return qualificationResult(
                        "blocked",
                        "release_history_mismatch",
                      );
                  } catch {
                    return qualificationResult(
                      "blocked",
                      "release_history_mismatch",
                    );
                  }
                }
                standard = {
                  sourceId: qualification.standardSourceId,
                  originalDigest: reference.originalDigest,
                  payloadDigest: reference.payloadDigest,
                  control: reference.control,
                };
              }
              const registered = await registerQualification(
                tx,
                actor,
                route.datasetId,
                {
                  policyVersion: "handover-current-qualification-1",
                  purpose: "authenticated_consumer_input_only",
                  request: qualification,
                  sourceId: stored.id,
                  issuerId: p.issuerId,
                  originalDigest: data.originalDigest,
                  payloadDigest: data.payloadDigest,
                  standard,
                  controls: current,
                  previewToken: final.token,
                  registeredAt: this.now().toISOString(),
                  validUntil: new Date(limit).toISOString(),
                },
                this.now(),
              );
              await this.options.reauthorize?.(tx, actor);
              controller.signal.throwIfAborted();
              if (this.now().getTime() >= limit) fail("qualification_late");
              return registered;
            }
            await this.options.reauthorize?.(tx, actor);
            controller.signal.throwIfAborted();
            if (this.now().getTime() >= limit) fail("business_source_late");
            return {
              ...result("source_condition_review"),
              sourceId: stored.id,
              validUntil: new Date(limit).toISOString(),
              review,
              sourceReference: {
                policyVersion: "handover-source-reference-1" as const,
                purpose: "description_only" as const,
                sourceId: stored.id,
                originalDigest: data.originalDigest,
                payloadDigest: data.payloadDigest,
                target: { ...p.target },
                member: { ...p.member },
                controls: structuredClone(current),
                ...(standardControl
                  ? {
                      releaseStandard: {
                        ...standardControl,
                        qualification: "description_only" as const,
                      },
                    }
                  : {}),
              },
              sourceAuthentication: "root_authenticated_controls" as const,
            };
          }
          return {
            ...result("current_source_claims"),
            sourceId: stored.id,
            checks: check.checks,
            validUntil: new Date(limit).toISOString(),
            sourceAuthentication: "root_authenticated_controls" as const,
            requiresExplicitConsumption: true as const,
          };
        }
        if (prior) {
          if (
            prior.status !== "stored" ||
            prior.digest !== material.payloadDigest ||
            prior.binding_hash !== bindingHash ||
            new Date(prior.expires_at).getTime() <= this.now().getTime()
          ) {
            await tx.query(
              "UPDATE pcl_handover_business_replays SET status=CASE WHEN status='deleted' THEN status ELSE 'retired' END WHERE owner_id=$1 AND receipt_key=$2",
              [actor.ownerId, key],
            );
            await tx.query(
              "UPDATE pcl_handover_business_sources SET status='retired' WHERE owner_id=$1 AND receipt_key=$2",
              [actor.ownerId, key],
            );
            await invalidatePortableCopies(tx, actor.ownerId);
            return result("blocked", "source_replay_retired");
          }
          const stored = (
            await tx.query<StoredRow>(
              `SELECT id,scope,status,data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
              [actor.ownerId, prior.source_id],
            )
          ).rows[0];
          if (!stored || stored.status !== "stored")
            fail("business_source_replay_missing");
          await this.options.reauthorize?.(tx, actor);
          if (this.now().getTime() >= until) fail("business_source_late");
          controller.signal.throwIfAborted();
          return {
            ...result("already_stored"),
            sourceId: stored.id,
            acceptedAt: stored.data.acceptedAt,
            validUntil: stored.data.validUntil,
          };
        }
        const count = Number(
          (
            await tx.query<{ n: string | number }>(
              "SELECT count(*) AS n FROM pcl_handover_business_replays WHERE owner_id=$1",
              [actor.ownerId],
            )
          ).rows[0].n,
        );
        const sourceCount = Number(
          (
            await tx.query<{ n: string | number }>(
              `SELECT count(*) AS n FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
              [actor.ownerId],
            )
          ).rows[0].n,
        );
        if (count >= 4096 || sourceCount >= 256)
          fail("business_source_capacity");
        const id = `bizsource_${randomUUID()}`,
          acceptedAt = this.now().toISOString(),
          validUntil = new Date(until).toISOString();
        const data = validateBusinessSourceData({
          policyVersion: "handover-business-source-1",
          qualification: "snapshot_description_only",
          originalBase64: Buffer.from(material.original).toString("base64"),
          originalDigest: material.originalDigest,
          payloadDigest: material.payloadDigest,
          binding,
          authority: first.a,
          lifecycle: first.l,
          controls,
          acceptedAt,
          validUntil,
        });
        await tx.query(
          `INSERT INTO pcl_handover_business_sources(owner_id,dataset_id,id,scope,issuer_id,receipt_key,status,data) VALUES($1,${activeDatasetSql},$2,$3,$4,$5,'stored',$6::jsonb)`,
          [
            actor.ownerId,
            id,
            frame.scope,
            p.issuerId,
            key,
            JSON.stringify(data),
          ],
        );
        await tx.query(
          "INSERT INTO pcl_handover_business_replays(owner_id,receipt_key,digest,binding_hash,dataset_id,source_id,status,expires_at) VALUES($1,$2,$3,$4,$5,$6,'stored',$7)",
          [
            actor.ownerId,
            key,
            material.payloadDigest,
            bindingHash,
            route.datasetId,
            id,
            validUntil,
          ],
        );
        await invalidatePortableCopies(tx, actor.ownerId);
        await this.options.reauthorize?.(tx, actor);
        if (this.now().getTime() >= until) fail("business_source_late");
        controller.signal.throwIfAborted();
        return { ...result("stored"), sourceId: id, acceptedAt, validUntil };
      });
    };
    try {
      return await Promise.race([run(), timeout]);
    } catch (error) {
      if (error instanceof DomainError || error instanceof AuthError)
        throw error;
      return result("blocked", "source_unavailable");
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      controller.abort();
    }
  }
  private async standardControl(
    tx: Database,
    actor: Actor,
    standard: ReleaseStandard,
  ) {
    const key = releaseStandardControlKey(standard);
    const row = (
      await tx.query<Control>(
        "SELECT anchor_hash,version,content_hash,checked_at,snapshot,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane='authority' AND control_key=$3 FOR UPDATE",
        [actor.ownerId, standard.issuerId, key],
      )
    ).rows[0];
    const at = this.now().getTime();
    if (
      !row ||
      row.revoked ||
      row.quarantined ||
      row.content_hash !== releaseStandardContentHash(standard) ||
      Number(row.version) !== standard.revision ||
      releaseStandardContentHash(releaseStandardSchema.parse(row.snapshot)) !==
        releaseStandardContentHash(standard) ||
      new Date(row.checked_at).getTime() > at ||
      at - new Date(row.checked_at).getTime() > 30000 ||
      Date.parse(standard.validFrom) > at ||
      Date.parse(standard.expiresAt) <= at ||
      Date.parse(standard.validUntil) <= at ||
      Date.parse(releaseStandardSchema.parse(row.snapshot).validUntil) <= at ||
      standard.revoked
    )
      fail("business_release_standard_unregistered");
    return {
      key,
      anchor: row.anchor_hash,
      version: Number(row.version),
      digest: row.content_hash,
    };
  }
  private async controls(
    tx: Database,
    actor: Actor,
    epoch: number,
    issuerId: string,
    keys: { authority: string; lifecycle: string },
    snapshots: {
      a: ReturnType<typeof businessAuthoritySchema.parse>;
      l: ReturnType<typeof businessLifecycleSchema.parse>;
    },
  ) {
    await requireOwnerRoute(tx, actor.ownerId, "pcl", epoch);
    const out = {} as BusinessSourceData["controls"];
    for (const plane of ["authority", "lifecycle"] as const) {
      const row = (
        await tx.query<Control>(
          "SELECT anchor_hash,version,content_hash,checked_at,snapshot,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4 FOR UPDATE",
          [actor.ownerId, issuerId, plane, keys[plane]],
        )
      ).rows[0];
      const expected =
          plane === "authority"
            ? hash(snapshots.a)
            : hash({ ...snapshots.l, checkedAt: null, validUntil: null }),
        version =
          plane === "authority" ? snapshots.a.revision : snapshots.l.sequence,
        at = this.now().getTime();
      if (
        !row ||
        row.revoked ||
        row.quarantined ||
        row.content_hash !== expected ||
        Number(row.version) !== version ||
        new Date(row.checked_at).getTime() > at ||
        at - new Date(row.checked_at).getTime() > 30000
      )
        fail("business_source_control_unregistered");
      const parsed =
        plane === "authority"
          ? businessAuthoritySchema.parse(row.snapshot)
          : businessLifecycleSchema.parse(row.snapshot);
      const snapshotHash =
        plane === "authority"
          ? hash(parsed)
          : hash({ ...parsed, checkedAt: null, validUntil: null });
      if (
        snapshotHash !== expected ||
        (plane === "authority"
          ? Reflect.get(parsed, "revision")
          : Reflect.get(parsed, "sequence")) !== version
      )
        fail("business_source_control_unregistered");
      if (
        plane === "authority"
          ? Date.parse(Reflect.get(parsed, "expiresAt")) <= at
          : Date.parse(Reflect.get(parsed, "validUntil")) <= at
      )
        fail("business_source_control_unregistered");
      out[plane] = {
        key: keys[plane],
        anchor: row.anchor_hash,
        version: Number(row.version),
        digest: row.content_hash,
      };
    }
    return out;
  }
  async get(actor: Actor, id: string) {
    requireOperation(actor, "manage");
    if (
      typeof id !== "string" ||
      id.length > 160 ||
      !/^bizsource_[0-9a-f-]{36}$/.test(id)
    )
      throw new DomainError(
        400,
        "业务来源标识不符合要求。",
        "invalid_business_source_id",
      );
    await this.options.reauthorize?.(this.db, actor);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl");
      const row = (
        await tx.query<StoredRow>(
          `SELECT id,scope,status,data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!row) throw new DomainError(404, "找不到业务来源。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      const data = validateBusinessSourceData(row.data);
      await this.options.reauthorize?.(tx, actor);
      return {
        ...result(row.status),
        sourceId: row.id,
        requiresCurrentVerification: true as const,
        validUntil: data.validUntil,
        original: new Uint8Array(Buffer.from(data.originalBase64, "base64")),
      };
    });
  }
  async delete(actor: Actor, id: string, writeEpoch: number) {
    requireOperation(actor, "manage");
    if (
      typeof id !== "string" ||
      id.length > 160 ||
      !/^bizsource_[0-9a-f-]{36}$/.test(id) ||
      !Number.isSafeInteger(writeEpoch) ||
      writeEpoch < 1 ||
      writeEpoch > 2147483646
    )
      throw new DomainError(
        400,
        "业务来源操作不符合要求。",
        "invalid_business_source_request",
      );
    await this.options.reauthorize?.(this.db, actor);
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        writeEpoch,
      );
      const row = (
        await tx.query<StoredRow>(
          `SELECT id,scope,status,data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!row) throw new DomainError(404, "找不到业务来源。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      await retireQualifications(tx, actor.ownerId, { sourceId: id });
      await tx.query(
        `INSERT INTO pcl_tombstones(dataset_id,owner_id,entity_kind,entity_id) VALUES(${activeDatasetSql},$1,'business_source',$2) ON CONFLICT DO NOTHING`,
        [actor.ownerId, id],
      );
      await tx.query(
        "UPDATE pcl_handover_business_replays SET status='deleted' WHERE owner_id=$1 AND source_id=$2",
        [actor.ownerId, id],
      );
      await tx.query(
        `DELETE FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, id],
      );
      await invalidatePortableCopies(tx, actor.ownerId);
      const supportDeletion = await amendedSupportDeletionFingerprint(
        tx,
        actor.ownerId,
      );
      await this.options.reauthorize?.(tx, actor);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        writeEpoch,
        route.datasetId,
      );
      if (
        (await amendedSupportDeletionFingerprint(tx, actor.ownerId)) !==
        supportDeletion
      )
        throw new DomainError(
          409,
          "删除后支撑集合已变化。",
          "amended_support_delete_changed",
        );
      return result("deleted");
    });
  }
}
