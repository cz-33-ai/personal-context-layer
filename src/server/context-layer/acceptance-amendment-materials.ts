import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import { hash, lockOwner, requireOperation } from "./common";
import { BusinessSourceService } from "./business-sources";
import { loadStoredAmendmentReview } from "./acceptance-amendment-stored-review";
import {
  acceptanceAmendmentDigest as digest,
  readAcceptanceAmendmentMaterial,
} from "./acceptance-amendment-material";
import {
  amendmentControlKey,
  amendmentControlQuery,
} from "./acceptance-amendment-controls";
import {
  amendmentWriteState,
  amendmentStateDigest,
} from "./acceptance-amendment-write-state";
import {
  amendmentMaterialsRequestSchema,
  amendmentMaterialsResponseSchema,
} from "../../shared/acceptance-amendment-workbench";
const fail = (): never => {
  throw new DomainError(
    409,
    "已存材料或当前事项已变化，请重新读取。",
    "amendment_materials_changed",
  );
};
export class AmendmentMaterialsService {
  constructor(
    private db: Database,
    private options: {
      now?: () => Date;
      reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
    } = {},
  ) {}
  async list(actor: Actor, value: unknown, outer?: AbortSignal) {
    const request = amendmentMaterialsRequestSchema.parse(value),
      auth = this.options.reauthorize;
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台操作。", "operation_denied");
    if (!auth)
      throw new DomainError(
        503,
        "无法核对本人会话。",
        "acceptance_amendment_session_unavailable",
      );
    const now = () => this.options.now?.() ?? new Date(),
      started = now().getTime();
    let last = started;
    const signal = AbortSignal.any([
      ...(outer ? [outer] : []),
      AbortSignal.timeout(10000),
    ]);
    const check = () => {
      signal.throwIfAborted();
      const n = now().getTime();
      if (!Number.isFinite(n) || n < last || n >= started + 10000) fail();
      last = n;
    };
    check();
    await auth(this.db, actor);
    check();
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await auth(tx, actor);
      check();
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      const sources = new BusinessSourceService(tx, { now, reauthorize: auth });
      const origin = () =>
        sources.acceptanceSupportOriginal(
          actor,
          { ...request, effect: "review_existing_acceptance_support" },
          signal,
        );
      const state = () =>
        amendmentWriteState(
          tx,
          actor.ownerId,
          route.datasetId,
          request.input.scope,
          request.input.context.contextId,
        );
      const before = await state();
      const original = await origin();
      check();
      const allRaw = async () =>
        (
          await tx.query<{ row: Record<string, unknown> }>(
            "SELECT to_jsonb(material_source) AS row FROM (SELECT * FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND dataset_id=$2 ORDER BY id LIMIT 129) material_source",
            [actor.ownerId, route.datasetId],
          )
        ).rows.map((r) => r.row);
      const raw = await allRaw();
      const history = before.pcl_acceptance_amendment_history,
        consumed = before.pcl_acceptance_amendment_consumptions;
      if (
        raw.length > 128 ||
        history.length > 128 ||
        consumed.length > 128 ||
        raw.some(
          (r) =>
            r.owner_id !== actor.ownerId || r.dataset_id !== route.datasetId,
        )
      )
        fail();
      for (const collection of [history, consumed]) {
        for (const h of collection) {
          if (
            h.owner_id !== actor.ownerId ||
            !(
              collection === history
                ? ["stored", "deleted"]
                : ["consumed", "deleted"]
            ).includes(String(h.status)) ||
            [
              "history_key",
              "command_key",
              "command_hash",
              "scope",
              "future_id",
              "source_id",
              "dataset_id",
            ].some((k) => typeof h[k] !== "string" || !h[k]) ||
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
        for (const key of [
          "history_key",
          "command_key",
          "command_hash",
          "future_id",
          "source_id",
        ])
          if (new Set(collection.map((h) => h[key])).size !== collection.length)
            fail();
      }
      if (
        new Set(raw.map((r) => r.id)).size !== raw.length ||
        new Set(raw.map((r) => r.history_key)).size !== raw.length
      )
        fail();
      const key = digest({
        policyVersion: "acceptance-amendment-material-history-1",
        scope: request.input.scope,
        futureId: request.future.objectId,
        successorRevision: 2,
      });
      // A current F1 cannot simultaneously have a completed consumption. A ledger
      // without the actual successor/effect must never be displayed as applied.
      if (
        consumed.some(
          (c) =>
            c.history_key === key || c.future_id === request.future.objectId,
        )
      )
        fail();
      const h = history.find(
        (r) => r.history_key === key || r.future_id === request.future.objectId,
      );
      if (
        h &&
        (h.history_key !== key ||
          h.dataset_id !== route.datasetId ||
          h.scope !== request.input.scope)
      )
        fail();
      const materialState: "absent" | "stored" | "deleted" = h
        ? h.status === "deleted"
          ? "deleted"
          : "stored"
        : "absent";
      const materials = [];
      if (h?.status === "stored") {
        const stored = await loadStoredAmendmentReview(
          tx,
          actor.ownerId,
          route.datasetId,
          {
            ...request,
            sourceId: String(h.source_id),
            effect: "review_stored_same_holder_terms_amendment",
          },
        );
        const data = stored.row.data,
          payload = readAcceptanceAmendmentMaterial(
            Buffer.from(data.originalBase64, "base64"),
          ).payload;
        if (h.original_digest !== data.originalDigest) fail();
        const anchor = digest({
            policyVersion: "acceptance-amendment-control-1",
            ...data.connection,
          }),
          controlKey = amendmentControlKey(amendmentControlQuery(payload));
        for (const plane of ["authority", "lifecycle"]) {
          const controls = before.pcl_handover_source_controls.filter(
            (c) =>
              c.issuer_id === payload.issuerId &&
              c.plane === plane &&
              c.control_key === controlKey,
          );
          if (controls.length !== 1 || controls[0].anchor_hash !== anchor)
            fail();
        }
        materials.push({
          sourceId: stored.row.id,
          historyKey: key,
          originalDigest: data.originalDigest,
          payloadDigest: data.payloadDigest,
          storedVerifiedAt: data.verifiedAt,
          storedValidUntil: data.validUntil,
        });
      }
      const response = amendmentMaterialsResponseSchema.parse({
        policyVersion: "acceptance-amendment-materials-1",
        purpose: "historical_stored_amendment_selection_only",
        permission: "none",
        canApply: false,
        currentTrust: "pending",
        complete: true,
        ownerId: actor.ownerId,
        datasetId: route.datasetId,
        writeEpoch: request.input.writeEpoch,
        ...request,
        checkedAt: new Date(started).toISOString(),
        validUntil: new Date(
          Math.min(
            started + 10000,
            Date.parse(String(before.context[0]?.expires_at ?? "")),
          ),
        ).toISOString(),
        materialState,
        materials,
      });
      if (Buffer.byteLength(JSON.stringify(response), "utf8") > 65536) fail();
      if (hash(await origin()) !== hash(original)) fail();
      await auth(tx, actor);
      check();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
        route.datasetId,
      );
      check();
      if (
        amendmentStateDigest(await state()) !== amendmentStateDigest(before) ||
        hash(await allRaw()) !== hash(raw) ||
        now().getTime() >= Date.parse(response.validUntil)
      )
        fail();
      check();
      return response;
    });
  }
}
