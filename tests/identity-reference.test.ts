import { describe, it, expect } from "vitest";
import {
  sameGroupReference,
  type IdentityGroupRef,
} from "../src/shared/identity";
const reference: IdentityGroupRef = {
  type: "group_ref",
  policyVersion: "identity-scope-1",
  scope: "work",
  members: [
    { objectId: "member-a", revision: 1 },
    { objectId: "member-b", revision: 2 },
  ],
  decisions: [{ objectId: "decision", revision: 3 }],
};
describe("complete group references across storage and preview", () => {
  it("accepts the real JSONB property order without dropping any version", () => {
    const stored = {
      type: reference.type,
      scope: reference.scope,
      members: reference.members,
      decisions: reference.decisions,
      policyVersion: reference.policyVersion,
    };
    expect(JSON.stringify(stored)).not.toBe(JSON.stringify(reference));
    expect(sameGroupReference(stored, reference)).toBe(true);
  });
  it.each([
    "scope",
    "member_version",
    "decision_version",
    "missing_member",
    "missing_decision",
    "member_order",
  ])("refuses %s even when names could match", (kind) => {
    const altered = structuredClone(reference);
    if (kind === "scope") altered.scope = "personal";
    if (kind === "member_version") altered.members[1].revision++;
    if (kind === "decision_version") altered.decisions[0].revision++;
    if (kind === "missing_member") altered.members.pop();
    if (kind === "missing_decision") altered.decisions.pop();
    if (kind === "member_order") altered.members.reverse();
    expect(sameGroupReference(reference, altered)).toBe(false);
  });
  it("refuses absent references", () => {
    expect(sameGroupReference(reference, undefined)).toBe(false);
  });
});
