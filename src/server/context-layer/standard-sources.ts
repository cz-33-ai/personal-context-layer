import { retireQualifications } from "./handover-qualifications";
import type { assessHandoverConsumptionSemantics } from "./handover-consumption-policy";
import { randomUUID } from "node:crypto";
import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  requireOperation,
} from "./common";
import { invalidatePortableCopies } from "./portability-control";
import {
  readStandardOriginal,
  standardReplayKey,
  validateStandardSourceData,
  type StandardSourceData,
} from "./standard-source-record";
import type { StandardOriginalMaterial } from "./handover-release-standard";
type StandardAdmission = {
  policyVersion: "handover-standard-admission-1";
  purpose: "source_material_only";
  permission: "none";
  canApply: false;
  status: string;
  reason?: string;
  sourceId?: string;
  acceptedAt?: string;
  validUntil?: string;
  review?: ReturnType<typeof assessHandoverConsumptionSemantics>;
};
export const standardSourceResult = (
  status: string,
  reason?: string,
): StandardAdmission => ({
  policyVersion: "handover-standard-admission-1" as const,
  purpose: "source_material_only" as const,
  permission: "none" as const,
  canApply: false as const,
  status,
  ...(reason ? { reason } : {}),
});
/** Caller holds final owner lock, authenticated current controls and exact Context. */
export async function storeVerifiedStandard(
  tx: Database,
  actor: Actor,
  datasetId: string,
  material: StandardOriginalMaterial,
  control: StandardSourceData["control"],
  limit: number,
  now: Date,
) {
  const read = readStandardOriginal(material, now),
    s = read.standard,
    key = standardReplayKey(s.issuerId, control.key, s.revision),
    bindingHash = hash({ datasetId, query: read.query, control });
  const prior = (
    await tx.query<{
      dataset_id: string;
      source_id: string;
      status: string;
      digest: string;
      binding_hash: string;
      expires_at: Date | string;
    }>(
      "SELECT * FROM pcl_handover_standard_replays WHERE owner_id=$1 AND standard_key=$2 FOR UPDATE",
      [actor.ownerId, key],
    )
  ).rows[0];
  if (prior) {
    if (
      prior.dataset_id === datasetId &&
      prior.status === "stored" &&
      prior.digest === control.digest &&
      prior.binding_hash === bindingHash &&
      new Date(prior.expires_at).getTime() > now.getTime()
    ) {
      const row = (
        await tx.query<{ status: string; data: unknown }>(
          "SELECT status,data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [actor.ownerId, datasetId, prior.source_id],
        )
      ).rows[0];
      if (row?.status === "stored") {
        const data = validateStandardSourceData(row.data);
        if (
          data.control.digest === control.digest &&
          hash(data.control) === hash(control) &&
          Date.parse(data.validUntil) > now.getTime()
        )
          return {
            ...standardSourceResult("already_stored"),
            sourceId: prior.source_id,
            acceptedAt: data.acceptedAt,
            validUntil: data.validUntil,
          };
      }
    }
    await tx.query(
      "UPDATE pcl_handover_standard_replays SET status='retired' WHERE owner_id=$1 AND standard_key=$2 AND status='stored'",
      [actor.ownerId, key],
    );
    await tx.query(
      "UPDATE pcl_handover_standard_sources SET status='retired' WHERE owner_id=$1 AND id=$2 AND status='stored'",
      [actor.ownerId, prior.source_id],
    );
    await invalidatePortableCopies(tx, actor.ownerId);
    return standardSourceResult("blocked", "standard_replay");
  }
  const count = (
    await tx.query<{ floors: string | number; sources: string | number }>(
      "SELECT (SELECT count(*) FROM pcl_handover_standard_replays WHERE owner_id=$1) AS floors,(SELECT count(*) FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=$2) AS sources",
      [actor.ownerId, datasetId],
    )
  ).rows[0];
  if (Number(count.floors) >= 4096 || Number(count.sources) >= 128)
    return standardSourceResult("blocked", "standard_source_limit");
  const acceptedAt = now.toISOString(),
    validUntil = new Date(
      Math.min(limit, Date.parse(s.validUntil), Date.parse(s.expiresAt)),
    ).toISOString();
  const data: StandardSourceData = {
    policyVersion: "handover-standard-source-1",
    qualification: "snapshot_description_only",
    ...material,
    originalDigest: read.originalDigest,
    payloadDigest: read.payloadDigest,
    control,
    acceptedAt,
    validUntil,
  };
  validateStandardSourceData(data);
  const id = "stdsource_" + randomUUID();
  await tx.query(
    "INSERT INTO pcl_handover_standard_sources(owner_id,dataset_id,id,scope,issuer_id,standard_key,status,data) VALUES($1,$2,$3,$4,$5,$6,'stored',$7::jsonb)",
    [
      actor.ownerId,
      datasetId,
      id,
      s.scope,
      s.issuerId,
      key,
      JSON.stringify(data),
    ],
  );
  await tx.query(
    "INSERT INTO pcl_handover_standard_replays(owner_id,standard_key,digest,binding_hash,dataset_id,source_id,status,expires_at) VALUES($1,$2,$3,$4,$5,$6,'stored',$7)",
    [
      actor.ownerId,
      key,
      control.digest,
      bindingHash,
      datasetId,
      id,
      validUntil,
    ],
  );
  await invalidatePortableCopies(tx, actor.ownerId);
  return {
    ...standardSourceResult("stored"),
    sourceId: id,
    acceptedAt,
    validUntil,
  };
}
export async function retireStandardSources(
  tx: Database,
  ownerId: string,
  selector: { scope?: string; issuerId?: string; controlKey?: string },
) {
  const rows = (
    await tx.query<{ id: string }>(
      `UPDATE pcl_handover_standard_sources SET status='retired' WHERE owner_id=$1 AND status='stored'
 AND ($2::text IS NULL OR (scope=$2 AND dataset_id=${activeDatasetSql})) AND ($3::text IS NULL OR issuer_id=$3) AND ($4::text IS NULL OR data->'control'->>'key'=$4) RETURNING id`,
      [
        ownerId,
        selector.scope ?? null,
        selector.issuerId ?? null,
        selector.controlKey ?? null,
      ],
    )
  ).rows;
  if (rows.length) {
    await tx.query(
      "UPDATE pcl_handover_standard_replays SET status='retired' WHERE owner_id=$1 AND source_id=ANY($2::text[]) AND status='stored'",
      [ownerId, rows.map((r) => r.id)],
    );
    await invalidatePortableCopies(tx, ownerId);
  }
}
export class StandardSourceService {
  constructor(
    private db: Database,
    private options: {
      reauthorize?: (db: Database, actor: Actor) => Promise<void>;
    } = {},
  ) {}
  private validate(id: string) {
    if (!/^stdsource_[0-9a-f-]{36}$/.test(id))
      throw new DomainError(
        400,
        "标准来源标识不符合要求。",
        "invalid_standard_source_id",
      );
  }
  async get(actor: Actor, id: string) {
    requireOperation(actor, "manage");
    this.validate(id);
    await this.options.reauthorize?.(this.db, actor);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl");
      const row = (
        await tx.query<{ scope: string; status: string; data: unknown }>(
          `SELECT scope,status,data FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!row) throw new DomainError(404, "找不到标准来源。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      const data = validateStandardSourceData(row.data);
      await this.options.reauthorize?.(tx, actor);
      return {
        ...standardSourceResult(row.status),
        sourceId: id,
        requiresCurrentVerification: true as const,
        validUntil: data.validUntil,
        original: new Uint8Array(Buffer.from(data.originalBase64, "base64")),
      };
    });
  }
  async delete(actor: Actor, id: string, writeEpoch: number) {
    requireOperation(actor, "manage");
    this.validate(id);
    if (
      !Number.isSafeInteger(writeEpoch) ||
      writeEpoch < 1 ||
      writeEpoch > 2147483646
    )
      throw new DomainError(400, "版本不符合要求。", "invalid_write_epoch");
    await this.options.reauthorize?.(this.db, actor);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl", writeEpoch);
      const row = (
        await tx.query<{ scope: string }>(
          `SELECT scope FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!row) throw new DomainError(404, "找不到标准来源。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      await retireQualifications(tx, actor.ownerId, { sourceId: id });
      await tx.query(
        "UPDATE pcl_handover_standard_replays SET status='deleted' WHERE owner_id=$1 AND source_id=$2",
        [actor.ownerId, id],
      );
      await tx.query(
        `DELETE FROM pcl_handover_standard_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
        [actor.ownerId, id],
      );
      await tx.query(
        `INSERT INTO pcl_tombstones(dataset_id,owner_id,entity_kind,entity_id) VALUES(${activeDatasetSql},$1,'standard_source',$2) ON CONFLICT DO NOTHING`,
        [actor.ownerId, id],
      );
      await invalidatePortableCopies(tx, actor.ownerId);
      await this.options.reauthorize?.(tx, actor);
      return standardSourceResult("deleted");
    });
  }
}
