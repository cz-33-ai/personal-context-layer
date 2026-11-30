import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  handoverBusinessSigningBytes,
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
  prepareHandoverBusinessMaterial,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
import { handoverReceiptEnvelopeSchema } from "../src/shared/handover-receipt-file";
import { hash } from "../src/server/context-layer/common";

const keys = generateKeyPairSync("ed25519"),
  source = {
    issuerId: "synthetic-business-source",
    keyId: "synthetic-business-key",
    publicKey: keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
  },
  now = new Date("2026-10-14T01:00:00Z"),
  criterion = "合成：来源明确核实这轮原义务已解除。",
  responsible = {
    entity: { type: "member_ref", objectId: "original-person", revision: 2 },
    attribution: "other",
    basis: { groupUse: { objectId: "group-use", revision: 3 } },
  },
  binding = {
    ownerId: "synthetic-owner",
    scope: "work",
    target: { objectId: "synthetic-future", revision: 4 },
    termsHash: "a".repeat(64),
    originalResponsibleHash: handoverOriginalResponsibleHash(responsible),
    member: { objectId: "synthetic-new-person", revision: 2 },
    effectiveAt: "2026-10-14T02:00:00Z",
    releaseCriterion: criterion,
  };
const payload: HandoverBusinessPayload = {
  policyVersion: "handover-business-evidence-1",
  receiptId: "synthetic-business-receipt",
  issuerId: source.issuerId,
  keyId: source.keyId,
  ownerId: binding.ownerId,
  scope: binding.scope,
  target: binding.target,
  termsHash: binding.termsHash,
  originalResponsibleHash: binding.originalResponsibleHash,
  member: binding.member,
  effectiveAt: binding.effectiveAt,
  issuedAt: "2026-10-14T00:59:00Z",
  expiresAt: "2026-10-14T03:00:00Z",
  acceptance: {
    effect: "accept_new_obligation",
    principalId: "synthetic-acceptor",
    acceptedAt: "2026-10-14T00:58:00Z",
  },
  originalRelease: {
    effect: "release_original_obligation",
    principalId: "synthetic-releaser",
    criterion,
    criterionHash: handoverReleaseCriterionHash(criterion),
    condition: "condition_satisfied",
    satisfiedAt: "2026-10-14T00:58:00Z",
    evidence: [
      {
        sourceId: "synthetic-source-entry",
        revision: 1,
        digest: "b".repeat(64),
        statement: "合成来源声明：这轮标准已满足。",
      },
    ],
  },
};
function raw(p: HandoverBusinessPayload = payload, domainBytes?: Buffer) {
  return Buffer.from(
    JSON.stringify(
      {
        payload: p,
        signature: sign(
          null,
          domainBytes ?? handoverBusinessSigningBytes(p),
          keys.privateKey,
        ).toString("base64url"),
      },
      null,
      2,
    ),
  );
}
function check(p: HandoverBusinessPayload) {
  return prepareHandoverBusinessMaterial(raw(p), binding, source, now);
}

