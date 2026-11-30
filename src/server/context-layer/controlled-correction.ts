import type { MemoryRecord } from "../../shared/context-layer";

/** Negative boundary only; absence is not authorization for a correction. */
export function controlledCorrectionPrior(
  record: Pick<MemoryRecord, "payload" | "sourceEvidence">,
): boolean {
  return !!(
    record.sourceEvidence?.length ||
    (record.payload.kind === "future_item" &&
      (record.payload.acceptance ||
        record.payload.release ||
        record.payload.status === "released"))
  );
}
