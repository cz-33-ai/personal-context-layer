import { createHash, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { hash } from "./common";
import {
  standardEnvelopeSchema,
  releaseStandardSigningBytes,
} from "./handover-source";
import {
  releaseStandardQuerySchema,
  releaseStandardSchema,
  releaseStandardControlKey,
  releaseStandardContentHash,
  type StandardOriginalMaterial,
} from "./handover-release-standard";
import { handoverReleaseCriterionHash } from "./handover-business-evidence";
const digest = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true });
const sourceSchema = z.strictObject({
  connectionId: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  issuerId: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  baseUrl: z.string().url().max(2000),
  controlPublicKey: z
    .string()
    .min(40)
    .max(2048)
    .regex(
      /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/,
    ),
});
export const standardSourceDataSchema = z.strictObject({
  policyVersion: z.literal("handover-standard-source-1"),
  qualification: z.literal("snapshot_description_only"),
  originalBase64: z.string().min(1).max(87384),
  originalDigest: digest,
  payloadDigest: digest,
  source: sourceSchema,
  control: z.strictObject({
    key: digest,
    anchor: digest,
    version: z.number().int().positive().max(2147483647),
    digest,
  }),
  acceptedAt: time,
  validUntil: time,
});
export type StandardSourceData = z.infer<typeof standardSourceDataSchema>;
export function standardReplayKey(
  issuerId: string,
  key: string,
  revision: number,
) {
  return hash({
    policy: "handover-standard-replay-1",
    issuerId,
    key,
    revision,
  });
}
/** Root descriptor permits historical verification only; it never installs trust. */
export function readStandardOriginal(
  input: StandardOriginalMaterial,
  now: Date,
) {
  const source = sourceSchema.parse(input.source),
    bytes = Buffer.from(input.originalBase64, "base64"),
    at = now.getTime();
  if (
    bytes.length < 1 ||
    bytes.length > 65536 ||
    bytes.toString("base64") !== input.originalBase64 ||
    !Number.isFinite(at)
  )
    throw Error("invalid_standard_source");
  const url = new URL(source.baseUrl),
    key = createPublicKey(source.controlPublicKey);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/") ||
    key.asymmetricKeyType !== "ed25519"
  )
    throw Error("invalid_standard_source");
  const envelope = standardEnvelopeSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    ),
    p = envelope.payload;
  const query = releaseStandardQuerySchema.parse(p.query),
    standard = releaseStandardSchema.parse(p.data),
    signature = Buffer.from(envelope.signature, "base64url");
  if (
    p.plane !== "authority" ||
    p.connectionId !== source.connectionId ||
    p.issuerId !== source.issuerId ||
    query.issuerId !== source.issuerId ||
    signature.length !== 64 ||
    signature.toString("base64url") !== envelope.signature ||
    !verify(null, releaseStandardSigningBytes(p), key, signature) ||
    Date.parse(p.issuedAt) > at ||
    Date.parse(p.expiresAt) <= at ||
    Date.parse(p.expiresAt) <= Date.parse(p.issuedAt) ||
    Date.parse(p.expiresAt) - Date.parse(p.issuedAt) > 30000 ||
    standard.checkedAt !== p.issuedAt ||
    standard.validUntil !== p.expiresAt ||
    standard.revoked ||
    Date.parse(standard.validFrom) > at ||
    Date.parse(standard.expiresAt) <= at ||
    Date.parse(standard.expiresAt) <= Date.parse(standard.validFrom) ||
    Object.keys(releaseStandardQuerySchema.shape).some(
      (k) => hash(Reflect.get(query, k)) !== hash(Reflect.get(standard, k)),
    ) ||
    handoverReleaseCriterionHash(standard.criterion) !==
      standard.releaseCriterionHash
  )
    throw Error("invalid_standard_source");
  return {
    envelope,
    query,
    standard,
    original: new Uint8Array(bytes),
    originalDigest: createHash("sha256").update(bytes).digest("hex"),
    payloadDigest: hash(p),
    anchor: hash({ ...source, policy: "handover-release-standard-control-1" }),
  };
}
/** Archive integrity at its recorded historical acceptance; not current authentication. */
export function validateStandardSourceData(input: unknown) {
  const data = standardSourceDataSchema.parse(input),
    read = readStandardOriginal(data, new Date(data.acceptedAt));
  if (
    data.originalDigest !== read.originalDigest ||
    data.payloadDigest !== read.payloadDigest ||
    data.control.key !== releaseStandardControlKey(read.query) ||
    data.control.anchor !== read.anchor ||
    data.control.version !== read.standard.revision ||
    data.control.digest !== releaseStandardContentHash(read.standard) ||
    Date.parse(data.validUntil) <= Date.parse(data.acceptedAt) ||
    Date.parse(data.validUntil) > Date.parse(read.standard.validUntil) ||
    Date.parse(data.validUntil) > Date.parse(read.standard.expiresAt) ||
    Date.parse(data.validUntil) - Date.parse(data.acceptedAt) > 10000
  )
    throw Error("invalid_standard_source");
  return data;
}
