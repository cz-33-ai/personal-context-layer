import {
  registerAcceptanceSupportSchema,
  type RegisterAcceptanceSupport,
} from "../../shared/acceptance-support-command";
import { acceptedRelationship } from "./handover-consumption";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import type {
  MemoryRecord,
  BusinessSourceEvidenceRef,
} from "../../shared/context-layer";
import { DomainError } from "../core";
import {
  activeDatasetSql,
  hash,
  authorizeScope,
  requireOperation,
} from "./common";
import { requireOwnerRoute } from "../owner-routing";
import { inspectHandoverSchema } from "./future-handover";
import { businessSourceEvidenceSchema } from "./source-evidence-schema";
import {
  acceptanceEventSource,
  exactAcceptedObligation,
} from "./acceptance-effect";
import { sourceEvidenceCurrent } from "./source-evidence";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const acceptanceSupportDataSchema = z.strictObject({
  policyVersion: z.literal("existing-acceptance-support-1"),
  request: registerAcceptanceSupportSchema,
  event: inspectHandoverSchema.shape.target,
  source: businessSourceEvidenceSchema,
  controls: businessSourceEvidenceSchema.shape.controls.refine((controls) =>
    Object.values(controls).every((c) => c.version <= 2147483647),
  ),
  shapes: z.strictObject({ original: digest, future: digest, event: digest }),
  registeredAt: z.iso.datetime({ offset: true }),
  validUntil: z.iso.datetime({ offset: true }),
});
export type AcceptanceSupportData = z.infer<typeof acceptanceSupportDataSchema>;
export const supportRecordHash = (r: MemoryRecord) =>
  hash({ ...r, dependenciesValid: false });
