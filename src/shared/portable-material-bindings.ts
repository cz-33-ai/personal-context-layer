import { z } from "zod";
import { directoryMemberSchema } from "./portable-party-directory";
const id = directoryMemberSchema.shape.member.shape.objectId;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const materialKeySchema = z.strictObject({
  ownerId: id,
  connectionId: id,
  issuerId: id,
  keyId: id,
  publicKey: z.string().min(40).max(2048),
  acceptedFrom: z.iso.datetime({ offset: true }),
  acceptedThrough: z.iso.datetime({ offset: true }),
  trust: z.literal("historical_material_only"),
  signingDomain: z
    .enum(["release_standard", "amendment_control", "amendment_issuer"])
    .optional(),
});
export const materialBindingSchema = z.strictObject({
  purpose: z.literal("historical_issuer_acceptance_binding_only"),
  signatureKind: z.literal("issuer_attestation"),
  sourceId: id,
  sourceOwnerId: id,
  scope: z.string().min(1).max(160),
  issuerId: id,
  keyId: id,
  principalId: id,
  member: directoryMemberSchema.shape.member,
  target: directoryMemberSchema.shape.member,
  originalDigest: digest,
  payloadDigest: digest,
  issuerKeyHash: digest,
  targetHistoryHash: digest,
  memberHistoryHash: digest,
  directoryPartyHash: digest,
});
const materialBindingSetV1Schema = z.strictObject({
  policyVersion: z.literal("portable-material-role-bindings-1"),
  ownerId: id,
  commandHash: digest,
  restoreRunId: z.uuid(),
  runHash: digest,
  contentBasis: digest,
  directoryHash: digest,
  configurationHash: digest,
  sourceSetHash: digest,
  bindings: z.array(materialBindingSchema).max(256),
});
export type MaterialBinding = z.infer<typeof materialBindingSchema>;

export const historicalMaterialRoleSchema = z.strictObject({
  ownerId: id,
  connectionId: id,
  issuerId: id,
  scope: z.string().min(1).max(160),
  principalId: id,
  role: z.enum([
    "declare_standard",
    "release_original_obligation",
    "obligation_holder_consent",
    "authorize_terms_change",
  ]),
  member: directoryMemberSchema.shape.member,
  recordHash: digest,
  validFrom: z.iso.datetime({ offset: true }),
  validUntil: z.iso.datetime({ offset: true }),
  trust: z.literal("historical_principal_role_only"),
});
const boundRoleSchema = z.strictObject({
  role: z.enum([
    "accept_obligation",
    "declare_standard",
    "release_original_obligation",
  ]),
  principalId: id,
  member: directoryMemberSchema.shape.member,
  personHistoryHash: digest,
  directoryPartyHash: digest,
  historicalRoleHash: digest.nullable(),
});
export const releaseMaterialBindingSchema = z.strictObject({
  purpose: z.literal("historical_issuer_material_roles_only"),
  signatureKind: z.literal("issuer_attestation"),
  sourceKind: z.enum(["business", "standard"]),
  sourceId: id,
  sourceOwnerId: id,
  scope: z.string().min(1).max(160),
  issuerId: id,
  keyId: id,
  member: directoryMemberSchema.shape.member,
  target: directoryMemberSchema.shape.member,
  originalDigest: digest,
  payloadDigest: digest,
  issuerKeyHash: digest,
  targetHistoryHash: digest,
  memberHistoryHash: digest,
  roles: z.array(boundRoleSchema).min(1).max(3),
  standard: z
    .strictObject({
      sourceId: id,
      originalDigest: digest,
      payloadDigest: digest,
      controlHash: digest,
    })
    .optional(),
});
export const amendmentMaterialBindingSchema = z.strictObject({
  purpose: z.literal("historical_amendment_role_signatures_only"),
  signatureKind: z.literal("source_and_two_role_signatures"),
  sourceKind: z.literal("amendment"),
  sourceId: id,
  sourceOwnerId: id,
  sourceDatasetId: id,
  scope: z.string().min(1).max(160),
  issuerId: id,
  keyId: id,
  originalDigest: digest,
  payloadDigest: digest,
  historyKey: digest,
  parentSourceId: id,
  recordDigest: digest,
  issuerKeyHash: digest,
  controlRootHash: digest,
  historySetHash: digest,
  historicalRefs: z.array(directoryMemberSchema.shape.member).length(7),
  roles: z
    .array(
      z.strictObject({
        role: z.enum(["obligation_holder_consent", "authorize_terms_change"]),
        principalId: id,
        keyId: id,
        member: directoryMemberSchema.shape.member,
        personHistoryHash: digest,
        directoryPartyHash: digest,
        historicalRoleHash: digest,
        directoryKeyHash: digest,
      }),
    )
    .length(2),
  effects: z
    .array(
      z.strictObject({
        effectId: id,
        futureId: id,
        recordDigest: digest,
        effectHash: digest,
      }),
    )
    .max(1),
});
export type AmendmentMaterialBinding = z.infer<
  typeof amendmentMaterialBindingSchema
>;
export const personVersionSchema = z
  .strictObject({
    ownerId: id,
    connectionId: id,
    sourceOwnerId: id,
    issuerId: id,
    scope: z.string().min(1).max(160),
    principalId: id,
    historicalMember: directoryMemberSchema.shape.member,
    historicalRecordHash: digest,
    currentMember: directoryMemberSchema.shape.member,
    currentRecordHash: digest,
    chainHash: digest,
    trust: z.literal("historical_same_person_revision_only"),
  })
  .refine(
    (v) =>
      v.historicalMember.objectId === v.currentMember.objectId &&
      v.currentMember.revision > v.historicalMember.revision &&
      v.currentMember.revision - v.historicalMember.revision <= 32,
  );
export type PersonVersion = z.infer<typeof personVersionSchema>;
export const materialBindingSetSchema = z.discriminatedUnion("policyVersion", [
  materialBindingSetV1Schema,
  materialBindingSetV1Schema
    .omit({ policyVersion: true, bindings: true })
    .extend({
      policyVersion: z.literal("portable-material-role-bindings-2"),
      bindings: z.array(releaseMaterialBindingSchema).max(384),
    }),
  materialBindingSetV1Schema
    .omit({ policyVersion: true, bindings: true })
    .extend({
      policyVersion: z.literal("portable-material-role-bindings-3"),
      bindings: z
        .array(
          z.union([
            releaseMaterialBindingSchema,
            amendmentMaterialBindingSchema,
          ]),
        )
        .max(512),
    }),
  materialBindingSetV1Schema
    .omit({ policyVersion: true, bindings: true })
    .extend({
      policyVersion: z.literal("portable-material-role-bindings-4"),
      bindings: z
        .array(
          z.union([
            releaseMaterialBindingSchema,
            amendmentMaterialBindingSchema,
          ]),
        )
        .max(512),
      personVersions: z.array(personVersionSchema).max(128),
    }),
]);
export type ReleaseMaterialBinding = z.infer<
  typeof releaseMaterialBindingSchema
>;
