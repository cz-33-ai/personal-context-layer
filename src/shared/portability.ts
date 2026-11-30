/** Complete logical archive; same-instance activation is a separate internal transaction. */
export interface PortableFile {
  path: string;
  bytes: Uint8Array;
}
export interface PortableBundle {
  files: PortableFile[];
}
export interface RestoreInspection {
  partyAssociation?: {
    purpose: string;
    permission: "none";
    canApply: false;
    activationAvailable: false;
    currentTrust: "pending";
    ownerId: string;
    restoreRunId: string;
    partyAssociationCurrent: boolean;
    materialBindingsCurrent?: boolean;
    materialBindingCount?: number;
    validUntil: string | null;
  };
  runId: string;
  status:
    | "verified_isolated"
    | "lifecycle_pending"
    | "rejected"
    | "cancelled"
    | "expired"
    | "activated";
  counts: Record<string, number>;
  active: boolean;
  expiresAt: string;
  /** Source-package window only; never activity, identity, role or dataset admission. */
  sourcePackageQualification?: {
    purpose: "source_package_current_only";
    permission: "none";
    canApply: false;
    activationAvailable: false;
    currentTrust: "pending";
    ownerId: string;
    restoreRunId: string;
    sourcePackageCurrent: boolean;
    validUntil: string | null;
  };
}
