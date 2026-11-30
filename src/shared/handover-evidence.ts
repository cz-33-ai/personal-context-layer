import type { MemoryRef } from "./context-layer";
import type { InspectFutureHandover } from "./future-handover";
export interface HandoverSourceReceipt {
  policyVersion: "handover-source-receipt-1";
  receiptId: string;
  issuerId: string;
  keyId: string;
  ownerId: string;
  scope: string;
  target: MemoryRef;
  termsHash: string;
  effectiveAt: string;
  issuedAt: string;
  expiresAt: string;
  acceptance?: { principalId: string; member: MemoryRef };
  originalRelease?: { principalId: string; condition: string };
}
export interface CheckHandoverEvidence extends InspectFutureHandover {
  receipt: { payload: HandoverSourceReceipt; signature: string };
}
export interface HandoverEvidenceResult {
  policyVersion: "handover-source-check-1";
  status: "matched_source_claims" | "blocked" | "unavailable";
  permission: "none";
  canApply: false;
  reason?:
    | "provider_unavailable"
    | "invalid_source"
    | "invalid_signature"
    | "binding_mismatch"
    | "principal_not_authorized"
    | "lifecycle_unavailable"
    | "control_changed"
    | "control_unregistered"
    | "receipt_retired"
    | "receipt_conflict"
    | "receipt_limit";
  checks?: {
    acceptance: "matched" | "missing";
    originalRelease: "matched" | "missing";
    effectiveTime: "pending" | "reached";
  };
  validUntil?: string;
}

/** Durable authentication observation only; never an execution or Memory grant. */
export interface HandoverReceiptRecordResult extends HandoverEvidenceResult {
  record?: {
    policyVersion: "handover-receipt-observation-1";
    purpose: "authentication_observation_only";
    issuerId: string;
    receiptId: string;
    status: "recorded" | "already_recorded" | "retired";
    observedAt: string;
    expiresAt: string;
  };
}
