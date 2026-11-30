import { NativeTransferRetirementService } from "../src/server/context-layer/native-transfer-retirement";
import {
  NativeTransferConfirmationService,
  readTransferConfirmation,
  confirmationSigningBytes,
} from "../src/server/context-layer/native-transfer-confirmation";
import {
  retirementFrame,
  retirementFrameHash,
} from "../src/server/context-layer/native-transfer-retirement-state";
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
  options: { person?: boolean; media?: boolean } = {},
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
async function fixture(options: { media?: boolean; activate?: boolean } = {}) {
  const f = await transferFixture(options);
  if (options.activate !== false) await f.service().activate(f.t, f.input);
  const keys = generateKeyPairSync("ed25519");
  f.env.CONTEXT_LAYER_PORTABILITY_SIGNERS = JSON.stringify([
    { ownerId: f.s.ownerId, keyEnv: "PCL_PORTABILITY_SIGNING_KEY_TRANSFER" },
    {
      ownerId: f.t.ownerId,
      keyEnv: "PCL_PORTABILITY_SIGNING_KEY_CONFIRMATION",
    },
  ]);
  f.env.PCL_PORTABILITY_SIGNING_KEY_CONFIRMATION = keys.privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_RETIREMENT = "owner-v1";
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_SOURCES = JSON.stringify([
    {
      ownerId: f.s.ownerId,
      targetId: "target",
      targetOwnerId: f.t.ownerId,
      targetInstance: f.targetIdentity.instance,
      targetPortabilityId: f.targetIdentity.owner,
      publicKey: keys.publicKey
        .export({ type: "spki", format: "pem" })
        .toString(),
      url: "https://transfer-target.example.test/api/portability/native-transfer-confirmation",
      tokenEnv: "PCL_TRANSFER_CONFIRMATION_TOKEN_TARGET",
    },
  ]);
  f.env.PCL_TRANSFER_CONFIRMATION_TOKEN_TARGET = "C".repeat(43);
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_ISSUERS = JSON.stringify([
    {
      ownerId: f.t.ownerId,
      tokenEnv: "PCL_TRANSFER_CONFIRMATION_ISSUER_TARGET",
    },
  ]);
  f.env.PCL_TRANSFER_CONFIRMATION_ISSUER_TARGET = "C".repeat(43);
  const input = {
    freezeId: f.input.freezeId,
    writeEpoch: 2,
    idempotencyKey: randomUUID(),
    acknowledgement: "source_body_retired_forward_only" as const,
  };
  const transport = vi.fn<typeof fetch>(async (u, init) => {
    expect(u).toBe(
      "https://transfer-target.example.test/api/portability/native-transfer-confirmation",
    );
    expect(init?.redirect).toBe("error");
    return Response.json(
      await new NativeTransferConfirmationService(target, {
        env: f.env,
        reauthorize: async () => {},
      }).issue(f.t, JSON.parse(String(init?.body)), init?.signal ?? undefined),
    );
  });
  const service = (
    db = source,
    reauthorize: (d: Database, a: Actor) => Promise<void> = async () => {},
  ) =>
    new NativeTransferRetirementService(db, {
      env: f.env,
      fetch: transport,
      reauthorize,
    });
  const token = await createSession(source, f.s.ownerId),
    cookie = sessionCookie(token).split(";")[0];
  const call = async (history = false, db = source, signal?: AbortSignal) => {
    for (const [k, v] of Object.entries(f.env))
      if (v !== undefined) vi.stubEnv(k, v);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_URL", "https://transfer-source.example.test");
    vi.stubGlobal("fetch", transport);
    const path = history
      ? "/v2/portability/native-transfer-retirement-history"
      : "/v2/portability/retire-native-transfer";
    return handleApi(
      new Request(`https://transfer-source.example.test/api${path}`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: "https://transfer-source.example.test",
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
    retirementInput: input,
    confirmationKeys: keys,
    confirmTransport: transport,
    retireService: service,
    retireCall: call,
    sourceToken: token,
  };
}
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
async function frame(f: Awaited<ReturnType<typeof fixture>>) {
  const r = await retirementFrame(source, f.s.ownerId);
  delete r.pcl_native_transfer_retirements;
  return retirementFrameHash(r);
}
async function preserved(
  f: Awaited<ReturnType<typeof fixture>>,
  before: string,
) {
  expect(await frame(f)).toBe(before);
  expect(
    (
      await source.query(
        "SELECT status,receipt FROM pcl_native_transfer_retirements WHERE owner_id=$1",
        [f.s.ownerId],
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
}
it("actual current target confirmation retires frozen source body and keeps both routes fenced correctly", async () => {
  const f = await fixture({ media: true });
  await note(target, f.t, "【合成】接管后新增记录");
  const targetBefore = retirementFrameHash(
    await retirementFrame(target, f.t.ownerId),
  );
  const result = await f.retireService().retire(f.s, f.retirementInput);
  expect(result).toMatchObject({
    purpose: "native_transfer_source_retired",
    canApply: false,
    receipt: { status: "source_body_retired", retiredWriteEpoch: 3 },
  });
  expect(f.confirmTransport).toHaveBeenCalledTimes(2);
  const queries = f.confirmTransport.mock.calls.map(([, i]) =>
    JSON.parse(String(i?.body)),
  );
  expect(queries[0].challenge).not.toBe(queries[1].challenge);
  expect(retirementFrameHash(await retirementFrame(target, f.t.ownerId))).toBe(
    targetBefore,
  );
  for (const name of [
    "pcl_captures",
    "pcl_objects",
    "pcl_object_versions",
    "pcl_audio",
    "pcl_context_reads",
    "pcl_jobs",
    "pcl_datasets",
  ]) {
    expect(
      (
        await source.query(`SELECT * FROM ${name} WHERE owner_id=$1`, [
          f.s.ownerId,
        ])
      ).rows,
    ).toHaveLength(0);
  }
  expect(
    (
      await source.query(
        "SELECT mode,write_epoch,maintenance_token,resumed_token FROM pcl_owner_routes WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  ).toEqual([
    {
      mode: "migrating",
      write_epoch: 3,
      maintenance_token: null,
      resumed_token: null,
    },
  ]);
  expect(
    (
      await source.query(
        "SELECT status FROM pcl_export_receipts WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows.every((r) => r.status === "revoked"),
  ).toBe(true);
  await expect(
    requireOwnerRoute(source, f.s.ownerId, "pcl"),
  ).rejects.toMatchObject({
    status: 503,
    code: "owner_maintenance",
  });
  await expect(
    new NativeTransferFreezeService(source, {
      env: f.env,
      reauthorize: async () => {},
    }).status(
      f.s,
      (
        await source.query<{ command: unknown }>(
          "SELECT command FROM pcl_native_transfer_freezes WHERE owner_id=$1",
          [f.s.ownerId],
        )
      ).rows[0].command,
    ),
  ).rejects.toMatchObject({ status: 409 });
  await note(target, f.t, "【合成】清退后目标仍正常");
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_RETIREMENT = undefined;
  f.confirmTransport.mockClear();
  expect(await f.retireService().retire(f.s, f.retirementInput)).toMatchObject({
    status: "source_retirement_history_found",
    requestStillMayBeInFlight: false,
  });
  expect(f.confirmTransport).not.toHaveBeenCalled();
});
it("target confirmation requires actual takeover, preserving source reserved command", async () => {
  const f = await fixture({ activate: false }),
    before = await frame(f);
  await expect(
    f.retireService().retire(f.s, f.retirementInput),
  ).rejects.toMatchObject({ status: 409 });
  await preserved(f, before);
});
it("network failure is unknown and duplicate remains history only without fresh confirmation", async () => {
  const f = await fixture(),
    before = await frame(f);
  f.confirmTransport.mockRejectedValue(new Error("synthetic network"));
  await expect(
    f.retireService().retire(f.s, f.retirementInput),
  ).rejects.toBeDefined();
  await preserved(f, before);
  f.confirmTransport.mockClear();
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_RETIREMENT = undefined;
  expect(await f.retireService().retire(f.s, f.retirementInput)).toMatchObject({
    status: "source_retirement_reserved",
    requestStillMayBeInFlight: true,
  });
  expect(f.confirmTransport).not.toHaveBeenCalled();
  await expect(
    f
      .retireService()
      .retire(f.s, { ...f.retirementInput, idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ status: 409 });
});
for (const part of [
  "signature",
  "challenge",
  "commandHash",
  "freezeId",
  "targetOwnerId",
  "activation",
  "expiry",
  "future",
  "long-window",
] as const)
  it(`refuses target confirmation ${part} substitution without deleting source`, async () => {
    const f = await fixture(),
      before = await frame(f),
      original = f.confirmTransport.getMockImplementation()!;
    f.confirmTransport.mockImplementation(async (u, i) => {
      const response = await original(u, i),
        body = await response.json(),
        e = readTransferConfirmation(body.originalBase64);
      if (part === "signature") e.signature = "A".repeat(86);
      else {
        if (part === "challenge") e.payload.query.challenge = "A".repeat(43);
        if (part === "commandHash")
          e.payload.query.commandHash = "a".repeat(64);
        if (part === "freezeId") e.payload.query.freeze.freezeId = randomUUID();
        if (part === "targetOwnerId")
          e.payload.query.freeze.target.targetOwnerId = randomUUID();
        if (part === "activation") e.payload.targetDatasetId = "default";
        if (part === "expiry") e.payload.expiresAt = e.payload.issuedAt;
        if (part === "future") {
          e.payload.issuedAt = new Date(Date.now() + 60000).toISOString();
          e.payload.expiresAt = new Date(Date.now() + 90000).toISOString();
        }
        if (part === "long-window")
          e.payload.expiresAt = new Date(
            Date.parse(e.payload.issuedAt) + 30001,
          ).toISOString();
        e.signature = sign(
          null,
          confirmationSigningBytes(e.payload),
          f.confirmationKeys.privateKey,
        ).toString("base64url");
      }
      return Response.json({
        originalBase64: transferEncode(e).toString("base64"),
      });
    });
    await expect(
      f.retireService().retire(f.s, f.retirementInput),
    ).rejects.toBeDefined();
    await preserved(f, before);
  });
it("replaying first signed confirmation cannot satisfy second challenge", async () => {
  const f = await fixture(),
    before = await frame(f),
    original = f.confirmTransport.getMockImplementation()!;
  let raw: string | undefined;
  f.confirmTransport.mockImplementation(async (u, i) => {
    if (!raw) raw = (await (await original(u, i)).json()).originalBase64;
    return Response.json({ originalBase64: raw });
  });
  await expect(
    f.retireService().retire(f.s, f.retirementInput),
  ).rejects.toMatchObject({ code: "native_transfer_confirmation_mismatch" });
  await preserved(f, before);
});
it("source root cannot substitute for independently pinned target root", async () => {
  const f = await fixture(),
    before = await frame(f),
    c = JSON.parse(f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_SOURCES!);
  c[0].publicKey = f.publicKey;
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_SOURCES = JSON.stringify(c);
  await expect(
    f.retireService().retire(f.s, f.retirementInput),
  ).rejects.toMatchObject({ code: "native_transfer_confirmation_mismatch" });
  await preserved(f, before);
});
it("confirmation fetch occurs outside source owner transaction", async () => {
  const f = await fixture(),
    original = f.confirmTransport.getMockImplementation()!;
  let seen = false;
  f.confirmTransport.mockImplementation(async (u, i) => {
    await source.transaction(async (tx) => {
      await tx.query(
        "SELECT owner_id FROM pcl_owner_routes WHERE owner_id=$1 FOR UPDATE",
        [f.s.ownerId],
      );
      seen = true;
    });
    return original(u, i);
  });
  await f.retireService().retire(f.s, f.retirementInput);
  expect(seen).toBe(true);
});
for (const mode of [
  "body",
  "config",
  "route",
  "command",
  "unrelated-control",
] as const)
  it(`source ${mode} change during final retirement rolls back all deliberate removal`, async () => {
    const f = await fixture(),
      before = await frame(f);
    const db = intercept(
      source,
      /UPDATE pcl_native_transfer_retirements SET status='retired'/,
      async (tx) => {
        if (mode === "body")
          await tx.query(
            "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'late')",
            [f.s.ownerId],
          );
        if (mode === "config")
          f.env.CONTEXT_LAYER_NATIVE_TRANSFER_RETIREMENT = undefined;
        if (mode === "route")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=4 WHERE owner_id=$1",
            [f.s.ownerId],
          );
        if (mode === "command")
          await tx.query(
            "UPDATE pcl_native_transfer_retirements SET input_hash=$2 WHERE owner_id=$1",
            [f.s.ownerId, "e".repeat(64)],
          );
        if (mode === "unrelated-control")
          await tx.query(
            "UPDATE pcl_native_transfer_freezes SET created_at=created_at+interval '1 microsecond' WHERE owner_id=$1",
            [f.s.ownerId],
          );
      },
    );
    await expect(
      f.retireService(db.db).retire(f.s, f.retirementInput),
    ).rejects.toBeDefined();
    expect(db.reached()).toBe(true);
    await preserved(f, before);
  });
it("verified source HTTP and independent target machine HTTP complete retirement", async () => {
  const f = await fixture();
  let requests = 0;
  f.confirmTransport.mockImplementation(async (u, init) => {
    requests++;
    const prior = process.env.APP_URL;
    vi.stubEnv("APP_URL", origin);
    try {
      const remote = await handleApi(
        new Request(String(u), {
          method: "POST",
          headers: init?.headers,
          body: String(init?.body),
          signal: init?.signal ?? undefined,
        }),
        "/portability/native-transfer-confirmation",
        target,
      );
      if (!remote.ok)
        throw Error(
          JSON.stringify({
            remoteStatus: remote.status,
            body: await remote.clone().json(),
          }),
        );
      return remote;
    } finally {
      vi.stubEnv("APP_URL", prior);
    }
  });
  const response = await f.retireCall();
  const responseBody = await response.json();
  if (response.status !== 200)
    throw Error(
      JSON.stringify({ status: response.status, body: responseBody }),
    );
  expect(responseBody).toMatchObject({
    purpose: "native_transfer_source_retired",
  });
  expect(response.status).toBe(200);
  expect(requests).toBe(2);
  const denied = await handleApi(
    new Request(
      "https://transfer-source.example.test/api/v2/portability/native-transfer-retirement-history",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${f.env.PCL_TRANSFER_CONFIRMATION_TOKEN_TARGET}`,
          Origin: "https://transfer-source.example.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(f.retirementInput),
      },
    ),
    "/v2/portability/native-transfer-retirement-history",
    source,
  );
  expect(denied.status).toBe(401);
});
for (const mode of [
  "session",
  "verification",
  "cancel",
  "clock",
  "freeze-config",
] as const)
  it(`late source ${mode} rejection restores body and remains reserved`, async () => {
    const f = await fixture(),
      before = await frame(f),
      abort = new AbortController();
    const wrapped = intercept(
      source,
      /UPDATE pcl_native_transfer_retirements SET status='retired'/,
      async (tx) => {
        if (mode === "session")
          await tx.query("DELETE FROM sessions WHERE token_hash=$1", [
            hashToken(f.sourceToken),
          ]);
        if (mode === "verification")
          await tx.query(
            "UPDATE users SET email_verified_at=NULL WHERE id=$1",
            [f.s.ownerId],
          );
        if (mode === "cancel") abort.abort();
        if (mode === "clock")
          await tx.query(
            "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE token_hash=$1",
            [hashToken(f.sourceToken)],
          );
        if (mode === "freeze-config") {
          f.env.CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS = "[]";
          vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS", "[]");
        }
      },
    );
    const response = await f.retireCall(false, wrapped.db, abort.signal);
    expect(response.status).toBe(
      ["session", "clock"].includes(mode)
        ? 401
        : mode === "verification"
          ? 403
          : 409,
    );
    expect(wrapped.reached()).toBe(true);
    await preserved(f, before);
  });
it("actual SQL natural source session expiry after deletion returns401 and rolls removal back", async () => {
  const f = await fixture(),
    before = await frame(f);
  let validity: unknown;
  const wrapped = intercept(
    source,
    /UPDATE pcl_native_transfer_retirements SET status='retired'/,
    async (tx) => {
      await tx.query(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1",
        [hashToken(f.sourceToken)],
      );
      expect(
        (
          await tx.query<{ valid: boolean }>(
            "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE token_hash=$1",
            [hashToken(f.sourceToken)],
          )
        ).rows[0].valid,
      ).toBe(true);
      await new Promise((r) => setTimeout(r, 100));
      validity = (
        await tx.query(
          "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE token_hash=$1",
          [hashToken(f.sourceToken)],
        )
      ).rows[0];
    },
  );
  expect((await f.retireCall(false, wrapped.db)).status).toBe(401);
  expect(validity).toEqual({ transaction_valid: true, actually_valid: false });
  expect(wrapped.reached()).toBe(true);
  await preserved(f, before);
});
it("history and duplicate never load bodies, media, old receipts, roots or fetch", async () => {
  const f = await fixture();
  await f.retireService().retire(f.s, f.retirementInput);
  f.confirmTransport.mockClear();
  const wrap = (db: Database): Database => ({
    query: async <T>(sql: string, params?: unknown[]) => {
      if (
        /\b(pcl_captures|pcl_objects|pcl_audio|pcl_export_receipts|pcl_portability_origin_controls)\b/.test(
          sql,
        )
      )
        throw Error("must not read body or proof");
      return db.query<T>(sql, params);
    },
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
  });
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_SOURCES = undefined;
  expect(
    await f.retireService(wrap(source)).history(f.s, f.retirementInput),
  ).toMatchObject({ status: "source_retirement_history_found" });
  expect(
    await f.retireService(wrap(source)).retire(f.s, f.retirementInput),
  ).toMatchObject({ status: "source_retirement_history_found" });
  expect(f.confirmTransport).not.toHaveBeenCalled();
  const original = (
    await source.query<{ command: unknown }>(
      "SELECT command FROM pcl_native_transfer_freezes WHERE owner_id=$1",
      [f.s.ownerId],
    )
  ).rows[0].command;
  expect(
    await new NativeTransferFreezeService(wrap(source), {
      reauthorize: async () => {},
    }).history(f.s, original),
  ).toMatchObject({ status: "source_freeze_history_found" });
});
it("source does not require target private key or target issuer credential and stores no body", async () => {
  const f = await fixture(),
    sourceEnv = { ...f.env };
  delete sourceEnv.PCL_PORTABILITY_SIGNING_KEY_CONFIRMATION;
  delete sourceEnv.PCL_TRANSFER_CONFIRMATION_ISSUER_TARGET;
  const result = await new NativeTransferRetirementService(source, {
    env: sourceEnv,
    fetch: f.confirmTransport,
    reauthorize: async () => {},
  }).retire(f.s, f.retirementInput);
  expect(result.receipt).not.toBeNull();
  const text = JSON.stringify(
    (
      await source.query(
        "SELECT * FROM pcl_native_transfer_retirements WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  );
  for (const secret of [
    "来源准确新原文",
    "BEGIN PRIVATE KEY",
    f.env.PCL_TRANSFER_CONFIRMATION_TOKEN_TARGET!,
  ])
    expect(text).not.toContain(secret);
});
for (const field of ["status", "proof", "target", "epoch", "basis"] as const)
  it(`actual target ${field} changed after takeover cannot confirm source cleanup`, async () => {
    const f = await fixture(),
      before = await frame(f);
    if (field === "status")
      await target.query(
        "UPDATE pcl_native_restore_admissions SET status='revoked' WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (field === "proof")
      await target.query(
        "UPDATE pcl_native_restore_admissions SET transfer_authority=jsonb_set(transfer_authority,'{proofs,0}',to_jsonb('bad'::text)) WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (field === "target")
      await target.query(
        "UPDATE pcl_portability_owners SET portability_id=$2 WHERE owner_id=$1",
        [f.t.ownerId, randomUUID()],
      );
    if (field === "epoch")
      await target.query(
        "UPDATE pcl_owner_routes SET write_epoch=3 WHERE owner_id=$1",
        [f.t.ownerId],
      );
    if (field === "basis")
      await target.query(
        "UPDATE pcl_restore_runs SET basis_hash=$2 WHERE owner_id=$1",
        [f.t.ownerId, "c".repeat(64)],
      );
    await expect(
      f.retireService().retire(f.s, f.retirementInput),
    ).rejects.toBeDefined();
    await preserved(f, before);
  });
it("original pending isolated source copy is removed together with frozen dataset", async () => {
  const f = await fixture();
  // Explicit SQL fixture for an existing isolated-copy locator; not an import proof.
  await source.query(
    "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'restore:pending')",
    [f.s.ownerId],
  );
  await source.query(
    "INSERT INTO pcl_restore_runs(owner_id,id,dataset_id,digest,source_package_id,source_instance,source_portability_id,basis_hash,status,counts,created_at,expires_at) VALUES($1,$2,'restore:pending',$3,$4,$5,$6,NULL,'lifecycle_pending','{}'::jsonb,now(),now()+interval '1 hour')",
    [
      f.s.ownerId,
      randomUUID(),
      "f".repeat(64),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ],
  );
  const r = await f.retireService().retire(f.s, f.retirementInput);
  expect(r.receipt?.status).toBe("source_body_retired");
  expect(
    (
      await source.query("SELECT * FROM pcl_datasets WHERE owner_id=$1", [
        f.s.ownerId,
      ])
    ).rows,
  ).toHaveLength(0);
  expect(
    (
      await source.query(
        "SELECT status FROM pcl_restore_runs WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "rejected" }]);
});
it("target confirmation window uses one instant and rejects a clock before original freeze", async () => {
  const f = await fixture();
  const at = new Date(),
    q = {
      challenge: "Q".repeat(43),
      commandHash: "a".repeat(64),
      freeze: f.frozen.receipt!,
    };
  let tick = at.getTime();
  const issued = await new NativeTransferConfirmationService(target, {
    env: f.env,
    now: () => new Date(tick++),
    reauthorize: async () => {},
  }).issue(f.t, q);
  const p = readTransferConfirmation(issued.originalBase64).payload;
  expect(Date.parse(p.expiresAt) - Date.parse(p.issuedAt)).toBe(30000);
  await expect(
    new NativeTransferConfirmationService(target, {
      env: f.env,
      now: () => new Date(Date.parse(q.freeze.frozenAt) - 1),
      reauthorize: async () => {},
    }).issue(f.t, q),
  ).rejects.toMatchObject({ status: 409 });
});
for (const invalid of [
  "flag",
  "http",
  "redirect-query",
  "wrong-target",
  "private-root",
] as const)
  it(`invalid source retirement configuration ${invalid} sends no network and writes no reservation`, async () => {
    const f = await fixture(),
      config = JSON.parse(
        f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_SOURCES!,
      );
    if (invalid === "flag")
      f.env.CONTEXT_LAYER_NATIVE_TRANSFER_RETIREMENT = undefined;
    if (invalid === "http")
      config[0].url =
        "http://transfer-target.example.test/api/portability/native-transfer-confirmation";
    if (invalid === "redirect-query") config[0].url += "?next=other";
    if (invalid === "wrong-target") config[0].targetOwnerId = randomUUID();
    if (invalid === "private-root")
      config[0].publicKey = f.env.PCL_PORTABILITY_SIGNING_KEY_CONFIRMATION;
    f.env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_SOURCES =
      JSON.stringify(config);
    await expect(
      f.retireService().retire(f.s, f.retirementInput),
    ).rejects.toMatchObject({ status: 503 });
    expect(f.confirmTransport).not.toHaveBeenCalled();
    expect(
      (
        await source.query(
          "SELECT * FROM pcl_native_transfer_retirements WHERE owner_id=$1",
          [f.s.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
  });
it("last pre-removal source body mutation is detected before deleting original truth", async () => {
  const f = await fixture(),
    before = await frame(f);
  const wrapped = intercept(
    source,
    /UPDATE pcl_owner_routes r SET write_epoch=/,
    async (tx) => {
      const changed = await tx.query(
        "UPDATE pcl_captures SET data=jsonb_set(data,'{text}',to_jsonb('changed'::text)) WHERE owner_id=$1 AND id=$2 RETURNING id",
        [f.s.ownerId, f.newNote.cap.entityId],
      );
      expect(changed.rows).toHaveLength(1);
    },
  );
  await expect(
    f.retireService(wrapped.db).retire(f.s, f.retirementInput),
  ).rejects.toMatchObject({ code: "activation_state_changed" });
  expect(wrapped.reached()).toBe(true);
  await preserved(f, before);
});
it("late target global instance mutation prevents signing and is rolled back", async () => {
  const f = await fixture(),
    before = retirementFrameHash(await retirementFrame(target, f.t.ownerId));
  let read = 0,
    hit = false;
  const wrap = (db: Database): Database => ({
    query: async <T>(sql: string, params?: unknown[]) => {
      const r = await db.query<T>(sql, params);
      if (
        sql.includes("SELECT i.instance_id,o.portability_id") &&
        ++read === 2
      ) {
        hit = true;
        await db.query(
          "UPDATE pcl_portability_instance SET instance_id=$1 WHERE id='instance'",
          [randomUUID()],
        );
      }
      return r;
    },
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
  });
  await expect(
    new NativeTransferConfirmationService(wrap(target), {
      env: f.env,
      reauthorize: async () => {},
    }).issue(f.t, {
      challenge: "Q".repeat(43),
      commandHash: "a".repeat(64),
      freeze: f.frozen.receipt!,
    }),
  ).rejects.toMatchObject({ code: "activation_state_changed" });
  expect(hit).toBe(true);
  expect(retirementFrameHash(await retirementFrame(target, f.t.ownerId))).toBe(
    before,
  );
});
it("target confirmation needs no source private signing key or source machine credential", async () => {
  const f = await fixture(),
    targetEnv = { ...f.env };
  delete targetEnv.PCL_PORTABILITY_SIGNING_KEY_TRANSFER;
  delete targetEnv.PCL_NATIVE_TRANSFER_TOKEN_SOURCE;
  delete targetEnv.PCL_NATIVE_TRANSFER_ISSUER_SOURCE;
  delete targetEnv.CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION;
  const proof = await new NativeTransferConfirmationService(target, {
    env: targetEnv,
    reauthorize: async () => {},
  }).issue(f.t, {
    challenge: "Q".repeat(43),
    commandHash: "a".repeat(64),
    freeze: f.frozen.receipt!,
  });
  expect(
    readTransferConfirmation(proof.originalBase64).payload.targetCommandHash,
  ).toMatch(/^[a-f0-9]{64}$/);
});
it("retired source cannot be reopened through either old maintenance operation", async () => {
  const f = await fixture();
  await f.retireService().retire(f.s, f.retirementInput);
  const { MaintenanceService } =
      await import("../src/server/context-layer/maintenance"),
    service = new MaintenanceService(source),
    ticket = { token: randomUUID(), epoch: 3 };
  await expect(service.enter(f.s, ticket)).rejects.toMatchObject({
    code: "maintenance_conflict",
  });
  await expect(service.resume(f.s, ticket)).rejects.toMatchObject({
    code: "maintenance_conflict",
  });
});
it("history not found is a locator with possible in-flight work and does not send a confirmation", async () => {
  const f = await fixture();
  delete f.env.CONTEXT_LAYER_NATIVE_TRANSFER_RETIREMENT;
  expect(await f.retireService().history(f.s, f.retirementInput)).toMatchObject(
    {
      purpose: "history_locator_only",
      status: "source_retirement_history_not_found",
      requestStillMayBeInFlight: true,
      receipt: null,
    },
  );
  expect(f.confirmTransport).not.toHaveBeenCalled();
});
it("body stream cancellation retains original reserved source command", async () => {
  const f = await fixture(),
    before = await frame(f),
    abort = new AbortController();
  let cancelled = false;
  f.confirmTransport.mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start() {
            setTimeout(() => abort.abort(), 10);
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  );
  await expect(
    f.retireService().retire(f.s, f.retirementInput, abort.signal),
  ).rejects.toBeDefined();
  expect(cancelled).toBe(true);
  await preserved(f, before);
});
it("extra client proof, wrong epoch and Agent actor do not reserve or request confirmation", async () => {
  const f = await fixture();
  await expect(
    f.retireService().retire(f.s, { ...f.retirementInput, proof: "client" }),
  ).rejects.toBeDefined();
  await expect(
    f.retireService().retire(f.s, { ...f.retirementInput, writeEpoch: 3 }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    f
      .retireService()
      .retire({ ...f.s, clientId: "synthetic-client" }, f.retirementInput),
  ).rejects.toMatchObject({ status: 403 });
  expect(f.confirmTransport).not.toHaveBeenCalled();
  expect(
    (
      await source.query(
        "SELECT * FROM pcl_native_transfer_retirements WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
it("same-command contenders produce one retirement and only two target requests", async () => {
  const f = await fixture();
  const results = await Promise.all([
    f.retireService().retire(f.s, f.retirementInput),
    f.retireService().retire(f.s, f.retirementInput),
  ]);
  expect(
    results.filter((r) => r.purpose === "native_transfer_source_retired"),
  ).toHaveLength(1);
  expect(
    results.filter((r) => r.purpose === "history_locator_only"),
  ).toHaveLength(1);
  expect(f.confirmTransport).toHaveBeenCalledTimes(2);
});
it("normal source writers and export stay blocked after body retirement without recreating it", async () => {
  const f = await fixture();
  await f.retireService().retire(f.s, f.retirementInput);
  await expect(note(source, f.s, "【合成】不能复活来源")).rejects.toMatchObject(
    { code: "owner_maintenance" },
  );
  await expect(
    new PortabilityService(source).export(f.s),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  await expect(
    new ContextService(source).prepare(f.s, {
      scope: "work",
      task: "不能读取",
      budget: 16000,
    }),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  expect(
    (
      await source.query("SELECT * FROM pcl_datasets WHERE owner_id=$1", [
        f.s.ownerId,
      ])
    ).rows,
  ).toHaveLength(0);
});
it("source ten-second operation cannot be restarted by a second fresh confirmation", async () => {
  const f = await fixture(),
    before = await frame(f),
    original = f.confirmTransport.getMockImplementation()!;
  let offset = 0;
  f.confirmTransport.mockImplementation(async (u, i) => {
    const r = await original(u, i);
    if (f.confirmTransport.mock.calls.length === 2) offset = 10001;
    return r;
  });
  await expect(
    new NativeTransferRetirementService(source, {
      env: f.env,
      fetch: f.confirmTransport,
      now: () => new Date(Date.now() + offset),
      reauthorize: async () => {},
    }).retire(f.s, f.retirementInput),
  ).rejects.toMatchObject({ code: "activation_state_changed" });
  expect(f.confirmTransport).toHaveBeenCalledTimes(2);
  await preserved(f, before);
});
it("old source-machine token cannot authenticate the independent target confirmation endpoint", async () => {
  const f = await fixture();
  for (const [k, v] of Object.entries(f.env))
    if (v !== undefined) vi.stubEnv(k, v);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", origin);
  const response = await handleApi(
    new Request(`${origin}/api/portability/native-transfer-confirmation`, {
      method: "POST",
      headers: {
        Origin: origin,
        Authorization: `Bearer ${f.env.PCL_NATIVE_TRANSFER_ISSUER_SOURCE}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        challenge: "Q".repeat(43),
        commandHash: "a".repeat(64),
        freeze: f.frozen.receipt!,
      }),
    }),
    "/portability/native-transfer-confirmation",
    target,
  );
  expect(response.status).toBe(401);
});
it("last target machine account verification withdrawal rejects confirmation and rolls target changes back", async () => {
  const f = await fixture(),
    before = await frame(f);
  let count = 0,
    hit = false,
    remoteStatus = 0;
  const wrap = (db: Database): Database => ({
    query: async <T>(sql: string, params?: unknown[]) => {
      const result = await db.query<T>(sql, params);
      if (
        sql.includes("SELECT i.instance_id,o.portability_id") &&
        ++count === 2
      ) {
        hit = true;
        await db.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
          f.t.ownerId,
        ]);
      }
      return result;
    },
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
  });
  f.confirmTransport.mockImplementation(async (u, init) => {
    const previous = process.env.APP_URL;
    vi.stubEnv("APP_URL", origin);
    try {
      const r = await handleApi(
        new Request(String(u), {
          method: "POST",
          headers: init?.headers,
          body: init?.body,
          signal: init?.signal,
        }),
        "/portability/native-transfer-confirmation",
        wrap(target),
      );
      remoteStatus = r.status;
      return r;
    } finally {
      vi.stubEnv("APP_URL", previous);
    }
  });
  expect((await f.retireCall()).status).toBe(503);
  expect(remoteStatus).toBe(401);
  expect(hit).toBe(true);
  await preserved(f, before);
  expect(
    (
      await target.query<{ ok: boolean }>(
        "SELECT email_verified_at IS NOT NULL AS ok FROM users WHERE id=$1",
        [f.t.ownerId],
      )
    ).rows[0].ok,
  ).toBe(true);
});
it("actual person-bearing frozen source is refused before reservation or target network", async () => {
  const f = await transferFixture({ person: true }),
    transport = vi.fn<typeof fetch>();
  await expect(
    new NativeTransferRetirementService(source, {
      env: f.env,
      fetch: transport,
      reauthorize: async () => {},
    }).retire(f.s, {
      freezeId: f.frozen.receipt!.freezeId,
      writeEpoch: 2,
      idempotencyKey: randomUUID(),
      acknowledgement: "source_body_retired_forward_only",
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: "native_transfer_person_binding_required",
  });
  expect(transport).not.toHaveBeenCalled();
  expect(
    (
      await source.query(
        "SELECT * FROM pcl_native_transfer_retirements WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
it("history rejects an orphan retired ledger while the source remains at its original frozen epoch", async () => {
  const f = await fixture();
  f.confirmTransport.mockRejectedValue(new Error("synthetic unknown"));
  await expect(
    f.retireService().retire(f.s, f.retirementInput),
  ).rejects.toBeDefined();
  const activation = (
    await target.query<{ receipt: unknown; input_hash: string }>(
      "SELECT receipt,input_hash FROM pcl_native_transfer_commands WHERE owner_id=$1",
      [f.t.ownerId],
    )
  ).rows[0];
  const { hash } = await import("../src/server/context-layer/common");
  await source.query(
    "UPDATE pcl_native_transfer_retirements SET status='retired',receipt=$2::jsonb WHERE owner_id=$1",
    [
      f.s.ownerId,
      JSON.stringify({
        protocol: "native-transfer-source-retired-1",
        freezeId: f.retirementInput.freezeId,
        commandHash: hash(f.retirementInput),
        retiredWriteEpoch: 3,
        retiredAt: new Date().toISOString(),
        activation: activation.receipt,
        targetCommandHash: activation.input_hash,
        status: "source_body_retired",
        repairPolicy: "forward_only",
      }),
    ],
  );
  expect(
    (
      await source.query(
        "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
        [f.s.ownerId],
      )
    ).rows,
  ).toEqual([{ write_epoch: 2 }]);
  expect(
    (
      await source.query("SELECT * FROM pcl_captures WHERE owner_id=$1", [
        f.s.ownerId,
      ])
    ).rows.length,
  ).toBeGreaterThan(0);
  await expect(
    f.retireService().history(f.s, f.retirementInput),
  ).rejects.toMatchObject({ status: 409 });
});
