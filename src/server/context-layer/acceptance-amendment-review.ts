import { amendedPairShape } from "./acceptance-amendment-current";
import {
  consumeAcceptanceAmendmentSchema,
  type ConsumeAcceptanceAmendment,
} from "../../shared/acceptance-amendment-consumption";
import {
  amendmentWriteState,
  amendmentStateDigest,
} from "./acceptance-amendment-write-state";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
import {
  reviewStoredAcceptanceAmendmentSchema,
  type ReviewStoredAcceptanceAmendment,
} from "../../shared/acceptance-amendment-consumption-review";
import { loadStoredAmendmentReview } from "./acceptance-amendment-stored-review";
import { createHash, randomUUID } from "node:crypto";
import {
  storeAcceptanceAmendmentSchema,
  type StoreAcceptanceAmendment,
} from "../../shared/acceptance-amendment-store";
import {
  validateAcceptanceAmendmentRecord,
  acceptanceAmendmentHistoryKey,
  type AcceptanceAmendmentRecord,
} from "./acceptance-amendment-record";
import { amendmentHistoryReferences } from "./acceptance-amendment-history";
import {
  amendmentCommandHash,
  amendmentCommandKey,
  amendmentStoredResult,
  verifyAmendmentSourceRow,
  removeAmendmentSource,
  amendedSupportDeletionFingerprint,
  type AmendmentSourceRow,
} from "./acceptance-amendment-storage";
import { invalidatePortableCopies } from "./portability-control";
import type { Actor } from "../../shared/types";
import type {
  MemoryRecord,
  MemoryRef,
  PublishedContext,
} from "../../shared/context-layer";
import {
  reviewAcceptanceAmendmentSchema,
  type ReviewAcceptanceAmendment,
} from "../../shared/acceptance-amendment-review";
import type { Database } from "../database";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import { requireOperation, authorizeScope, hash } from "./common";
import { ContextService } from "./context";
import { MemoryService } from "./memory";
import { BusinessSourceService } from "./business-sources";
import { loadAcceptanceSupportOrigin } from "./acceptance-support-review";
import {
  businessAuthoritySchema,
  businessLifecycleSchema,
} from "./handover-business-controls";
import {
  HttpAcceptanceAmendmentProvider,
  loadAmendmentSourceConnections,
  type AmendmentSourceConnection,
} from "./acceptance-amendment-source";
import {
  amendmentControlQuery,
  amendmentSnapshot,
  amendmentControlKey,
  amendmentControlContent,
  amendmentControlVersion,
  readAmendmentControlEnvelope,
  verifyAmendmentControl,
} from "./acceptance-amendment-controls";
import {
  readAcceptanceAmendmentMaterial,
  checkAcceptanceAmendmentBinding,
  prepareAcceptanceAmendmentMaterial,
  acceptanceAmendmentDigest as digest,
  type AcceptanceAmendmentContext,
  type AmendmentVerificationKeys,
} from "./acceptance-amendment-material";
const fail = (code: string): never => {
  throw new DomainError(
    409,
    "修订材料或准确当前依据已变化，请重新核对。",
    code,
  );
};
const fingerprint = (value: unknown) => hash(JSON.parse(JSON.stringify(value)));
type Observation = Awaited<
  ReturnType<HttpAcceptanceAmendmentProvider["authority"]>
