import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { OpenAITextProvider } from "../src/server/context-layer/text-provider";
import { TextWorker } from "../src/server/context-layer/text-worker";
import { TextUnderstandingService } from "../src/server/context-layer/text";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  parseBundle,
  descriptorsForManifest,
  splitRecords,
  encode,
  sha,
  type Manifest,
  type PortableRecord,
} from "../src/server/context-layer/portable-format";
import { DomainError } from "../src/server/core";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";
import type { TextUnderstanding } from "../src/shared/text-understanding";
import type { PortableBundle } from "../src/shared/portability";
let db: Database, owner: Actor, other: Actor, at: Date;
const now = () => at;
const text = "【合成】原型在2026-10-16提交。";
const output = (value = text): TextUnderstanding => ({
  events: [
    {
      title: "合成讨论",
      summary: value,
      evidence: [{ quote: value }],
      observations: [],
    },
  ],
});
const provider = () => ({
  understandingModel: "synthetic-text",
  understand: vi.fn(
    async (input: { text: string; occurredAt: string | null }) =>
      output(input.text),
  ),
});
function gate<T>() {
  let resolve!: (x: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureOAuthSchema(db);
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  await db.query("DELETE FROM pcl_text_worker_control");
  at = new Date(Date.now() + 1000);
  async function create(): Promise<Actor> {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [id, `${id}@example.test`],
    );
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [id],
    );
    return { ownerId: id, scopes: ["all"], operations: ["manage", "read"] };
  }
  owner = await create();
  other = await create();
});
async function ingest(actor = owner, value = text, locator = false) {
  const receipt = await new MemoryService(db).ingestCapture(actor, {
    streamId: `synthetic:${randomUUID()}`,
    sequence: 0,
    scope: "work",
    text: value,
    occurredAt: null,
    speaker: "unknown",
    idempotencyKey: randomUUID(),
    ...(locator ? { sourceLocator: { startMs: 0, endMs: 1000 } } : {}),
  });
  return new MemoryService(db).getCapture(actor, receipt.entityId);
}
async function revise(id: string, value: string) {
  const memory = new MemoryService(db),
    c = await memory.getCapture(owner, id);
  await memory.ingestCapture(owner, {
    ...c.data,
    captureId: id,
    baseRevision: c.revision,
    idempotencyKey: randomUUID(),
    text: value,
  });
}
const rows = async (table: string) =>
  (await db.query(`SELECT * FROM ${table}`)).rows;
const q = async (id: string) =>
  (
    await db.query<{
      status: string;
      attempts: number;
      revision: number;
      run_token: string | null;
      error_code: string | null;
      available_at: Date;
    }>("SELECT * FROM pcl_text_work WHERE owner_id=$1 AND capture_id=$2", [
      owner.ownerId,
      id,
    ])
  ).rows[0];
