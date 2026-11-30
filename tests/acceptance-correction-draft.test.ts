import { it, expect } from "vitest";
import { correctionDraft } from "../src/shared/acceptance-correction-workbench";
import type { AcceptanceCorrectionReview } from "../src/shared/acceptance-correction";
const request = (): AcceptanceCorrectionReview => ({
  input: {
    scope: "work",
    writeEpoch: 1,
    target: { objectId: "original", revision: 1 },
    member: { objectId: "person", revision: 1 },
    context: {
      contextId: "c75168b2-7014-4d7c-bf78-d95fa8a1539c",
      freshnessToken: "a".repeat(43),
    },
  },
  future: { objectId: "accepted", revision: 1 },
  intent: "record_interpretation",
  changes: [
    {
      field: "dueAt",
      expected: "2026-12-20T04:00:00Z",
      proposed: "2026-12-21T12:00:00+08:00",
    },
  ],
  statement: "本人认为日期理解有误",
});
it("correction draft preserves an explicit absolute date and permits an explicitly selected unknown", () => {
  const r = request();
  expect(correctionDraft(r)).toEqual(r);
  r.changes = [
    { field: "dueAt", expected: "2026-12-20T04:00:00Z", proposed: null },
  ];
  expect(correctionDraft(r).changes[0].proposed).toBeNull();
});
it.each([
  "same",
  "offset",
  "ambiguous",
  "duplicate",
  "empty",
  "name",
  "permit",
  "bytes",
])(
  "correction draft refuses %s without trimming, defaulting, or creating a permit",
  (fault) => {
    const r = request();
    if (fault === "same")
      r.changes = [
        { field: "deliverable", expected: "same", proposed: "same" },
      ];
    if (fault === "offset")
      r.changes = [
        {
          field: "dueAt",
          expected: "2026-12-20T04:00:00Z",
          proposed: "2026-12-20T12:00:00+08:00",
        },
      ];
    if (fault === "ambiguous")
      Object.assign(r.changes[0], { proposed: "2026-12-21T12:00:00" });
    if (fault === "duplicate") r.changes.push(r.changes[0]);
    if (fault === "empty") r.statement = " ";
    if (fault === "name")
      Object.assign(r.changes[0], {
        field: "responsible",
        expected: "a name",
        proposed: "another name",
      });
    if (fault === "permit") Object.assign(r, { qualificationId: "not-permit" });
    if (fault === "bytes") {
      r.changes = [
        {
          field: "deliverable",
          expected: "原".repeat(4000),
          proposed: "拟".repeat(4000),
        },
        {
          field: "completionCriterion",
          expected: "旧".repeat(4000),
          proposed: "新".repeat(4000),
        },
      ];
    }
    expect(() => correctionDraft(r)).toThrow();
  },
);
