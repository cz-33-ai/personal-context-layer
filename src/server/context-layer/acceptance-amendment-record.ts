import { z } from "zod";
import { DomainError } from "../core";
import {
  readAcceptanceAmendmentMaterial,
  acceptanceAmendmentPayloadSchema,
  prepareAcceptanceAmendmentMaterial,
  acceptanceAmendmentDigest as digest,
  type AcceptanceAmendmentContext,
  type AcceptanceAmendmentPayload,
  type AmendmentVerificationKeys,
} from "./acceptance-amendment-material";
import {
  amendmentControlQuery,
  amendmentControlContent,
  amendmentControlVersion,
  readAmendmentControlEnvelope,
  verifyAmendmentControl,
} from "./acceptance-amendment-controls";
import { loadAmendmentSourceConnections } from "./acceptance-amendment-source";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";

const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const time = z.iso.datetime({ offset: true }).max(40);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const reference = z.strictObject({
  objectId: id,
  revision: z.number().int().positive().max(2147483647),
});
const proof = z.string().min(1).max(87384);
const recordSchema = z.strictObject({
  policyVersion: z.literal("acceptance-amendment-source-1"),
  qualification: z.literal("snapshot_description_only"),
  originalBase64: z.string().min(1).max(349528),
  originalDigest: hash,
  payloadDigest: hash,
  connection: z.strictObject({
    connectionId: id,
    issuerId: id,
    baseUrl: z.string().min(1).max(2048),
    controlPublicKey: z.string().min(40).max(2048),
  }),
  rounds: z
    .array(z.strictObject({ authority: proof, lifecycle: proof }))
    .length(2),
  startedAt: time,
  verifiedAt: time,
  validUntil: time,
  historicalContext: z.strictObject({
    scope: z.string().min(1).max(160),
    queryComplete: z.literal(true),
    selectedRefs: z.array(reference).max(1000),
    asOf: time,
    expiresAt: time,
  }),
});
export type AcceptanceAmendmentRecord = z.infer<typeof recordSchema>;
const invalid = (): never => {
  throw new DomainError(
    400,
    "修订原文记录或准确历史闭包不完整。",
    "acceptance_amendment_record_invalid",
  );
};
function bytes(value: string, max: number) {
  const raw = Buffer.from(value, "base64");
  if (!raw.length || raw.length > max || raw.toString("base64") !== value)
    invalid();
  return raw;
}
function bounded(value: unknown) {
  const encoded = JSON.stringify(value);
  if (!encoded || Buffer.byteLength(encoded, "utf8") > 1048576) invalid();
  const copy: unknown = JSON.parse(encoded);
  const depth = (v: unknown, at = 0): void => {
    if (at > 32) invalid();
    if (v && typeof v === "object")
      for (const child of Object.values(v)) depth(child, at + 1);
  };
  depth(copy);
  return copy;
}
/** A negative/replay locator only, independent of issuer, dataset and replacement material. */
export function acceptanceAmendmentHistoryKey(
  payload: AcceptanceAmendmentPayload,
) {
  const p = acceptanceAmendmentPayloadSchema.parse(payload);
  if (
    p.successor.objectId !== p.future.objectId ||
    p.future.revision !== 1 ||
    p.successor.revision !== 2
  )
    invalid();
  return digest({
    policyVersion: "acceptance-amendment-material-history-1",
    scope: p.scope,
    futureId: p.future.objectId,
    successorRevision: p.successor.revision,
  });
}
/** Static historical integrity only. The caller must reconstruct the exact history binding independently. */
export function validateAcceptanceAmendmentRecord(
  value: unknown,
  binding: AcceptanceAmendmentContext,
) {
  try {
    const data = recordSchema.parse(bounded(value)),
      raw = bytes(data.originalBase64, 262144),
      receipt = readAcceptanceAmendmentMaterial(raw),
      query = amendmentControlQuery(receipt.payload),
      started = Date.parse(data.startedAt),
      verified = Date.parse(data.verifiedAt);
    const boundary = Object.fromEntries(
      Object.keys(recordSchema.shape.historicalContext.shape).map((key) => [
        key,
        (binding.context as unknown as Record<string, unknown>)[key],
      ]),
    );
    if (
      verified < started ||
      verified - started >= 10000 ||
      digest(data.historicalContext) !== digest(boundary)
    )
      invalid();
    const [connection] = loadAmendmentSourceConnections({
      CONTEXT_LAYER_ACCEPTANCE_AMENDMENT_SOURCES: JSON.stringify([
        {
          ...data.connection,
          tokenEnv: "PCL_AMENDMENT_TOKEN_ARCHIVE",
          ownerIds: [binding.ownerId],
        },
      ]),
    });
    if (!connection || connection.issuerId !== query.issuerId) invalid();
    const challenges = new Set<string>();
    const rounds = data.rounds.map((round) => {
      const snapshots = (["authority", "lifecycle"] as const).map((plane) => {
        const root = bytes(round[plane], 65536),
          envelope = readAmendmentControlEnvelope(root);
        if (challenges.has(envelope.payload.challenge)) invalid();
        challenges.add(envelope.payload.challenge);
        return verifyAmendmentControl(
          root,
          {
            connectionId: connection.connectionId,
            issuerId: connection.issuerId,
            plane,
            query,
            challenge: envelope.payload.challenge,
          },
          connection.controlPublicKey,
          new Date(verified),
        ).snapshot;
      });
      const [authority, lifecycle] = snapshots;
      if (!("bindings" in authority)) return invalid();
      if ("bindings" in lifecycle || authority.revoked || lifecycle.revoked)
        return invalid();
      const keys: AmendmentVerificationKeys = {
        policyVersion: "acceptance-amendment-verification-keys-1",
        issuerId: query.issuerId,
        keyId: query.keyId,
        publicKey: authority.publicKey,
        parties: [
          ...new Map(
            authority.bindings.map((b) => [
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
      const material = prepareAcceptanceAmendmentMaterial(
        raw,
        binding,
        keys,
        new Date(verified),
      );
      if (
        material.originalDigest !== data.originalDigest ||
        material.payloadDigest !== data.payloadDigest
      )
        invalid();
      return { authority, lifecycle };
    });
    for (const plane of ["authority", "lifecycle"] as const) {
      const first = rounds[0][plane],
        second = rounds[1][plane];
      if (
        amendmentControlContent(first) !== amendmentControlContent(second) ||
        amendmentControlVersion(first) !== amendmentControlVersion(second) ||
        Date.parse(second.checkedAt) < Date.parse(first.checkedAt) ||
        Date.parse(second.validUntil) < Date.parse(first.validUntil)
      )
        invalid();
    }
    const original = readHandoverBusinessReceipt(
      bytes(binding.original.comparison.originalBase64, 16384),
    ).receipt.payload;
    const until = Math.min(
      started + 10000,
      Date.parse(data.historicalContext.expiresAt),
      Date.parse(original.expiresAt),
      Date.parse(receipt.payload.expiresAt),
      Date.parse(rounds[0].authority.validUntil),
      Date.parse(rounds[0].lifecycle.validUntil),
    );
    if (verified >= until || Date.parse(data.validUntil) !== until) invalid();
    return {
      data,
      historyKey: acceptanceAmendmentHistoryKey(receipt.payload),
      purpose: "historical_amendment_record_integrity_only" as const,
      permission: "none" as const,
      canApply: false as const,
      sourceAuthentication: "not_checked" as const,
      currentDependencies: "not_checked" as const,
      qualificationRegistered: false as const,
      materialStored: false as const,
      restoreTrust: "pending" as const,
    };
  } catch {
    return invalid();
  }
}
