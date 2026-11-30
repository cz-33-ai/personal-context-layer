import type { GroupUsePayload } from "./group-use";
import type { TextRange, MentionBindingPayload } from "./mentions";
import type { IdentityDecisionPayload, IdentityView } from "./identity";
import type { OutcomeView } from "./outcome";
/** Stage A contract: normalized synthetic captures, not an ASR/device protocol. */
export interface CaptureInput {
  captureId?: string;
  baseRevision?: number;
  streamId: string;
  sequence: number;
  scope: string;
  text: string;
  occurredAt: string | null;
  speaker: "user" | "other" | "unknown";
  sourceLocator?: { startMs: number; endMs: number };
  idempotencyKey: string;
}

export interface CaptureRecord {
  id: string;
  scope: string;
  revision: number;
  ownerDecision?: true;
  audioOrigin?: { audioId: string; revision: number; current: boolean };
  data: Omit<CaptureInput, "captureId" | "baseRevision" | "idempotencyKey">;
}

export interface MemoryRef {
  objectId: string;
  revision: number;
}
export interface EvidenceRef {
  captureId: string;
  revision: number;
  quote: string;
  textRange?: TextRange;
}
/** Exact original signed source; never a Capture quote or a reusable permit. */
export interface BusinessSourceEvidenceRef {
  kind: "business_source";
  sourceId: string;
  originalDigest: string;
  payloadDigest: string;
  issuerId: string;
  claim: "accept_new_obligation";
  principalId: string;
  acceptedAt: string;
  effectiveAt: string;
  target: MemoryRef;
  member: MemoryRef;
  differentDecision: MemoryRef;
  termsHash: string;
  originalResponsibleHash: string;
  controls: {
    authority: { key: string; anchor: string; version: number; digest: string };
    lifecycle: { key: string; anchor: string; version: number; digest: string };
  };
  observedAt: string;
  validUntil: string;
}
export interface StandardSourceEvidenceRef {
  kind: "standard_source";
  claim: "declare_original_release_standard";
  sourceId: string;
  originalDigest: string;
  payloadDigest: string;
  issuerId: string;
  keyId: string;
  target: MemoryRef;
  member: MemoryRef;
  termsHash: string;
  originalResponsibleHash: string;
  effectiveAt: string;
  standardRevision: number;
  declarerPrincipalId: string;
  releasePrincipalId: string;
  releaseCriterionHash: string;
  completionCriterionHash: string;
  control: { key: string; anchor: string; version: number; digest: string };
  declaredAt: string;
  observedAt: string;
  validUntil: string;
}
export interface ReleaseSourceEvidenceRef {
  kind: "business_release_source";
  claim: "release_original_obligation";
  sourceId: string;
  originalDigest: string;
  payloadDigest: string;
  issuerId: string;
  keyId: string;
  target: MemoryRef;
  member: MemoryRef;
  termsHash: string;
  originalResponsibleHash: string;
  effectiveAt: string;
  principalId: string;
  criterionHash: string;
  satisfiedAt: string;
  conditionAnchors: { sourceId: string; revision: number; digest: string }[];
  controls: BusinessSourceEvidenceRef["controls"];
  standard: {
    sourceId: string;
    originalDigest: string;
    payloadDigest: string;
    control: StandardSourceEvidenceRef["control"];
  };
  observedAt: string;
  validUntil: string;
}
export interface ObligationRelease {
  policyVersion: "handover-release-1";
  original: MemoryRef;
  evidence: MemoryRef;
  member: MemoryRef;
  effectiveAt: string;
  satisfiedAt: string;
  independentBusinessFactVerification: false;
}
export type SourceEvidenceRef =
  | import("../server/context-layer/acceptance-amendment-evidence-schema").AmendmentEffectSource
  | BusinessSourceEvidenceRef
  | StandardSourceEvidenceRef
  | ReleaseSourceEvidenceRef;
