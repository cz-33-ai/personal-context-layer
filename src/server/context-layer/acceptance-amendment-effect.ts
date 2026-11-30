import { createHash } from "node:crypto";
import { z } from "zod";
import type { FutureTerms, MemoryRef } from "../../shared/context-layer";
import { DomainError } from "../core";
import {
  acceptanceAmendmentDigest as digest,
  readAcceptanceAmendmentMaterial,
  type AcceptanceAmendmentContext,
} from "./acceptance-amendment-material";
import {
  validateAcceptanceAmendmentRecord,
  type AcceptanceAmendmentRecord,
} from "./acceptance-amendment-record";
import { amendmentHistoryReferences } from "./acceptance-amendment-history";
import {
  amendmentControlContent,
  amendmentControlKey,
  amendmentControlQuery,
  amendmentControlVersion,
  amendmentSnapshot,
  readAmendmentControlEnvelope,
} from "./acceptance-amendment-controls";

import {
  amendmentEffectSourceSchema,
  obligationAmendmentSchema,
} from "./acceptance-amendment-evidence-schema";
export {
  amendmentEffectSourceSchema,
  obligationAmendmentSchema,
} from "./acceptance-amendment-evidence-schema";
export type { AmendmentEffectSource } from "./acceptance-amendment-evidence-schema";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  ref = z.strictObject({ objectId: id, revision: z.number().int().positive() }),
  sourceIdSchema = z
    .string()
    .refine(
      (v) =>
        v.startsWith("amsource_") && z.uuid().safeParse(v.slice(9)).success,
    ),
  eventIdSchema = z
    .string()
    .refine(
      (v) => v.startsWith("mem_") && z.uuid().safeParse(v.slice(4)).success,
    );
export const amendmentEventTitle = "受信来源的同责任条款修订声明";
export const amendmentEventText =
  "来源声明承接成员同意且明确修订角色授权本次同责任条款修订；保留原义务与接受沿革，未独立核实外部业务事实。";

const descriptionBase = {
    objectId: id,
    revision: z.number().int().positive(),
    scope: z.string().min(1).max(160),
    payload: z.json(),
    sourceRefs: z.array(z.json()).length(0),
    derivedFrom: z.array(ref).min(1).max(32),
  },
  descriptions = z.strictObject({
    event: z.strictObject({
      ...descriptionBase,
      sourceEvidence: z.array(amendmentEffectSourceSchema).length(1),
    }),
    successor: z.strictObject({
      ...descriptionBase,
      sourceEvidence: z.array(amendmentEffectSourceSchema).length(0),
    }),
  });
const invalid = (): never => {
  throw new DomainError(
    400,
    "修订效果描述或准确原始沿革不完整。",
    "acceptance_amendment_effect_invalid",
  );
};
function bounded(value: unknown) {
  const visit = (v: unknown, path = new Set<object>(), depth = 0): void => {
    if (depth > 32) invalid();
    if (v === null || typeof v === "string" || typeof v === "boolean") return;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) invalid();
      return;
    }
    if (typeof v !== "object" || path.has(v)) return invalid();
    if (Object.getOwnPropertySymbols(v).length) return invalid();
    if (
      !Array.isArray(v) &&
      Object.getPrototypeOf(v) !== Object.prototype &&
      Object.getPrototypeOf(v) !== null
    )
      invalid();
    const next = new Set([...path, v]);
    for (const child of Object.values(v)) visit(child, next, depth + 1);
  };
  visit(value);
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, "utf8") > 1048576) invalid();
  return JSON.parse(text) as unknown;
}
function exactRefs(values: MemoryRef[]): MemoryRef[] {
  const map = new Map<string, MemoryRef>();
  for (const value of values) {
    const r = ref.parse(value),
      old = map.get(r.objectId);
    if (old && old.revision !== r.revision) invalid();
    if (!old) map.set(r.objectId, r);
  }
  return [...map.values()];
}
const byteDigest = (base64: string) =>
  createHash("sha256").update(Buffer.from(base64, "base64")).digest("hex");
const resultBoundary = () => ({
  policyVersion: "acceptance-amendment-effect-description-1" as const,
  purpose: "acceptance_amendment_effect_description_only" as const,
  permission: "none" as const,
  canApply: false as const,
  currentDependencies: "not_checked" as const,
  sourceAuthentication: "not_checked" as const,
  effectWriteImplemented: false as const,
  qualificationRegistered: false as const,
  currentTermsInstalled: false as const,
});

