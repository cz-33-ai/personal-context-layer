import type {
  CommitReceipt,
  ContextReadReference,
  MemoryRecord,
  MemoryRef,
} from "./context-layer";
import type { IdentityGroupRef } from "./identity";
import type { ExactMention } from "./mentions";
import type { GroupUseReview } from "./group-use";
export interface FutureResponsibilityBasis {
  policyVersion: "future-responsibility-1";
  mention: MemoryRef;
  decisionEvent: MemoryRef;
  group?: { use: MemoryRef; reference: IdentityGroupRef };
}
export interface InspectFutureResponsibility {
  scope: string;
  writeEpoch: number;
  context: ContextReadReference;
  target: MemoryRef;
  mention: MemoryRef;
  groupUse?: MemoryRef;
}
export interface ReviewFutureResponsibility extends InspectFutureResponsibility {
  assessment: "clarify_interpretation";
  statement: string;
  idempotencyKey: string;
}
export interface FutureResponsibilityReview {
  policyVersion: "future-responsibility-1";
  scope: string;
  writeEpoch: number;
  contextId: string;
  target: MemoryRecord;
  binding: MemoryRecord;
  member: MemoryRecord;
  mention: ExactMention;
  memberSources: import("./context-layer").EvidenceRef[];
  source: {
    captureId: string;
    revision: number;
    start: number;
    end: number;
    text: string;
  };
  group?: GroupUseReview;
}
export interface FutureResponsibilityReceipt {
  decision: CommitReceipt;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
}
