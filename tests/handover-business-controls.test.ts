import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { beforeAll, afterAll, beforeEach, it, expect, vi } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import {
  HttpHandoverBusinessProvider,
  HttpHandoverEvidenceProvider,
  configuredHandoverBusinessProvider,
  loadHandoverBusinessSourceConnections,
  businessControlSigningBytes,
  sourceControlSigningBytes,
} from "../src/server/context-layer/handover-source";
import { checkHandoverBusinessControlClaims } from "../src/server/context-layer/handover-business-controls";
import {
  handoverBusinessSigningBytes,
  handoverReleaseCriterionHash,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
import { hash } from "../src/server/context-layer/common";
let db: Database, ownerId: string;
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
});
afterAll(async () => await db.close?.());
beforeEach(async () => {
  await db.query("DELETE FROM users");
  ownerId = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic business control')",
    [ownerId, ownerId + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [ownerId],
  );
});
function fixture() {
  const root = generateKeyPairSync("ed25519"),
    business = generateKeyPairSync("ed25519");
  let at = Date.now();
  const iso = (delta = 0) => new Date(at + delta).toISOString();
  const source = {
    connectionId: "synthetic-business",
    issuerId: "synthetic-issuer",
    baseUrl: "https://business.example.test/control/",
    controlPublicKey: root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    tokenEnv: "PCL_HANDOVER_TOKEN_BUSINESS",
    ownerIds: [ownerId],
  };
  const env = {
    CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES: JSON.stringify([source]),
    PCL_HANDOVER_TOKEN_BUSINESS: "synthetic-business-secret-12345678",
  };
  const binding = {
    ownerId,
    scope: "work",
    target: { objectId: "synthetic-future", revision: 1 },
    termsHash: "a".repeat(64),
    originalResponsibleHash: "b".repeat(64),
    member: { objectId: "synthetic-person", revision: 1 },
    effectiveAt: iso(60000),
    releaseCriterion: "合成：本轮原义务的明确解除标准",
  };
  const payload: HandoverBusinessPayload = {
    policyVersion: "handover-business-evidence-1",
    receiptId: "synthetic-receipt",
    issuerId: source.issuerId,
    keyId: "synthetic-key",
    ownerId,
    scope: binding.scope,
    target: binding.target,
    termsHash: binding.termsHash,
    originalResponsibleHash: binding.originalResponsibleHash,
    member: binding.member,
    effectiveAt: binding.effectiveAt,
    issuedAt: iso(-1000),
    expiresAt: iso(120000),
    acceptance: {
      effect: "accept_new_obligation",
      principalId: "synthetic-acceptor",
      acceptedAt: iso(-1000),
    },
    originalRelease: {
      effect: "release_original_obligation",
      principalId: "synthetic-releaser",
      criterion: binding.releaseCriterion,
      criterionHash: handoverReleaseCriterionHash(binding.releaseCriterion),
      condition: "condition_satisfied",
      satisfiedAt: iso(-1000),
      evidence: [
        {
          sourceId: "synthetic-source",
          revision: 1,
          digest: "c".repeat(64),
          statement: "合成来源已明确报告该条件满足。",
        },
      ],
    },
  };
  const raw = (p = payload) =>
    Buffer.from(
      JSON.stringify({
        payload: p,
        signature: sign(
          null,
          handoverBusinessSigningBytes(p),
          business.privateKey,
        ).toString("base64url"),
      }),
    );
  const query = {
    ownerId,
    issuerId: source.issuerId,
    keyId: payload.keyId,
    scope: binding.scope,
    target: binding.target,
    termsHash: binding.termsHash,
    originalResponsibleHash: binding.originalResponsibleHash,
    member: binding.member,
    effectiveAt: binding.effectiveAt,
    releaseCriterionHash: handoverReleaseCriterionHash(
      binding.releaseCriterion,
    ),
  };
  const authority = {
    ...query,
    policyVersion: "handover-business-authority-1",
    publicKey: business.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    revision: 1,
    validFrom: iso(-1000),
    expiresAt: iso(600000),
    revoked: false,
    bindings: [
      {
        role: "accept_new_obligation",
        principalId: "synthetic-acceptor",
        member: binding.member,
      },
      {
        role: "release_original_obligation",
        principalId: "synthetic-releaser",
        originalResponsibleHash: binding.originalResponsibleHash,
        criterionHash: query.releaseCriterionHash,
      },
    ],
  };
  const lifecycle = {
    policyVersion: "handover-business-lifecycle-1",
    ownerId,
    issuerId: source.issuerId,
    receiptId: payload.receiptId,
    payloadDigest: hash(payload),
    sequence: 1,
    checkedAt: iso(),
    validUntil: iso(30000),
    revoked: false,
  };
  const lifeQuery = {
    ownerId,
    issuerId: source.issuerId,
    receiptId: payload.receiptId,
    payloadDigest: hash(payload),
  };
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const reply = (
    request: Record<string, unknown>,
    data: unknown,
    change: Record<string, unknown> = {},
    oldDomain = false,
  ) => {
    const p = {
      ...request,
      policyVersion: "handover-business-control-1",
      issuedAt: iso(),
      expiresAt: iso(30000),
      data,
      ...change,
    };
    return new Response(
      JSON.stringify({
        payload: p,
        signature: sign(
          null,
          (oldDomain ? sourceControlSigningBytes : businessControlSigningBytes)(
            p,
          ),
          root.privateKey,
        ).toString("base64url"),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const fetcher = vi.fn<typeof fetch>(async (url, options) => {
    const body = JSON.parse(String(options?.body));
    requests.push({ url: String(url), body });
    return reply(body, body.plane === "authority" ? authority : lifecycle);
  });
  const make = (connection = source, database = db) =>
    new HttpHandoverBusinessProvider(
      database,
      [connection],
      { ownerId, writeEpoch: 1 },
      { env, fetch: fetcher, now: () => new Date(at) },
    );
  return {
    source,
    env,
    root,
    business,
    binding,
    payload,
    raw,
    query,
    authority,
    lifecycle,
    lifeQuery,
    fetcher,
    reply,
    requests,
    provider: make(),
    make,
    now: () => new Date(at),
    setNow: (v: number) => {
      at = v;
    },
    iso,
    signal: () => new AbortController().signal,
  };
}
const rows = async () =>
  (
    await db.query(
      "SELECT plane,control_key,version,revoked,quarantined,snapshot FROM pcl_handover_source_controls ORDER BY plane,control_key",
    )
  ).rows;
it("old operator configuration never enables business controls", () => {
  const f = fixture();
  expect(
    configuredHandoverBusinessProvider(
      db,
      { ownerId, writeEpoch: 1 },
      {
        env: {
          CONTEXT_LAYER_HANDOVER_SOURCES: JSON.stringify([f.source]),
          PCL_HANDOVER_TOKEN_BUSINESS: f.env.PCL_HANDOVER_TOKEN_BUSINESS,
        },
      },
    ),
  ).toBeNull();
  expect(
    configuredHandoverBusinessProvider(
      db,
      { ownerId, writeEpoch: 1 },
      { env: f.env },
    ),
  ).not.toBeNull();
});
it("uses separate fixed endpoints and domain, nonce binds the full query, and persists two controls", async () => {
  const f = fixture();
  expect(await f.provider.authority(f.query, f.signal())).toEqual(f.authority);
  expect(await f.provider.lifecycle(f.lifeQuery, f.signal())).toEqual(
    f.lifecycle,
  );
  expect(f.requests.map((r) => r.url)).toEqual([
    f.source.baseUrl + "business-authority",
    f.source.baseUrl + "business-lifecycle",
  ]);
  expect(f.requests[0].body.challenge).not.toBe(f.requests[1].body.challenge);
  expect((await rows()).length).toBe(2);
  expect(JSON.stringify(await rows())).not.toContain(
    f.env.PCL_HANDOVER_TOKEN_BUSINESS,
  );
  expect(
    checkHandoverBusinessControlClaims(
      f.raw(),
      f.binding,
      f.authority,
      f.lifecycle,
      f.now(),
    ),
  ).toMatchObject({
    status: "matched_control_claims",
    permission: "none",
    canApply: false,
    sourceAuthentication: "not_checked",
    checks: {
      acceptance: "matched",
      originalRelease: "matched",
      effectiveTime: "pending",
    },
  });
});
it.each([
  "old_domain",
  "old_policy",
  "old_role",
  "wrong_query",
  "wrong_digest",
  "wrong_challenge",
])("rejects %s without persisting control", async (kind) => {
  const f = fixture();
  f.fetcher.mockImplementation(async (_u, o) => {
    const body = JSON.parse(String(o?.body)),
      data = body.plane === "authority" ? f.authority : f.lifecycle;
    return f.reply(
      body,
      kind === "old_role"
        ? {
            ...f.authority,
            bindings: [
              {
                role: "accept_handover",
                principalId: "synthetic-acceptor",
                member: f.binding.member,
              },
            ],
          }
        : kind === "wrong_digest"
          ? { ...f.lifecycle, payloadDigest: "f".repeat(64) }
          : data,
      kind === "old_policy"
        ? { policyVersion: "handover-source-control-1" }
        : kind === "wrong_query"
          ? { query: { ...body.query, termsHash: "f".repeat(64) } }
          : kind === "wrong_challenge"
            ? { challenge: "synthetic-old" }
            : {},
      kind === "old_domain",
    );
  });
  await expect(
    kind === "wrong_digest"
      ? f.provider.lifecycle(f.lifeQuery, f.signal())
      : f.provider.authority(f.query, f.signal()),
  ).rejects.toBeDefined();
  expect(await rows()).toEqual([]);
});
it.each([
  "termsHash",
  "originalResponsibleHash",
  "member",
  "releaseCriterionHash",
])("full current %s mismatch fails", async (field) => {
  const f = fixture();
  f.fetcher.mockImplementation(async (_u, o) =>
    f.reply(JSON.parse(String(o?.body)), {
      ...f.authority,
      [field]:
        field === "member"
          ? { ...f.binding.member, revision: 2 }
          : "f".repeat(64),
    }),
  );
  await expect(f.provider.authority(f.query, f.signal())).rejects.toBeDefined();
  expect(await rows()).toEqual([]);
});
it("same owner observation and business control keys coexist", async () => {
  const f = fixture();
  await f.provider.authority(f.query, f.signal());
  const oldQuery = {
    ownerId,
    issuerId: f.source.issuerId,
    keyId: f.query.keyId,
    scope: f.query.scope,
    target: f.query.target,
  };
  const oldAuth = {
    policyVersion: "handover-source-authority-1",
    ...oldQuery,
    publicKey: f.authority.publicKey,
    revision: 1,
    validFrom: f.authority.validFrom,
    expiresAt: f.authority.expiresAt,
    revoked: false,
    bindings: [
      {
        role: "accept_handover",
        principalId: "synthetic-acceptor",
        member: f.binding.member,
      },
    ],
  };
  const fetcher = vi.fn<typeof fetch>(async (_u, o) => {
    const p = {
      ...JSON.parse(String(o?.body)),
      policyVersion: "handover-source-control-1",
      issuedAt: f.iso(),
      expiresAt: f.iso(30000),
      data: oldAuth,
    };
    return new Response(
      JSON.stringify({
        payload: p,
        signature: sign(
          null,
          sourceControlSigningBytes(p),
          f.root.privateKey,
        ).toString("base64url"),
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  const old = new HttpHandoverEvidenceProvider(
    db,
    [f.source],
    { ownerId, writeEpoch: 1 },
    { env: f.env, fetch: fetcher, now: f.now },
  );
  await old.authority(oldQuery, f.signal());
  const saved = await rows();
  expect(saved.length).toBe(2);
  expect(saved[0].control_key).not.toBe(saved[1].control_key);
});
it("terms changes cannot reset the same authority version through a new query", async () => {
  const f = fixture();
  await f.provider.authority(f.query, f.signal());
  f.authority.termsHash = "d".repeat(64);
  await expect(
    f.provider.authority(
      { ...f.query, termsHash: f.authority.termsHash },
      f.signal(),
    ),
  ).rejects.toBeDefined();
  expect((await rows()).length).toBe(1);
  expect((await rows())[0].quarantined).toBe(true);
  f.authority.revision = 2;
  await expect(
    f.provider.authority(
      { ...f.query, termsHash: f.authority.termsHash },
      f.signal(),
    ),
  ).rejects.toBeDefined();
});
it("digest changes cannot create a second lifecycle key for the same receipt", async () => {
  const f = fixture();
  await f.provider.lifecycle(f.lifeQuery, f.signal());
  f.lifecycle.payloadDigest = "d".repeat(64);
  await expect(
    f.provider.lifecycle(
      { ...f.lifeQuery, payloadDigest: f.lifecycle.payloadDigest },
      f.signal(),
    ),
  ).rejects.toBeDefined();
  expect((await rows()).length).toBe(1);
  expect((await rows())[0].quarantined).toBe(true);
});
it("highest versions persist across a new Provider and revoked high versions never revive", async () => {
  const f = fixture();
  f.authority.revision = 5;
  await f.provider.authority(f.query, f.signal());
  f.authority.revision = 4;
  await expect(f.make().authority(f.query, f.signal())).rejects.toBeDefined();
  f.authority.revision = 6;
  f.authority.revoked = true;
  await expect(f.make().authority(f.query, f.signal())).rejects.toBeDefined();
  f.authority.revision = 7;
  f.authority.revoked = false;
  await expect(f.make().authority(f.query, f.signal())).rejects.toBeDefined();
  expect((await rows())[0]).toMatchObject({ version: 6, revoked: true });
});
it("changing and reverting a connection cannot revive its prior control", async () => {
  const f = fixture();
  await f.provider.authority(f.query, f.signal());
  await expect(
    f
      .make({ ...f.source, connectionId: "changed-business" })
      .authority(f.query, f.signal()),
  ).rejects.toBeDefined();
  expect((await rows())[0].quarantined).toBe(true);
  await expect(f.make().authority(f.query, f.signal())).rejects.toBeDefined();
});
it("role checks keep the two sides independent and reject wrong principal or standard", () => {
  const f = fixture();
  const acceptanceOnly = f.raw({ ...f.payload, originalRelease: undefined });
  const life = {
    ...f.lifecycle,
    payloadDigest: hash({ ...f.payload, originalRelease: undefined }),
  };
  expect(
    checkHandoverBusinessControlClaims(
      acceptanceOnly,
      f.binding,
      { ...f.authority, bindings: [f.authority.bindings[0]] },
      life,
      f.now(),
    ),
  ).toMatchObject({
    status: "matched_control_claims",
    checks: { originalRelease: "missing" },
  });
  expect(
    checkHandoverBusinessControlClaims(
      f.raw(),
      f.binding,
      { ...f.authority, bindings: [f.authority.bindings[0]] },
      f.lifecycle,
      f.now(),
    ),
  ).toMatchObject({ status: "blocked", reason: "role_mismatch" });
  expect(
    checkHandoverBusinessControlClaims(
      f.raw(),
      f.binding,
      {
        ...f.authority,
        bindings: [
          { ...f.authority.bindings[0], principalId: "different" },
          f.authority.bindings[1],
        ],
      },
      f.lifecycle,
      f.now(),
    ).status,
  ).toBe("blocked");
  expect(
    checkHandoverBusinessControlClaims(
      f.raw(),
      { ...f.binding, releaseCriterion: null },
      f.authority,
      f.lifecycle,
      f.now(),
    ).status,
  ).toBe("blocked");
});
it.each(["revoked", "stale", "future", "excessive_window", "wrong_digest"])(
  "claim comparison rejects %s lifecycle",
  (mode) => {
    const f = fixture(),
      life = {
        ...f.lifecycle,
        ...(mode === "revoked"
          ? { revoked: true }
          : mode === "stale"
            ? { checkedAt: f.iso(-30001) }
            : mode === "future"
              ? { checkedAt: f.iso(1) }
              : mode === "excessive_window"
                ? { validUntil: f.iso(30001) }
                : { payloadDigest: "f".repeat(64) }),
      };
    expect(
      checkHandoverBusinessControlClaims(
        f.raw(),
        f.binding,
        f.authority,
        life,
        f.now(),
      ),
    ).toMatchObject({
      status: "blocked",
      reason: "lifecycle_mismatch",
      canApply: false,
    });
  },
);
it("insertion after the root response deadline rolls back", async () => {
  const f = fixture();
  const wrapper: Database = {
    ...db,
    query: db.query.bind(db),
    transaction: async (fn) =>
      db.transaction(async (tx) =>
        fn({
          ...tx,
          query: async (...args: Parameters<Database["query"]>) => {
            const result = await tx.query(...args);
            if (
              String(args[0]).startsWith(
                "INSERT INTO pcl_handover_source_controls",
              )
            )
              f.setNow(f.now().getTime() + 30001);
            return result;
          },
        } as Database),
      ),
  };
  await expect(
    f.make(f.source, wrapper).authority(f.query, f.signal()),
  ).rejects.toBeDefined();
  expect(await rows()).toEqual([]);
});
it("invalid query and aborted requests do not contact the source", async () => {
  const f = fixture();
  await expect(
    f.provider.authority(
      { ...f.query, termsHash: undefined } as unknown as typeof f.query,
      f.signal(),
    ),
  ).rejects.toBeDefined();
  const c = new AbortController();
  c.abort();
  await expect(f.provider.authority(f.query, c.signal)).rejects.toBeDefined();
  expect(f.requests).toEqual([]);
});
it("masks source failures rather than echoing raw secrets or response errors", async () => {
  const f = fixture();
  f.fetcher.mockRejectedValue(Error("synthetic-private-source-detail"));
  await expect(f.provider.authority(f.query, f.signal())).rejects.toMatchObject(
    {
      message: "受信来源暂不可核验。",
      code: "handover_source_unavailable",
    },
  );
  expect(await rows()).toEqual([]);
});
it("business configuration shares bounded HTTPS and owner whitelist checks without fallback", () => {
  const f = fixture();
  expect(() =>
    loadHandoverBusinessSourceConnections({
      ...f.env,
      CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES: JSON.stringify([
        { ...f.source, baseUrl: "http://business.example.test/" },
      ]),
    }),
  ).toThrow();
  expect(loadHandoverBusinessSourceConnections({})).toEqual([]);
});
