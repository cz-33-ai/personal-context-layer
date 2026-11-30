import { hash } from "../src/server/context-layer/common";
import { requireOwnerRoute } from "../src/server/owner-routing";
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
async function personFixture(upgraded = false) {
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

import { NativeTransferClosureService } from "../src/server/context-layer/native-transfer-closure";
import {
  retirementFrame,
  retirementFrameHash,
} from "../src/server/context-layer/native-transfer-retirement-state";
async function fixture(reserve = true) {
  const f = await personFixture(true);
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE = "owner-v1";
  const input = {
    originalCommand: f.input,
    idempotencyKey: randomUUID(),
    acknowledgement: "stop_original_activation_keep_source_frozen" as const,
  };
  if (reserve) {
    f.transport.mockRejectedValueOnce(Error("synthetic unknown network"));
    await expect(f.service().activate(f.t, f.input)).rejects.toThrow(
      "synthetic unknown network",
    );
    f.transport.mockClear();
  }
  const closeService = (
    db = target,
    reauthorize: (d: Database, a: Actor) => Promise<void> = async () => {},
  ) => new NativeTransferClosureService(db, { env: f.env, reauthorize });
  const closeCall = async (
    history = false,
    db = target,
    signal?: AbortSignal,
    value: unknown = input,
    cookie = f.cookie,
  ) => {
    for (const [k, v] of Object.entries(f.env))
      if (v !== undefined) vi.stubEnv(k, v);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_URL", origin);
    vi.stubGlobal("fetch", f.transport);
    const path = history
      ? "/v2/portability/native-transfer-closure-history"
      : "/v2/portability/close-native-transfer";
    return handleApi(
      new Request(`${origin}/api${path}`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(value),
        signal,
      }),
      path,
      db,
    );
  };
  return { ...f, closureInput: input, closeService, closeCall };
}
function intercept(
  db: Database,
  pattern: RegExp,
  after: (tx: Database) => Promise<void>,
) {
  let hit = false;
  const wrap = (inner: Database): Database => ({
    ...inner,
    query: async <T>(sql: string, params?: unknown[]) => {
      const r = await inner.query<T>(sql, params);
      if (!hit && pattern.test(sql)) {
        hit = true;
        await after(inner);
      }
      return r;
    },
    transaction: async (run) => inner.transaction((tx) => run(wrap(tx))),
  });
  return { db: wrap(db), reached: () => hit };
}

