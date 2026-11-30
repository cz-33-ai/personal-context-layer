import { businessReceiptKey } from "./business-source-record";
import { z } from "zod";
import type {
  MemoryRecord,
  MemoryRef,
  EvidenceRef,
} from "../../shared/context-layer";
import type { AcceptanceAmendmentContext } from "./acceptance-amendment-material";
import {
  readAcceptanceAmendmentMaterial,
  acceptanceAmendmentDigest as digest,
} from "./acceptance-amendment-material";
import {
  type AcceptanceAmendmentRecord,
  validateAcceptanceAmendmentRecord,
} from "./acceptance-amendment-record";
import { acceptanceEventSource } from "./acceptance-effect";
import { validateSourceEvidenceMaterial } from "./source-evidence";
import { exactQuote } from "./mentions";
import { DomainError } from "../core";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  ref = z.object({ id, revision: z.number().int().positive() });
const names = [
  "original",
  "event",
  "future",
  "member",
  "originalResponsible",
  "differentDecision",
  "authorizer",
] as const;
const bad = (): never => {
  throw new DomainError(
    400,
    "修订原始历史不完整。",
    "acceptance_amendment_history_invalid",
  );
};
export function amendmentHistoryReferences(data: AcceptanceAmendmentRecord) {
  const payload = readAcceptanceAmendmentMaterial(
    Buffer.from(data.originalBase64, "base64"),
  ).payload;
  const effect = payload.originalEffect as Record<string, unknown>;
  return names.map((n) => {
    const r = ref.parse(effect[n]);
    return { objectId: r.id, revision: r.revision };
  });
}
export interface AmendmentHistoryReader {
  memory(ref: MemoryRef): MemoryRecord | undefined;
  capture(ref: EvidenceRef): { scope: string; text: string } | undefined;
}
/** Reconstruct from actual historical records, never from signed payload snapshots. */
export function rebuildAmendmentHistory(
  data: AcceptanceAmendmentRecord,
  parent: {
    id: string;
    data: unknown;
    scope: string;
    issuer_id: string;
    receipt_key: string;
  },
  reader: AmendmentHistoryReader,
) {
  try {
    const payload = readAcceptanceAmendmentMaterial(
      Buffer.from(data.originalBase64, "base64"),
    ).payload;
    const refs = amendmentHistoryReferences(data);
    const values = refs.map((r) => {
      const v = reader.memory(r);
      if (
        !v ||
        v.id !== r.objectId ||
        v.revision !== r.revision ||
        v.scope !== payload.scope
      )
        return bad();
      return { ...v, dependenciesValid: true, superseded: false };
    });
    const [
      original,
      event,
      future,
      member,
      originalResponsible,
      differentDecision,
      authorizer,
    ] = values;
    const source = acceptanceEventSource(event);
    if (!source || source.sourceId !== parent.id) return bad();
    const old = validateSourceEvidenceMaterial(
      source,
      parent.data,
      payload.ownerId,
      payload.scope,
    );
    if (
      parent.scope !== payload.scope ||
      parent.issuer_id !== old.payload.issuerId ||
      parent.receipt_key !==
        businessReceiptKey(old.payload.issuerId, old.payload.receiptId)
    )
      return bad();
    const expected = new Map<string, EvidenceRef>(),
      active = new Set<string>(),
      visited = new Set<string>();
    const visit = (record: MemoryRecord): void => {
      const key = `${record.id}@${record.revision}`;
      if (active.has(key)) bad();
      if (visited.has(key)) return;
      if (visited.size >= 4096 || record.scope !== payload.scope) bad();
      active.add(key);
      for (const q of record.sourceRefs) {
        const c = reader.capture(q);
        if (!c || c.scope !== payload.scope || !exactQuote(c.text, q)) bad();
        expected.set(digest(q), q);
      }
      for (const r of record.derivedFrom) {
        const child = reader.memory(r);
        if (!child) bad();
        visit(child!);
      }
      active.delete(key);
      visited.add(key);
    };
    for (const r of [original, member, differentDecision]) visit(r);
    const effect = payload.originalEffect as { sources?: unknown };
    if (
      !Array.isArray(effect.sources) ||
      effect.sources.length !== expected.size ||
      new Set(effect.sources.map(digest)).size !== expected.size ||
      effect.sources.some((q) => !expected.has(digest(q)))
    )
      return bad();
    const context = {
      ...data.historicalContext,
      contextId: "historical_amendment",
      freshnessToken: "historical_not_a_current_read",
      freshness: "current" as const,
    };
    const holder = payload.parties.find(
        (p) => p.role === "obligation_holder_consent",
      )!,
      changer = payload.parties.find(
        (p) => p.role === "authorize_terms_change",
      )!;
    const input = {
      scope: payload.scope,
      target: { objectId: original.id, revision: original.revision },
      member: { objectId: member.id, revision: member.revision },
      writeEpoch: 1,
      context: {
        contextId: context.contextId,
        freshnessToken: context.freshnessToken,
      },
    };
    const binding: AcceptanceAmendmentContext = {
      ownerId: payload.ownerId,
      datasetId: payload.datasetId,
      context,
      changes: payload.changes,
      effectiveAt: payload.effectiveAt,
      holderKeyId: holder.keyId,
      authorizer: {
        principalId: changer.principalId,
        keyId: changer.keyId,
        record: authorizer,
      },
      original: {
        policyVersion: "acceptance-support-original-1",
        purpose: "historical_effect_comparison_only",
        permission: "none",
        canApply: false,
        qualificationRegistered: false,
        comparison: {
          input,
          role: "historical_effect_not_current",
          original,
          event,
          future,
          member,
          originalResponsible,
          differentDecision,
          sources: effect.sources as EvidenceRef[],
          sourceId: parent.id,
          originalBase64: old.data.originalBase64,
          originalDigest: old.data.originalDigest,
        },
      },
    };
    return {
      ...validateAcceptanceAmendmentRecord(data, binding),
      refs,
      binding,
    };
  } catch {
    return bad();
  }
}