export const acceptanceSupportResult = (status: string, reason?: string) => ({
  policyVersion: "existing-acceptance-support-1" as const,
  purpose: "existing_effect_current_support_only" as string,
  status,
  permission: "none" as const,
  canApply: false as const,
  ...(reason ? { reason } : {}),
});
export async function acceptanceSupportHistory(
  tx: Database,
  actor: Actor,
  datasetId: string,
  request: RegisterAcceptanceSupport,
) {
  const row = (
    await tx.query<{
      id: string;
      dataset_id: string;
      input_hash: string;
      status: string;
      data: unknown;
    }>(
      "SELECT id,dataset_id,input_hash,status,data FROM pcl_acceptance_supports WHERE owner_id=$1 AND command_key=$2 FOR UPDATE",
      [actor.ownerId, request.idempotencyKey],
    )
  ).rows[0];
  if (!row) return null;
  if (row.dataset_id !== datasetId || row.input_hash !== hash(request))
    throw new DomainError(
      409,
      "此支撑命令已用于另一请求。",
      "acceptance_support_command_conflict",
    );
  const data = acceptanceSupportDataSchema.parse(row.data);
  if (row.status === "preparing" || hash(data.request) !== row.input_hash)
    throw new DomainError(
      409,
      "支撑历史尚未完成或已变化。",
      "acceptance_support_history_conflict",
    );
  return {
    ...acceptanceSupportResult("already_registered"),
    purpose: "history_locator_only",
    supportId: row.id,
    registeredAt: data.registeredAt,
    validUntil: data.validUntil,
  };
}
export async function prepareAcceptanceSupport(
  tx: Database,
  actor: Actor,
  datasetId: string,
  input: AcceptanceSupportData,
  now: Date,
) {
  const data = acceptanceSupportDataSchema.parse(input);
  if (
    Date.parse(data.validUntil) <= now.getTime() ||
    Date.parse(data.registeredAt) > now.getTime() ||
    Date.parse(data.registeredAt) < Date.parse(data.source.validUntil) ||
    Date.parse(data.validUntil) - Date.parse(data.registeredAt) > 30000 ||
    hash(data.controls) !== hash(data.source.controls)
  )
    throw new DomainError(
      409,
      "新支撑窗口或原始依据不符合要求。",
      "acceptance_support_window",
    );
  const prior = await acceptanceSupportHistory(
    tx,
    actor,
    datasetId,
    data.request,
  );
  if (prior)
    throw new DomainError(
      409,
      "该命令已登记。",
      "acceptance_support_command_conflict",
    );
  const n = (
    await tx.query<{ n: number }>(
      "SELECT ((SELECT count(*) FROM pcl_acceptance_supports WHERE owner_id=$1)+(SELECT count(*) FROM pcl_handover_qualifications WHERE owner_id=$1)+(SELECT count(*) FROM pcl_amended_acceptance_supports WHERE owner_id=$1))::int AS n",
      [actor.ownerId],
    )
  ).rows[0].n;
  if (n >= 1024)
    throw new DomainError(
      409,
      "支撑资格历史容量已满。",
      "acceptance_support_limit",
    );
  const active = (
    await tx.query(
      "SELECT id FROM pcl_acceptance_supports WHERE owner_id=$1 AND dataset_id=$2 AND future_id=$3 AND status='registered' LIMIT 2",
      [actor.ownerId, datasetId, data.request.future.objectId],
    )
  ).rows;
  if (active.length > 1)
    throw new DomainError(
      409,
      "既有支撑资格冲突，不能选择最近一项。",
      "acceptance_support_history_conflict",
    );
  const id = "support_" + randomUUID();
  await tx.query(
    "INSERT INTO pcl_acceptance_supports(owner_id,dataset_id,id,scope,command_key,input_hash,issuer_id,source_id,event_id,future_id,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'preparing',$11::jsonb)",
    [
      actor.ownerId,
      datasetId,
      id,
      data.request.input.scope,
      data.request.idempotencyKey,
      hash(data.request),
      data.source.issuerId,
      data.source.sourceId,
      data.event.objectId,
      data.request.future.objectId,
      JSON.stringify(data),
    ],
  );
  return { id, data };
}
export async function publishAcceptanceSupport(
  tx: Database,
  actor: Actor,
  datasetId: string,
  pending: { id: string; data: AcceptanceSupportData },
) {
  await tx.query(
    "UPDATE pcl_acceptance_supports SET status='retired' WHERE owner_id=$1 AND dataset_id=$2 AND future_id=$3 AND status='registered'",
    [actor.ownerId, datasetId, pending.data.request.future.objectId],
  );
  const result = await tx.query(
    "UPDATE pcl_acceptance_supports SET status='registered' WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND status='preparing' AND data=$4::jsonb RETURNING id",
    [actor.ownerId, datasetId, pending.id, JSON.stringify(pending.data)],
  );
  if (result.rows.length !== 1)
    throw new DomainError(
      409,
      "准备支撑已变化。",
      "acceptance_support_changed",
    );
  return {
    ...acceptanceSupportResult("registered"),
    supportId: pending.id,
    registeredAt: pending.data.registeredAt,
    validUntil: pending.data.validUntil,
  };
}
/** This supplies a new window only for the exact existing effect. Original Evidence is never edited. */
export async function currentAcceptanceSupport(
  tx: Database,
  ownerId: string,
  scope: string,
  event: MemoryRecord,
  source: BusinessSourceEvidenceRef,
  now: Date,
) {
  try {
    const rows = (
      await tx.query<{
        id: string;
        issuer_id: string;
        source_id: string;
        event_id: string;
        future_id: string;
        input_hash: string;
        data: unknown;
      }>(
        `SELECT id,issuer_id,source_id,event_id,future_id,input_hash,data FROM pcl_acceptance_supports WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND event_id=$3 AND status='registered' ORDER BY id LIMIT 2`,
        [ownerId, scope, event.id],
      )
    ).rows;
    if (rows.length !== 1) return null;
    const row = rows[0],
      data = acceptanceSupportDataSchema.parse(row.data),
      route = (
        await tx.query<{ write_epoch: number; mode: string; backend: string }>(
          "SELECT write_epoch,mode,backend FROM pcl_owner_routes WHERE owner_id=$1",
          [ownerId],
        )
      ).rows[0];
    if (
      !route ||
      route.mode !== "active" ||
      route.backend !== "pcl" ||
      route.write_epoch !== data.request.input.writeEpoch ||
      data.request.input.scope !== scope ||
      row.issuer_id !== source.issuerId ||
      row.source_id !== source.sourceId ||
      row.event_id !== data.event.objectId ||
      row.future_id !== data.request.future.objectId ||
      row.input_hash !== hash(data.request) ||
      hash(data.source) !== hash(source) ||
      hash(data.controls) !== hash(source.controls) ||
      hash(acceptanceEventSource(event)) !== hash(source) ||
      supportRecordHash(event) !== data.shapes.event ||
      Date.parse(data.registeredAt) > now.getTime() ||
      Date.parse(data.registeredAt) < Date.parse(source.validUntil) ||
      Date.parse(data.validUntil) <= now.getTime() ||
      Date.parse(data.validUntil) - Date.parse(data.registeredAt) > 30000
    )
      return null;
    const records: MemoryRecord[] = [];
    for (const reference of [data.request.input.target, data.request.future]) {
      const current = (
        await tx.query<{
          id: string;
          scope: string;
          revision: number;
          payload: MemoryRecord["payload"];
          source_refs: MemoryRecord["sourceRefs"];
          source_evidence: MemoryRecord["sourceEvidence"];
          derived_from: MemoryRecord["derivedFrom"];
          commit_sequence: number;
          superseded: boolean;
        }>(
          `SELECT id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND revision=$3 AND scope=$4`,
          [ownerId, reference.objectId, reference.revision, scope],
        )
      ).rows[0];
      if (!current || current.superseded) return null;
      records.push({
        id: current.id,
        scope: current.scope,
        revision: current.revision,
        payload: current.payload,
        sourceRefs: current.source_refs,
        ...(current.source_evidence?.length
          ? { sourceEvidence: current.source_evidence }
          : {}),
        derivedFrom: current.derived_from,
        commitSequence: current.commit_sequence,
        superseded: current.superseded,
        dependenciesValid: false,
      });
    }
    if (
      supportRecordHash(records[0]) !== data.shapes.original ||
      supportRecordHash(records[1]) !== data.shapes.future ||
      !exactAcceptedObligation(records[1], records[0], event)
    )
      return null;
    const ledger = (
      await tx.query<{
        source_id: string;
        source_digest: string;
        future_id: string;
        evidence_id: string;
      }>(
        "SELECT source_id,source_digest,future_id,evidence_id FROM pcl_handover_consumptions WHERE owner_id=$1 AND dataset_id=" +
          activeDatasetSql +
          " AND source_id=$2",
        [ownerId, source.sourceId],
      )
    ).rows;
    if (
      ledger.length !== 1 ||
      ledger[0].source_digest !== source.payloadDigest ||
      ledger[0].future_id !== row.future_id ||
      ledger[0].evidence_id !== event.id ||
      hash(data.request.input.target) !== hash(source.target) ||
      hash(data.request.input.member) !== hash(source.member) ||
      data.event.revision !== event.revision
    )
      return null;
    const dataset = (
      await tx.query<{ active_dataset_id: string }>(
        "SELECT active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1",
        [ownerId],
      )
    ).rows[0].active_dataset_id;
    if (
      hash(
        await acceptedRelationship(
          tx,
          ownerId,
          dataset,
          source.target,
          source.member,
          source.effectiveAt,
        ),
      ) !== hash(data.request.future)
    )
      return null;
    const events = (
      await tx.query<{ object_id: string }>(
        `SELECT DISTINCT object_id FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND snapshot->'sourceEvidence' @> $2::jsonb ORDER BY object_id LIMIT 2`,
        [
          ownerId,
          JSON.stringify([
            {
              kind: "business_source",
              target: source.target,
              member: source.member,
              effectiveAt: source.effectiveAt,
            },
          ]),
        ],
      )
    ).rows;
    if (events.length !== 1 || events[0].object_id !== event.id) return null;
    for (const record of [records[0], records[1], event]) {
      const snapshot = (
        await tx.query<{ snapshot: MemoryRecord }>(
          `SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND object_id=$2 AND revision=$3`,
          [ownerId, record.id, record.revision],
        )
      ).rows[0]?.snapshot;
      if (
        !snapshot ||
        supportRecordHash(snapshot) !== supportRecordHash(record)
      )
        return null;
    }
    const { businessAuthoritySchema, businessLifecycleSchema } =
      await import("./handover-business-controls");
    for (const plane of ["authority", "lifecycle"] as const) {
      const c = data.controls[plane],
        control = (
          await tx.query<{ checked_at: Date | string; snapshot: unknown }>(
            "SELECT checked_at,snapshot FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
            [ownerId, source.issuerId, plane, c.key],
          )
        ).rows[0];
      if (
        !control ||
        new Date(control.checked_at).getTime() > now.getTime() ||
        now.getTime() - new Date(control.checked_at).getTime() > 30000 ||
        Date.parse(data.registeredAt) - new Date(control.checked_at).getTime() >
          10000
      )
        return null;
      if (plane === "authority") {
        const parsed = businessAuthoritySchema.parse(control.snapshot);
        if (
          hash(parsed) !== c.digest ||
          parsed.revision !== c.version ||
          parsed.revoked ||
          Date.parse(parsed.validFrom) > now.getTime() ||
          Date.parse(parsed.expiresAt) < Date.parse(data.validUntil)
        )
          return null;
      } else {
        const parsed = businessLifecycleSchema.parse(control.snapshot);
        if (
          hash({ ...parsed, checkedAt: null, validUntil: null }) !== c.digest ||
          parsed.sequence !== c.version ||
          parsed.revoked ||
          Date.parse(parsed.checkedAt) > now.getTime() ||
          now.getTime() - Date.parse(parsed.checkedAt) > 30000 ||
          Date.parse(parsed.validUntil) < Date.parse(data.validUntil)
        )
          return null;
      }
    }
    const fresh = {
      ...source,
      observedAt: data.registeredAt,
      validUntil: data.validUntil,
    };
    if (!(await sourceEvidenceCurrent(tx, ownerId, scope, fresh, now)))
      return null;
    return { id: row.id, data };
  } catch {
    return null;
  }
}
export class AcceptanceSupportService {
  constructor(
    private db: Database,
    private options: {
      now?: () => Date;
      reauthorize?: (db: Database, actor: Actor) => Promise<void>;
    } = {},
  ) {}
  async get(actor: Actor, id: string) {
    requireOperation(actor, "manage");
    if (!/^support_[0-9a-f-]{36}$/.test(id))
      throw new DomainError(400, "资格标识不符合要求。", "invalid_support_id");
    await this.options.reauthorize?.(this.db, actor);
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(tx, actor.ownerId, "pcl"),
        row = (
          await tx.query<{ status: string; scope: string; data: unknown }>(
            `SELECT status,scope,data FROM pcl_acceptance_supports WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2 AND status<>'preparing'`,
            [actor.ownerId, id],
          )
        ).rows[0];
      if (!row) throw new DomainError(404, "找不到支撑资格。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      const data = acceptanceSupportDataSchema.parse(row.data);
      await this.options.reauthorize?.(tx, actor);
      let status =
        row.status !== "registered"
          ? row.status
          : data.request.input.writeEpoch !== route.writeEpoch
            ? "retired"
            : (this.options.now?.() ?? new Date()).getTime() >=
                Date.parse(data.validUntil)
              ? "expired"
              : "registered";
      if (status === "registered") {
        const { MemoryService } = await import("./memory");
        const future = await new MemoryService(tx, {
          now: this.options.now,
        }).getMemory(actor, data.request.future.objectId);
        if (
          !future.dependenciesValid ||
          future.revision !== data.request.future.revision
        )
          status = "blocked";
      }
      return {
        ...acceptanceSupportResult(status),
        supportId: id,
        registeredAt: data.registeredAt,
        validUntil: data.validUntil,
        requiresCurrentRecheck: true,
      };
    });
  }
}