import { nativePersonTransferForwardSchema } from "../src/shared/native-transfer-forward";
import { NativeTransferRetirementService } from "../src/server/context-layer/native-transfer-retirement";
import { NativeTransferConfirmationService } from "../src/server/context-layer/native-transfer-confirmation";
async function forwardFixture(activate = false) {
  const f = await fixture();
  const closed = await f.closeService().close(f.t, f.closureInput);
  if (!closed.receipt) throw Error("closure fixture");
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION = undefined;
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION = "owner-v1";
  const input = {
    ...f.input,
    mode: "closed_person_transfer_forward" as const,
    acknowledgement: "closed_person_transfer_fresh_forward_only" as const,
    idempotencyKey: randomUUID(),
    originalClosure: f.closureInput,
  };
  const service = (
    db = target,
    reauthorize: (d: Database, a: Actor) => Promise<void> = async () => {},
  ) =>
    new NativeTransferActivationService(db, {
      env: f.env,
      fetch: f.transport,
      forward: true,
      ordinaryPeople: true,
      reauthorize,
    });
  const call = async (
    history = false,
    db = target,
    signal?: AbortSignal,
    value: unknown = input,
  ) => {
    for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_URL", origin);
    vi.stubGlobal("fetch", f.transport);
    const path = history
      ? "/v2/portability/native-person-transfer-forward-history"
      : "/v2/portability/activate-native-person-transfer-forward";
    return handleApi(
      new Request(`${origin}/api${path}`, {
        method: "POST",
        headers: {
          Cookie: f.cookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(value),
        signal,
      }),
      path,
      db,
    );
  };
  if (activate) {
    const r = await service().activate(f.t, input);
    expect(r).toMatchObject({
      purpose: "native_restore_activated",
      receipt: {
        trust: "cross_instance_person_forward_source",
        predecessorHash: hash(f.closureInput),
        closureId: closed.receipt.closureId,
      },
    });
  }
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ROOTS =
    JSON.stringify([
      {
        ownerId: f.t.ownerId,
        connectionId: "source",
        authorityId: "people",
        accountSubjectId: "synthetic-subject",
        publicKey: f.directoryKey,
      },
    ]);
  const targetKeys = generateKeyPairSync("ed25519");
  const confirmationUrl =
    origin + "/api/portability/native-person-transfer-forward-confirmation";
  Object.assign(f.env, {
    CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_RETIREMENT: "owner-v1",
    CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_CONFIRMATION_SOURCES:
      JSON.stringify([
        {
          ownerId: f.s.ownerId,
          targetId: "target",
          targetOwnerId: f.t.ownerId,
          targetInstance: f.targetIdentity.instance,
          targetPortabilityId: f.targetIdentity.owner,
          publicKey: targetKeys.publicKey
            .export({ type: "spki", format: "pem" })
            .toString(),
          url: confirmationUrl,
          tokenEnv: "PCL_PERSON_FORWARD_CONFIRMATION_TOKEN_TARGET",
        },
      ]),
    PCL_PERSON_FORWARD_CONFIRMATION_TOKEN_TARGET: "Z".repeat(43),
    CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_CONFIRMATION_ISSUERS:
      JSON.stringify([
        {
          ownerId: f.t.ownerId,
          tokenEnv: "PCL_PERSON_FORWARD_CONFIRMATION_ISSUER_TARGET",
        },
      ]),
    PCL_PERSON_FORWARD_CONFIRMATION_ISSUER_TARGET: "Z".repeat(43),
    CONTEXT_LAYER_PORTABILITY_SIGNERS: JSON.stringify([
      { ownerId: f.s.ownerId, keyEnv: "PCL_PORTABILITY_SIGNING_KEY_TRANSFER" },
      {
        ownerId: f.t.ownerId,
        keyEnv: "PCL_PORTABILITY_SIGNING_KEY_FORWARD_TARGET",
      },
    ]),
    PCL_PORTABILITY_SIGNING_KEY_FORWARD_TARGET: targetKeys.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
  });
  const confirmationTransport = vi.fn<typeof fetch>(async (u, init) => {
    expect(u).toBe(confirmationUrl);
    expect(init?.redirect).toBe("error");
    return Response.json(
      await new NativeTransferConfirmationService(target, {
        env: f.env,
        forward: true,
        ordinaryPeople: true,
        reauthorize: async () => {},
      }).issue(f.t, JSON.parse(String(init?.body)), init?.signal ?? undefined),
    );
  });
  const retirementInput = {
    freezeId: f.input.freezeId,
    writeEpoch: 2,
    idempotencyKey: randomUUID(),
    mode: "closed_person_transfer_forward" as const,
    acknowledgement: "source_body_retired_forward_only" as const,
  };
  const sourceToken = await createSession(source, f.s.ownerId),
    sourceCookie = sessionCookie(sourceToken).split(";")[0];
  const retireService = (
    db = source,
    reauthorize: (d: Database, a: Actor) => Promise<void> = async () => {},
  ) =>
    new NativeTransferRetirementService(db, {
      env: f.env,
      fetch: confirmationTransport,
      forward: true,
      ordinaryPeople: true,
      reauthorize,
    });
  const retireCall = async (
    history = false,
    db = source,
    signal?: AbortSignal,
  ) => {
    for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_URL", origin);
    vi.stubGlobal("fetch", confirmationTransport);
    const path = history
      ? "/v2/portability/native-person-transfer-forward-retirement-history"
      : "/v2/portability/retire-native-person-transfer-forward";
    return handleApi(
      new Request(`${origin}/api${path}`, {
        method: "POST",
        headers: {
          Cookie: sourceCookie,
          Origin: origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(retirementInput),
        signal,
      }),
      path,
      db,
    );
  };
  return {
    ...f,
    forwardInput: input,
    forwardService: service,
    forwardCall: call,
    closed,
    targetKeys,
    confirmationTransport,
    retirementInput,
    sourceToken,
    retireService,
    retireCall,
    confirmationUrl,
  };
}
it("actual closed predecessor advances through a separate fresh forward admission and source cleanup", async () => {
  const f = await forwardFixture();
  const r = await f.forwardCall();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    purpose: "native_restore_activated",
    receipt: {
      trust: "cross_instance_person_forward_source",
      closureId: f.closed.receipt!.closureId,
    },
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
  expect(await requireOwnerRoute(target, f.t.ownerId, "pcl", 2)).toMatchObject({
    datasetId: `restore:${f.restored.runId}`,
  });
  expect(await f.service().history(f.t, f.input)).toMatchObject({
    status: "activation_closed",
    originalActivationCanComplete: false,
  });
  expect(await f.closeService().history(f.t, f.closureInput)).toEqual(f.closed);
  expect((await f.retireCall()).status).toBe(200);
  expect(f.confirmationTransport).toHaveBeenCalledTimes(2);
  expect(
    (
      await source.query("SELECT * FROM pcl_captures WHERE owner_id=$1", [
        f.s.ownerId,
      ])
    ).rows,
  ).toHaveLength(0);
  expect(
    (
      await source.query(
        "SELECT mode,write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  ).toEqual([{ mode: "migrating", write_epoch: 3 }]);
  expect(
    (
      await target.query(
        "SELECT status,receipt FROM pcl_native_transfer_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "reserved", receipt: null }]);
  expect(await f.forwardService().history(f.t, f.forwardInput)).toMatchObject({
    status: "activation_history_found",
  });
});
it("actual forward target machine HTTP confirmation and verified source cleanup use separate credentials", async () => {
  const f = await forwardFixture(true);
  f.confirmationTransport.mockImplementation(async (u, init) => {
    vi.stubEnv("APP_URL", new URL(String(u)).origin);
    return handleApi(
      new Request(String(u), { ...init, headers: init?.headers }),
      "/portability/native-person-transfer-forward-confirmation",
      target,
    );
  });
  const r = await f.retireCall();
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    receipt: {
      protocol: "native-person-transfer-forward-source-retired-1",
      activation: { trust: "cross_instance_person_forward_source" },
    },
  });
});
it("new ordinary writes and reads on the forward-admitted route survive independent source cleanup", async () => {
  const f = await forwardFixture(true);
  const changed = await note(target, f.t, "【合成】前进接管后新增");
  const before = retirementFrameHash(
    await retirementFrame(target, f.t.ownerId),
  );
  expect((await f.retireCall()).status).toBe(200);
  expect(retirementFrameHash(await retirementFrame(target, f.t.ownerId))).toBe(
    before,
  );
  expect(
    (await new MemoryService(target).listMemory(f.t, "work")).map((r) => r.id),
  ).toContain(changed.event.entityId);
  expect(
    (
      await new ContextService(target).prepare(f.t, {
        scope: "work",
        task: "明确新读取",
        budget: 16000,
      })
    ).status,
  ).toBe("prepared");
});
it("forward command repeats only its own immutable history after activation flag removal", async () => {
  const f = await forwardFixture(true);
  f.transport.mockClear();
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION = undefined;
  expect(await f.forwardService().activate(f.t, f.forwardInput)).toMatchObject({
    status: "activation_history_found",
  });
  expect(f.transport).not.toHaveBeenCalled();
  expect(await f.closeService().history(f.t, f.closureInput)).toEqual(f.closed);
  expect(await f.service().history(f.t, f.input)).toMatchObject({
    status: "activation_closed",
  });
});
it("unknown new forward command stays reserved and cannot be resent or replaced under another key", async () => {
  const f = await forwardFixture();
  f.transport.mockRejectedValueOnce(Error("synthetic new unknown"));
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toThrow("synthetic new unknown");
  f.transport.mockClear();
  expect(await f.forwardService().activate(f.t, f.forwardInput)).toMatchObject({
    status: "activation_reserved",
    receipt: null,
  });
  await expect(
    f
      .forwardService()
      .activate(f.t, { ...f.forwardInput, idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.transport).not.toHaveBeenCalled();
  expect(await requireOwnerRoute(target, f.t.ownerId, "pcl", 1)).toMatchObject({
    datasetId: "default",
  });
});
for (const mode of [
  "missing_close",
  "close_hash",
  "original_row",
  "original_key",
  "original_epoch",
  "connection",
  "freeze",
  "person_mode",
] as const)
  it(`accurate predecessor required before source networking: ${mode}`, async () => {
    const f = await forwardFixture();
    let c: unknown = f.forwardInput;
    if (mode === "missing_close")
      await target.query(
        "DELETE FROM pcl_native_transfer_closures WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (mode === "close_hash")
      await target.query(
        "UPDATE pcl_native_transfer_closures SET input_hash='changed' WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (mode === "original_row")
      await target.query(
        "UPDATE pcl_native_transfer_commands SET status='activated' WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (mode === "original_key")
      c = {
        ...f.forwardInput,
        originalClosure: { ...f.closureInput, idempotencyKey: randomUUID() },
      };
    if (mode === "original_epoch")
      c = {
        ...f.forwardInput,
        originalClosure: {
          ...f.closureInput,
          originalCommand: { ...f.input, writeEpoch: 2 },
        },
      };
    if (mode === "connection") c = { ...f.forwardInput, connectionId: "other" };
    if (mode === "freeze") c = { ...f.forwardInput, freezeId: randomUUID() };
    if (mode === "person_mode")
      c = {
        ...f.forwardInput,
        originalClosure: {
          ...f.closureInput,
          originalCommand: { ...f.input, mode: "invalid_domain" },
        },
      };
    await expect(f.forwardService().activate(f.t, c)).rejects.toBeDefined();
    expect(f.transport).not.toHaveBeenCalled();
    expect(
      (
        await target.query(
          "SELECT * FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
  });
it("unclosed reserved predecessor cannot authorize a new forward attempt", async () => {
  const f = await forwardFixture();
  await target.query(
    "DELETE FROM pcl_native_transfer_closures WHERE owner_id=$1",
    [f.t.ownerId],
  );
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.transport).not.toHaveBeenCalled();
});
it("replay of a proof bound to the closed original command is refused", async () => {
  const f = await forwardFixture(),
    actual = f.transport.getMockImplementation()!;
  f.transport.mockImplementation(async (u, init) =>
    actual(u, {
      ...init,
      body: JSON.stringify({
        ...JSON.parse(String(init?.body)),
        commandHash: hash(f.input),
      }),
    }),
  );
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toMatchObject({ status: 409 });
  expect(
    (
      await target.query(
        "SELECT status FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "reserved" }]);
});
it("same first forward proof cannot be replayed in the second challenge", async () => {
  const f = await forwardFixture(),
    actual = f.transport.getMockImplementation()!;
  let raw: unknown;
  f.transport.mockImplementation(async (u, init) => {
    if (!raw) raw = await (await actual(u, init)).json();
    return Response.json(raw);
  });
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.transport).toHaveBeenCalledTimes(2);
});
it("withdrawn forward flag after first source request leaves only reserved command", async () => {
  const f = await forwardFixture(),
    actual = f.transport.getMockImplementation()!;
  f.transport.mockImplementation(async (...args) => {
    const r = await actual(...args);
    f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION = undefined;
    return r;
  });
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toMatchObject({ status: 503 });
  expect(await requireOwnerRoute(target, f.t.ownerId, "pcl", 1)).toMatchObject({
    datasetId: "default",
  });
});
for (const mode of [
  "closure_deleted",
  "closure_mutated",
  "session",
  "verified",
  "cancel",
  "route",
  "microsecond",
] as const)
  it(`actual forward command publication then ${mode} rolls target activation back`, async () => {
    const f = await forwardFixture(),
      controller = new AbortController();
    const proxy = intercept(
      target,
      /UPDATE pcl_native_transfer_forward_commands SET status='activated'/,
      async (tx) => {
        if (mode === "closure_deleted")
          await tx.query(
            "DELETE FROM pcl_native_transfer_closures WHERE owner_id=$1",
            [f.t.ownerId],
          );
        if (mode === "closure_mutated")
          await tx.query(
            "UPDATE pcl_native_transfer_closures SET receipt=jsonb_set(receipt,'{closedAt}',to_jsonb($2::text)) WHERE owner_id=$1",
            [f.t.ownerId, new Date(Date.now() + 1).toISOString()],
          );
        if (mode === "session")
          await tx.query("DELETE FROM sessions WHERE token_hash=$1", [
            hashToken(f.token),
          ]);
        if (mode === "verified")
          await tx.query(
            "UPDATE users SET email_verified_at=NULL WHERE id=$1",
            [f.t.ownerId],
          );
        if (mode === "cancel") controller.abort();
        if (mode === "route")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [f.t.ownerId],
          );
        if (mode === "microsecond") {
          const r = await tx.query(
            "UPDATE pcl_context_reads SET created_at=created_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING *",
            [f.t.ownerId],
          );
          expect(r.rows).toHaveLength(1);
        }
      },
    );
    const r = await f.forwardCall(false, proxy.db, controller.signal);
    expect(r.status).toBe(
      mode === "session" ? 401 : mode === "verified" ? 403 : 409,
    );
    expect(proxy.reached()).toBe(true);
    expect(
      await requireOwnerRoute(target, f.t.ownerId, "pcl", 1),
    ).toMatchObject({ datasetId: "default" });
    expect(
      (
        await target.query(
          "SELECT status,receipt FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toEqual([{ status: "reserved", receipt: null }]);
    expect(
      (
        await target.query(
          "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(await f.closeService().history(f.t, f.closureInput)).toEqual(
      f.closed,
    );
  });
it("actual forward publication SQL natural session expiry gives HTTP401 and preserves reserved and original closure", async () => {
  const f = await forwardFixture();
  const proxy = intercept(
    target,
    /UPDATE pcl_native_transfer_forward_commands SET status='activated'/,
    async (tx) => {
      await tx.query(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1",
        [hashToken(f.token)],
      );
      expect(
        (
          await tx.query(
            "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE token_hash=$1",
            [hashToken(f.token)],
          )
        ).rows,
      ).toEqual([{ valid: true }]);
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
  expect((await f.forwardCall(false, proxy.db)).status).toBe(401);
  expect(proxy.reached()).toBe(true);
  expect(await f.closeService().history(f.t, f.closureInput)).toEqual(f.closed);
  expect(
    (
      await target.query(
        "SELECT status,receipt FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "reserved", receipt: null }]);
});
for (const mode of [
  "closure",
  "original",
  "forward",
  "admission",
  "floor",
] as const)
  it(`forward target confirmation refuses preexisting ${mode} inconsistency and source body remains`, async () => {
    const f = await forwardFixture(true);
    if (mode === "closure")
      await target.query(
        "DELETE FROM pcl_native_transfer_closures WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (mode === "original")
      await target.query(
        "UPDATE pcl_native_transfer_commands SET status='activated' WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (mode === "forward")
      await target.query(
        "UPDATE pcl_native_transfer_forward_commands SET input_hash='changed' WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (mode === "admission")
      await target.query(
        "UPDATE pcl_native_restore_admissions SET transfer_authority=jsonb_set(transfer_authority,'{predecessor,closureId}',to_jsonb($2::text)) WHERE owner_id=$1",
        [f.t.ownerId, randomUUID()],
      );
    if (mode === "floor") {
      const r = await target.query(
        "UPDATE pcl_portability_origin_controls SET data=jsonb_set(data,'{observedAt}',to_jsonb(((data->>'observedAt')::timestamptz+interval '1 microsecond')::text)) WHERE owner_id=$1 RETURNING *",
        [f.t.ownerId],
      );
      expect(r.rows).toHaveLength(1);
    }
    await expect(
      f.retireService().retire(f.s, f.retirementInput),
    ).rejects.toBeDefined();
    expect(
      (
        await source.query("SELECT * FROM pcl_captures WHERE owner_id=$1", [
          f.s.ownerId,
        ])
      ).rows,
    ).not.toHaveLength(0);
    expect(
      (
        await source.query(
          "SELECT mode,write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [f.s.ownerId],
        )
      ).rows,
    ).toEqual([{ mode: "migrating", write_epoch: 2 }]);
  });
it("old confirmation path cannot authenticate the new forward admission", async () => {
  const f = await forwardFixture(true);
  await expect(
    new NativeTransferConfirmationService(target, {
      env: f.env,
      reauthorize: async () => {},
    }).issue(f.t, {
      challenge: "A".repeat(43),
      commandHash: "a".repeat(64),
      freeze: f.frozen.receipt,
    }),
  ).rejects.toMatchObject({ status: 409 });
});
it("default forward activation and cleanup flags remain independent from old flags", async () => {
  const f = await forwardFixture();
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION = undefined;
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION = "owner-v1";
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.transport).not.toHaveBeenCalled();
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION = "owner-v1";
  await f.forwardService().activate(f.t, f.forwardInput);
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_RETIREMENT = undefined;
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_RETIREMENT = "owner-v1";
  await expect(
    f.retireService().retire(f.s, f.retirementInput),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.confirmationTransport).not.toHaveBeenCalled();
});
it("two identical forward contenders perform only two fresh requests and one new admission", async () => {
  const f = await forwardFixture();
  const r = await Promise.all([
    f.forwardService().activate(f.t, f.forwardInput),
    f.forwardService().activate(f.t, f.forwardInput),
  ]);
  expect(r.some((x) => x?.purpose === "native_restore_activated")).toBe(true);
  expect(f.transport).toHaveBeenCalledTimes(2);
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
});
for (const mode of [
  "session",
  "verified",
  "cancel",
  "source_route",
  "microsecond",
] as const)
  it(`actual source retirement write then ${mode} rolls deletion back`, async () => {
    const f = await forwardFixture(true),
      before = retirementFrameHash(await retirementFrame(source, f.s.ownerId)),
      controller = new AbortController();
    const proxy = intercept(
      source,
      /UPDATE pcl_native_transfer_retirements SET status='retired'/,
      async (tx) => {
        if (mode === "session")
          await tx.query("DELETE FROM sessions WHERE token_hash=$1", [
            hashToken(f.sourceToken),
          ]);
        if (mode === "verified")
          await tx.query(
            "UPDATE users SET email_verified_at=NULL WHERE id=$1",
            [f.s.ownerId],
          );
        if (mode === "cancel") controller.abort();
        if (mode === "source_route")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [f.s.ownerId],
          );
        if (mode === "microsecond") {
          const r = await tx.query(
            "UPDATE pcl_native_transfer_freezes SET created_at=created_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING *",
            [f.s.ownerId],
          );
          expect(r.rows).toHaveLength(1);
        }
      },
    );
    const r = await f.retireCall(false, proxy.db, controller.signal);
    expect(r.status).toBe(
      mode === "session" ? 401 : mode === "verified" ? 403 : 409,
    );
    expect(proxy.reached()).toBe(true);
    const after = await retirementFrame(source, f.s.ownerId);
    after.pcl_native_transfer_retirements = [];
    const old = await retirementFrame(source, f.s.ownerId);
    old.pcl_native_transfer_retirements = [];
    expect(
      (
        await source.query(
          "SELECT mode,write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [f.s.ownerId],
        )
      ).rows,
    ).toEqual([{ mode: "migrating", write_epoch: 2 }]);
    expect(
      (
        await source.query("SELECT * FROM pcl_captures WHERE owner_id=$1", [
          f.s.ownerId,
        ])
      ).rows,
    ).not.toHaveLength(0);
    // The first reserved locator was committed before requests; compare all other rows exactly.
    const originalFrame = await retirementFrame(source, f.s.ownerId);
    originalFrame.pcl_native_transfer_retirements = [];
    expect(retirementFrameHash(originalFrame)).toBe(before);
    expect(retirementFrameHash(after)).toBe(retirementFrameHash(old));
  });
it("forward cleanup minimal history stays available after configuration withdrawal", async () => {
  const f = await forwardFixture(true);
  await f.retireService().retire(f.s, f.retirementInput);
  f.confirmationTransport.mockClear();
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_RETIREMENT = undefined;
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_CONFIRMATION_SOURCES =
    undefined;
  expect(await f.retireService().retire(f.s, f.retirementInput)).toMatchObject({
    status: "source_retirement_history_found",
  });
  expect(f.confirmationTransport).not.toHaveBeenCalled();
});
it("strict forward schema rejects extra permission and any original-personless predecessor", async () => {
  const f = await forwardFixture();
  expect(
    nativePersonTransferForwardSchema.safeParse({
      ...f.forwardInput,
      permission: "all",
    }).success,
  ).toBe(false);
  expect(
    nativePersonTransferForwardSchema.safeParse({
      ...f.forwardInput,
      originalClosure: {
        ...f.closureInput,
        originalCommand: { ...f.input, mode: "invalid_domain" },
      },
    }).success,
  ).toBe(false);
});
it("reimporting the same ZIP retains its original restore locator and does not renew the forward copy", async () => {
  const f = await forwardFixture(),
    before = (
      await target.query(
        "SELECT to_jsonb(r) AS row FROM pcl_restore_runs r WHERE owner_id=$1 AND id=$2",
        [f.t.ownerId, f.restored.runId],
      )
    ).rows;
  const copy = await new PortabilityService(target).restore(
    f.t,
    decodePortableZip(encodePortableZip(f.bundle)),
  );
  expect(copy.runId).toBe(f.restored.runId);
  expect(
    (
      await target.query(
        "SELECT to_jsonb(r) AS row FROM pcl_restore_runs r WHERE owner_id=$1 AND id=$2",
        [f.t.ownerId, f.restored.runId],
      )
    ).rows,
  ).toEqual(before);
  expect(
    nativePersonTransferForwardSchema.safeParse({
      ...f.forwardInput,
      restoreRunId: randomUUID(),
    }).success,
  ).toBe(false);
  expect(await f.forwardService().activate(f.t, f.forwardInput)).toMatchObject({
    purpose: "native_restore_activated",
  });
});
it("expired current forward copy cannot be renewed by the predecessor closure", async () => {
  const f = await forwardFixture();
  await target.query(
    "UPDATE pcl_restore_runs SET expires_at=clock_timestamp()-interval '1 second' WHERE owner_id=$1 AND id=$2",
    [f.t.ownerId, f.restored.runId],
  );
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toMatchObject({ status: 400 });
  expect(f.transport).not.toHaveBeenCalled();
});
it("sticky negative source floor cannot be reset through the new forward domain", async () => {
  const f = await forwardFixture(),
    actual = f.transport.getMockImplementation()!;
  f.transport.mockImplementation(async (...args) => {
    const result = await actual(...args);
    if (f.transport.mock.calls.length === 2) {
      const r = await target.query(
        "UPDATE pcl_portability_origin_controls SET status='quarantined' WHERE owner_id=$1 RETURNING *",
        [f.t.ownerId],
      );
      expect(r.rows).toHaveLength(1);
    }
    return result;
  });
  await expect(
    f.forwardService().activate(f.t, f.forwardInput),
  ).rejects.toMatchObject({ status: 409 });
  expect(
    (
      await target.query(
        "SELECT status FROM pcl_portability_origin_controls WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "quarantined" }]);
  expect(await requireOwnerRoute(target, f.t.ownerId, "pcl", 1)).toMatchObject({
    datasetId: "default",
  });
});
it("actual source cleanup natural SQL session expiry is HTTP401 and restores removed body", async () => {
  const f = await forwardFixture(true),
    before = retirementFrameHash(await retirementFrame(source, f.s.ownerId));
  const proxy = intercept(
    source,
    /UPDATE pcl_native_transfer_retirements SET status='retired'/,
    async (tx) => {
      await tx.query(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1",
        [hashToken(f.sourceToken)],
      );
      expect(
        (
          await tx.query(
            "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE token_hash=$1",
            [hashToken(f.sourceToken)],
          )
        ).rows,
      ).toEqual([{ valid: true }]);
      await new Promise((r) => setTimeout(r, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE token_hash=$1",
            [hashToken(f.sourceToken)],
          )
        ).rows,
      ).toEqual([{ transaction_valid: true, actually_valid: false }]);
    },
  );
  expect((await f.retireCall(false, proxy.db)).status).toBe(401);
  expect(proxy.reached()).toBe(true);
  const after = await retirementFrame(source, f.s.ownerId);
  after.pcl_native_transfer_retirements = [];
  expect(retirementFrameHash(after)).toBe(before);
});
it("forward admission does not export its command, closure or active trust", async () => {
  const f = await forwardFixture(true),
    bundle = await new PortabilityService(target).export(f.t),
    other = await actor(source);
  expect(JSON.stringify(bundle)).not.toContain(
    "closed_person_transfer_forward",
  );
  expect(JSON.stringify(bundle)).not.toContain(
    "native-transfer-command-closed-1",
  );
  expect(
    (
      await new PortabilityService(source).restore(
        other,
        decodePortableZip(encodePortableZip(bundle)),
      )
    ).status,
  ).toBe("lifecycle_pending");
  expect(
    (
      await source.query(
        "SELECT * FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
        [other.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
for (const field of [
  "source_instance",
  "package_digest",
  "content_basis",
] as const)
  it(`original closure history cannot accept a forward admission with altered actual ${field}`, async () => {
    const f = await forwardFixture(true);
    await target.query(
      `UPDATE pcl_native_restore_admissions SET ${field}='changed' WHERE owner_id=$1 RETURNING *`,
      [f.t.ownerId],
    );
    await expect(
      f.closeService().history(f.t, f.closureInput),
    ).rejects.toMatchObject({ status: 409 });
    await expect(f.service().history(f.t, f.input)).rejects.toMatchObject({
      status: 409,
    });
  });

it("replacement directory root and two self-consistent resigned admission proofs cannot replace the actual original floor", async () => {
  const f = await forwardFixture(true),
    replacement = generateKeyPairSync("ed25519");
  const roots = JSON.parse(
    f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ROOTS!,
  );
  roots[0].publicKey = replacement.publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ROOTS =
    JSON.stringify(roots);
  const admission = (
    await target.query<{ transfer_authority: { proofs: string[] } }>(
      "SELECT transfer_authority FROM pcl_native_restore_admissions WHERE owner_id=$1",
      [f.t.ownerId],
    )
  ).rows[0].transfer_authority;
  admission.proofs = admission.proofs.map((raw) => {
    const e = readPersonTransferProof(raw);
    e.payload.directory.signature = sign(
      null,
      personDirectorySigningBytes(e.payload.directory.payload),
      replacement.privateKey,
    ).toString("base64url");
    e.signature = sign(
      null,
      personTransferSigningBytes(e.payload),
      f.keys.privateKey,
    ).toString("base64url");
    return transferEncode(e).toString("base64");
  });
  expect(
    (
      await target.query(
        "UPDATE pcl_native_restore_admissions SET transfer_authority=$2::jsonb WHERE owner_id=$1 RETURNING owner_id",
        [f.t.ownerId, JSON.stringify(admission)],
      )
    ).rows,
  ).toHaveLength(1);
  await expect(
    f.retireService().retire(f.s, f.retirementInput),
  ).rejects.toMatchObject({ code: "native_person_confirmation_changed" });
  expect(
    (
      await source.query("SELECT id FROM pcl_captures WHERE owner_id=$1", [
        f.s.ownerId,
      ])
    ).rows.length,
  ).toBeGreaterThan(0);
  expect(
    (
      await source.query(
        "SELECT status FROM pcl_native_transfer_retirements WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "reserved" }]);
});

for (const fault of [
  "revoked",
  "quarantined",
  "revision",
  "root",
  "content",
  "checkedAt",
] as const)
  it(`person forward confirmation requires exact original party control: ${fault}`, async () => {
    const f = await forwardFixture(true);
    const row = (
      await target.query<{ data: Record<string, unknown> }>(
        "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows[0];
    if (fault === "revoked" || fault === "quarantined") row.data.status = fault;
    if (fault === "revision") row.data.revision = Number(row.data.revision) + 1;
    if (fault === "root") row.data.root = "a".repeat(64);
    if (fault === "content") row.data.contentHash = "b".repeat(64);
    if (fault === "checkedAt")
      row.data.checkedAt = new Date(
        Date.parse(String(row.data.checkedAt)) + 1,
      ).toISOString();
    expect(
      (
        await target.query(
          "UPDATE pcl_portability_party_controls SET data=$2::jsonb WHERE owner_id=$1 RETURNING owner_id",
          [f.t.ownerId, JSON.stringify(row.data)],
        )
      ).rows,
    ).toHaveLength(1);
    await expect(
      f.retireService().retire(f.s, f.retirementInput),
    ).rejects.toBeDefined();
    expect(
      (
        await source.query("SELECT id FROM pcl_captures WHERE owner_id=$1", [
          f.s.ownerId,
        ])
      ).rows.length,
    ).toBeGreaterThan(0);
    expect(
      (
        await source.query(
          "SELECT mode,write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [f.s.ownerId],
        )
      ).rows,
    ).toEqual([{ mode: "migrating", write_epoch: 2 }]);
  });
for (const fault of ["member", "roles", "subject", "root"] as const)
  it(`person forward fresh directory rejects changed ${fault}`, async () => {
    const f = await forwardFixture();
    if (fault === "root") {
      const x = JSON.parse(f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES!);
      x[0].publicKey = generateKeyPairSync("ed25519")
        .publicKey.export({ type: "spki", format: "pem" })
        .toString();
      f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES = JSON.stringify(x);
    } else {
      const x = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES!);
      if (fault === "member") x[0].parties[0].member.revision += 1;
      if (fault === "roles") x[0].parties[0].roles = [];
      if (fault === "subject") x[0].accountSubjectId = "another-subject";
      f.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES = JSON.stringify(x);
    }
    await expect(
      f.forwardService().activate(f.t, f.forwardInput),
    ).rejects.toBeDefined();
    expect(
      (
        await target.query(
          "SELECT status FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toEqual([{ status: "reserved" }]);
    expect(
      (
        await target.query(
          "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      await requireOwnerRoute(target, f.t.ownerId, "pcl", 1),
    ).toMatchObject({ datasetId: "default" });
  });
it("person forward target confirmation uses pinned roots without source credentials or old activation flags", async () => {
  const f = await forwardFixture(true);
  for (const k of [
    "CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION",
    "CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION",
    "CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES",
    "PCL_PERSON_TRANSFER_TOKEN_SOURCE",
    "PCL_PARTY_DIRECTORY_KEY_TRANSFER",
    "PCL_PORTABILITY_SIGNING_KEY_TRANSFER",
  ])
    f.env[k] = undefined;
  expect((await f.retireCall()).status).toBe(200);
  expect(f.confirmationTransport).toHaveBeenCalledTimes(2);
});
it("personless and ordinary person activation and confirmation endpoints reject a person forward command", async () => {
  const f = await forwardFixture();
  for (const ordinaryPeople of [false, true])
    await expect(
      new NativeTransferActivationService(target, {
        env: f.env,
        ordinaryPeople,
        reauthorize: async () => {},
      }).activate(f.t, f.forwardInput),
    ).rejects.toBeDefined();
  await expect(
    new NativeTransferActivationService(target, {
      env: f.env,
      forward: true,
      reauthorize: async () => {},
    }).activate(f.t, f.forwardInput),
  ).rejects.toBeDefined();
  expect(f.transport).not.toHaveBeenCalled();
  await f.forwardService().activate(f.t, f.forwardInput);
  for (const options of [{ ordinaryPeople: true }, { forward: true }])
    await expect(
      new NativeTransferConfirmationService(target, {
        env: f.env,
        ...options,
        reauthorize: async () => {},
      }).issue(f.t, {
        mode: "closed_person_transfer_forward",
        challenge: "A".repeat(43),
        commandHash: "a".repeat(64),
        freeze: f.frozen.receipt,
      }),
    ).rejects.toBeDefined();
});
it("person control microsecond mutation after forward publication rolls back the actual switch", async () => {
  const f = await forwardFixture();
  let previous: unknown;
  const proxy = intercept(
    target,
    /UPDATE pcl_native_transfer_forward_commands SET status='activated'/,
    async (tx) => {
      previous = (
        await tx.query(
          "SELECT to_jsonb(c) AS row FROM pcl_portability_party_controls c WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows;
      const changed = await tx.query(
        "UPDATE pcl_portability_party_controls SET data=jsonb_set(data,'{checkedAt}',to_jsonb(to_char((data->>'checkedAt')::timestamptz+interval '1 microsecond','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"'))) WHERE owner_id=$1 RETURNING owner_id",
        [f.t.ownerId],
      );
      expect(changed.rows).toHaveLength(1);
    },
  );
  expect((await f.forwardCall(false, proxy.db)).status).toBe(409);
  expect(proxy.reached()).toBe(true);
  expect(
    (
      await target.query(
        "SELECT to_jsonb(c) AS row FROM pcl_portability_party_controls c WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual(previous);
  expect(
    (
      await target.query(
        "SELECT status,receipt FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "reserved", receipt: null }]);
  expect(await requireOwnerRoute(target, f.t.ownerId, "pcl", 1)).toMatchObject({
    datasetId: "default",
  });
});
it("old person confirmation issuer configuration cannot enable the new forward machine endpoint", async () => {
  const f = await forwardFixture(true);
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ISSUERS =
    JSON.stringify([
      { ownerId: f.t.ownerId, tokenEnv: "PCL_PERSON_CONFIRMATION_ISSUER_OLD" },
    ]);
  f.env.PCL_PERSON_CONFIRMATION_ISSUER_OLD = "O".repeat(43);
  f.env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_CONFIRMATION_ISSUERS =
    undefined;
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubEnv("APP_URL", origin);
  const r = await handleApi(
    new Request(f.confirmationUrl, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + "O".repeat(43),
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        mode: "closed_person_transfer_forward",
        challenge: "A".repeat(43),
        commandHash: "a".repeat(64),
        freeze: f.frozen.receipt,
      }),
    }),
    "/portability/native-person-transfer-forward-confirmation",
    target,
  );
  expect(r.status).toBe(503);
  expect(await r.text()).not.toContain("originalBase64");
});
it("forward person transfer preserves both exact historical payloads without turning source-local identity into global identity", async () => {
  const f = await forwardFixture(true);
  const rows = (
    await target.query<{ snapshot: unknown }>(
      "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND object_id=$2 ORDER BY revision",
      [f.t.ownerId, f.members[0].member.objectId],
    )
  ).rows;
  const original = (
    await source.query<{ snapshot: unknown }>(
      "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND object_id=$2 ORDER BY revision",
      [f.s.ownerId, f.members[0].member.objectId],
    )
  ).rows;
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(original);
  expect(JSON.stringify(rows)).toContain("source_local");
  expect((await f.retireCall()).status).toBe(200);
  expect(
    (
      await target.query(
        "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND object_id=$2 ORDER BY revision",
        [f.t.ownerId, f.members[0].member.objectId],
      )
    ).rows,
  ).toEqual(rows);
});
