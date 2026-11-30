import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import {
  ensureAuthSchema,
  createSession,
  sessionCookie,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import { MemoryService } from "../src/server/context-layer/memory";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import { PortableOriginSealsService } from "../src/server/context-layer/portable-origin-seals";
import {
  PortablePartyDirectoryService,
  directoryMembers,
  readPartyDirectory,
  directorySigningBytes,
} from "../src/server/context-layer/portable-party-directory";
import { hash } from "../src/server/context-layer/common";
import { activationState } from "../src/server/context-layer/activation-authorization";
import {
  directoryQuerySchema,
  type DirectoryPayload,
  type DirectoryQuery,
} from "../src/shared/portable-party-directory";
import type { Actor } from "../src/shared/types";
let source: Database,
  target: Database,
  owner: Actor,
  recipient: Actor,
  at: Date;
const root = generateKeyPairSync("ed25519"),
  directoryRoot = generateKeyPairSync("ed25519"),
  partyRoot = generateKeyPairSync("ed25519");
const pub = (k: typeof root) =>
  k.publicKey.export({ type: "spki", format: "pem" }).toString();
const priv = (k: typeof root) =>
  k.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const origin = "https://directory.example.test",
  token = "d".repeat(43);
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
function signed(p: DirectoryPayload) {
  return Buffer.from(
    JSON.stringify(
      canonical({
        payload: p,
        signature: sign(
          null,
          directorySigningBytes(p),
          directoryRoot.privateKey,
        ).toString("base64url"),
      }),
    ),
  ).toString("base64");
}
beforeAll(async () => {
  source = await createTestDatabase();
  target = await createTestDatabase();
  for (const d of [source, target]) {
    await ensureAuthSchema(d);
    await ensureOAuthSchema(d);
  }
});
afterAll(async () => {
  await source.close?.();
  await target.close?.();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  for (const d of [source, target]) await d.query("DELETE FROM users");
  at = new Date();
  async function account(d: Database): Promise<Actor> {
    const id = randomUUID();
    await d.query(
      "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'fixture','Synthetic directory',clock_timestamp())",
      [id, `${id}@example.test`],
    );
    await d.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [id],
    );
    return { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  }
  owner = await account(source);
  recipient = await account(target);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", origin);
});
async function fixture() {
  const memory = new MemoryService(source, { now: () => at }),
    text = "【合成】目录人物甲参与讨论。";
  const capture = await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text,
    speaker: "unknown",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const event = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成独立表达",
      text,
      attribution: "unknown",
      occurredAt: null,
    },
    sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  const person = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "entity",
      entityType: "person",
      label: "目录人物甲",
      identityStatus: "source_local",
      mention: {
        captureId: capture.entityId,
        revision: 1,
        quote: "目录人物甲",
      },
      epistemicKind: "reported",
      confidence: { band: "medium", reasons: ["合成"] },
    },
    sourceRefs: [],
    derivedFrom: [{ objectId: event.entityId, revision: 1 }],
    idempotencyKey: randomUUID(),
  });
  const portable = new PortabilityService(source, { now: () => at }),
    bundle = await portable.export(owner),
    manifest = JSON.parse(new TextDecoder().decode(bundle.files[0].bytes));
  const restored = await new PortabilityService(target, {
    now: () => at,
  }).restore(recipient, decodePortableZip(encodePortableZip(bundle)));
  const members = await directoryMembers(source, owner.ownerId, "default");
  const datasetId = (
    await target.query<{ dataset_id: string }>(
      "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
      [recipient.ownerId, restored.runId],
    )
  ).rows[0].dataset_id;
  const entry = {
    authorityId: "identity-authority",
    sourceOwnerId: owner.ownerId,
    targetOwnerId: recipient.ownerId,
    sourceInstance: manifest.originInstance,
    sourcePortabilityId: manifest.ownerPortabilityId,
    sourceDatasetId: "default",
    accountSubjectId: "account-subject",
    revision: 1,
    status: "active",
    validFrom: new Date(at.getTime() - 60000).toISOString(),
    expiresAt: new Date(at.getTime() + 3600000).toISOString(),
    keyEnv: "PCL_PARTY_DIRECTORY_KEY_TEST",
    parties: [
      {
        scope: "work",
        member: { objectId: person.entityId, revision: 1 },
        issuerId: "business-issuer",
        principalId: "party-principal",
        keyId: "party-key",
        publicKey: pub(partyRoot),
        roles: [
          "person_identity",
          "obligation_holder_consent",
          "authorize_terms_change",
        ],
      },
    ],
  };
  const env = {
    CONTEXT_LAYER_PORTABILITY_SIGNERS: JSON.stringify([
      { ownerId: owner.ownerId, keyEnv: "PCL_PORTABILITY_SIGNING_KEY_TEST" },
    ]),
    PCL_PORTABILITY_SIGNING_KEY_TEST: priv(root),
    CONTEXT_LAYER_PORTABILITY_ORIGINS: JSON.stringify([
      {
        connectionId: "synthetic",
        ownerId: recipient.ownerId,
        sourceOwnerId: owner.ownerId,
        sourceInstance: manifest.originInstance,
        sourcePortabilityId: manifest.ownerPortabilityId,
        publicKey: pub(root),
      },
    ]),
    CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES: JSON.stringify([
      {
        connectionId: "synthetic",
        url: origin + "/api/portability/origin-package-seal",
        tokenEnv: "PCL_PORTABILITY_SEAL_TOKEN_TEST",
      },
    ]),
    PCL_PORTABILITY_SEAL_TOKEN_TEST: token,
    CONTEXT_LAYER_PORTABILITY_SEAL_ISSUERS: JSON.stringify([
      { ownerId: owner.ownerId, tokenEnv: "PCL_PORTABILITY_SEAL_ISSUER_TEST" },
    ]),
    PCL_PORTABILITY_SEAL_ISSUER_TEST: token,
    CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES: JSON.stringify([entry]),
    PCL_PARTY_DIRECTORY_KEY_TEST: priv(directoryRoot),
    CONTEXT_LAYER_PORTABILITY_PARTY_AUTHORITIES: JSON.stringify([
      {
        ownerId: recipient.ownerId,
        connectionId: "synthetic",
        authorityId: entry.authorityId,
        accountSubjectId: entry.accountSubjectId,
        sourceOwnerId: owner.ownerId,
        sourceInstance: manifest.originInstance,
        sourcePortabilityId: manifest.ownerPortabilityId,
        publicKey: pub(directoryRoot),
        url: origin + "/api/portability/origin-party-directory",
        tokenEnv: "PCL_PARTY_DIRECTORY_TOKEN_TEST",
      },
    ]),
    PCL_PARTY_DIRECTORY_TOKEN_TEST: token,
  };
  await new PortableOriginSealsService(target, {
    env,
    now: () => at,
    reauthorize: async () => {},
    fetch: async (_u, init) =>
      Response.json(
        await new PortableOriginSealsService(source, {
          env,
          now: () => at,
          reauthorize: async () => {},
        }).issue(
          owner,
          JSON.parse(String(init?.body)),
          init?.signal ?? undefined,
        ),
      ),
  }).register(recipient, {
    writeEpoch: 1,
    connectionId: "synthetic",
    restoreRunId: restored.runId,
    idempotencyKey: randomUUID(),
  });
  const queries: DirectoryQuery[] = [];
  let alter: ((p: DirectoryPayload, index: number) => void) | undefined;
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    const q = directoryQuerySchema.parse(JSON.parse(String(init?.body)));
    queries.push(q);
    expect(init?.redirect).toBe("error");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${token}`,
    );
    const issued = await new PortablePartyDirectoryService(source, {
      env,
      now: () => at,
      reauthorize: async () => {},
    }).issue(owner, q, init?.signal ?? undefined);
    if (!alter) return Response.json(issued);
    const p = readPartyDirectory(issued.originalBase64).payload;
    alter(p, queries.length - 1);
    return Response.json({ originalBase64: signed(p) });
  });
  const command = {
    writeEpoch: 1,
    connectionId: "synthetic",
    restoreRunId: restored.runId,
    idempotencyKey: randomUUID(),
  };
  const service = (
    db = target,
    reauthorize: (tx: Database) => Promise<void> = async () => {},
  ) =>
    new PortablePartyDirectoryService(db, {
      env,
      now: () => at,
      fetch: transport,
      reauthorize,
    });
  const status = () =>
    service().status(recipient, {
      writeEpoch: 1,
      restoreRunId: restored.runId,
    });
  const sourceConfig = (edit: (c: typeof entry) => void) => {
    const c = JSON.parse(
      env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES,
    ) as (typeof entry)[];
    edit(c[0]);
    env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES = JSON.stringify(c);
  };
  const targetConfig = (edit: (c: Record<string, unknown>) => void) => {
    const c = JSON.parse(env.CONTEXT_LAYER_PORTABILITY_PARTY_AUTHORITIES);
    edit(c[0]);
    env.CONTEXT_LAYER_PORTABILITY_PARTY_AUTHORITIES = JSON.stringify(c);
  };
  return {
    memory,
    person,
    capture,
    portable,
    bundle,
    restored,
    datasetId,
    manifest,
    env,
    members,
    command,
    transport,
    queries,
    service,
    status,
    sourceConfig,
    targetConfig,
    alter: (fn: typeof alter) => {
      alter = fn;
    },
  };
}
async function rowCount(table: string) {
  return Number(
    (
      await target.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE owner_id=$1`,
        [recipient.ownerId],
      )
    ).rows[0].n,
  );
}
function intercepted(
  db: Database,
  match: string,
  action: (tx: Database) => Promise<void>,
): Database {
  let reached = false;
  const wrap = (d: Database): Database => ({
    query: async <T>(sql: string, params?: unknown[]) => {
      const r = await d.query<T>(sql, params);
      if (!reached && sql.includes(match)) {
        reached = true;
        await action(d);
      }
      return r;
    },
    transaction: (fn) => d.transaction((tx) => fn(wrap(tx))),
  });
  return wrap(db);
}
it("actual ZIP exact person association registers two independent challenges and remains isolated", async () => {
  const f = await fixture(),
    oldRoute = (
      await target.query("SELECT * FROM pcl_owner_routes WHERE owner_id=$1", [
        recipient.ownerId,
      ])
    ).rows;
  expect(await f.service().register(recipient, f.command)).toMatchObject({
    status: "registered",
    associationRegistered: true,
    activationAvailable: false,
    currentTrust: "pending",
    canApply: false,
  });
  expect(f.queries).toHaveLength(2);
  expect(f.queries[0].challenge).not.toBe(f.queries[1].challenge);
  expect(await f.status()).toMatchObject({
    partyAssociationCurrent: true,
    activationAvailable: false,
  });
  expect(await rowCount("pcl_portability_party_commands")).toBe(1);
  expect(await rowCount("pcl_portability_party_controls")).toBe(1);
  expect(
    (
      await target.query("SELECT * FROM pcl_owner_routes WHERE owner_id=$1", [
        recipient.ownerId,
      ])
    ).rows,
  ).toEqual(oldRoute);
  const data = JSON.stringify(
    (
      await target.query(
        "SELECT data FROM pcl_portability_party_commands WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows,
  );
  expect(data).not.toContain("目录人物甲");
  expect(data).not.toContain(token);
  expect(data).not.toContain("PRIVATE KEY");
  expect(f.restored.status).toBe("lifecycle_pending");
});
it("same original command and independent history never fetch or renew", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  f.transport.mockClear();
  at = new Date(at.getTime() + 31000);
  expect(await f.service().register(recipient, f.command)).toMatchObject({
    status: "history_found",
    purpose: "history_locator_only",
  });
  f.env.CONTEXT_LAYER_PORTABILITY_PARTY_AUTHORITIES = "";
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_found",
  });
  expect(f.transport).not.toHaveBeenCalled();
});
it("unfound original command is only an in-flight locator and creates no row", async () => {
  const f = await fixture();
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
  expect(await rowCount("pcl_portability_party_commands")).toBe(0);
  expect(f.transport).not.toHaveBeenCalled();
});
it.each([
  "authorityId",
  "accountSubjectId",
  "sourceOwnerId",
  "sourceInstance",
  "sourcePortabilityId",
  "url",
  "publicKey",
])("wrong target pinned %s fails closed", async (field) => {
  const f = await fixture();
  f.targetConfig((c) => {
    c[field] =
      field === "url"
        ? "http://untrusted.test/api/portability/origin-party-directory"
        : field === "publicKey"
          ? pub(root)
          : randomUUID();
  });
  await expect(f.service().register(recipient, f.command)).rejects.toThrow();
  expect(
    await f.status().catch(() => ({ partyAssociationCurrent: false })),
  ).toMatchObject({ partyAssociationCurrent: false });
});
it.each(["member", "key", "scope", "extra"])(
  "source roster %s cannot replace actual person evidence",
  async (kind) => {
    const f = await fixture();
    f.sourceConfig((c) => {
      if (kind === "member") c.parties[0].member.revision++;
      if (kind === "scope") c.parties[0].scope = "personal";
      if (kind === "key") c.parties[0].publicKey = priv(partyRoot);
      if (kind === "extra") c.parties.push({ ...c.parties[0] });
    });
    await expect(f.service().register(recipient, f.command)).rejects.toThrow();
    expect(await rowCount("pcl_portability_party_controls")).toBe(0);
  },
);
it.each([
  "owner",
  "dataset",
  "epoch",
  "restore",
  "package",
  "digest",
  "content",
  "record",
])("signed directory wrong %s is refused", async (kind) => {
  const f = await fixture();
  f.alter((p) => {
    if (kind === "owner") p.query.targetOwnerId = randomUUID();
    if (kind === "dataset") p.query.targetDatasetId = "other";
    if (kind === "epoch") p.query.targetWriteEpoch++;
    if (kind === "restore") p.query.restoreRunId = randomUUID();
    if (kind === "package") p.query.packageId = randomUUID();
    if (kind === "digest") p.query.digest = "a".repeat(64);
    if (kind === "content") p.contentBasis = "b".repeat(64);
    if (kind === "record") p.parties[0].recordHash = "c".repeat(64);
  });
  await expect(f.service().register(recipient, f.command)).rejects.toThrow();
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_reserved",
  });
});
it("same-version role conflict persists sticky quarantine and later higher active cannot revive", async () => {
  const f = await fixture();
  f.alter((p, i) => {
    if (i === 1) p.parties[0].roles = ["person_identity"];
  });
  expect(await f.service().register(recipient, f.command)).toMatchObject({
    status: "association_blocked",
    associationRegistered: false,
  });
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: false });
  f.alter(undefined);
  f.sourceConfig((c) => {
    c.revision = 2;
  });
  expect(
    await f
      .service()
      .register(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).toMatchObject({ status: "association_blocked" });
  expect(
    JSON.stringify(
      (
        await target.query(
          "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1",
          [recipient.ownerId],
        )
      ).rows,
    ),
  ).toContain("quarantined");
});
it("revocation is sticky across new commands and larger active revisions", async () => {
  const f = await fixture();
  f.sourceConfig((c) => {
    c.status = "revoked";
  });
  expect(await f.service().register(recipient, f.command)).toMatchObject({
    status: "association_blocked",
  });
  f.sourceConfig((c) => {
    c.status = "active";
    c.revision = 2;
  });
  expect(
    await f
      .service()
      .register(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).toMatchObject({ status: "association_blocked" });
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: false });
});
it("lower directory revision cannot replace a higher floor", async () => {
  const f = await fixture();
  f.sourceConfig((c) => {
    c.revision = 2;
  });
  await f.service().register(recipient, f.command);
  f.sourceConfig((c) => {
    c.revision = 1;
  });
  expect(
    await f
      .service()
      .register(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).toMatchObject({ status: "association_blocked" });
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: true });
});
it("a changed directory root cannot reset the stable source control", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  const replacement = generateKeyPairSync("ed25519");
  f.env.PCL_PARTY_DIRECTORY_KEY_TEST = priv(replacement);
  f.targetConfig((c) => {
    c.publicKey = pub(replacement);
  });
  expect(
    await f
      .service()
      .register(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).toMatchObject({ status: "association_blocked" });
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: false });
});
it.each(["expiry", "body", "seal", "token"])(
  "current association exits after %s changes",
  async (kind) => {
    const f = await fixture();
    await f.service().register(recipient, f.command);
    if (kind === "expiry") at = new Date(at.getTime() + 30000);
    if (kind === "body")
      await target.query(
        "UPDATE pcl_objects SET payload=jsonb_set(payload,'{label}','\"changed\"') WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
        [recipient.ownerId, f.datasetId, f.person.entityId],
      );
    if (kind === "seal")
      await target.query(
        "UPDATE pcl_portability_origin_controls SET status='quarantined' WHERE owner_id=$1",
        [recipient.ownerId],
      );
    if (kind === "token") f.env.PCL_PARTY_DIRECTORY_TOKEN_TEST = "e".repeat(43);
    expect(
      await f.status().catch(() => ({ partyAssociationCurrent: false })),
    ).toMatchObject({ partyAssociationCurrent: false });
  },
);
it.each([
  "session",
  "control",
  "microsecond",
  "configuration",
  "cancel",
  "clock",
])(
  "actual association UPDATE then %s change rolls back the final transaction to reserved",
  async (kind) => {
    const f = await fixture(),
      abort = new AbortController();
    const originalUser = (
      await target.query("SELECT to_jsonb(u) AS row FROM users u WHERE id=$1", [
        recipient.ownerId,
      ])
    ).rows;
    let reached = false;
    const db = intercepted(
      target,
      "UPDATE pcl_portability_party_commands SET data=",
      async (tx) => {
        reached = true;
        if (kind === "session")
          await tx.query(
            "UPDATE users SET email_verified_at=NULL WHERE id=$1",
            [recipient.ownerId],
          );
        if (kind === "control")
          await tx.query(
            "UPDATE pcl_portability_party_controls SET data=jsonb_set(data,'{revision}','9') WHERE owner_id=$1",
            [recipient.ownerId],
          );
        if (kind === "microsecond") {
          const changed = await tx.query(
            "UPDATE users SET created_at=created_at+interval '1 microsecond' WHERE id=$1 RETURNING to_jsonb(users) AS row",
            [recipient.ownerId],
          );
          expect(changed.rows).toHaveLength(1);
          expect(changed.rows).not.toEqual(originalUser);
        }
        if (kind === "configuration")
          f.env.PCL_PARTY_DIRECTORY_TOKEN_TEST = "f".repeat(43);
        if (kind === "cancel") abort.abort();
        if (kind === "clock") at = new Date(at.getTime() - 1);
      },
    );
    const auth = async (tx: Database) => {
      if (
        !(
          await tx.query(
            "SELECT id FROM users WHERE id=$1 AND email_verified_at IS NOT NULL",
            [recipient.ownerId],
          )
        ).rows.length
      )
        throw Error("withdrawn");
    };
    const before = await activationState(target, recipient.ownerId);
    await expect(
      f.service(db, auth).register(recipient, f.command, abort.signal),
    ).rejects.toThrow();
    expect(reached).toBe(true);
    expect(
      (
        await target.query(
          "SELECT to_jsonb(u) AS row FROM users u WHERE id=$1",
          [recipient.ownerId],
        )
      ).rows,
    ).toEqual(originalUser);
    expect(await rowCount("pcl_portability_party_controls")).toBe(0);
    expect(await f.service().history(recipient, f.command)).toMatchObject({
      status: "history_reserved",
    });
    expect(await activationState(target, recipient.ownerId)).not.toBe(before); // only the independently committed reservation remains
  },
);
it("cancelled initial request never reserves or makes a network request", async () => {
  const f = await fixture(),
    abort = new AbortController();
  abort.abort();
  await expect(
    f.service().register(recipient, f.command, abort.signal),
  ).rejects.toThrow();
  expect(await rowCount("pcl_portability_party_commands")).toBe(0);
  expect(f.transport).not.toHaveBeenCalled();
});
it("duplicate concurrent commands reserve once and never dispatch a second pair", async () => {
  const f = await fixture(),
    r = await Promise.all([
      f.service().register(recipient, f.command),
      f.service().register(recipient, f.command),
    ]);
  expect(r.map((x) => x.status).sort()).toEqual([
    "history_reserved",
    "registered",
  ]);
  expect(f.transport).toHaveBeenCalledTimes(2);
  expect(await rowCount("pcl_portability_party_commands")).toBe(1);
});
it("actual verified owner HTTP registers and restore inspection consumes association without activating", async () => {
  const f = await fixture();
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.transport);
  const cookie = sessionCookie(await createSession(target, recipient.ownerId));
  const post = (path: string, data: unknown) =>
    handleApi(
      new Request(origin + "/api/v2/portability/" + path, {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(data),
      }),
      "/v2/portability/" + path,
      target,
    );
  const registered = await post("register-origin-party-directory", f.command);
  expect(registered.status).toBe(200);
  expect(await registered.json()).toMatchObject({
    associationRegistered: true,
  });
  const response = await handleApi(
    new Request(origin + "/api/v2/portability/restores/" + f.restored.runId, {
      headers: { Cookie: cookie },
    }),
    "/v2/portability/restores/" + f.restored.runId,
    target,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "lifecycle_pending",
    active: false,
    partyAssociation: {
      partyAssociationCurrent: true,
      activationAvailable: false,
    },
  });
  expect((await post("origin-party-directory-history", f.command)).status).toBe(
    200,
  );
});
it("dedicated machine directory HTTP signs actual source state and token is not a workspace login", async () => {
  const f = await fixture();
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  const tuple = (
    await target.query<{ digest: string }>(
      "SELECT digest FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
      [recipient.ownerId, f.restored.runId],
    )
  ).rows[0];
  const q = {
    authorityId: "identity-authority",
    challenge: Buffer.alloc(32, 7).toString("base64url"),
    targetOwnerId: recipient.ownerId,
    targetDatasetId: "default",
    targetWriteEpoch: 1,
    restoreRunId: f.restored.runId,
    sourceOwnerId: owner.ownerId,
    sourceInstance: f.manifest.originInstance,
    sourcePortabilityId: f.manifest.ownerPortabilityId,
    packageId: f.manifest.packageId,
    digest: tuple.digest,
  };
  const response = await handleApi(
    new Request(origin + "/api/portability/origin-party-directory", {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(q),
    }),
    "/portability/origin-party-directory",
    source,
  );
  expect(response.status).toBe(200);
  const raw = await response.json();
  expect(
    readPartyDirectory(raw.originalBase64).payload.parties[0].member,
  ).toEqual({ objectId: f.person.entityId, revision: 1 });
  expect(
    (
      await handleApi(
        new Request(origin + "/api/workspace/status", {
          headers: { Authorization: `Bearer ${token}` },
        }),
        "/workspace/status",
        source,
      )
    ).status,
  ).toBe(401);
});
it("real SQL natural session expiry after association UPDATE returns HTTP 401 and keeps only reservation", async () => {
  const f = await fixture();
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.transport);
  const cookie = sessionCookie(await createSession(target, recipient.ownerId));
  let reached = false;
  const db = intercepted(
    target,
    "UPDATE pcl_portability_party_commands SET data=",
    async (tx) => {
      reached = true;
      await tx.query(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1",
        [recipient.ownerId],
      );
      expect(
        (
          await tx.query<{ valid: boolean }>(
            "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE user_id=$1",
            [recipient.ownerId],
          )
        ).rows[0].valid,
      ).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const row = (
        await tx.query<{ tx_valid: boolean; actual_valid: boolean }>(
          "SELECT expires_at>now() AS tx_valid,expires_at>clock_timestamp() AS actual_valid FROM sessions WHERE user_id=$1",
          [recipient.ownerId],
        )
      ).rows[0];
      expect(row).toEqual({ tx_valid: true, actual_valid: false });
    },
  );
  const r = await handleApi(
    new Request(
      origin + "/api/v2/portability/register-origin-party-directory",
      {
        method: "POST",
        headers: {
          Origin: origin,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(f.command),
      },
    ),
    "/v2/portability/register-origin-party-directory",
    db,
  );
  expect(reached).toBe(true);
  expect(r.status).toBe(401);
  expect(await rowCount("pcl_portability_party_controls")).toBe(0);
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_reserved",
  });
  expect(
    (
      await target.query<{ valid: boolean }>(
        "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE user_id=$1",
        [recipient.ownerId],
      )
    ).rows[0].valid,
  ).toBe(true);
});
it.each(["accountSubjectId", "sourceDatasetId", "unknown-role", "same-root"])(
  "source authority configuration %s does not gain implicit trust",
  async (kind) => {
    const f = await fixture();
    if (kind === "same-root") f.env.PCL_PARTY_DIRECTORY_KEY_TEST = priv(root);
    else if (kind === "unknown-role") {
      const entries = JSON.parse(
        f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES,
      );
      entries[0].parties[0].roles = ["owner"];
      f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES =
        JSON.stringify(entries);
    } else
      f.sourceConfig((c) => {
        c[kind as "accountSubjectId" | "sourceDatasetId"] = "untrusted";
      });
    await expect(f.service().register(recipient, f.command)).rejects.toThrow();
    expect(await rowCount("pcl_portability_party_controls")).toBe(0);
  },
);
it.each(["revision", "source-epoch", "source-revision", "shorter-window"])(
  "second round %s change never registers a current association",
  async (kind) => {
    const f = await fixture();
    f.alter((p, i) => {
      if (!i) return;
      if (kind === "revision") p.revision++;
      if (kind === "source-epoch") p.sourceWriteEpoch++;
      if (kind === "source-revision") p.sourceRevision++;
      if (kind === "shorter-window")
        p.expiresAt = new Date(Date.parse(p.expiresAt) - 1).toISOString();
    });
    const r = await f
      .service()
      .register(recipient, f.command)
      .catch(() => ({ associationRegistered: false }));
    expect(r).toMatchObject({ associationRegistered: false });
    expect(await f.status()).toMatchObject({ partyAssociationCurrent: false });
  },
);
it("source current package head must equal independently received source control", async () => {
  const f = await fixture();
  await f.portable.export(owner);
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toMatchObject({ code: "party_directory_source_changed" });
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_reserved",
  });
});
it("a second fresh command cannot publish two indistinguishable current associations", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  await expect(
    f
      .service()
      .register(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: "party_directory_ambiguous" });
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: true });
});
it.each(["client", "grant", "scope", "reauthorize", "extra-command"])(
  "owner gate %s prevents network and reservation",
  async (kind) => {
    const f = await fixture();
    const actor = {
      ...recipient,
      ...(kind === "client"
        ? { clientId: "agent" }
        : kind === "grant"
          ? { grantId: "grant" }
          : kind === "scope"
            ? { scopes: ["work"] }
            : {}),
    };
    const service =
      kind === "reauthorize"
        ? new PortablePartyDirectoryService(target, {
            env: f.env,
            now: () => at,
            fetch: f.transport,
          })
        : f.service();
    await expect(
      service.register(actor, {
        ...f.command,
        ...(kind === "extra-command" ? { preview: "not-authority" } : {}),
      }),
    ).rejects.toThrow();
    expect(f.transport).not.toHaveBeenCalled();
    expect(await rowCount("pcl_portability_party_commands")).toBe(0);
  },
);
it("a malformed extra owner history row is not silently ignored while reporting a current association", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  await target.query(
    "INSERT INTO pcl_portability_party_commands(owner_id,command_key,input_hash,restore_run_id,data) VALUES($1,'hidden','wrong',$2,'{}')",
    [recipient.ownerId, randomUUID()],
  );
  await expect(f.status()).rejects.toThrow();
});
it("hanging custom response body is cancelled without holding the owner transaction", async () => {
  const f = await fixture(),
    abort = new AbortController();
  let entered = false,
    cancelled = false;
  f.transport.mockImplementationOnce(async () => {
    entered = true;
    return new Response(
      new ReadableStream({
        pull: () => new Promise(() => {}),
        cancel: () => {
          cancelled = true;
        },
      }),
    );
  });
  const pending = f.service().register(recipient, f.command, abort.signal);
  while (!entered) await new Promise((resolve) => setTimeout(resolve, 1));
  expect(await rowCount("pcl_portability_party_commands")).toBe(1);
  abort.abort();
  await expect(pending).rejects.toThrow();
  expect(cancelled).toBe(true);
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_reserved",
  });
});
it.each([
  "empty",
  "bad-base64",
  "invalid-utf8",
  "noncanonical",
  "duplicate-key",
  "excess-depth",
  "oversized",
])("directory envelope %s is strictly rejected", (kind) => {
  const raw =
    kind === "empty"
      ? ""
      : kind === "bad-base64"
        ? "@@@@"
        : kind === "invalid-utf8"
          ? Buffer.from([255, 254]).toString("base64")
          : Buffer.from(
              kind === "noncanonical"
                ? '{ "payload":{} }'
                : kind === "duplicate-key"
                  ? '{"payload":{},"payload":{}}'
                  : kind === "excess-depth"
                    ? "[".repeat(34) + "0" + "]".repeat(34)
                    : "x".repeat(262145),
            ).toString("base64");
  expect(() => readPartyDirectory(raw)).toThrow();
});
it("authenticated lower-revision revocation with an older observation remains sticky and never lowers the floor", async () => {
  const f = await fixture();
  f.sourceConfig((c) => {
    c.revision = 2;
  });
  await f.service().register(recipient, f.command);
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: true });
  f.alter((p) => {
    p.status = "revoked";
    p.revision = 1;
    p.issuedAt = new Date(Date.parse(p.issuedAt) - 1).toISOString();
    p.expiresAt = new Date(Date.parse(p.expiresAt) - 1).toISOString();
  });
  expect(
    await f
      .service()
      .register(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).toMatchObject({ status: "association_blocked" });
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: false });
  const control = (
    await target.query<{
      data: { revision: number; status: string; checkedAt: string };
    }>("SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1", [
      recipient.ownerId,
    ])
  ).rows[0].data;
  expect(control).toMatchObject({
    revision: 2,
    status: "revoked",
    checkedAt: at.toISOString(),
  });
});
it("two principals in one issuer cannot silently alias the same person under different keys", async () => {
  const f = await fixture();
  f.sourceConfig((c) => {
    c.parties.push({
      ...c.parties[0],
      principalId: "alias",
      keyId: "alias-key",
    });
  });
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toMatchObject({ code: "party_directory_configuration" });
  expect(await rowCount("pcl_portability_party_controls")).toBe(0);
});
it("full 128-command ledger refuses before HTTP without trimming unknown history", async () => {
  const f = await fixture();
  const entries = Array.from({ length: 128 }, () => {
    const command = { ...f.command, idempotencyKey: randomUUID() };
    return {
      key: hash({ policy: "portable-party-command-1", command }),
      input: hash(command),
      run: command.restoreRunId,
      data: {
        policyVersion: "portable-party-reserved-1",
        ownerId: recipient.ownerId,
        datasetId: "default",
        command,
        commandHash: hash(command),
        startedAt: at.toISOString(),
      },
    };
  });
  await target.query(
    "INSERT INTO pcl_portability_party_commands(owner_id,command_key,input_hash,restore_run_id,data) SELECT $1,j->>'key',j->>'input',j->>'run',j->'data' FROM jsonb_array_elements($2::jsonb) j",
    [recipient.ownerId, JSON.stringify(entries)],
  );
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toMatchObject({ status: 413, code: "party_directory_capacity" });
  expect(f.transport).not.toHaveBeenCalled();
  expect(await rowCount("pcl_portability_party_commands")).toBe(128);
});
it("full 128-source control ledger refuses a new source before HTTP", async () => {
  const f = await fixture();
  await target.query(
    "INSERT INTO pcl_portability_party_controls(owner_id,source_instance,source_portability_id,data) SELECT $1,'synthetic-'||n,'source-'||n,'{}'::jsonb FROM generate_series(1,128) n",
    [recipient.ownerId],
  );
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toMatchObject({ status: 413, code: "party_directory_capacity" });
  expect(f.transport).not.toHaveBeenCalled();
  expect(await rowCount("pcl_portability_party_controls")).toBe(128);
  expect(await rowCount("pcl_portability_party_commands")).toBe(0);
});
it("cancelled isolated copy exits association and minimal original command history remains", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  await new PortabilityService(target, { now: () => at }).cancel(
    recipient,
    f.restored.runId,
  );
  await expect(f.status()).rejects.toThrow();
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_found",
    currentTrust: "pending",
  });
  expect(
    (
      await target.query(
        "SELECT id FROM pcl_objects WHERE owner_id=$1 AND dataset_id=$2",
        [recipient.ownerId, f.datasetId],
      )
    ).rows,
  ).toHaveLength(0);
});
it("actual exported ZIP does not install or carry directory qualifications, floors or original commands", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  const exported = decodePortableZip(
    encodePortableZip(
      await new PortabilityService(target, { now: () => at }).export(recipient),
    ),
  );
  const metadata = exported.files
    .map((file) => new TextDecoder().decode(file.bytes))
    .join("");
  expect(metadata).not.toContain("portable-party-association-1");
  expect(metadata).not.toContain("portable-party-control-1");
  expect(metadata).not.toContain(f.command.idempotencyKey);
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: true });
});
it("changing the target route epoch does not rebind a saved association or lose original history", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  await target.query(
    "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
    [recipient.ownerId],
  );
  expect(
    await f
      .service()
      .status(recipient, { writeEpoch: 2, restoreRunId: f.restored.runId }),
  ).toMatchObject({ partyAssociationCurrent: false });
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_found",
  });
});
it("same-subject metadata cannot let another authenticated owner consume this restore", async () => {
  const f = await fixture(),
    other = randomUUID();
  await target.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'fixture','Synthetic other',clock_timestamp())",
    [other, `${other}@example.test`],
  );
  await target.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [other],
  );
  const actor = { ...recipient, ownerId: other };
  await expect(f.service().register(actor, f.command)).rejects.toThrow();
  expect(f.transport).not.toHaveBeenCalled();
  expect(await f.service().history(actor, f.command)).toMatchObject({
    status: "history_not_found",
    ownerId: other,
  });
});
it("new independently received origin ledger head retires an older directory association", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: true });
  await f.portable.export(owner);
  const seal = new PortableOriginSealsService(target, {
    env: f.env,
    now: () => at,
    reauthorize: async () => {},
    fetch: async (_u, init) =>
      Response.json(
        await new PortableOriginSealsService(source, {
          env: f.env,
          now: () => at,
          reauthorize: async () => {},
        }).issue(
          owner,
          JSON.parse(String(init?.body)),
          init?.signal ?? undefined,
        ),
      ),
  });
  await seal.register(recipient, {
    ...f.command,
    idempotencyKey: randomUUID(),
  });
  expect(
    await seal.status(recipient, {
      writeEpoch: 1,
      restoreRunId: f.restored.runId,
    }),
  ).toMatchObject({ sourcePackageCurrent: true });
  expect(await f.status()).toMatchObject({ partyAssociationCurrent: false });
});
it("a final owner callback changing the independent source-seal configuration cannot return a current association", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  let sourceChecked = false,
    reached = false;
  const status = PortableOriginSealsService.prototype.status;
  vi.spyOn(PortableOriginSealsService.prototype, "status").mockImplementation(
    async function (this: PortableOriginSealsService, ...args) {
      const result = await status.apply(this, args);
      sourceChecked = true;
      return result;
    },
  );
  const service = f.service(target, async () => {
    if (sourceChecked) {
      reached = true;
      f.env.PCL_PORTABILITY_SEAL_TOKEN_TEST = "g".repeat(43);
    }
  });
  await expect(
    service.status(recipient, {
      writeEpoch: 1,
      restoreRunId: f.restored.runId,
    }),
  ).rejects.toThrow();
  expect(reached).toBe(true);
});
