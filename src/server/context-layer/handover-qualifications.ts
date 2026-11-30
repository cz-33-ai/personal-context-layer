import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  requireOperation,
} from "./common";
import { inspectHandoverSchema } from "./future-handover";
import {
  consumptionEffectSchema,
  type assessHandoverConsumptionSemantics,
} from "./handover-consumption-policy";
export const qualifyHandoverSchema = z
  .strictObject({
    input: inspectHandoverSchema,
    effects: z
      .array(consumptionEffectSchema)
      .min(1)
      .max(2)
      .refine((v) => new Set(v).size === v.length),
    standardSourceId: z
      .string()
      .regex(/^stdsource_[0-9a-f-]{36}$/)
      .nullable(),
    idempotencyKey: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[\w:.-]+$/),
  })
  .refine((v) =>
    v.effects.includes("release_original_obligation")
      ? v.standardSourceId !== null
      : v.standardSourceId === null,
  );
export type QualifyHandover = z.infer<typeof qualifyHandoverSchema>;
const digest = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true });
const control = z.strictObject({
  key: digest,
  anchor: digest,
  version: z.number().int().positive().max(2147483647),
  digest,
});
export const qualificationDataSchema = z.strictObject({
  policyVersion: z.literal("handover-current-qualification-1"),
  purpose: z.literal("authenticated_consumer_input_only"),
  request: qualifyHandoverSchema,
  sourceId: z.string().regex(/^bizsource_[0-9a-f-]{36}$/),
  issuerId: z.string().min(1).max(160),
  originalDigest: digest,
  payloadDigest: digest,
  standard: z
    .strictObject({
      sourceId: z.string().regex(/^stdsource_[0-9a-f-]{36}$/),
      originalDigest: digest,
      payloadDigest: digest,
      control,
    })
    .nullable(),
  controls: z.strictObject({ authority: control, lifecycle: control }),
  previewToken: z.string().min(1).max(160),
  registeredAt: time,
  validUntil: time,
});
export type QualificationData = z.infer<typeof qualificationDataSchema>;
type Registration = {
  status: string;
  qualificationId?: string;
  registeredAt?: string;
  validUntil?: string;
  reason?: string;
  sourceId?: string;
  review?: ReturnType<typeof assessHandoverConsumptionSemantics>;
  policyVersion: "handover-current-qualification-1";
  purpose: "authenticated_consumer_input_only";
  permission: "none";
  canApply: false;
  atomicCommitImplemented: false;
};
export const qualificationResult = (
  status: string,
  reason?: string,
): Registration => ({
  policyVersion: "handover-current-qualification-1",
  purpose: "authenticated_consumer_input_only",
  status,
  permission: "none",
  canApply: false,
  atomicCommitImplemented: false,
  ...(reason ? { reason } : {}),
});
/** Current authenticated metadata only, never Memory truth or a reusable write permit. */
export async function registerQualification(
  tx: Database,
  actor: Actor,
  datasetId: string,
  data: QualificationData,
  now: Date,
) {
  data = qualificationDataSchema.parse(data);
  const at = now.getTime();
  if (
    Date.parse(data.validUntil) <= at ||
    Date.parse(data.validUntil) - Date.parse(data.registeredAt) > 10000
  )
    throw new DomainError(409, "当前核验期限已结束。", "qualification_expired");
  const inputHash = hash({ sourceId: data.sourceId, request: data.request });
  const prior = (
    await tx.query<{
      id: string;
      dataset_id: string;
      input_hash: string;
      status: string;
      data: QualificationData;
    }>(
      "SELECT id,dataset_id,input_hash,status,data FROM pcl_handover_qualifications WHERE owner_id=$1 AND command_key=$2 FOR UPDATE",
      [actor.ownerId, data.request.idempotencyKey],
    )
  ).rows[0];
  if (prior) {
    if (prior.input_hash !== inputHash || prior.dataset_id !== datasetId)
      return qualificationResult("blocked", "qualification_command_conflict");
    const original = qualificationDataSchema.parse(prior.data);
    if (prior.status !== "registered" || Date.parse(original.validUntil) <= at)
      return qualificationResult("blocked", "qualification_not_current");
    if (
      hash({ ...original, registeredAt: null, validUntil: null }) !==
      hash({ ...data, registeredAt: null, validUntil: null })
    )
      return qualificationResult("blocked", "qualification_inputs_changed");
    return {
      ...qualificationResult("already_registered"),
      qualificationId: prior.id,
      registeredAt: original.registeredAt,
      validUntil: original.validUntil,
    };
  }
  if (
    Number(
      (
        await tx.query<{ n: number | string }>(
          "SELECT ((SELECT count(*) FROM pcl_handover_qualifications WHERE owner_id=$1)+(SELECT count(*) FROM pcl_acceptance_supports WHERE owner_id=$1)+(SELECT count(*) FROM pcl_amended_acceptance_supports WHERE owner_id=$1)) AS n",
          [actor.ownerId],
        )
      ).rows[0].n,
    ) >= 1024
  )
    return qualificationResult("blocked", "qualification_limit");
  const id = "quali_" + randomUUID();
  await tx.query(
    "INSERT INTO pcl_handover_qualifications(owner_id,dataset_id,id,scope,command_key,input_hash,issuer_id,source_id,standard_source_id,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'registered',$10::jsonb)",
    [
      actor.ownerId,
      datasetId,
      id,
      data.request.input.scope,
      data.request.idempotencyKey,
      inputHash,
      data.issuerId,
      data.sourceId,
      data.standard?.sourceId ?? null,
      JSON.stringify(data),
    ],
  );
  return {
    ...qualificationResult("registered"),
    qualificationId: id,
    registeredAt: data.registeredAt,
    validUntil: data.validUntil,
  };
}
export async function retireQualifications(
  tx: Database,
  ownerId: string,
  selector: {
    scope?: string;
    issuerId?: string;
    controlKey?: string;
    sourceId?: string;
  },
) {
  await tx.query(
    `UPDATE pcl_amended_acceptance_supports SET status='retired' WHERE owner_id=$1 AND status='registered'
    AND ($2::text IS NULL OR (scope=$2 AND dataset_id=${activeDatasetSql}))
    AND ($3::text IS NULL OR data->'connection'->>'issuerId'=$3)
    AND ($4::text IS NULL OR event_id IN (SELECT id FROM pcl_objects WHERE owner_id=$1 AND (source_evidence->0->'controls'->'authority'->>'key'=$4 OR source_evidence->0->'controls'->'lifecycle'->>'key'=$4)))
    AND ($5::text IS NULL OR source_id=$5 OR source_id IN (SELECT id FROM pcl_acceptance_amendment_sources WHERE owner_id=$1 AND parent_source_id=$5))`,
    [
      ownerId,
      selector.scope ?? null,
      selector.issuerId ?? null,
      selector.controlKey ?? null,
      selector.sourceId ?? null,
    ],
  );
  await tx.query(
    `UPDATE pcl_acceptance_supports SET status='retired' WHERE owner_id=$1 AND status='registered'
    AND ($2::text IS NULL OR (scope=$2 AND dataset_id=${activeDatasetSql})) AND ($3::text IS NULL OR issuer_id=$3)
    AND ($4::text IS NULL OR data->'controls'->'authority'->>'key'=$4 OR data->'controls'->'lifecycle'->>'key'=$4)
    AND ($5::text IS NULL OR source_id=$5)`,
    [
      ownerId,
      selector.scope ?? null,
      selector.issuerId ?? null,
      selector.controlKey ?? null,
      selector.sourceId ?? null,
    ],
  );

  await tx.query(
    `UPDATE pcl_handover_qualifications SET status='retired' WHERE owner_id=$1 AND status='registered'
 AND ($2::text IS NULL OR (scope=$2 AND dataset_id=${activeDatasetSql})) AND ($3::text IS NULL OR issuer_id=$3)
 AND ($4::text IS NULL OR data->'controls'->'authority'->>'key'=$4 OR data->'controls'->'lifecycle'->>'key'=$4 OR data->'standard'->'control'->>'key'=$4)
 AND ($5::text IS NULL OR source_id=$5 OR standard_source_id=$5)`,
    [
      ownerId,
      selector.scope ?? null,
      selector.issuerId ?? null,
      selector.controlKey ?? null,
      selector.sourceId ?? null,
    ],
  );
}
export class HandoverQualificationService {
  constructor(
    private db: Database,
    private options: {
      now?: () => Date;
      reauthorize?: (db: Database, actor: Actor) => Promise<void>;
    } = {},
  ) {}
  async get(actor: Actor, id: string) {
    requireOperation(actor, "manage");
    if (!/^quali_[0-9a-f-]{36}$/.test(id))
      throw new DomainError(
        400,
        "资格标识不符合要求。",
        "invalid_qualification_id",
      );
    await this.options.reauthorize?.(this.db, actor);
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(tx, actor.ownerId, "pcl");
      const row = (
        await tx.query<{
          scope: string;
          status: string;
          data: QualificationData;
        }>(
          `SELECT scope,status,data FROM pcl_handover_qualifications WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!row) throw new DomainError(404, "找不到资格记录。", "not_found");
      await authorizeScope(tx, actor, row.scope, "manage");
      const data = qualificationDataSchema.parse(row.data);
      await this.options.reauthorize?.(tx, actor);
      const status =
        row.status !== "registered"
          ? row.status
          : data.request.input.writeEpoch !== route.writeEpoch
            ? "retired"
            : Date.parse(data.validUntil) <=
                (this.options.now?.() ?? new Date()).getTime()
              ? "expired"
              : "registered";
      return {
        ...qualificationResult(status),
        qualificationId: id,
        registeredAt: data.registeredAt,
        validUntil: data.validUntil,
        requiresConsumerVerification: true as const,
      };
    });
  }
}
