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
  readTransferProof,
  transferEncode,
  transferSigningBytes,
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
async function fixture(options: { person?: boolean; media?: boolean } = {}) {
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
it("actual two-database frozen source transfers native truth and keeps source stopped", async () => {
  const f = await fixture();
  const result = await f.service().activate(f.t, f.input);
  expect(result).toMatchObject({
    purpose: "native_restore_activated",
    receipt: {
      trust: "cross_instance_personless_frozen_source",
      writeEpoch: 2,
    },
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
  const queries = f.transport.mock.calls.map((x) =>
    JSON.parse(String(x[1]?.body)),
  );
  expect(queries[0].challenge).not.toBe(queries[1].challenge);
  await expect(
    requireOwnerRoute(source, f.s.ownerId, "pcl"),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
  expect(await requireOwnerRoute(target, f.t.ownerId, "pcl", 2)).toMatchObject({
    datasetId: `restore:${f.restored.runId}`,
    mode: "active",
  });
  const memory = await new MemoryService(target).listMemory(f.t, "work");
  expect(memory.map((x) => x.id)).toContain(f.newNote.event.entityId);
  expect(memory.map((x) => x.id)).not.toContain(f.oldNote.event.entityId);
  await note(target, f.t, "【合成】接管后明确新写入");
  if (f.oldContext.status !== "prepared") throw Error("fixture");
  await expect(
    new ContextService(target).validate(f.t, {
      contextId: f.oldContext.context.contextId,
      freshnessToken: f.oldContext.context.freshnessToken,
    }),
  ).rejects.toMatchObject({ status: 404 });
  expect(
    (
      await new ContextService(target).prepare(f.t, {
        scope: "work",
        task: "明确读取接管后的事项",
        budget: 16000,
      })
    ).status,
  ).toBe("prepared");
  const repeat = await f.service().activate(f.t, f.input);
  expect(repeat).toMatchObject({
    purpose: "history_locator_only",
    status: "activation_history_found",
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
});
it("verified target HTTP and dedicated source machine HTTP execute actual full transfer", async () => {
  const f = await fixture();
  f.transport.mockImplementation(async (_url, init) => {
    vi.stubEnv("APP_URL", new URL(url).origin);
    try {
      return await handleApi(
        new Request(url, {
          method: "POST",
          headers: init?.headers,
          body: init?.body,
          signal: init?.signal,
        }),
        "/portability/native-transfer-proof",
        source,
      );
    } finally {
      vi.stubEnv("APP_URL", origin);
    }
  });
  const response = await f.call();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    receipt: { trust: "cross_instance_personless_frozen_source" },
  });
  expect((await f.call(true)).status).toBe(200);
  expect(f.transport).toHaveBeenCalledTimes(2);
  const fakeSession = await handleApi(
    new Request(
      `${origin}/api/v2/portability/native-transfer-activation-history`,
      {
        method: "POST",
        headers: {
          Origin: origin,
          Authorization: `Bearer ${"T".repeat(43)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(f.input),
      },
    ),
    "/v2/portability/native-transfer-activation-history",
    target,
  );
  expect(fakeSession.status).toBe(401);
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
it("source proof counterexample: last status instance substitution must prevent signing", async () => {
  const f = await fixture();
  let reads = 0,
    hit = false;
  const wrap = (d: Database): Database => ({
    async query<T>(sql: string, params?: unknown[]) {
      const result = await d.query<T>(sql, params);
      if (
        sql.startsWith(
          "SELECT to_jsonb(i) AS row FROM pcl_portability_instance",
        ) &&
        ++reads === 4
      ) {
        hit = true;
        expect(
          (
            await d.query(
              "UPDATE pcl_portability_instance SET instance_id=$1 WHERE id='instance' RETURNING id",
              [randomUUID()],
            )
          ).rows,
        ).toHaveLength(1);
      }
      return result;
    },
    transaction: (fn) => d.transaction((tx) => fn(wrap(tx))),
  });
  const q = {
    challenge: "C".repeat(43),
    commandHash: "a".repeat(64),
    restoreRunId: f.input.restoreRunId,
    targetWriteEpoch: 1,
    targetOwnerId: f.t.ownerId,
    targetInstance: f.targetIdentity.instance,
    targetPortabilityId: f.targetIdentity.owner,
    sourceOwnerId: f.s.ownerId,
    sourceInstance: f.frozen.receipt!.sourceInstance,
    sourcePortabilityId: f.frozen.receipt!.sourcePortabilityId,
    freezeId: f.input.freezeId,
    packageId: f.frozen.receipt!.packageId,
    digest: f.frozen.receipt!.digest,
  };
  await expect(
    new NativeTransferProofService(wrap(source), {
      env: f.env,
      reauthorize: async () => {},
    }).issue(f.s, q),
  ).rejects.toMatchObject({ code: "activation_state_changed" });
  expect(hit).toBe(true);
});
it("source proof query is signed only for the exact configured target", async () => {
  const f = await fixture();
  f.transport.mockImplementation(async (_url, init) => {
    const q = JSON.parse(String(init?.body));
    q.targetOwnerId = randomUUID();
    return Response.json(
      await new NativeTransferProofService(source, {
        env: f.env,
        reauthorize: async () => {},
      }).issue(f.s, q),
    );
  });
  const before = await truth(f);
  await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
    code: "native_transfer_query",
  });
  await rolledBack(f, before);
});
for (const part of [
  "challenge",
  "commandHash",
  "targetOwnerId",
  "restoreRunId",
  "freezeId",
  "sourceOwnerId",
  "signature",
] as const)
  it(`refuses signed proof ${part} substitution`, async () => {
    const f = await fixture(),
      original = f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async (u, init) => {
      const response = await original(u, init),
        body = await response.json(),
        e = readTransferProof(body.originalBase64);
      if (part === "signature") e.signature = "A".repeat(86);
      else
        Reflect.set(
          e.payload.query,
          part,
          part === "challenge"
            ? "Q".repeat(43)
            : part === "commandHash"
              ? "b".repeat(64)
              : randomUUID(),
        );
      if (part !== "signature")
        e.signature = sign(
          null,
          transferSigningBytes(e.payload),
          f.keys.privateKey,
        ).toString("base64url");
      return Response.json({
        originalBase64: transferEncode(e).toString("base64"),
      });
    });
    const before = await truth(f);
    await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
      code: "native_transfer_proof_mismatch",
    });
    await rolledBack(f, before);
  });
it("a first challenge proof replayed for second challenge is not accepted", async () => {
  const f = await fixture(),
    original = f.transport.getMockImplementation()!;
  let first: string | undefined;
  f.transport.mockImplementation(async (u, i) => {
    if (first) return Response.json({ originalBase64: first });
    const r = await original(u, i);
    first = (await r.json()).originalBase64;
    return Response.json({ originalBase64: first });
  });
  const before = await truth(f);
  await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
    code: "native_transfer_proof_mismatch",
  });
  await rolledBack(f, before);
  expect(f.transport).toHaveBeenCalledTimes(2);
});
it("wrong independently configured Ed25519 root cannot authenticate source proof", async () => {
  const f = await fixture();
  const binding = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_ORIGINS!);
  binding[0].publicKey = generateKeyPairSync("ed25519")
    .publicKey.export({ type: "spki", format: "pem" })
    .toString();
  f.env.CONTEXT_LAYER_PORTABILITY_ORIGINS = JSON.stringify(binding);
  const before = await truth(f);
  await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
    code: "native_transfer_proof_mismatch",
  });
  await rolledBack(f, before);
});
for (const stage of ["admission", "route"] as const)
  for (const fault of [
    "session",
    "verification",
    "cancel",
    "config",
    "body",
    "command",
    "authority",
  ] as const)
    it(`target ${stage} late ${fault} rejects and leaves reserved only`, async () => {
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
            f.env.CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION = "";
            vi.stubEnv("CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION", "");
          }
          if (fault === "body")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_captures SET data=jsonb_set(data,'{text}','\"【合成】写后篡改\"') WHERE owner_id=$1 AND dataset_id='default' RETURNING id",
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
          if (fault === "authority")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_native_restore_admissions SET transfer_authority=jsonb_set(transfer_authority,'{targetOwnerId}',to_jsonb($2::text)) WHERE owner_id=$1 RETURNING owner_id",
                  [f.t.ownerId, randomUUID()],
                )
              ).rows,
            ).toHaveLength(1);
        },
      );
      const response = await f.call(false, hook.db, controller.signal);
      expect(hook.reached()).toBe(true);
      expect(response.status).toBe(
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
it("last native admission read SQL natural session expiry gives HTTP401 and rolls back all target changes", async () => {
  const f = await fixture(),
    before = await truth(f);
  const hook = intercept(
    target,
    /SELECT to_jsonb\(a\) AS row FROM pcl_native_restore_admissions a WHERE owner_id=\$1 AND dataset_id/,
    async (tx) => {
      expect(
        (
          await tx.query(
            "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE token_hash=$1 RETURNING expires_at>clock_timestamp() AS valid",
            [hashToken(f.token)],
          )
        ).rows,
      ).toEqual([{ valid: true }]);
      await new Promise((r) => setTimeout(r, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE token_hash=$1",
            [hashToken(f.token)],
          )
        ).rows,
      ).toEqual([{ valid: false }]);
    },
  );
  const response = await f.call(false, hook.db);
  expect(hook.reached()).toBe(true);
  expect(response.status).toBe(401);
  await rolledBack(f, before);
});
it("target configuration withdrawn after last source response leaves isolated copy and original reserved command", async () => {
  const f = await fixture(),
    before = await truth(f),
    original = f.transport.getMockImplementation()!;
  let calls = 0;
  f.transport.mockImplementation(async (u, i) => {
    const r = await original(u, i);
    if (++calls === 2) f.env.CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION = "";
    return r;
  });
  await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
    status: 503,
  });
  await rolledBack(f, before);
});
it("original reserved command remains history only without fetching after network failure", async () => {
  const f = await fixture(),
    before = await truth(f);
  f.transport.mockRejectedValue(new Error("synthetic source unavailable"));
  await expect(f.service().activate(f.t, f.input)).rejects.toThrow(
    "synthetic source unavailable",
  );
  await rolledBack(f, before);
  const calls = f.transport.mock.calls.length;
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION = "";
  expect(await f.service().activate(f.t, f.input)).toMatchObject({
    status: "activation_reserved",
    requestStillMayBeInFlight: true,
  });
  expect(await f.service().history(f.t, f.input)).toMatchObject({
    status: "activation_reserved",
  });
  expect(f.transport).toHaveBeenCalledTimes(calls);
});
it("two same-command contenders do not duplicate source requests or target truth", async () => {
  const f = await fixture();
  const results = await Promise.all([
    f.service().activate(f.t, f.input),
    f.service().activate(f.t, f.input),
  ]);
  expect(
    results.filter((r) => r?.purpose === "native_restore_activated"),
  ).toHaveLength(1);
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
it("target does not need or persist source private signing key or source service credential", async () => {
  const f = await fixture(),
    env = { ...f.env };
  delete env.CONTEXT_LAYER_PORTABILITY_SIGNERS;
  delete env.PCL_PORTABILITY_SIGNING_KEY_TRANSFER;
  delete env.CONTEXT_LAYER_NATIVE_TRANSFER_ISSUERS;
  delete env.PCL_NATIVE_TRANSFER_ISSUER_SOURCE;
  const result = await new NativeTransferActivationService(target, {
    env,
    fetch: f.transport,
    reauthorize: async () => {},
  }).activate(f.t, f.input);
  expect(result?.purpose).toBe("native_restore_activated");
  const rows = (
    await target.query(
      "SELECT transfer_authority FROM pcl_native_restore_admissions WHERE owner_id=$1",
      [f.t.ownerId],
    )
  ).rows;
  const serialized = JSON.stringify(rows);
  expect(serialized).not.toContain("PRIVATE KEY");
  expect(serialized).not.toContain("T".repeat(43));
  expect(serialized).not.toContain("来源准确新原文");
});
it("history never reads source bodies or reauthenticates old public proofs", async () => {
  const f = await fixture();
  await f.service().activate(f.t, f.input);
  f.env.CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION = "";
  const wrap = (d: Database): Database => ({
    query: <T>(sql: string, p?: unknown[]) => {
      if (
        /\b(pcl_captures|pcl_objects|pcl_audio|pcl_export_receipts)\b/.test(sql)
      )
        throw Error("unexpected body read");
      return d.query<T>(sql, p);
    },
    transaction: (fn) => d.transaction((tx) => fn(wrap(tx))),
  });
  expect(await f.service(wrap(target)).history(f.t, f.input)).toMatchObject({
    status: "activation_history_found",
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
});
it("actual person material remains pending with no target reservation or root request", async () => {
  const f = await fixture({ person: true });
  await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
    code: "native_transfer_person_binding_required",
  });
  expect(f.transport).not.toHaveBeenCalled();
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_native_transfer_commands WHERE owner_id=$1",
        [f.t.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
  await expect(
    requireOwnerRoute(source, f.s.ownerId, "pcl"),
  ).rejects.toMatchObject({ code: "owner_maintenance" });
});
it("actual media bytes transfer while processing remains inert and unqueued", async () => {
  const f = await fixture({ media: true });
  await f.service().activate(f.t, f.input);
  const bytes = (
    await target.query<{ bytes: Uint8Array }>(
      "SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2",
      [f.t.ownerId, `restore:${f.restored.runId}`],
    )
  ).rows;
  expect(bytes).toHaveLength(1);
  expect([...bytes[0].bytes]).toEqual([0, 1, 127, 255]);
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_audio_work WHERE owner_id=$1 AND dataset_id=$2",
        [f.t.ownerId, `restore:${f.restored.runId}`],
      )
    ).rows,
  ).toHaveLength(0);
});
it("network phases never hold the target owner transaction", async () => {
  const f = await fixture(),
    original = f.transport.getMockImplementation()!;
  let depth = 0;
  const wrap = (d: Database): Database => ({
    query: (sql, p) => d.query(sql, p),
    transaction: (fn) =>
      d.transaction(async (tx) => {
        depth++;
        try {
          return await fn(wrap(tx));
        } finally {
          depth--;
        }
      }),
  });
  f.transport.mockImplementation(async (u, i) => {
    expect(depth).toBe(0);
    return original(u, i);
  });
  await f.service(wrap(target)).activate(f.t, f.input);
  expect(f.transport).toHaveBeenCalledTimes(2);
});
it("the original transfer history survives a later ordinary same-instance native activation", async () => {
  const f = await fixture();
  await f.service().activate(f.t, f.input);
  const portable = new PortabilityService(target),
    bundle = await portable.export(f.t),
    run = await portable.restore(
      f.t,
      decodePortableZip(encodePortableZip(bundle)),
    );
  const { NativeRestoreActivationService } =
    await import("../src/server/context-layer/native-restore-activation");
  await new NativeRestoreActivationService(target, {
    reauthorize: async () => {},
  }).activate(f.t, {
    restoreRunId: run.runId,
    writeEpoch: 2,
    idempotencyKey: randomUUID(),
    acknowledgement: "unique_truth_forward_repair_only",
  });
  expect(await f.service().history(f.t, f.input)).toMatchObject({
    status: "activation_history_found",
  });
  expect(
    (
      await target.query(
        "SELECT status FROM pcl_native_restore_admissions WHERE owner_id=$1 AND restore_run_id=$2",
        [f.t.ownerId, f.restored.runId],
      )
    ).rows,
  ).toEqual([{ status: "revoked" }]);
});
it("negative source floor is not bypassed by frozen-source proof or transfer command", async () => {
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
for (const fault of [
  "query",
  "negative_signature",
  "expired",
  "long_window",
  "future",
  "old_domain",
  "freeze_after_issue",
] as const)
  it(`strict proof kernel rejects ${fault}`, async () => {
    const f = await fixture();
    let captured: unknown;
    const original = f.transport.getMockImplementation()!;
    f.transport.mockImplementation(async (u, i) => {
      captured = JSON.parse(String(i?.body));
      const result = await original(u, i),
        raw = (await result.json()).originalBase64,
        e = readTransferProof(raw);
      if (fault === "query") e.payload.query.targetWriteEpoch++;
      if (fault === "negative_signature") {
        const { readOriginRevocations } =
          await import("../src/server/context-layer/portable-origin-revocations");
        const n = readOriginRevocations(e.payload.revocationsBase64);
        n.signature = "A".repeat(86);
        e.payload.revocationsBase64 = transferEncode(n).toString("base64");
      }
      if (fault === "freeze_after_issue")
        e.payload.receipt.frozenAt = new Date(
          Date.parse(e.payload.issuedAt) + 1,
        ).toISOString();
      if (fault === "expired")
        e.payload.expiresAt = new Date(Date.now() - 1).toISOString();
      if (fault === "long_window")
        e.payload.expiresAt = new Date(
          Date.parse(e.payload.issuedAt) + 30001,
        ).toISOString();
      if (fault === "future")
        e.payload.issuedAt = new Date(Date.now() + 1000).toISOString();
      e.signature = sign(
        null,
        fault === "old_domain"
          ? Buffer.from("pcl-portable-origin-package-seal-1\nsynthetic")
          : transferSigningBytes(e.payload),
        f.keys.privateKey,
      ).toString("base64url");
      return Response.json({
        originalBase64: transferEncode(e).toString("base64"),
      });
    });
    await expect(f.service().activate(f.t, f.input)).rejects.toMatchObject({
      code: "native_transfer_proof_mismatch",
    });
    expect(captured).toBeTruthy();
  });
for (const fault of ["control", "negative_command"] as const)
  it(`target control counterexample: ${fault} changed after command activation must roll back`, async () => {
    const f = await fixture(),
      before = await truth(f);
    const hook = intercept(
      target,
      /UPDATE pcl_native_transfer_commands SET status='activated'/,
      async (tx) => {
        if (fault === "control")
          expect(
            (
              await tx.query(
                "UPDATE pcl_portability_origin_controls SET anchor_hash=$2 WHERE owner_id=$1 RETURNING owner_id",
                [f.t.ownerId, "c".repeat(64)],
              )
            ).rows,
          ).toHaveLength(1);
        else
          expect(
            (
              await tx.query(
                "UPDATE pcl_portability_origin_commands SET command_hash=$2 WHERE owner_id=$1 RETURNING owner_id",
                [f.t.ownerId, "c".repeat(64)],
              )
            ).rows,
          ).toHaveLength(2);
      },
    );
    await expect(
      f.service(hook.db).activate(f.t, f.input),
    ).rejects.toMatchObject({ code: "activation_state_changed" });
    expect(hook.reached()).toBe(true);
    await rolledBack(f, before);
  });
it("actual source machine verification withdrawal during final body read is 401 with rollback", async () => {
  const f = await fixture(),
    before = await truth(f),
    sourceBefore = await activationState(source, f.s.ownerId);
  let reads = 0,
    sourceStatus = 0,
    hit = false;
  const wrap = (d: Database): Database => ({
    async query<T>(sql: string, p?: unknown[]) {
      const result = await d.query<T>(sql, p);
      if (
        sql.startsWith("SELECT basis_hash FROM pcl_export_receipts") &&
        ++reads === 4
      ) {
        hit = true;
        expect(
          (
            await d.query(
              "UPDATE users SET email_verified_at=NULL WHERE id=$1 RETURNING id",
              [f.s.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
      }
      return result;
    },
    transaction: (fn) => d.transaction((tx) => fn(wrap(tx))),
  });
  f.transport.mockImplementation(async (_u, init) => {
    vi.stubEnv("APP_URL", new URL(url).origin);
    try {
      const response = await handleApi(
        new Request(url, {
          method: "POST",
          headers: init?.headers,
          body: init?.body,
          signal: init?.signal,
        }),
        "/portability/native-transfer-proof",
        wrap(source),
      );
      sourceStatus = response.status;
      return response;
    } finally {
      vi.stubEnv("APP_URL", origin);
    }
  });
  const response = await f.call();
  expect(hit).toBe(true);
  expect(sourceStatus).toBe(401);
  expect(response.status).toBe(503);
  expect(await activationState(source, f.s.ownerId)).toBe(sourceBefore);
  await rolledBack(f, before);
});
it("last target identity substitution cannot commit a proof bound to another local instance", async () => {
  const f = await fixture(),
    before = await truth(f);
  let hits = 0;
  const wrap = (d: Database): Database => ({
    async query<T>(sql: string, p?: unknown[]) {
      const result = await d.query<T>(sql, p);
      if (
        sql.startsWith("SELECT instance_id FROM pcl_portability_instance") &&
        ++hits === 5
      ) {
        expect(
          (
            await d.query(
              "UPDATE pcl_portability_instance SET instance_id=$1 WHERE id='instance' RETURNING id",
              [randomUUID()],
            )
          ).rows,
        ).toHaveLength(1);
      }
      return result;
    },
    transaction: (fn) => d.transaction((tx) => fn(wrap(tx))),
  });
  await expect(
    f.service(wrap(target)).activate(f.t, f.input),
  ).rejects.toMatchObject({ code: "activation_state_changed" });
  expect(hits).toBe(5);
  expect(
    (
      await target.query(
        "SELECT instance_id FROM pcl_portability_instance WHERE id='instance'",
      )
    ).rows,
  ).toEqual([{ instance_id: f.targetIdentity.instance }]);
  await rolledBack(f, before);
});
it("source proof clock tick never extends the exact thirty-second window", async () => {
  const f = await fixture();
  await f.service().activate(f.t, f.input);
  const q = JSON.parse(String(f.transport.mock.calls[0][1]?.body));
  let at = Date.now() + 1000;
  const raw = await new NativeTransferProofService(source, {
    env: f.env,
    now: () => new Date(at++),
    reauthorize: async () => {},
  }).issue(f.s, q);
  const p = readTransferProof(raw.originalBase64).payload;
  expect(Date.parse(p.expiresAt) - Date.parse(p.issuedAt)).toBe(30000);
});
it("source clock preceding the durable freeze cannot issue a current transfer proof", async () => {
  const f = await fixture();
  await f.service().activate(f.t, f.input);
  const q = JSON.parse(String(f.transport.mock.calls[0][1]?.body));
  const at = new Date(Date.parse(f.frozen.receipt!.frozenAt) - 1);
  await expect(
    new NativeTransferProofService(source, {
      env: f.env,
      now: () => at,
      reauthorize: async () => {},
    }).issue(f.s, q),
  ).rejects.toMatchObject({ code: "native_transfer_clock_changed" });
});
