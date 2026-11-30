import type { EvidenceRef, MemoryRecord, MemoryRef } from "./context-layer";
import type { InspectFutureHandover } from "./future-handover";
export interface AcceptanceSourceChoice {
  sourceId: string;
  issuerId: string;
  principalId: string | null;
  acceptedAt: string | null;
  effectiveAt: string;
  expiresAt: string;
  status: "stored" | "retired" | "consumed" | "related_history";
  originalDigest: string;
}
export interface AcceptanceSourceList {
  policyVersion: "handover-acceptance-sources-1";
  scope: string;
  target: MemoryRef;
  member: MemoryRef;
  contextId: string;
  writeEpoch: number;
  sources: AcceptanceSourceChoice[];
  complete: true;
}
export interface AcceptancePreviewDetails {
  input: InspectFutureHandover;
  target: MemoryRecord;
  member: MemoryRecord;
  originalResponsible: MemoryRecord;
  differentDecision: MemoryRecord;
  sources: EvidenceRef[];
  sourceId: string;
  issuerId: string;
  principalId: string;
  originalBase64: string;
  originalDigest: string;
  effectiveAt: string;
  acceptedAt: string;
}
export interface AcceptancePreview {
  policyVersion: "handover-acceptance-preview-1";
  status: string;
  purpose: "acceptance_review_only";
  permission: "none";
  canApply: false;
  reason?: string;
  validUntil?: string;
  preview?: AcceptancePreviewDetails;
}
export function acceptanceExplanation(reason: string | undefined) {
  const messages: Record<string, string> = {
    provider_unavailable: "受信来源尚未连接，不能登记接手。原义务保留。",
    source_unavailable: "来源暂未返回有效的当前依据，请重新核验。原义务保留。",
    signed_material_expired:
      "原签名凭据的有效期已结束，需要来源提供新的完整凭据。",
    acceptance_already_recorded:
      "这个准确事项、人物和有效时间已有承接沿革。新凭据不会生成第二项义务或续期旧支撑。",
    receipt_already_consumed:
      "这份凭据已登记接手；不会创建第二项义务，也不会刷新历史支撑。",
    original_control_material_mismatch:
      "来源角色或生命周期已改变，需要完整新版原始依据，不能沿用旧凭据。",
    semantic_conditions_incomplete:
      "当前轮次、标准、有效时间或不同主体依据尚不完整。请先核对这些条件，再重新读取。",
  };
  return (
    messages[reason ?? ""] ??
    "当前依据不可用于接手，请检查准确原文和事项条件后重新读取。"
  );
}
export function originalReceiptBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  if (!bytes.length || bytes.length > 16384)
    throw Error("请粘贴完整业务凭据，最多16 KiB。");
  const value = JSON.parse(text);
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !value.payload ||
    typeof value.signature !== "string"
  )
    throw Error("请粘贴包含payload和原signature的完整业务凭据。");
  return btoa(String.fromCharCode(...bytes));
}
export function receiptOriginalText(base64: string): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
  );
}