function hook(source: Database, onQuery: (sql: string) => void): Database {
  return {
    async query<T>(sql: string, params?: unknown[]) {
      const r = await source.query<T>(sql, params);
      onQuery(sql);
      return r;
    },
    transaction(fn) {
      return source.transaction((tx) => fn(hook(tx, onQuery)));
    },
  };
}
const limits = {
  maxRecords: 10000,
  metadataBytes: 16777216,
  mediaBytes: 67108864,
};
function edit(
  b: PortableBundle,
  change: (m: Manifest, r: PortableRecord[]) => void,
): PortableBundle {
  const parsed = parseBundle(b, limits),
    m = structuredClone(parsed.manifest),
    r = structuredClone(parsed.records);
  change(m, r);
  const files = [
    ...b.files.filter((f) => f.path.startsWith("media/")),
    ...splitRecords(r),
  ];
  m.files = files.map((f) => ({
    path: f.path,
    bytes: f.bytes.length,
    sha256: sha(f.bytes),
    records: f.path.startsWith("records/")
      ? (new TextDecoder().decode(f.bytes).match(/\n/g) ?? []).length
      : 0,
  }));
  m.counts = Object.fromEntries(
    descriptorsForManifest(m).map(([type]) => [
      type,
      r.filter((x) => x.type === type).length,
    ]),
  );
  return { files: [{ path: "manifest.json", bytes: encode(m) }, ...files] };
}
describe("durable native text processing", () => {
  it("bounds and freezes configuration across workers", async () => {
    const p = provider();
    for (const options of [
      { monthlyCallLimit: -1 },
      { monthlyCallLimit: 10001 },
      { maxConcurrent: 0 },
      { leaseMs: 0 },
    ])
      expect(() => new TextWorker(db, p, options)).toThrow();
    expect(
      () => new TextWorker(db, { ...p, understandingModel: " " }),
    ).toThrow();
    await new TextWorker(db, p, { now }).initialize();
    await expect(
      new TextWorker(db, p, { now, monthlyCallLimit: 2 }).initialize(),
    ).rejects.toMatchObject({ code: "text_worker_config_mismatch" });
  });
  it("atomically saves and revises current queue without requeuing duplicates or timed fragments", async () => {
    const c = await ingest();
    expect(await q(c.id)).toMatchObject({
      status: "queued",
      revision: 1,
      attempts: 0,
    });
    await db.query(
      "UPDATE pcl_text_work SET status='failed',attempts=3 WHERE capture_id=$1",
      [c.id],
    );
    const memory = new MemoryService(db);
    const duplicate = await memory.ingestCapture(owner, {
      ...c.data,
      idempotencyKey: randomUUID(),
    });
    expect(duplicate.duplicate).toBe(true);
    expect((await q(c.id)).status).toBe("failed");
    await revise(c.id, "【合成】改期。");
    expect(await q(c.id)).toMatchObject({
      status: "queued",
      revision: 2,
      attempts: 0,
      run_token: null,
    });
    const timed = await ingest(owner, text, true);
    expect(await q(timed.id)).toBeUndefined();
  });
  it("rolls back the source if queue insertion fails", async () => {
    const broken: Database = hook(db, (sql) => {
      if (sql.includes("INSERT INTO pcl_text_work"))
        throw Error("synthetic queue failure");
    });
    await expect(
      new MemoryService(broken).ingestCapture(owner, {
        streamId: "atomic",
        sequence: 0,
        scope: "work",
        text,
        occurredAt: null,
        speaker: "unknown",
        idempotencyKey: "atomic",
      }),
    ).rejects.toThrow();
    expect(await rows("pcl_captures")).toHaveLength(0);
    expect(await rows("pcl_jobs")).toHaveLength(0);
  });
  it("runs one batch and persists read-only progress without leaking control or provider input identity", async () => {
    const c = await ingest(),
      p = provider(),
      w = new TextWorker(db, p, { now });
    expect((await w.getProgress(owner, c.id)).status).toBe("saved");
    expect(p.understand).not.toHaveBeenCalled();
    expect(await w.processNext()).toBe(true);
    expect(await w.processNext()).toBe(false);
    expect(await w.getProgress(owner, c.id)).toMatchObject({
      status: "processed",
      revision: 1,
    });
    expect(p.understand.mock.calls[0]).toEqual([{ text, occurredAt: null }]);
    expect(await rows("pcl_objects")).toHaveLength(1);
    expect(await rows("pcl_text_interpretations")).toHaveLength(1);
    const ledger = await rows("pcl_text_invocations");
    expect(ledger[0]).toMatchObject({ status: "returned" });
    expect(JSON.stringify(ledger)).not.toContain(text);
    expect(JSON.stringify(await w.getProgress(owner, c.id))).not.toMatch(
      /token|sequence|model|text/i,
    );
  });
  it("finishes an already accepted version without spending a call or overriding it", async () => {
    const c = await ingest(),
      p = provider();
    await new TextUnderstandingService(db).apply(owner, {
      captureId: c.id,
      baseRevision: 1,
      writeEpoch: 1,
      model: "synthetic-manual",
      understanding: output(),
    });
    const w = new TextWorker(db, p, { now, monthlyCallLimit: 0 });
    await w.processNext();
    expect((await q(c.id)).status).toBe("finished");
    expect(p.understand).not.toHaveBeenCalled();
    expect(await rows("pcl_text_invocations")).toHaveLength(0);
  });
  it("preserves a winning accepted batch when another interpretation returns later", async () => {
    const c = await ingest(),
      p = provider(),
      entered = gate<void>(),
      pending = gate<TextUnderstanding>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const run = new TextWorker(db, p, { now }).processNext();
    await entered.promise;
    try {
      await new TextUnderstandingService(db).apply(owner, {
        captureId: c.id,
        baseRevision: 1,
        writeEpoch: 1,
        model: "synthetic-winner",
        understanding: { events: [] },
      });
    } finally {
      pending.resolve(output());
      await run;
    }
    expect((await q(c.id)).status).toBe("finished");
    expect(await rows("pcl_objects")).toHaveLength(0);
    expect((await rows("pcl_text_interpretations"))[0]).toMatchObject({
      model: "synthetic-winner",
      result_kind: "no_memory",
    });
  });
  it("charges each adapter send once and retries only through the durable queue", async () => {
    const c = await ingest();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("synthetic upstream limit", { status: 429 }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                { type: "output_text", text: JSON.stringify({ events: [] }) },
              ],
            },
          ],
        }),
      );
    const w = new TextWorker(
      db,
      new OpenAITextProvider({
        apiKey: "synthetic-key",
        model: "gpt-6-luna",
        fetch: fetcher,
      }),
      { now },
    );
    await w.processNext();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await q(c.id)).toMatchObject({
      status: "retry_scheduled",
      attempts: 1,
      error_code: "provider_rate_limited",
    });
    expect(await rows("pcl_text_invocations")).toHaveLength(1);
    expect(await w.processNext()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    at = new Date(at.getTime() + 10000);
    await w.processNext();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect((await w.getProgress(owner, c.id)).status).toBe("no_memory");
    expect((await rows("pcl_text_invocations")).map((r) => r.status)).toEqual([
      "failed_unknown",
      "returned",
    ]);
    await w.getProgress(owner, c.id);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("ends legal zero results without inventing memories or retrying", async () => {
    const c = await ingest(),
      p = provider();
    p.understand.mockResolvedValue({ events: [] });
    const w = new TextWorker(db, p, { now });
    await w.processNext();
    expect((await w.getProgress(owner, c.id)).status).toBe("no_memory");
    expect(await rows("pcl_objects")).toHaveLength(0);
    expect(await w.processNext()).toBe(false);
  });
  it("defers quota without another attempt and resumes at the next UTC month", async () => {
    await ingest();
    const c = await ingest(),
      p = provider(),
      w = new TextWorker(db, p, { now, monthlyCallLimit: 1 });
    await w.processNext();
    await w.processNext();
    expect(await q(c.id)).toMatchObject({
      status: "deferred",
      attempts: 0,
      error_code: "text_budget_paused",
    });
    expect(await rows("pcl_text_invocations")).toHaveLength(1);
    at = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1));
    await w.processNext();
    expect((await q(c.id)).status).toBe("finished");
    expect(p.understand).toHaveBeenCalledTimes(2);
  });
  it("bounds unknown failures to three charged attempts with finite backoff", async () => {
    const c = await ingest(),
      p = provider();
    p.understand.mockRejectedValue(Error("private provider detail"));
    const w = new TextWorker(db, p, { now });
    await w.processNext();
    expect(await q(c.id)).toMatchObject({
      status: "retry_scheduled",
      attempts: 1,
      error_code: "provider_failure",
    });
    expect(await w.processNext()).toBe(false);
    at = new Date(at.getTime() + 10000);
    await w.processNext();
    at = new Date(at.getTime() + 20000);
    await w.processNext();
    expect(await q(c.id)).toMatchObject({ status: "failed", attempts: 3 });
    expect(await w.processNext()).toBe(false);
    expect((await rows("pcl_text_invocations")).map((x) => x.status)).toEqual([
      "failed_unknown",
      "failed_unknown",
      "failed_unknown",
    ]);
  });
  it("stops rejected or malformed output permanently", async () => {
    const c = await ingest(),
      p = provider();
    p.understand.mockResolvedValue(output("absent quote"));
    const w = new TextWorker(db, p, { now });
    await w.processNext();
    expect(await q(c.id)).toMatchObject({
      status: "failed",
      error_code: "invalid_text_understanding",
    });
    expect(await rows("pcl_objects")).toHaveLength(0);
    const d = await ingest();
    p.understand.mockRejectedValueOnce(
      new DomainError(400, "Synthetic refusal", "provider_refusal"),
    );
    await w.processNext();
    expect(await q(d.id)).toMatchObject({
      status: "failed",
      error_code: "provider_refusal",
    });
  });
  it("does not send a fourth request after an expired third lease", async () => {
    const c = await ingest(),
      p = provider();
    await db.query(
      "UPDATE pcl_text_work SET attempts=3,status='running',run_token='expired',lease_expires_at=$2 WHERE capture_id=$1",
      [c.id, new Date(at.getTime() - 1).toISOString()],
    );
    const w = new TextWorker(db, p, { now });
    await w.processNext();
    expect(await q(c.id)).toMatchObject({
      status: "failed",
      error_code: "text_attempts_exhausted",
    });
    expect(p.understand).not.toHaveBeenCalled();
  });
  it("keeps a correction queue untouched by old success and old failure", async () => {
    for (const fails of [false, true]) {
      const c = await ingest(),
        p = provider(),
        entered = gate<void>(),
        pending = gate<TextUnderstanding>();
      p.understand.mockImplementationOnce(async () => {
        entered.resolve();
        const result = await pending.promise;
        if (fails) throw Error("late failure");
        return result;
      });
      const run = new TextWorker(db, p, { now }).processNext();
      await entered.promise;
      try {
        await revise(c.id, "【合成】新版原型提交日期另行核对。");
      } finally {
        pending.resolve(output());
        await run;
      }
      expect(await q(c.id)).toMatchObject({
        status: "queued",
        revision: 2,
        attempts: 0,
      });
      expect(await rows("pcl_objects")).toHaveLength(0);
    }
  });
  it("does not resurrect a deleted source and retains its charged invocation", async () => {
    const c = await ingest(),
      p = provider(),
      entered = gate<void>(),
      pending = gate<TextUnderstanding>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const run = new TextWorker(db, p, { now }).processNext();
    await entered.promise;
    try {
      await new MemoryService(db).deleteCapture(owner, c.id, randomUUID());
    } finally {
      pending.resolve(output());
      await run;
    }
    expect(await rows("pcl_captures")).toHaveLength(0);
    expect(await rows("pcl_text_work")).toHaveLength(0);
    expect(await rows("pcl_text_interpretations")).toHaveLength(0);
    expect(await rows("pcl_text_invocations")).toHaveLength(1);
  });
  it("settles an expired return without replacing the newer quota pause", async () => {
    const c = await ingest(),
      p = provider(),
      entered = gate<void>(),
      pending = gate<TextUnderstanding>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const w = new TextWorker(db, p, {
        now,
        leaseMs: 1000,
        monthlyCallLimit: 1,
      }),
      run = w.processNext();
    await entered.promise;
    try {
      at = new Date(at.getTime() + 1001);
      await new TextWorker(db, p, {
        now,
        leaseMs: 1000,
        monthlyCallLimit: 1,
      }).processNext();
    } finally {
      pending.resolve(output());
      await run;
    }
    expect(await q(c.id)).toMatchObject({
      status: "deferred",
      error_code: "text_budget_paused",
      attempts: 1,
    });
    expect((await rows("pcl_text_invocations"))[0].status).toBe("returned");
    expect(await rows("pcl_objects")).toHaveLength(0);
  });
  it("rolls back the entire batch when lease expires during memory publication", async () => {
    const c = await ingest(),
      p = provider();
    let expired = false;
    const crosses = hook(db, (sql) => {
      if (!expired && sql.includes("INSERT INTO pcl_jobs")) {
        expired = true;
        at = new Date(at.getTime() + 1001);
      }
    });
    await new TextWorker(crosses, p, { now, leaseMs: 1000 }).processNext();
    expect(await rows("pcl_objects")).toHaveLength(0);
    expect(await rows("pcl_text_interpretations")).toHaveLength(0);
    expect((await q(c.id)).status).toBe("running");
    expect((await rows("pcl_text_invocations"))[0].status).toBe("returned");
  });
  it("rolls back a batch when the final queue write crosses lease expiry", async () => {
    const c = await ingest(),
      p = provider();
    let expired = false;
    const crosses = hook(db, (sql) => {
      if (
        !expired &&
        sql.includes("UPDATE pcl_text_work SET status='finished'")
      ) {
        expired = true;
        at = new Date(at.getTime() + 1001);
      }
    });
    await new TextWorker(crosses, p, { now, leaseMs: 1000 }).processNext();
    expect(await rows("pcl_objects")).toHaveLength(0);
    expect(await rows("pcl_text_interpretations")).toHaveLength(0);
    expect((await q(c.id)).status).toBe("running");
  });
  it("rolls back accepted memory if final queue write fails", async () => {
    const c = await ingest(),
      p = provider();
    const breaks = hook(db, (sql) => {
      if (sql.includes("UPDATE pcl_text_work SET status='finished'"))
        throw Error("synthetic final write failure");
    });
    await new TextWorker(breaks, p, { now }).processNext();
    expect(await rows("pcl_objects")).toHaveLength(0);
    expect(await rows("pcl_text_interpretations")).toHaveLength(0);
    expect((await q(c.id)).status).toBe("retry_scheduled");
  });
  it("fences a return across maintenance and changed epoch", async () => {
    const c = await ingest(),
      p = provider(),
      entered = gate<void>(),
      pending = gate<TextUnderstanding>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const run = new TextWorker(db, p, { now }).processNext();
    await entered.promise;
    try {
      await new MaintenanceService(db).enter(owner, {
        token: randomUUID(),
        epoch: 1,
      });
    } finally {
      pending.resolve(output());
      await run;
    }
    expect(await rows("pcl_objects")).toHaveLength(0);
    expect(await rows("pcl_text_interpretations")).toHaveLength(0);
    expect((await rows("pcl_text_invocations"))[0].status).toBe("returned");
    expect((await q(c.id)).status).toBe("running");
    expect(await new TextWorker(db, p, { now }).processNext()).toBe(false);
  });
  it("shares account and global concurrency limits", async () => {
    await ingest();
    await ingest();
    const p = provider(),
      entered = gate<void>(),
      pending = gate<TextUnderstanding>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const first = new TextWorker(db, p, {
      now,
      maxConcurrent: 1,
    }).processNext();
    await entered.promise;
    try {
      await ingest(other);
      expect(
        await new TextWorker(db, p, { now, maxConcurrent: 1 }).processNext(),
      ).toBe(false);
    } finally {
      pending.resolve(output());
      await first;
    }
    expect(p.understand).toHaveBeenCalledTimes(1);
  });
  it("blocks a second live lease for one account even with a spare global slot", async () => {
    await ingest();
    await ingest();
    const p = provider(),
      entered = gate<void>(),
      pending = gate<TextUnderstanding>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const run = new TextWorker(db, p, { now, maxConcurrent: 2 }).processNext();
    await entered.promise;
    try {
      expect(
        await new TextWorker(db, p, { now, maxConcurrent: 2 }).processNext(),
      ).toBe(false);
      await ingest(other);
      expect(
        await new TextWorker(db, p, { now, maxConcurrent: 2 }).processNext(),
      ).toBe(true);
    } finally {
      pending.resolve(output());
      await run;
    }
    expect(p.understand).toHaveBeenCalledTimes(2);
  });
  it("persists fairness across worker instances", async () => {
    await ingest();
    await ingest();
    await new TextWorker(db, provider(), { now }).processNext();
    const c = await ingest(other);
    await new TextWorker(db, provider(), { now }).processNext();
    expect(
      (
        await db.query<{ status: string }>(
          "SELECT status FROM pcl_text_work WHERE owner_id=$1 AND capture_id=$2",
          [other.ownerId, c.id],
        )
      ).rows[0].status,
    ).toBe("finished");
  });
  it("excludes legacy accounts and non-active isolated queues", async () => {
    const c = await ingest();
    await db.query(
      "UPDATE pcl_owner_routes SET backend='legacy' WHERE owner_id=$1",
      [owner.ownerId],
    );
    const p = provider(),
      w = new TextWorker(db, p, { now });
    expect(await w.processNext()).toBe(false);
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl' WHERE owner_id=$1",
      [owner.ownerId],
    );
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'staging')",
      [owner.ownerId],
    );
    for (const table of [
      "pcl_heads",
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_text_work",
    ])
      await db.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('dataset_id','staging'))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id='default'`,
        [owner.ownerId],
      );
    await w.processNext();
    expect(await w.processNext()).toBe(false);
    expect((await q(c.id)).status).toBe("finished");
    expect(
      (
        await db.query<{ status: string }>(
          "SELECT status FROM pcl_text_work WHERE dataset_id='staging'",
        )
      ).rows[0].status,
    ).toBe("queued");
  });
  it("reauthenticates progress and hides other users and scopes", async () => {
    const c = await ingest(),
      p = provider(),
      w = new TextWorker(db, p, { now });
    await expect(w.getProgress(other, c.id)).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(
      w.getProgress({ ...owner, scopes: ["personal"] }, c.id),
    ).rejects.toMatchObject({ code: "scope_denied" });
    const client = randomUUID(),
      grant = randomUUID();
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES($1,'Synthetic','[]')",
      [client],
    );
    await db.query(
      "INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES($1,$2,$3,'[\"work\"]','[\"read\"]')",
      [grant, owner.ownerId, client],
    );
    const reader = {
      ...owner,
      clientId: client,
      grantId: grant,
      operations: ["read"] as Actor["operations"],
    };
    expect((await w.getProgress(reader, c.id)).status).toBe("saved");
    await db.query("UPDATE oauth_grants SET revoked_at=now() WHERE id=$1", [
      grant,
    ]);
    await expect(w.getProgress(reader, c.id)).rejects.toMatchObject({
      code: "operation_denied",
    });
    expect(p.understand).not.toHaveBeenCalled();
  });
  it("exports runtime descriptions and restores them inert without replaying jobs or quota", async () => {
    const c = await ingest(),
      w = new TextWorker(db, provider(), { now });
    await w.processNext();
    await ingest();
    const p = new PortabilityService(db),
      b = await p.export(owner),
      parsed = parseBundle(b, limits);
    expect(parsed.manifest.schema_version).toBe(25);
    expect(
      parsed.records.filter((r) => r.type === "pcl_text_work"),
    ).toHaveLength(2);
    expect(
      parsed.records.filter((r) => r.type === "pcl_text_invocations"),
    ).toHaveLength(1);
    expect(JSON.stringify(parsed.records)).not.toMatch(
      /run_token|lease_expires_at|queued_turn|config_hash|last_turn/,
    );
    const r = await p.restore(owner, b);
    expect(r.status).toBe("verified_isolated");
    const dataset = (
      await db.query<{ dataset_id: string }>(
        "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
        [owner.ownerId, r.runId],
      )
    ).rows[0].dataset_id;
    expect(
      (
        await db.query("SELECT * FROM pcl_text_work WHERE dataset_id=$1", [
          dataset,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_restored_processing WHERE dataset_id=$1 AND record_type IN ('pcl_text_work','pcl_text_invocations')",
          [dataset],
        )
      ).rows,
    ).toHaveLength(3);
    expect(await rows("pcl_text_invocations")).toHaveLength(1);
    expect((await w.getProgress(owner, c.id)).status).toBe("processed");
  });
  it("rejects forged runtime references, attempts and invocation descriptions", async () => {
    await ingest();
    await new TextWorker(db, provider(), { now }).processNext();
    const p = new PortabilityService(db),
      b = await p.export(owner);
    for (const mutate of [
      (r: PortableRecord[]) => {
        r.find((x) => x.type === "pcl_text_work")!.data.capture_id = "missing";
      },
      (r: PortableRecord[]) => {
        r.find((x) => x.type === "pcl_text_work")!.data.attempts = 4;
      },
      (r: PortableRecord[]) => {
        r.find((x) => x.type === "pcl_text_work")!.data.run_token = "smuggled";
      },
      (r: PortableRecord[]) => {
        r.find((x) => x.type === "pcl_text_invocations")!.data.period =
          "1900-13";
      },
      (r: PortableRecord[]) => {
        r.find((x) => x.type === "pcl_text_invocations")!.data.settled_at =
          null;
      },
    ])
      await expect(
        p.restore(
          owner,
          edit(b, (_m, r) => mutate(r)),
        ),
      ).rejects.toMatchObject({ code: "portable_package_invalid" });
  });
  it("keeps schema18 compatible without allowing new runtime types inside it", async () => {
    await ingest();
    const p = new PortabilityService(db),
      b = await p.export(owner);
    const old = edit(b, (m, r) => {
      if (m.format_version !== 2) throw Error();
      m.schema_version = 18;
      m.originInstance = randomUUID();
      for (let i = r.length - 1; i >= 0; i--)
        if (["pcl_text_work", "pcl_text_invocations"].includes(r[i].type))
          r.splice(i, 1);
    });
    expect((await p.restore(owner, old)).status).toBe("lifecycle_pending");
    const smuggled = edit(b, (m) => {
      if (m.format_version !== 2) throw Error();
      m.schema_version = 18;
    });
    await expect(p.restore(owner, smuggled)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
});
