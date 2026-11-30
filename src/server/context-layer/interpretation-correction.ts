import type { MemoryRecord } from "../../shared/context-layer";
import {
  interpretationCorrectionSchema,
  interpretationCorrectionText,
  interpretationCorrectionTitle,
  type AcceptanceInterpretationCorrection,
} from "../../shared/acceptance-interpretation-correction";
import {
  acceptanceEventSource,
  acceptedObligationShape,
  exactAcceptedObligation,
} from "./acceptance-effect";
import { checkCorrectionChanges } from "./acceptance-correction";
import { hash } from "./common";
export function validInterpretationCorrection(record: MemoryRecord): boolean {
  try {
    const p = record.payload;
    if (p.kind !== "event" || !p.interpretationCorrection) return false;
    const c = interpretationCorrectionSchema.parse(p.interpretationCorrection);
    return (
      record.revision === 1 &&
      !record.sourceEvidence?.length &&
      !record.derivedFrom.length &&
      record.sourceRefs.length === 1 &&
      record.sourceRefs[0].quote === interpretationCorrectionText(c) &&
      p.title === interpretationCorrectionTitle &&
      p.text === interpretationCorrectionText(c) &&
      p.attribution === "user" &&
      p.occurredAt === c.recordedAt
    );
  } catch {
    return false;
  }
}
/** Historical closure only. Missing objects must separately have exact deletion tombstones. */
export function validCorrectionOrigin(
  c: AcceptanceInterpretationCorrection,
  scope: string,
  history: MemoryRecord[],
): boolean {
  try {
    const find = (r: { objectId: string; revision: number }) =>
        history.find((v) => v.id === r.objectId && v.revision === r.revision),
      future = find(c.future),
      event = find(c.evidence),
      original = find(c.original);
    if (history.some((v) => v.scope !== scope)) return false;
    if (future) {
      if (
        !acceptedObligationShape(future, event) ||
        future.payload.kind !== "future_item" ||
        !future.payload.acceptance
      )
        return false;
      const a = future.payload.acceptance;
      if (
        hash([a.original, a.evidence, a.member, a.differentDecision]) !==
        hash([c.original, c.evidence, c.member, c.differentDecision])
      )
        return false;
      checkCorrectionChanges(future, c.changes);
    }
    if (event) {
      const source = acceptanceEventSource(event);
      if (
        !source ||
        source.sourceId !== c.sourceId ||
        source.originalDigest !== c.originalDigest ||
        hash([source.target, source.member, source.differentDecision]) !==
          hash([c.original, c.member, c.differentDecision])
      )
        return false;
    }
    if (
      future &&
      event &&
      original &&
      !exactAcceptedObligation(future, original, event)
    )
      return false;
    return true;
  } catch {
    return false;
  }
}