/** Exact immutable business construction only; no DB, current authentication, commit or write permit. */
export function describeAcceptanceAmendmentEffect(
  sourceId: string,
  eventId: string,
  record: AcceptanceAmendmentRecord,
  binding: AcceptanceAmendmentContext,
) {
  try {
    sourceId = sourceIdSchema.parse(sourceId);
    eventId = eventIdSchema.parse(eventId);
    const verified = validateAcceptanceAmendmentRecord(record, binding),
      data = verified.data,
      payload = readAcceptanceAmendmentMaterial(
        Buffer.from(data.originalBase64, "base64"),
      ).payload,
      prior = binding.original.comparison.future,
      origin = binding.original.comparison,
      oldPayload = prior.payload,
      historicalRefs = amendmentHistoryReferences(data);
    if (
      oldPayload.kind !== "future_item" ||
      !oldPayload.terms ||
      !oldPayload.acceptance ||
      oldPayload.status !== "open" ||
      prior.revision !== 1 ||
      historicalRefs.some((r) => r.objectId === eventId) ||
      data.historicalContext.selectedRefs.some((r) => r.objectId === eventId) ||
      Date.parse(payload.effectiveAt) > Date.parse(data.verifiedAt)
    )
      return invalid();
    const terms: FutureTerms = structuredClone(oldPayload.terms);
    let dueAt = oldPayload.dueAt;
    for (const c of payload.changes) {
      if (c.field === "dueAt") {
        dueAt = c.proposed;
        terms.time = null;
      } else if (c.field === "deliverable" || c.field === "completionCriterion")
        terms[c.field] = c.proposed;
      else invalid();
    }
    const query = amendmentControlQuery(payload),
      anchor = digest({
        policyVersion: "acceptance-amendment-control-1",
        ...data.connection,
      }),
      controls = Object.fromEntries(
        (["authority", "lifecycle"] as const).map((plane) => {
          const envelope = readAmendmentControlEnvelope(
              Buffer.from(data.rounds[1][plane], "base64"),
            ),
            snapshot = amendmentSnapshot(plane, envelope.payload.data);
          return [
            plane,
            {
              key: amendmentControlKey(query),
              anchor,
              version: amendmentControlVersion(snapshot),
              digest: amendmentControlContent(snapshot),
              checkedAt: snapshot.checkedAt,
              validUntil: snapshot.validUntil,
            },
          ];
        }),
      ),
      source = amendmentEffectSourceSchema.parse({
        kind: "acceptance_amendment_source",
        sourceId,
        historyKey: verified.historyKey,
        originalDigest: data.originalDigest,
        payloadDigest: data.payloadDigest,
        recordDigest: digest(data),
        query,
        issuerId: query.issuerId,
        target: {
          objectId: origin.original.id,
          revision: origin.original.revision,
        },
        member: {
          objectId: origin.member.id,
          revision: origin.member.revision,
        },
        historicalRefs,
        controls,
        roundProofDigests: data.rounds.map((r) => ({
          authority: byteDigest(r.authority),
          lifecycle: byteDigest(r.lifecycle),
        })),
        observedAt: data.verifiedAt,
        validUntil: data.validUntil,
      }),
      historical = (r: { id: string; revision: number }) => ({
        objectId: r.id,
        revision: r.revision,
      }),
      authorizer = historical(binding.authorizer.record),
      current = exactRefs([
        historical(origin.original),
        historical(origin.member),
        historical(origin.differentDecision),
        authorizer,
        ...[terms.project, terms.recipient]
          .filter((r): r is NonNullable<typeof r> => !!r)
          .map(({ objectId, revision }) => ({ objectId, revision })),
      ]);
    if (current.some((r) => r.objectId === eventId || r.objectId === prior.id))
      invalid();
    const amendment = obligationAmendmentSchema.parse({
      policyVersion: "acceptance-terms-amendment-1",
      prior: historical(prior),
      evidence: { objectId: eventId, revision: 1 },
      sourceId,
      historyKey: verified.historyKey,
      effectiveAt: payload.effectiveAt,
      independentBusinessFactVerification: false,
    });
    const effects = descriptions.parse(
      bounded({
        event: {
          objectId: eventId,
          revision: 1,
          scope: prior.scope,
          payload: {
            kind: "event",
            title: amendmentEventTitle,
            text: amendmentEventText,
            occurredAt: payload.effectiveAt,
            attribution: "other",
          },
          sourceRefs: [],
          sourceEvidence: [source],
          derivedFrom: current,
        },
        successor: {
          objectId: prior.id,
          revision: 2,
          scope: prior.scope,
          payload: { ...structuredClone(oldPayload), dueAt, terms, amendment },
          sourceRefs: [],
          sourceEvidence: [],
          derivedFrom: [{ objectId: eventId, revision: 1 }, ...current],
        },
      }),
    );
    return { ...resultBoundary(), effects };
  } catch {
    return invalid();
  }
}

/** Full comparison against independently reconstructed history. True is static integrity, never current trust. */
export function compareAcceptanceAmendmentEffect(
  value: unknown,
  sourceId: string,
  eventId: string,
  record: AcceptanceAmendmentRecord,
  binding: AcceptanceAmendmentContext,
) {
  try {
    const candidate = descriptions.parse(bounded(value)),
      expected = describeAcceptanceAmendmentEffect(
        sourceId,
        eventId,
        record,
        binding,
      ).effects;
    return {
      ...resultBoundary(),
      matches: digest(candidate) === digest(expected),
    };
  } catch {
    return { ...resultBoundary(), matches: false };
  }
}
