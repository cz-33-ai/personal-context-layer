import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { MemoryRecord } from "../../shared/context-layer";
import type {
  FutureHandoverReview,
  InspectFutureHandover,
} from "../../shared/future-handover";
import type {
  StandardEffect,
  StandardEffectPreview,
  StandardEffectMaterialList,
} from "../../shared/standard-effect-preview";
import type { BusinessSourceData } from "./business-source-record";
import type { StandardSourceData } from "./standard-source-record";
import type { StandardEvidenceReference } from "./standard-evidence-schema";
import type { ReleaseEvidenceReference } from "./release-evidence-schema";
import type { Database } from "../database";
import { DomainError } from "../core";
import { hash, activeDatasetSql } from "./common";
import { inspectHandoverSchema } from "./future-handover";
import {
  validateBusinessSourceData,
  businessReceiptKey,
} from "./business-source-record";
import {
  readHandoverBusinessReceipt,
  handoverOriginalResponsibleHash,
} from "./handover-business-evidence";
import { handoverTermsHash } from "./handover-evidence";
import { MemoryService } from "./memory";
export const previewStandardEffectSchema = z.strictObject({
  input: inspectHandoverSchema,
  effect: z.enum([
    "declare_original_release_standard",
    "release_original_obligation",
  ]),
  standardSourceId: z.string().regex(/^stdsource_[0-9a-f-]{36}$/),
});
export type PreviewStandardEffect = z.infer<typeof previewStandardEffectSchema>;
type ServerPreview = StandardEffectPreview & {
  review?: ReturnType<
    typeof import("./handover-consumption-policy").assessHandoverConsumptionSemantics
  >;
};
export const standardEffectPreviewResult = (
  status: string,
  reason?: string,
): ServerPreview => ({
  policyVersion: "standard-effect-preview-1",
  purpose: "standard_effect_review_only",
  status,
  permission: "none",
  canApply: false,
  atomicCommitImplemented: false,
  independentBusinessFactVerification: false,
  ...(reason ? { reason } : {}),
});
export function boundedStandardEffectResponse<T>(response: T): T {
  if (Buffer.byteLength(JSON.stringify(response), "utf8") > 262144)
    throw new DomainError(
      409,
      "完整原文对照超过容量，请缩小当前依据范围。",
      "standard_effect_preview_limit",
    );
  return response;
}
export function standardEffectMaterialList<T>(
  input: InspectFutureHandover,
  materials: T[],
): StandardEffectMaterialList<T> {
  return boundedStandardEffectResponse({
    policyVersion: "standard-effect-material-list-1",
    purpose: "material_selection_only",
    permission: "none",
    canApply: false,
    input,
    materials,
    complete: true,
  });
}
/** Archive selection integrity only. No current source authentication or reusable permit. */
export function selectedBusinessMaterial(
  row: { scope: string; issuer_id: string; receipt_key: string; data: unknown },
  actor: Actor,
  frame: InspectFutureHandover,
  target: MemoryRecord,
) {
  const data = validateBusinessSourceData(row.data),
    p = readHandoverBusinessReceipt(Buffer.from(data.originalBase64, "base64"))
      .receipt.payload;
  if (
    target.payload.kind !== "future_item" ||
    !target.payload.terms?.handoverBasis
  )
    throw new DomainError(
      409,
      "当前原事项尚不完整。",
      "standard_effect_material_mismatch",
    );
  const t = target.payload.terms;
  if (
    row.scope !== frame.scope ||
    row.issuer_id !== p.issuerId ||
    row.receipt_key !== businessReceiptKey(p.issuerId, p.receiptId) ||
    p.ownerId !== actor.ownerId ||
    p.scope !== frame.scope ||
    hash(p.target) !== hash(frame.target) ||
    hash(p.member) !== hash(frame.member) ||
    p.termsHash !== handoverTermsHash(t) ||
    p.originalResponsibleHash !==
      handoverOriginalResponsibleHash(t.responsible) ||
    p.effectiveAt !== t.handoverBasis!.effectiveAt ||
    data.binding.releaseCriterion !== t.handoverBasis!.releaseCondition
  )
    throw new DomainError(
      409,
      "原材料与准确当前事项不一致，请重新核对。",
      "standard_effect_material_mismatch",
    );
  return { data, p };
}
export async function buildStandardEffectPreview(
  tx: Database,
  actor: Actor,
  request: PreviewStandardEffect,
  review: FutureHandoverReview,
  sourceId: string,
  business: BusinessSourceData,
  standard: StandardSourceData,
  reference: StandardEvidenceReference,
  until: number,
  release?: ReleaseEvidenceReference,
): Promise<ServerPreview> {
  if (review.target.payload.kind !== "future_item")
    throw Error("invalid_preview_target");
  const responsible = review.target.payload.terms?.responsible.entity,
    originalResponsible = responsible
      ? await new MemoryService(tx).getMemory(actor, responsible.objectId)
      : null;
  if (
    originalResponsible &&
    (originalResponsible.scope !== request.input.scope ||
      originalResponsible.revision !== responsible!.revision ||
      !originalResponsible.dependenciesValid ||
      originalResponsible.superseded)
  )
    throw new DomainError(
      409,
      "原责任依据已变化。",
      "standard_effect_preview_changed",
    );
  const effect: StandardEffect = request.effect;
  if (
    review.sources.length > 16 ||
    review.sources.reduce((n, q) => n + q.quote.length, 0) > 32000
  )
    throw new DomainError(
      409,
      "完整来源引文超过容量。",
      "standard_effect_preview_limit",
    );
  return boundedStandardEffectResponse({
    ...standardEffectPreviewResult("reviewed"),
    validUntil: new Date(until).toISOString(),
    preview: {
      input: request.input,
      effect,
      target: review.target,
      member: review.member,
      originalResponsible,
      sources: review.sources,
      business: {
        sourceId,
        originalBase64: business.originalBase64,
        originalDigest: business.originalDigest,
        payloadDigest: business.payloadDigest,
      },
      standard: {
        sourceId: reference.sourceId,
        originalBase64: standard.originalBase64,
        originalDigest: standard.originalDigest,
        payloadDigest: standard.payloadDigest,
        anchor: reference.control.anchor,
        rootDescriptor: standard.source,
      },
      claims: {
        effectiveAt: reference.effectiveAt,
        declaredAt: reference.declaredAt,
        declarerPrincipalId: reference.declarerPrincipalId,
        releasePrincipalId: reference.releasePrincipalId,
        satisfiedAt: release?.satisfiedAt ?? null,
        conditionAnchors: release?.conditionAnchors ?? [],
      },
      proposed: {
        originalObligation:
          effect === "release_original_obligation" ? "released" : "retained",
        independentNewObligations: "unchanged",
        completion: "not_asserted",
      },
    },
  });
}

