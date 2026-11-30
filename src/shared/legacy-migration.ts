export type MigrationDisposition =
  "mapped" | "preserved_pending" | "excluded" | "conflict";
export interface LegacyMigrationReport {
  snapshotToken: string;
  checkedAt: string;
  status: "reviewable" | "blocked";
  counts: Record<string, number>;
  dispositions: Record<MigrationDisposition, number>;
  domainRecords: number;
  reviewRecords: number;
  captures: number;
  objects: number;
  blockers: string[];
  notes: string[];
  details: Array<{
    label: string;
    kind: string;
    scope: string | null;
    disposition: MigrationDisposition;
    reasons: string[];
  }>;
  detailsComplete: boolean;
}
export interface LegacyMigrationInspection {
  runId: string;
  status: "prepared_isolated" | "stale" | "cancelled" | "expired" | "activated";
  active: boolean;
  report: LegacyMigrationReport;
  expiresAt: string;
}

export interface MigrationWorkspaceStatus {
  mode: "active" | "maintenance" | "migrating";
  backend: "legacy" | "pcl";
  writeEpoch: number;
  maintenance: { token: string; epoch: number } | null;
  preparation: LegacyMigrationInspection | null;
  sources: Array<{ id: string; label: string; scope: string }>;
  items: Array<{ id: string; label: string; scope: string }>;
  moreSources: boolean;
  moreItems: boolean;
  activationAvailable: false;
}

export interface MigrationReadiness {
  status: "review_ready" | "preparation_unavailable";
  checkedAt: string;
  activationAvailable: false;
  checks: Array<{
    key: string;
    label: string;
    status: "passed" | "unavailable";
    detail: string;
  }>;
}
