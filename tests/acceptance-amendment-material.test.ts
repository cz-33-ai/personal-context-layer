import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, it, expect } from "vitest";
import type {
  MemoryRecord,
  FutureTerms,
  PublishedContext,
  MemoryRef,
} from "../src/shared/context-layer";
import type { AcceptanceSupportOriginal } from "../src/shared/acceptance-support";
import {
  acceptedTerms,
  acceptanceConfidence,
  acceptanceEventText,
  acceptanceEventTitle,
} from "../src/server/context-layer/acceptance-effect";
import {
  handoverBusinessSigningBytes,
  handoverOriginalResponsibleHash,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
import { handoverTermsHash } from "../src/server/context-layer/handover-evidence";
import { hash } from "../src/server/context-layer/common";
import {
  buildAcceptanceAmendmentBinding,
  prepareAcceptanceAmendmentMaterial,
  encodeAcceptanceAmendmentMaterial,
  acceptanceAmendmentSigningBytes,
  acceptanceAmendmentConsentSigningBytes,
  acceptanceAmendmentDigest,
  type AcceptanceAmendmentContext,
  type AcceptanceAmendmentPayload,
  type AcceptanceAmendmentEnvelope,
  type AmendmentVerificationKeys,
} from "../src/server/context-layer/acceptance-amendment-material";

const issuer = generateKeyPairSync("ed25519"),
  holder = generateKeyPairSync("ed25519"),
  authorizer = generateKeyPairSync("ed25519");
const publicPem = (key: typeof issuer) =>
  key.publicKey.export({ type: "spki", format: "pem" }).toString();
const ref = (r: MemoryRecord): MemoryRef => ({
  objectId: r.id,
  revision: r.revision,
});
const now = new Date("2026-10-20T00:00:30Z");
function fixture(samePerson = false) {
  const scope = "work",
    ownerId = "synthetic-owner",
    confidence = {
      band: "medium" as const,
      reasons: ["synthetic amendment fixture"],
    };
  const record = (
    id: string,
    payload: MemoryRecord["payload"],
    derivedFrom: MemoryRef[] = [],
    sequence = 1,
  ): MemoryRecord => ({
    id,
    scope,
    revision: 1,
    payload,
    sourceRefs: [],
    derivedFrom,
    commitSequence: sequence,
    dependenciesValid: true,
    superseded: false,
  });
  const a = record("original-person", {
      kind: "entity",
      entityType: "person",
      label: "合成原责任人",
      epistemicKind: "reported",
      confidence,
    }),
    b = record("accepted-person", {
      kind: "entity",
      entityType: "person",
      label: "合成承接人",
      epistemicKind: "reported",
      confidence,
    });
  const different = record("different", {
    kind: "identity_decision",
    usePolicy: "current_scope_view_only",
    subject: "合成来源人物",
    value: "本人认为不同",
    relation: "different_from",
    members: [ref(a), ref(b)],
    status: "active",
    decisionEvent: { objectId: "synthetic-discussion", revision: 1 },
    epistemicKind: "reported",
    confidence,
  });
  const terms: FutureTerms = {
    project: null,
    responsible: {
      entity: { type: "member_ref", ...ref(a) },
      attribution: "other",
    },
    recipient: null,
    deliverable: "合成交付物",
    completionCriterion: "合成完整标准",
    completionEvidence: "verified_receipt",
    occurrence: "synthetic-round-1",
    strength: "commitment",
    changeAuthority: "agreement_required",
    time: {
      expression: "2026-12-20 12:00+08:00",
      source: {
        captureId: "synthetic-discussion",
        revision: 1,
        quote: "旧日期",
      },
      timezone: "+08:00",
      anchor: null,
      policyVersion: "fixed-offset-1",
      status: "resolved",
      precision: "minute",
      localDate: "2026-12-20",
      instant: "2026-12-20T04:00:00Z",
      reasons: ["synthetic original date"],
    },
    handoverBasis: {
      policyVersion: "future-handover-report-1",
      member: ref(b),
      decisionEvent: { objectId: "synthetic-report", revision: 1 },
      effectiveAt: "2026-10-19T00:00:00Z",
      acceptance: "reported_accepted",
      originalRelease: "unresolved",
      releaseCondition: null,
      evidenceKind: "user_report",
      independentVerification: false,
    },
  };
  const original = record("original-future", {
    kind: "future_item",
    subject: "合成原事项",
    value: "合成任务",
    dueAt: "2026-12-20T04:00:00Z",
    status: "open",
    terms,
    epistemicKind: "reported",
    confidence,
  });
  const old: HandoverBusinessPayload = {
    policyVersion: "handover-business-evidence-1",
    receiptId: "old-receipt",
    issuerId: "synthetic-issuer",
    keyId: "old-business-key",
    ownerId,
    scope,
    target: ref(original),
    termsHash: handoverTermsHash(terms),
    originalResponsibleHash: handoverOriginalResponsibleHash(terms.responsible),
    member: ref(b),
    effectiveAt: terms.handoverBasis!.effectiveAt,
    issuedAt: "2026-10-19T00:00:01Z",
    expiresAt: "2026-10-19T01:00:00Z",
    acceptance: {
      effect: "accept_new_obligation",
      principalId: "holder-principal",
      acceptedAt: "2026-10-19T00:00:00Z",
    },
  };
  const oldRaw = Buffer.from(
    JSON.stringify({
      payload: old,
      signature: sign(
        null,
        handoverBusinessSigningBytes(old),
        issuer.privateKey,
      ).toString("base64url"),
    }),
  );
  const source = {
    kind: "business_source" as const,
    sourceId: "bizsource_00000000-0000-4000-8000-000000000001",
    originalDigest: createHash("sha256").update(oldRaw).digest("hex"),
    payloadDigest: hash(old),
    issuerId: old.issuerId,
    claim: "accept_new_obligation" as const,
    principalId: old.acceptance!.principalId,
    acceptedAt: old.acceptance!.acceptedAt,
    effectiveAt: old.effectiveAt,
    target: ref(original),
    member: ref(b),
    differentDecision: ref(different),
    termsHash: old.termsHash,
    originalResponsibleHash: old.originalResponsibleHash,
    controls: {
      authority: {
        key: "a".repeat(64),
        anchor: "b".repeat(64),
        version: 1,
        digest: "c".repeat(64),
      },
      lifecycle: {
        key: "d".repeat(64),
        anchor: "e".repeat(64),
        version: 1,
        digest: "f".repeat(64),
      },
    },
    observedAt: "2026-10-19T00:00:02Z",
    validUntil: "2026-10-19T00:00:32Z",
  };
  const event = record(
    "acceptance-event",
    {
      kind: "event",
      title: acceptanceEventTitle,
      text: acceptanceEventText,
      occurredAt: source.acceptedAt,
      attribution: "other",
    },
    [source.target, source.member, source.differentDecision],
    2,
  );
  event.sourceEvidence = [source];
  event.dependenciesValid = false;
  const future = record(
    "accepted-future",
    {
      kind: "future_item",
      subject:
        original.payload.kind === "future_item" ? original.payload.subject : "",
      value: "合成任务",
      dueAt: "2026-12-20T04:00:00Z",
      status: "open",
      terms: acceptedTerms(terms, ref(b)),
      epistemicKind: "reported",
      confidence: acceptanceConfidence(),
      acceptance: {
        policyVersion: "handover-acceptance-1",
        original: ref(original),
        evidence: ref(event),
        member: ref(b),
        differentDecision: ref(different),
        effectiveAt: source.effectiveAt,
        originalObligation: "retained",
        independentBusinessFactVerification: false,
      },
    },
    [ref(event), ref(original), ref(b), ref(different)],
    3,
  );
  future.dependenciesValid = false;
  const context = {
    contextId: "c75168b2-7014-4d7c-bf78-d95fa8a1539c",
    freshnessToken: "x".repeat(43),
    scope,
    asOf: "2026-10-20T00:00:00Z",
    expiresAt: "2026-10-20T00:01:00Z",
    freshness: "current",
    queryComplete: true,
    selectedRefs: [ref(original), ref(a), ref(b), ref(different)],
  } as PublishedContext;
  const input = {
    scope,
    writeEpoch: 1,
    target: ref(original),
    member: ref(b),
    context: {
      contextId: context.contextId,
      freshnessToken: context.freshnessToken,
    },
  };
  const origin: AcceptanceSupportOriginal = {
    policyVersion: "acceptance-support-original-1",
    purpose: "historical_effect_comparison_only",
    permission: "none",
    canApply: false,
    qualificationRegistered: false,
    comparison: {
      input,
      role: "historical_effect_not_current",
      original,
      event,
      future,
      member: b,
      differentDecision: different,
      originalResponsible: a,
      sources: [
        {
          captureId: "synthetic-discussion",
          revision: 1,
          quote: "合成原始讨论完整引文",
        },
      ],
      sourceId: source.sourceId,
      originalBase64: oldRaw.toString("base64"),
      originalDigest: source.originalDigest,
    },
  };
  const c: AcceptanceAmendmentContext = {
    ownerId,
    datasetId: "default",
    original: origin,
    context,
    changes: [
      {
        field: "dueAt",
        expected: "2026-12-20T04:00:00Z",
        proposed: "2026-12-21T12:00:00+08:00",
      },
    ],
    effectiveAt: "2026-10-20T00:00:15Z",
    holderKeyId: "holder-key",
    authorizer: {
      principalId: samePerson ? "holder-principal" : "authorizer-principal",
      keyId: samePerson ? "holder-key" : "authorizer-key",
      record: samePerson ? b : a,
    },
  };
  const binding = buildAcceptanceAmendmentBinding(c, now);
  const { requiredParties, ...rest } = binding;
  const payload: AcceptanceAmendmentPayload = {
    ...rest,
    policyVersion: "acceptance-terms-amendment-evidence-1",
    effect: "amend_same_holder_terms",
    amendmentId: "synthetic-amendment",
    keyId: "new-amendment-key",
    issuedAt: "2026-10-20T00:00:20Z",
    expiresAt: "2026-10-20T01:00:00Z",
    parties: requiredParties.map((p) => ({
      ...p,
      consentedAt: "2026-10-20T00:00:10Z",
    })),
  };
  const keys: AmendmentVerificationKeys = {
    policyVersion: "acceptance-amendment-verification-keys-1",
    issuerId: old.issuerId,
    keyId: payload.keyId,
    publicKey: publicPem(issuer),
    parties: [
      {
        principalId: "holder-principal",
        keyId: "holder-key",
        member: ref(b),
        publicKey: publicPem(holder),
      },
      ...(samePerson
        ? []
        : [
            {
              principalId: "authorizer-principal",
              keyId: "authorizer-key",
              member: ref(a),
              publicKey: publicPem(authorizer),
            },
          ]),
    ],
  };
  const signed = (p = payload): AcceptanceAmendmentEnvelope => ({
    payload: p,
    signature: sign(
      null,
      acceptanceAmendmentSigningBytes(p),
      issuer.privateKey,
    ).toString("base64url"),
    consentSignatures: p.parties
      .map((approval) => ({
        ...approval,
        signature: sign(
          null,
          acceptanceAmendmentConsentSigningBytes(p, approval),
          approval.role === "obligation_holder_consent" || samePerson
            ? holder.privateKey
            : authorizer.privateKey,
        ).toString("base64url"),
      }))
      .map(({ consentedAt: _at, ...proof }) => {
        void _at;
        return proof;
      }),
  });
  return {
    c,
    keys,
    payload,
    signed,
    raw: () => encodeAcceptanceAmendmentMaterial(signed()),
  };
}
describe("acceptance amendment complete signed material only", () => {
  it("binds all three real changes while retaining complete historical time and keeping the same holder and all other business terms", () => {
    const f = fixture(),
      previous = f.c.original.comparison.future.payload;
    if (previous.kind !== "future_item" || !previous.terms)
      throw new Error("fixture");
    f.c.changes.push(
      {
        field: "deliverable",
        expected: previous.terms.deliverable,
        proposed: "合成新交付物",
      },
      {
        field: "completionCriterion",
        expected: previous.terms.completionCriterion,
        proposed: "合成新完整标准",
      },
    );
    const { requiredParties: _parties, ...binding } =
      buildAcceptanceAmendmentBinding(f.c, now);
    void _parties;
    const p = { ...f.payload, ...binding },
      result = prepareAcceptanceAmendmentMaterial(
        encodeAcceptanceAmendmentMaterial(f.signed(p)),
        f.c,
        f.keys,
        now,
      );
    expect(result.receipt.payload.proposedBusiness).toEqual({
      subject: previous.subject,
      value: previous.value,
      dueAt: f.c.changes[0].proposed,
      terms: {
        ...previous.terms,
        time: null,
        deliverable: "合成新交付物",
        completionCriterion: "合成新完整标准",
      },
    });
    expect(result.receipt.payload.originalEffect).toMatchObject({
      future: { payload: { terms: { time: previous.terms.time } } },
    });
    expect(f.c.original.comparison.future.payload).toEqual(previous);
  });
  it("matches role proofs and injected keys by exact identities even when their arrays are reversed", () => {
    const f = fixture(),
      p = structuredClone(f.payload);
    p.parties.reverse();
    const e = f.signed(p);
    e.consentSignatures.reverse();
    f.keys.parties.reverse();
    expect(
      prepareAcceptanceAmendmentMaterial(
        encodeAcceptanceAmendmentMaterial(e),
        f.c,
        f.keys,
        now,
      ).permission,
    ).toBe("none");
  });
  it.each(["empty", "duplicate", "noChange", "sameInstant", "wrongExpected"])(
    "rejects %s in independently rebuilt changes",
    (fault) => {
      const f = fixture();
      if (fault === "empty") f.c.changes = [];
      if (fault === "duplicate")
        f.c.changes.push(structuredClone(f.c.changes[0]));
      if (fault === "noChange")
        Object.assign(f.c.changes[0], { proposed: f.c.changes[0].expected });
      if (fault === "sameInstant")
        Object.assign(f.c.changes[0], {
          proposed: "2026-12-20T12:00:00+08:00",
        });
      if (fault === "wrongExpected")
        Object.assign(f.c.changes[0], { expected: null });
      expect(() => buildAcceptanceAmendmentBinding(f.c, now)).toThrow();
    },
  );
  it("verifies issuer and both role signatures over complete first-version history without granting current authority or changing obligations", () => {
    const f = fixture(),
      before = structuredClone(f.c),
      raw = f.raw(),
      r = prepareAcceptanceAmendmentMaterial(raw, f.c, f.keys, now);
    expect(r).toMatchObject({
      purpose: "source_material_only",
      permission: "none",
      canApply: false,
      sourceAuthentication: "not_checked",
      partyBindingAuthentication: "not_checked",
      roleAuthorization: "not_checked",
      lifecycle: "not_checked",
      currentContextAuthentication: "not_checked",
      currentDependencyAuthentication: "not_checked",
      qualificationRegistered: false,
      effectWriteImplemented: false,
      currentTermsInstalled: false,
      realObligation: "unchanged",
      effectiveTime: "reached",
    });
    expect(r.original).toEqual(raw);
    expect(r.originalDigest).toBe(
      createHash("sha256").update(raw).digest("hex"),
    );
    expect(r.payloadDigest).toBe(acceptanceAmendmentDigest(f.payload));
    expect(f.c).toEqual(before);
    expect(r.receipt.payload.successor).toEqual({
      objectId: "accepted-future",
      revision: 2,
    });
    raw.fill(0);
    f.c.original.comparison.future.payload.kind = "assertion" as never;
    expect(r.original).not.toEqual(raw);
    expect(r.receipt.payload.originalEffect).toEqual(f.payload.originalEffect);
  });
  it("keeps expired original support historical, does not select it, and marks future effect pending", () => {
    const f = fixture();
    f.c.effectiveAt = "2026-10-21T00:00:00Z";
    const p = { ...f.payload, effectiveAt: f.c.effectiveAt };
    const r = prepareAcceptanceAmendmentMaterial(
      encodeAcceptanceAmendmentMaterial(f.signed(p)),
      f.c,
      f.keys,
      now,
    );
    expect(r.effectiveTime).toBe("pending");
    expect(f.c.context.selectedRefs).not.toContainEqual(f.payload.future);
  });
  it("same person may explicitly sign both roles but cannot copy a holder signature into the authorizer role", () => {
    const f = fixture(true);
    expect(
      prepareAcceptanceAmendmentMaterial(f.raw(), f.c, f.keys, now).canApply,
    ).toBe(false);
    const e = f.signed();
    e.consentSignatures[0].signature = e.consentSignatures[1].signature;
    expect(() =>
      prepareAcceptanceAmendmentMaterial(
        encodeAcceptanceAmendmentMaterial(e),
        f.c,
        f.keys,
        now,
      ),
    ).toThrow();
  });
  it.each([
    "owner",
    "dataset",
    "scope",
    "future",
    "successor",
    "oldValue",
    "proposed",
    "raw",
    "event",
    "party",
    "sameInstant",
    "missingRole",
    "duplicateRole",
    "extraField",
  ])(
    "rejects fully re-signed %s transcript mismatches rather than using its claimed hashes",
    (fault) => {
      const f = fixture(),
        p = structuredClone(f.payload);
      if (fault === "owner") p.ownerId = "other";
      if (fault === "dataset") p.datasetId = "other";
      if (fault === "scope") p.scope = "personal";
      if (fault === "future") p.future.revision++;
      if (fault === "successor") p.successor.objectId = "second-obligation";
      if (fault === "oldValue") Object.assign(p.changes[0], { expected: null });
      if (fault === "proposed")
        Object.assign(p.proposedBusiness as object, {
          dueAt: "2027-01-01T00:00:00Z",
        });
      if (fault === "raw")
        Object.assign(p.originalEffect as object, { originalBase64: "eA==" });
      if (fault === "event")
        Reflect.set(p.originalEffect as object, "event", {});
      if (fault === "party") p.parties[0].member.revision++;
      if (fault === "sameInstant")
        Object.assign(p.changes[0], { proposed: "2026-12-20T12:00:00+08:00" });
      if (fault === "missingRole") p.parties.pop();
      if (fault === "duplicateRole")
        p.parties[1] = structuredClone(p.parties[0]);
      if (fault === "extraField") Object.assign(p, { permission: "write" });
      expect(() =>
        prepareAcceptanceAmendmentMaterial(
          encodeAcceptanceAmendmentMaterial(f.signed(p)),
          f.c,
          f.keys,
          now,
        ),
      ).toThrow();
    },
  );
  it.each([
    "futureIssue",
    "expired",
    "longWindow",
    "consentAfterIssue",
    "backdatedEffect",
    "retroactiveOrigin",
  ])("rejects %s without renewal", (fault) => {
    const f = fixture(),
      p = structuredClone(f.payload);
    if (fault === "futureIssue") p.issuedAt = "2026-10-20T00:00:31Z";
    if (fault === "expired") p.expiresAt = now.toISOString();
    if (fault === "longWindow") p.expiresAt = "2026-10-22T00:00:00Z";
    if (fault === "consentAfterIssue")
      p.parties[0].consentedAt = "2026-10-20T00:00:21Z";
    if (fault === "backdatedEffect") p.effectiveAt = "2026-10-20T00:00:09Z";
    if (fault === "retroactiveOrigin") p.effectiveAt = "2026-10-18T00:00:00Z";
    f.c.effectiveAt = p.effectiveAt;
    expect(() =>
      prepareAcceptanceAmendmentMaterial(
        encodeAcceptanceAmendmentMaterial(f.signed(p)),
        f.c,
        f.keys,
        now,
      ),
    ).toThrow();
  });
  it.each(["responsible", "strength", "changeAuthority", "completionEvidence"])(
    "does not smuggle %s through same-holder amendment",
    (field) => {
      const f = fixture();
      Object.assign(f.c.changes[0], {
        field,
        expected:
          field === "responsible"
            ? { objectId: "accepted-person", revision: 1 }
            : "unresolved",
        proposed:
          field === "responsible"
            ? { objectId: "another-person", revision: 1 }
            : "self",
      });
      expect(() => buildAcceptanceAmendmentBinding(f.c, now)).toThrow();
    },
  );
  it.each([
    "originalChanged",
    "futureRetired",
    "eventRetired",
    "newVersion",
    "personVersion",
    "personGroup",
    "identityRevoked",
    "authorizerUnselected",
    "contextExpired",
    "contextWrong",
    "wrongPrincipalAlias",
    "contradictoryPrincipal",
    "oldRawHash",
    "oldReceiptPayload",
  ])(
    "rejects %s server binding input before treating history as material",
    (fault) => {
      const f = fixture(),
        o = f.c.original.comparison;
      if (
        fault === "originalChanged" &&
        o.original.payload.kind === "future_item"
      )
        o.original.payload.dueAt = null;
      if (fault === "futureRetired") o.future.superseded = true;
      if (fault === "eventRetired") o.event.superseded = true;
      if (fault === "newVersion") o.future.revision++;
      if (fault === "personVersion") o.member.revision++;
      if (fault === "personGroup")
        Object.assign(o.member.payload, { entityType: "group" });
      if (
        fault === "identityRevoked" &&
        o.differentDecision.payload.kind === "identity_decision"
      )
        o.differentDecision.payload.status = "revoked";
      if (fault === "authorizerUnselected")
        f.c.context.selectedRefs = f.c.context.selectedRefs.filter(
          (r) => r.objectId !== f.c.authorizer.record.id,
        );
      if (fault === "contextExpired") f.c.context.expiresAt = now.toISOString();
      if (fault === "contextWrong") f.c.context.freshnessToken = "y".repeat(43);
      if (fault === "wrongPrincipalAlias") {
        f.c.authorizer.record = o.member;
        f.c.authorizer.principalId = "unproven-alias";
      }
      if (fault === "contradictoryPrincipal")
        f.c.authorizer.principalId = "holder-principal";
      if (fault === "oldRawHash")
        o.originalBase64 = Buffer.from("different").toString("base64");
      if (fault === "oldReceiptPayload") {
        const old = JSON.parse(
          Buffer.from(o.originalBase64, "base64").toString(),
        );
        old.payload.ownerId = "other";
        const raw = Buffer.from(JSON.stringify(old));
        o.originalBase64 = raw.toString("base64");
        o.originalDigest = createHash("sha256").update(raw).digest("hex");
        o.event.sourceEvidence![0].originalDigest = o.originalDigest;
      }
      expect(() => buildAcceptanceAmendmentBinding(f.c, now)).toThrow();
    },
  );
  it.each([
    "issuerKey",
    "partyKey",
    "privateKey",
    "algorithm",
    "oldDomain",
    "borrowedConsent",
    "missingKey",
    "extraKey",
    "duplicateKey",
    "oldPolicy",
  ])("rejects %s instead of borrowing old key or role authority", (fault) => {
    const f = fixture(),
      e = f.signed(),
      keys = structuredClone(f.keys);
    if (fault === "issuerKey") keys.publicKey = publicPem(holder);
    if (fault === "partyKey") keys.parties[0].publicKey = publicPem(authorizer);
    if (fault === "privateKey")
      keys.publicKey = issuer.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString();
    if (fault === "algorithm")
      keys.publicKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
        .publicKey.export({ type: "spki", format: "pem" })
        .toString();
    if (fault === "oldDomain")
      e.signature = sign(
        null,
        Buffer.from("pcl-handover-business-evidence-1\n" + hash(e.payload)),
        issuer.privateKey,
      ).toString("base64url");
    if (fault === "borrowedConsent")
      e.consentSignatures[0].signature = e.signature;
    if (fault === "missingKey") keys.parties.pop();
    if (fault === "extraKey")
      keys.parties.push({ ...keys.parties[0], keyId: "unused-key" });
    if (fault === "duplicateKey")
      keys.parties[1] = structuredClone(keys.parties[0]);
    if (fault === "oldPolicy")
      Object.assign(keys, { policyVersion: "handover-business-authority-1" });
    expect(() =>
      prepareAcceptanceAmendmentMaterial(
        encodeAcceptanceAmendmentMaterial(e),
        f.c,
        keys,
        now,
      ),
    ).toThrow();
  });
  it("role signature cannot be moved to another complete amendment even when both issuer documents are signed", () => {
    const f = fixture(),
      a = f.signed(),
      b = f.signed({ ...f.payload, amendmentId: "another-amendment" });
    b.consentSignatures = a.consentSignatures;
    expect(() =>
      prepareAcceptanceAmendmentMaterial(
        encodeAcceptanceAmendmentMaterial(b),
        f.c,
        f.keys,
        now,
      ),
    ).toThrow();
  });
  it("rejects duplicate JSON keys, whitespace, BOM, malformed UTF8, oversized and deeply nested wire bytes", () => {
    const f = fixture(),
      raw = f.raw(),
      text = Buffer.from(raw).toString();
    for (const changed of [
      Buffer.from(" " + text),
      Buffer.from(text.replace('"payload":', '"payload":{},"payload":')),
      Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(raw)]),
      Buffer.from([255]),
      new Uint8Array(262145),
      Buffer.from("[".repeat(40) + "0" + "]".repeat(40)),
    ])
      expect(() =>
        prepareAcceptanceAmendmentMaterial(changed, f.c, f.keys, now),
      ).toThrow();
  });
});
