import type {
  CommitReceipt,
  Confidence,
  ContextReadReference,
  MemoryRef,
} from "./context-layer";
import type { IdentityGroupRef } from "./identity";
/** Eligibility of an exact scoped reference, never responsibility or action authority. */
export interface GroupUsePayload {
  kind: "group_use";
  usePolicy: "reference_eligibility_only";
  subject: string;
  value: string;
  reference: IdentityGroupRef;
  status: "active" | "retired";
  decisionEvent: MemoryRef;
  withdrawalEvent?: MemoryRef;
  exitReason?: "owner_withdrawal" | "group_changed";
  epistemicKind: "reported";
  confidence: Confidence;
}
export type GroupUseRequest = {
  scope: string;
  writeEpoch: number;
  context: ContextReadReference;
  statement: string;
  idempotencyKey: string;
} & (
  | { action: "register"; reference: IdentityGroupRef }
  | { action: "withdraw"; use: MemoryRef }
);
export interface GroupUseReceipt {
  decision: CommitReceipt;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
}

export type GroupUseInspectionRequest = Pick<
  GroupUseRequest,
  "scope" | "writeEpoch" | "context"
> &
  (
    | { action: "register"; reference: import("./identity").IdentityGroupRef }
    | { action: "withdraw"; use: MemoryRef }
  );
export type GroupUseChoice =
  | { action: "register"; reference: import("./identity").IdentityGroupRef }
  | { action: "withdraw"; use: MemoryRef };
export interface GroupUseReview {
  policyVersion: "group-owner-review-1";
  scope: string;
  writeEpoch: number;
  contextId: string;
  action: "register" | "withdraw";
  reference: import("./identity").IdentityGroupRef;
  members: import("./context-layer").MemoryRecord[];
  decisions: import("./context-layer").MemoryRecord[];
  sources: {
    target: MemoryRef;
    quotes: import("./context-layer").EvidenceRef[];
  }[];
  use?: import("./context-layer").MemoryRecord;
}
