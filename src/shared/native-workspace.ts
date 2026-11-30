import type { TextProgress } from "./text-understanding";
import type {
  CaptureRecord,
  MemoryRecord,
  StateSnapshot,
} from "./context-layer";
export interface WorkspaceRouteStatus {
  datasetId: string;
  backend: "legacy" | "pcl";
  mode: "active" | "maintenance" | "migrating";
  writeEpoch: number;
}
export interface WorkspacePage<T> {
  records: T[];
  nextAfter: string | null;
}
export interface NativeWorkspaceSnapshot {
  writeEpoch: number;
  scope: string;
  captures: WorkspacePage<CaptureRecord>;
  memories: WorkspacePage<MemoryRecord>;
  state: StateSnapshot;
  textProcessingConfigured: boolean;
  textProgress: TextProgress[];
}
export interface NativeWorkspaceScopes {
  scopes: string[];
  complete: boolean;
}

export interface WorkspaceUser {
  id: string;
  name: string;
  email: string;
  emailVerified?: boolean;
}
