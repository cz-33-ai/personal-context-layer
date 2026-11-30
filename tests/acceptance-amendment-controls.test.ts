import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { beforeAll, afterAll, beforeEach, it, expect } from "vitest";
import type { z } from "zod";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import {
  HttpAcceptanceAmendmentProvider,
  loadAmendmentSourceConnections,
} from "../src/server/context-layer/acceptance-amendment-source";
import {
  amendmentAuthoritySchema,
  amendmentControlQuery,
  amendmentControlKey,
  amendmentControlSigningBytes,
  encodeAmendmentControlEnvelope,
  type AmendmentControlEnvelope,
} from "../src/server/context-layer/acceptance-amendment-controls";
import type { AcceptanceAmendmentPayload } from "../src/server/context-layer/acceptance-amendment-material";
let db: Database, ownerId: string;
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  ownerId = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic amendment control')",
    [ownerId, ownerId + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [ownerId],
  );
});
const root = generateKeyPairSync("ed25519"),
  other = generateKeyPairSync("ed25519");
const pem = (key = root) =>
  key.publicKey.export({ type: "spki", format: "pem" }).toString();
function fixture() {
  let at = Date.now(),
    version = 1,
    revoked = false,
    calls = 0;
  const iso = (delta = 0) => new Date(at + delta).toISOString();
  const source = {
    connectionId: "synthetic-amendment",
    issuerId: "synthetic-issuer",
    baseUrl: "https://amendment.example.test/control/",
    controlPublicKey: pem(),
    tokenEnv: "PCL_AMENDMENT_TOKEN_TEST",
    ownerIds: [ownerId],
  };
  const env = {
    CONTEXT_LAYER_ACCEPTANCE_AMENDMENT_SOURCES: JSON.stringify([source]),
    PCL_AMENDMENT_TOKEN_TEST: "synthetic-amendment-secret-12345",
  };
  // An unsigned locator fixture only. The Provider does not claim to validate the complete business material.
  const payload: AcceptanceAmendmentPayload = {
    policyVersion: "acceptance-terms-amendment-evidence-1",
    effect: "amend_same_holder_terms",
    amendmentId: "synthetic-amendment",
    issuerId: source.issuerId,
    keyId: "material-key",
    ownerId,
    datasetId: "default",
    scope: "work",
    future: { objectId: "synthetic-future", revision: 1 },
    successor: { objectId: "synthetic-future", revision: 2 },
    originalEffect: { syntheticOpaqueHistory: true },
    changes: [
      {
        field: "deliverable",
        expected: "合成旧交付物",
        proposed: "合成新交付物",
      },
    ],
    proposedBusiness: { syntheticTerms: true },
    effectiveAt: iso(-500),
    issuedAt: iso(-400),
    expiresAt: iso(8640000),
    parties: [
      {
        role: "obligation_holder_consent",
        principalId: "holder",
        keyId: "holder-key",
        member: { objectId: "holder-person", revision: 1 },
        consentedAt: iso(-600),
      },
      {
        role: "authorize_terms_change",
        principalId: "authorizer",
        keyId: "authorizer-key",
        member: { objectId: "authorizer-person", revision: 1 },
        consentedAt: iso(-600),
      },
    ],
  };
  const query = amendmentControlQuery(payload);
  const requests: {
    url: string;
    init: RequestInit;
    request: Record<string, unknown>;
  }[] = [];
  let mutate: (e: AmendmentControlEnvelope) => void = () => {},
    transport: ((e: AmendmentControlEnvelope) => Response) | undefined;
  const fetcher: typeof fetch = async (url, init) => {
    const request = JSON.parse(String(init!.body));
    requests.push({ url: String(url), init: init!, request });
    const data =
      request.plane === "authority"
        ? {
            policyVersion: "acceptance-amendment-authority-1",
            query: request.query,
            revision: version,
            checkedAt: iso(),
            validUntil: iso(30000),
            revoked,
            publicKey: pem(),
            keyValidFrom: iso(-100000),
            keyExpiresAt: iso(100000),
            bindings: request.query.parties.map((p: object) => ({
              ...p,
              publicKey: pem(),
              validFrom: iso(-100000),
              expiresAt: iso(100000),
            })),
          }
        : {
            policyVersion: "acceptance-amendment-lifecycle-1",
            query: request.query,
            sequence: version,
            checkedAt: iso(),
            validUntil: iso(30000),
            revoked,
          };
    const e: AmendmentControlEnvelope = {
      payload: {
        ...request,
        policyVersion: "acceptance-amendment-control-1",
        issuedAt: iso(),
        expiresAt: iso(30000),
        data,
      },
      signature: "x".repeat(86),
    };
    mutate(e);
    e.signature = sign(
      null,
      amendmentControlSigningBytes(e.payload),
      root.privateKey,
    ).toString("base64url");
    return transport
      ? transport(e)
      : new Response(encodeAmendmentControlEnvelope(e), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
  };
  let onAuthorize: (tx: Database, n: number) => Promise<void> = async () => {};
  const guard = {
    ownerId,
    datasetId: "default",
    writeEpoch: 1,
    reauthorize: async (tx: Database) => {
      calls++;
      await onAuthorize(tx, calls);
    },
  };
  const options = { env, fetch: fetcher, now: () => new Date(at) };
  const provider = (s = [source]) =>
    new HttpAcceptanceAmendmentProvider(db, s, guard, options);
  return {
    source,
    env,
    query,
    payload,
    requests,
    guard,
    options,
    provider,
    advance: (ms: number) => {
      at += ms;
    },
    version: (v: number) => {
      version = v;
    },
    revoke: () => {
      revoked = true;
    },
    mutate: (fn: typeof mutate) => {
      mutate = fn;
    },
    transport: (fn: typeof transport) => {
      transport = fn;
    },
    authorize: (fn: typeof onAuthorize) => {
      onAuthorize = fn;
    },
  };
}
const signal = () => new AbortController().signal;
const rows = async () =>
  (
    await db.query(
      "SELECT * FROM pcl_handover_source_controls WHERE owner_id=$1 ORDER BY plane,control_key",
      [ownerId],
    )
  ).rows;
it("authenticates independent root role/key claims and lifecycle, preserves signed bytes, and stores only new namespace floors", async () => {
  const f = fixture();
  const a = await f.provider().authority(f.query, signal()),
    l = await f.provider().lifecycle(f.query, signal());
  expect(a).toMatchObject({
    purpose: "current_control_observation_only",
    permission: "none",
    canApply: false,
    rootAuthentication: "signature_verified",
    sourceAuthentication: "not_checked",
    currentDependencies: "not_checked",
    qualificationRegistered: false,
    effectWriteImplemented: false,
  });
  expect(
    JSON.parse(Buffer.from(a.originalBase64, "base64").toString()).payload
      .query,
  ).toEqual(f.query);
  expect(a.control.key).toBe(l.control.key);
  expect(await rows()).toHaveLength(2);
  expect(f.requests.map((r) => r.url)).toEqual([
    "https://amendment.example.test/control/amendment-authority",
    "https://amendment.example.test/control/amendment-lifecycle",
  ]);
  expect(f.requests[0].init).toMatchObject({
    redirect: "manual",
    cache: "no-store",
    method: "POST",
  });
  expect(f.requests[0].request.challenge).not.toBe(
    f.requests[1].request.challenge,
  );
});
it("all mutable proposal coordinates leave the original obligation floor stable", () => {
  const f = fixture(),
    q = structuredClone(f.query);
  q.datasetId = "another";
  q.future.revision = 7;
  q.successor.revision = 8;
  q.amendmentId = "other";
  q.keyId = "rotated";
  q.payloadDigest = "a".repeat(64);
  q.proposedBusinessDigest = "b".repeat(64);
  q.parties[0].member.revision++;
  expect(amendmentControlKey(q)).toBe(amendmentControlKey(f.query));
  q.future.objectId = "independent";
  q.successor.objectId = "independent";
  expect(amendmentControlKey(q)).not.toBe(amendmentControlKey(f.query));
});
it.each([
  "oldConfig",
  "http",
  "credentials",
  "query",
  "fragment",
  "directory",
  "privateKey",
  "algorithm",
  "duplicateIssuer",
  "duplicateOwner",
  "tokenPrefix",
])("rejects %s configuration without network", (fault) => {
  const f = fixture();
  const s = structuredClone(f.source);
  if (fault === "oldConfig") {
    expect(
      loadAmendmentSourceConnections({
        CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES:
          f.env.CONTEXT_LAYER_ACCEPTANCE_AMENDMENT_SOURCES,
      }),
    ).toEqual([]);
    return;
  }
  if (fault === "http") s.baseUrl = "http://example.test/";
  if (fault === "credentials")
    s.baseUrl = "https://user:password@example.test/";
  if (fault === "query") s.baseUrl += "?secret=x";
  if (fault === "fragment") s.baseUrl += "#x";
  if (fault === "directory") s.baseUrl = "https://example.test/file";
  if (fault === "privateKey")
    s.controlPublicKey = root.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString();
  if (fault === "algorithm")
    s.controlPublicKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
  if (fault === "duplicateOwner") s.ownerIds.push(ownerId);
  if (fault === "tokenPrefix") s.tokenEnv = "PCL_HANDOVER_TOKEN_OLD";
  expect(() =>
    f.provider(fault === "duplicateIssuer" ? [s, s] : [s]),
  ).toThrow();
  expect(f.requests).toHaveLength(0);
});
it.each([
  "owner",
  "dataset",
  "epoch",
  "session",
  "missingSession",
  "unconfiguredOwner",
  "cancelled",
])("denies %s before network", async (fault) => {
  const f = fixture(),
    c = new AbortController();
  if (fault === "owner") f.query.ownerId = "other";
  if (fault === "dataset") f.query.datasetId = "other";
  if (fault === "epoch") f.guard.writeEpoch++;
  if (fault === "session")
    f.authorize(async () => {
      throw new Error("session denied");
    });
  if (fault === "missingSession") {
    expect(
      () =>
        new HttpAcceptanceAmendmentProvider(
          db,
          [f.source],
          { ...f.guard, reauthorize: undefined! },
          f.options,
        ),
    ).toThrow();
    return;
  }
  if (fault === "unconfiguredOwner") f.source.ownerIds = ["other"];
  if (fault === "cancelled") c.abort();
  await expect(f.provider().authority(f.query, c.signal)).rejects.toThrow();
  expect(f.requests).toHaveLength(0);
  expect(await rows()).toHaveLength(0);
});
it.each([
  "query",
  "challenge",
  "plane",
  "connection",
  "issuer",
  "oldPolicy",
  "dataQuery",
  "role",
  "member",
  "principal",
  "keyId",
  "publicKey",
  "privateKey",
  "keyAfterIssue",
  "keyExpired",
  "roleAfterConsent",
  "roleExpired",
  "missingRole",
  "duplicateRole",
  "future",
  "expired",
  "longWindow",
  "innerWindow",
])("rejects signed %s root claims without storing a floor", async (fault) => {
  const f = fixture();
  f.mutate((e) => {
    const p = e.payload,
      d = p.data as z.infer<typeof amendmentAuthoritySchema>;
    if (fault === "query") p.query.amendmentId = "other";
    if (fault === "challenge") p.challenge = randomUUID();
    if (fault === "plane") p.plane = "lifecycle";
    if (fault === "connection") p.connectionId = "other";
    if (fault === "issuer") p.issuerId = "other";
    if (fault === "oldPolicy")
      Object.assign(p, { policyVersion: "handover-business-control-1" });
    if (fault === "dataQuery") d.query.payloadDigest = "a".repeat(64);
    if (fault === "role")
      Object.assign(d.bindings[0], { role: "release_original_obligation" });
    if (fault === "member") d.bindings[0].member.revision++;
    if (fault === "principal") d.bindings[0].principalId = "other";
    if (fault === "keyId") d.bindings[0].keyId = "other";
    if (fault === "publicKey") d.bindings[0].publicKey = pem(other); // A different root-attested key is valid; corruption is tested below instead.
    if (fault === "publicKey") d.bindings[0].publicKey = "invalid";
    if (fault === "privateKey")
      d.publicKey = root.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString();
    if (fault === "keyAfterIssue")
      d.keyValidFrom = new Date(Date.parse(f.query.issuedAt) + 1).toISOString();
    if (fault === "keyExpired") d.keyExpiresAt = p.issuedAt;
    if (fault === "roleAfterConsent")
      d.bindings[0].validFrom = new Date(
        Date.parse(d.bindings[0].consentedAt) + 1,
      ).toISOString();
    if (fault === "roleExpired") d.bindings[0].expiresAt = p.issuedAt;
    if (fault === "missingRole") d.bindings.pop();
    if (fault === "duplicateRole") d.bindings[1] = d.bindings[0];
    if (fault === "future")
      p.issuedAt = new Date(Date.parse(p.issuedAt) + 1).toISOString();
    if (fault === "expired") p.expiresAt = p.issuedAt;
    if (fault === "longWindow")
      p.expiresAt = new Date(Date.parse(p.issuedAt) + 30001).toISOString();
    if (fault === "innerWindow")
      d.validUntil = new Date(Date.parse(p.expiresAt) - 1).toISOString();
  });
  await expect(f.provider().authority(f.query, signal())).rejects.toThrow();
  expect(await rows()).toHaveLength(0);
});
it.each([
  "oldDomain",
  "wrongRoot",
  "duplicateKey",
  "BOM",
  "whitespace",
  "badUtf8",
  "oversize",
  "redirect",
  "type",
  "length",
])("rejects %s transport or signed wire response", async (fault) => {
  const f = fixture();
  f.transport((e) => {
    if (fault === "oldDomain")
      e.signature = sign(
        null,
        Buffer.from("pcl-handover-business-control-1\nsynthetic"),
        root.privateKey,
      ).toString("base64url");
    if (fault === "wrongRoot")
      e.signature = sign(
        null,
        amendmentControlSigningBytes(e.payload),
        other.privateKey,
      ).toString("base64url");
    let raw: Uint8Array = encodeAmendmentControlEnvelope(e);
    if (fault === "duplicateKey")
      raw = Buffer.from(
        Buffer.from(raw)
          .toString()
          .replace('"payload":', '"payload":{},"payload":'),
      );
    if (fault === "BOM")
      raw = Buffer.concat([Buffer.from([239, 187, 191]), raw]);
    if (fault === "whitespace") raw = Buffer.concat([Buffer.from(" "), raw]);
    if (fault === "badUtf8") raw = new Uint8Array([255]);
    if (fault === "oversize") raw = new Uint8Array(65537);
    return new Response(new Uint8Array(raw), {
      status: fault === "redirect" ? 302 : 200,
      headers: {
        "Content-Type": fault === "type" ? "text/plain" : "application/json",
        ...(fault === "length" ? { "Content-Length": "65537" } : {}),
      },
    });
  });
  await expect(f.provider().authority(f.query, signal())).rejects.toThrow();
  expect(await rows()).toHaveLength(0);
});
it("new instances retain maximum version, reject rollback, and accept only new same-content freshness", async () => {
  const f = fixture();
  f.version(5);
  const first = await f.provider().lifecycle(f.query, signal());
  f.advance(1000);
  f.version(4);
  await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
  expect((await rows())[0].version).toBe(5);
  f.version(5);
  const next = await f.provider().lifecycle(f.query, signal());
  expect(next.control.digest).toBe(first.control.digest);
  expect(next.control.checkedAt).not.toBe(first.control.checkedAt);
});
it("same-version different material quarantines the stable floor and a higher valid echo cannot revive it", async () => {
  const f = fixture();
  await f.provider().lifecycle(f.query, signal());
  const original = structuredClone(f.query);
  f.query.amendmentId = "another-receipt";
  f.query.payloadDigest = "a".repeat(64);
  await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
  expect((await rows())[0].quarantined).toBe(true);
  f.version(8);
  await expect(f.provider().lifecycle(original, signal())).rejects.toThrow();
  expect(await rows()).toHaveLength(1);
});
it.each([1, 9])(
  "authenticated revocation sequence %i remains sticky after new provider and higher valid response",
  async (v) => {
    const f = fixture();
    f.version(5);
    await f.provider().lifecycle(f.query, signal());
    f.version(v);
    f.revoke();
    await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
    const row = (await rows())[0];
    expect(row.revoked).toBe(true);
    expect(Number(row.version)).toBe(Math.max(v, 5));
    f.mutate((e) => {
      (e.payload.data as Record<string, unknown>).revoked = false;
    });
    f.version(10);
    await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
    expect((await rows())[0].revoked).toBe(true);
  },
);
it.each(["baseUrl", "connectionId", "root"])(
  "changing %s quarantines and restoring the old connection does not revive it",
  async (fault) => {
    const f = fixture();
    await f.provider().lifecycle(f.query, signal());
    const changed = { ...f.source };
    if (fault === "baseUrl")
      changed.baseUrl = "https://another.example.test/control/";
    if (fault === "connectionId") changed.connectionId = "another";
    if (fault === "root") {
      changed.controlPublicKey = pem(other);
      f.transport((e) => {
        e.signature = sign(
          null,
          amendmentControlSigningBytes(e.payload),
          other.privateKey,
        ).toString("base64url");
        return new Response(encodeAmendmentControlEnvelope(e), {
          headers: { "Content-Type": "application/json" },
        });
      });
    }
    await expect(
      f.provider([changed]).lifecycle(f.query, signal()),
    ).rejects.toThrow();
    expect((await rows())[0].quarantined).toBe(true);
    f.transport(undefined);
    f.version(2);
    await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
  },
);
it.each([
  "session",
  "cancel",
  "expiry",
  "epoch",
  "dataset",
  "snapshot",
  "floor",
  "delete",
])(
  "post-insert %s failure rolls the entire control write back",
  async (fault) => {
    const f = fixture(),
      c = new AbortController();
    let injected = false;
    f.authorize(async (tx, n) => {
      if (n !== 3) return;
      injected = true;
      if (fault === "session") throw new Error("session expired");
      if (fault === "cancel") c.abort();
      if (fault === "expiry") f.advance(10000);
      if (fault === "epoch")
        await tx.query(
          "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
          [ownerId],
        );
      if (fault === "dataset")
        await tx.query(
          "UPDATE pcl_owner_routes SET active_dataset_id='other' WHERE owner_id=$1",
          [ownerId],
        );
      if (fault === "snapshot")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET snapshot='{}'::jsonb WHERE owner_id=$1",
          [ownerId],
        );
      if (fault === "floor")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET version=version+1 WHERE owner_id=$1",
          [ownerId],
        );
      if (fault === "delete")
        await tx.query(
          "DELETE FROM pcl_handover_source_controls WHERE owner_id=$1",
          [ownerId],
        );
    });
    await expect(f.provider().lifecycle(f.query, c.signal)).rejects.toThrow();
    expect(injected).toBe(true);
    expect(f.requests).toHaveLength(1);
    expect(await rows()).toHaveLength(0);
    expect(
      (
        await db.query<{ write_epoch: number; active_dataset_id: string }>(
          "SELECT write_epoch,active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1",
          [ownerId],
        )
      ).rows[0],
    ).toMatchObject({ write_epoch: 1, active_dataset_id: "default" });
  },
);
it.each(["snapshot", "content", "version", "checked"])(
  "existing %s corruption is not washed away by a new root version",
  async (fault) => {
    const f = fixture();
    await f.provider().lifecycle(f.query, signal());
    const sql = {
      snapshot: "snapshot='{}'::jsonb",
      content: "content_hash=repeat('a',64)",
      version: "version=version+1",
      checked: "checked_at=checked_at-interval '1 second'",
    }[fault]!;
    await db.query(
      `UPDATE pcl_handover_source_controls SET ${sql} WHERE owner_id=$1`,
      [ownerId],
    );
    f.version(10);
    await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
  },
);
it("four concurrent independent observations serialize to one stable maximum row", async () => {
  const f = fixture();
  f.version(5);
  const r = await Promise.allSettled(
    Array.from({ length: 4 }, () => f.provider().lifecycle(f.query, signal())),
  );
  expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(4);
  expect(await rows()).toHaveLength(1);
  expect((await rows())[0].version).toBe(5);
});
it("checks complete owner capacity without trimming other control namespaces", async () => {
  const f = fixture();
  await db.query(
    `INSERT INTO pcl_handover_source_controls(owner_id,issuer_id,plane,control_key,anchor_hash,version,content_hash,snapshot,checked_at)
    SELECT $1,'synthetic-unrelated','authority',n::text,'anchor',1,'hash','{}'::jsonb,now() FROM generate_series(1,4096) AS n`,
    [ownerId],
  );
  await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
  expect(f.requests).toHaveLength(1);
  expect(await rows()).toHaveLength(4096);
});
it("fresh root response with earlier checkedAt cannot lower the stored observation", async () => {
  const f = fixture();
  await f.provider().lifecycle(f.query, signal());
  const old = await rows();
  f.advance(-1);
  f.version(2);
  await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
  expect(await rows()).toEqual(old);
});
it.each(["clockRollback", "deadline"])(
  "rejects %s during transport with no control writes",
  async (fault) => {
    const f = fixture();
    f.transport((e) => {
      f.advance(fault === "clockRollback" ? -1 : 10000);
      return new Response(encodeAmendmentControlEnvelope(e), {
        headers: { "Content-Type": "application/json" },
      });
    });
    await expect(f.provider().lifecycle(f.query, signal())).rejects.toThrow();
    expect(await rows()).toHaveLength(0);
  },
);
it("external cancellation interrupts a stalled custom response body and never installs a control", async () => {
  const f = fixture(),
    c = new AbortController();
  let cancelled = false;
  f.transport(
    () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start() {
            setTimeout(() => c.abort(), 10);
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
  );
  await expect(f.provider().lifecycle(f.query, c.signal)).rejects.toThrow();
  expect(cancelled).toBe(true);
  expect(await rows()).toHaveLength(0);
});
it.each(["principalAlias", "contradictoryPrincipal"])(
  "rejects %s query before any root request",
  async (fault) => {
    const f = fixture();
    if (fault === "principalAlias")
      f.query.parties[1].member = structuredClone(f.query.parties[0].member);
    else f.query.parties[1].principalId = f.query.parties[0].principalId;
    await expect(f.provider().authority(f.query, signal())).rejects.toThrow();
    expect(f.requests).toHaveLength(0);
  },
);
it("same person can have two explicit roles but the same key tuple cannot map to contradictory public keys", async () => {
  const f = fixture();
  const first = f.query.parties[0],
    second = f.query.parties[1];
  second.member = structuredClone(first.member);
  second.principalId = first.principalId;
  second.keyId = first.keyId;
  await f.provider().authority(f.query, signal());
  f.version(2);
  f.mutate((e) => {
    const d = e.payload.data as z.infer<typeof amendmentAuthoritySchema>;
    d.bindings[1].publicKey = pem(other);
  });
  await expect(f.provider().authority(f.query, signal())).rejects.toThrow();
  expect((await rows())[0].version).toBe(1);
});
it("late failure after transaction commit leaves only the authenticated control observation and never claims a business effect", async () => {
  const f = fixture();
  let transactions = 0;
  const wrapped: Database = {
    query: db.query.bind(db),
    transaction: async (fn) => {
      const value = await db.transaction(fn);
      transactions++;
      if (transactions === 2) f.advance(10000);
      return value;
    },
  };
  const p = new HttpAcceptanceAmendmentProvider(
    wrapped,
    [f.source],
    f.guard,
    f.options,
  );
  await expect(p.lifecycle(f.query, signal())).rejects.toThrow();
  expect(await rows()).toHaveLength(1);
});
it("new amendment observations preserve unrelated legacy control rows byte for byte", async () => {
  const f = fixture();
  await db.query(
    "INSERT INTO pcl_handover_source_controls(owner_id,issuer_id,plane,control_key,anchor_hash,version,content_hash,snapshot,checked_at,revoked) VALUES($1,$2,'authority','synthetic-legacy-key','legacy-anchor',9,'legacy-hash','{}'::jsonb,now(),true)",
    [ownerId, f.query.issuerId],
  );
  const before = (await rows())[0];
  await f.provider().authority(f.query, signal());
  expect(
    (await rows()).find((r) => r.control_key === "synthetic-legacy-key"),
  ).toEqual(before);
  expect(await rows()).toHaveLength(2);
});
