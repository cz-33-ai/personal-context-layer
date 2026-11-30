import type { EvidenceRef, MemoryRecord, MemoryRef } from "./context-layer";
import type { InspectFutureHandover } from "./future-handover";
export type AcceptanceSupportReviewResult = {
  policyVersion: "acceptance-support-review-1";
  purpose: "acceptance_support_review_only";
  status: string;
  permission: "none";
  canApply: false;
  qualificationRegistered: false;
  reason?: string;
  validUntil?: string;
  preview?: {
    input: InspectFutureHandover;
    role: "historical_effect_not_current";
    original: MemoryRecord;
    future: MemoryRecord;
    event: MemoryRecord;
    member: MemoryRecord;
    differentDecision: MemoryRecord;
    originalResponsible: MemoryRecord;
    sources: EvidenceRef[];
    sourceId: string;
    originalBase64: string;
    originalDigest: string;
  };
};
export interface AcceptanceSupportChoice {
  future: MemoryRef;
  event: MemoryRef;
  subject: string;
  acceptedAt: string;
  effectiveAt: string;
  firstEvidenceWindow: { observedAt: string; validUntil: string };
  support:
    | "first_window_current"
    | "independent_support_current"
    | "historical_effect_not_current";
}
export interface AcceptanceSupportChoices {
  policyVersion: "acceptance-support-effects-1";
  purpose: "historical_effect_selection_only";
  permission: "none";
  canApply: false;
  complete: true;
  input: InspectFutureHandover;
  effects: AcceptanceSupportChoice[];
}
export type AcceptanceSupportCommand =
  import("./acceptance-support-command").RegisterAcceptanceSupport;
export interface AcceptanceSupportRegistration {
  policyVersion: "existing-acceptance-support-1";
  purpose: "existing_effect_current_support_only" | "history_locator_only";
  status: string;
  permission: "none";
  canApply: false;
  supportId?: string;
  registeredAt?: string;
  validUntil?: string;
  reason?: string;
}

export interface AcceptanceSupportOriginal {
  policyVersion: "acceptance-support-original-1";
  purpose: "historical_effect_comparison_only";
  permission: "none";
  canApply: false;
  qualificationRegistered: false;
  comparison: NonNullable<AcceptanceSupportReviewResult["preview"]>;
}
