import { generateKeyPairSync, randomUUID } from "node:crypto";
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
  PortableOriginSealsService,
  readOriginSeal,
  originSealIssuer,
} from "../src/server/context-layer/portable-origin-seals";
import { activationState } from "../src/server/context-layer/activation-authorization";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import {
  originSealQuerySchema,
  type OriginSealQuery,
} from "../src/shared/portable-origin-seals";
import type { Actor } from "../src/shared/types";
let source: Database,
  target: Database,
  owner: Actor,
  recipient: Actor,
  at: Date;
const root = generateKeyPairSync("ed25519"),
  publicKey = root.publicKey.export({ type: "spki", format: "pem" }).toString(),
  secret = "s".repeat(43),
  origin = "https://seal.example.test";
beforeAll(async () => {
  source = await createTestDatabase();
  target = await createTestDatabase();
  for (const db of [source, target]) {
    await ensureAuthSchema(db);
    await ensureOAuthSchema(db);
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
beforeEach(async () => {
  for (const db of [source, target]) await db.query("DELETE FROM users");
  at = new Date();
  async function account(db: Database) {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'fixture','Synthetic seal',clock_timestamp())",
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
  owner = await account(source);
  recipient = await account(target);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", origin);
});
async function fixture() {
  const memory = new MemoryService(source, { now: () => at }),
    capture = await memory.ingestCapture(owner, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】正文不会进入来源包凭证。",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
  const portable = new PortabilityService(source, { now: () => at }),
    bundle = await portable.export(owner),
    manifest = JSON.parse(new TextDecoder().decode(bundle.files[0].bytes));
  const importer = new PortabilityService(target, { now: () => at }),
    restored = await importer.restore(
      recipient,
      decodePortableZip(encodePortableZip(bundle)),
    );
  const env = {
    CONTEXT_LAYER_PORTABILITY_SIGNERS: JSON.stringify([
      { ownerId: owner.ownerId, keyEnv: "PCL_PORTABILITY_SIGNING_KEY_TEST" },
    ]),
    PCL_PORTABILITY_SIGNING_KEY_TEST: root.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    CONTEXT_LAYER_PORTABILITY_ORIGINS: JSON.stringify([
      {
        connectionId: "synthetic",
        ownerId: recipient.ownerId,
        sourceOwnerId: owner.ownerId,
        sourceInstance: manifest.originInstance,
        sourcePortabilityId: manifest.ownerPortabilityId,
        publicKey,
      },
    ]),
    CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES: JSON.stringify([
      {
        connectionId: "synthetic",
        url: origin + "/api/portability/origin-package-seal",
        tokenEnv: "PCL_PORTABILITY_SEAL_TOKEN_TEST",
      },
    ]),
    PCL_PORTABILITY_SEAL_TOKEN_TEST: secret,
    CONTEXT_LAYER_PORTABILITY_SEAL_ISSUERS: JSON.stringify([
      { ownerId: owner.ownerId, tokenEnv: "PCL_PORTABILITY_SEAL_ISSUER_TEST" },
    ]),
    PCL_PORTABILITY_SEAL_ISSUER_TEST: secret,
  };
  const queries: OriginSealQuery[] = [];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    const q = originSealQuerySchema.parse(JSON.parse(String(init?.body)));
    queries.push(q);
    expect(init?.redirect).toBe("error");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${secret}`,
    );
    return Response.json(
      await new PortableOriginSealsService(source, {
        env,
        now: () => at,
        reauthorize: async () => {},
      }).issue(owner, q, init?.signal ?? undefined),
    );
  });
  const command = {
    writeEpoch: 1,
    connectionId: "synthetic",
    restoreRunId: restored.runId,
    idempotencyKey: randomUUID(),
  };
  const service = (
    reauthorize: (tx: Database) => Promise<void> = async () => {},
    db = target,
  ) =>
    new PortableOriginSealsService(db, {
      env,
      now: () => at,
      fetch: transport,
      reauthorize,
    });
  const query = (): OriginSealQuery => ({
    challenge: Buffer.alloc(32, 1).toString("base64url"),
    targetOwnerId: recipient.ownerId,
    targetDatasetId: "default",
    targetWriteEpoch: 1,
    restoreRunId: restored.runId,
    sourceOwnerId: owner.ownerId,
    sourceInstance: manifest.originInstance,
    sourcePortabilityId: manifest.ownerPortabilityId,
    packageId: manifest.packageId,
    digest: "",
  });
  // The trusted restored SQL tuple supplies the digest, never caller text.
  const tuple = (
    await target.query<{ digest: string }>(
      "SELECT digest FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
      [recipient.ownerId, restored.runId],
    )
  ).rows[0];
  return {
    memory,
    capture,
    portable,
    bundle,
    manifest,
    importer,
    restored,
    env,
    transport,
    queries,
    command,
    service,
    query: () => ({ ...query(), digest: tuple.digest }),
  };
}
it("actual two-database ZIP source registration persists public proofs and only source-package qualification", async () => {
  const f = await fixture();
  expect(f.restored.status).toBe("lifecycle_pending");
  const r = await f.service().register(recipient, f.command);
  expect(r).toMatchObject({
    purpose: "source_package_current_only",
    qualificationRegistered: true,
    permission: "none",
    canApply: false,
    currentTrust: "pending",
    activationAvailable: false,
  });
  expect(f.queries).toHaveLength(2);
  expect(f.queries[0].challenge).not.toBe(f.queries[1].challenge);
  const s = await f
    .service()
    .status(recipient, { writeEpoch: 1, restoreRunId: f.restored.runId });
  expect(s.sourcePackageCurrent).toBe(true);
  expect((await f.importer.inspect(recipient, f.restored.runId)).status).toBe(
    "lifecycle_pending",
  );
  const saved = (
    await target.query<{ data: unknown }>(
      "SELECT data FROM pcl_portability_origin_seals WHERE owner_id=$1",
      [recipient.ownerId],
    )
  ).rows[0].data;
  expect(JSON.stringify(saved)).not.toContain("正文");
  expect(JSON.stringify(saved)).not.toContain(secret);
  expect(JSON.stringify(saved)).not.toContain("PRIVATE KEY");
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_dataset_admissions WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
it("same original command and independent history never request or renew roots", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  f.transport.mockClear();
  at = new Date(at.getTime() + 31000);
  expect(await f.service().register(recipient, f.command)).toMatchObject({
    status: "history_found",
    currentTrust: "pending",
  });
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_found",
    canApply: false,
  });
  expect(f.transport).not.toHaveBeenCalled();
  expect(
    (
      await f
        .service()
        .status(recipient, { writeEpoch: 1, restoreRunId: f.restored.runId })
    ).sourcePackageCurrent,
  ).toBe(false);
});
it("reserved network-unknown command is preserved and cannot restart either challenge", async () => {
  const f = await fixture();
  f.transport.mockRejectedValueOnce(Error("network"));
  await expect(f.service().register(recipient, f.command)).rejects.toThrow(
    "network",
  );
  f.transport.mockClear();
  expect(await f.service().register(recipient, f.command)).toMatchObject({
    status: "history_reserved",
    requestStillMayBeInFlight: true,
  });
  expect(f.transport).not.toHaveBeenCalled();
  expect(
    await f
      .service()
      .history(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
});
it.each(["owner", "instance", "portability", "package", "digest"])(
  "source rejects wrong exact query %s",
  async (field) => {
    const f = await fixture(),
      q = f.query();
    const key = {
      owner: "sourceOwnerId",
      instance: "sourceInstance",
      portability: "sourcePortabilityId",
      package: "packageId",
      digest: "digest",
    }[field]!;
    await expect(
      new PortableOriginSealsService(source, {
        env: f.env,
        now: () => at,
        reauthorize: async () => {},
      }).issue(owner, {
        ...q,
        [key]: field === "digest" ? "a".repeat(64) : randomUUID(),
      }),
    ).rejects.toBeDefined();
  },
);
it.each(["revoked", "deleted", "changed-truth", "expired"])(
  "source %s cannot issue a fresh positive seal",
  async (fault) => {
    const f = await fixture();
    if (fault === "revoked")
      await source.query(
        "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "deleted")
      await source.query("DELETE FROM pcl_export_receipts WHERE owner_id=$1", [
        owner.ownerId,
      ]);
    if (fault === "expired") at = new Date(at.getTime() + 86400001);
    if (fault === "changed-truth")
      await f.memory.ingestCapture(owner, {
        scope: "work",
        streamId: randomUUID(),
        sequence: 0,
        text: "【合成】新约束。",
        speaker: "user",
        occurredAt: null,
        idempotencyKey: randomUUID(),
      });
    await expect(
      f.service().register(recipient, f.command),
    ).rejects.toBeDefined();
    expect(
      (
        await target.query(
          "SELECT data->>'policyVersion' AS policy FROM pcl_portability_origin_seals WHERE owner_id=$1",
          [recipient.ownerId],
        )
      ).rows.every(
        (r) => r.policy !== "portable-origin-package-qualification-1",
      ),
    ).toBe(true);
  },
);
it("current status rechecks real restored content and exact negative control rather than trusting receipt", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  await target.query(
    "UPDATE pcl_captures SET data=jsonb_set(data,'{text}',to_jsonb('【合成】底层改写'::text)) WHERE owner_id=$1 AND dataset_id=$2 RETURNING id",
    [recipient.ownerId, `restore:${f.restored.runId}`],
  );
  expect(
    (
      await f
        .service()
        .status(recipient, { writeEpoch: 1, restoreRunId: f.restored.runId })
    ).sourcePackageCurrent,
  ).toBe(false);
});
it.each(["key", "url", "token", "epoch", "control"])(
  "current qualification exits on %s change without old-proof renewal",
  async (fault) => {
    const f = await fixture();
    await f.service().register(recipient, f.command);
    if (fault === "key") {
      const c = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_ORIGINS);
      c[0].publicKey = generateKeyPairSync("ed25519")
        .publicKey.export({ type: "spki", format: "pem" })
        .toString();
      f.env.CONTEXT_LAYER_PORTABILITY_ORIGINS = JSON.stringify(c);
    }
    if (fault === "url") {
      const c = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES);
      c[0].url =
        "https://different.example.test/api/portability/origin-package-seal";
      f.env.CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES = JSON.stringify(c);
    }
    if (fault === "token")
      f.env.PCL_PORTABILITY_SEAL_TOKEN_TEST = "r".repeat(43);
    if (fault === "epoch")
      await target.query(
        "UPDATE pcl_owner_routes SET write_epoch=2 WHERE owner_id=$1",
        [recipient.ownerId],
      );
    if (fault === "control")
      await target.query(
        "UPDATE pcl_portability_origin_controls SET data=jsonb_set(data,'{observedAt}',to_jsonb('2099-01-01T00:00:00.000Z'::text)) WHERE owner_id=$1",
        [recipient.ownerId],
      );
    const status = f.service().status(recipient, {
      writeEpoch: fault === "epoch" ? 2 : 1,
      restoreRunId: f.restored.runId,
    });
    expect((await status).sourcePackageCurrent).toBe(false);
  },
);
it("machine source endpoint binds a verified account and its token grants no ordinary owner session", async () => {
  const f = await fixture();
  for (const [key, value] of Object.entries(f.env)) vi.stubEnv(key, value);
  const headers = {
    Origin: origin,
    Authorization: `Bearer ${secret}`,
    "Content-Type": "application/json",
  };
  const r = await handleApi(
    new Request(origin + "/api/portability/origin-package-seal", {
      method: "POST",
      headers,
      body: JSON.stringify(f.query()),
    }),
    "/portability/origin-package-seal",
    source,
  );
  expect(r.status).toBe(200);
  expect(readOriginSeal((await r.json()).originalBase64).payload.query).toEqual(
    f.query(),
  );
  expect(
    (
      await handleApi(
        new Request(origin + "/api/workspace/status", {
          headers: { Authorization: `Bearer ${secret}` },
        }),
        "/workspace/status",
        source,
      )
    ).status,
  ).toBe(401);
  await source.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
    owner.ownerId,
  ]);
  expect(
    (
      await handleApi(
        new Request(origin + "/api/portability/origin-package-seal", {
          method: "POST",
          headers,
          body: JSON.stringify(f.query()),
        }),
        "/portability/origin-package-seal",
        source,
      )
    ).status,
  ).toBe(401);
});
it("issuer credentials are strict, isolated and never taken from JSON or cookies", async () => {
  const f = await fixture();
  expect(
    originSealIssuer(
      new Request(origin, { headers: { Authorization: `Bearer ${secret}` } }),
      f.env,
    ),
  ).toBe(owner.ownerId);
  expect(() =>
    originSealIssuer(
      new Request(origin, { headers: { Cookie: `token=${secret}` } }),
      f.env,
    ),
  ).toThrow();
  expect(() =>
    originSealIssuer(
      new Request(origin, {
        headers: { Authorization: "Bearer " + "x".repeat(43) },
      }),
      f.env,
    ),
  ).toThrow();
});
function watched(
  db: Database,
  after: (tx: Database, sql: string) => Promise<void>,
): Database {
  return new Proxy(db, {
    get(target, p) {
      if (p === "query")
        return async <T>(sql: string, params?: unknown[]) => {
          const r = await target.query<T>(sql, params);
          await after(target, sql);
          return r;
        };
      if (p === "transaction")
        return async <T>(fn: (tx: Database) => Promise<T>) =>
          target.transaction((tx) => fn(watched(tx, after)));
      const v = Reflect.get(target, p);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
async function targetHttp(
  f: Awaited<ReturnType<typeof fixture>>,
  path: string,
  input: unknown,
  db = target,
  signal?: AbortSignal,
) {
  for (const [key, value] of Object.entries(f.env)) vi.stubEnv(key, value);
  vi.stubGlobal("fetch", f.transport);
  const cookie = sessionCookie(
    await createSession(target, recipient.ownerId),
  ).split(";")[0];
  return handleApi(
    new Request(origin + "/api/v2/portability/" + path, {
      method: "POST",
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      signal,
    }),
    "/v2/portability/" + path,
    db,
  );
}
it("verified owner HTTP registers actual two independent source proofs and status remains non-active", async () => {
  const f = await fixture();
  const r = await targetHttp(f, "register-origin-package-seal", f.command);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    qualificationRegistered: true,
    activationAvailable: false,
  });
  const s = await targetHttp(f, "origin-package-seal-status", {
    writeEpoch: 1,
    restoreRunId: f.restored.runId,
  });
  expect(s.status).toBe(200);
  expect(await s.json()).toMatchObject({
    sourcePackageCurrent: true,
    currentTrust: "pending",
  });
  const h = await targetHttp(f, "origin-package-seal-history", f.command);
  expect(h.status).toBe(200);
  expect(await h.json()).toMatchObject({
    status: "history_found",
    canApply: false,
  });
});
it.each([
  "session",
  "verification",
  "natural-expiry",
  "cancel",
  "route",
  "microsecond",
  "own-row",
  "control-after-write",
  "config-after-write",
])(
  "final qualification write %s rolls back to reserved while authenticated negative observations remain",
  async (fault) => {
    const f = await fixture(),
      abort = new AbortController();
    let fired = false,
      before = "";
    const wrapped = watched(target, async (tx, sql) => {
      if (
        fired ||
        !sql.startsWith("UPDATE pcl_portability_origin_seals SET data=")
      )
        return;
      fired = true;
      if (fault === "session")
        await tx.query("DELETE FROM sessions WHERE user_id=$1", [
          recipient.ownerId,
        ]);
      if (fault === "verification")
        await tx.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
          recipient.ownerId,
        ]);
      if (fault === "natural-expiry") {
        expect(
          (
            await tx.query(
              "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS initially_valid",
              [recipient.ownerId],
            )
          ).rows,
        ).toEqual([{ initially_valid: true }]);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(
          (
            await tx.query(
              "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
              [recipient.ownerId],
            )
          ).rows,
        ).toEqual([{ transaction_valid: true, actually_valid: false }]);
      }
      if (fault === "cancel") abort.abort();
      if (fault === "route")
        await tx.query(
          "UPDATE pcl_owner_routes SET write_epoch=2 WHERE owner_id=$1",
          [recipient.ownerId],
        );
      if (fault === "microsecond")
        await tx.query(
          "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1",
          [recipient.ownerId],
        );
      if (fault === "control-after-write")
        await tx.query(
          "UPDATE pcl_portability_origin_controls SET data=jsonb_set(data,'{observedAt}',to_jsonb('2099-01-01T00:00:00.000Z'::text)) WHERE owner_id=$1",
          [recipient.ownerId],
        );
      if (fault === "config-after-write")
        vi.stubEnv("PCL_PORTABILITY_SEAL_TOKEN_TEST", "r".repeat(43));
      if (fault === "own-row")
        await tx.query(
          "UPDATE pcl_portability_origin_seals SET data=jsonb_set(data,'{validUntil}',to_jsonb('2099-01-01T00:00:00.000Z'::text)) WHERE owner_id=$1",
          [recipient.ownerId],
        );
    });
    const r = await targetHttp(
      f,
      "register-origin-package-seal",
      f.command,
      wrapped,
      abort.signal,
    );
    expect(fired).toBe(true);
    expect(r.status).not.toBe(200);
    if (["session", "natural-expiry"].includes(fault))
      expect(r.status).toBe(401);
    if (fault === "verification") expect(r.status).toBe(403);
    const rows = (
      await target.query<{ data: { policyVersion: string } }>(
        "SELECT data FROM pcl_portability_origin_seals WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].data.policyVersion).toBe(
      "portable-origin-package-reservation-1",
    );
    expect(
      (
        await target.query(
          "SELECT * FROM pcl_portability_origin_commands WHERE owner_id=$1",
          [recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(2);
    before = await activationState(target, recipient.ownerId);
    expect(before).toMatch(/^[a-f0-9]{64}$/);
    expect(
      (
        await target.query(
          "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [recipient.ownerId],
        )
      ).rows[0].write_epoch,
    ).toBe(1);
  },
);
it("second authenticated ledger advance is retained even when pair equality rejects qualification", async () => {
  const f = await fixture(),
    send = f.transport.getMockImplementation()!;
  let n = 0;
  f.transport.mockImplementation(async (url, init) => {
    if (++n === 2) await f.portable.export(owner);
    return send(url, init);
  });
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toMatchObject({ code: "portable_seal_round_changed" });
  const head = (
    await source.query(
      "SELECT revision FROM pcl_portability_seal_heads WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0].revision;
  expect(
    (
      await target.query(
        "SELECT revision FROM pcl_portability_origin_controls WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows[0].revision,
  ).toBe(head);
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_reserved",
  });
});
it("replacement root is sticky quarantined under the original stable negative namespace", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  const replacement = generateKeyPairSync("ed25519"),
    entries = JSON.parse(f.env.CONTEXT_LAYER_PORTABILITY_ORIGINS);
  entries[0].publicKey = replacement.publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  f.env.CONTEXT_LAYER_PORTABILITY_ORIGINS = JSON.stringify(entries);
  f.env.PCL_PORTABILITY_SIGNING_KEY_TEST = replacement.privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  await expect(
    f
      .service()
      .register(recipient, { ...f.command, idempotencyKey: randomUUID() }),
  ).rejects.toBeDefined();
  expect(
    (
      await target.query(
        "SELECT status FROM pcl_portability_origin_controls WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows,
  ).toEqual([{ status: "quarantined" }]);
  expect(
    (
      await f
        .service()
        .status(recipient, { writeEpoch: 1, restoreRunId: f.restored.runId })
    ).sourcePackageCurrent,
  ).toBe(false);
});
it.each([
  "query-replay",
  "wrong-key",
  "noncanonical",
  "oversize",
  "redirect",
  "server-error",
])("provider %s cannot install a qualification", async (fault) => {
  const f = await fixture(),
    send = f.transport.getMockImplementation()!;
  let first: unknown;
  f.transport.mockImplementation(async (url, init) => {
    if (fault === "oversize") return new Response("x".repeat(393217));
    if (fault === "redirect") return new Response(null, { status: 302 });
    if (fault === "server-error") return new Response(null, { status: 503 });
    if (fault === "wrong-key")
      f.env.PCL_PORTABILITY_SIGNING_KEY_TEST = generateKeyPairSync("ed25519")
        .privateKey.export({ type: "pkcs8", format: "pem" })
        .toString();
    const r = await send(url, init),
      v = await r.json();
    if (fault === "query-replay") {
      if (!first) first = v;
      return Response.json(first);
    }
    if (fault === "noncanonical") {
      const parsed = JSON.parse(
        Buffer.from(v.originalBase64, "base64").toString(),
      );
      v.originalBase64 = Buffer.from(JSON.stringify(parsed, null, 2)).toString(
        "base64",
      );
    }
    return Response.json(v);
  });
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toBeDefined();
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_reserved",
  });
});
it("cancellation rejects a stalled custom response body and cancels its reader", async () => {
  const f = await fixture(),
    abort = new AbortController(),
    cancel = vi.fn();
  f.transport.mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start() {
            setTimeout(() => abort.abort(), 20);
          },
          cancel,
        }),
      ),
  );
  await expect(
    f.service().register(recipient, f.command, abort.signal),
  ).rejects.toBeDefined();
  expect(cancel).toHaveBeenCalled();
});
it("missing config, stale epoch, bearer actor or absent restoration causes zero network", async () => {
  const f = await fixture();
  await expect(
    f.service().register({ ...recipient, clientId: randomUUID() }, f.command),
  ).rejects.toBeDefined();
  await expect(
    f.service().register(recipient, { ...f.command, writeEpoch: 2 }),
  ).rejects.toBeDefined();
  await expect(
    f
      .service()
      .register(recipient, { ...f.command, restoreRunId: randomUUID() }),
  ).rejects.toBeDefined();
  delete (f.env as Record<string, unknown>)
    .CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES;
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toBeDefined();
  expect(f.transport).not.toHaveBeenCalled();
});
it("ordinary restoration inspection consumes current origin qualification but keeps lifecycle_pending", async () => {
  const f = await fixture();
  expect(
    (await targetHttp(f, "register-origin-package-seal", f.command)).status,
  ).toBe(200);
  const cookie = sessionCookie(
      await createSession(target, recipient.ownerId),
    ).split(";")[0],
    path = "/v2/portability/restores/" + f.restored.runId;
  const r = await handleApi(
    new Request(origin + "/api" + path, { headers: { Cookie: cookie } }),
    path,
    target,
  );
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    status: "lifecycle_pending",
    active: false,
    sourcePackageQualification: {
      sourcePackageCurrent: true,
      activationAvailable: false,
    },
  });
});
it("four same commands reserve once and perform exactly two independent requests", async () => {
  const f = await fixture(),
    results = await Promise.all(
      Array.from({ length: 4 }, () =>
        f.service().register(recipient, f.command),
      ),
    );
  expect(
    results.filter(
      (x) => "qualificationRegistered" in x && x.qualificationRegistered,
    ),
  ).toHaveLength(1);
  expect(f.transport).toHaveBeenCalledTimes(2);
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_portability_origin_seals WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
});
it("same idempotency key with another complete command rejects before network", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  f.transport.mockClear();
  await expect(
    f
      .service()
      .register(recipient, { ...f.command, restoreRunId: randomUUID() }),
  ).rejects.toMatchObject({ code: "portable_seal_command_conflict" });
  expect(f.transport).not.toHaveBeenCalled();
});
it.each(["same-owner-row", "URL", "unrelated-control"])(
  "network stage %s change cannot be hidden by allowed negative observations",
  async (fault) => {
    const f = await fixture(),
      send = f.transport.getMockImplementation()!;
    let n = 0;
    f.transport.mockImplementation(async (url, init) => {
      const r = await send(url, init);
      if (++n === 2) {
        if (fault === "same-owner-row")
          expect(
            (
              await target.query(
                "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING updated_at",
                [recipient.ownerId],
              )
            ).rows,
          ).toHaveLength(1);
        if (fault === "URL") {
          const entries = JSON.parse(
            f.env.CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES,
          );
          entries[0].url =
            "https://changed.example.test/api/portability/origin-package-seal";
          f.env.CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES =
            JSON.stringify(entries);
        }
        if (fault === "unrelated-control")
          await target.query(
            "INSERT INTO pcl_portability_origin_controls(owner_id,source_instance,source_portability_id,anchor_hash,revision,content_hash,status,data) VALUES($1,$2,$3,'synthetic',1,'synthetic','quarantined','{}')",
            [recipient.ownerId, randomUUID(), randomUUID()],
          );
      }
      return r;
    });
    await expect(
      f.service().register(recipient, f.command),
    ).rejects.toBeDefined();
    expect(await f.service().history(recipient, f.command)).toMatchObject({
      status: "history_reserved",
    });
  },
);
it("post-read current status mutation is rejected with exact SQL rollback", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  const before = await activationState(target, recipient.ownerId);
  let n = 0;
  const service = f.service(async (tx) => {
    if (++n === 3)
      expect(
        (
          await tx.query(
            "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING updated_at",
            [recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(1);
  });
  await expect(
    service.status(recipient, {
      writeEpoch: 1,
      restoreRunId: f.restored.runId,
    }),
  ).rejects.toBeDefined();
  expect(await activationState(target, recipient.ownerId)).toBe(before);
});
it("capacity is a complete 128-row history bound, including unresolved reservations", async () => {
  const f = await fixture();
  await target.query(
    "INSERT INTO pcl_portability_origin_seals(owner_id,command_key,input_hash,restore_run_id,data) SELECT $1,n::text,'synthetic',$2,'{}' FROM generate_series(1,128) n",
    [recipient.ownerId, f.restored.runId],
  );
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toMatchObject({ code: "portable_seal_capacity" });
  expect(f.transport).not.toHaveBeenCalled();
  expect(
    (
      await target.query(
        "SELECT COUNT(*)::int AS count FROM pcl_portability_origin_seals WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows[0].count,
  ).toBe(128);
});
it("expiry has no automatic renewal and missing current binding never becomes activity trust", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  f.transport.mockClear();
  const stored = (
    await target.query<{ data: { validUntil: string } }>(
      "SELECT data FROM pcl_portability_origin_seals WHERE owner_id=$1",
      [recipient.ownerId],
    )
  ).rows[0].data;
  at = new Date(stored.validUntil);
  expect(
    (
      await f
        .service()
        .status(recipient, { writeEpoch: 1, restoreRunId: f.restored.runId })
    ).sourcePackageCurrent,
  ).toBe(false);
  expect(f.transport).not.toHaveBeenCalled();
});
it("source qualification is not exported or installed through an ordinary ZIP and cancellation exits it", async () => {
  const f = await fixture();
  await f.service().register(recipient, f.command);
  const exported = decodePortableZip(
    encodePortableZip(await f.importer.export(recipient)),
  );
  expect(
    exported.files.some((file) =>
      new TextDecoder()
        .decode(file.bytes)
        .includes("pcl_portability_origin_seals"),
    ),
  ).toBe(false);
  await f.importer.cancel(recipient, f.restored.runId);
  expect(
    (
      await f
        .service()
        .status(recipient, { writeEpoch: 1, restoreRunId: f.restored.runId })
    ).sourcePackageCurrent,
  ).toBe(false);
  expect(await f.service().history(recipient, f.command)).toMatchObject({
    status: "history_found",
    currentTrust: "pending",
  });
});
it("known shared negative history capacity refuses before any source request", async () => {
  const f = await fixture();
  await target.query(
    "INSERT INTO pcl_portability_origin_commands(owner_id,command_key,command_hash,receipt) SELECT $1,n::text,'synthetic','{}' FROM generate_series(1,127) n",
    [recipient.ownerId],
  );
  await expect(
    f.service().register(recipient, f.command),
  ).rejects.toMatchObject({ code: "portable_seal_capacity" });
  expect(f.transport).not.toHaveBeenCalled();
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_portability_origin_seals WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows,
  ).toHaveLength(0);
});
it("source signing final callback changes are refused and rolled back", async () => {
  const f = await fixture(),
    before = await activationState(source, owner.ownerId);
  let n = 0;
  await expect(
    new PortableOriginSealsService(source, {
      env: f.env,
      now: () => at,
      reauthorize: async (tx) => {
        if (++n === 6)
          expect(
            (
              await tx.query(
                "UPDATE pcl_owner_routes SET updated_at=updated_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING updated_at",
                [owner.ownerId],
              )
            ).rows,
          ).toHaveLength(1);
      },
    }).issue(owner, f.query()),
  ).rejects.toBeDefined();
  expect(n).toBe(6);
  expect(await activationState(source, owner.ownerId)).toBe(before);
});
it("complete programmatic target HTTP to dedicated source HTTP chain verifies two fresh challenges", async () => {
  const f = await fixture();
  f.transport.mockImplementation(async (url, init) =>
    handleApi(
      new Request(String(url), init),
      "/portability/origin-package-seal",
      source,
    ),
  );
  const r = await targetHttp(f, "register-origin-package-seal", f.command);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    qualificationRegistered: true,
    activationAvailable: false,
    currentTrust: "pending",
  });
  expect(f.transport).toHaveBeenCalledTimes(2);
  const status = await targetHttp(f, "origin-package-seal-status", {
    writeEpoch: 1,
    restoreRunId: f.restored.runId,
  });
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({
    sourcePackageCurrent: true,
    canApply: false,
  });
});