describe("complete business material, without business authority", () => {
  it("keeps the exact original UTF-8 and signature; caller mutation cannot replace it", () => {
    const input = raw(),
      snapshot = Buffer.from(input);
    const prepared = prepareHandoverBusinessMaterial(
      input,
      binding,
      source,
      now,
    );
    input.fill(0);
    expect(Buffer.from(prepared.original)).toEqual(snapshot);
    expect(prepared.originalDigest).toBe(
      createHash("sha256").update(snapshot).digest("hex"),
    );
    expect(prepared.receipt.payload).toEqual(payload);
    expect(prepared).toMatchObject({
      purpose: "source_material_only",
      permission: "none",
      canApply: false,
      roleAuthorization: "not_checked",
      lifecycle: "not_checked",
      effectiveTime: "pending",
    });
  });
  it("preserves acceptance and release as separately missing claims", () => {
    expect(
      check({ ...payload, originalRelease: undefined }).receipt.payload
        .originalRelease,
    ).toBeUndefined();
    expect(
      check({ ...payload, acceptance: undefined }).receipt.payload.acceptance,
    ).toBeUndefined();
    expect(() =>
      check({ ...payload, acceptance: undefined, originalRelease: undefined }),
    ).toThrow();
  });
  it("does not infer release from a null current standard", () => {
    expect(() =>
      prepareHandoverBusinessMaterial(
        raw(),
        { ...binding, releaseCriterion: null },
        source,
        now,
      ),
    ).toThrow();
    expect(
      prepareHandoverBusinessMaterial(
        raw({ ...payload, originalRelease: undefined }),
        { ...binding, releaseCriterion: null },
        source,
        now,
      ).canApply,
    ).toBe(false);
  });
  it("still grants no permission when effective time has arrived", () => {
    expect(
      prepareHandoverBusinessMaterial(
        raw(),
        binding,
        source,
        new Date("2026-10-14T02:00:01Z"),
      ),
    ).toMatchObject({
      effectiveTime: "reached",
      canApply: false,
      roleAuthorization: "not_checked",
      lifecycle: "not_checked",
    });
  });
  it("hashes complete responsibility including group-use versions, not just the name or member", () => {
    expect(
      handoverOriginalResponsibleHash({
        ...responsible,
        basis: { groupUse: { objectId: "group-use", revision: 4 } },
      }),
    ).not.toBe(binding.originalResponsibleHash);
  });
  it("keeps the same signed claims after property reordering, but a distinct original byte digest", () => {
    const a = check(payload),
      reversed = Object.fromEntries(
        Object.entries(payload).reverse(),
      ) as HandoverBusinessPayload;
    const b = check(reversed);
    expect(a.payloadDigest).toBe(b.payloadDigest);
    expect(a.originalDigest).not.toBe(b.originalDigest);
  });
});

describe("exact current material binding", () => {
  it.each([
    { ownerId: "other-owner" },
    { scope: "personal" },
    { target: { ...binding.target, revision: 3 } },
    { member: { ...binding.member, revision: 1 } },
    { termsHash: "c".repeat(64) },
    { originalResponsibleHash: "d".repeat(64) },
    { effectiveAt: "2026-10-14T03:00:00Z" },
    { issuerId: "other-issuer" },
    { keyId: "other-key" },
  ])("rejects a signed mismatch %j", (change) => {
    expect(() => check({ ...payload, ...change })).toThrow();
  });
  it("rejects a changed release criterion even if its own digest is internally consistent", () => {
    const other = "合成：另一个标准";
    expect(() =>
      check({
        ...payload,
        originalRelease: {
          ...payload.originalRelease!,
          criterion: other,
          criterionHash: handoverReleaseCriterionHash(other),
        },
      }),
    ).toThrow();
  });
  it("rejects a wrong criterion digest", () => {
    expect(() =>
      check({
        ...payload,
        originalRelease: {
          ...payload.originalRelease!,
          criterionHash: "f".repeat(64),
        },
      }),
    ).toThrow();
  });
  it("rejects missing and duplicate source anchors, including a changed digest for the same source revision", () => {
    const entry = payload.originalRelease!.evidence[0];
    for (const evidence of [
      [],
      [entry, entry],
      [entry, { ...entry, digest: "c".repeat(64) }],
      Array.from({ length: 9 }, (_, n) => ({
        ...entry,
        sourceId: `source-${n}`,
      })),
    ])
      expect(() =>
        check({
          ...payload,
          originalRelease: { ...payload.originalRelease!, evidence },
        }),
      ).toThrow();
  });
  it("never converts a condition-only old observation into satisfied business evidence", () => {
    expect(() =>
      check({
        ...payload,
        originalRelease: {
          principalId: "synthetic-releaser",
          condition: criterion,
        },
      } as unknown as HandoverBusinessPayload),
    ).toThrow();
  });
});

