import { randomUUID, generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, beforeEach, afterAll, it, expect, vi } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import {
  HttpHandoverReleaseStandardProvider,
  configuredHandoverReleaseStandardProvider,
  loadHandoverStandardSourceConnections,
  releaseStandardSigningBytes,
  businessControlSigningBytes,
} from "../src/server/context-layer/handover-source";
import {
  releaseStandardControlKey,
  compareReleaseStandard,
} from "../src/server/context-layer/handover-release-standard";
import {
  handoverReleaseCriterionHash,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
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
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic standard')",
    [ownerId, ownerId + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [ownerId],
  );
});
function fixture() {
  const root = generateKeyPairSync("ed25519");
  let at = Date.now();
  const iso = (d = 0) => new Date(at + d).toISOString();
  const source = {
    connectionId: "synthetic-standard",
    issuerId: "synthetic-issuer",
    baseUrl: "https://standard.example.test/control/",
    controlPublicKey: root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    tokenEnv: "PCL_HANDOVER_TOKEN_STANDARD",
    ownerIds: [ownerId],
  };
  const env = {
    CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES: JSON.stringify([source]),
    PCL_HANDOVER_TOKEN_STANDARD: "synthetic-standard-secret-12345678",
  };
  const query = {
    ownerId,
    issuerId: source.issuerId,
    keyId: "synthetic-key",
    scope: "work",
    target: { objectId: "future", revision: 1 },
    termsHash: "a".repeat(64),
    originalResponsibleHash: "b".repeat(64),
    member: { objectId: "person", revision: 1 },
    effectiveAt: iso(-1000),
    releaseCriterionHash: handoverReleaseCriterionHash("【合成】解除标准"),
    completionCriterionHash: handoverReleaseCriterionHash("【合成】完成标准"),
  };
  const standard = {
    ...query,
    policyVersion: "handover-release-standard-1" as const,
    role: "declare_original_release_standard" as const,
    declarerPrincipalId: "synthetic-declarer",
    releasePrincipalId: "synthetic-releaser",
    criterion: "【合成】解除标准",
    revision: 1,
    checkedAt: iso(),
    validUntil: iso(30000),
    validFrom: iso(-2000),
    expiresAt: iso(600000),
    revoked: false,
  };
  const payload: HandoverBusinessPayload = {
    ...query,
    policyVersion: "handover-business-evidence-1",
    receiptId: "synthetic-receipt",
    issuedAt: iso(-500),
    expiresAt: iso(120000),
    originalRelease: {
      effect: "release_original_obligation",
      principalId: standard.releasePrincipalId,
      criterion: standard.criterion,
      criterionHash: query.releaseCriterionHash,
      condition: "condition_satisfied",
      satisfiedAt: iso(-1000),
      evidence: [
        {
          sourceId: "synthetic-proof",
          revision: 1,
          digest: "c".repeat(64),
          statement: "【合成】条件成立声明",
        },
      ],
    },
  };
  Reflect.deleteProperty(payload, "releaseCriterionHash");
  Reflect.deleteProperty(payload, "completionCriterionHash");
  const reply = (
    req: unknown,
    data: unknown = standard,
    change: Record<string, unknown> = {},
    old = false,
  ) => {
    const p = {
      ...(req as object),
      policyVersion: "handover-release-standard-control-1",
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
          (old ? businessControlSigningBytes : releaseStandardSigningBytes)(p),
          root.privateKey,
        ).toString("base64url"),
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  const fetcher = vi.fn<typeof fetch>(async (_u, o) =>
    reply(JSON.parse(String(o?.body))),
  );
  const make = (
    s = source,
    database = db,
    reauthorize?: (tx: Database) => Promise<void>,
  ) =>
    new HttpHandoverReleaseStandardProvider(
      database,
      [s],
      { ownerId, writeEpoch: 1, reauthorize },
      { env, fetch: fetcher, now: () => new Date(at) },
    );
  return {
    source,
    env,
    query,
    standard,
    payload,
    reply,
    fetcher,
    make,
    signal: () => new AbortController().signal,
    now: () => new Date(at),
    iso,
    setNow: (n: number) => (at = n),
  };
}
const rows = async () =>
  (await db.query("SELECT * FROM pcl_handover_source_controls")).rows;
it("old observation or business configuration and equal keys do not grant standard declaration capability", () => {
  const f = fixture();
  expect(
    configuredHandoverReleaseStandardProvider(
      db,
      { ownerId, writeEpoch: 1 },
      {
        env: {
          CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES: JSON.stringify([f.source]),
          CONTEXT_LAYER_HANDOVER_SOURCES: JSON.stringify([f.source]),
        },
      },
    ),
  ).toBeNull();
  expect(
    configuredHandoverReleaseStandardProvider(
      db,
      { ownerId, writeEpoch: 1 },
      { env: f.env },
    ),
  ).not.toBeNull();
  expect(loadHandoverStandardSourceConnections({})).toEqual([]);
});
it("authenticates independent nonce/domain, exact query and explicit declaring role, preserving no credentials", async () => {
  const f = fixture();
  expect(await f.make().declaration(f.query, f.signal())).toEqual(f.standard);
  expect(String(f.fetcher.mock.calls[0][0])).toBe(
    f.source.baseUrl + "release-standard",
  );
  expect((await rows())[0]).toMatchObject({
    plane: "authority",
    control_key: releaseStandardControlKey(f.query),
    version: 1,
  });
  expect(JSON.stringify(await rows())).not.toContain(
    f.env.PCL_HANDOVER_TOKEN_STANDARD,
  );
  expect(
    compareReleaseStandard(f.payload, "【合成】完成标准", f.standard, f.now()),
  ).toEqual([]);
});
it.each([
  "old_domain",
  "old_policy",
  "old_role",
  "nonce",
  "scope",
  "target",
  "terms",
  "criterion",
  "completion",
  "future",
  "window",
])("rejects %s without installing a standard", async (mode) => {
  const f = fixture();
  f.fetcher.mockImplementation(async (_u, o) => {
    const changes =
      mode === "old_policy"
        ? { policyVersion: "handover-business-control-1" }
        : mode === "nonce"
          ? { challenge: "old" }
          : mode === "window"
            ? { expiresAt: f.iso(30001) }
            : {};
    const data =
      mode === "old_role"
        ? { ...f.standard, role: "release_original_obligation" }
        : mode === "scope"
          ? { ...f.standard, scope: "personal" }
          : mode === "target"
            ? { ...f.standard, target: { ...f.query.target, revision: 2 } }
            : mode === "terms"
              ? { ...f.standard, termsHash: "d".repeat(64) }
              : mode === "criterion"
                ? { ...f.standard, criterion: "【合成】不同标准" }
                : mode === "completion"
                  ? { ...f.standard, completionCriterionHash: "d".repeat(64) }
                  : mode === "future"
                    ? { ...f.standard, validFrom: f.iso(1) }
                    : f.standard;
    return f.reply(
      JSON.parse(String(o?.body)),
      data,
      changes,
      mode === "old_domain",
    );
  });
  await expect(f.make().declaration(f.query, f.signal())).rejects.toBeDefined();
  expect(await rows()).toEqual([]);
});
it("version floor survives corrected target, keys and terms; same-version changes quarantine permanently", async () => {
  const f = fixture();
  f.standard.revision = 5;
  await f.make().declaration(f.query, f.signal());
  const query = {
    ...f.query,
    keyId: "changed-key",
    target: { ...f.query.target, revision: 2 },
    termsHash: "d".repeat(64),
  };
  Object.assign(f.standard, query);
  expect(releaseStandardControlKey(query)).toBe(
    releaseStandardControlKey(f.query),
  );
  f.standard.revision = 4;
  await expect(f.make().declaration(query, f.signal())).rejects.toBeDefined();
  expect((await rows())[0].quarantined).toBe(false);
  f.standard.revision = 5;
  await expect(f.make().declaration(query, f.signal())).rejects.toBeDefined();
  expect((await rows())[0].quarantined).toBe(true);
  f.standard.revision = 6;
  await expect(f.make().declaration(query, f.signal())).rejects.toBeDefined();
});
it("withdrawn standard does not revive on a higher active echo", async () => {
  const f = fixture();
  await f.make().declaration(f.query, f.signal());
  f.standard.revision = 2;
  f.standard.revoked = true;
  await expect(f.make().declaration(f.query, f.signal())).rejects.toBeDefined();
  f.standard.revoked = false;
  f.standard.revision = 3;
  await expect(f.make().declaration(f.query, f.signal())).rejects.toBeDefined();
  expect((await rows())[0]).toMatchObject({ version: 2, revoked: true });
});
it.each(["connectionId", "baseUrl", "controlPublicKey"])(
  "anchor %s changes and revert cannot revive current declaration",
  async (field) => {
    const f = fixture();
    await f.make().declaration(f.query, f.signal());
    const source = {
      ...f.source,
      [field]:
        field === "connectionId"
          ? "changed-standard"
          : field === "baseUrl"
            ? "https://standard.example.test/new/"
            : f.source.controlPublicKey + "\n",
    };
    await expect(
      f.make(source).declaration(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect((await rows())[0].quarantined).toBe(true);
    await expect(
      f.make().declaration(f.query, f.signal()),
    ).rejects.toBeDefined();
  },
);
it.each([
  "expired",
  "principal",
  "completion",
  "predates",
  "extra_field",
  "old_role",
])(
  "pure standard comparison rejects %s and never authenticates a source",
  (mode) => {
    const f = fixture();
    const s =
      mode === "expired"
        ? { ...f.standard, expiresAt: f.iso() }
        : mode === "principal"
          ? { ...f.standard, releasePrincipalId: "different" }
          : mode === "completion"
            ? { ...f.standard, completionCriterionHash: "f".repeat(64) }
            : mode === "predates"
              ? { ...f.standard, validFrom: f.iso(-999) }
              : mode === "extra_field"
                ? { ...f.standard, permission: "apply" }
                : { ...f.standard, role: "release_original_obligation" };
    expect(
      compareReleaseStandard(f.payload, "【合成】完成标准", s, f.now()).length,
    ).toBeGreaterThan(0);
  },
);
it.each(["late", "cancelled", "session"])(
  "failure %s after persistent insertion rolls back",
  async (mode) => {
    const f = fixture(),
      c = new AbortController();
    const wrapper: Database = {
      ...db,
      query: db.query.bind(db),
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async (...args: Parameters<Database["query"]>) => {
              const r = await tx.query(...args);
              if (
                String(args[0]).startsWith(
                  "INSERT INTO pcl_handover_source_controls",
                )
              ) {
                if (mode === "late") f.setNow(f.now().getTime() + 30001);
                else if (mode === "cancelled") c.abort();
                else throw Error("synthetic-session-invalid");
              }
              return r;
            },
          } as Database),
        ),
    };
    await expect(
      f.make(f.source, wrapper).declaration(f.query, c.signal),
    ).rejects.toBeDefined();
    expect(await rows()).toEqual([]);
  },
);
it("malformed query, owner mismatch and cancellation never request the source", async () => {
  const f = fixture();
  await expect(
    f.make().declaration(
      {
        ...f.query,
        completionCriterionHash: undefined,
      } as unknown as typeof f.query,
      f.signal(),
    ),
  ).rejects.toBeDefined();
  await expect(
    f.make().declaration({ ...f.query, ownerId: "other" }, f.signal()),
  ).rejects.toBeDefined();
  const c = new AbortController();
  c.abort();
  await expect(f.make().declaration(f.query, c.signal)).rejects.toBeDefined();
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("session revocation discovered after insertion rolls back the standard registration", async () => {
  const f = fixture();
  let calls = 0;
  await expect(
    f
      .make(f.source, db, async () => {
        if (++calls === 2) throw Error("synthetic-session-revoked");
      })
      .declaration(f.query, f.signal()),
  ).rejects.toBeDefined();
  expect(calls).toBe(2);
  expect(await rows()).toEqual([]);
});
it("bounded configuration rejects insecure URLs, private keys, extra trust fields and oversized owner lists", () => {
  const f = fixture();
  for (const source of [
    { ...f.source, baseUrl: "http://standard.example.test/" },
    {
      ...f.source,
      controlPublicKey: generateKeyPairSync("ed25519")
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString(),
    },
    { ...f.source, permission: "apply" },
    {
      ...f.source,
      ownerIds: Array.from({ length: 129 }, (_, i) => "synthetic-" + i),
    },
  ])
    expect(() =>
      loadHandoverStandardSourceConnections({
        CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES: JSON.stringify([source]),
      }),
    ).toThrow();
});
it("standard content may refresh current timestamps under the same revision without losing the original freshness bounds", async () => {
  const f = fixture();
  await f.make().declaration(f.query, f.signal());
  f.setNow(f.now().getTime() + 1);
  f.standard.checkedAt = f.iso();
  f.standard.validUntil = f.iso(30000);
  await expect(f.make().declaration(f.query, f.signal())).resolves.toEqual(
    f.standard,
  );
  expect((await rows())[0]).toMatchObject({ version: 1, quarantined: false });
});
