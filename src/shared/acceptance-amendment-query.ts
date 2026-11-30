import { z } from "zod";
const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.iso.datetime({ offset: true }).max(40);
const ref = z.strictObject({
  objectId: id,
  revision: z.number().int().positive().max(2147483647),
});
const role = z.enum(["obligation_holder_consent", "authorize_terms_change"]);
const party = z.strictObject({
  role,
  principalId: id,
  keyId: id,
  member: ref,
  consentedAt: time,
});
export const amendmentControlQuerySchema = z
  .strictObject({
    ownerId: id,
    datasetId: id,
    issuerId: id,
    scope: z
      .string()
      .min(1)
      .max(160)
      .regex(/^(personal|work|project:[^\s]+)$/),
    future: ref,
    successor: ref,
    amendmentId: id,
    keyId: id,
    payloadDigest: hash,
    originalEffectDigest: hash,
    changesDigest: hash,
    proposedBusinessDigest: hash,
    effectiveAt: time,
    issuedAt: time,
    parties: z
      .array(party)
      .length(2)
      .refine((v) => new Set(v.map((p) => p.role)).size === 2),
  })
  .refine((q) => {
    const [a, b] = q.parties;
    return (
      (a.principalId === b.principalId) ===
        (a.member.objectId === b.member.objectId &&
          a.member.revision === b.member.revision) &&
      q.successor.objectId === q.future.objectId &&
      q.successor.revision === q.future.revision + 1
    );
  });
export type AmendmentControlQuery = z.infer<typeof amendmentControlQuerySchema>;