describe("bounded original evidence and domain-isolated signatures", () => {
  it.each([
    { issuedAt: "2026-10-14T01:01:00Z" },
    { expiresAt: "2026-10-14T01:00:00Z" },
    { expiresAt: "2026-10-13T23:00:00Z" },
    { expiresAt: "2026-10-15T01:00:00Z" },
    {
      acceptance: {
        ...payload.acceptance!,
        acceptedAt: "2026-10-14T01:01:00Z",
      },
    },
    {
      originalRelease: {
        ...payload.originalRelease!,
        satisfiedAt: "2026-10-14T01:01:00Z",
      },
    },
  ])("rejects invalid claim times %j", (change) => {
    expect(() => check({ ...payload, ...change })).toThrow();
  });
  it("rejects an invalid injected clock", () => {
    expect(() =>
      prepareHandoverBusinessMaterial(raw(), binding, source, new Date(NaN)),
    ).toThrow();
  });
  it("rejects bytes over capacity, invalid UTF-8 and malformed JSON without echoing raw data", () => {
    for (const input of [
      Buffer.alloc(16385, 32),
      Uint8Array.of(0xff),
      Buffer.from('{"secret":"synthetic-private'),
    ])
      expect(() =>
        prepareHandoverBusinessMaterial(input, binding, source, now),
      ).toThrow("业务证据格式、签名或当前绑定不符合要求。");
  });
  it("counts UTF-8 bytes before validating the field capacity", () => {
    const input = raw({
      ...payload,
      originalRelease: {
        ...payload.originalRelease!,
        criterion: "中".repeat(6000),
      },
    });
    expect(input.byteLength).toBeGreaterThan(16384);
    expect(() =>
      prepareHandoverBusinessMaterial(input, binding, source, now),
    ).toThrow();
  });
  it("rejects extra trust fields and old versions, even when signed by the same key", () => {
    for (const p of [
      { ...payload, publicKey: source.publicKey },
      { ...payload, policyVersion: "handover-source-receipt-1" },
      { ...payload, grant: "synthetic" },
    ])
      expect(() => check(p as HandoverBusinessPayload)).toThrow();
  });
  it("the old observation schema also rejects the new business envelope", () => {
    expect(
      handoverReceiptEnvelopeSchema.safeParse(JSON.parse(raw().toString()))
        .success,
    ).toBe(false);
  });
  it("rejects an old signature domain for otherwise identical claims", () => {
    expect(() =>
      prepareHandoverBusinessMaterial(
        raw(payload, Buffer.from(`pcl-handover-receipt-1\n${hash(payload)}`)),
        binding,
        source,
        now,
      ),
    ).toThrow();
  });
  it("rejects a changed signed statement", () => {
    const receipt = JSON.parse(raw().toString());
    receipt.payload.originalRelease.evidence[0].statement =
      "合成：篡改的来源声明";
    expect(() =>
      prepareHandoverBusinessMaterial(
        Buffer.from(JSON.stringify(receipt)),
        binding,
        source,
        now,
      ),
    ).toThrow();
  });
  it("rejects private keys, other algorithms and a different business key", () => {
    const other = generateKeyPairSync("ed25519"),
      rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const badKeys = [
      keys.privateKey.export({ type: "pkcs8", format: "pem" }),
      other.publicKey.export({ type: "spki", format: "pem" }),
      rsa.publicKey.export({ type: "spki", format: "pem" }),
    ];
    for (const publicKey of badKeys)
      expect(() =>
        prepareHandoverBusinessMaterial(
          raw(),
          binding,
          { ...source, publicKey: publicKey.toString() },
          now,
        ),
      ).toThrow();
  });
  it("rejects noncanonical base64url pad bits without accepting the same decoded signature", () => {
    const receipt = JSON.parse(raw().toString()),
      alphabet =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const n = alphabet.indexOf(receipt.signature.at(-1));
    receipt.signature = receipt.signature.slice(0, -1) + alphabet[n + 1];
    expect(() =>
      prepareHandoverBusinessMaterial(
        Buffer.from(JSON.stringify(receipt)),
        binding,
        source,
        now,
      ),
    ).toThrow();
  });
});
