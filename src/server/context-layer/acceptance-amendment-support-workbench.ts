import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import type { MemoryRecord } from "../../shared/context-layer";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import { hash, lockOwner, authorizeScope, requireOperation } from "./common";
import {
  amendedSupportChoicesRequestSchema,
  amendedSupportOriginalRequestSchema,
  amendedSupportChoicesResponseSchema,
  amendedSupportOriginalResponseSchema,
  AMENDED_SUPPORT_CHOICES_BYTES,
  AMENDED_SUPPORT_ORIGINAL_BYTES,
  type AmendedSupportChoicesRequest,
  type AmendedSupportOriginalRequest,
} from "../../shared/acceptance-amendment-support-workbench";
import { ContextService } from "./context";
import { MemoryService } from "./memory";
import { loadAmendmentCurrentBasis } from "./acceptance-amendment-current";
import { amendmentEffectSourceSchema } from "./acceptance-amendment-evidence-schema";
import {
  amendmentWriteState,
  amendmentStateDigest,
} from "./acceptance-amendment-write-state";
import {
  amendmentSupportHistorySets,
  amendedSupportRows,
} from "./acceptance-amendment-support-current";
import { readAcceptanceAmendmentMaterial } from "./acceptance-amendment-material";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";

const fail = (code: string): never => {
  throw new DomainError(
    409,
    "事项或完整依据已变化，请读取最新事项后重新核对。",
    code,
  );
};
export function boundedAmendedWorkbenchResponse(
  value: unknown,
  original: boolean,
) {
  const response = (
    original
      ? amendedSupportOriginalResponseSchema
      : amendedSupportChoicesResponseSchema
  ).parse(value);
  if (
    Buffer.byteLength(JSON.stringify(response), "utf8") >
    (original ? AMENDED_SUPPORT_ORIGINAL_BYTES : AMENDED_SUPPORT_CHOICES_BYTES)
  )
    fail("amended_workbench_limit");
  return response;
}
const ref = (m: MemoryRecord) => ({ objectId: m.id, revision: m.revision });
interface Options {
  now?: () => Date;
  reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
}
/** Historical comparisons only. This class has no Provider or registration dependency. */
export class AmendedSupportWorkbenchService {
  constructor(
    private db: Database,
    private options: Options = {},
  ) {}
  choices(
    actor: Actor,
    value: AmendedSupportChoicesRequest,
    signal?: AbortSignal,
  ) {
    return this.read(
      actor,
      amendedSupportChoicesRequestSchema.parse(value),
      undefined,
      signal,
    );
  }
  original(
    actor: Actor,
    value: AmendedSupportOriginalRequest,
    signal?: AbortSignal,
  ) {
    const parsed = amendedSupportOriginalRequestSchema.parse(value);
    return this.read(actor, { input: parsed.input }, parsed.future, signal);
  }
  private async read(
    actor: Actor,
    request: AmendedSupportChoicesRequest,
    selected?: AmendedSupportOriginalRequest["future"],
    outer?: AbortSignal,
  ) {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台核对。", "operation_denied");
    if (!this.options.reauthorize)
      throw new DomainError(
        503,
        "无法核对本人会话。",
        "amended_workbench_session_unavailable",
      );
    const input = request.input,
      now = () => this.options.now?.() ?? new Date();
    const started = now().getTime(),
      checkedAt = new Date(started).toISOString();
    let last = started,
      until = started + 10000;
    const signal = AbortSignal.any([
      ...(outer ? [outer] : []),
      AbortSignal.timeout(10000),
    ]);
    const check = () => {
      signal.throwIfAborted();
      const n = now().getTime();
      if (!Number.isFinite(n) || n < last || n >= until)
        fail("amended_workbench_late");
      last = n;
    };
    return this.db.transaction(async (tx) => {
      await this.options.reauthorize!(tx, actor);
      check();
      await lockOwner(tx, actor.ownerId);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        input.writeEpoch,
      );
      await authorizeScope(tx, actor, input.scope, "manage");
      const fingerprint = async () =>
        hash({
          state: amendmentStateDigest(
            await amendmentWriteState(
              tx,
              actor.ownerId,
              route.datasetId,
              input.scope,
              input.context.contextId,
            ),
          ),
          history: await amendmentSupportHistorySets(tx, actor.ownerId),
          supports: await amendedSupportRows(tx, actor.ownerId),
        });
      const before = await fingerprint();
      const load = async () => {
        check();
        if (
          (await new ContextService(tx, { now }).validate(actor, input.context))
            .status !== "current"
        )
          fail("amended_workbench_context");
        const context = (
          await tx.query<{
            scope: string;
            expires_at: Date | string;
            manifest: {
              queryComplete: boolean;
              selectedRefs: { objectId: string; revision: number }[];
            };
          }>(
            "SELECT scope,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND token_hash=$4",
            [
              actor.ownerId,
              route.datasetId,
              input.context.contextId,
              hash(input.context.freshnessToken),
            ],
          )
        ).rows[0];
        if (
          !context ||
          context.scope !== input.scope ||
          !context.manifest.queryComplete
        )
          return fail("amended_workbench_context");
        until = Math.min(until, new Date(context.expires_at).getTime());
        check();
        for (const [kind, r] of [
          ["target", input.target],
          ["member", input.member],
        ] as const) {
          const m = await new MemoryService(tx, { now }).getMemory(
            actor,
            r.objectId,
          );
          if (
            m.superseded ||
            !m.dependenciesValid ||
            m.revision !== r.revision ||
            m.scope !== input.scope ||
            !context.manifest.selectedRefs.some((s) => hash(s) === hash(r)) ||
            (kind === "target"
              ? m.payload.kind !== "future_item"
              : m.payload.kind !== "entity" ||
                m.payload.entityType !== "person")
          )
            fail("amended_workbench_dependencies");
        }
        const candidates = (
          await tx.query<{ id: string; payload: unknown }>(
            "SELECT id,payload FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2 AND scope=$3 AND NOT superseded AND revision=2 AND payload->>'kind'='future_item' AND payload->'amendment' IS NOT NULL ORDER BY id LIMIT 129",
            [actor.ownerId, route.datasetId, input.scope],
          )
        ).rows;
        if (candidates.length > 128) fail("amended_workbench_limit");
        const effects = [];
        for (const candidate of candidates) {
          if (selected && candidate.id !== selected.objectId) continue;
          const memory = await new MemoryService(tx, { now }).getMemory(
            actor,
            candidate.id,
          );
          if (
            memory.superseded ||
            memory.revision !== 2 ||
            memory.scope !== input.scope ||
            memory.payload.kind !== "future_item" ||
            !memory.payload.amendment
          )
            return fail("amended_workbench_future");
          const a = memory.payload.amendment;
          const evidence = (
            await tx.query<{ snapshot: MemoryRecord }>(
              "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 AND revision=1",
              [actor.ownerId, route.datasetId, a.evidence.objectId],
            )
          ).rows[0]?.snapshot.sourceEvidence?.[0];
          const parsed = amendmentEffectSourceSchema.safeParse(evidence);
          if (!parsed.success) return fail("amended_workbench_origin");
          const source = parsed.data;
          if (
            hash(input.target) !== hash(source.target) ||
            hash(input.member) !== hash(source.member)
          ) {
            if (selected) fail("amended_workbench_origin");
            continue;
          }
          const t = now();
          const basis = await loadAmendmentCurrentBasis(
            tx,
            actor.ownerId,
            input.scope,
            source,
            t,
            t.getTime() >= Date.parse(source.validUntil)
              ? {
                  observedAt: t.toISOString(),
                  validUntil: new Date(t.getTime() + 1).toISOString(),
                }
              : undefined,
          );
          if (
            !basis ||
            basis.future.id !== memory.id ||
            hash(basis.future.payload) !== hash(memory.payload) ||
            basis.row.source_id !== a.sourceId ||
            basis.row.history_key !== a.historyKey
          )
            return fail("amended_workbench_origin");
          const original = basis.binding.original.comparison;
          for (const r of [
            ...basis.event.derivedFrom,
            ref(original.originalResponsible),
          ]) {
            const m = await new MemoryService(tx, { now }).getMemory(
              actor,
              r.objectId,
            );
            if (
              m.superseded ||
              !m.dependenciesValid ||
              m.revision !== r.revision ||
              m.scope !== input.scope ||
              !context.manifest.selectedRefs.some((s) => hash(s) === hash(r))
            )
              fail("amended_workbench_dependencies");
          }
          const payload = readAcceptanceAmendmentMaterial(
            Buffer.from(basis.raw.data.originalBase64, "base64"),
          ).payload;
          const old = readHandoverBusinessReceipt(
            Buffer.from(original.originalBase64, "base64"),
          ).receipt.payload;
          until = Math.min(
            until,
            Date.parse(payload.expiresAt),
            Date.parse(old.expiresAt),
          );
          check();
          effects.push({ basis, source, payload });
          if (!selected && effects.length > 32) fail("amended_workbench_limit");
        }
        if (selected && effects.length !== 1) fail("amended_workbench_future");
        return effects;
      };
      const first = await load();
      const second = await load();
      if (hash(first) !== hash(second) || before !== (await fingerprint()))
        fail("amended_workbench_changed");
      const boundary = {
        purpose: "historical_amended_effect_comparison_only" as const,
        permission: "none" as const,
        canApply: false as const,
        qualificationRegistered: false as const,
        currentTermsInstalled: false as const,
        ownerId: actor.ownerId,
        datasetId: route.datasetId,
        writeEpoch: input.writeEpoch,
        input,
        checkedAt,
        validUntil: new Date(until).toISOString(),
      };
      const one = first[0];
      const response = selected
        ? (() => {
            const { basis, source } = one,
              o = basis.binding.original.comparison;
            return amendedSupportOriginalResponseSchema.parse({
              ...boundary,
              policyVersion: "acceptance-amendment-support-original-1",
              future: selected,
              sourceId: source.sourceId,
              historyKey: source.historyKey,
              event: ref(basis.event),
              role: "historical_amended_effect_not_current_permission",
              originalAcceptance: {
                originalBase64: o.originalBase64,
                originalDigest: o.originalDigest,
              },
              amendment: {
                originalBase64: basis.raw.data.originalBase64,
                originalDigest: source.originalDigest,
              },
              records: {
                original: o.original,
                acceptanceEvent: o.event,
                prior: o.future,
                member: o.member,
                originalResponsible: o.originalResponsible,
                differentDecision: o.differentDecision,
                authorizer: basis.binding.authorizer.record,
                event: basis.event,
                future: basis.future,
              },
              sources: o.sources,
            });
          })()
        : amendedSupportChoicesResponseSchema.parse({
            ...boundary,
            policyVersion: "acceptance-amendment-support-effects-1",
            complete: true,
            effects: first.map(({ basis, source, payload }) => ({
              future: ref(basis.future),
              event: ref(basis.event),
              sourceId: source.sourceId,
              historyKey: source.historyKey,
              subject:
                basis.future.payload.kind === "future_item"
                  ? basis.future.payload.subject
                  : "",
              acceptedAt:
                basis.binding.original.comparison.event.payload.kind === "event"
                  ? basis.binding.original.comparison.event.payload.occurredAt
                  : "",
              effectiveAt: payload.effectiveAt,
              firstEvidenceWindow: {
                observedAt: source.observedAt,
                validUntil: source.validUntil,
              },
              role: "historical_amended_effect_not_current_permission",
            })),
          });
      boundedAmendedWorkbenchResponse(response, !!selected);
      await this.options.reauthorize!(tx, actor);
      check();
      const finalRoute = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        input.writeEpoch,
        route.datasetId,
      );
      check();
      if (hash(finalRoute) !== hash(route) || before !== (await fingerprint()))
        fail("amended_workbench_changed");
      check();
      return response;
    });
  }
}
