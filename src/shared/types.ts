export type Scope = "personal" | "work" | `project:${string}`;
export type ItemKind =
  "preference" | "fact" | "project" | "relationship" | "commitment" | "episode";
export type ItemStatus =
  "active" | "open" | "done" | "cancelled" | "superseded" | "disputed";
export interface Actor {
  ownerId: string;
  scopes: string[];
  operations: string[];
  clientId?: string;
  grantId?: string;
  dataContract?: "pcl-v2";
  resource?: string;
  tokenHash?: string;
}
export interface Source {
  id: string;
  ownerId: string;
  title: string;
  content: string;
  scope: string;
  capturedAt: string;
  contentHash: string;
  status: string;
}
export interface ContextItem {
  id: string;
  ownerId: string;
  kind: ItemKind;
  subject: string;
  value: string;
  scope: string;
  status: ItemStatus;
  evidenceKind: string;
  sourceIds: string[];
  evidenceQuote?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  updatedAt: string;
  revision: number;
}
export interface Proposal {
  id: string;
  itemId?: string | null;
  operation: string;
  payload: Record<string, unknown>;
  status: string;
  createdAt: string;
  reason?: string;
}
export interface Job {
  id: string;
  sourceId: string;
  status: string;
  attempts: number;
  error?: string | null;
  createdAt: string;
}
export interface ContextPack {
  task: string;
  content: string;
  items: ContextItem[];
  generatedAt: string;
  revision: number;
  approximateTokens: number;
  omittedCount: number;
}
export interface ImportInput {
  title: string;
  content: string;
  scope: string;
  idempotencyKey?: string;
}
export interface ItemInput {
  kind: ItemKind;
  subject: string;
  value: string;
  scope: string;
  sourceIds?: string[];
  evidenceQuote?: string;
  evidenceKind?: string;
  status?: ItemStatus;
  validFrom?: string | null;
  validUntil?: string | null;
}
export interface UpdateInput {
  itemId?: string;
  operation: "create" | "update";
  value?: string;
  status?: ItemStatus;
  scope?: string;
  kind?: ItemKind;
  subject?: string;
  sourceIds?: string[];
  evidenceQuote?: string;
  evidenceKind?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  baseRevision?: number;
  idempotencyKey: string;
}
export interface Grant {
  id: string;
  clientId: string;
  clientName: string;
  scopes: string[];
  operations: string[];
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt?: string | null;
  dataContract?: "legacy" | "pcl-v2";
}
export interface Dashboard {
  items: ContextItem[];
  sources: Source[];
  proposals: Proposal[];
  jobs: Job[];
  revision: number;
  usage: { used: number; limit: number };
  extractionMode: string;
}
