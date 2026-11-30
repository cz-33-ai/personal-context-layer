import { randomUUID, generateKeyPairSync, sign } from "node:crypto";
import { beforeAll, afterAll, afterEach, it, expect, vi } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import {
  ensureAuthSchema,
  createSession,
  sessionCookie,
  hashToken,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { PortabilityService } from "../src/server/context-layer/portability";
import { NativeTransferFreezeService } from "../src/server/context-layer/native-transfer-freeze";
import { NativeTransferActivationService } from "../src/server/context-layer/native-transfer-activation";
import {
  NativeTransferProofService,
  transferEncode,
} from "../src/server/context-layer/native-transfer-proof";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import { parseBundle } from "../src/server/context-layer/portable-format";
import { activationState } from "../src/server/context-layer/activation-authorization";
import { requireOwnerRoute } from "../src/server/owner-routing";
import type { Actor } from "../src/shared/types";
let source: Database, target: Database;
const url =
    "https://transfer-source.example.test/api/portability/native-transfer-proof",
  origin = "https://transfer-target.example.test";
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
async function actor(db: Database) {
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic transfer',clock_timestamp())",
    [id, `${id}@example.test`],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  return {
    ownerId: id,
    scopes: ["all"],
    operations: ["read", "manage"],
  } satisfies Actor;
}
async function note(db: Database, owner: Actor, text: string) {
  const m = new MemoryService(db),
    cap = await m.ingestCapture(owner, {
      streamId: randomUUID(),
      sequence: 0,
      scope: "work",
      text,
      occurredAt: null,
      speaker: "user",
      idempotencyKey: randomUUID(),
    });
  const event = await m.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "event",
      title: text,
      text,
      occurredAt: null,
      attribution: "user",
    },
    sourceRefs: [{ captureId: cap.entityId, revision: 1, quote: text }],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  return { cap, event };
}
async function transferFixture(
  options: { person?: boolean; media?: boolean; upgraded?: boolean } = {},
) {
  const s = await actor(source),
    t = await actor(target),
    newNote = await note(source, s, "【合成】来源准确新原文"),
    oldNote = await note(target, t, "【合成】目标旧原文");
  const oldContext = await new ContextService(target).prepare(t, {
    scope: "work",
    task: "旧读取",
    budget: 16000,
  });
  if (options.person)
    await new MemoryService(source).commitMemory(s, {
      scope: "work",
      payload: {
        kind: "entity",
        entityType: "person",
        label: "来源",
        identityStatus: "source_local",
        mention: {
          captureId: newNote.cap.entityId,
          revision: 1,
          quote: "来源",
        },
        epistemicKind: "reported",
        confidence: { band: "medium", reasons: ["合成"] },
      },
      sourceRefs: [],
      derivedFrom: [{ objectId: newNote.event.entityId, revision: 1 }],
      idempotencyKey: randomUUID(),
    });
  if (options.upgraded) {
    const memory = new MemoryService(source),
      person = (await memory.listMemory(s, "work")).find(
        (r) => r.payload.kind === "entity",
      );
    if (!person || person.payload.kind !== "entity")
      throw Error("person fixture");
    await memory.commitMemory(s, {
      objectId: person.id,
      baseRevision: person.revision,
      scope: "work",
      payload: {
        ...person.payload,
        confidence: { band: "high", reasons: ["【合成】第二版核对"] },
      },
      sourceRefs: person.sourceRefs,
      derivedFrom: person.derivedFrom,
      idempotencyKey: randomUUID(),
    });
  }
  if (options.media) {
    const { AudioService } = await import("../src/server/context-layer/audio");
    await new AudioService(source, {
      transcribe: async () => {
        throw Error("no replay");
      },
      understand: async () => {
        throw Error("no replay");
      },
    }).ingest(s, {
      bytes: new Uint8Array([0, 1, 127, 255]),
      filename: "synthetic.wav",
      scope: "work",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
  }
  const bundle = await new PortabilityService(source).export(s),
    parsed = parseBundle(bundle, {
      maxRecords: 2000,
      metadataBytes: 16777216,
      mediaBytes: 67108864,
    });
  const restored = await new PortabilityService(target).restore(
    t,
    decodePortableZip(encodePortableZip(bundle)),
  );
  expect(restored.status).toBe("lifecycle_pending");
  const targetIdentity = await new PortabilityService(
    target,
  ).transferTargetIdentity(t);
  const keys = generateKeyPairSync("ed25519"),
    publicKey = keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE: "owner-v1",
    CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS: JSON.stringify([
      {
        id: "target",
        ownerId: s.ownerId,
        targetInstance: targetIdentity.instance,
        targetPortabilityId: targetIdentity.owner,
        targetOwnerId: t.ownerId,
      },
    ]),
    CONTEXT_LAYER_PORTABILITY_SIGNERS: JSON.stringify([
      { ownerId: s.ownerId, keyEnv: "PCL_PORTABILITY_SIGNING_KEY_TRANSFER" },
    ]),
    PCL_PORTABILITY_SIGNING_KEY_TRANSFER: keys.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION: "owner-v1",
    CONTEXT_LAYER_NATIVE_TRANSFER_SOURCES: JSON.stringify([
      {
        connectionId: "source",
        url,
        tokenEnv: "PCL_NATIVE_TRANSFER_TOKEN_SOURCE",
      },
    ]),
    PCL_NATIVE_TRANSFER_TOKEN_SOURCE: "T".repeat(43),
    CONTEXT_LAYER_NATIVE_TRANSFER_ISSUERS: JSON.stringify([
      { ownerId: s.ownerId, tokenEnv: "PCL_NATIVE_TRANSFER_ISSUER_SOURCE" },
    ]),
    PCL_NATIVE_TRANSFER_ISSUER_SOURCE: "T".repeat(43),
  };
  const frozen = await new NativeTransferFreezeService(source, {
    env,
    reauthorize: async () => {},
  }).freeze(s, {
    packageId: parsed.manifest.packageId,
    digest: parsed.digest,
    writeEpoch: 1,
    targetId: "target",
    idempotencyKey: randomUUID(),
    acknowledgement: "source_stops_until_forward_repair",
  });
  if (!frozen.receipt) throw Error("missing freeze");
  env.CONTEXT_LAYER_PORTABILITY_ORIGINS = JSON.stringify([
    {
      connectionId: "source",
      ownerId: t.ownerId,
      sourceOwnerId: s.ownerId,
      sourceInstance: frozen.receipt.sourceInstance,
      sourcePortabilityId: frozen.receipt.sourcePortabilityId,
      publicKey,
    },
  ]);
  const input = {
    restoreRunId: restored.runId,
    writeEpoch: 1,
    connectionId: "source",
    freezeId: frozen.receipt.freezeId,
    idempotencyKey: randomUUID(),
    acknowledgement: "unique_truth_forward_repair_only" as const,
  };
  const transport = vi.fn<typeof fetch>(async (_url, init) => {
    expect(_url).toBe(url);
    expect(init?.redirect).toBe("error");
    const result = await new NativeTransferProofService(source, {
      env,
      reauthorize: async () => {},
    }).issue(s, JSON.parse(String(init?.body)), init?.signal ?? undefined);
    return Response.json(result);
  });
  const service = (
    db = target,
    reauthorize: (d: Database, a: Actor) => Promise<void> = async () => {},
  ) =>
    new NativeTransferActivationService(db, {
      env,
      fetch: transport,
      reauthorize,
    });
  const token = await createSession(target, t.ownerId),
    cookie = sessionCookie(token).split(";")[0];
  const call = async (history = false, db = target, signal?: AbortSignal) => {
    for (const [k, v] of Object.entries(env))
      if (v !== undefined) vi.stubEnv(k, v);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_URL", origin);
    vi.stubGlobal("fetch", transport);
    const path = history
      ? "/v2/portability/native-transfer-activation-history"
      : "/v2/portability/activate-native-transfer";
    return handleApi(
      new Request(`${origin}/api${path}`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
        signal,
      }),
      path,
      db,
    );
  };
  return {
    s,
    t,
    newNote,
    oldNote,
    oldContext,
    bundle,
    restored,
    frozen,
    env,
    input,
    transport,
    service,
    call,
    token,
    cookie,
    keys,
    publicKey,
    targetIdentity,
  };
}

