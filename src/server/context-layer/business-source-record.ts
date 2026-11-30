import { z } from "zod";
import { createHash } from "node:crypto";
import { hash } from "./common";
import {
  businessAuthoritySchema,
  businessLifecycleSchema,
  checkHandoverBusinessControlClaims,
  businessControlKey,
} from "./handover-business-controls";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
const digest = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true }),
  id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  ref = z.strictObject({
    objectId: id,
    revision: z.number().int().positive().max(2147483647),
  }),
  control = z.strictObject({
    key: digest,
    anchor: digest,
    version: z.number().int().positive().max(2147483647),
    digest,
  });
export const businessSourceDataSchema = z.strictObject({
  policyVersion: z.literal("handover-business-source-1"),
  qualification: z.literal("snapshot_description_only"),
  originalBase64: z.string().min(1).max(21848),
  originalDigest: digest,
  payloadDigest: digest,
  binding: z.strictObject({
    ownerId: id,
    scope: z.string().min(1).max(160),
    target: ref,
    termsHash: digest,
    originalResponsibleHash: digest,
    member: ref,
    effectiveAt: time,
    releaseCriterion: z.string().min(1).max(1000).nullable(),
  }),
  authority: businessAuthoritySchema,
  lifecycle: businessLifecycleSchema,
  controls: z.strictObject({ authority: control, lifecycle: control }),
  acceptedAt: time,
  validUntil: time,
});
export type BusinessSourceData = z.infer<typeof businessSourceDataSchema>;
export function businessReceiptKey(issuerId: string, receiptId: string) {
  return hash({ policy: "handover-business-replay-1", issuerId, receiptId });
}
/** Static archive integrity only. Never installs live controls or business authority. */
export function validateBusinessSourceData(input: unknown): BusinessSourceData {
  const data = businessSourceDataSchema.parse(input),
    bytes = Buffer.from(data.originalBase64, "base64");
  if (bytes.toString("base64") !== data.originalBase64)
    throw Error("invalid_business_source");
  const read = readHandoverBusinessReceipt(bytes);
  const result = checkHandoverBusinessControlClaims(
    bytes,
    data.binding,
    data.authority,
    data.lifecycle,
    new Date(data.acceptedAt),
  );
  // originalDigest uses the original bytes, not JSON text reconstructed from a parsed object.
  if (
    result.status !== "matched_control_claims" ||
    hash(read.receipt.payload) !== data.payloadDigest ||
    createHash("sha256").update(bytes).digest("hex") !== data.originalDigest ||
    Date.parse(data.validUntil) <= Date.parse(data.acceptedAt) ||
    Date.parse(data.validUntil) > Date.parse(result.validUntil!) ||
    Date.parse(data.validUntil) - Date.parse(data.acceptedAt) > 30000 ||
    data.controls.authority.version !== data.authority.revision ||
    data.controls.authority.digest !== hash(data.authority) ||
    data.controls.lifecycle.version !== data.lifecycle.sequence ||
    data.controls.lifecycle.digest !==
      hash({ ...data.lifecycle, checkedAt: null, validUntil: null }) ||
    data.controls.authority.key !== businessControlKey(data.authority) ||
    data.controls.lifecycle.key !==
      businessControlKey({ receiptId: read.receipt.payload.receiptId })
  )
    throw Error("invalid_business_source");
  return data;
}
