import { z } from "zod";
import {
  originSealCommandSchema,
  originSealQuerySchema,
} from "./portable-origin-seals";
const id = originSealCommandSchema.shape.connectionId;
const revision = z.number().int().min(1).max(2147483646);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.iso.datetime({ offset: true });
export const directoryRoleSchema = z.enum([
  "person_identity",
  "accept_obligation",
  "declare_standard",
  "release_original_obligation",
  "obligation_holder_consent",
  "authorize_terms_change",
]);
export const directoryMemberSchema = z.strictObject({
  scope: z.string().min(1).max(160),
  member: z.strictObject({ objectId: id, revision }),
  recordHash: digest,
});
export const directoryPartySchema = directoryMemberSchema.extend({
  issuerId: id,
  principalId: id,
  keyId: id,
  publicKey: z.string().min(40).max(2048),
  roles: z
    .array(directoryRoleSchema)
    .min(1)
    .max(6)
    .refine((v) => new Set(v).size === v.length),
});
export const directoryQuerySchema = originSealQuerySchema.extend({
  authorityId: id,
});
export const directoryPayloadSchema = z.strictObject({
  policyVersion: z.literal("portable-party-directory-1"),
  query: directoryQuerySchema,
  accountSubjectId: id,
  sourceDatasetId: id,
  sourceWriteEpoch: revision,
  contentBasis: digest,
  sourceRevision: revision,
  revision,
  status: z.enum(["active", "revoked"]),
  parties: z.array(directoryPartySchema).min(1).max(128),
  issuedAt: time,
  expiresAt: time,
});
export const directoryEnvelopeSchema = z.strictObject({
  payload: directoryPayloadSchema,
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export const directoryCommandSchema = originSealCommandSchema;
export const directoryStatusSchema = z.strictObject({
  writeEpoch: revision,
  restoreRunId: z.uuid(),
});
export const directoryStoredSchema = z.strictObject({
  policyVersion: z.literal("portable-party-association-1"),
  ownerId: id,
  datasetId: id,
  command: directoryCommandSchema,
  commandHash: digest,
  runHash: digest,
  contentBasis: digest,
  configurationHash: digest,
  controlHash: digest,
  registeredAt: time,
  validUntil: time,
  proofs: z.tuple([z.string().max(349528), z.string().max(349528)]),
});
export type DirectoryQuery = z.infer<typeof directoryQuerySchema>;
export type DirectoryPayload = z.infer<typeof directoryPayloadSchema>;
export type DirectoryParty = z.infer<typeof directoryPartySchema>;
