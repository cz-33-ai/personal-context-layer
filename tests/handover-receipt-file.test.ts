import { describe, it, expect } from "vitest";
import {
  parseHandoverReceiptText,
  handoverEvidenceDeadline,
  handoverEvidenceExplanation,
} from "../src/shared/handover-receipt-file";
import type { HandoverReceiptRecordResult } from "../src/shared/handover-evidence";
const receipt = {
  payload: {
    policyVersion: "handover-source-receipt-1",
    receiptId: "synthetic",
    issuerId: "synthetic-source",
    keyId: "synthetic-key",
    ownerId: "synthetic-owner",
    scope: "work",
    target: { objectId: "mem_synthetic", revision: 1 },
    termsHash: "a".repeat(64),
    effectiveAt: "2026-10-13T09:00:00+08:00",
    issuedAt: "2026-10-13T08:00:00+08:00",
    expiresAt: "2026-10-13T10:00:00+08:00",
    acceptance: {
      principalId: "synthetic-account",
      member: { objectId: "mem_person", revision: 1 },
    },
  },
  signature: "A".repeat(86),
};
describe("bounded owner handover receipt file", () => {
  it("parses the complete source envelope without installing trust or claiming signature verification", () => {
    expect(parseHandoverReceiptText(JSON.stringify(receipt))).toEqual(receipt);
  });
  it.each([
    null,
    [],
    {},
    { ...receipt, publicKey: "not-uploadable" },
    { ...receipt, payload: { ...receipt.payload, grant: "not-uploadable" } },
    { ...receipt, payload: { ...receipt.payload, acceptance: undefined } },
    { ...receipt, signature: "not-base64url" },
    {
      ...receipt,
      payload: {
        ...receipt.payload,
        target: { objectId: "mem_synthetic", revision: 0 },
      },
    },
  ])("rejects malformed or trust-bearing input %j", (value) => {
    expect(() => parseHandoverReceiptText(JSON.stringify(value))).toThrow(
      "格式",
    );
  });
  it("counts UTF-8 bytes rather than JavaScript characters and rejects oversized whole evidence", () => {
    expect(() =>
      parseHandoverReceiptText(
        JSON.stringify({
          ...receipt,
          payload: {
            ...receipt.payload,
            originalRelease: {
              principalId: "synthetic-releaser",
              condition: "中".repeat(6000),
            },
          },
        }),
      ),
    ).toThrow("容量");
  });
  it("rejects invalid JSON and does not expose raw private content in errors", () => {
    expect(() =>
      parseHandoverReceiptText('{"private":"synthetic-private'),
    ).toThrow("签名凭据");
  });
});
describe("observation UI expiry and actionable blocked states", () => {
  const matched: HandoverReceiptRecordResult = {
    policyVersion: "handover-source-check-1",
    status: "matched_source_claims",
    permission: "none",
    canApply: false,
    validUntil: "2026-10-13T10:00:30Z",
  };
  it("takes the initial record deadline, never the refreshed check deadline", () => {
    expect(
      handoverEvidenceDeadline({
        ...matched,
        record: {
          policyVersion: "handover-receipt-observation-1",
          purpose: "authentication_observation_only",
          issuerId: "synthetic",
          receiptId: "synthetic",
          status: "already_recorded",
          observedAt: "2026-10-13T10:00:00Z",
          expiresAt: "2026-10-13T10:00:10Z",
        },
      }),
    ).toBe(Date.parse("2026-10-13T10:00:10Z"));
  });
  it.each([
    null,
    { ...matched, status: "blocked" as const },
    { ...matched, status: "unavailable" as const },
    { ...matched, validUntil: undefined },
    { ...matched, validUntil: "invalid" },
  ])("does not give a successful deadline to %j", (r) => {
    expect(handoverEvidenceDeadline(r)).toBeNull();
  });
  it("explains unavailable without reporting success", () => {
    expect(handoverEvidenceExplanation("provider_unavailable")).toContain(
      "尚未连接",
    );
  });
  it("keeps conflicts separate from retirement and no default success", () => {
    expect(handoverEvidenceExplanation("receipt_conflict")).toContain(
      "不要覆盖",
    );
    expect(handoverEvidenceExplanation("receipt_retired")).toContain(
      "新的凭据",
    );
    expect(handoverEvidenceExplanation(undefined)).toContain("未能");
  });
});
