import { randomUUID, generateKeyPairSync, sign } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  describe,
  it,
  expect,
  vi,
  afterEach,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import {
  HttpHandoverEvidenceProvider,
  loadHandoverSourceConnections,
  configuredHandoverEvidenceProvider,
  sourceControlSigningBytes,
  type HandoverSourceConnection,
} from "../src/server/context-layer/handover-source";
import type { HandoverEvidenceProvider } from "../src/server/context-layer/handover-evidence";
let db: Database, ownerId: string;
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
});
afterAll(async () => await db.close?.());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  ownerId = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic source')",
    [ownerId, ownerId + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [ownerId],
  );
});
async function rows() {
  return (
    await db.query<{
      version: string | number;
      revoked: boolean;
      quarantined: boolean;
      snapshot: unknown;
      checked_at: Date | string;
    }>(
      "SELECT version,revoked,quarantined,snapshot,checked_at FROM pcl_handover_source_controls ORDER BY plane",
    )
  ).rows;
}
function fixture() {
  const root = generateKeyPairSync("ed25519"),
    business = generateKeyPairSync("ed25519"),
    fixed = Date.now();
  let now = fixed;
  const source: HandoverSourceConnection = {
    connectionId: "synthetic-connection",
    issuerId: "synthetic-issuer",
    baseUrl: "https://synthetic-source.example.test/control/",
    controlPublicKey: root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    tokenEnv: "PCL_HANDOVER_TOKEN_SYNTHETIC",
    ownerIds: [ownerId],
  };
  const env = {
      CONTEXT_LAYER_HANDOVER_SOURCES: JSON.stringify([source]),
      PCL_HANDOVER_TOKEN_SYNTHETIC: "synthetic-secret-token-0123456789",
    },
    target = { objectId: "mem_synthetic_target", revision: 1 },
    iso = (delta = 0) => new Date(now + delta).toISOString();
  const authority = {
    policyVersion: "handover-source-authority-1",
    ownerId,
    scope: "work",
    target,
    issuerId: source.issuerId,
    keyId: "synthetic-key",
    publicKey: business.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    revision: 1,
    validFrom: iso(-1000),
    expiresAt: iso(600000),
    revoked: false,
    bindings: [
      {
        role: "accept_handover",
        principalId: "synthetic-account",
        member: { objectId: "mem_synthetic_person", revision: 1 },
      },
    ],
  };
  const lifecycle = {
    ownerId,
    issuerId: source.issuerId,
    receiptId: "synthetic-receipt",
    digest: "1".repeat(64),
    sequence: 1,
    checkedAt: iso(),
    validUntil: iso(30000),
    revoked: false,
  };
  const query: Parameters<HandoverEvidenceProvider["authority"]>[0] = {
      ownerId,
      issuerId: source.issuerId,
      keyId: authority.keyId,
      scope: "work",
      target,
    },
    lifeQuery: Parameters<HandoverEvidenceProvider["lifecycle"]>[0] = {
      ownerId,
      issuerId: source.issuerId,
      receiptId: lifecycle.receiptId,
    };
  const requests: {
    url: string;
    body: Record<string, unknown>;
    options: RequestInit;
  }[] = [];
  const reply = (
    request: Record<string, unknown>,
    data: unknown,
    change: Record<string, unknown> = {},
  ) => {
    const payload = {
      policyVersion: "handover-source-control-1",
      ...request,
      issuedAt: iso(),
      expiresAt: iso(30000),
      data,
      ...change,
    };
    return new Response(
      JSON.stringify({
        payload,
        signature: sign(
          null,
          sourceControlSigningBytes(payload),
          root.privateKey,
        ).toString("base64url"),
      }),
      { headers: { "content-type": "application/json" }, status: 200 },
    );
  };
  const fetcher = vi.fn<typeof fetch>(async (url, options) => {
    const body = JSON.parse(String(options?.body));
    requests.push({ url: String(url), body, options: options! });
    return reply(body, body.plane === "authority" ? authority : lifecycle);
  });
  const provider = new HttpHandoverEvidenceProvider(
    db,
    loadHandoverSourceConnections(env),
    { ownerId, writeEpoch: 1 },
    { env, fetch: fetcher, now: () => new Date(now) },
  );
  return {
    root,
    source,
    env,
    target,
    query,
    lifeQuery,
    authority,
    lifecycle,
    requests,
    fetcher,
    reply,
    provider,
    iso,
    setNow: (value: number) => {
      now = value;
    },
    now: () => now,
    signal: () => new AbortController().signal,
  };
}
describe("configured trusted source transport and durable controls", () => {
  it("keeps legacy transport errors available for the observation service's existing blocked mapping", async () => {
    const f = fixture();
    const transportError = Error("synthetic-legacy-transport-failure");
    f.fetcher.mockRejectedValue(transportError);
    await expect(f.provider.authority(f.query, f.signal())).rejects.toBe(
      transportError,
    );
    expect(await rows()).toEqual([]);
  });
  it("uses fixed authenticated endpoints with nonce-bound responses and stores only controls", async () => {
    const f = fixture();
    expect(await f.provider.authority(f.query, f.signal())).toEqual(
      f.authority,
    );
    expect(await f.provider.lifecycle(f.lifeQuery, f.signal())).toEqual(
      f.lifecycle,
    );
    expect(f.requests.map((r) => r.url)).toEqual([
      f.source.baseUrl + "authority",
      f.source.baseUrl + "lifecycle",
    ]);
    expect(f.requests[0].options).toMatchObject({
      method: "POST",
      redirect: "manual",
      cache: "no-store",
    });
    expect((await rows()).length).toBe(2);
    expect(JSON.stringify(await rows())).not.toContain(
      f.env.PCL_HANDOVER_TOKEN_SYNTHETIC,
    );
    expect(f.requests[0].body.challenge).not.toBe(f.requests[1].body.challenge);
  });
  it("returns no Provider without explicit configuration", () => {
    expect(
      configuredHandoverEvidenceProvider(
        db,
        { ownerId, writeEpoch: 1 },
        { env: {} },
      ),
    ).toBeNull();
  });
  it.each([
    { baseUrl: "http://source.example.test/" },
    { baseUrl: "https://user:password@source.example.test/" },
    { baseUrl: "https://source.example.test/?token=bad" },
    { baseUrl: "https://source.example.test/#frag" },
    { baseUrl: "https://source.example.test/no-slash" },
    { tokenEnv: "HOME" },
    { ownerIds: [] },
    { unexpected: true },
  ])("rejects unsafe or ambiguous operator configuration %j", (change) => {
    const f = fixture();
    expect(() =>
      loadHandoverSourceConnections({
        ...f.env,
        CONTEXT_LAYER_HANDOVER_SOURCES: JSON.stringify([
          { ...f.source, ...change },
        ]),
      }),
    ).toThrow();
  });
  it("rejects duplicate issuer and duplicated owner authorization", () => {
    const f = fixture();
    for (const config of [
      [f.source, f.source],
      [{ ...f.source, ownerIds: [ownerId, ownerId] }],
    ])
      expect(() =>
        loadHandoverSourceConnections({
          ...f.env,
          CONTEXT_LAYER_HANDOVER_SOURCES: JSON.stringify(config),
        }),
      ).toThrow();
  });
  it("rejects private root material and malformed config without exposing it", () => {
    const f = fixture();
    expect(() =>
      loadHandoverSourceConnections({
        ...f.env,
        CONTEXT_LAYER_HANDOVER_SOURCES: JSON.stringify([
          {
            ...f.source,
            controlPublicKey: f.root.privateKey
              .export({ type: "pkcs8", format: "pem" })
              .toString(),
          },
        ]),
      }),
    ).toThrow("配置不可用");
    expect(() =>
      loadHandoverSourceConnections({
        CONTEXT_LAYER_HANDOVER_SOURCES: "{synthetic_secret_bad_json",
      }),
    ).toThrow("配置不可用");
  });
  it("never contacts unapproved owner/issuer or sends empty credentials", async () => {
    const f = fixture();
    await expect(
      f.provider.authority({ ...f.query, ownerId: randomUUID() }, f.signal()),
    ).rejects.toBeDefined();
    await expect(
      f.provider.authority({ ...f.query, issuerId: "unapproved" }, f.signal()),
    ).rejects.toBeDefined();
    f.env.PCL_HANDOVER_TOKEN_SYNTHETIC = "";
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });
  it.each([302, 500])(
    "rejects status %s with no redirect or durable observation",
    async (status) => {
      const f = fixture();
      f.fetcher.mockImplementation(
        async () =>
          new Response("bad", {
            status,
            headers: {
              location: "https://other.example.test/",
              "content-type": "application/json",
            },
          }),
      );
      await expect(
        f.provider.authority(f.query, f.signal()),
      ).rejects.toBeDefined();
      expect(await rows()).toEqual([]);
    },
  );
  it("rejects oversized and invalid content before installing control", async () => {
    const f = fixture();
    for (const response of [
      new Response("small", { headers: { "content-type": "text/plain" } }),
      new Response("A".repeat(65537), {
        headers: { "content-type": "application/json" },
      }),
      new Response("small", {
        headers: {
          "content-type": "application/json",
          "content-length": "65537",
        },
      }),
    ]) {
      f.fetcher.mockImplementation(async () => response);
      await expect(
        f.provider.authority(f.query, f.signal()),
      ).rejects.toBeDefined();
    }
    expect(await rows()).toEqual([]);
  });
  it.each([
    { challenge: "replayed" },
    { plane: "lifecycle" },
    { connectionId: "other" },
    { query: { ownerId: "other" } },
    { issuedAt: "2100-01-01T00:00:00Z" },
    { expiresAt: "2020-01-01T00:00:00Z" },
  ])(
    "rejects authenticated but mismatched/replayed envelopes %j",
    async (change) => {
      const f = fixture();
      f.fetcher.mockImplementation(async (_u, options) =>
        f.reply(JSON.parse(String(options?.body)), f.authority, change),
      );
      await expect(
        f.provider.authority(f.query, f.signal()),
      ).rejects.toBeDefined();
      expect(await rows()).toEqual([]);
    },
  );
  it("wrong control signature does not install the data public key", async () => {
    const f = fixture();
    f.fetcher.mockImplementation(async (_u, options) => {
      const response = f.reply(JSON.parse(String(options?.body)), f.authority);
      const body = await response.json();
      body.signature = "A".repeat(86);
      return Response.json(body);
    });
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect(await rows()).toEqual([]);
  });
  it("rejects signed control data for the wrong exact target", async () => {
    const f = fixture();
    f.authority.target = { objectId: "mem_other_target", revision: 1 };
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect(await rows()).toEqual([]);
  });
  it("persists highest control version and refuses rollback after a new Provider instance", async () => {
    const f = fixture();
    f.authority.revision = 3;
    await f.provider.authority(f.query, f.signal());
    f.authority.revision = 2;
    const reopened = new HttpHandoverEvidenceProvider(
      db,
      [f.source],
      { ownerId, writeEpoch: 1 },
      { env: f.env, fetch: f.fetcher, now: () => new Date(f.now()) },
    );
    await expect(reopened.authority(f.query, f.signal())).rejects.toBeDefined();
    expect(Number((await rows())[0].version)).toBe(3);
  });
  it("quarantines same-version contradictory grants and cannot revive with newer content", async () => {
    const f = fixture();
    await f.provider.authority(f.query, f.signal());
    f.authority.bindings[0].principalId = "other-account";
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect((await rows())[0].quarantined).toBe(true);
    f.authority.revision = 2;
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
  });
  it("persists signed revocation and refuses higher active versions", async () => {
    const f = fixture();
    await f.provider.authority(f.query, f.signal());
    f.authority.revoked = true;
    f.authority.revision = 2;
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect((await rows())[0].revoked).toBe(true);
    expect(Number((await rows())[0].version)).toBe(2);
    f.authority.revoked = false;
    f.authority.revision = 3;
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
  });
  it("stores a first observed receipt revocation and refuses a fresh active echo", async () => {
    const f = fixture();
    f.lifecycle.revoked = true;
    await expect(
      f.provider.lifecycle(f.lifeQuery, f.signal()),
    ).rejects.toBeDefined();
    expect((await rows())[0].revoked).toBe(true);
    f.lifecycle.revoked = false;
    f.lifecycle.sequence = 2;
    await expect(
      f.provider.lifecycle(f.lifeQuery, f.signal()),
    ).rejects.toBeDefined();
  });
  it("freshness refresh keeps the stable version but refuses checkedAt regression", async () => {
    const f = fixture();
    await f.provider.lifecycle(f.lifeQuery, f.signal());
    const original = f.lifecycle.checkedAt;
    f.setNow(f.now() + 1000);
    f.lifecycle.checkedAt = f.iso();
    f.lifecycle.validUntil = f.iso(30000);
    await f.provider.lifecycle(f.lifeQuery, f.signal());
    expect(Number((await rows())[0].version)).toBe(1);
    f.lifecycle.checkedAt = original;
    await expect(
      f.provider.lifecycle(f.lifeQuery, f.signal()),
    ).rejects.toBeDefined();
  });
  it("renaming a connection cannot clear old controls", async () => {
    const f = fixture();
    await f.provider.authority(f.query, f.signal());
    f.source.connectionId = "renamed";
    const renamed = new HttpHandoverEvidenceProvider(
      db,
      [f.source],
      { ownerId, writeEpoch: 1 },
      { env: f.env, fetch: f.fetcher, now: () => new Date(f.now()) },
    );
    await expect(renamed.authority(f.query, f.signal())).rejects.toBeDefined();
    expect((await rows()).length).toBe(1);
    expect((await rows())[0].quarantined).toBe(true);
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
  });
  it("serializes competing versions without losing the maximum", async () => {
    const f = fixture();
    let calls = 0;
    f.fetcher.mockImplementation(async (_u, options) =>
      f.reply(JSON.parse(String(options?.body)), {
        ...f.authority,
        revision: ++calls === 1 ? 3 : 2,
      }),
    );
    await Promise.allSettled([
      f.provider.authority(f.query, f.signal()),
      f.provider.authority(f.query, f.signal()),
    ]);
    expect(Number((await rows())[0].version)).toBe(3);
  });
  it("maintaining or changing the epoch during transport blocks control publication", async () => {
    const f = fixture();
    f.fetcher.mockImplementation(async (_u, options) => {
      await db.query(
        "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
        [ownerId],
      );
      return f.reply(JSON.parse(String(options?.body)), f.authority);
    });
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect(await rows()).toEqual([]);
  });
  it("reauthorizes before publication and leaves no observation on revoked session", async () => {
    const f = fixture();
    const denied = new HttpHandoverEvidenceProvider(
      db,
      [f.source],
      {
        ownerId,
        writeEpoch: 1,
        reauthorize: async () => {
          throw Error("Synthetic revoked");
        },
      },
      { env: f.env, fetch: f.fetcher, now: () => new Date(f.now()) },
    );
    await expect(denied.authority(f.query, f.signal())).rejects.toBeDefined();
    expect(await rows()).toEqual([]);
  });
  it("account deletion removes only its own durable controls", async () => {
    const f = fixture();
    await f.provider.authority(f.query, f.signal());
    const other = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Other source owner')",
      [other, other + "@example.test"],
    );
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [other],
    );
    const fetcher = vi.fn<typeof fetch>(async (_u, options) =>
      f.reply(JSON.parse(String(options?.body)), {
        ...f.authority,
        ownerId: other,
      }),
    );
    const isolated = new HttpHandoverEvidenceProvider(
      db,
      [{ ...f.source, ownerIds: [other] }],
      { ownerId: other, writeEpoch: 1 },
      { env: f.env, fetch: fetcher, now: () => new Date(f.now()) },
    );
    await isolated.authority({ ...f.query, ownerId: other }, f.signal());
    expect((await rows()).length).toBe(2);
    await db.query("DELETE FROM users WHERE id=$1", [ownerId]);
    expect((await rows()).length).toBe(1);
    expect((await rows())[0].snapshot).toMatchObject({ ownerId: other });
  });
});
describe("control capacity", () => {
  it("refuses to trim anti-rollback history at the owner capacity", async () => {
    const f = fixture();
    await db.query(
      `INSERT INTO pcl_handover_source_controls(owner_id,issuer_id,plane,control_key,anchor_hash,version,content_hash,snapshot,checked_at) SELECT $1,'synthetic-seed','authority','seed:'||g::text,'seed',1,'seed','{}'::jsonb,now() FROM generate_series(1,4096) g`,
      [ownerId],
    );
    await expect(
      f.provider.authority(f.query, f.signal()),
    ).rejects.toBeDefined();
    expect((await rows()).length).toBe(4096);
  });
});
