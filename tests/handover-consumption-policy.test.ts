import { it, expect } from "vitest";
import type { MemoryRecord, FutureTerms } from "../src/shared/context-layer";
import type { IdentityView } from "../src/shared/identity";
import {
  assessHandoverConsumptionSemantics,
  type ConsumptionEffect,
} from "../src/server/context-layer/handover-consumption-policy";
import { handoverTermsHash } from "../src/server/context-layer/handover-evidence";
import {
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
function fixture() {
  const now = new Date("2026-10-14T03:00:00Z"),
    memberRef = { objectId: "mem-new", revision: 1 },
    original = {
      type: "member_ref" as const,
      objectId: "mem-original",
      revision: 1,
    };
  const terms: FutureTerms = {
    project: null,
    responsible: { entity: original, attribution: "other" },
    recipient: null,
    deliverable: "【合成】交付物",
    completionCriterion: "【合成】原标准",
    completionEvidence: "unresolved",
    occurrence: "explicit-round",
    strength: "plan",
    changeAuthority: "agreement_required",
    time: null,
    handoverBasis: {
      policyVersion: "future-handover-report-1",
      member: memberRef,
      decisionEvent: { objectId: "mem-report", revision: 1 },
      effectiveAt: "2026-10-14T02:59:00Z",
      acceptance: "unresolved",
      originalRelease: "unresolved",
      releaseCondition: "【合成】条件",
      evidenceKind: "user_report",
      independentVerification: false,
    },
  };
  const target: MemoryRecord = {
    id: "mem-future",
    scope: "work",
    revision: 2,
    payload: {
      kind: "future_item",
      subject: "【合成】事项",
      value: "【合成】当前来源",
      status: "open",
      dueAt: null,
      terms,
      epistemicKind: "reported",
      confidence: { band: "medium", reasons: ["synthetic"] },
    },
    sourceRefs: [],
    derivedFrom: [],
    commitSequence: 8,
    dependenciesValid: true,
    superseded: false,
  };
  const member: MemoryRecord = {
    ...target,
    id: memberRef.objectId,
    revision: 1,
    payload: {
      kind: "entity",
      entityType: "person",
      label: "【合成】相同名字",
      identityStatus: "source_local",
      epistemicKind: "reported",
      confidence: { band: "medium", reasons: ["synthetic"] },
    },
  };
  const payload: HandoverBusinessPayload = {
    policyVersion: "handover-business-evidence-1",
    receiptId: "synthetic",
    issuerId: "issuer",
    keyId: "key",
    ownerId: "owner",
    scope: "work",
    target: { objectId: target.id, revision: target.revision },
    termsHash: handoverTermsHash(terms),
    originalResponsibleHash: handoverOriginalResponsibleHash(terms.responsible),
    member: memberRef,
    effectiveAt: terms.handoverBasis!.effectiveAt,
    issuedAt: "2026-10-14T02:59:00Z",
    expiresAt: "2026-10-14T04:00:00Z",
    acceptance: {
      effect: "accept_new_obligation",
      principalId: "synthetic-account",
      acceptedAt: "2026-10-14T02:59:00Z",
    },
  };
  const identity: IdentityView = {
    policyVersion: "identity-scope-1",
    scope: "work",
    complete: true,
    groups: [],
    conflicts: [],
    exclusions: [
      {
        decision: { objectId: "mem-difference", revision: 3 },
        members: [{ ...original }, { ...memberRef }],
      },
    ],
    unknowns: [],
  };
  const assess = (effects: ConsumptionEffect[] = ["accept_new_obligation"]) =>
    assessHandoverConsumptionSemantics(
      target,
      member,
      payload,
      identity,
      effects,
      now,
    );
  const rebind = () => {
    payload.termsHash = handoverTermsHash(terms);
    payload.originalResponsibleHash = handoverOriginalResponsibleHash(
      terms.responsible,
    );
  };
  return {
    now,
    target,
    member,
    payload,
    identity,
    terms,
    original,
    memberRef,
    assess,
    rebind,
  };
}
it("matching exact scope/version semantics proposes a new obligation while keeping the old one", () => {
  const f = fixture(),
    before = structuredClone(f.target);
  const r = f.assess();
  expect(r).toMatchObject({
    complete: true,
    canApply: false,
    permission: "none",
    sourceAuthentication: "not_checked",
    atomicCommitImplemented: false,
    originalObligation: "retained",
  });
  expect(r.items[0]).toMatchObject({
    status: "matching_source_semantics",
    proposedRelationship: {
      kind: "independent_obligation_acceptance",
      differentDecision: { objectId: "mem-difference", revision: 3 },
    },
  });
  expect(f.target).toEqual(before);
});
it("two technical IDs or an unchanged name do not prove distinct subjects", () => {
  const f = fixture();
  f.identity.exclusions = [];
  expect(f.assess().items[0].reasons).toContain(
    "different_subject_basis_required",
  );
});
it("different-subject decision must bind exact current member revisions", () => {
  const f = fixture();
  f.identity.exclusions[0].members[1].revision = 2;
  expect(f.assess().items[0].reasons).toContain(
    "different_subject_basis_required",
  );
});
it("ambiguous different-subject support is not chosen by the first or latest row", () => {
  const f = fixture();
  f.identity.exclusions.push({
    ...f.identity.exclusions[0],
    decision: { objectId: "another", revision: 8 },
  });
  expect(f.assess().items[0].reasons).toContain(
    "different_subject_basis_required",
  );
});
it.each(["personal", "incomplete"])(
  "scope identity cannot be borrowed from %s",
  (mode) => {
    const f = fixture();
    if (mode === "personal") f.identity.scope = "personal";
    else f.identity.complete = false;
    expect(f.assess().items[0].reasons).toContain("identity_view_incomplete");
  },
);
it("same member is not a new subject", () => {
  const f = fixture();
  f.terms.responsible.entity = { type: "member_ref", ...f.memberRef };
  f.rebind();
  expect(f.assess().items[0].reasons).toContain(
    "same_subject_no_new_obligation",
  );
});
it("same group or conflict stops both members' subject transfer", () => {
  const f = fixture();
  f.identity.groups = [
    {
      ref: {
        type: "group_ref",
        policyVersion: "identity-scope-1",
        scope: "work",
        members: [f.original, f.memberRef],
        decisions: [],
      },
      representative: f.original,
      label: "synthetic",
    },
  ];
  expect(f.assess().items[0].reasons).toContain(
    "identity_conflict_or_same_subject",
  );
});
it("unresolved source group cannot be represented by the first member", () => {
  const f = fixture();
  f.terms.responsible.entity = null;
  f.terms.responsible.attribution = "unresolved";
  f.rebind();
  expect(f.assess().items[0].reasons).toContain(
    "original_individual_subject_unresolved",
  );
});
it.each(["deliverable", "criterion", "round"])(
  "missing current %s remains blocked",
  (field) => {
    const f = fixture();
    if (field === "deliverable") f.terms.deliverable = null;
    if (field === "criterion") f.terms.completionCriterion = null;
    if (field === "round") f.terms.occurrenceStatus = "unresolved";
    f.rebind();
    expect(f.assess().complete).toBe(false);
  },
);
it("future effective time is not made current by a signed acceptance claim", () => {
  const f = fixture();
  f.payload.effectiveAt = "2026-10-14T03:30:00Z";
  f.terms.handoverBasis!.effectiveAt = f.payload.effectiveAt;
  f.rebind();
  expect(f.assess().items[0].reasons).toContain("effective_time_pending");
});
it("a closed or retired target cannot be consumed", () => {
  const f = fixture();
  if (f.target.payload.kind !== "future_item") throw Error();
  f.target.payload.status = "done";
  f.target.dependenciesValid = false;
  expect(f.assess().items[0].reasons).toContain("target_not_current_open");
});
it("precise old F, full terms and member bindings are not replaced by current names", () => {
  const f = fixture();
  f.payload.target.revision = 1;
  expect(f.assess().items[0].reasons).toContain("binding_mismatch");
});
it("release source claim and local condition matching cannot declare a current authorized standard", () => {
  const f = fixture();
  f.payload.originalRelease = {
    effect: "release_original_obligation",
    principalId: "synthetic-releaser",
    criterion: "【合成】条件",
    criterionHash: handoverReleaseCriterionHash("【合成】条件"),
    condition: "condition_satisfied",
    satisfiedAt: "2026-10-14T02:59:00Z",
    evidence: [
      {
        sourceId: "synthetic-proof",
        revision: 1,
        digest: "a".repeat(64),
        statement: "【合成】条件满足",
      },
    ],
  };
  const r = f.assess(["accept_new_obligation", "release_original_obligation"]);
  expect(r.items[0].status).toBe("matching_source_semantics");
  expect(r.items[1].reasons).toEqual([
    "release_standard_declaration_unavailable",
  ]);
  expect(r.complete).toBe(false);
  expect(r.originalObligation).toBe("retained");
});
it("missing release is independent from matching acceptance", () => {
  const f = fixture(),
    r = f.assess(["accept_new_obligation", "release_original_obligation"]);
  expect(r.items[0].status).toBe("matching_source_semantics");
  expect(r.items[1].reasons).toContain("release_claim_missing");
});
it("effect choice is explicit and duplicate choices are rejected", () => {
  const f = fixture();
  expect(() => f.assess([])).toThrow();
  expect(() =>
    f.assess(["accept_new_obligation", "accept_new_obligation"]),
  ).toThrow();
});
