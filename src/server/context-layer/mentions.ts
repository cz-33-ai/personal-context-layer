import { z } from "zod";
import type { EvidenceRef } from "../../shared/context-layer";
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const revision = z.number().int().min(1).max(2147483647);
const ref = z.strictObject({ objectId: identifier, revision });
const member = ref.extend({ type: z.literal("member_ref") });
export const textRangeSchema = z
  .strictObject({
    unit: z.literal("utf16"),
    start: z.number().int().min(0).max(64000),
    end: z.number().int().min(1).max(64000),
  })
  .refine((r) => r.end > r.start);
const mention = z.strictObject({
  captureId: identifier,
  revision,
  quote: z
    .string()
    .min(1)
    .max(12000)
    .refine((q) => Boolean(q.trim())),
  textRange: textRangeSchema,
});
const base = {
  scope: z.string().trim().min(1).max(160),
  writeEpoch: revision,
  context: z.strictObject({
    contextId: z.uuid(),
    freshnessToken: z.string().regex(/^[\w-]{43}$/),
  }),
  statement: z.string().trim().min(1).max(2000),
  idempotencyKey: identifier,
};
export const mentionRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...base,
    action: z.literal("bind"),
    mention,
    entityType: z.enum(["person", "project"]),
    target: member,
  }),
  z.strictObject({
    ...base,
    action: z.literal("correct"),
    binding: ref,
    target: member,
  }),
  z.strictObject({ ...base, action: z.literal("revoke"), binding: ref }),
]);
export const mentionPayloadSchema = z.strictObject({
  kind: z.literal("mention_binding"),
  usePolicy: z.literal("exact_mention_only"),
  subject: z.string().min(1).max(300),
  value: z.string().min(1).max(4000),
  mention,
  entityType: z.enum(["person", "project"]),
  target: member,
  sourceEvent: ref,
  decisionEvent: ref,
  status: z.enum(["active", "revoked"]),
  epistemicKind: z.literal("reported"),
  confidence: z.strictObject({
    band: z.enum(["low", "medium", "high"]),
    reasons: z.array(z.string().min(1).max(500)).min(1).max(12),
  }),
});
/** Preserve original UTF-16 offsets. Never find/normalize a quote to invent a position. */
export function exactQuote(text: string, evidence: EvidenceRef): boolean {
  const r = evidence.textRange;
  if (!r) return text.includes(evidence.quote);
  if (!textRangeSchema.safeParse(r).success || r.end > text.length)
    return false;
  const splitPair = (p: number) =>
    p > 0 &&
    p < text.length &&
    /[\uD800-\uDBFF]/.test(text[p - 1]) &&
    /[\uDC00-\uDFFF]/.test(text[p]);
  return (
    !splitPair(r.start) &&
    !splitPair(r.end) &&
    text.slice(r.start, r.end) === evidence.quote
  );
}

export const mentionInspectionSchema = z.discriminatedUnion("action", [
  mentionRequestSchema.options[0].omit({
    statement: true,
    idempotencyKey: true,
  }),
  mentionRequestSchema.options[1].omit({
    statement: true,
    idempotencyKey: true,
  }),
  mentionRequestSchema.options[2].omit({
    statement: true,
    idempotencyKey: true,
  }),
]);
