import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import type { Actor } from "../src/shared/types";
import { MemoryService } from "../src/server/context-layer/memory";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  PortableOriginRevocationsService,
  readOriginRevocations,
  originRevocationSigningBytes,
} from "../src/server/context-layer/portable-origin-revocations";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import { hash } from "../src/server/context-layer/common";
import {
  createSession,
  sessionCookie,
  ensureAuthSchema,
} from "../src/server/auth";
import { handleApi } from "../src/server/http";
import type {
  OriginRevocationsPayload,
  ReceiveOriginRevocations,
} from "../src/shared/portable-origin-revocations";
let source: Database,
  target: Database,
  owner: Actor,
  recipient: Actor,
  other: Actor,
  at: Date;
const now = () => at;
const root = generateKeyPairSync("ed25519"),
  publicKey = root.publicKey.export({ type: "spki", format: "pem" }).toString();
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
const signed = (p: OriginRevocationsPayload, key = root) =>
  Buffer.from(
    JSON.stringify(
      canonical({
        payload: p,
        signature: sign(
          null,
          originRevocationSigningBytes(p),
          key.privateKey,
        ).toString("base64url"),
      }),
    ),
  ).toString("base64");
async function account(db: Database) {
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic-password','Synthetic',now())",
    [id, `${id}@example.test`],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl') ON CONFLICT(owner_id) DO UPDATE SET backend='pcl'",
    [id],
  );
  return {
    ownerId: id,
    scopes: ["all"],
    operations: ["manage", "read"],
  } as Actor;
}
beforeAll(async () => {
  source = await createTestDatabase();
  target = await createTestDatabase();
  await ensureAuthSchema(source);
  await ensureAuthSchema(target);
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
  await source.query("DELETE FROM users");
  await target.query("DELETE FROM users");
  owner = await account(source);
  recipient = await account(target);
  other = await account(target);
  at = new Date();
});
async function fixture() {
  const memory = new MemoryService(source, { now }),
    capture = await memory.ingestCapture(owner, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】私有正文不进入来源撤销清单。",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
  const portable = new PortabilityService(source, { now }),
    bundle = await portable.export(owner),
    importer = new PortabilityService(target, { now }),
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
    },
    producer = new PortableOriginRevocationsService(source, {
      now,
      env,
      reauthorize: async () => {},
    }),
    first = await producer.issue(owner, { writeEpoch: 1 }),
    payload = readOriginRevocations(first.originalBase64).payload,
    targetEnv = {
      CONTEXT_LAYER_PORTABILITY_ORIGINS: JSON.stringify([
        {
          connectionId: "synthetic-source",
          ownerId: recipient.ownerId,
          sourceOwnerId: owner.ownerId,
          sourceInstance: payload.sourceInstance,
          sourcePortabilityId: payload.sourcePortabilityId,
          publicKey,
        },
      ]),
    };
  const receiver = (
    reauthorize: (tx: Database) => Promise<void> = async () => {},
  ) =>
    new PortableOriginRevocationsService(target, {
      now,
      env: targetEnv,
      reauthorize,
    });
  const command = (
    originalBase64 = first.originalBase64,
  ): ReceiveOriginRevocations => ({
    writeEpoch: 1,
    connectionId: "synthetic-source",
    originalBase64,
    idempotencyKey: randomUUID(),
  });
  return {
    memory,
    capture,
    portable,
    bundle,
    importer,
    restored,
    producer,
    first,
    payload,
    env,
    targetEnv,
    receiver,
    command,
  };
}
async function rows(db = target) {
  const output: Record<string, unknown> = {};
  for (const table of [
    "pcl_portability_origin_controls",
    "pcl_portability_origin_commands",
    "pcl_restore_runs",
    "pcl_datasets",
    "pcl_owner_routes",
  ]) {
    output[table] = (
      await db.query(`SELECT to_jsonb(r) AS row FROM ${table} r ORDER BY 1`)
    ).rows;
  }
  return output;
}
describe("portable origin revocations", () => {
  it("issues from actual export ledger and consumes deletion into real cross-instance byte ZIP restoration rejection", async () => {
    const f = await fixture();
    expect(f.restored.status).toBe("lifecycle_pending");
    expect(f.payload.revokedPackages).toEqual([]);
    expect(JSON.stringify(f.first)).not.toContain("私有正文");
    expect(await f.receiver().receive(recipient, f.command())).toMatchObject({
      status: "received",
      currentTrust: "pending",
      activationAvailable: false,
      rejectedRestorations: 0,
    });
    expect((await f.importer.inspect(recipient, f.restored.runId)).status).toBe(
      "lifecycle_pending",
    );
    const otherRun = await f.importer.restore(other, f.bundle);
    await f.memory.deleteCapture(owner, f.capture.entityId, randomUUID());
    const revoked = await f.producer.issue(owner, { writeEpoch: 1 }),
      p = readOriginRevocations(revoked.originalBase64).payload;
    expect(p.revision).toBeGreaterThan(f.payload.revision);
    expect(p.revokedPackages).toHaveLength(1);
    const c = f.command(revoked.originalBase64),
      result = await f.receiver().receive(recipient, c);
    expect(result).toMatchObject({
      status: "received",
      rejectedRestorations: 1,
      commandHash: hash(c),
      currentTrust: "pending",
      activationAvailable: false,
    });
    expect((await f.importer.inspect(recipient, f.restored.runId)).status).toBe(
      "rejected",
    );
    expect((await f.importer.inspect(other, otherRun.runId)).status).toBe(
      "lifecycle_pending",
    );
    await expect(f.importer.restore(recipient, f.bundle)).rejects.toMatchObject(
      { code: "portable_origin_revoked" },
    );
    const r = (
      await target.query(
        "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
        [recipient.ownerId, f.restored.runId],
      )
    ).rows[0];
    expect(
      (
        await target.query(
          "SELECT 1 FROM pcl_datasets WHERE owner_id=$1 AND id=$2",
          [recipient.ownerId, r.dataset_id],
        )
      ).rows,
    ).toHaveLength(0);
    at = new Date(at.getTime() + 86400000);
    const before = await rows();
    expect(await f.receiver().receive(recipient, c)).toMatchObject({
      status: "history_found",
      commandHash: hash(c),
    });
    expect(await rows()).toEqual(before);
    expect(await f.receiver().history(recipient, c)).toMatchObject({
      status: "history_found",
      currentTrust: "pending",
    });
  });
  it("an explicit configured binding is required and unknown history never receives or writes", async () => {
    const f = await fixture(),
      c = f.command(),
      before = await rows();
    expect(await f.receiver().history(recipient, c)).toMatchObject({
      status: "history_not_found",
      requestStillMayBeInFlight: true,
    });
    expect(await rows()).toEqual(before);
    await expect(
      new PortableOriginRevocationsService(target, {
        now,
        env: {},
        reauthorize: async () => {},
      }).receive(recipient, c),
    ).rejects.toMatchObject({ code: "portable_origin_configuration" });
    await expect(f.receiver().receive(other, c)).rejects.toMatchObject({
      code: "portable_origin_configuration",
    });
    expect(await rows()).toEqual(before);
  });
  it.each([
    "sourceOwner",
    "sourceInstance",
    "sourcePortability",
    "badSignature",
    "expired",
    "future",
    "window",
    "extra",
    "nonCanonical",
    "UTF8",
    "BOM",
    "duplicatePackage",
  ])("rejects %s without side effects", async (fault) => {
    const f = await fixture(),
      p = structuredClone(f.payload);
    if (fault === "sourceOwner") p.sourceOwnerId = randomUUID();
    if (fault === "sourceInstance") p.sourceInstance = randomUUID();
    if (fault === "sourcePortability") p.sourcePortabilityId = randomUUID();
    if (fault === "expired")
      p.expiresAt = new Date(at.getTime() - 1).toISOString();
    if (fault === "future")
      p.issuedAt = new Date(at.getTime() + 1).toISOString();
    if (fault === "window")
      p.expiresAt = new Date(at.getTime() + 30001).toISOString();
    if (fault === "duplicatePackage")
      p.revokedPackages = [{ packageId: randomUUID(), digest: "a".repeat(64) }];
    if (fault === "duplicatePackage")
      p.revokedPackages.push({ ...p.revokedPackages[0] });
    let raw = signed(p);
    if (fault === "badSignature")
      raw = signed(p, generateKeyPairSync("ed25519"));
    if (fault === "nonCanonical")
      raw = Buffer.from(" " + Buffer.from(raw, "base64").toString()).toString(
        "base64",
      );
    if (fault === "BOM")
      raw = Buffer.concat([
        Buffer.from([239, 187, 191]),
        Buffer.from(raw, "base64"),
      ]).toString("base64");
    if (fault === "UTF8") raw = Buffer.from([255]).toString("base64");
    const c = f.command(raw),
      before = await rows();
    await expect(
      f
        .receiver()
        .receive(
          recipient,
          fault === "extra" ? { ...c, permission: "manage" } : c,
        ),
    ).rejects.toThrow();
    expect(await rows()).toEqual(before);
  });
  it("negative packages survive a higher empty signed ledger and cannot be washed by new keys", async () => {
    const f = await fixture();
    await f.memory.deleteCapture(owner, f.capture.entityId, randomUUID());
    const raw = (await f.producer.issue(owner, { writeEpoch: 1 }))
        .originalBase64,
      p = readOriginRevocations(raw).payload;
    await f.receiver().receive(recipient, f.command(raw));
    p.revision++;
    p.revokedPackages = [];
    at = new Date(at.getTime() + 1);
    p.issuedAt = at.toISOString();
    p.expiresAt = new Date(at.getTime() + 30000).toISOString();
    await f.receiver().receive(recipient, f.command(signed(p)));
    await expect(f.importer.restore(recipient, f.bundle)).rejects.toMatchObject(
      { code: "portable_origin_revoked" },
    );
    expect(
      (
        await target.query<{ data: { revokedPackages: unknown[] } }>(
          "SELECT data FROM pcl_portability_origin_controls WHERE owner_id=$1",
          [recipient.ownerId],
        )
      ).rows[0].data.revokedPackages,
    ).toHaveLength(1);
  });
  it("same revision contradictions quarantine all pending copies and higher valid echoes remain quarantined", async () => {
    const f = await fixture();
    await f.receiver().receive(recipient, f.command());
    const p = structuredClone(f.payload);
    p.revokedPackages = [{ packageId: randomUUID(), digest: "a".repeat(64) }];
    expect(
      await f.receiver().receive(recipient, f.command(signed(p))),
    ).toMatchObject({ status: "quarantined", rejectedRestorations: 1 });
    p.revision++;
    p.revokedPackages = [];
    expect(
      await f.receiver().receive(recipient, f.command(signed(p))),
    ).toMatchObject({ status: "quarantined" });
    await expect(f.importer.restore(recipient, f.bundle)).rejects.toMatchObject(
      { code: "portable_origin_revoked" },
    );
  });
  it("rejects lower revisions and exact-key conflicts without resetting the floor", async () => {
    const f = await fixture(),
      p = structuredClone(f.payload);
    p.revision += 2;
    const c = f.command(signed(p));
    await f.receiver().receive(recipient, c);
    const before = await rows();
    await expect(
      f.receiver().receive(recipient, f.command()),
    ).rejects.toMatchObject({ code: "portable_origin_stale" });
    await expect(
      f
        .receiver()
        .history(recipient, { ...c, originalBase64: f.first.originalBase64 }),
    ).rejects.toMatchObject({ code: "portable_origin_command_conflict" });
    expect(await rows()).toEqual(before);
  });
  it.each(["session", "cancel", "expiry", "clock", "control", "run", "route"])(
    "rolls back final %s failures with control, commands and real isolated deletion",
    async (fault) => {
      const f = await fixture();
      await f.memory.deleteCapture(owner, f.capture.entityId, randomUUID());
      const c = f.command(
          (await f.producer.issue(owner, { writeEpoch: 1 })).originalBase64,
        ),
        before = await rows(),
        abort = new AbortController();
      let count = 0,
        fired = false;
      const service = f.receiver(async (tx) => {
        if (++count !== 3) return;
        fired = true;
        if (fault === "session") throw Error("session removed");
        if (fault === "cancel") abort.abort();
        if (fault === "expiry") at = new Date(at.getTime() + 10000);
        if (fault === "clock") at = new Date(at.getTime() - 1);
        if (fault === "control")
          expect(
            (
              await tx.query(
                "UPDATE pcl_portability_origin_controls SET revision=revision+1 WHERE owner_id=$1 RETURNING revision",
                [recipient.ownerId],
              )
            ).rows,
          ).toHaveLength(1);
        if (fault === "run")
          expect(
            (
              await tx.query(
                "UPDATE pcl_restore_runs SET status='lifecycle_pending' WHERE owner_id=$1 AND id=$2 RETURNING id",
                [recipient.ownerId, f.restored.runId],
              )
            ).rows,
          ).toHaveLength(1);
        if (fault === "route")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [recipient.ownerId],
          );
      });
      await expect(
        service.receive(recipient, c, abort.signal),
      ).rejects.toThrow();
      expect(fired).toBe(true);
      expect(await rows()).toEqual(before);
    },
  );
});
function watched(
  db: Database,
  after: (
    tx: Database,
    sql: string,
    result: { rows: Record<string, unknown>[] },
  ) => Promise<void>,
): Database {
  return new Proxy(db, {
    get(current, key) {
      if (key === "query")
        return async (sql: string, params?: unknown[]) => {
          const r = await current.query(sql, params);
          await after(current, sql, r);
          return r;
        };
      if (key === "transaction")
        return async <T>(fn: (tx: Database) => Promise<T>) =>
          current.transaction((tx) => fn(watched(tx, after)));
      const value = Reflect.get(current, key);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}
function httpEnvironment(f: Awaited<ReturnType<typeof fixture>>) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://portable-origin.example.test");
  for (const [k, v] of Object.entries({ ...f.env, ...f.targetEnv }))
    vi.stubEnv(k, v);
}
async function sendHttp(
  db: Database,
  cookie: string,
  suffix: string,
  body: unknown,
  signal?: AbortSignal,
) {
  return handleApi(
    new Request(
      `https://portable-origin.example.test/api/v2/portability/${suffix}`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: "https://portable-origin.example.test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal,
      },
    ),
    `/v2/portability/${suffix}`,
    db,
  );
}
it("origin HTTP requires actual owner sessions and preserves strict independent request budgets", async () => {
  const f = await fixture();
  httpEnvironment(f);
  const sc = sessionCookie(await createSession(source, owner.ownerId)).split(
      ";",
    )[0],
    tc = sessionCookie(await createSession(target, recipient.ownerId)).split(
      ";",
    )[0];
  const issued = await sendHttp(source, sc, "issue-origin-revocations", {
    writeEpoch: 1,
  });
  expect(issued.status).toBe(200);
  const body = await issued.json();
  expect(readOriginRevocations(body.originalBase64).payload.sourceOwnerId).toBe(
    owner.ownerId,
  );
  expect(
    await (
      await sendHttp(
        target,
        tc,
        "receive-origin-revocations",
        f.command(body.originalBase64),
      )
    ).json(),
  ).toMatchObject({
    status: "received",
    currentTrust: "pending",
    activationAvailable: false,
  });
  expect(
    (await sendHttp(target, "", "receive-origin-revocations", f.command()))
      .status,
  ).toBe(401);
  expect(
    (
      await sendHttp(target, tc, "receive-origin-revocations", {
        ...f.command(),
        root: publicKey,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await sendHttp(target, tc, "receive-origin-revocations", {
        ...f.command(),
        originalBase64: "a".repeat(393216),
      })
    ).status,
  ).toBe(413);
  expect(
    (
      await sendHttp(source, sc, "issue-origin-revocations", {
        writeEpoch: 1,
        extra: "a".repeat(32768),
      })
    ).status,
  ).toBe(413);
});
it.each(["session", "verified", "cancel"])(
  "origin owner HTTP rolls back actual control/command writes and isolated dataset deletion on final %s",
  async (fault) => {
    const f = await fixture();
    httpEnvironment(f);
    await f.memory.deleteCapture(owner, f.capture.entityId, randomUUID());
    const command = f.command(
        (await f.producer.issue(owner, { writeEpoch: 1 })).originalBase64,
      ),
      cookie = sessionCookie(
        await createSession(target, recipient.ownerId),
      ).split(";")[0],
      before = await rows(),
      sessions = (
        await target.query("SELECT * FROM sessions WHERE user_id=$1", [
          recipient.ownerId,
        ])
      ).rows,
      abort = new AbortController();
    let fired = false;
    const db = watched(target, async (tx, sql) => {
      if (
        fired ||
        !sql.startsWith("INSERT INTO pcl_portability_origin_commands")
      )
        return;
      fired = true;
      if (fault === "session")
        expect(
          (
            await tx.query(
              "DELETE FROM sessions WHERE user_id=$1 RETURNING token_hash",
              [recipient.ownerId],
            )
          ).rows,
        ).toHaveLength(1);
      if (fault === "verified")
        await tx.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
          recipient.ownerId,
        ]);
      if (fault === "cancel") abort.abort();
    });
    const response = await sendHttp(
      db,
      cookie,
      "receive-origin-revocations",
      command,
      abort.signal,
    );
    expect(fired).toBe(true);
    expect(response.status).not.toBe(200);
    if (fault !== "cancel")
      expect(response.status).toBe(fault === "session" ? 401 : 403);
    expect(await rows()).toEqual(before);
    expect(
      (
        await target.query("SELECT * FROM sessions WHERE user_id=$1", [
          recipient.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
    expect(
      (
        await target.query("SELECT email_verified_at FROM users WHERE id=$1", [
          recipient.ownerId,
        ])
      ).rows[0].email_verified_at,
    ).not.toBeNull();
  },
);
it("origin owner HTTP rejects natural SQL session expiry after control INSERT without mocking Date", async () => {
  const f = await fixture();
  httpEnvironment(f);
  await f.memory.deleteCapture(owner, f.capture.entityId, randomUUID());
  const c = f.command(
      (await f.producer.issue(owner, { writeEpoch: 1 })).originalBase64,
    ),
    cookie = sessionCookie(
      await createSession(target, recipient.ownerId),
    ).split(";")[0],
    before = await rows(),
    sessions = (
      await target.query("SELECT * FROM sessions WHERE user_id=$1", [
        recipient.ownerId,
      ])
    ).rows;
  let fired = false;
  const db = watched(target, async (tx, sql) => {
    if (fired || !sql.startsWith("INSERT INTO pcl_portability_origin_controls"))
      return;
    fired = true;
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
  });
  const response = await sendHttp(db, cookie, "receive-origin-revocations", c);
  expect(fired).toBe(true);
  expect(response.status).toBe(401);
  expect(await rows()).toEqual(before);
  expect(
    (
      await target.query("SELECT * FROM sessions WHERE user_id=$1", [
        recipient.ownerId,
      ])
    ).rows,
  ).toEqual(sessions);
});
it("origin root replacement remains sticky under the original stable source key", async () => {
  const f = await fixture();
  await f.receiver().receive(recipient, f.command());
  const replacement = generateKeyPairSync("ed25519"),
    entry = JSON.parse(f.targetEnv.CONTEXT_LAYER_PORTABILITY_ORIGINS);
  entry[0].publicKey = replacement.publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  f.targetEnv.CONTEXT_LAYER_PORTABILITY_ORIGINS = JSON.stringify(entry);
  const p = { ...f.payload, revision: f.payload.revision + 1 };
  expect(
    await f.receiver().receive(recipient, f.command(signed(p, replacement))),
  ).toMatchObject({ status: "quarantined" });
  expect(
    (
      await target.query(
        "SELECT * FROM pcl_portability_origin_controls WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
  await expect(f.importer.restore(recipient, f.bundle)).rejects.toMatchObject({
    code: "portable_origin_revoked",
  });
});
it.each(["source", "target"])(
  "origin final %s configuration change rolls back instead of committing an old binding",
  async (where) => {
    const f = await fixture(),
      before = await rows(),
      key = generateKeyPairSync("ed25519");
    let n = 0,
      fired = false;
    if (where === "target") {
      await expect(
        f
          .receiver(async () => {
            if (++n !== 3) return;
            fired = true;
            const config = JSON.parse(
              f.targetEnv.CONTEXT_LAYER_PORTABILITY_ORIGINS,
            );
            config[0].publicKey = key.publicKey
              .export({ type: "spki", format: "pem" })
              .toString();
            f.targetEnv.CONTEXT_LAYER_PORTABILITY_ORIGINS =
              JSON.stringify(config);
          })
          .receive(recipient, f.command()),
      ).rejects.toMatchObject({ code: "portable_origin_configuration" });
      expect(await rows()).toEqual(before);
    } else {
      const service = new PortableOriginRevocationsService(source, {
        now,
        env: f.env,
        reauthorize: async () => {
          if (++n !== 3) return;
          fired = true;
          f.env.PCL_PORTABILITY_SIGNING_KEY_TEST = key.privateKey
            .export({ type: "pkcs8", format: "pem" })
            .toString();
        },
      });
      await expect(
        service.issue(owner, { writeEpoch: 1 }),
      ).rejects.toMatchObject({ code: "portable_origin_configuration" });
    }
    expect(fired).toBe(true);
  },
);

it("source trigger preserves deleted and revoked receipt negatives and rolls back failed ledger changes", async () => {
  const f = await fixture();
  const receipt = (
    await source.query<{ id: string; digest: string }>(
      "SELECT id,digest FROM pcl_export_receipts WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0];
  const revision = async () =>
    Number(
      (
        await source.query<{ revision: number }>(
          "SELECT revision FROM pcl_portability_seal_heads WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0].revision,
    );
  const initial = await revision();
  await source.query(
    "UPDATE pcl_export_receipts SET status=status WHERE owner_id=$1",
    [owner.ownerId],
  );
  expect(await revision()).toBe(initial);
  await expect(
    source.transaction(async (tx) => {
      const changed = await tx.query(
        "DELETE FROM pcl_export_receipts WHERE owner_id=$1 RETURNING id",
        [owner.ownerId],
      );
      expect(changed.rows).toHaveLength(1);
      throw Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  expect(await revision()).toBe(initial);
  await source.query(
    "DELETE FROM pcl_export_receipts WHERE owner_id=$1 RETURNING id",
    [owner.ownerId],
  );
  const p = readOriginRevocations(
    (await f.producer.issue(owner, { writeEpoch: 1 })).originalBase64,
  ).payload;
  expect(p.revision).toBeGreaterThan(initial);
  expect(p.revokedPackages).toEqual([
    {
      packageId: receipt.id,
      digest: receipt.digest,
    },
  ]);
  expect(
    await f.receiver().receive(recipient, f.command(signed(p))),
  ).toMatchObject({ rejectedRestorations: 1 });
  await expect(f.importer.restore(recipient, f.bundle)).rejects.toMatchObject({
    code: "portable_origin_revoked",
  });
});
it("source producer rejects a final SQL microsecond receipt change and rolls back its ledger revision", async () => {
  const f = await fixture();
  const before = (
    await source.query("SELECT to_jsonb(r) AS row FROM pcl_export_receipts r")
  ).rows;
  const head = (
    await source.query(
      "SELECT to_jsonb(r) AS row FROM pcl_portability_seal_heads r",
    )
  ).rows;
  let count = 0,
    fired = false;
  const service = new PortableOriginRevocationsService(source, {
    now,
    env: f.env,
    reauthorize: async (tx) => {
      if (++count === 3) {
        const hit = await tx.query(
          "UPDATE pcl_export_receipts SET created_at=created_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING id",
          [owner.ownerId],
        );
        expect(hit.rows).toHaveLength(1);
        fired = true;
      }
    },
  });
  await expect(service.issue(owner, { writeEpoch: 1 })).rejects.toMatchObject({
    code: "portable_origin_control_changed",
  });
  expect(fired).toBe(true);
  expect(
    (await source.query("SELECT to_jsonb(r) AS row FROM pcl_export_receipts r"))
      .rows,
  ).toEqual(before);
  expect(
    (
      await source.query(
        "SELECT to_jsonb(r) AS row FROM pcl_portability_seal_heads r",
      )
    ).rows,
  ).toEqual(head);
});
it.each(["commands", "controls"])(
  "target %s capacity refuses the whole command without trimming",
  async (kind) => {
    const f = await fixture();
    if (kind === "commands")
      await target.query(
        "INSERT INTO pcl_portability_origin_commands(owner_id,command_key,command_hash,receipt) SELECT $1,'synthetic-'||g,'hash','{}'::jsonb FROM generate_series(1,128) g",
        [recipient.ownerId],
      );
    else
      await target.query(
        "INSERT INTO pcl_portability_origin_controls(owner_id,source_instance,source_portability_id,anchor_hash,revision,content_hash,status,data) SELECT $1,'synthetic-'||g,'id','anchor',1,'content','observed','{}'::jsonb FROM generate_series(1,128) g",
        [recipient.ownerId],
      );
    const before = await rows();
    await expect(
      f.receiver().receive(recipient, f.command()),
    ).rejects.toMatchObject({ code: "portable_origin_capacity" });
    expect(await rows()).toEqual(before);
  },
);
it("source complete receipt bound rejects 1025 rows rather than signing a partial ledger", async () => {
  const f = await fixture();
  await source.query(
    "INSERT INTO pcl_export_receipts(owner_id,id,digest,basis_hash,status,created_at,expires_at) SELECT $1,'synthetic-'||g,'digest','basis','valid',now(),now()+interval '1 hour' FROM generate_series(1,1024) g",
    [owner.ownerId],
  );
  await expect(
    f.producer.issue(owner, { writeEpoch: 1 }),
  ).rejects.toMatchObject({ code: "portable_origin_capacity" });
  expect(
    (
      await source.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pcl_export_receipts",
      )
    ).rows[0].n,
  ).toBe(1025);
});
it("restore checks negative controls again after the actual run INSERT and rolls the whole import back", async () => {
  const f = await fixture();
  await f.importer.cancel(recipient, f.restored.runId);
  // A different recipient has no prior matching run, so this reaches actual import writes.
  let fired = false;
  const db = watched(target, async (tx, sql) => {
    if (fired || !sql.startsWith("INSERT INTO pcl_restore_runs")) return;
    fired = true;
    await tx.query(
      "INSERT INTO pcl_portability_origin_controls(owner_id,source_instance,source_portability_id,anchor_hash,revision,content_hash,status,data) VALUES($1,$2,$3,'anchor',1,'content','quarantined','{}'::jsonb)",
      [other.ownerId, f.payload.sourceInstance, f.payload.sourcePortabilityId],
    );
  });
  const before = await rows();
  await expect(
    new PortabilityService(db, { now }).restore(other, f.bundle),
  ).rejects.toMatchObject({ code: "portable_origin_revoked" });
  expect(fired).toBe(true);
  expect(await rows()).toEqual(before);
});
it("malformed persisted negative control fails closed for existing isolation and import", async () => {
  const f = await fixture();
  await f.receiver().receive(recipient, f.command());
  await target.query(
    "UPDATE pcl_portability_origin_controls SET data='{" +
      '"revokedPackages":[null]' +
      "}'::jsonb WHERE owner_id=$1",
    [recipient.ownerId],
  );
  expect((await f.importer.inspect(recipient, f.restored.runId)).status).toBe(
    "rejected",
  );
  await expect(f.importer.restore(recipient, f.bundle)).rejects.toMatchObject({
    code: "portable_origin_revoked",
  });
});
it.each(["missingSession", "client", "grant", "scope"])(
  "owner-only producer and receiver reject %s before writes",
  async (fault) => {
    const f = await fixture();
    const actor = {
      ...recipient,
      ...(fault === "client"
        ? { clientId: "synthetic" }
        : fault === "grant"
          ? { grantId: "synthetic" }
          : fault === "scope"
            ? { scopes: ["work"] }
            : {}),
    };
    const service =
      fault === "missingSession"
        ? new PortableOriginRevocationsService(target, {
            now,
            env: f.targetEnv,
          })
        : f.receiver();
    const before = await rows();
    await expect(service.receive(actor, f.command())).rejects.toMatchObject({
      code:
        fault === "missingSession"
          ? "portable_origin_session_unavailable"
          : "operation_denied",
    });
    const srcActor = {
      ...owner,
      ...(fault === "client"
        ? { clientId: "synthetic" }
        : fault === "grant"
          ? { grantId: "synthetic" }
          : fault === "scope"
            ? { scopes: ["work"] }
            : {}),
    };
    const producer =
      fault === "missingSession"
        ? new PortableOriginRevocationsService(source, { now, env: f.env })
        : f.producer;
    await expect(
      producer.issue(srcActor, { writeEpoch: 1 }),
    ).rejects.toMatchObject({
      code:
        fault === "missingSession"
          ? "portable_origin_session_unavailable"
          : "operation_denied",
    });
    expect(await rows()).toEqual(before);
  },
);
it.each(["duplicate", "privateKey", "extra"])(
  "malformed %s target configuration refuses without echoing configuration",
  async (fault) => {
    const f = await fixture(),
      entries = JSON.parse(f.targetEnv.CONTEXT_LAYER_PORTABILITY_ORIGINS);
    if (fault === "duplicate") entries.push({ ...entries[0] });
    if (fault === "privateKey")
      entries[0].publicKey = f.env.PCL_PORTABILITY_SIGNING_KEY_TEST;
    if (fault === "extra") entries[0].token = "must-not-leak";
    f.targetEnv.CONTEXT_LAYER_PORTABILITY_ORIGINS = JSON.stringify(entries);
    const before = await rows();
    const error = await f
      .receiver()
      .receive(recipient, f.command())
      .then(
        () => null,
        (e) => e,
      );
    expect(error).toMatchObject({
      code: "portable_origin_configuration",
      status: 503,
    });
    expect(String(error)).not.toContain("must-not-leak");
    expect(String(error)).not.toContain("PRIVATE KEY");
    expect(await rows()).toEqual(before);
  },
);
it("sticky negative union and source deletion capacity reject without clipping or losing original receipts", async () => {
  const f = await fixture();
  const negatives = Array.from({ length: 1024 }, () => ({
    packageId: randomUUID(),
    digest: "a".repeat(64),
  })).sort((a, b) => a.packageId.localeCompare(b.packageId));
  const p = { ...f.payload, revokedPackages: negatives };
  await f.receiver().receive(recipient, f.command(signed(p)));
  const before = await rows();
  const next = {
    ...p,
    revision: p.revision + 1,
    revokedPackages: [{ packageId: randomUUID(), digest: "b".repeat(64) }],
  };
  await expect(
    f.receiver().receive(recipient, f.command(signed(next))),
  ).rejects.toMatchObject({ code: "portable_origin_capacity" });
  expect(await rows()).toEqual(before);
  await source.query(
    "UPDATE pcl_portability_seal_heads SET revoked_packages=$2::jsonb WHERE owner_id=$1",
    [owner.ownerId, JSON.stringify(negatives)],
  );
  await expect(
    source.query("DELETE FROM pcl_export_receipts WHERE owner_id=$1", [
      owner.ownerId,
    ]),
  ).rejects.toThrow();
  expect(
    (
      await source.query(
        "SELECT id FROM pcl_export_receipts WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
  expect(
    readOriginRevocations(
      (await f.producer.issue(owner, { writeEpoch: 1 })).originalBase64,
    ).payload.revokedPackages,
  ).toHaveLength(1024);
});
it("revocations for a pinned source do not remove another source under the same target owner", async () => {
  const f = await fixture();
  await target.query(
    "UPDATE pcl_restore_runs SET source_instance=$2 WHERE owner_id=$1 AND id=$3",
    [recipient.ownerId, randomUUID(), f.restored.runId],
  );
  const original = (
    await target.query(
      "SELECT dataset_id,status FROM pcl_restore_runs WHERE owner_id=$1",
      [recipient.ownerId],
    )
  ).rows;
  await f.memory.deleteCapture(owner, f.capture.entityId, randomUUID());
  expect(
    await f
      .receiver()
      .receive(
        recipient,
        f.command(
          (await f.producer.issue(owner, { writeEpoch: 1 })).originalBase64,
        ),
      ),
  ).toMatchObject({ rejectedRestorations: 0 });
  expect(
    (
      await target.query(
        "SELECT dataset_id,status FROM pcl_restore_runs WHERE owner_id=$1",
        [recipient.ownerId],
      )
    ).rows,
  ).toEqual(original);
  expect(
    (
      await target.query(
        "SELECT id FROM pcl_datasets WHERE owner_id=$1 AND id=$2",
        [recipient.ownerId, original[0].dataset_id],
      )
    ).rows,
  ).toHaveLength(1);
});