>;
type Round = { authority: Observation; lifecycle: Observation };
interface Options {
  now?: () => Date;
  reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
}
/** Owner-only amendment review, material storage and independently authenticated consumption. */
export class AcceptanceAmendmentReviewService {
  constructor(
    private db: Database,
    private options: Options = {},
  ) {}
  async review(
    actor: Actor,
    value: ReviewAcceptanceAmendment,
    outer?: AbortSignal,
  ) {
    const r = await this.verify(actor, value, outer);
    if (!("material" in r)) return fail("acceptance_amendment_result");
    return r;
  }
  async store(
    actor: Actor,
    value: StoreAcceptanceAmendment,
    outer?: AbortSignal,
  ) {
    const command = storeAcceptanceAmendmentSchema.parse(value);
    const r = await this.verify(
      actor,
      {
        input: command.input,
        future: command.future,
        originalBase64: command.originalBase64,
        effect: "review_same_holder_terms_amendment",
      },
      outer,
      command,
    );
    if (r.purpose !== "amendment_material_history_only")
      return fail("acceptance_amendment_result");
    return r;
  }
  async reviewStored(
    actor: Actor,
    value: ReviewStoredAcceptanceAmendment,
    outer?: AbortSignal,
  ) {
    const result = await this.verifyStored(actor, value, outer);
    if (!("verification" in result)) return fail("acceptance_amendment_result");
    return result;
  }
  async consume(
    actor: Actor,
    value: ConsumeAcceptanceAmendment,
    outer?: AbortSignal,
  ) {
    const command = consumeAcceptanceAmendmentSchema.parse(value),
      started = (this.options.now?.() ?? new Date()).getTime();
    const signal = AbortSignal.any([
      ...(outer ? [outer] : []),
      AbortSignal.timeout(10000),
    ]);
    const history = await this.consumptionHistory(actor, command, signal);
    const at = (this.options.now?.() ?? new Date()).getTime();
    signal.throwIfAborted();
    if (!Number.isFinite(at) || at < started || at >= started + 10000)
      return fail("acceptance_amendment_late");
    if (history.status !== "history_not_found") return history;
    const result = await this.verifyStored(
      actor,
      {
        input: command.input,
        future: command.future,
        sourceId: command.sourceId,
        effect: "review_stored_same_holder_terms_amendment",
      },
      signal,
      command,
      started,
    );
    if (!("status" in result) || result.status !== "consumed")
      return fail("acceptance_amendment_result");
    return {
      ...result,
      ownerId: actor.ownerId,
      datasetId: history.datasetId,
      writeEpoch: command.input.writeEpoch,
      commandHash: hash(command),
      commandFuture: command.future,
      commandSourceId: command.sourceId,
    };
  }
  /** Exact command history only. A miss must never call consume or contact a Provider. */
  async consumptionHistory(
    actor: Actor,
    value: ConsumeAcceptanceAmendment,
    outer?: AbortSignal,
  ) {
    const command = consumeAcceptanceAmendmentSchema.parse(value),
      signal = AbortSignal.any([
        ...(outer ? [outer] : []),
        AbortSignal.timeout(10000),
      ]),
      guard = await this.historicalOwner(actor, signal);
    return this.db.transaction(async (tx) => {
      await guard.authorize(tx);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
      );
      await authorizeScope(tx, actor, command.input.scope, "manage");
      const read = async () => {
        const rows = (
          await tx.query<Record<string, string>>(
            "SELECT history_key,command_key,command_hash,dataset_id,scope,source_id,event_id,future_id,status FROM pcl_acceptance_amendment_consumptions WHERE owner_id=$1 ORDER BY history_key LIMIT 129",
            [actor.ownerId],
          )
        ).rows;
        if (rows.length > 128) return fail("acceptance_amendment_write_limit");
        for (const row of rows)
          if (
            Object.values(row).some(
              (v) => typeof v !== "string" || !v.length,
            ) ||
            !["consumed", "deleted"].includes(row.status)
          )
            return fail("acceptance_amendment_consumption_history_conflict");
        for (const column of [
          "history_key",
          "command_key",
          "source_id",
          "event_id",
          "future_id",
        ])
          if (new Set(rows.map((r) => r[column])).size !== rows.length)
            return fail("acceptance_amendment_consumption_history_conflict");
        const key = hash({
          policyVersion: "acceptance-amendment-consume-command-1",
          key: command.idempotencyKey,
        });
        const row = rows.find((r) => r.command_key === key);
        if (row && row.command_hash !== hash(command))
          return fail("acceptance_amendment_command_conflict");
        if (
          row &&
          (row.dataset_id !== route.datasetId ||
            row.scope !== command.input.scope ||
            row.source_id !== command.sourceId ||
            row.future_id !== command.future.objectId ||
            row.history_key !==
              hash({
                policyVersion: "acceptance-amendment-material-history-1",
                scope: command.input.scope,
                futureId: command.future.objectId,
                successorRevision: 2,
              }))
        )
          return fail("acceptance_amendment_consumption_history_conflict");
        const snapshots =
          row?.status === "consumed"
            ? (
                await tx.query<{ snapshot: MemoryRecord }>(
                  "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND ((object_id=$3 AND revision IN (1,2)) OR (object_id=$4 AND revision=1)) ORDER BY object_id,revision",
                  [actor.ownerId, route.datasetId, row.future_id, row.event_id],
                )
              ).rows.map((r) => r.snapshot)
            : [];
        if (row?.status === "consumed") {
          const prior = snapshots.find(
              (r) => r.id === row.future_id && r.revision === 1,
            ),
            future = snapshots.find(
              (r) => r.id === row.future_id && r.revision === 2,
            ),
            event = snapshots.find(
              (r) => r.id === row.event_id && r.revision === 1,
            ),
            source = event?.sourceEvidence?.[0];
          if (
            snapshots.length !== 3 ||
            !prior ||
            !future ||
            !event ||
            !amendedPairShape(future, event, prior) ||
            prior.scope !== command.input.scope ||
            source?.kind !== "acceptance_amendment_source" ||
            source.sourceId !== command.sourceId ||
            source.historyKey !== row.history_key ||
            source.query.ownerId !== actor.ownerId ||
            source.query.datasetId !== route.datasetId ||
            source.query.scope !== command.input.scope ||
            fingerprint(source.target) !== fingerprint(command.input.target) ||
            fingerprint(source.member) !== fingerprint(command.input.member)
          )
            return fail("acceptance_amendment_consumption_history_conflict");
        }
        const base = {
          purpose: "history_locator_only" as const,
          permission: "none" as const,
          canApply: false as const,
          effectWriteImplemented: true as const,
          currentTermsInstalled: false as const,
          qualificationRegistered: false as const,
        };
        return {
          rows,
          snapshots,
          result: row
            ? {
                ...base,
                status:
                  row.status === "deleted"
                    ? ("deleted" as const)
                    : ("history_found" as const),
                sourceId: row.source_id,
                evidence: { objectId: row.event_id, revision: 1 },
                future: { objectId: row.future_id, revision: 2 },
              }
            : {
                ...base,
                status: "history_not_found" as const,
                requestStillMayBeInFlight: true as const,
              },
        };
      };
      const before = await read();
      await guard.authorize(tx);
      if (fingerprint(before) !== fingerprint(await read()))
        return fail("acceptance_amendment_write_changed");
      const finalRoute = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
        route.datasetId,
      );
      if (
        fingerprint(finalRoute) !== fingerprint(route) ||
        fingerprint(before) !== fingerprint(await read())
      )
        return fail("acceptance_amendment_write_changed");
      guard.check();
      return {
        ...before.result,
        ownerId: actor.ownerId,
        datasetId: route.datasetId,
        writeEpoch: command.input.writeEpoch,
        commandHash: hash(command),
        commandFuture: command.future,
        commandSourceId: command.sourceId,
      };
    });
  }
  /** Stored source locator + independent fresh authentication. The result is never a write permit. */
  private async verifyStored(
    actor: Actor,
    value: ReviewStoredAcceptanceAmendment,
    outer?: AbortSignal,
    consumption?: ConsumeAcceptanceAmendment,
    initialStarted?: number,
  ) {
    const request = reviewStoredAcceptanceAmendmentSchema.parse(value),
      started =
        initialStarted ?? (this.options.now?.() ?? new Date()).getTime(),
      signal = AbortSignal.any([
        ...(outer ? [outer] : []),
        AbortSignal.timeout(10000),
      ]),
      guard = await this.historicalOwner(actor, signal);
    const initial = await this.db.transaction(async (tx) => {
      await guard.authorize(tx);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope, "manage");
      const stored = await loadStoredAmendmentReview(
        tx,
        actor.ownerId,
        route.datasetId,
        request,
      );
      await guard.authorize(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
        route.datasetId,
      );
      const final = await loadStoredAmendmentReview(
        tx,
        actor.ownerId,
        route.datasetId,
        request,
      );
      if (final.fingerprint !== stored.fingerprint)
        return fail("acceptance_amendment_stored_changed");
      guard.check();
      return { ...stored, datasetId: route.datasetId };
    });
    const result = await this.verify(
      actor,
      {
        input: request.input,
        future: request.future,
        originalBase64: initial.row.data.originalBase64,
        effect: "review_same_holder_terms_amendment",
      },
      signal,
      undefined,
      { request, initial, started, consumption },
    );
    if (!("verification" in result) && !consumption)
      return fail("acceptance_amendment_result");
    return result;
  }
  private async verify(
    actor: Actor,
    value: ReviewAcceptanceAmendment,
    outer?: AbortSignal,
    command?: StoreAcceptanceAmendment,
    stored?: {
      request: ReviewStoredAcceptanceAmendment;
      initial: Awaited<ReturnType<typeof loadStoredAmendmentReview>> & {
        datasetId: string;
      };
      started: number;
      consumption?: ConsumeAcceptanceAmendment;
    },
  ) {
    const request = reviewAcceptanceAmendmentSchema.parse(value);
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台核验。", "operation_denied");
    const authorize = this.options.reauthorize;
    if (!authorize)
      throw new DomainError(
        503,
        "无法核对本人会话。",
        "acceptance_amendment_session_unavailable",
      );
    const raw = Buffer.from(request.originalBase64, "base64");
    if (
      !raw.length ||
      raw.length > 262144 ||
      raw.toString("base64") !== request.originalBase64
    )
      return fail("acceptance_amendment_original_format");
    const unverified = readAcceptanceAmendmentMaterial(raw).payload,
      query = amendmentControlQuery(unverified),
      now = () => this.options.now?.() ?? new Date(),
      started = stored?.started ?? now().getTime();
    if (!Number.isFinite(started)) return fail("acceptance_amendment_late");
    const signal = AbortSignal.any([
      ...(outer ? [outer] : []),
      AbortSignal.timeout(10000),
    ]);
    let deadline = started + 10000;
    const check = () => {
      signal.throwIfAborted();
      const at = now().getTime();
      if (!Number.isFinite(at) || at < started || at >= deadline)
        return fail("acceptance_amendment_late");
    };
    const reauthorize = async (tx: Database) => {
      await authorize(tx, actor);
      check();
    };
    await reauthorize(this.db);
    if (command) {
      const duplicate = await this.db.transaction(async (tx) => {
        await reauthorize(tx);
        const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          command.input.writeEpoch,
        );
        await authorizeScope(tx, actor, command.input.scope, "manage");
        if (
          unverified.ownerId !== actor.ownerId ||
          unverified.datasetId !== route.datasetId
        )
          return fail("acceptance_amendment_binding");
        const row = (
          await tx.query<{
            command_hash: string;
            source_id: string;
            status: string;
          }>(
            "SELECT command_hash,source_id,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND command_key=$2",
            [actor.ownerId, amendmentCommandKey(command.idempotencyKey)],
          )
        ).rows[0];
        if (row && row.command_hash !== amendmentCommandHash(command))
          return fail("acceptance_amendment_command_conflict");
        if (
          !row &&
          (
            await tx.query(
              "SELECT 1 FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND history_key=$2",
              [actor.ownerId, acceptanceAmendmentHistoryKey(unverified)],
            )
          ).rows.length
        )
          return fail("acceptance_amendment_already_recorded");
        await reauthorize(tx);
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          command.input.writeEpoch,
          route.datasetId,
        );
        check();
        return row
          ? amendmentStoredResult(
              row.status === "deleted" ? "deleted" : "history_found",
              row.source_id,
            )
          : null;
      });
      if (duplicate) return duplicate;
    }
    deadline = Math.min(deadline, Date.parse(unverified.expiresAt));
    check();
    if (stored && Date.parse(unverified.effectiveAt) > now().getTime())
      return fail("acceptance_amendment_not_effective");
    const load = async (tx: Database) => {
      check();
      await reauthorize(tx);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope, "manage");
      if (stored) {
        if (route.datasetId !== stored.initial.datasetId)
          return fail("acceptance_amendment_stored_changed");
        const current = await loadStoredAmendmentReview(
          tx,
          actor.ownerId,
          route.datasetId,
          stored.request,
        );
        if (current.fingerprint !== stored.initial.fingerprint)
          return fail("acceptance_amendment_stored_changed");
      }
      if (
        unverified.ownerId !== actor.ownerId ||
        unverified.datasetId !== route.datasetId ||
        unverified.scope !== request.input.scope ||
        digest(unverified.future) !== digest(request.future)
      )
        return fail("acceptance_amendment_binding");
      if (
        (
          await new ContextService(tx, { now }).validate(
            actor,
            request.input.context,
          )
        ).status !== "current"
      )
        return fail("acceptance_amendment_context");
      const context = (
        await tx.query<{
          scope: string;
          created_at: Date | string;
          expires_at: Date | string;
          manifest: { queryComplete: boolean; selectedRefs: MemoryRef[] };
        }>(
          "SELECT scope,created_at,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND token_hash=$4",
          [
            actor.ownerId,
            route.datasetId,
            request.input.context.contextId,
            hash(request.input.context.freshnessToken),
          ],
        )
      ).rows[0];
      if (
        !context ||
        context.scope !== request.input.scope ||
        !context.manifest.queryComplete
      )
        return fail("acceptance_amendment_context");
      deadline = Math.min(deadline, new Date(context.expires_at).getTime());
      check();
      const originRequest = {
        input: request.input,
        future: request.future,
        effect: "review_existing_acceptance_support" as const,
      };
      const original = await new BusinessSourceService(tx, {
          now,
          reauthorize: async (db) => reauthorize(db),
        }).acceptanceSupportOriginal(actor, originRequest, signal),
        origin = await loadAcceptanceSupportOrigin(
          tx,
          actor,
          route.datasetId,
          originRequest,
          now(),
        );
      deadline = Math.min(
        deadline,
        Date.parse(
          readHandoverBusinessReceipt(
            Buffer.from(origin.data.originalBase64!, "base64"),
          ).receipt.payload.expiresAt,
        ),
      );
      check();
      for (const plane of ["authority", "lifecycle"] as const) {
        const c = origin.source.controls[plane],
          row = (
            await tx.query<{
              anchor_hash: string;
              version: number | string;
              content_hash: string;
              snapshot: unknown;
              checked_at: Date | string;
              revoked: boolean;
              quarantined: boolean;
            }>(
              "SELECT anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4 FOR UPDATE",
              [actor.ownerId, origin.source.issuerId, plane, c.key],
            )
          ).rows[0];
        if (
          !row ||
          row.revoked ||
          row.quarantined ||
          row.anchor_hash !== c.anchor ||
          Number(row.version) !== c.version ||
          row.content_hash !== c.digest ||
          new Date(row.checked_at).getTime() > now().getTime()
        )
          return fail("acceptance_amendment_original_control");
        const parsed = (
            plane === "authority"
              ? businessAuthoritySchema
              : businessLifecycleSchema
          ).parse(row.snapshot),
          content =
            plane === "authority"
              ? hash(parsed)
              : hash({ ...parsed, checkedAt: null, validUntil: null });
        if (
          parsed.revoked ||
          content !== c.digest ||
          ("revision" in parsed ? parsed.revision : parsed.sequence) !==
            c.version ||
          ("checkedAt" in parsed &&
            Date.parse(parsed.checkedAt) !== new Date(row.checked_at).getTime())
        )
          return fail("acceptance_amendment_original_control");
      }
      const p = unverified.parties.find(
          (p) => p.role === "authorize_terms_change",
        )!,
        holder = unverified.parties.find(
          (p) => p.role === "obligation_holder_consent",
        )!,
        authorizer = await new MemoryService(tx, { now }).getMemory(
          actor,
          p.member.objectId,
        );
      if (authorizer.revision !== p.member.revision)
        return fail("acceptance_amendment_person");
      const contextBoundary: Pick<
        PublishedContext,
        | "scope"
        | "contextId"
        | "freshnessToken"
        | "queryComplete"
        | "selectedRefs"
        | "asOf"
        | "expiresAt"
        | "freshness"
      > = {
        scope: context.scope,
        ...request.input.context,
        queryComplete: true,
        selectedRefs: context.manifest.selectedRefs,
        asOf: new Date(context.created_at).toISOString(),
        expiresAt: new Date(context.expires_at).toISOString(),
        freshness: "current",
      };
      const binding: AcceptanceAmendmentContext = {
        ownerId: actor.ownerId,
        datasetId: route.datasetId,
        original,
        context: contextBoundary,
        changes: unverified.changes,
        effectiveAt: unverified.effectiveAt,
        holderKeyId: holder.keyId,
        authorizer: {
          principalId: p.principalId,
          keyId: p.keyId,
          record: authorizer,
        },
      };
      checkAcceptanceAmendmentBinding(unverified, binding, now());
      const basis: Record<string, unknown> = {
        origin: origin.digest,
        original: {
          ...original,
          comparison: {
            ...original.comparison,
            future: { ...original.comparison.future, dependenciesValid: false },
            event: { ...original.comparison.event, dependenciesValid: false },
          },
        },
        route,
        authorizer,
      };
      for (const [label, sql, params, limit] of [
        [
          "objects",
          "SELECT * FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 ORDER BY id LIMIT 1001",
          [actor.ownerId, route.datasetId, request.input.scope],
          1000,
        ],
        [
          "captures",
          "SELECT * FROM pcl_captures WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 ORDER BY id LIMIT 1001",
          [actor.ownerId, route.datasetId, request.input.scope],
          1000,
        ],
        [
          "audio",
          "SELECT id,revision,status,source_timezone,result_kind FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 ORDER BY id LIMIT 1001",
          [actor.ownerId, route.datasetId, request.input.scope],
          1000,
        ],
        [
          "versions",
          "SELECT * FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND snapshot->>'scope'=$3 ORDER BY object_id,revision LIMIT 4097",
          [actor.ownerId, route.datasetId, request.input.scope],
          4096,
        ],
        [
          "captureVersions",
          "SELECT * FROM pcl_capture_versions WHERE owner_id=$1 AND dataset_id=$2 AND data->>'scope'=$3 ORDER BY capture_id,revision LIMIT 4097",
          [actor.ownerId, route.datasetId, request.input.scope],
          4096,
        ],
        [
          "supports",
          "SELECT * FROM pcl_acceptance_supports WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 ORDER BY id LIMIT 1025",
          [actor.ownerId, route.datasetId, request.input.scope],
          1024,
        ],
        [
          "qualifications",
          "SELECT * FROM pcl_handover_qualifications WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 ORDER BY id LIMIT 1025",
          [actor.ownerId, route.datasetId, request.input.scope],
          1024,
        ],
        [
          "context",
          "SELECT * FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [actor.ownerId, route.datasetId, request.input.context.contextId],
          1,
        ],
        [
          "oldControls",
          "SELECT * FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND control_key=ANY($3::text[]) ORDER BY plane,control_key",
          [
            actor.ownerId,
            origin.source.issuerId,
            [
              origin.source.controls.authority.key,
              origin.source.controls.lifecycle.key,
            ],
          ],
          2,
        ],
      ] as const) {
        const rows = (await tx.query(sql, [...params])).rows;
        if (rows.length > limit)
          return fail("acceptance_amendment_scope_limit");
        basis[label] = rows;
      }
      if (
        (basis.supports as unknown[]).length +
          (basis.qualifications as unknown[]).length >
        1024
      )
        return fail("acceptance_amendment_scope_limit");
      check();
      const writeState = stored?.consumption
        ? await amendmentWriteState(
            tx,
            actor.ownerId,
            route.datasetId,
            request.input.scope,
            request.input.context.contextId,
          )
        : undefined;
      if (writeState)
        basis.writeState = amendmentStateDigest({
          ...writeState,
          pcl_handover_source_controls:
            writeState.pcl_handover_source_controls.filter(
              (r) =>
                !(
                  r.issuer_id === query.issuerId &&
                  r.control_key === amendmentControlKey(query) &&
                  (r.plane === "authority" || r.plane === "lifecycle")
                ),
            ),
        });
      return { binding, route, fingerprint: fingerprint(basis), writeState };
    };
    const first = await this.db.transaction(load),
      sources = loadAmendmentSourceConnections(this.options.env),
      source = sources.find(
        (s) =>
          s.issuerId === unverified.issuerId &&
          s.ownerIds.includes(actor.ownerId),
      );
    if (!source)
      throw new DomainError(
        503,
        "修订受信来源未配置。",
        "acceptance_amendment_source_unavailable",
      );
    const provider = new HttpAcceptanceAmendmentProvider(
      this.db,
      sources,
      {
        ownerId: actor.ownerId,
        datasetId: first.route.datasetId,
        writeEpoch: request.input.writeEpoch,
        reauthorize,
      },
      { now, env: this.options.env, fetch: this.options.fetch },
    );
    const checkRound = async (
      tx: Database,
      round: Round,
      source: AmendmentSourceConnection,
      allowRefresh = false,
    ) => {
      for (const plane of ["authority", "lifecycle"] as const) {
        const observation = round[plane],
          bytes = Buffer.from(observation.originalBase64, "base64"),
          envelope = readAmendmentControlEnvelope(bytes);
        const verified = verifyAmendmentControl(
            bytes,
            {
              connectionId: source.connectionId,
              issuerId: source.issuerId,
              plane,
              query,
              challenge: envelope.payload.challenge,
            },
            source.controlPublicKey,
            now(),
          ),
          snapshot = verified.snapshot,
          c = observation.control,
          key = amendmentControlKey(query),
          anchor = digest({
            policyVersion: "acceptance-amendment-control-1",
            connectionId: source.connectionId,
            issuerId: source.issuerId,
            baseUrl: source.baseUrl,
            controlPublicKey: source.controlPublicKey,
          });
        if (
          observation.originalBase64 !== bytes.toString("base64") ||
          snapshot.revoked ||
          digest(snapshot) !== digest(observation.snapshot) ||
          c.key !== key ||
          c.anchor !== anchor ||
          c.version !== amendmentControlVersion(snapshot) ||
          c.digest !== amendmentControlContent(snapshot) ||
          c.checkedAt !== snapshot.checkedAt ||
          c.validUntil !== snapshot.validUntil
        )
          return fail("acceptance_amendment_control");
        const row = (
          await tx.query<{
            anchor_hash: string;
            version: number | string;
            content_hash: string;
            snapshot: unknown;
            checked_at: Date | string;
            revoked: boolean;
            quarantined: boolean;
          }>(
            "SELECT anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4 FOR UPDATE",
            [actor.ownerId, source.issuerId, plane, key],
          )
        ).rows[0];
        if (
          !row ||
          row.revoked ||
          row.quarantined ||
          row.anchor_hash !== anchor ||
          Number(row.version) !== c.version ||
          row.content_hash !== c.digest ||
          amendmentControlContent(amendmentSnapshot(plane, row.snapshot)) !==
            c.digest ||
          amendmentControlVersion(amendmentSnapshot(plane, row.snapshot)) !==
            c.version ||
          (allowRefresh
            ? Date.parse(amendmentSnapshot(plane, row.snapshot).checkedAt) <
                Date.parse(snapshot.checkedAt) ||
              Date.parse(amendmentSnapshot(plane, row.snapshot).validUntil) <
                Date.parse(snapshot.validUntil)
            : digest(amendmentSnapshot(plane, row.snapshot)) !==
              digest(snapshot)) ||
          new Date(row.checked_at).getTime() !==
            Date.parse(amendmentSnapshot(plane, row.snapshot).checkedAt)
        )
          return fail("acceptance_amendment_control");
      }
      check();
    };
    const keys = (round: Round): AmendmentVerificationKeys => {
      const a = round.authority.snapshot;
      if (!("bindings" in a)) return fail("acceptance_amendment_control");
      return {
        policyVersion: "acceptance-amendment-verification-keys-1",
        issuerId: query.issuerId,
        keyId: query.keyId,
        publicKey: a.publicKey,
        parties: [
          ...new Map(
            a.bindings.map((b) => [
              digest({
                principalId: b.principalId,
                keyId: b.keyId,
                member: b.member,
              }),
              {
                principalId: b.principalId,
                keyId: b.keyId,
                member: b.member,
                publicKey: b.publicKey,
              },
            ]),
          ).values(),
        ],
      };
    };
    const rounds: Round[] = [];
    let material:
      ReturnType<typeof prepareAcceptanceAmendmentMaterial> | undefined;
    for (let i = 0; i < 2; i++) {
      check();
      const authority = await provider.authority(query, signal);
      check();
      deadline = Math.min(deadline, Date.parse(authority.control.validUntil));
      const lifecycle = await provider.lifecycle(query, signal);
      check();
      deadline = Math.min(deadline, Date.parse(lifecycle.control.validUntil));
      const round = { authority, lifecycle };
      if (rounds[0])
        for (const plane of ["authority", "lifecycle"] as const) {
          const a = rounds[0][plane].control,
            b = round[plane].control;
          if (
            digest({ ...a, checkedAt: null, validUntil: null }) !==
              digest({ ...b, checkedAt: null, validUntil: null }) ||
            Date.parse(b.checkedAt) < Date.parse(a.checkedAt) ||
            Date.parse(b.validUntil) < Date.parse(a.validUntil)
          )
            return fail("acceptance_amendment_control_changed");
        }
      rounds.push(round);
      material = await this.db.transaction(async (tx) => {
        const current = await load(tx);
        if (current.fingerprint !== first.fingerprint)
          return fail("acceptance_amendment_origin_changed");
        await checkRound(tx, round, source);
        return prepareAcceptanceAmendmentMaterial(
          raw,
          current.binding,
          keys(round),
          now(),
        );
      });
    }
    return this.db.transaction(async (tx) => {
      let current = await load(tx);
      if (current.fingerprint !== first.fingerprint)
        return fail("acceptance_amendment_origin_changed");
      await reauthorize(tx);
      current = await load(tx);
      if (current.fingerprint !== first.fingerprint)
        return fail("acceptance_amendment_origin_changed");
      for (const round of rounds)
        await checkRound(tx, round, source, round === rounds[0]);
      material = prepareAcceptanceAmendmentMaterial(
        raw,
        current.binding,
        keys(rounds[1]),
        now(),
      );
      const result = {
        policyVersion: "acceptance-amendment-review-1" as const,
        purpose: "acceptance_amendment_review_only" as const,
        status: "reviewed" as const,
        permission: "none" as const,
        canApply: false as const,
        qualificationRegistered: false as const,
        effectWriteImplemented: false as const,
        materialStored: false as const,
        sourceAuthentication:
          "signed_material_and_current_root_claims" as const,
        currentDependencyAuthentication: "checked_local_exact" as const,
        independentBusinessFactVerification: false as const,
        realObligation: "unchanged" as const,
        validUntil: new Date(deadline).toISOString(),
        effectiveTime: material.effectiveTime,
        material: {
          originalBase64: Buffer.from(material.original).toString("base64"),
          originalDigest: material.originalDigest,
          payloadDigest: material.payloadDigest,
          payload: material.receipt.payload,
        },
        comparison: current.binding.original.comparison,
        rounds,
      };
      if (Buffer.byteLength(JSON.stringify(result), "utf8") > 1048576)
        return fail("acceptance_amendment_review_limit");
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
        first.route.datasetId,
      );
      if (fingerprint(route) !== fingerprint(first.route))
        return fail("acceptance_amendment_route_changed");
      check();
      if (!command && !stored) return result;
      const sourceId = stored?.request.sourceId ?? `amsource_${randomUUID()}`,
        historyKey = acceptanceAmendmentHistoryKey(unverified);
      const hc = current.binding.context;
      const data: AcceptanceAmendmentRecord = {
        policyVersion: "acceptance-amendment-source-1",
        qualification: "snapshot_description_only",
        originalBase64: result.material.originalBase64,
        originalDigest: result.material.originalDigest,
        payloadDigest: result.material.payloadDigest,
        connection: {
          connectionId: source.connectionId,
          issuerId: source.issuerId,
          baseUrl: source.baseUrl,
          controlPublicKey: source.controlPublicKey,
        },
        rounds: rounds.map((r) => ({
          authority: r.authority.originalBase64,
          lifecycle: r.lifecycle.originalBase64,
        })),
        startedAt: new Date(started).toISOString(),
        verifiedAt: now().toISOString(),
        validUntil: result.validUntil,
        historicalContext: {
          scope: hc.scope,
          queryComplete: true,
          selectedRefs: hc.selectedRefs,
          asOf: hc.asOf,
          expiresAt: hc.expiresAt,
        },
      };
      validateAcceptanceAmendmentRecord(data, current.binding);
      if (stored?.consumption) {
        if (!current.writeState)
          return fail("acceptance_amendment_write_changed");
        return new MemoryService(tx, {
          now,
        }).commitAuthenticatedAcceptanceAmendment(
          actor,
          stored.consumption,
          data,
          current.writeState,
          {
            assertCurrent: check,
            reauthorize: async (db) => {
              await reauthorize(db);
              for (const round of rounds)
                await checkRound(db, round, source, round === rounds[0]);
              await requireOwnerRoute(
                db,
                actor.ownerId,
                "pcl",
                request.input.writeEpoch,
                route.datasetId,
              );
              check();
            },
          },
        );
      }
      if (stored) {
        if (material.effectiveTime !== "reached")
          return fail("acceptance_amendment_not_effective");
        await reauthorize(tx);
        const final = await load(tx);
        if (final.fingerprint !== first.fingerprint)
          return fail("acceptance_amendment_origin_changed");
        for (const round of rounds)
          await checkRound(tx, round, source, round === rounds[0]);
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          request.input.writeEpoch,
          route.datasetId,
        );
        const saved = await loadStoredAmendmentReview(
          tx,
          actor.ownerId,
          route.datasetId,
          stored.request,
        );
        if (saved.fingerprint !== stored.initial.fingerprint)
          return fail("acceptance_amendment_stored_changed");
        check();
        return {
          policyVersion: "acceptance-amendment-stored-review-1" as const,
          purpose: "stored_amendment_consumption_review_only" as const,
          permission: "none" as const,
          canApply: false as const,
          materialStored: false as const,
          qualificationRegistered: false as const,
          effectWriteImplemented: false as const,
          currentTermsInstalled: false as const,
          sourceAuthentication:
            "signed_material_and_current_root_claims" as const,
          currentDependencyAuthentication: "checked_local_exact" as const,
          independentBusinessFactVerification: false as const,
          sourceId,
          historyKey,
          storedRecordDigest: digest(stored.initial.row.data),
          storedVerifiedAt: stored.initial.row.data.verifiedAt,
          storedValidUntil: stored.initial.row.data.validUntil,
          verificationDigest: digest(data),
          verification: data,
        };
      }
      if (!command) return fail("acceptance_amendment_result");
      const refs = amendmentHistoryReferences(data),
        parent = current.binding.original.comparison.sourceId;
      const settled = (
        await tx.query<{
          command_key: string;
          command_hash: string;
          source_id: string;
          status: string;
        }>(
          "SELECT command_key,command_hash,source_id,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND (history_key=$2 OR command_key=$3)",
          [
            actor.ownerId,
            historyKey,
            amendmentCommandKey(command.idempotencyKey),
          ],
        )
      ).rows;
      if (settled.length) {
        if (
          settled.length === 1 &&
          settled[0].command_key ===
            amendmentCommandKey(command.idempotencyKey) &&
          settled[0].command_hash === amendmentCommandHash(command)
        ) {
          await reauthorize(tx);
          await requireOwnerRoute(
            tx,
            actor.ownerId,
            "pcl",
            command.input.writeEpoch,
            route.datasetId,
          );
          check();
          return amendmentStoredResult(
            settled[0].status === "deleted" ? "deleted" : "history_found",
            settled[0].source_id,
          );
        }
        return fail("acceptance_amendment_already_recorded");
      }
      const counts = (
        await tx.query<{ h: string; s: string }>(
          "SELECT (SELECT count(*) FROM pcl_acceptance_amendment_history WHERE owner_id=$1) AS h,(SELECT count(*) FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2) AS s",
          [actor.ownerId, route.datasetId],
        )
      ).rows[0];
      if (Number(counts.h) >= 128 || Number(counts.s) >= 128)
        return fail("acceptance_amendment_limit");
      const readSources = async () =>
        (
          await tx.query<AmendmentSourceRow>(
            "SELECT id,scope,issuer_id,history_key,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 ORDER BY id LIMIT 129",
            [actor.ownerId, route.datasetId],
          )
        ).rows;
      const readHistory = async () =>
        (
          await tx.query(
            "SELECT history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1 ORDER BY history_key LIMIT 129",
            [actor.ownerId],
          )
        ).rows;
      const beforeSources = await readSources(),
        beforeHistory = await readHistory();
      const expected = {
        id: sourceId,
        scope: unverified.scope,
        issuer_id: unverified.issuerId,
        history_key: historyKey,
        parent_source_id: parent,
        history_refs: refs,
        data,
      };
      await tx.query(
        "INSERT INTO pcl_acceptance_amendment_sources(owner_id,dataset_id,id,scope,issuer_id,history_key,parent_source_id,history_refs,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)",
        [
          actor.ownerId,
          route.datasetId,
          sourceId,
          expected.scope,
          expected.issuer_id,
          historyKey,
          parent,
          JSON.stringify(refs),
          JSON.stringify(data),
        ],
      );
      const ledger = {
        history_key: historyKey,
        command_key: amendmentCommandKey(command.idempotencyKey),
        command_hash: amendmentCommandHash(command),
        scope: unverified.scope,
        future_id: unverified.future.objectId,
        source_id: sourceId,
        dataset_id: route.datasetId,
        original_digest: data.originalDigest,
        status: "stored",
      };
      await tx.query(
        "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [actor.ownerId, ...Object.values(ledger)],
      );
      await invalidatePortableCopies(tx, actor.ownerId);
      await reauthorize(tx);
      current = await load(tx);
      if (current.fingerprint !== first.fingerprint)
        return fail("acceptance_amendment_origin_changed");
      for (const round of rounds)
        await checkRound(tx, round, source, round === rounds[0]);
      const saved = (
        await tx.query<AmendmentSourceRow>(
          "SELECT id,scope,issuer_id,history_key,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [actor.ownerId, route.datasetId, sourceId],
        )
      ).rows[0];
      const savedLedger = (
        await tx.query(
          "SELECT history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND history_key=$2",
          [actor.ownerId, historyKey],
        )
      ).rows[0];
      const finalSources = await readSources(),
        finalHistory = await readHistory();
      if (
        fingerprint(finalSources) !==
          fingerprint(
            [...beforeSources, expected].sort((a, b) =>
              a.id.localeCompare(b.id),
            ),
          ) ||
        fingerprint(finalHistory) !==
          fingerprint(
            [...beforeHistory, ledger].sort((a, b) =>
              String(a.history_key).localeCompare(String(b.history_key)),
            ),
          )
      )
        return fail("acceptance_amendment_write_changed");
      if (
        !saved ||
        !savedLedger ||
        fingerprint(saved) !== fingerprint(expected) ||
        fingerprint(savedLedger) !== fingerprint(ledger)
      )
        return fail("acceptance_amendment_write_changed");
      await verifyAmendmentSourceRow(tx, actor.ownerId, route.datasetId, saved);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
        route.datasetId,
      );
      check();
      return amendmentStoredResult("stored", sourceId);
    });
  }
  private async historicalOwner(actor: Actor, signal?: AbortSignal) {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台操作。", "operation_denied");
    const auth = this.options.reauthorize;
    if (!auth)
      throw new DomainError(
        503,
        "无法核对本人会话。",
        "acceptance_amendment_session_unavailable",
      );
    const started = (this.options.now?.() ?? new Date()).getTime();
    if (!Number.isFinite(started)) return fail("acceptance_amendment_late");
    const check = () => {
      signal?.throwIfAborted();
      const n = (this.options.now?.() ?? new Date()).getTime();
      if (!Number.isFinite(n) || n < started || n >= started + 10000)
        return fail("acceptance_amendment_late");
    };
    const authorize = async (tx: Database) => {
      await auth(tx, actor);
      check();
    };
    await authorize(this.db);
    return { check, authorize };
  }
  async history(
    actor: Actor,
    value: StoreAcceptanceAmendment,
    signal?: AbortSignal,
  ) {
    const command = storeAcceptanceAmendmentSchema.parse(value),
      guard = await this.historicalOwner(actor, signal);
    return this.db.transaction(async (tx) => {
      await guard.authorize(tx);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
      );
      await authorizeScope(tx, actor, command.input.scope, "manage");
      const read = async () =>
        (
          await tx.query<{
            command_hash: string;
            source_id: string;
            status: string;
          }>(
            "SELECT command_hash,source_id,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND command_key=$2",
            [actor.ownerId, amendmentCommandKey(command.idempotencyKey)],
          )
        ).rows[0];
      const row = await read();
      if (row && row.command_hash !== amendmentCommandHash(command))
        return fail("acceptance_amendment_command_conflict");
      await guard.authorize(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
        route.datasetId,
      );
      const final = await read();
      if (fingerprint(final ?? null) !== fingerprint(row ?? null))
        return fail("acceptance_amendment_history_changed");
      guard.check();
      return amendmentStoredResult(
        row
          ? row.status === "deleted"
            ? "deleted"
            : "history_found"
          : "history_not_found",
        row?.source_id,
      );
    });
  }
  async get(actor: Actor, id: string, signal?: AbortSignal) {
    if (!/^amsource_[0-9a-f-]{36}$/.test(id))
      return fail("acceptance_amendment_id");
    const guard = await this.historicalOwner(actor, signal);
    return this.db.transaction(async (tx) => {
      await guard.authorize(tx);
      const route = await requireOwnerRoute(tx, actor.ownerId, "pcl");
      const read = async () =>
        (
          await tx.query<AmendmentSourceRow>(
            "SELECT id,scope,issuer_id,history_key,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
            [actor.ownerId, route.datasetId, id],
          )
        ).rows[0];
      const row = await read();
      if (!row) throw new DomainError(404, "找不到修订原文。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      await verifyAmendmentSourceRow(tx, actor.ownerId, route.datasetId, row);
      await guard.authorize(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        route.writeEpoch,
        route.datasetId,
      );
      const final = await read();
      if (!final || fingerprint(final) !== fingerprint(row))
        return fail("acceptance_amendment_history_changed");
      await verifyAmendmentSourceRow(tx, actor.ownerId, route.datasetId, final);
      guard.check();
      return {
        ...amendmentStoredResult("historical_material", id),
        data: row.data,
      };
    });
  }
  async delete(
    actor: Actor,
    id: string,
    writeEpoch: number,
    signal?: AbortSignal,
  ) {
    if (
      !/^amsource_[0-9a-f-]{36}$/.test(id) ||
      !Number.isSafeInteger(writeEpoch) ||
      writeEpoch < 1
    )
      return fail("acceptance_amendment_id");
    const guard = await this.historicalOwner(actor, signal);
    return this.db.transaction(async (tx) => {
      await guard.authorize(tx);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        writeEpoch,
      );
      const row = (
        await tx.query<{ scope: string; history_key: string; raw: string }>(
          "SELECT scope,history_key,data->>'originalBase64' AS raw FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [actor.ownerId, route.datasetId, id],
        )
      ).rows[0];
      if (!row) throw new DomainError(404, "找不到修订原文。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      await removeAmendmentSource(tx, actor.ownerId, id);
      await invalidatePortableCopies(tx, actor.ownerId);
      const supportDeletion = await amendedSupportDeletionFingerprint(
        tx,
        actor.ownerId,
      );
      await guard.authorize(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        writeEpoch,
        route.datasetId,
      );
      if (
        (
          await tx.query(
            "SELECT 1 FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND (id=$2 OR history_key=$3 OR data->>'originalBase64'=$4) UNION ALL SELECT 1 FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND (source_id=$2 OR history_key=$3) AND status<>'deleted'",
            [actor.ownerId, id, row.history_key, row.raw],
          )
        ).rows.length
      )
        return fail("acceptance_amendment_delete_changed");
      if (
        (
          await tx.query(
            "SELECT 1 FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND (source_id=$2 OR history_key=$3 OR data->'verification'->>'originalDigest'=$4) UNION ALL SELECT 1 FROM pcl_acceptance_amendment_consumptions WHERE owner_id=$1 AND (source_id=$2 OR history_key=$3) AND status<>'deleted'",
            [
              actor.ownerId,
              id,
              row.history_key,
              createHash("sha256")
                .update(Buffer.from(row.raw, "base64"))
                .digest("hex"),
            ],
          )
        ).rows.length
      )
        return fail("acceptance_amendment_delete_changed");
      if (
        (await amendedSupportDeletionFingerprint(tx, actor.ownerId)) !==
        supportDeletion
      )
        return fail("acceptance_amendment_delete_changed");
      guard.check();
      return amendmentStoredResult("deleted", id);
    });
  }
}
