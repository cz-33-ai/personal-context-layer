import { randomUUID, generateKeyPairSync } from "node:crypto";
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
import { NativeTransferProofService } from "../src/server/context-layer/native-transfer-proof";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import { parseBundle } from "../src/server/context-layer/portable-format";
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
import { hash } from "../src/server/context-layer/common";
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
import { nativeTransferClosureSchema } from "../src/shared/native-transfer-closure";
import {
  retirementFrame,
  retirementFrameHash,
} from "../src/server/context-layer/native-transfer-retirement-state";
async function fixture(person = false, reserve = true) {
  const f = person
    ? await personFixture()
    : await transferFixture({ media: true });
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
async function unchanged(
  f: Awaited<ReturnType<typeof fixture>>,
  before: Awaited<ReturnType<typeof retirementFrame>>,
  sourceBefore: string,
  closed = false,
) {
  const after = await retirementFrame(target, f.t.ownerId);
  if (closed) {
    before.pcl_native_transfer_closures = [];
    after.pcl_native_transfer_closures = [];
  }
  expect(retirementFrameHash(after)).toBe(retirementFrameHash(before));
  expect(retirementFrameHash(await retirementFrame(source, f.s.ownerId))).toBe(
    sourceBefore,
  );
  expect(await requireOwnerRoute(target, f.t.ownerId, "pcl", 1)).toMatchObject({
    datasetId: "default",
    mode: "active",
  });
  expect(
    (
      await target.query(
        "SELECT status,receipt FROM pcl_native_transfer_commands WHERE owner_id=$1",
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
  if (f.oldContext.status !== "prepared") throw Error("fixture");
  expect(
    await new ContextService(target).validate(f.t, {
      contextId: f.oldContext.context.contextId,
      freshnessToken: f.oldContext.context.freshnessToken,
    }),
  ).toBeDefined();
}
for (const person of [false, true]) {
  const mode = person ? "person" : "personless";
  it(`${mode}: actual verified closure only adds denial and preserves current reads and both bodies`, async () => {
    const f = await fixture(person),
      before = await retirementFrame(target, f.t.ownerId),
      sourceBefore = retirementFrameHash(
        await retirementFrame(source, f.s.ownerId),
      );
    const r = await f.closeCall();
    expect(r.status).toBe(200);
    const data = await r.json();
    expect(data).toMatchObject({
      purpose: "history_locator_only",
      permission: "none",
      canApply: false,
      status: "original_activation_closed",
      requestStillMayBeInFlight: true,
      originalActivationCanComplete: false,
      receipt: {
        originalCommandHash: hash(f.input),
        sourcePolicy: "remains_frozen",
        writeEpoch: 1,
      },
    });
    await unchanged(f, before, sourceBefore, true);
    expect(f.transport).not.toHaveBeenCalled();
    const original = await f.call(true);
    expect(original.status).toBe(200);
    expect(await original.json()).toMatchObject({
      status: "activation_closed",
      originalActivationCanComplete: false,
      requestStillMayBeInFlight: true,
      receipt: null,
      closureReceipt: data.receipt,
    });
    const duplicate = await f.call();
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({
      status: "activation_closed",
    });
    expect(f.transport).not.toHaveBeenCalled();
  });
  it(`${mode}: actual in-flight owner HTTP cannot activate after closure commits during source wait`, async () => {
    const f = await fixture(person, false);
    let entered!: () => void, release!: () => void;
    const arrived = new Promise<void>((r) => (entered = r)),
      proceed = new Promise<void>((r) => (release = r)),
      original = f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async (...args) => {
      const response = await original(...args);
      if (f.transport.mock.calls.length === 1) {
        entered();
        await proceed;
      }
      return response;
    });
    const pending = f.call();
    await arrived;
    expect((await f.closeCall()).status).toBe(200);
    release();
    const late = await pending;
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({
      code: "native_transfer_command_closed",
    });
    expect(f.transport).toHaveBeenCalledTimes(2);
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
    expect(
      (
        await target.query(
          "SELECT status,receipt FROM pcl_native_transfer_commands WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toEqual([{ status: "reserved", receipt: null }]);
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
        await source.query(
          "SELECT * FROM pcl_captures WHERE owner_id=$1 AND id=$2",
          [f.s.ownerId, f.newNote.cap.entityId],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await target.query(
          "SELECT * FROM pcl_captures WHERE owner_id=$1 AND id=$2",
          [f.t.ownerId, f.oldNote.cap.entityId],
        )
      ).rows,
    ).toHaveLength(1);
    // Negative observations from the original network phases are allowed to remain.
    expect(
      (
        await target.query(
          "SELECT * FROM pcl_portability_origin_commands WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toHaveLength(2);
  });
  it(`${mode}: activation that commits first cannot be closed or undone`, async () => {
    const f = await fixture(person, false);
    expect((await f.call()).status).toBe(200);
    const before = retirementFrameHash(
      await retirementFrame(target, f.t.ownerId),
    );
    await expect(
      f.closeService().close(f.t, f.closureInput),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      retirementFrameHash(await retirementFrame(target, f.t.ownerId)),
    ).toBe(before);
  });
  it(`${mode}: original command cannot be resent under another key after closing`, async () => {
    const f = await fixture(person);
    await f.closeService().close(f.t, f.closureInput);
    await expect(
      f.service().activate(f.t, { ...f.input, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.transport).not.toHaveBeenCalled();
  });
}
it("same closure returns exact history after flag withdrawal and later epoch; another key conflicts", async () => {
  const f = await fixture(),
    first = await f.closeService().close(f.t, f.closureInput);
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE = undefined;
  await target.query(
    "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
    [f.t.ownerId],
  );
  expect(await f.closeService().history(f.t, f.closureInput)).toEqual(first);
  expect(await f.closeService().close(f.t, f.closureInput)).toEqual(first);
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE = "owner-v1";
  await expect(
    f
      .closeService()
      .close(f.t, { ...f.closureInput, idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: "native_transfer_closure_conflict" });
  expect(f.transport).not.toHaveBeenCalled();
});
it("missing closure history neither closes nor reads any source or isolated body", async () => {
  const f = await fixture(),
    db = intercept(
      target,
      /FROM pcl_captures|FROM pcl_memory_objects|FROM pcl_audio|FROM pcl_portability_origin_controls|FROM pcl_portability_party_controls/,
      async () => {
        throw Error("body read");
      },
    );
  expect(
    await f.closeService(db.db).history(f.t, f.closureInput),
  ).toMatchObject({
    status: "closure_history_not_found",
    requestStillMayBeInFlight: true,
    originalActivationCanComplete: null,
    receipt: null,
  });
  expect(db.reached()).toBe(false);
  expect(f.transport).not.toHaveBeenCalled();
});
for (const field of [
  "writeEpoch",
  "restoreRunId",
  "freezeId",
  "connectionId",
  "idempotencyKey",
] as const)
  it(`wrong original ${field} cannot close a reserved command`, async () => {
    const f = await fixture(),
      value = {
        ...f.closureInput,
        originalCommand: {
          ...f.input,
          [field]:
            field === "writeEpoch"
              ? 2
              : field === "connectionId"
                ? "other"
                : randomUUID(),
        },
      };
    await expect(f.closeService().close(f.t, value)).rejects.toMatchObject({
      status: 409,
    });
    expect(
      (
        await target.query(
          "SELECT * FROM pcl_native_transfer_closures WHERE owner_id=$1",
          [f.t.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(f.transport).not.toHaveBeenCalled();
  });
for (const bad of ["missing", "activated", "receipt", "admission"])
  it(`actual ${bad} original state is refused without source networking`, async () => {
    const f = await fixture();
    if (bad === "missing")
      await target.query(
        "DELETE FROM pcl_native_transfer_commands WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (bad === "activated")
      await target.query(
        "UPDATE pcl_native_transfer_commands SET status='activated' WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (bad === "receipt")
      await target.query(
        "UPDATE pcl_native_transfer_commands SET receipt='{}'::jsonb WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (bad === "admission")
      await target.query(
        "INSERT INTO pcl_native_restore_admissions(owner_id,dataset_id,restore_run_id,activation_id,source_instance,source_portability_id,package_id,package_digest,source_basis,content_basis,activation_epoch,idempotency_key,input_hash,status,receipt) VALUES($1,$2,$3,$4,'source','portability','package','digest','basis','content',2,'other','other','revoked','{}'::jsonb)",
        [
          f.t.ownerId,
          `restore:${f.restored.runId}`,
          f.restored.runId,
          randomUUID(),
        ],
      );
    await expect(
      f.closeService().close(f.t, f.closureInput),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.transport).not.toHaveBeenCalled();
  });
for (const mode of [
  "client",
  "grant",
  "scope",
  "operation",
  "session_callback",
] as const)
  it(`requires independent owner authorization: ${mode}`, async () => {
    const f = await fixture();
    let a: Actor = f.t;
    if (mode === "client") a = { ...a, clientId: randomUUID() };
    if (mode === "grant") a = { ...a, grantId: randomUUID() };
    if (mode === "scope") a = { ...a, scopes: ["work"] };
    if (mode === "operation") a = { ...a, operations: ["read"] };
    const service =
      mode === "session_callback"
        ? new NativeTransferClosureService(target, { env: f.env })
        : f.closeService();
    await expect(service.close(a, f.closureInput)).rejects.toMatchObject({
      status: mode === "session_callback" ? 503 : 403,
    });
    expect(f.transport).not.toHaveBeenCalled();
  });
it("verified owner HTTP refuses anonymous and unverified users", async () => {
  const f = await fixture();
  expect(
    (await f.closeCall(false, target, undefined, f.closureInput, "")).status,
  ).toBe(401);
  await target.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
    f.t.ownerId,
  ]);
  expect((await f.closeCall()).status).toBe(403);
  expect(f.transport).not.toHaveBeenCalled();
});
it("default-off close refuses but original and independent history remain available", async () => {
  const f = await fixture();
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE = undefined;
  await expect(
    f.closeService().close(f.t, f.closureInput),
  ).rejects.toMatchObject({ status: 503 });
  expect(await f.closeService().history(f.t, f.closureInput)).toMatchObject({
    status: "closure_history_not_found",
  });
  expect(await f.service().history(f.t, f.input)).toMatchObject({
    status: "activation_reserved",
  });
});
it("strict HTTP rejects extra root, body, permission or wrong acknowledgement", async () => {
  const f = await fixture();
  for (const extra of [
    { root: "x" },
    { originalBase64: "eA==" },
    { permission: "manage" },
    { acknowledgement: "retry" },
  ])
    expect(
      nativeTransferClosureSchema.safeParse({ ...f.closureInput, ...extra })
        .success,
    ).toBe(false);
  expect(
    (
      await f.closeCall(false, target, undefined, {
        ...f.closureInput,
        root: "x",
      })
    ).status,
  ).toBe(400);
});
for (const mode of [
  "session",
  "verified",
  "cancel",
  "clock",
  "config",
  "route",
  "original",
  "context",
  "control_microsecond",
  "instance",
] as const)
  it(`actual closure INSERT then ${mode} change rolls every row back`, async () => {
    const f = await fixture();
    if (mode === "control_microsecond")
      await target.query(
        "INSERT INTO pcl_portability_party_controls(owner_id,source_instance,source_portability_id,data) VALUES($1,$2,$3,$4::jsonb)",
        [
          f.t.ownerId,
          randomUUID(),
          randomUUID(),
          JSON.stringify({
            checkedAt: "2026-01-01T00:00:00.000001Z",
            status: "observed",
          }),
        ],
      );
    const before = await retirementFrame(target, f.t.ownerId),
      sourceBefore = retirementFrameHash(
        await retirementFrame(source, f.s.ownerId),
      ),
      controller = new AbortController();
    const proxy = intercept(
      target,
      /INSERT INTO pcl_native_transfer_closures/,
      async (tx) => {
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
        if (mode === "clock")
          await tx.query(
            "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE token_hash=$1",
            [hashToken(f.token)],
          );
        if (mode === "config") {
          f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE = undefined;
          vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE", "");
        }
        if (mode === "route")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [f.t.ownerId],
          );
        if (mode === "original")
          await tx.query(
            "UPDATE pcl_native_transfer_commands SET input_hash='changed' WHERE owner_id=$1",
            [f.t.ownerId],
          );
        if (mode === "context") {
          const r = await tx.query(
            "UPDATE pcl_context_reads SET created_at=created_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING *",
            [f.t.ownerId],
          );
          expect(r.rows).toHaveLength(1);
        }
        if (mode === "control_microsecond") {
          const r = await tx.query(
            "UPDATE pcl_portability_party_controls SET data=jsonb_set(data,'{checkedAt}',to_jsonb(((data->>'checkedAt')::timestamptz+interval '1 microsecond')::text)) WHERE owner_id=$1 RETURNING *",
            [f.t.ownerId],
          );
          expect(r.rows).toHaveLength(1);
        }
        if (mode === "instance")
          await tx.query(
            "UPDATE pcl_portability_instance SET instance_id=$1 WHERE id='instance'",
            [randomUUID()],
          );
      },
    );
    const response = await f.closeCall(false, proxy.db, controller.signal);
    expect(response.status).toBe(
      mode === "session" || mode === "clock"
        ? 401
        : mode === "verified"
          ? 403
          : mode === "config"
            ? 503
            : 409,
    );
    expect(proxy.reached()).toBe(true);
    await unchanged(f, before, sourceBefore);
    expect(f.transport).not.toHaveBeenCalled();
  });
it("actual closure INSERT then natural SQL session expiry is HTTP401 and rolls back", async () => {
  const f = await fixture(),
    before = await retirementFrame(target, f.t.ownerId),
    sourceBefore = retirementFrameHash(
      await retirementFrame(source, f.s.ownerId),
    );
  const proxy = intercept(
    target,
    /INSERT INTO pcl_native_transfer_closures/,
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
  expect((await f.closeCall(false, proxy.db)).status).toBe(401);
  expect(proxy.reached()).toBe(true);
  await unchanged(f, before, sourceBefore);
});
for (const mode of ["cancel", "deadline", "backward"] as const)
  it(`last route read ${mode} refuses closure atomically`, async () => {
    const f = await fixture(),
      before = await retirementFrame(target, f.t.ownerId),
      sourceBefore = retirementFrameHash(
        await retirementFrame(source, f.s.ownerId),
      ),
      controller = new AbortController();
    let afterInsert = false,
      finalReads = 0,
      n = Date.now();
    const base = intercept(
      target,
      /INSERT INTO pcl_native_transfer_closures/,
      async () => {
        afterInsert = true;
      },
    );
    const proxy = intercept(
      base.db,
      /SELECT backend,active_dataset_id,mode,write_epoch,maintenance_token,resumed_token FROM pcl_owner_routes/,
      async () => {},
    );
    // Wrap every route read; inject only after the actual ledger INSERT, immediately after the final route read.
    const wrap = (d: Database): Database => ({
      ...d,
      query: async <T>(sql: string, params?: unknown[]) => {
        const r = await d.query<T>(sql, params);
        if (
          afterInsert &&
          finalReads === 0 &&
          /FROM pcl_owner_routes/.test(sql) &&
          !/to_jsonb/.test(sql)
        ) {
          finalReads++;
          if (mode === "cancel") controller.abort();
          else n += mode === "deadline" ? 10000 : -1;
        }
        return r;
      },
      transaction: async (fn) => d.transaction((tx) => fn(wrap(tx))),
    });
    const service = new NativeTransferClosureService(wrap(proxy.db), {
      env: f.env,
      now: () => new Date(n),
      reauthorize: async () => {},
    });
    await expect(
      service.close(f.t, f.closureInput, controller.signal),
    ).rejects.toMatchObject({ status: 409 });
    expect(finalReads).toBe(1);
    await unchanged(f, before, sourceBefore);
  });
it("four same-command contenders produce one exact durable closure", async () => {
  const f = await fixture(),
    results = await Promise.all(
      Array.from({ length: 4 }, () =>
        f.closeService().close(f.t, f.closureInput),
      ),
    );
  expect(results.every((r) => hash(r) === hash(results[0]))).toBe(true);
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_native_transfer_closures WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
  expect(f.transport).not.toHaveBeenCalled();
});
it("history sees a missing closure without mistaking original activation history for closure", async () => {
  const f = await fixture(false, false);
  await f.service().activate(f.t, f.input);
  expect(await f.closeService().history(f.t, f.closureInput)).toMatchObject({
    status: "closure_history_not_found",
    originalActivationCanComplete: null,
  });
});

it("another verified account cannot close or discover the first owner's command", async () => {
  const f = await fixture(),
    other = await actor(target),
    cookie = sessionCookie(await createSession(target, other.ownerId)).split(
      ";",
    )[0];
  expect(
    (await f.closeCall(false, target, undefined, f.closureInput, cookie))
      .status,
  ).toBe(409);
  const r = await f.closeCall(true, target, undefined, f.closureInput, cookie);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    ownerId: other.ownerId,
    status: "closure_history_not_found",
    receipt: null,
  });
  expect(f.transport).not.toHaveBeenCalled();
});
for (const column of [
  "command",
  "receipt",
  "input_hash",
  "original_key",
  "original_hash",
] as const)
  it(`malformed closure ${column} cannot report a completed closure or revive original activation`, async () => {
    const f = await fixture();
    await f.closeService().close(f.t, f.closureInput);
    await target.query(
      `UPDATE pcl_native_transfer_closures SET ${column}=$2${column === "command" || column === "receipt" ? "::jsonb" : ""} WHERE owner_id=$1`,
      [
        f.t.ownerId,
        column === "command" || column === "receipt" ? "{}" : "changed",
      ],
    );
    await expect(
      f.closeService().history(f.t, f.closureInput),
    ).rejects.toBeDefined();
    await expect(f.service().activate(f.t, f.input)).rejects.toBeDefined();
    expect(f.transport).not.toHaveBeenCalled();
  });
it("self-consistent closure receipt cannot conceal a later conflicting actual admission", async () => {
  const f = await fixture();
  await f.closeService().close(f.t, f.closureInput);
  await target.query(
    "INSERT INTO pcl_native_restore_admissions(owner_id,dataset_id,restore_run_id,activation_id,source_instance,source_portability_id,package_id,package_digest,source_basis,content_basis,activation_epoch,idempotency_key,input_hash,status,receipt) VALUES($1,$2,$3,$4,'s','p','pkg','d','b','c',2,'other','other','revoked','{}'::jsonb)",
    [
      f.t.ownerId,
      `restore:${f.restored.runId}`,
      f.restored.runId,
      randomUUID(),
    ],
  );
  await expect(
    f.closeService().history(f.t, f.closureInput),
  ).rejects.toMatchObject({ status: 409 });
  await expect(f.service().history(f.t, f.input)).rejects.toMatchObject({
    status: 409,
  });
  expect(f.transport).not.toHaveBeenCalled();
});
it("history final session callback mutation is rolled back and no locator is returned", async () => {
  const f = await fixture();
  await f.closeService().close(f.t, f.closureInput);
  const before = retirementFrameHash(
    await retirementFrame(target, f.t.ownerId),
  );
  let calls = 0;
  const service = f.closeService(target, async (tx) => {
    if (++calls === 3)
      await tx.query(
        "UPDATE pcl_native_transfer_closures SET input_hash='changed' WHERE owner_id=$1",
        [f.t.ownerId],
      );
  });
  await expect(service.history(f.t, f.closureInput)).rejects.toMatchObject({
    status: 409,
  });
  expect(calls).toBe(4);
  expect(retirementFrameHash(await retirementFrame(target, f.t.ownerId))).toBe(
    before,
  );
});
it("two distinct closure contenders cannot create a second closure for the same original", async () => {
  const f = await fixture(),
    result = await Promise.allSettled([
      f.closeService().close(f.t, f.closureInput),
      f
        .closeService()
        .close(f.t, { ...f.closureInput, idempotencyKey: randomUUID() }),
    ]);
  expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(result.filter((r) => r.status === "rejected")).toHaveLength(1);
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_native_transfer_closures WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
});
for (const size of [128, 129])
  it(`complete ${size}-entry closure ledger is never trimmed to admit another close`, async () => {
    const f = await fixture();
    const records = Array.from({ length: size }, () => {
      const originalCommand = {
          ...f.input,
          freezeId: randomUUID(),
          restoreRunId: randomUUID(),
          idempotencyKey: randomUUID(),
        },
        c = {
          ...f.closureInput,
          originalCommand,
          idempotencyKey: randomUUID(),
        },
        receipt = {
          protocol: "native-transfer-command-closed-1",
          closureId: randomUUID(),
          ownerId: f.t.ownerId,
          commandHash: hash(c),
          originalCommandHash: hash(originalCommand),
          freezeId: originalCommand.freezeId,
          restoreRunId: originalCommand.restoreRunId,
          writeEpoch: 1,
          closedAt: new Date().toISOString(),
          status: "original_activation_closed",
          originalActivationCanComplete: false,
          sourcePolicy: "remains_frozen",
        };
      return {
        owner_id: f.t.ownerId,
        idempotency_key: c.idempotencyKey,
        input_hash: hash(c),
        original_key: originalCommand.idempotencyKey,
        original_hash: hash(originalCommand),
        command: c,
        receipt,
      };
    });
    await target.query(
      "INSERT INTO pcl_native_transfer_closures SELECT * FROM jsonb_populate_recordset(NULL::pcl_native_transfer_closures,$1::jsonb)",
      [JSON.stringify(records)],
    );
    const before = retirementFrameHash(
      await retirementFrame(target, f.t.ownerId),
    );
    await expect(
      f.closeService().close(f.t, f.closureInput),
    ).rejects.toMatchObject({ status: 413 });
    if (size === 129)
      await expect(
        f.closeService().history(f.t, f.closureInput),
      ).rejects.toMatchObject({ status: 413 });
    expect(
      retirementFrameHash(await retirementFrame(target, f.t.ownerId)),
    ).toBe(before);
    expect(f.transport).not.toHaveBeenCalled();
  });
it("complete SQL state above eight MiB refuses closing without body truncation", async () => {
  const f = await fixture();
  await target.query(
    "UPDATE pcl_captures SET data=jsonb_set(data,'{text}',to_jsonb($3::text)) WHERE owner_id=$1 AND id=$2",
    [f.t.ownerId, f.oldNote.cap.entityId, "x".repeat(8388609)],
  );
  await expect(
    f.closeService().close(f.t, f.closureInput),
  ).rejects.toMatchObject({ status: 413 });
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_native_transfer_closures WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
  expect(f.transport).not.toHaveBeenCalled();
});
it("new denial ledger does not enter actual exported ZIP or install on restore", async () => {
  const f = await fixture();
  await f.closeService().close(f.t, f.closureInput);
  const bundle = await new PortabilityService(target).export(f.t),
    bytes = encodePortableZip(bundle);
  expect(JSON.stringify(decodePortableZip(bytes))).not.toContain(
    "native-transfer-command-closed-1",
  );
  const other = await actor(source),
    restored = await new PortabilityService(source).restore(
      other,
      decodePortableZip(bytes),
    );
  expect(restored.status).toBe("lifecycle_pending");
  expect(
    (
      await source.query(
        "SELECT * FROM pcl_native_transfer_closures WHERE owner_id=$1",
        [other.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
it("HTTP body remains bounded at 32768 UTF8 bytes", async () => {
  const f = await fixture();
  const response = await f.closeCall(false, target, undefined, {
    ...f.closureInput,
    extra: "中".repeat(12000),
  });
  expect(response.status).toBe(413);
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_native_transfer_closures WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