export interface ObligationAcceptance {
  policyVersion: "handover-acceptance-1";
  original: MemoryRef;
  evidence: MemoryRef;
  member: MemoryRef;
  differentDecision: MemoryRef;
  effectiveAt: string;
  originalObligation: "retained";
  independentBusinessFactVerification: false;
}
export interface Confidence {
  band: "low" | "medium" | "high";
  reasons: string[];
}
/** A versioned member, never a name-based group reference. */
export interface EntityRef extends MemoryRef {
  type: "member_ref";
}
export interface TimeInput {
  expression: string;
  source: EvidenceRef;
  timezone: string | null;
  anchor: MemoryRef | null;
}
export interface TimeInterpretation extends TimeInput {
  policyVersion: "fixed-offset-1";
  status: "resolved" | "unresolved";
  precision: "date" | "minute" | "unknown";
  localDate: string | null;
  instant: string | null;
  reasons: string[];
}
export interface FutureTerms {
  handoverBasis?: import("./future-handover").FutureHandoverBasis;
  requirementsBasis?: import("./future-requirements").FutureRequirementsBasis;
  project: EntityRef | null;
  responsible: {
    entity: EntityRef | null;
    attribution: "self" | "other" | "unresolved";
    basis?: import("./future-responsibility").FutureResponsibilityBasis;
  };
  recipient: EntityRef | null;
  deliverable: string | null;
  completionCriterion: string | null;
  completionEvidence?: "user_report" | "verified_receipt" | "unresolved";
  occurrence: string;
  strength: "intention" | "plan" | "commitment" | "expectation" | "unresolved";
  occurrenceStatus?: "unresolved";
  changeAuthority: "self" | "agreement_required" | "unresolved";
  time: TimeInterpretation | null;
}
export interface FutureTransition {
  kind: "source_correction" | "real_change";
  prior: MemoryRef;
}
export interface FutureProposal {
  intent: "change" | "unclear";
  status: "needs_target" | "needs_classification";
  terms: FutureTerms;
  reasons: string[];
}
/** Read-only review; even a singleton requires an explicit owner-selected reference. */
export interface FutureTargetReview {
  scope: string;
  proposal: MemoryRef;
  token: string;
  complete: boolean;
  selection: "explicit_target_required";
  candidates: MemoryRecord[];
}
/** Internal owner operation. A review token grants no write authority. */
export interface ResolveFutureDeadline {
  scope: string;
  proposal: MemoryRef;
  reviewToken: string;
  target: MemoryRef;
  mode: "real_change" | "pending_agreement";
  userEvent: MemoryRef;
  time: TimeInput;
  idempotencyKey: string;
}
export interface FutureResolutionReceipt {
  resolution: CommitReceipt;
  result: CommitReceipt;
}
export type MemoryPayload =
  | GroupUsePayload
  | MentionBindingPayload
  | IdentityDecisionPayload
  | {
      kind: "event";
      title: string;
      text: string;
      occurredAt: string | null;
      attribution: "user" | "other" | "unknown";
      interpretationCorrection?: import("./acceptance-interpretation-correction").AcceptanceInterpretationCorrection;
    }
  | {
      kind: "assertion";
      subject: string;
      facet: "project_phase" | "constraint" | "fact";
      futureProposal?: FutureProposal;
      value: string;
      validFrom: string | null;
      validUntil: string | null;
      epistemicKind: "reported" | "inferred";
      confidence: Confidence;
    }
  | {
      kind: "entity";
      entityType: "person" | "project";
      label: string;
      identityStatus?: "source_local";
      mention?: EvidenceRef;
      epistemicKind: "reported" | "inferred";
      confidence: Confidence;
    }
  | {
      kind: "future_change";
      subject: string;
      value: string;
      target: MemoryRef;
      proposedTerms: FutureTerms;
      status: "pending_agreement";
      epistemicKind: "reported" | "inferred";
      confidence: Confidence;
    }
  | {
      kind: "future_item";
      subject: string;
      value: string;
      dueAt: string | null;
      status: "open" | "done" | "cancelled" | "released";
      epistemicKind: "reported" | "inferred";
      confidence: Confidence;
      terms?: FutureTerms;
      acceptance?: ObligationAcceptance;
      amendment?: import("../server/context-layer/acceptance-amendment-evidence-schema").ObligationAmendment;
      release?: ObligationRelease;
      lineage?: FutureTransition;
      completion?: {
        kind: "user_report";
        target: MemoryRef;
        criterion: string;
        resultEvent: MemoryRef;
        operationId: string;
        independentVerification: false;
      };
    };

export interface MemoryWrite {
  objectId?: string;
  baseRevision?: number;
  scope: string;
  payload: MemoryPayload;
  sourceRefs: EvidenceRef[];
  derivedFrom: MemoryRef[];
  idempotencyKey: string;
  transition?: FutureTransition;
}
export interface MemoryRecord {
  id: string;
  scope: string;
  revision: number;
  payload: MemoryPayload;
  sourceRefs: EvidenceRef[];
  sourceEvidence?: SourceEvidenceRef[];
  derivedFrom: MemoryRef[];
  commitSequence: number;
  dependenciesValid: boolean;
  superseded: boolean;
}
export interface CommitReceipt {
  sequence: number;
  entityId: string;
  revision: number;
  duplicate: boolean;
}