/** Final exact historical body and owner replay floor, without extending original admission. */
export async function selectedBusinessStillPresent(
  tx: Database,
  actor: Actor,
  frame: InspectFutureHandover,
  target: MemoryRecord,
  sourceId: string,
  expected: BusinessSourceData,
) {
  const row = (
    await tx.query<{
      scope: string;
      issuer_id: string;
      receipt_key: string;
      dataset_id: string;
      data: unknown;
    }>(
      `SELECT scope,issuer_id,receipt_key,dataset_id,data FROM pcl_handover_business_sources WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
      [actor.ownerId, sourceId],
    )
  ).rows[0];
  if (!row || hash(row.data) !== hash(expected)) return false;
  const { data, p } = selectedBusinessMaterial(row, actor, frame, target);
  const floor = (
    await tx.query<{
      status: string;
      source_id: string;
      digest: string;
      binding_hash: string;
    }>(
      `SELECT status,source_id,digest,binding_hash FROM pcl_handover_business_replays WHERE owner_id=$1 AND receipt_key=$2 AND dataset_id=${activeDatasetSql}`,
      [actor.ownerId, businessReceiptKey(p.issuerId, p.receiptId)],
    )
  ).rows[0];
  return (
    !!floor &&
    floor.status !== "deleted" &&
    floor.source_id === sourceId &&
    floor.digest === data.payloadDigest &&
    floor.binding_hash ===
      hash({
        datasetId: row.dataset_id,
        binding: data.binding,
        controls: data.controls,
      })
  );
}
