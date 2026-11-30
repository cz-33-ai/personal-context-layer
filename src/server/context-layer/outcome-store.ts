import type { Actor } from "../../shared/types";
import type {
  ArtifactOutcomeInput,
  ArtifactReviewInput,
  OutcomeView,
} from "../../shared/outcome";
import type { Database } from "../database";
import { DomainError } from "../core";
import { MemoryService } from "./memory";

export interface OutcomeRow {
  id: string;
  scope: string;
  revision: number;
  input_hash: string;
  review_key: string | null;
  review_hash: string | null;
  data: Omit<ArtifactOutcomeInput, "context" | "idempotencyKey"> & {
    contextId: string;
    basisHash: string;
    materialBasisHash: string;
    completionCriterion: string;
    attribution: OutcomeView["attribution"];
  };
  review: {
    decision: ArtifactReviewInput["decision"];
    note: string;
    contextId: string;
  } | null;
}

export async function outcomeView(
  tx: Database,
  actor: Actor,
  row: OutcomeRow,
  materialBasisHash: string,
  now: Date = new Date(),
): Promise<OutcomeView> {
  let valid = false;
  let completed = false;
  try {
    const target = await new MemoryService(tx, { now: () => now }).getMemory(
      actor,
      row.data.target.objectId,
    );
    completed =
      target.scope === row.scope &&
      target.dependenciesValid &&
      !target.superseded &&
      target.payload.kind === "future_item" &&
      target.payload.status === "done" &&
      target.payload.completion?.target.objectId === row.data.target.objectId &&
      target.payload.completion.target.revision === row.data.target.revision &&
      target.payload.completion.criterion === row.data.completionCriterion;
    valid =
      row.data.materialBasisHash === materialBasisHash &&
      target.scope === row.scope &&
      target.revision === row.data.target.revision &&
      target.dependenciesValid &&
      !target.superseded &&
      target.payload.kind === "future_item" &&
      target.payload.status === "open" &&
      target.payload.terms?.completionCriterion ===
        row.data.completionCriterion;
  } catch (error) {
    if (!(error instanceof DomainError && error.status === 404)) throw error;
  }
  return {
    outcomeId: row.id,
    revision: row.revision,
    target: row.data.target,
    validity: valid
      ? "current"
      : completed
        ? "target_completed"
        : "needs_recheck",
    reviewDecision: row.review?.decision ?? null,
    attribution: row.data.attribution,
    completionEffect: "none",
    ...(valid
      ? {
          artifact: row.data.artifact,
          completionCriterion: row.data.completionCriterion,
          ...(row.review ? { reviewNote: row.review.note } : {}),
        }
      : {}),
  };
}
