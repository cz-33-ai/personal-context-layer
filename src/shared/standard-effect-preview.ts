import type { EvidenceRef, MemoryRecord } from "./context-layer";
import type { InspectFutureHandover } from "./future-handover";
export type StandardEffect =
  "declare_original_release_standard" | "release_original_obligation";
export interface StandardEffectPreview {
  policyVersion: "standard-effect-preview-1";
  purpose: "standard_effect_review_only";
  status: string;
  permission: "none";
  canApply: false;
  atomicCommitImplemented: false;
  independentBusinessFactVerification: false;
  reason?: string;
  sourceId?: string;
  acceptedAt?: string;
  validUntil?: string;
  preview?: {
    input: InspectFutureHandover;
    effect: StandardEffect;
    target: MemoryRecord;
    member: MemoryRecord;
    originalResponsible: MemoryRecord | null;
    sources: EvidenceRef[];
    business: {
      sourceId: string;
      originalBase64: string;
      originalDigest: string;
      payloadDigest: string;
    };
    standard: {
      sourceId: string;
      originalBase64: string;
      originalDigest: string;
      payloadDigest: string;
      anchor: string;
      rootDescriptor: {
        connectionId: string;
        issuerId: string;
        baseUrl: string;
        controlPublicKey: string;
      };
    };
    claims: {
      effectiveAt: string;
      declaredAt: string;
      declarerPrincipalId: string;
      releasePrincipalId: string;
      satisfiedAt: string | null;
      conditionAnchors: {
        sourceId: string;
        revision: number;
        digest: string;
      }[];
    };
    proposed: {
      originalObligation: "retained" | "released";
      independentNewObligations: "unchanged";
      completion: "not_asserted";
    };
  };
}
export interface StandardEffectMaterialList<T> {
  policyVersion: "standard-effect-material-list-1";
  purpose: "material_selection_only";
  permission: "none";
  canApply: false;
  input: InspectFutureHandover;
  materials: T[];
  complete: true;
}
export interface StandardEffectBusinessChoice {
  sourceId: string;
  issuerId: string;
  keyId: string;
  originalDigest: string;
  status: "stored" | "retired";
  effectiveAt: string;
  expiresAt: string;
  hasReleaseClaim: boolean;
}
export interface StandardEffectStandardChoice {
  sourceId: string;
  issuerId: string;
  keyId: string;
  originalDigest: string;
  status: "stored" | "retired";
  standardRevision: number;
  declaredAt: string;
  expiresAt: string;
  declarerPrincipalId: string;
  releasePrincipalId: string;
  declarationRecorded: boolean;
}
