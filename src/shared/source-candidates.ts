/** Literal candidates shared by text/audio; evidence binding remains source-specific. */
export interface SourceTextCandidate<E> {
  text: string;
  evidence: E;
}
export interface SourceFutureCandidate<E> {
  intent: "arrangement" | "change" | "unclear";
  evidence: E;
  project: SourceTextCandidate<E> | null;
  responsible: SourceTextCandidate<E> | null;
  recipient: SourceTextCandidate<E> | null;
  deliverable: SourceTextCandidate<E> | null;
  completionCriterion: SourceTextCandidate<E> | null;
  deadline: SourceTextCandidate<E> | null;
  strength: {
    kind: "intention" | "plan" | "commitment" | "expectation";
    evidence: E;
  } | null;
}
