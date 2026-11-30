import { retireQualifications } from "./handover-qualifications";
import { retireStandardSources } from "./standard-sources";
import type { z } from "zod";
import type { Database } from "../database";
import { requireOwnerRoute } from "../owner-routing";
import { hash, activeDatasetSql } from "./common";
import { invalidatePortableCopies } from "./portability-control";
import type { authoritySchema, lifecycleSchema } from "./handover-evidence";
import type {
  CheckHandoverEvidence,
  HandoverReceiptRecordResult,
} from "../../shared/handover-evidence";
type Authority = z.infer<typeof authoritySchema>;
type Lifecycle = z.infer<typeof lifecycleSchema>;
interface Control {
  anchor_hash: string;
  version: string | number;
  content_hash: string;
  checked_at: string | Date;
  snapshot: Authority | Lifecycle;
  revoked: boolean;
  quarantined: boolean;
}
export function handoverControlKey(query: {
  keyId?: string;
  scope?: string;
  target?: unknown;
  receiptId?: string;
}) {
  return hash(
    query.keyId !== undefined
      ? { keyId: query.keyId, scope: query.scope, target: query.target }
      : { receiptId: query.receiptId },
  );
}
/** Caller holds the common owner route lock; retirement and source control update commit together. */
export async function retireHandoverControlReceipts(
  tx: Database,
  ownerId: string,
  issuerId: string,
  plane: "authority" | "lifecycle",
  key: string,
) {
  await retireQualifications(tx, ownerId, { issuerId, controlKey: key });
  await tx.query(
    `UPDATE pcl_handover_receipt_observations SET status='retired',retirement_reason='source_control_changed'
     WHERE owner_id=$1 AND issuer_id=$2 AND status='recorded' AND controls->($3::text)->>'key'=$4`,
    [ownerId, issuerId, plane, key],
  );
  if (plane === "authority")
    await retireStandardSources(tx, ownerId, { issuerId, controlKey: key });
  const retired = await tx.query<{ id: string }>(
    `UPDATE pcl_handover_business_sources SET status='retired'
     WHERE owner_id=$1 AND issuer_id=$2 AND status='stored' AND data->'controls'->($3::text)->>'key'=$4 RETURNING id`,
    [ownerId, issuerId, plane, key],
  );
  if (retired.rows.length) {
    await tx.query(
      "UPDATE pcl_handover_business_replays SET status='retired' WHERE owner_id=$1 AND source_id=ANY($2::text[]) AND status='stored'",
      [ownerId, retired.rows.map((r) => r.id)],
    );
    await invalidatePortableCopies(tx, ownerId);
  }
}
const time = (value: string | Date) => new Date(value).getTime();
/** Accepts authenticated observations only inside the verifier's final transaction. Not a Memory consumer. */
export async function recordVerifiedHandoverReceipt(
  tx: Database,
  input: CheckHandoverEvidence,
  a: Authority,
  l: Lifecycle,
  checked: HandoverReceiptRecordResult,
  now: Date,
): Promise<HandoverReceiptRecordResult> {
  const p = input.receipt.payload;
  const route = await requireOwnerRoute(tx, p.ownerId, "pcl", input.writeEpoch);
  const keys = {
    authority: handoverControlKey({
      keyId: p.keyId,
      scope: p.scope,
      target: p.target,
    }),
    lifecycle: handoverControlKey({ receiptId: p.receiptId }),
  };
  const controls: Record<string, unknown> = {};
  const reject = (
    reason: HandoverReceiptRecordResult["reason"],
  ): HandoverReceiptRecordResult => ({
    policyVersion: "handover-source-check-1",
    status: "blocked",
    permission: "none",
    canApply: false,
    reason,
  });
  for (const plane of ["authority", "lifecycle"] as const) {
    const row = (
      await tx.query<Control>(
        "SELECT anchor_hash,version,content_hash,checked_at,snapshot,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4 FOR UPDATE",
        [p.ownerId, p.issuerId, plane, keys[plane]],
      )
    ).rows[0];
    const expected =
      plane === "authority"
        ? hash(a)
        : hash({ ...l, checkedAt: null, validUntil: null });
    const expectedVersion = plane === "authority" ? a.revision : l.sequence;
    if (
      !row ||
      row.revoked ||
      row.quarantined ||
      row.content_hash !== expected ||
      Number(row.version) !== expectedVersion ||
      time(row.checked_at) > now.getTime() ||
      now.getTime() - time(row.checked_at) > 30000
    )
      return reject("control_unregistered");
    if (plane === "lifecycle") {
      const live = row.snapshot as Lifecycle;
      if (
        time(live.validUntil) <= now.getTime() ||
        time(live.checkedAt) < time(l.checkedAt) ||
        time(live.validUntil) - time(live.checkedAt) > 30000
      )
        return reject("control_unregistered");
    } else if (time((row.snapshot as Authority).expiresAt) <= now.getTime())
      return reject("control_unregistered");
    controls[plane] = {
      key: keys[plane],
      anchor: row.anchor_hash,
      version: Number(row.version),
      digest: row.content_hash,
    };
  }
  const digest = hash(p),
    binding = hash({
      datasetId: route.datasetId,
      scope: p.scope,
      target: p.target,
      member: input.member,
      termsHash: p.termsHash,
      effectiveAt: p.effectiveAt,
      controls,
    });
  const prior = (
    await tx.query<{
      digest: string;
      binding_hash: string;
      status: string;
      observed_at: string | Date;
      expires_at: string | Date;
    }>(
      "SELECT digest,binding_hash,status,observed_at,expires_at FROM pcl_handover_receipt_observations WHERE owner_id=$1 AND issuer_id=$2 AND receipt_id=$3 FOR UPDATE",
      [p.ownerId, p.issuerId, p.receiptId],
    )
  ).rows[0];
  if (prior) {
    const conflict = prior.digest !== digest || prior.binding_hash !== binding;
    if (
      prior.status === "retired" ||
      conflict ||
      time(prior.expires_at) <= now.getTime()
    ) {
      await tx.query(
        "UPDATE pcl_handover_receipt_observations SET status='retired',retirement_reason=COALESCE(retirement_reason,$4) WHERE owner_id=$1 AND issuer_id=$2 AND receipt_id=$3",
        [
          p.ownerId,
          p.issuerId,
          p.receiptId,
          conflict ? "receipt_conflict" : "observation_expired",
        ],
      );
      return {
        ...reject(conflict ? "receipt_conflict" : "receipt_retired"),
        record: {
          policyVersion: "handover-receipt-observation-1",
          purpose: "authentication_observation_only",
          issuerId: p.issuerId,
          receiptId: p.receiptId,
          status: "retired",
          observedAt: new Date(prior.observed_at).toISOString(),
          expiresAt: new Date(prior.expires_at).toISOString(),
        },
      };
    }
    return {
      ...checked,
      record: {
        policyVersion: "handover-receipt-observation-1",
        purpose: "authentication_observation_only",
        issuerId: p.issuerId,
        receiptId: p.receiptId,
        status: "already_recorded",
        observedAt: new Date(prior.observed_at).toISOString(),
        expiresAt: new Date(prior.expires_at).toISOString(),
      },
    };
  }
  const count = Number(
    (
      await tx.query<{ n: number | string }>(
        "SELECT count(*) AS n FROM pcl_handover_receipt_observations WHERE owner_id=$1",
        [p.ownerId],
      )
    ).rows[0].n,
  );
  if (count >= 4096) return reject("receipt_limit");
  const proof = {
    policyVersion: "handover-receipt-observation-1",
    digest,
    signature: input.receipt.signature,
    publicKey: a.publicKey,
    target: p.target,
    member: input.member,
    termsHash: p.termsHash,
    effectiveAt: p.effectiveAt,
    checks: checked.checks,
  };
  await tx.query(
    `INSERT INTO pcl_handover_receipt_observations(owner_id,issuer_id,receipt_id,digest,binding_hash,dataset_id,scope,target_id,member_id,controls,proof,observed_at,expires_at,status)
    VALUES($1,$2,$3,$4,$5,${activeDatasetSql},$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,'recorded')`,
    [
      p.ownerId,
      p.issuerId,
      p.receiptId,
      digest,
      binding,
      p.scope,
      p.target.objectId,
      input.member.objectId,
      JSON.stringify(controls),
      JSON.stringify(proof),
      now.toISOString(),
      checked.validUntil,
    ],
  );
  return {
    ...checked,
    record: {
      policyVersion: "handover-receipt-observation-1",
      purpose: "authentication_observation_only",
      issuerId: p.issuerId,
      receiptId: p.receiptId,
      status: "recorded",
      observedAt: now.toISOString(),
      expiresAt: checked.validUntil!,
    },
  };
}
