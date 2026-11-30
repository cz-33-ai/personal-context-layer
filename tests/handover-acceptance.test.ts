import { it, expect } from "vitest";
import {
  originalReceiptBase64,
  receiptOriginalText,
  acceptanceExplanation,
} from "../src/shared/handover-acceptance";
it("manual original input preserves UTF8 bytes, whitespace and repeated source names", () => {
  const raw =
    '  {\n "payload":{"description":"【合成】小林与小林 😀"}, "signature":"synthetic"\n}\n';
  expect(receiptOriginalText(originalReceiptBase64(raw))).toBe(raw);
  expect(Buffer.from(originalReceiptBase64(raw), "base64")).toEqual(
    Buffer.from(raw, "utf8"),
  );
});
it("bounded manual input refuses oversized bytes, incomplete and invalid receipts", () => {
  for (const raw of [
    "",
    "[]",
    "{}",
    "invalid",
    JSON.stringify({
      payload: { description: "汉".repeat(6000) },
      signature: "synthetic",
    }),
  ])
    expect(() => originalReceiptBase64(raw)).toThrow();
});
it("unavailable or consumed preview directs rechecking without implying responsibility cancellation", () => {
  expect(acceptanceExplanation("provider_unavailable")).toContain("原义务保留");
  expect(acceptanceExplanation("receipt_already_consumed")).toContain(
    "不会创建第二项义务",
  );
});
