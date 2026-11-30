import type {
  Confidence,
  ContextReadReference,
  EvidenceRef,
  MemoryRef,
  CommitReceipt,
} from "./context-layer";
export interface TextRange {
  unit: "utf16";
  start: number;
  end: number;
}
export type ExactMention = EvidenceRef & { textRange: TextRange };
export interface MentionBindingPayload {
  kind: "mention_binding";
  usePolicy: "exact_mention_only";
  subject: string;
  value: string;
  mention: ExactMention;
  entityType: "person" | "project";
  target: MemoryRef & { type: "member_ref" };
  sourceEvent: MemoryRef;
  decisionEvent: MemoryRef;
  status: "active" | "revoked";
  epistemicKind: "reported";
  confidence: Confidence;
}
interface Base {
  scope: string;
  writeEpoch: number;
  context: ContextReadReference;
  statement: string;
  idempotencyKey: string;
}
export type MentionBindingRequest = Base &
  (
    | {
        action: "bind";
        mention: ExactMention;
        entityType: "person" | "project";
        target: MemoryRef & { type: "member_ref" };
      }
    | {
        action: "correct";
        binding: MemoryRef;
        target: MemoryRef & { type: "member_ref" };
      }
    | { action: "revoke"; binding: MemoryRef }
  );
export interface MentionBindingReceipt {
  decision: CommitReceipt;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
}

export type MentionInspectionRequest =
  | Omit<
      Extract<MentionBindingRequest, { action: "bind" }>,
      "statement" | "idempotencyKey"
    >
  | Omit<
      Extract<MentionBindingRequest, { action: "correct" }>,
      "statement" | "idempotencyKey"
    >
  | Omit<
      Extract<MentionBindingRequest, { action: "revoke" }>,
      "statement" | "idempotencyKey"
    >;
export interface MentionReview {
  policyVersion: "mention-owner-review-1";
  scope: string;
  writeEpoch: number;
  contextId: string;
  action: "bind" | "correct" | "revoke";
  mention: ExactMention;
  entityType: "person" | "project";
  source: {
    captureId: string;
    revision: number;
    start: number;
    end: number;
    text: string;
  };
  target: import("./context-layer").MemoryRecord;
  targetSources: EvidenceRef[];
  priorTargetSources?: EvidenceRef[];
  priorTarget?: import("./context-layer").MemoryRecord;
  binding?: import("./context-layer").MemoryRecord;
}
