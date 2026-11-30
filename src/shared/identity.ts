import type {
  Confidence,
  ContextReadReference,
  MemoryRef,
  CommitReceipt,
  MemoryRecord,
  EvidenceRef,
} from "./context-layer";
export interface IdentityDecisionPayload {
  kind: "identity_decision";
  usePolicy: "current_scope_view_only";
  subject: string;
  value: string;
  relation: "same_as" | "different_from";
  members: [MemoryRef, MemoryRef];
  status: "active" | "revoked";
  decisionEvent: MemoryRef;
  withdrawalEvent?: MemoryRef;
  contestedBy?: MemoryRef[];
  epistemicKind: "reported";
  confidence: Confidence;
}
export interface IdentityGroupRef {
  type: "group_ref";
  policyVersion: "identity-scope-1";
  scope: string;
  members: MemoryRef[];
  decisions: MemoryRef[];
}
export interface IdentityView {
  policyVersion: "identity-scope-1";
  scope: string;
  complete: boolean;
  groups: { ref: IdentityGroupRef; representative: MemoryRef; label: string }[];
  conflicts: {
    members: MemoryRef[];
    decisions: MemoryRef[];
    exclusions: MemoryRef[];
  }[];
  exclusions: { decision: MemoryRef; members: [MemoryRef, MemoryRef] }[];
  unknowns: string[];
}
interface IdentityRequestBase {
  scope: string;
  writeEpoch: number;
  context: ContextReadReference;
  statement: string;
  idempotencyKey: string;
}
export type IdentityDecisionRequest = IdentityRequestBase &
  (
    | {
        action: "relate";
        relation: "same_as" | "different_from";
        members: [MemoryRef, MemoryRef];
      }
    | { action: "revoke"; decision: MemoryRef }
  );
export interface IdentityDecisionReceipt {
  decision: CommitReceipt;
  result: MemoryRef;
  evidenceKind: "user_report";
  independentVerification: false;
}

export type IdentityInspectionRequest = Pick<
  IdentityRequestBase,
  "scope" | "writeEpoch" | "context"
> &
  (
    | { action: "relate"; members: [MemoryRef, MemoryRef] }
    | { action: "revoke"; decision: MemoryRef }
  );
export interface IdentityReview {
  policyVersion: "identity-owner-review-1";
  scope: string;
  writeEpoch: number;
  contextId: string;
  action: "relate" | "revoke";
  members: [MemoryRecord, MemoryRecord];
  sources: { target: MemoryRef; quotes: EvidenceRef[] }[];
  decision?: MemoryRecord;
}

/** Field and version equality; JSON property order is not part of group identity. */
export function sameGroupReference(
  a: IdentityGroupRef | undefined,
  b: IdentityGroupRef | undefined,
): boolean {
  if (
    !a ||
    !b ||
    a.type !== b.type ||
    a.policyVersion !== b.policyVersion ||
    a.scope !== b.scope
  )
    return false;
  return (["members", "decisions"] as const).every(
    (key) =>
      a[key].length === b[key].length &&
      a[key].every(
        (r, i) =>
          r.objectId === b[key][i].objectId &&
          r.revision === b[key][i].revision,
      ),
  );
}