export interface StateEntry {
  key: "active_focus" | "active_constraints" | "open_loops" | "pending_changes";
  subject: string;
  value: string;
  epistemicKind: "reported" | "inferred";
  confirmation: "unconfirmed";
  confidence: Confidence;
  validUntil: string | null;
  dueAt: string | null;
  overdue: boolean;
  ref: MemoryRef;
  terms?: FutureTerms;
  acceptance?: ObligationAcceptance;
  amendment?: import("../server/context-layer/acceptance-amendment-evidence-schema").ObligationAmendment;
  release?: ObligationRelease;
  target?: MemoryRef;
}
export interface StateSnapshot {
  identity?: IdentityView;
  scope: string;
  memorySequence: number;
  revision: number;
  projectorVersion: string;
  assessedAt: string;
  entries: StateEntry[];
  omittedCount: number;
  unknowns: string[];
}
export interface ContextRequest {
  task: string;
  scope: string;
  budget?: number;
}
export interface WorkingContext {
  identity?: IdentityView;
  contextId: string;
  task: string;
  scope: string;
  asOf: string;
  memorySequence: number;
  stateRevision: number;
  stateBasedOnMemorySequence: number;
  coverage: "ready" | "partial" | "insufficient_budget";
  content: string;
  selectedRefs: MemoryRef[];
  unknowns: string[];
  approximateTokens: number;
  budgetRequirement?: {
    requested: number;
    estimatedMinimum: number;
    basis: "unicode-json-1";
  };
}

/** Publication contract: no owner-wide sequence or lifecycle counter is exposed. */
export interface ContextPreparationRequest extends ContextRequest {
  requiredFuture?: import("./task-requirements").FutureTaskRequirement[];
  requiredMemory?: MemoryRef;
  requiredInputs?: InputWaitReference;
}
export interface AudioInputReference {
  audioId: string;
  revision: number;
}
export interface InputWaitReference {
  waitId: string;
  waitToken: string;
}
export interface TextInputReference {
  captureId: string;
  revision: number;
}
export type InputBoundary =
  | {
      stage: "first_memory_processing";
      processorVersion: "audio-v3";
      inputs: AudioInputReference[];
    }
  | {
      stage: "first_memory_processing";
      processorVersion: "text-candidates-1";
      inputs: TextInputReference[];
    };
export interface InputProcessingProgress {
  source: AudioInputReference | TextInputReference;
  status: "processing" | "ready" | "superseded" | "blocked";
  reason: string | null;
  resumeAt: string | null;
  replacement?: AudioInputReference | TextInputReference;
  result?: "memory_created" | "no_memory";
  memoryRefs?: MemoryRef[];
}
export type InputWaitResult =
  | { status: "expired" }
  | {
      status: "ready" | "processing" | "superseded" | "blocked";
      boundary: InputBoundary;
      expiresAt: string;
      progress: InputProcessingProgress[];
    };
export interface ContextReadReference {
  contextId: string;
  freshnessToken: string;
}
export interface PublishedContext extends ContextReadReference {
  taskAssessment?: import("./task-requirements").TaskAssessment;
  identity?: IdentityView;
  scope: string;
  asOf: string;
  expiresAt: string;
  coverage: WorkingContext["coverage"];
  freshness: "current";
  selectionPolicy: "whole_scope_conservative";
  coverageBasis: "scope_material_only";
  outcomes: OutcomeView[];
  closedItems: {
    ref: MemoryRef;
    subject: string;
    criterion: string;
    evidenceKind: "user_report";
    resultEvent: MemoryRef;
    independentVerification: false;
  }[];
  queryComplete: boolean;
  content: string;
  selectedRefs: MemoryRef[];
  unknowns: string[];
  budgetBasis: "unicode-json-1";
  approximateTokens: number;
  budgetRequirement?: {
    requested: number;
    estimatedMinimum: number;
    basis: "unicode-json-1";
  };
  inputBoundary?: InputBoundary;
}
export type ContextPreparationResult =
  | { status: "prepared"; context: PublishedContext }
  | { status: "processing"; reason: "required_memory_not_reached" }
  | {
      status: "processing" | "superseded" | "blocked" | "expired";
      reason: "required_inputs_not_ready";
      inputWait: InputWaitResult;
    };
export interface ContextValidation {
  taskAssessment?: import("./task-requirements").TaskAssessment;
  status: "current" | "stale" | "expired";
}
