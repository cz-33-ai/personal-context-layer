import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { InputWaitService } from "../src/server/context-layer/input-wait";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { TextWorker } from "../src/server/context-layer/text-worker";
import { TextUnderstandingService } from "../src/server/context-layer/text";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { PortabilityService } from "../src/server/context-layer/portability";
import { DomainError } from "../src/server/core";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";
import type {
  InputWaitReference,
  PublishedContext,
  TextInputReference,
} from "../src/shared/context-layer";
import type { TextUnderstanding } from "../src/shared/text-understanding";
let db: Database,
  at: Date,
  owner: Actor,
  other: Actor,
  waits: InputWaitService,
  contexts: ContextService;
const now = () => at,
  scope = "work",
  text = "【合成】合成人物甲于2026-10-16提交原型；客户名称不得公开。";
const understanding = (text: string): TextUnderstanding => ({
  events: [
    {
      title: "合成讨论",
      summary: text,
      evidence: [{ quote: text }],
      observations: [
        {
          kind: "constraint",
          subject: "合成原型",
          value: text,
          evidence: { quote: text },
          future: null,
        },
      ],
    },
  ],
});
const provider = () => ({
  understandingModel: "synthetic-text",
  understand: vi.fn(
    async (input: { text: string; occurredAt: string | null }) =>
      understanding(input.text),
  ),
});
const agent = (id = "synthetic-reader-a"): Actor => ({
  ...owner,
  clientId: id,
  scopes: [scope],
  operations: ["read"],
});
const readRef = (c: PublishedContext) => ({
  contextId: c.contextId,
  freshnessToken: c.freshnessToken,
});
const request = (requiredInputs: InputWaitReference, budget = 18000) => ({
  scope,
  task: "继续合成原型",
  budget,
  requiredInputs,
});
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
  const create = async (): Promise<Actor> => {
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
  };
  owner = await create();
  other = await create();
  waits = new InputWaitService(db, { now });
  contexts = new ContextService(db, { now });
});
async function source(
  actor = owner,
  sourceScope = scope,
  value = text,
  locator = false,
) {
  const m = new MemoryService(db),
    c = await m.ingestCapture(actor, {
      scope: sourceScope,
      streamId: randomUUID(),
      sequence: 0,
      text: value,
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: randomUUID(),
      ...(locator ? { sourceLocator: { startMs: 0, endMs: 1000 } } : {}),
    });
  return { captureId: c.entityId, revision: c.revision };
}
async function fixture(actor = owner, sourceScope = scope) {
  const reference = await source(actor, sourceScope),
    wait = await waits.createText(actor, {
      scope: sourceScope,
      inputs: [reference],
    }),
    p = provider();
  return {
    reference,
    wait: wait.reference,
    p,
    worker: new TextWorker(db, p, { now }),
  };
}
async function prepared(wait: InputWaitReference, actor = agent()) {
  const r = await contexts.prepare(actor, request(wait));
  if (r.status !== "prepared") throw Error("Synthetic input not ready");
  return r.context;
}
async function revise(ref: TextInputReference, value: string) {
  const m = new MemoryService(db),
    c = await m.getCapture(owner, ref.captureId);
  await m.ingestCapture(owner, {
    ...c.data,
    captureId: c.id,
    baseRevision: c.revision,
    text: value,
    idempotencyKey: randomUUID(),
  });
}
function hook(source: Database, cb: (sql: string) => void): Database {
  return {
    async query<T>(sql: string, params?: unknown[]) {
      const r = await source.query<T>(sql, params);
      cb(sql);
      return r;
    },
    transaction(fn) {
      return source.transaction((tx) => fn(hook(tx, cb)));
    },
  };
}
describe("fixed text input waits and native scope coverage", () => {
  it("waits for every exact text version without calling a model or charging quota", async () => {
    const f = await fixture();
    for (let n = 0; n < 3; n++) {
      expect((await waits.inspect(agent(), f.wait)).status).toBe("processing");
      expect((await contexts.prepare(agent(), request(f.wait))).status).toBe(
        "processing",
      );
    }
    expect(f.p.understand).not.toHaveBeenCalled();
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_context_reads")).rows,
    ).toHaveLength(0);
  });
  it("keeps a bounded multi-source set fixed while one source completes", async () => {
    const a = await fixture(),
      b = await fixture(),
      w = await waits.createText(agent(), {
        scope,
        inputs: [a.reference, b.reference],
      });
    await a.worker.processNext();
    expect(await waits.inspect(agent(), w.reference)).toMatchObject({
      status: "processing",
      progress: [{ status: "ready" }, { status: "processing" }],
    });
    expect(
      await contexts.prepare(agent(), request(w.reference)),
    ).not.toHaveProperty("context");
    await a.worker.processNext();
    expect((await waits.inspect(agent(), w.reference)).status).toBe("ready");
    expect((await prepared(w.reference)).inputBoundary).toEqual({
      stage: "first_memory_processing",
      processorVersion: "text-candidates-1",
      inputs: [a.reference, b.reference],
    });
  });
  it("publishes the actual accepted batch to a second reader without waiting for the State worker", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const r = await waits.inspect(agent("synthetic-reader-b"), f.wait);
    expect(r).toMatchObject({
      status: "ready",
      progress: [{ result: "memory_created" }],
    });
    const c = await prepared(f.wait, agent("synthetic-reader-b"));
    expect(c.content).toContain(text);
    expect(c.inputBoundary?.processorVersion).toBe("text-candidates-1");
    expect(await contexts.validate(agent(), readRef(c))).toEqual({
      status: "current",
    });
  });
  it("does not expand a wait on new text but keeps the new input gap in scope Context", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const old = await prepared(f.wait);
    await source();
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    expect((await contexts.validate(agent(), readRef(old))).status).toBe(
      "stale",
    );
    const c = await prepared(f.wait);
    expect(c.inputBoundary?.inputs).toEqual([f.reference]);
    expect(c.coverage).toBe("partial");
    expect(c.unknowns.join(" ")).toMatch(/文字正在理解/);
  });
  it("reports ordinary native pending, unavailable and zero-result text as scope gaps", async () => {
    const f = await fixture();
    let state = await new StateService(db, { now }).getState(agent(), scope);
    expect(state.unknowns.join(" ")).toContain("文字正在理解");
    f.p.understand.mockResolvedValue({ events: [] });
    await f.worker.processNext();
    const c = await prepared(f.wait);
    expect(c.coverage).toBe("partial");
    expect(c.unknowns.join(" ")).toContain("文字本轮未得到可用候选");
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "ready",
      progress: [{ result: "no_memory", memoryRefs: [] }],
    });
    const old = await source();
    await db.query("DELETE FROM pcl_text_work WHERE capture_id=$1", [
      old.captureId,
    ]);
    state = await new StateService(db, { now }).getState(agent(), scope);
    expect(state.unknowns.join(" ")).toContain("输入覆盖仍有缺口");
    const unavailable = await waits.createText(agent(), {
      scope,
      inputs: [old],
    });
    expect(await waits.inspect(agent(), unavailable.reference)).toMatchObject({
      status: "blocked",
      progress: [{ reason: "processing_unavailable" }],
    });
  });
  it("requires an explicit new wait after correction even if the new batch already completed", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const old = await prepared(f.wait),
      corrected = text
        .replace("合成人物甲", "合成人物乙")
        .replace("2026-10-16", "2026-10-19");
    await revise(f.reference, corrected);
    expect((await contexts.validate(agent(), readRef(old))).status).toBe(
      "stale",
    );
    expect(
      (
        await new StateService(db, { now }).getContext(agent(), {
          scope,
          task: "继续",
          budget: 18000,
        })
      ).content,
    ).not.toContain("合成人物甲");
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "superseded",
      progress: [
        { replacement: { captureId: f.reference.captureId, revision: 2 } },
      ],
    });
    expect(
      await contexts.continue(agent("synthetic-reader-b"), readRef(old)),
    ).not.toHaveProperty("context");
    await f.worker.processNext();
    expect((await contexts.continue(agent(), readRef(old))).status).toBe(
      "superseded",
    );
    const next = await waits.createText(agent("synthetic-reader-b"), {
      scope,
      inputs: [{ captureId: f.reference.captureId, revision: 2 }],
    });
    const r = await contexts.continue(agent("synthetic-reader-b"), {
      ...readRef(old),
      requiredInputs: next.reference,
    });
    expect(r.status).toBe("prepared");
    if (r.status !== "prepared") throw Error();
    expect(r.context.content).toContain(corrected);
    expect(r.context.content).not.toContain("合成人物甲");
  });
  it("inspects in-flight work and refuses a late result after correction", async () => {
    const f = await fixture();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((r) => (entered = r)),
      gate = new Promise<void>((r) => (release = r));
    f.p.understand.mockImplementationOnce(async (input) => {
      entered();
      await gate;
      return understanding(input.text);
    });
    const run = f.worker.processNext();
    await started;
    try {
      expect((await waits.inspect(agent(), f.wait)).status).toBe("processing");
      await revise(f.reference, text.replace("甲", "乙"));
      expect((await waits.inspect(agent(), f.wait)).status).toBe("superseded");
    } finally {
      release();
      await run;
    }
    expect(
      (await db.query("SELECT * FROM pcl_text_interpretations")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(1);
  });
  it("does not supersede a no-op original-text save", async () => {
    const f = await fixture();
    await f.worker.processNext();
    await revise(f.reference, text);
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    expect((await prepared(f.wait)).inputBoundary?.inputs).toEqual([
      f.reference,
    ]);
  });
  it("uses a batch receipt even if the queue remains queued, and never accepts queue finished by itself", async () => {
    const f = await fixture();
    await new TextUnderstandingService(db).apply(owner, {
      captureId: f.reference.captureId,
      baseRevision: 1,
      writeEpoch: 1,
      model: "synthetic-direct",
      understanding: understanding(text),
    });
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    const second = await fixture();
    await db.query(
      "UPDATE pcl_text_work SET status='finished' WHERE capture_id=$1",
      [second.reference.captureId],
    );
    expect(await waits.inspect(agent(), second.wait)).toMatchObject({
      status: "blocked",
      progress: [{ reason: "processing_result_unverified" }],
    });
  });
  it("keeps transient retry processing and permanent failures blocked without external error detail", async () => {
    const f = await fixture();
    f.p.understand.mockRejectedValueOnce(
      new DomainError(503, "private upstream", "provider_unavailable"),
    );
    await f.worker.processNext();
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "processing",
      progress: [{ reason: "processing_retry_scheduled" }],
    });
    at = new Date(at.getTime() + 10000);
    await f.worker.processNext();
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    const second = await fixture();
    f.p.understand.mockRejectedValueOnce(
      new DomainError(400, "private upstream", "provider_rejected"),
    );
    await f.worker.processNext();
    const r = await contexts.prepare(agent(), request(second.wait));
    expect(r).toMatchObject({
      status: "blocked",
      inputWait: { progress: [{ reason: "processing_failed" }] },
    });
    expect(r).not.toHaveProperty("context");
    expect(JSON.stringify(r)).not.toContain("private upstream");
  });
  it("keeps budget deferral processing and resumes the same wait next UTC month", async () => {
    at = new Date("2026-10-31T23:59:50Z");
    const first = await fixture();
    const w = new TextWorker(db, first.p, { now, monthlyCallLimit: 1 });
    await w.processNext();
    const next = await fixture();
    await w.processNext();
    expect(await waits.inspect(agent(), next.wait)).toMatchObject({
      status: "processing",
      progress: [
        { reason: "processing_deferred", resumeAt: "2026-11-01T00:00:00.000Z" },
      ],
    });
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(1);
    at = new Date("2026-11-01T00:00:00Z");
    await w.processNext();
    expect((await waits.inspect(agent(), next.wait)).status).toBe("ready");
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(2);
  });
  it("blocks a batch whose initial output version is missing", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const c = await prepared(f.wait);
    await db.query("DELETE FROM pcl_object_versions WHERE owner_id=$1", [
      owner.ownerId,
    ]);
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "blocked",
      progress: [{ reason: "processing_output_unavailable" }],
    });
    expect((await contexts.validate(agent(), readRef(c))).status).toBe("stale");
    expect(await contexts.prepare(agent(), request(f.wait))).not.toHaveProperty(
      "context",
    );
  });
  it("rejects a mismatched source hash or forged result references", async () => {
    for (const kind of ["hash", "refs"]) {
      const f = await fixture();
      await f.worker.processNext();
      await db.query(
        kind === "hash"
          ? "UPDATE pcl_text_interpretations SET source_hash='forged' WHERE capture_id=$1"
          : "UPDATE pcl_text_interpretations SET memory_refs='[]' WHERE capture_id=$1",
        [f.reference.captureId],
      );
      expect(await waits.inspect(agent(), f.wait)).toMatchObject({
        status: "blocked",
        progress: [{ reason: "processing_result_unverified" }],
      });
    }
  });
  it("preserves initial batch references while continuing independently revised Memory", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const old = await prepared(f.wait),
      m = new MemoryService(db),
      records = await m.listMemory(owner, scope),
      assertion = records.find((x) => x.payload.kind === "assertion")!;
    if (assertion.payload.kind !== "assertion") throw Error();
    const sourceRef = await source(
        owner,
        scope,
        "【合成】发布前需要书面许可。",
      ),
      event = await m.commitMemory(owner, {
        scope,
        payload: {
          kind: "event",
          title: "合成补充",
          text: "发布前需要书面许可。",
          occurredAt: null,
          attribution: "unknown",
        },
        sourceRefs: [
          {
            captureId: sourceRef.captureId,
            revision: 1,
            quote: "发布前需要书面许可。",
          },
        ],
        derivedFrom: [],
        idempotencyKey: randomUUID(),
      });
    await m.commitMemory(owner, {
      scope,
      objectId: assertion.id,
      baseRevision: assertion.revision,
      payload: { ...assertion.payload, value: "发布前需要书面许可。" },
      sourceRefs: [],
      derivedFrom: [{ objectId: event.entityId, revision: event.revision }],
      idempotencyKey: randomUUID(),
    });
    const r = await waits.inspect(agent(), f.wait);
    expect(r.status).toBe("ready");
    if (r.status === "expired") throw Error();
    expect(r.progress[0].memoryRefs).toContainEqual({
      objectId: assertion.id,
      revision: 1,
    });
    const next = await contexts.continue(
      agent("synthetic-reader-b"),
      readRef(old),
    );
    expect(next.status).toBe("prepared");
    if (next.status !== "prepared") throw Error();
    expect(next.context.selectedRefs).toContainEqual({
      objectId: assertion.id,
      revision: 2,
    });
    expect(next.context.content).toContain("书面许可");
  });
  it("isolates tokens, owner and scopes and refuses fake client-selected fields", async () => {
    const f = await fixture();
    await expect(waits.inspect(other, f.wait)).rejects.toMatchObject({
      code: "input_wait_not_found",
    });
    await expect(
      waits.createText(other, { scope, inputs: [f.reference] }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
    await expect(
      waits.inspect({ ...agent(), scopes: ["personal"] }, f.wait),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      contexts.prepare(owner, { ...request(f.wait), scope: "personal" }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
    await expect(
      waits.inspect(agent(), { ...f.wait, waitToken: "A".repeat(43) }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
    for (const inputs of [
      [],
      [f.reference, f.reference],
      Array.from({ length: 17 }, () => f.reference),
    ])
      await expect(
        waits.createText(agent(), { scope, inputs }),
      ).rejects.toMatchObject({ code: "invalid_input_wait" });
    await expect(
      waits.createText(agent(), {
        scope,
        inputs: [{ ...f.reference, revision: 2 }],
      }),
    ).rejects.toMatchObject({ code: "input_source_superseded" });
    await expect(
      waits.createText(owner, {
        scope,
        inputs: [f.reference],
        datasetId: "default",
      } as never),
    ).rejects.toMatchObject({ code: "invalid_input_wait" });
  });
  it("rejects timed audio-located captures and unsupported stored boundaries", async () => {
    const c = await source(owner, scope, text, true);
    await expect(
      waits.createText(owner, { scope, inputs: [c] }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
    const f = await fixture();
    await db.query(
      'UPDATE pcl_input_waits SET boundary=boundary||\'{"processorVersion":"text-future"}\'::jsonb WHERE id=$1',
      [f.wait.waitId],
    );
    await expect(waits.inspect(agent(), f.wait)).rejects.toMatchObject({
      code: "input_wait_not_found",
    });
  });
  it("reauthorizes live grants before exposing replacement or ready status", async () => {
    const f = await fixture(),
      client = randomUUID(),
      grant = randomUUID();
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES($1,'Synthetic','[]')",
      [client],
    );
    await db.query(
      "INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES($1,$2,$3,'[\"work\"]','[\"read\"]')",
      [grant, owner.ownerId, client],
    );
    const reader = { ...agent(), clientId: client, grantId: grant };
    await waits.inspect(reader, f.wait);
    await f.worker.processNext();
    const c = await prepared(f.wait, reader);
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"personal\"]' WHERE id=$1",
      [grant],
    );
    await expect(waits.inspect(reader, f.wait)).rejects.toMatchObject({
      code: "scope_denied",
    });
    await expect(contexts.validate(reader, readRef(c))).rejects.toMatchObject({
      code: "scope_denied",
    });
    await db.query("UPDATE oauth_grants SET revoked_at=now() WHERE id=$1", [
      grant,
    ]);
    await expect(contexts.continue(reader, readRef(c))).rejects.toMatchObject({
      code: "operation_denied",
    });
  });
  it("clears same-scope text waits on source deletion while preserving other scopes and accounts", async () => {
    const a = await fixture(),
      b = await fixture(),
      personal = await fixture(owner, "personal"),
      theirs = await fixture(other);
    await new MemoryService(db).deleteCapture(
      owner,
      a.reference.captureId,
      randomUUID(),
    );
    for (const f of [a, b])
      await expect(waits.inspect(agent(), f.wait)).rejects.toMatchObject({
        code: "input_wait_not_found",
      });
    expect((await waits.inspect(owner, personal.wait)).status).toBe(
      "processing",
    );
    expect((await waits.inspect(other, theirs.wait)).status).toBe("processing");
  });
  it("clips Context to wait expiry and hides details after expiry", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const w = new InputWaitService(db, { now, ttlMs: 1000 }),
      ref = await w.createText(agent(), { scope, inputs: [f.reference] }),
      c = await prepared(ref.reference);
    expect(c.expiresAt).toBe(ref.expiresAt);
    at = new Date(at.getTime() + 1000);
    expect(await w.inspect(agent(), ref.reference)).toEqual({
      status: "expired",
    });
    expect(await contexts.validate(agent(), readRef(c))).toEqual({
      status: "expired",
    });
  });
  it("rolls back Context publication if it crosses the wait deadline", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const w = await new InputWaitService(db, { now, ttlMs: 1000 }).createText(
      agent(),
      { scope, inputs: [f.reference] },
    );
    const crossing = hook(db, (sql) => {
      if (sql.includes("INSERT INTO pcl_context_reads"))
        at = new Date(at.getTime() + 1000);
    });
    await expect(
      new ContextService(crossing, { now }).prepare(
        agent(),
        request(w.reference),
      ),
    ).rejects.toMatchObject({ code: "context_expired_during_prepare" });
    expect(
      (await db.query("SELECT * FROM pcl_context_reads")).rows,
    ).toHaveLength(0);
  });
  it("measures the text boundary in budget and retains the at-least Memory gate", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const c = await prepared(f.wait);
    expect(c.approximateTokens).toBe(Array.from(JSON.stringify(c)).length);
    const small = await contexts.prepare(agent(), request(f.wait, 1));
    expect(small.status).toBe("prepared");
    if (small.status !== "prepared") throw Error();
    expect(small.context.coverage).toBe("insufficient_budget");
    expect(small.context.content).toBe("");
    const r = await contexts.prepare(agent(), {
      ...request(f.wait),
      requiredMemory: { ...c.selectedRefs[0], revision: 100 },
    });
    expect(r).toMatchObject({
      status: "processing",
      reason: "required_memory_not_reached",
    });
  });
  it("stores only hashed tokens and does not export live waits or install them in restored data", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const c = await prepared(f.wait),
      row = (
        await db.query(
          "SELECT token_hash,boundary FROM pcl_input_waits WHERE id=$1",
          [f.wait.waitId],
        )
      ).rows[0],
      req = (
        await db.query("SELECT request FROM pcl_context_reads WHERE id=$1", [
          c.contextId,
        ])
      ).rows[0];
    expect(row.token_hash).not.toBe(f.wait.waitToken);
    const stored = JSON.stringify([
      row,
      req,
      await waits.inspect(agent(), f.wait),
    ]);
    expect(stored).not.toContain(f.wait.waitToken);
    expect(stored).not.toContain(text);
    expect(stored).not.toMatch(/memorySequence|lease|model/i);
    const p = new PortabilityService(db),
      bundle = await p.export(owner);
    expect(
      bundle.files.map((f) => new TextDecoder().decode(f.bytes)).join(" "),
    ).not.toContain(f.wait.waitId);
    const restore = await p.restore(owner, bundle);
    expect(restore.active).toBe(false);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_input_waits WHERE dataset_id LIKE 'restore:%'",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("fences references across maintenance, resumed epoch and dataset changes", async () => {
    const f = await fixture(),
      m = new MaintenanceService(db),
      ticket = await m.enter(owner, { token: randomUUID(), epoch: 1 });
    await expect(waits.inspect(agent(), f.wait)).rejects.toMatchObject({
      code: "owner_maintenance",
    });
    await m.resume(owner, ticket);
    await expect(waits.inspect(agent(), f.wait)).rejects.toMatchObject({
      code: "input_wait_not_found",
    });
    const next = await waits.createText(owner, {
      scope,
      inputs: [f.reference],
    });
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'native-other')",
      [owner.ownerId],
    );
    await db.query(
      "UPDATE pcl_owner_routes SET active_dataset_id='native-other',write_epoch=write_epoch+1 WHERE owner_id=$1",
      [owner.ownerId],
    );
    await expect(waits.inspect(agent(), next.reference)).rejects.toMatchObject({
      code: "input_wait_not_found",
    });
  });
  it("bounds active text wait metadata without evicting existing references", async () => {
    const ref = await source(),
      created = [];
    for (let n = 0; n < 100; n++)
      created.push(await waits.createText(agent(), { scope, inputs: [ref] }));
    await expect(
      waits.createText(agent(), { scope, inputs: [ref] }),
    ).rejects.toMatchObject({ code: "input_wait_limit_exceeded" });
    expect((await waits.inspect(agent(), created[0].reference)).status).toBe(
      "processing",
    );
    at = new Date(at.getTime() + 86400001);
    await waits.createText(agent(), { scope, inputs: [ref] });
    expect((await db.query("SELECT * FROM pcl_input_waits")).rows).toHaveLength(
      1,
    );
  });
});
