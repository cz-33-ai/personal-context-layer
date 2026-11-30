import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import type { MemoryRecord } from "../../shared/context-layer";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import { authorizeScope, hash, lockOwner, requireOperation } from "./common";
import {
  amendmentStoreLocatorSchema,
  amendmentStoreLocatorResponseSchema,
  type AmendmentStoreLocator,
} from "../../shared/acceptance-amendment-store-locator";
import {
  amendmentCommandKey,
  type AmendmentSourceRow,
} from "./acceptance-amendment-storage";
import { rebuildAmendmentHistory } from "./acceptance-amendment-history";
import {
  readAcceptanceAmendmentMaterial,
  acceptanceAmendmentDigest as digest,
} from "./acceptance-amendment-material";
import {
  amendmentControlKey,
  amendmentControlQuery,
} from "./acceptance-amendment-controls";
import {
  amendmentWriteState,
  amendmentStateDigest,
} from "./acceptance-amendment-write-state";
type Row = Record<string, unknown>;
const fail = (): never => {
  throw new DomainError(
    409,
    "原保存定位或完整历史已变化，请保留原命令后重新核对。",
    "amendment_store_locator_changed",
  );
};
interface Options {
  now?: () => Date;
  reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
}
/** Independent, bodyless command history. Never invokes store, consumption or a Provider. */
export class AmendmentStoreLocatorService {
  constructor(
    private db: Database,
    private options: Options = {},
  ) {}
  async locate(
    actor: Actor,
    value: AmendmentStoreLocator,
    outer?: AbortSignal,
  ) {
    const locator = amendmentStoreLocatorSchema.parse(value);
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台核对。", "operation_denied");
    const auth = this.options.reauthorize;
    if (!auth)
      throw new DomainError(
        503,
        "无法核对本人会话。",
        "amendment_store_locator_session_unavailable",
      );
    const now = () => (this.options.now?.() ?? new Date()).getTime();
    const started = now();
    if (!Number.isFinite(started)) fail();
    let last = started;
    const signal = AbortSignal.any([
      ...(outer ? [outer] : []),
      AbortSignal.timeout(10000),
    ]);
    const check = () => {
      signal.throwIfAborted();
      const n = now();
      if (!Number.isFinite(n) || n < last || n >= started + 10000) fail();
      last = n;
    };
    check();
    await auth(this.db, actor);
    check();
    return this.db.transaction(async (tx) => {
      await auth(tx, actor);
      check();
      await lockOwner(tx, actor.ownerId);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        locator.writeEpoch,
      );
      check();
      await authorizeScope(tx, actor, locator.scope, "manage");
      const key = amendmentCommandKey(locator.idempotencyKey);
      const historyKey = digest({
        policyVersion: "acceptance-amendment-material-history-1",
        scope: locator.scope,
        futureId: locator.future.objectId,
        successorRevision: 2,
      });
      const read = async () => {
        check();
        const history = (
          await tx.query<{ row: Row }>(
            "SELECT to_jsonb(locator_history) AS row FROM (SELECT * FROM pcl_acceptance_amendment_history WHERE owner_id=$1 ORDER BY history_key LIMIT 129) locator_history",
            [actor.ownerId],
          )
        ).rows.map((r) => r.row);
        if (history.length > 128) fail();
        for (const h of history) {
          if (
            h.owner_id !== actor.ownerId ||
            !["stored", "deleted"].includes(String(h.status)) ||
            [
              "history_key",
              "command_key",
              "command_hash",
              "scope",
              "future_id",
              "source_id",
              "dataset_id",
              "original_digest",
            ].some((k) => typeof h[k] !== "string" || !h[k]) ||
            [
              "history_key",
              "command_key",
              "command_hash",
              "original_digest",
            ].some((k) => !/^[a-f0-9]{64}$/.test(String(h[k]))) ||
            h.history_key !==
              digest({
                policyVersion: "acceptance-amendment-material-history-1",
                scope: h.scope,
                futureId: h.future_id,
                successorRevision: 2,
              })
          )
            fail();
        }
        for (const k of [
          "history_key",
          "command_key",
          "command_hash",
          "source_id",
          "future_id",
        ])
          if (new Set(history.map((h) => h[k])).size !== history.length) fail();
        const row = history.find((h) => h.command_key === key);
        if (
          row &&
          (row.command_hash !== locator.originalCommandHash ||
            row.scope !== locator.scope ||
            row.dataset_id !== route.datasetId ||
            row.future_id !== locator.future.objectId ||
            row.original_digest !== locator.originalDigest ||
            row.history_key !== historyKey ||
            !/^amsource_[0-9a-f-]{36}$/.test(String(row.source_id)))
        )
          fail();
        if (!row || row.status === "deleted")
          return { history, row, state: null, sources: [], record: null };
        const sources = (
          await tx.query<{ row: Row }>(
            "SELECT to_jsonb(locator_source) AS row FROM (SELECT * FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 ORDER BY id LIMIT 129) locator_source",
            [actor.ownerId, route.datasetId],
          )
        ).rows.map((r) => r.row);
        if (
          sources.length > 128 ||
          sources.some(
            (r) =>
              r.owner_id !== actor.ownerId || r.dataset_id !== route.datasetId,
          ) ||
          new Set(sources.map((r) => r.id)).size !== sources.length ||
          new Set(sources.map((r) => r.history_key)).size !== sources.length
        )
          fail();
        const raw = sources.find((r) => r.id === row.source_id) as unknown as
          AmendmentSourceRow | undefined;
        if (
          !raw ||
          raw.scope !== locator.scope ||
          raw.history_key !== historyKey ||
          sources.filter(
            (r) => r.history_key === historyKey || r.id === row.source_id,
          ).length !== 1
        )
          return fail();
        const state = await amendmentWriteState(
          tx,
          actor.ownerId,
          route.datasetId,
          locator.scope,
          "",
        );
        if (
          state.pcl_tombstones.some(
            (t) =>
              t.dataset_id === route.datasetId &&
              t.entity_kind === "amendment_source" &&
              t.entity_id === raw.id,
          )
        )
          fail();
        const payload = readAcceptanceAmendmentMaterial(
          Buffer.from(raw.data.originalBase64, "base64"),
        ).payload;
        if (
          payload.ownerId !== actor.ownerId ||
          payload.datasetId !== route.datasetId ||
          payload.scope !== locator.scope ||
          digest(payload.future) !== digest(locator.future) ||
          raw.issuer_id !== payload.issuerId ||
          raw.data.originalDigest !== locator.originalDigest
        )
          fail();
        const memories = new Map<string, MemoryRecord>();
        for (const v of state.pcl_object_versions) {
          const m = v.snapshot as MemoryRecord;
          if (
            v.owner_id !== actor.ownerId ||
            v.dataset_id !== route.datasetId ||
            !m ||
            m.scope !== locator.scope ||
            m.id !== v.object_id ||
            m.revision !== v.revision
          )
            fail();
          const k = `${m.id}@${m.revision}`;
          if (memories.has(k)) fail();
          memories.set(k, m);
        }
        const captures = new Map<string, { scope: string; text: string }>();
        for (const v of state.pcl_capture_versions) {
          const c = v.data as { scope: string; text: string };
          if (
            v.owner_id !== actor.ownerId ||
            v.dataset_id !== route.datasetId ||
            !c ||
            c.scope !== locator.scope ||
            typeof c.text !== "string"
          )
            fail();
          const k = `${v.capture_id}@${v.revision}`;
          if (captures.has(k)) fail();
          captures.set(k, c);
        }
        const parents = state.pcl_handover_business_sources.filter(
          (p) => p.id === raw.parent_source_id,
        );
        if (
          parents.length !== 1 ||
          parents[0].owner_id !== actor.ownerId ||
          parents[0].dataset_id !== route.datasetId ||
          parents[0].scope !== locator.scope
        )
          fail();
        const parent = parents[0] as unknown as Parameters<
          typeof rebuildAmendmentHistory
        >[1];
        const rebuilt = rebuildAmendmentHistory(raw.data, parent, {
          memory: (r) => memories.get(`${r.objectId}@${r.revision}`),
          capture: (r) => captures.get(`${r.captureId}@${r.revision}`),
        });
        if (
          rebuilt.historyKey !== historyKey ||
          digest(rebuilt.refs) !== digest(raw.history_refs)
        )
          fail();
        // The stable package-external anchor prevents replacement with four self-signed roots.
        // Revocation and quarantine are current negatives, not deletion of history.
        const controlKey = amendmentControlKey(amendmentControlQuery(payload));
        const anchor = digest({
          policyVersion: "acceptance-amendment-control-1",
          ...raw.data.connection,
        });
        for (const plane of ["authority", "lifecycle"]) {
          const controls = state.pcl_handover_source_controls.filter(
            (c) =>
              c.owner_id === actor.ownerId &&
              c.issuer_id === payload.issuerId &&
              c.plane === plane &&
              c.control_key === controlKey,
          );
          if (controls.length !== 1 || controls[0].anchor_hash !== anchor)
            fail();
        }
        check();
        return {
          history,
          row,
          state: amendmentStateDigest(state),
          sources,
          record: rebuilt.data,
        };
      };
      const first = await read(),
        second = await read();
      if (hash(first) !== hash(second)) fail();
      const boundary = {
        policyVersion: "acceptance-amendment-store-locator-1",
        purpose: "history_locator_only",
        permission: "none",
        canApply: false,
        materialStored: false,
        qualificationRegistered: false,
        currentTermsInstalled: false,
        currentTrust: "pending",
        ownerId: actor.ownerId,
        datasetId: route.datasetId,
        writeEpoch: locator.writeEpoch,
        locator,
        checkedAt: new Date(started).toISOString(),
        validUntil: new Date(started + 10000).toISOString(),
      };
      const response = amendmentStoreLocatorResponseSchema.parse(
        first.row
          ? {
              ...boundary,
              status:
                first.row.status === "deleted" ? "deleted" : "history_found",
              sourceId: first.row.source_id,
              historyKey: first.row.history_key,
              requestStillMayBeInFlight: false,
              ...(first.record
                ? {
                    storedVerifiedAt: first.record.verifiedAt,
                    storedValidUntil: first.record.validUntil,
                  }
                : {}),
            }
          : {
              ...boundary,
              status: "history_not_found",
              requestStillMayBeInFlight: true,
            },
      );
      await auth(tx, actor);
      check();
      const finalRoute = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        locator.writeEpoch,
        route.datasetId,
      );
      check();
      const final = await read();
      if (hash(finalRoute) !== hash(route) || hash(final) !== hash(first))
        fail();
      check();
      return response;
    });
  }
}