import { directoryMembers } from "../src/server/context-layer/portable-party-directory";
import {
  readPersonTransferProof,
  personTransferSigningBytes,
} from "../src/server/context-layer/native-person-transfer-proof";
import { personDirectorySigningBytes } from "../src/server/context-layer/native-person-transfer-directory";
import { hash } from "../src/server/context-layer/common";
async function fixture(upgraded = false) {
  const f = await transferFixture({ person: true, media: true, upgraded }),
    directory = generateKeyPairSync("ed25519"),
    personal = generateKeyPairSync("ed25519");
  const members = await directoryMembers(source, f.s.ownerId, "default");
  const party = {
    scope: members[0].scope,
    member: members[0].member,
    issuerId: "synthetic-directory",
    principalId: "synthetic-person",
    keyId: "person-key",
    publicKey: personal.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    roles: ["person_identity"],
  };
  const directoryKey = directory.publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  Object.assign(f.env, {
    CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION: undefined,
    CONTEXT_LAYER_NATIVE_TRANSFER_SOURCES: undefined,
    CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION: "owner-v1",
    CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES: JSON.stringify([
      {
        connectionId: "source",
        authorityId: "people",
        accountSubjectId: "synthetic-subject",
        publicKey: directoryKey,
        url: "https://transfer-source.example.test/api/portability/native-person-transfer-proof",
        tokenEnv: "PCL_PERSON_TRANSFER_TOKEN_SOURCE",
      },
    ]),
    PCL_PERSON_TRANSFER_TOKEN_SOURCE: "P".repeat(43),
    CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ISSUERS: JSON.stringify([
      { ownerId: f.s.ownerId, tokenEnv: "PCL_PERSON_TRANSFER_ISSUER_SOURCE" },
    ]),
    PCL_PERSON_TRANSFER_ISSUER_SOURCE: "P".repeat(43),
    CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES: JSON.stringify([
      {
        authorityId: "people",
        sourceOwnerId: f.s.ownerId,
        targetOwnerId: f.t.ownerId,
        sourceInstance: f.frozen.receipt!.sourceInstance,
        sourcePortabilityId: f.frozen.receipt!.sourcePortabilityId,
        sourceDatasetId: "default",
        accountSubjectId: "synthetic-subject",
        revision: 1,
        status: "active",
        validFrom: new Date(Date.now() - 60000).toISOString(),
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        keyEnv: "PCL_PARTY_DIRECTORY_KEY_TRANSFER",
        parties: [party],
      },
    ]),
    PCL_PARTY_DIRECTORY_KEY_TRANSFER: directory.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
  });
  const input = { ...f.input, mode: "trusted_person_transfer" as const };
  const transport = vi.fn<typeof fetch>(async (u, init) => {
    expect(u).toBe(
      "https://transfer-source.example.test/api/portability/native-person-transfer-proof",
    );
    expect(init?.redirect).toBe("error");
    return Response.json(
      await new NativeTransferProofService(source, {
        env: f.env,
        ordinaryPeople: true,
        reauthorize: async () => {},
      }).issue(f.s, JSON.parse(String(init?.body)), init?.signal ?? undefined),
    );
  });
  const service = (
    db = target,
    reauthorize: (d: Database, a: Actor) => Promise<void> = async () => {},
  ) =>
    new NativeTransferActivationService(db, {
      env: f.env,
      ordinaryPeople: true,
      fetch: transport,
      reauthorize,
    });
  const call = async (history = false, db = target, signal?: AbortSignal) => {
    for (const [k, v] of Object.entries(f.env)) {
      if (v !== undefined) vi.stubEnv(k, v);
      else vi.stubEnv(k, undefined);
    }
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_URL", origin);
    vi.stubGlobal("fetch", transport);
    const path = history
      ? "/v2/portability/native-person-transfer-activation-history"
      : "/v2/portability/activate-native-person-transfer";
    return handleApi(
      new Request(`${origin}/api${path}`, {
        method: "POST",
        headers: {
          Cookie: f.cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
        signal,
      }),
      path,
      db,
    );
  };
  return {
    ...f,
    input,
    transport,
    service,
    call,
    directory,
    personal,
    directoryKey,
    party,
    members,
  };
}
it("ordinary person transfer actually activates the byte ZIP with independent current directory", async () => {
  const f = await fixture();
  const result = await f.service().activate(f.t, f.input);
  expect(result).toMatchObject({
    purpose: "native_restore_activated",
    receipt: { trust: "cross_instance_person_frozen_source", writeEpoch: 2 },
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
  const route = await requireOwnerRoute(target, f.t.ownerId, "pcl");
  expect(route.datasetId).toBe(`restore:${f.input.restoreRunId}`);
  const people = await directoryMembers(target, f.t.ownerId, route.datasetId);
  expect(people).toEqual(f.members);
  expect(
    (await new MemoryService(target).listMemory(f.t, "work")).some(
      (r) =>
        r.payload.kind === "entity" &&
        r.payload.entityType === "person" &&
        r.dependenciesValid,
    ),
  ).toBe(true);
  await expect(
    requireOwnerRoute(source, f.s.ownerId, "pcl"),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  const old = (
    await target.query(
      "SELECT id FROM pcl_captures WHERE owner_id=$1 AND id=$2",
      [f.t.ownerId, f.oldNote.cap.entityId],
    )
  ).rows;
  expect(old).toHaveLength(0);
  const admission = (
    await target.query<{ transfer_authority: Record<string, unknown> }>(
      "SELECT transfer_authority FROM pcl_native_restore_admissions WHERE owner_id=$1",
      [f.t.ownerId],
    )
  ).rows[0];
  expect(admission.transfer_authority.protocol).toBe(
    "native-person-transfer-admission-1",
  );
  expect(JSON.stringify(admission)).not.toContain(
    f.env.PCL_PERSON_TRANSFER_TOKEN_SOURCE,
  );
  const count = f.transport.mock.calls.length;
  expect(await f.service().activate(f.t, f.input)).toMatchObject({
    status: "activation_history_found",
    canApply: false,
  });
  expect(f.transport).toHaveBeenCalledTimes(count);
});

function intercept(
  db: Database,
  pattern: RegExp,
  after: (tx: Database) => Promise<void>,
) {
  let hit = false;
  const wrap = (d: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const result = await d.query<T>(sql, params);
      if (!hit && pattern.test(sql)) {
        hit = true;
        await after(d);
      }
      return result;
    },
    transaction: (fn) => d.transaction((tx) => fn(wrap(tx))),
  });
  return { db: wrap(db), reached: () => hit };
}
async function truth(f: Awaited<ReturnType<typeof fixture>>) {
  return activationState(target, f.t.ownerId, false, undefined, [
    "pcl_native_transfer_commands",
    "pcl_portability_origin_commands",
    "pcl_portability_origin_controls",
    "pcl_portability_party_controls",
  ]);
}
async function rolledBack(
  f: Awaited<ReturnType<typeof fixture>>,
  before: string,
) {
  expect(await truth(f)).toBe(before);
  await expect(
    requireOwnerRoute(target, f.t.ownerId, "pcl", 1),
  ).resolves.toMatchObject({ datasetId: "default" });
  expect(
    (
      await target.query(
        "SELECT status,receipt FROM pcl_native_transfer_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "reserved", receipt: null }]);
}

it("verified person owner and dedicated machine HTTP perform actual transfer and minimal history", async () => {
  const f = await fixture(),
    personUrl =
      "https://transfer-source.example.test/api/portability/native-person-transfer-proof";
  f.transport.mockImplementation(async (_u, init) => {
    vi.stubEnv("APP_URL", new URL(personUrl).origin);
    try {
      return await handleApi(
        new Request(personUrl, {
          method: "POST",
          headers: init?.headers,
          body: init?.body,
          signal: init?.signal,
        }),
        "/portability/native-person-transfer-proof",
        source,
      );
    } finally {
      vi.stubEnv("APP_URL", origin);
    }
  });
  const r = await f.call();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    receipt: { trust: "cross_instance_person_frozen_source" },
  });
  expect((await f.call(true)).status).toBe(200);
  expect(f.transport).toHaveBeenCalledTimes(2);
  const fake = await handleApi(
    new Request(
      `${origin}/api/v2/portability/native-person-transfer-activation-history`,
      {
        method: "POST",
        headers: {
          Origin: origin,
          Authorization: `Bearer ${"P".repeat(43)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(f.input),
      },
    ),
    "/v2/portability/native-person-transfer-activation-history",
    target,
  );
  expect(fake.status).toBe(401);
});
for (const [field, value] of [
  ["accountSubjectId", "another"],
  ["sourceDatasetId", "another"],
  ["sourceWriteEpoch", 999],
  ["sourceRevision", 999],
  ["historyHash", "a".repeat(64)],
] as const)
  it(`independently signed directory wrong ${field} is refused`, async () => {
    const f = await fixture(),
      before = await truth(f),
      original = f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async (u, i) => {
      const result = await original(u, i),
        raw = (await result.json()).originalBase64,
        e = readPersonTransferProof(raw);
      Object.assign(e.payload.directory.payload, { [field]: value });
      e.payload.directory.signature = sign(
        null,
        personDirectorySigningBytes(e.payload.directory.payload),
        f.directory.privateKey,
      ).toString("base64url");
      e.signature = sign(
        null,
        personTransferSigningBytes(e.payload),
        f.keys.privateKey,
      ).toString("base64url");
      return Response.json({
        originalBase64: transferEncode(e).toString("base64"),
      });
    });
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    await rolledBack(f, before);
  });
for (const field of ["member", "recordHash", "roles"] as const)
  it(`correct directory signature cannot replace actual person ${field}`, async () => {
    const f = await fixture(),
      before = await truth(f),
      original = f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async (u, i) => {
      const e = readPersonTransferProof(
          (await (await original(u, i)).json()).originalBase64,
        ),
        p = e.payload.directory.payload.parties[0];
      if (field === "member") p.member.revision++;
      if (field === "recordHash") p.recordHash = "b".repeat(64);
      if (field === "roles") p.roles = ["accept_obligation"];
      e.payload.directory.signature = sign(
        null,
        personDirectorySigningBytes(e.payload.directory.payload),
        f.directory.privateKey,
      ).toString("base64url");
      e.signature = sign(
        null,
        personTransferSigningBytes(e.payload),
        f.keys.privateKey,
      ).toString("base64url");
      return Response.json({
        originalBase64: transferEncode(e).toString("base64"),
      });
    });
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    await rolledBack(f, before);
  });
for (const field of [
  "targetOwnerId",
  "freezeId",
  "commandHash",
  "restoreRunId",
  "authorityId",
] as const)
  it(`fresh source and directory signatures cannot change original transfer ${field}`, async () => {
    const f = await fixture(),
      before = await truth(f),
      original = f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async (u, i) => {
      const e = readPersonTransferProof(
        (await (await original(u, i)).json()).originalBase64,
      );
      e.payload.query[field] =
        field === "commandHash" ? "f".repeat(64) : randomUUID();
      e.payload.directory.payload.transferQuery = { ...e.payload.query };
      e.payload.directory.signature = sign(
        null,
        personDirectorySigningBytes(e.payload.directory.payload),
        f.directory.privateKey,
      ).toString("base64url");
      e.signature = sign(
        null,
        personTransferSigningBytes(e.payload),
        f.keys.privateKey,
      ).toString("base64url");
      return Response.json({
        originalBase64: transferEncode(e).toString("base64"),
      });
    });
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    await rolledBack(f, before);
  });
it("a previous challenge is refused in the second person round", async () => {
  const f = await fixture(),
    before = await truth(f),
    original = f.transport.getMockImplementation()!;
  let raw: string | undefined;
  f.transport.mockImplementation(async (u, i) => {
    raw ??= (await (await original(u, i)).json()).originalBase64;
    return Response.json({ originalBase64: raw });
  });
  await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
  await rolledBack(f, before);
  expect(f.transport).toHaveBeenCalledTimes(2);
});
for (const fault of [
  "flag",
  "same_root",
  "wrong_root",
  "wrong_subject",
  "url",
  "token",
] as const)
  it(`new person configuration ${fault} refuses admission`, async () => {
    const f = await fixture(),
      before = await truth(f),
      list = JSON.parse(f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES!);
    if (fault === "flag")
      f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION = "";
    if (fault === "same_root") list[0].publicKey = f.publicKey;
    if (fault === "wrong_root")
      list[0].publicKey = generateKeyPairSync("ed25519")
        .publicKey.export({ type: "spki", format: "pem" })
        .toString();
    if (fault === "wrong_subject") list[0].accountSubjectId = "another";
    if (fault === "url")
      list[0].url =
        "https://transfer-source.example.test/api/portability/native-transfer-proof";
    if (fault === "token") f.env.PCL_PERSON_TRANSFER_TOKEN_SOURCE = "";
    f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES = JSON.stringify(list);
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    expect(await truth(f)).toBe(before);
    if (["flag", "same_root", "url", "token"].includes(fault)) {
      expect(f.transport).not.toHaveBeenCalled();
      expect(
        (
          await target.query(
            "SELECT status FROM pcl_native_transfer_commands WHERE owner_id=$1",
            [f.t.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
    } else await rolledBack(f, before);
  });
for (const status of ["revoked", "quarantined", "observed"] as const)
  it(`same durable party floor ${status} with a higher revision cannot be bypassed`, async () => {
    const f = await fixture(),
      before = await truth(f);
    const control = {
      policyVersion: "portable-party-control-1",
      authorityId: "people",
      accountSubjectId: "synthetic-subject",
      root: hash(f.directoryKey),
      revision: 5,
      contentHash: "a".repeat(64),
      status,
      checkedAt: new Date().toISOString(),
    };
    await target.query(
      "INSERT INTO pcl_portability_party_controls(owner_id,source_instance,source_portability_id,data) VALUES($1,$2,$3,$4::jsonb)",
      [
        f.t.ownerId,
        f.frozen.receipt!.sourceInstance,
        f.frozen.receipt!.sourcePortabilityId,
        JSON.stringify(control),
      ],
    );
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    await rolledBack(f, before);
    const c = (
      await target.query<{ data: typeof control }>(
        "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows[0].data;
    expect(c.revision).toBe(5);
    expect(c.status).toBe(status);
    expect(c.contentHash).toBe(control.contentHash);
  });
it("independent directory root replacement becomes sticky quarantine on the old floor", async () => {
  const f = await fixture(),
    before = await truth(f);
  await target.query(
    "INSERT INTO pcl_portability_party_controls(owner_id,source_instance,source_portability_id,data) VALUES($1,$2,$3,$4::jsonb)",
    [
      f.t.ownerId,
      f.frozen.receipt!.sourceInstance,
      f.frozen.receipt!.sourcePortabilityId,
      JSON.stringify({
        policyVersion: "portable-party-control-1",
        authorityId: "people",
        accountSubjectId: "synthetic-subject",
        root: "a".repeat(64),
        revision: 1,
        contentHash: "b".repeat(64),
        status: "observed",
        checkedAt: new Date().toISOString(),
      }),
    ],
  );
  await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
  await rolledBack(f, before);
  expect(
    (
      await target.query<{ data: { status: string; root: string } }>(
        "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows[0].data,
  ).toMatchObject({ status: "quarantined", root: "a".repeat(64) });
});
it("directory revision change in second round leaves only original reserved command", async () => {
  const f = await fixture(),
    before = await truth(f),
    original = f.transport.getMockImplementation()!;
  let n = 0;
  f.transport.mockImplementation(async (u, i) => {
    if (n++) {
      const entries = JSON.parse(
        f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES!,
      );
      entries[0].revision = 2;
      f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES =
        JSON.stringify(entries);
    }
    return original(u, i);
  });
  await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
  await rolledBack(f, before);
  expect(f.transport).toHaveBeenCalledTimes(2);
  expect(await f.service().activate(f.t, f.input)).toMatchObject({
    status: "activation_reserved",
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
});
for (const stage of ["admission", "route"] as const)
  for (const fault of [
    "session",
    "verification",
    "cancel",
    "config",
    "body",
    "command",
    "directory_floor",
    "person_history",
  ] as const)
    it(`person ${stage} write followed by ${fault} rolls back actual target truth`, async () => {
      const f = await fixture(),
        before = await truth(f),
        controller = new AbortController();
      const hook = intercept(
        target,
        stage === "admission"
          ? /INSERT INTO pcl_native_restore_admissions/
          : /UPDATE pcl_owner_routes r SET active_dataset_id/,
        async (tx) => {
          if (fault === "session")
            expect(
              (
                await tx.query(
                  "DELETE FROM sessions WHERE token_hash=$1 RETURNING user_id",
                  [hashToken(f.token)],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "verification")
            expect(
              (
                await tx.query(
                  "UPDATE users SET email_verified_at=NULL WHERE id=$1 RETURNING id",
                  [f.t.ownerId],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "cancel") controller.abort();
          if (fault === "config") {
            f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION = "";
            vi.stubEnv("CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION", "");
          }
          if (fault === "body")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"【合成】写后改写\"') WHERE owner_id=$1 AND dataset_id='default' RETURNING id",
                  [f.t.ownerId],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "command")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_native_transfer_commands SET input_hash=$2 WHERE owner_id=$1 RETURNING owner_id",
                  [f.t.ownerId, "f".repeat(64)],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "person_history")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,label}',to_jsonb('【合成】写后人物历史替换'::text)) WHERE owner_id=$1 AND object_id=$2 RETURNING object_id",
                  [f.t.ownerId, f.members[0].member.objectId],
                )
              ).rows,
            ).toHaveLength(1);
          if (fault === "directory_floor")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_portability_party_controls SET data=jsonb_set(data,'{checkedAt}',to_jsonb('2099-01-01T00:00:00.000Z'::text)) WHERE owner_id=$1 RETURNING owner_id",
                  [f.t.ownerId],
                )
              ).rows,
            ).toHaveLength(1);
        },
      );
      const r = await f.call(false, hook.db, controller.signal);
      expect(hook.reached()).toBe(true);
      expect(r.status).toBe(
        fault === "session"
          ? 401
          : fault === "verification"
            ? 403
            : fault === "config"
              ? 503
              : 409,
      );
      await rolledBack(f, before);
    });
it("person final admission SQL natural expiry is HTTP401 and actual switch is rolled back", async () => {
  const f = await fixture(),
    before = await truth(f);
  const hook = intercept(
    target,
    /SELECT to_jsonb\(a\) AS row FROM pcl_native_restore_admissions a WHERE owner_id=\$1 AND dataset_id/,
    async (tx) => {
      expect(
        (
          await tx.query(
            "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1 RETURNING expires_at>clock_timestamp() AS initially_valid",
            [hashToken(f.token)],
          )
        ).rows,
      ).toEqual([{ initially_valid: true }]);
      await new Promise((r) => setTimeout(r, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE token_hash=$1",
            [hashToken(f.token)],
          )
        ).rows,
      ).toEqual([{ transaction_valid: true, actually_valid: false }]);
    },
  );
  const r = await f.call(false, hook.db);
  expect(hook.reached()).toBe(true);
  expect(r.status).toBe(401);
  await rolledBack(f, before);
});
it("new person history needs no directory, source, body or current flag", async () => {
  const f = await fixture();
  await f.service().activate(f.t, f.input);
  delete f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION;
  const hook = intercept(
    target,
    /FROM pcl_captures|FROM pcl_objects|FROM pcl_portability_party_controls/,
    async () => {
      throw Error("history cannot inspect body or directory");
    },
  );
  expect(await f.service(hook.db).history(f.t, f.input)).toMatchObject({
    status: "activation_history_found",
    canApply: false,
  });
  expect(hook.reached()).toBe(false);
  expect(f.transport).toHaveBeenCalledTimes(2);
});
it("old personless endpoint still refuses actual person bundle before reservation or networking", async () => {
  const f = await fixture();
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION = "owner-v1";
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_SOURCES = JSON.stringify([
    {
      connectionId: "source",
      url,
      tokenEnv: "PCL_NATIVE_TRANSFER_TOKEN_SOURCE",
    },
  ]);
  const { mode, ...old } = f.input;
  expect(mode).toBe("trusted_person_transfer");
  await expect(
    new NativeTransferActivationService(target, {
      env: f.env,
      fetch: f.transport,
      reauthorize: async () => {},
    }).activate(f.t, old),
  ).rejects.toMatchObject({ code: "native_transfer_person_binding_required" });
  expect(f.transport).not.toHaveBeenCalled();
  expect(
    (
      await target.query(
        "SELECT owner_id FROM pcl_native_transfer_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});

it("person current revision two and complete prior history transfer unchanged", async () => {
  const f = await fixture(true);
  expect(f.members[0].member.revision).toBe(2);
  const expected = (
    await source.query<{ row: unknown }>(
      "SELECT to_jsonb(v)-'owner_id'-'dataset_id' AS row FROM pcl_object_versions v WHERE owner_id=$1 AND object_id=$2 ORDER BY revision",
      [f.s.ownerId, f.members[0].member.objectId],
    )
  ).rows;
  await f.service().activate(f.t, f.input);
  expect(
    (
      await target.query<{ row: unknown }>(
        "SELECT to_jsonb(v)-'owner_id'-'dataset_id' AS row FROM pcl_object_versions v WHERE owner_id=$1 AND object_id=$2 ORDER BY revision",
        [f.t.ownerId, f.members[0].member.objectId],
      )
    ).rows,
  ).toEqual(expected);
  expect(
    await directoryMembers(
      target,
      f.t.ownerId,
      `restore:${f.input.restoreRunId}`,
    ),
  ).toEqual(f.members);
  const record = (await new MemoryService(target).listMemory(f.t, "work")).find(
    (r) => r.id === f.members[0].member.objectId,
  );
  expect(record?.payload).toMatchObject({
    kind: "entity",
    identityStatus: "source_local",
    label: "来源",
    confidence: { band: "high", reasons: ["【合成】第二版核对"] },
  });
});
for (const place of ["source", "target"] as const)
  it(`actual ${place} person history substitution cannot enable the pending copy`, async () => {
    const f = await fixture(true),
      before = await truth(f),
      original = f.transport.getMockImplementation()!;
    let changed = false;
    f.transport.mockImplementation(async (u, i) => {
      if (!changed) {
        changed = true;
        const db = place === "source" ? source : target,
          owner = place === "source" ? f.s.ownerId : f.t.ownerId;
        expect(
          (
            await db.query(
              "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,label}',to_jsonb('【合成】伪造旧人物'::text)) WHERE owner_id=$1 AND object_id=$2 AND revision=1 RETURNING object_id",
              [owner, f.members[0].member.objectId],
            )
          ).rows,
        ).toHaveLength(1);
      }
      return original(u, i);
    });
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    expect(changed).toBe(true);
    expect(
      (
        await target.query(
          "SELECT status FROM pcl_native_transfer_commands WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toEqual([{ status: "reserved" }]);
    expect(
      (await requireOwnerRoute(target, f.t.ownerId, "pcl", 1)).datasetId,
    ).toBe("default");
    if (place === "source") expect(await truth(f)).toBe(before);
  });
it("two contenders share one person command and two fresh source requests", async () => {
  const f = await fixture();
  const values = await Promise.all([
    f.service().activate(f.t, f.input),
    f.service().activate(f.t, f.input),
  ]);
  expect(values.some((v) => v?.purpose === "native_restore_activated")).toBe(
    true,
  );
  expect(f.transport).toHaveBeenCalledTimes(2);
  expect(
    (
      await target.query(
        "SELECT status FROM pcl_native_transfer_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "activated" }]);
});
it("failed person network result stays reserved and duplicates never request or renew", async () => {
  const f = await fixture(),
    before = await truth(f);
  f.transport.mockRejectedValue(new Error("synthetic network unavailable"));
  await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
  await rolledBack(f, before);
  delete f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES;
  delete f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION;
  expect(await f.service().activate(f.t, f.input)).toMatchObject({
    status: "activation_reserved",
    requestStillMayBeInFlight: true,
  });
  expect(f.transport).toHaveBeenCalledTimes(1);
});
it("old no-person confirmation refuses person admission and source bodies remain frozen", async () => {
  const f = await fixture();
  await f.service().activate(f.t, f.input);
  const targetKeys = generateKeyPairSync("ed25519"),
    signers = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_SIGNERS!);
  signers.push({
    ownerId: f.t.ownerId,
    keyEnv: "PCL_PORTABILITY_SIGNING_KEY_TARGET",
  });
  f.env.CONTEXT_LAYER_PORTABILITY_SIGNERS = JSON.stringify(signers);
  f.env.PCL_PORTABILITY_SIGNING_KEY_TARGET = targetKeys.privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  const { NativeTransferConfirmationService } =
    await import("../src/server/context-layer/native-transfer-confirmation");
  await expect(
    new NativeTransferConfirmationService(target, {
      env: f.env,
      reauthorize: async () => {},
    }).issue(f.t, {
      challenge: "c".repeat(43),
      commandHash: "a".repeat(64),
      freeze: f.frozen.receipt,
    }),
  ).rejects.toBeDefined();
  expect(
    (
      await source.query(
        "SELECT id FROM pcl_captures WHERE owner_id=$1 AND id=$2",
        [f.s.ownerId, f.newNote.cap.entityId],
      )
    ).rows,
  ).toHaveLength(1);
  await expect(
    requireOwnerRoute(source, f.s.ownerId, "pcl"),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
});

it("person transfer cannot bypass the existing source revocation floor", async () => {
  const f = await fixture();
  const { PortableOriginRevocationsService, originRevocationSigningBytes } =
    await import("../src/server/context-layer/portable-origin-revocations");
  const r = f.frozen.receipt!,
    payload = {
      policyVersion: "portable-origin-revocations-1" as const,
      sourceInstance: r.sourceInstance,
      sourcePortabilityId: r.sourcePortabilityId,
      sourceOwnerId: f.s.ownerId,
      revision: 100,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30000).toISOString(),
      revokedPackages: [{ packageId: r.packageId, digest: r.digest }],
    };
  const raw = transferEncode({
    payload,
    signature: sign(
      null,
      originRevocationSigningBytes(payload),
      f.keys.privateKey,
    ).toString("base64url"),
  }).toString("base64");
  await new PortableOriginRevocationsService(target, {
    env: f.env,
    reauthorize: async () => {},
  }).receive(f.t, {
    writeEpoch: 1,
    connectionId: "source",
    originalBase64: raw,
    idempotencyKey: randomUUID(),
  });
  await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
    code: "portable_restore_unavailable",
  });
  expect(f.transport).not.toHaveBeenCalled();
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});

it("target person activation needs no source signer, directory private key or source issuer credentials", async () => {
  const f = await fixture(),
    env = { ...f.env };
  for (const key of Object.keys(env))
    if (
      key.includes("SIGNING_KEY") ||
      key.includes("PARTY_DIRECTORY_KEY_") ||
      key.includes("ISSUER") ||
      key === "CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES"
    )
      delete env[key];
  const result = await new NativeTransferActivationService(target, {
    env,
    ordinaryPeople: true,
    fetch: f.transport,
    reauthorize: async () => {},
  }).activate(f.t, f.input);
  expect(result).toMatchObject({
    receipt: { trust: "cross_instance_person_frozen_source" },
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
});
for (const fault of [
  "source_key",
  "authority",
  "scope",
  "missing_person",
  "missing_identity_role",
  "expired",
] as const)
  it(`source directory configuration ${fault} never signs an admissible person transfer`, async () => {
    const f = await fixture(),
      before = await truth(f),
      entries = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES!);
    if (fault === "source_key")
      f.env.PCL_PARTY_DIRECTORY_KEY_TRANSFER =
        f.env.PCL_PORTABILITY_SIGNING_KEY_TRANSFER;
    if (fault === "authority") entries[0].authorityId = "another";
    if (fault === "scope") entries[0].parties[0].scope = "another";
    if (fault === "missing_person")
      entries[0].parties[0].member.objectId = "missing";
    if (fault === "missing_identity_role")
      entries[0].parties[0].roles = ["accept_obligation"];
    if (fault === "expired")
      entries[0].expiresAt = new Date(Date.now() - 1000).toISOString();
    f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES = JSON.stringify(entries);
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    await rolledBack(f, before);
    expect(f.transport).toHaveBeenCalledTimes(1);
  });
it("source directory withdrawal after frozen body read refuses signing", async () => {
  const f = await fixture(),
    before = await truth(f);
  let n = 0;
  const hook = intercept(
    source,
    /SELECT to_jsonb\(t\) AS data FROM \(SELECT .* FROM pcl_captures/,
    async () => {
      n++;
      delete f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES;
    },
  );
  f.transport.mockImplementation(async (_u, i) =>
    Response.json(
      await new NativeTransferProofService(hook.db, {
        env: f.env,
        ordinaryPeople: true,
        reauthorize: async () => {},
      }).issue(f.s, JSON.parse(String(i?.body))),
    ),
  );
  await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
  expect(hook.reached()).toBe(true);
  expect(n).toBe(1);
  await rolledBack(f, before);
});
it("legacy machine bearer cannot use the separate person proof issuer", async () => {
  const f = await fixture();
  for (const [k, v] of Object.entries(f.env))
    if (v !== undefined) vi.stubEnv(k, v);
  const personOrigin = "https://transfer-source.example.test";
  vi.stubEnv("APP_URL", personOrigin);
  const r = await handleApi(
    new Request(
      `${personOrigin}/api/portability/native-person-transfer-proof`,
      {
        method: "POST",
        headers: {
          Origin: personOrigin,
          Authorization: `Bearer ${"T".repeat(43)}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      },
    ),
    "/portability/native-person-transfer-proof",
    source,
  );
  expect(r.status).toBe(401);
});

for (const negative of ["revoked", "same_revision_conflict"] as const)
  it(`new person consumer persists ${negative} on the existing higher or equal party floor`, async () => {
    const f = await fixture(),
      before = await truth(f),
      entries = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES!);
    if (negative === "revoked") {
      entries[0].status = "revoked";
      f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES =
        JSON.stringify(entries);
    }
    const control = {
      policyVersion: "portable-party-control-1",
      authorityId: "people",
      accountSubjectId: "synthetic-subject",
      root: hash(f.directoryKey),
      revision: negative === "revoked" ? 5 : 1,
      contentHash: "b".repeat(64),
      status: "observed",
      checkedAt: new Date().toISOString(),
    };
    await target.query(
      "INSERT INTO pcl_portability_party_controls(owner_id,source_instance,source_portability_id,data) VALUES($1,$2,$3,$4::jsonb)",
      [
        f.t.ownerId,
        f.frozen.receipt!.sourceInstance,
        f.frozen.receipt!.sourcePortabilityId,
        JSON.stringify(control),
      ],
    );
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    await rolledBack(f, before);
    expect(
      (
        await target.query<{ data: typeof control }>(
          "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows[0].data,
    ).toMatchObject({
      revision: control.revision,
      status: negative === "revoked" ? "revoked" : "quarantined",
    });
  });

it("person proof producer refuses a complete independently signed envelope above its byte budget", async () => {
  const f = await fixture(),
    entries = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES!);
  entries[0].parties = Array.from({ length: 128 }, (_, i) => ({
    ...f.party,
    issuerId: `issuer_${i}_` + "i".repeat(145),
    principalId: `principal_${i}_` + "p".repeat(140),
    keyId: `key_${i}_` + "k".repeat(148),
  }));
  f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES = JSON.stringify(entries);
  const revoked = Array.from({ length: 1024 }, () => ({
    packageId: randomUUID(),
    digest: "a".repeat(64),
  }));
  expect(
    (
      await source.query(
        "UPDATE pcl_portability_seal_heads SET revoked_packages=$2::jsonb WHERE owner_id=$1 RETURNING owner_id",
        [f.s.ownerId, JSON.stringify(revoked)],
      )
    ).rows,
  ).toHaveLength(1);
  const r = f.frozen.receipt!,
    q = {
      challenge: "c".repeat(43),
      authorityId: "people",
      commandHash: hash(f.input),
      restoreRunId: f.input.restoreRunId,
      targetWriteEpoch: 1,
      targetOwnerId: f.t.ownerId,
      targetInstance: f.targetIdentity.instance,
      targetPortabilityId: f.targetIdentity.owner,
      sourceOwnerId: f.s.ownerId,
      sourceInstance: r.sourceInstance,
      sourcePortabilityId: r.sourcePortabilityId,
      freezeId: r.freezeId,
      packageId: r.packageId,
      digest: r.digest,
    };
  let signedBytes = 0,
    status: number | undefined;
  try {
    const result = await new NativeTransferProofService(source, {
      env: f.env,
      ordinaryPeople: true,
      reauthorize: async () => {},
    }).issue(f.s, q);
    signedBytes = Buffer.from(result.originalBase64, "base64").byteLength;
  } catch (error) {
    status = (error as { status?: number }).status;
  }
  expect({ signedBytes, status }).toEqual({ signedBytes: 0, status: 413 });
});
