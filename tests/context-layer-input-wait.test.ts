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
import { InputWaitService } from "../src/server/context-layer/input-wait";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { ContextService } from "../src/server/context-layer/context";
import { MemoryService } from "../src/server/context-layer/memory";
import { DomainError } from "../src/server/core";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";
import type { AudioTranscript } from "../src/shared/audio";
import type {
  InputWaitReference,
  PublishedContext,
} from "../src/shared/context-layer";

// Synthetic identities, bytes, transcripts and provider responses only.
let db: Database;
let owner: Actor;
let other: Actor;
let at: Date;
let waits: InputWaitService;
let contexts: ContextService;
const now = () => at;
const scope = "work";
const text = "合成人物甲于2026-10-16交付；客户名称不得公开。";
const transcript = (value = text): AudioTranscript => ({
  model: "synthetic-asr",
  segments: [{ text: value, startMs: 0, endMs: 1000, speakerLabel: "A" }],
});
const provider = () => ({
  understandingModel: "synthetic-understanding",
  transcribe: vi.fn(async () => transcript()),
  understand: vi.fn(async (t: AudioTranscript) => ({
    events: [
      {
        title: "合成讨论",
        summary: t.segments[0].text,
        evidence: [{ segmentIndex: 0, quote: t.segments[0].text }],
        observations: [
          {
            kind: "constraint" as const,
            subject: "合成项目",
            value: t.segments[0].text,
          },
        ],
      },
    ],
  })),
});
const agent = (clientId = "agent-a"): Actor => ({
  ...owner,
  clientId,
  scopes: [scope],
  operations: ["read"],
});
const readRef = (c: PublishedContext) => ({
  contextId: c.contextId,
  freshnessToken: c.freshnessToken,
});
function request(requiredInputs: InputWaitReference, budget = 16000) {
  return { scope, task: "继续原型交付", budget, requiredInputs };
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
  await db.query("DELETE FROM pcl_audio_worker_control");
  at = new Date("2026-10-11T00:00:00Z");
  const create = async (): Promise<Actor> => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
      [id, `${id}@example.test`],
    );
    return { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  };
  owner = await create();
  other = await create();
  waits = new InputWaitService(db, { now });
  contexts = new ContextService(db, { now });
});
async function fixture(sourceScope = scope, actor = owner) {
  const p = provider();
  const audio = new AudioService(db, p, { now });
  const source = await audio.ingest(actor, {
    bytes: new Uint8Array([1]),
    filename: "synthetic-private-title.wav",
    scope: sourceScope,
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const reference = { audioId: source.id, revision: source.revision };
  const wait = await waits.create(actor, {
    scope: sourceScope,
    inputs: [reference],
  });
  return {
    p,
    audio,
    source,
    reference,
    wait: wait.reference,
    worker: new AudioWorker(db, p, { now }),
  };
}
async function prepared(
  wait: InputWaitReference,
  actor = agent(),
): Promise<PublishedContext> {
  const result = await contexts.prepare(actor, request(wait));
  if (result.status !== "prepared")
    throw new Error("Synthetic source not ready");
  return result.context;
}

describe("fixed source processing waits and Context gates", () => {
  it("waits for every specified generation without expanding the fixed set", async () => {
    const first = await fixture();
    const second = await fixture();
    const wait = await waits.create(agent(), {
      scope,
      inputs: [first.reference, second.reference],
    });
    await first.worker.processNext();
    const halfway = await waits.inspect(agent(), wait.reference);
    expect(halfway).toMatchObject({
      status: "processing",
      progress: [{ status: "ready" }, { status: "processing" }],
    });
    expect(
      (await contexts.prepare(agent(), request(wait.reference))).status,
    ).toBe("processing");
    await first.worker.processNext();
    expect((await waits.inspect(agent(), wait.reference)).status).toBe("ready");
    expect((await prepared(wait.reference)).inputBoundary?.inputs).toEqual([
      first.reference,
      second.reference,
    ]);
  });
  it("can inspect and supersede an in-flight provider call without waiting for it or accepting its late result", async () => {
    const f = await fixture();
    let started!: () => void;
    const called = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const response = provider();
    f.p.understand.mockImplementationOnce(async (transcript) => {
      started();
      await gate;
      return response.understand(transcript);
    });
    const processing = f.worker.processNext();
    await called;
    expect((await waits.inspect(agent(), f.wait)).status).toBe("processing");
    await f.audio.reviseTranscript(owner, f.source.id, {
      baseRevision: 1,
      segments: transcript("更正：合成人物乙于2026-10-19交付。").segments,
      idempotencyKey: "in-flight-edit",
    });
    expect((await waits.inspect(agent(), f.wait)).status).toBe("superseded");
    release();
    await processing;
    expect((await db.query("SELECT id FROM pcl_objects")).rows).toHaveLength(0);
    const next = await waits.create(agent("agent-b"), {
      scope,
      inputs: [{ audioId: f.source.id, revision: 2 }],
    });
    expect((await waits.inspect(agent("agent-b"), next.reference)).status).toBe(
      "processing",
    );
    await f.worker.processNext();
    expect((await prepared(next.reference)).content).toContain("合成人物乙");
  });
  it("keeps processing references historical while rebuilding the latest independently corrected Memory", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const pack = await prepared(f.wait);
    const result = await f.audio.get(owner, f.source.id);
    const memory = new MemoryService(db);
    const assertion = await memory.getMemory(owner, result.memoryIds[1]);
    const correction = "用户补充：发布前须取得书面许可。";
    const cap = await memory.ingestCapture(owner, {
      scope,
      streamId: randomUUID(),
      sequence: 0,
      text: correction,
      occurredAt: null,
      speaker: "user",
      idempotencyKey: randomUUID(),
    });
    if (assertion.payload.kind !== "assertion")
      throw new Error("fixture assertion missing");
    const event = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "合成本人补充",
        text: correction,
        occurredAt: null,
        attribution: "user",
      },
      sourceRefs: [
        { captureId: cap.entityId, revision: cap.revision, quote: correction },
      ],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    await memory.commitMemory(owner, {
      objectId: assertion.id,
      baseRevision: assertion.revision,
      scope,
      payload: { ...assertion.payload, value: correction },
      sourceRefs: [],
      derivedFrom: [{ objectId: event.entityId, revision: event.revision }],
      idempotencyKey: randomUUID(),
    });
    const receipt = await waits.inspect(agent(), f.wait);
    expect(receipt.status).toBe("ready");
    if (receipt.status === "expired") throw new Error("fixture expired");
    expect(receipt.progress[0].memoryRefs).toContainEqual({
      objectId: assertion.id,
      revision: 1,
    });
    expect((await contexts.validate(agent(), readRef(pack))).status).toBe(
      "stale",
    );
    const latest = await contexts.continue(agent("agent-b"), readRef(pack));
    expect(latest.status).toBe("prepared");
    if (latest.status !== "prepared") throw new Error("fixture not ready");
    expect(latest.context.content).toContain(correction);
    expect(latest.context.selectedRefs).toContainEqual({
      objectId: assertion.id,
      revision: 2,
    });
  });
  it("does not supersede a wait after a no-op transcript correction", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const edit = await f.audio.reviseTranscript(owner, f.source.id, {
      baseRevision: 1,
      segments: transcript().segments,
      idempotencyKey: "no-op",
    });
    expect(edit.changed).toBe(false);
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    expect((await prepared(f.wait)).inputBoundary?.inputs).toEqual([
      f.reference,
    ]);
  });
  it("returns processing instead of an old Context before the specified audio creates any Memory", async () => {
    const f = await fixture();
    const result = await contexts.prepare(agent(), request(f.wait));
    expect(result).toMatchObject({
      status: "processing",
      reason: "required_inputs_not_ready",
      inputWait: { progress: [{ source: f.reference, status: "processing" }] },
    });
    expect(result).not.toHaveProperty("context");
    expect(
      (await db.query("SELECT id FROM pcl_context_reads")).rows,
    ).toHaveLength(0);
    for (let i = 0; i < 3; i++) await waits.inspect(agent(), f.wait);
    expect(f.p.transcribe).not.toHaveBeenCalled();
    expect(f.p.understand).not.toHaveBeenCalled();
    expect(
      (await db.query("SELECT id FROM pcl_audio_invocations")).rows,
    ).toHaveLength(0);
  });
  it("lets another authorized Agent read subsequently committed Memory without waiting for the State worker", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const receipt = await waits.inspect(agent("agent-b"), f.wait);
    expect(receipt).toMatchObject({
      status: "ready",
      progress: [{ result: "memory_created" }],
    });
    if (receipt.status === "expired") throw new Error("fixture expired");
    expect(receipt.progress[0].memoryRefs?.length).toBeGreaterThan(0);
    const pack = await prepared(f.wait, agent("agent-b"));
    expect(pack.content).toContain(text);
    expect(pack.inputBoundary?.inputs).toEqual([f.reference]);
    expect(await contexts.validate(agent("agent-b"), readRef(pack))).toEqual({
      status: "current",
    });
  });
  it("does not expand the wait when later same-scope audio arrives, while keeping the new unknown visible", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const before = await prepared(f.wait);
    await fixture();
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    expect((await contexts.validate(agent(), readRef(before))).status).toBe(
      "stale",
    );
    const after = await prepared(f.wait);
    expect(after.inputBoundary?.inputs).toEqual([f.reference]);
    expect(after.coverage).toBe("partial");
    expect(after.unknowns.join(" ")).toMatch(/录音|理解/);
  });
  it("invalidates the old generation and requires an explicit replacement wait before Agent B can continue", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const old = await prepared(f.wait);
    const corrected = "合成人物乙于2026-10-19交付；客户名称不得公开。";
    await f.audio.reviseTranscript(owner, f.source.id, {
      baseRevision: 1,
      segments: transcript(corrected).segments,
      idempotencyKey: "correction",
    });
    expect(await contexts.validate(agent(), readRef(old))).toEqual({
      status: "stale",
    });
    const prior = await contexts.continue(agent("agent-b"), readRef(old));
    expect(prior).toMatchObject({
      status: "superseded",
      inputWait: {
        progress: [{ replacement: { audioId: f.source.id, revision: 2 } }],
      },
    });
    expect(prior).not.toHaveProperty("context");
    await f.worker.processNext();
    expect(
      (await contexts.continue(agent("agent-b"), readRef(old))).status,
    ).toBe("superseded");
    const next = await waits.create(agent("agent-b"), {
      scope,
      inputs: [{ audioId: f.source.id, revision: 2 }],
    });
    const continued = await contexts.continue(agent("agent-b"), {
      ...readRef(old),
      requiredInputs: next.reference,
    });
    expect(continued.status).toBe("prepared");
    if (continued.status !== "prepared")
      throw new Error("fixture not prepared");
    expect(continued.context.content).toContain(corrected);
    expect(continued.context.content).not.toContain("合成人物甲");
    expect(continued.context.content).not.toContain("2026-10-16");
    expect(continued.context.inputBoundary?.inputs[0].revision).toBe(2);
    expect(f.p.transcribe).toHaveBeenCalledTimes(1);
  });
  it("keeps a transient failed attempt processing until its retry commits, reusing the ASR checkpoint", async () => {
    const f = await fixture();
    f.p.understand.mockRejectedValueOnce(
      new DomainError(503, "fixture", "provider_unavailable"),
    );
    await f.worker.processNext();
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "processing",
      progress: [
        {
          reason: "processing_retry_scheduled",
          resumeAt: "2026-10-11T00:00:10.000Z",
        },
      ],
    });
    expect((await contexts.prepare(agent(), request(f.wait))).status).toBe(
      "processing",
    );
    at = new Date(at.getTime() + 11000);
    await f.worker.processNext();
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    expect(f.p.transcribe).toHaveBeenCalledTimes(1);
  });
  it("keeps quota deferral processing and finishes after the next billing month without a new input generation", async () => {
    at = new Date("2026-10-31T23:59:50Z");
    const f = await fixture();
    const worker = new AudioWorker(db, f.p, { now, monthlyCallLimit: 1 });
    await worker.processNext();
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "processing",
      progress: [
        { reason: "processing_deferred", resumeAt: "2026-11-01T00:00:00.000Z" },
      ],
    });
    at = new Date("2026-11-01T00:00:00Z");
    await worker.processNext();
    expect((await waits.inspect(agent(), f.wait)).status).toBe("ready");
    expect(f.p.transcribe).toHaveBeenCalledTimes(1);
  });
  it("returns a permanent failure as blocked with no provider details or Context body", async () => {
    const f = await fixture();
    f.p.understand.mockRejectedValueOnce(
      new DomainError(502, "secret fixture", "provider_rejected"),
    );
    await f.worker.processNext();
    const result = await contexts.prepare(agent(), request(f.wait));
    expect(result).toMatchObject({
      status: "blocked",
      inputWait: { progress: [{ reason: "processing_failed" }] },
    });
    expect(result).not.toHaveProperty("context");
    expect(JSON.stringify(result)).not.toContain("secret fixture");
  });
  it("allows legitimate zero extraction to finish without inventing a Memory commit or claiming no real-world tasks", async () => {
    const f = await fixture();
    f.p.understand.mockResolvedValueOnce({ events: [] });
    await f.worker.processNext();
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "ready",
      progress: [{ result: "no_memory", memoryRefs: [] }],
    });
    expect((await db.query("SELECT id FROM pcl_objects")).rows).toHaveLength(0);
    const pack = await prepared(f.wait);
    expect(pack.coverage).toBe("partial");
    expect(pack.unknowns.join(" ")).toContain("不表示现实中没有事项");
  });
  it("does not publish required-input Context for audio without usable speech", async () => {
    const f = await fixture();
    f.p.transcribe.mockResolvedValueOnce({ model: "synthetic", segments: [] });
    await f.worker.processNext();
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "blocked",
      progress: [{ reason: "no_usable_audio" }],
    });
    expect((await contexts.prepare(agent(), request(f.wait))).status).toBe(
      "blocked",
    );
    expect(f.p.understand).not.toHaveBeenCalled();
  });
  it("distinguishes an explicitly selected withdrawn generation from its superseded predecessor", async () => {
    const f = await fixture();
    await f.worker.processNext();
    await f.audio.reviseTranscript(owner, f.source.id, {
      baseRevision: 1,
      segments: [],
      idempotencyKey: "withdraw",
    });
    expect((await waits.inspect(agent(), f.wait)).status).toBe("superseded");
    const next = await waits.create(agent(), {
      scope,
      inputs: [{ audioId: f.source.id, revision: 2 }],
    });
    expect(await waits.inspect(agent(), next.reference)).toMatchObject({
      status: "blocked",
      progress: [{ reason: "source_withdrawn" }],
    });
  });
  it("does not treat possession of a token as cross-account or cross-scope authority", async () => {
    const f = await fixture();
    await expect(waits.inspect(other, f.wait)).rejects.toMatchObject({
      code: "input_wait_not_found",
    });
    await expect(
      waits.inspect({ ...agent(), scopes: ["personal"] }, f.wait),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      contexts.prepare(owner, { ...request(f.wait), scope: "personal" }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
    await expect(
      waits.create(other, { scope, inputs: [f.reference] }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
    await expect(
      waits.inspect(agent(), { ...f.wait, waitToken: "A".repeat(43) }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
  });
  it("rechecks the live OAuth grant before exposing status, replacement details or a prepared Context", async () => {
    const f = await fixture();
    const client = randomUUID();
    const grant = randomUUID();
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES($1,'Synthetic','[]')",
      [client],
    );
    await db.query(
      "INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES($1,$2,$3,'[\"work\"]','[\"read\"]')",
      [grant, owner.ownerId, client],
    );
    const actor = { ...agent(), clientId: client, grantId: grant };
    await waits.inspect(actor, f.wait);
    await f.worker.processNext();
    const pack = await prepared(f.wait, actor);
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"personal\"]' WHERE id=$1",
      [grant],
    );
    await expect(waits.inspect(actor, f.wait)).rejects.toMatchObject({
      code: "scope_denied",
    });
    await expect(contexts.validate(actor, readRef(pack))).rejects.toMatchObject(
      { code: "scope_denied" },
    );
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"work\"]',operations='[\"propose\"]' WHERE id=$1",
      [grant],
    );
    await expect(
      waits.create(actor, { scope, inputs: [f.reference] }),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await db.query("UPDATE oauth_grants SET revoked_at=now() WHERE id=$1", [
      grant,
    ]);
    await expect(contexts.continue(actor, readRef(pack))).rejects.toMatchObject(
      { code: "operation_denied" },
    );
  });
  it("rejects stale versions, duplicates, excessive sets and unsupported client fields", async () => {
    const f = await fixture();
    for (const inputs of [
      [],
      [f.reference, f.reference],
      Array.from({ length: 17 }, () => f.reference),
    ])
      await expect(
        waits.create(agent(), { scope, inputs }),
      ).rejects.toMatchObject({ code: "invalid_input_wait" });
    await expect(
      waits.create(agent(), {
        scope,
        inputs: [{ ...f.reference, revision: 2 }],
      }),
    ).rejects.toMatchObject({ code: "input_source_superseded" });
    await expect(
      waits.create(agent(), { scope: "personal", inputs: [f.reference] }),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      waits.create(owner, { scope: "personal", inputs: [f.reference] }),
    ).rejects.toMatchObject({ code: "input_wait_not_found" });
    await expect(
      waits.inspect(agent(), {
        ...f.wait,
        priority: 100,
      } as InputWaitReference),
    ).rejects.toMatchObject({ code: "invalid_input_wait" });
  });
  it("clips Context validity to the wait expiry and returns expired without source details", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const short = new InputWaitService(db, { now, ttlMs: 1000 });
    const wait = await short.create(agent(), { scope, inputs: [f.reference] });
    const pack = await prepared(wait.reference);
    expect(pack.expiresAt).toBe(wait.expiresAt);
    at = new Date(at.getTime() + 1000);
    expect(await waits.inspect(agent(), wait.reference)).toEqual({
      status: "expired",
    });
    expect(await contexts.validate(agent(), readRef(pack))).toEqual({
      status: "expired",
    });
    expect(await contexts.continue(agent(), readRef(pack))).toEqual({
      status: "expired",
      reason: "required_inputs_not_ready",
      inputWait: { status: "expired" },
    });
  });
  it("stores only hashed tokens and source references, never audio names, text or global counters", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const pack = await prepared(f.wait);
    const saved = (
      await db.query<{ token_hash: string; boundary: unknown }>(
        "SELECT token_hash,boundary FROM pcl_input_waits WHERE id=$1",
        [f.wait.waitId],
      )
    ).rows[0];
    expect(saved.token_hash).not.toBe(f.wait.waitToken);
    const contextRequest = (
      await db.query<{ request: unknown }>(
        "SELECT request FROM pcl_context_reads WHERE id=$1",
        [pack.contextId],
      )
    ).rows[0].request;
    const serialized = JSON.stringify([
      saved,
      contextRequest,
      await waits.inspect(agent(), f.wait),
    ]);
    expect(serialized).not.toContain(f.wait.waitToken);
    expect(serialized).not.toContain(text);
    expect(serialized).not.toContain("synthetic-private-title");
    expect(serialized).not.toMatch(/sequence|lifecycleRevision|lease|model/i);
  });
  it("clears deleted source wait metadata in its scope and preserves other scopes and accounts", async () => {
    const f = await fixture();
    const personal = await fixture("personal");
    const theirs = await fixture(scope, other);
    await f.audio.remove(owner, f.source.id);
    await expect(waits.inspect(agent(), f.wait)).rejects.toMatchObject({
      code: "input_wait_not_found",
    });
    expect((await waits.inspect(owner, personal.wait)).status).toBe(
      "processing",
    );
    expect((await waits.inspect(other, theirs.wait)).status).toBe("processing");
    expect(
      (
        await db.query("SELECT id FROM pcl_input_waits WHERE id=$1", [
          f.wait.waitId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
  it("does not call a completed source ready after its produced evidence and Memory have been deleted", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const pack = await prepared(f.wait);
    const processed = await f.audio.get(owner, f.source.id);
    await new MemoryService(db).deleteCapture(
      owner,
      processed.captureIds[0],
      "delete-evidence",
    );
    expect(await waits.inspect(agent(), f.wait)).toMatchObject({
      status: "blocked",
      progress: [{ reason: "processing_output_unavailable" }],
    });
    expect((await contexts.prepare(agent(), request(f.wait))).status).toBe(
      "blocked",
    );
    await expect(
      contexts.validate(agent(), readRef(pack)),
    ).rejects.toMatchObject({ code: "context_not_found" });
  });
  it("does not bless legacy or different-processor completion without an explicit verified result identity", async () => {
    const f = await fixture();
    await f.worker.processNext();
    for (const sql of [
      "UPDATE pcl_audio SET processor_version='audio-v1'",
      "UPDATE pcl_audio SET processor_version='audio-v3',result_kind=NULL",
    ]) {
      await db.query(sql);
      expect(await waits.inspect(agent(), f.wait)).toMatchObject({
        status: "blocked",
        progress: [{ reason: "processing_result_unverified" }],
      });
    }
  });
  it("measures the fixed boundary in the whole published budget and never emits a successful truncated pack", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const pack = await prepared(f.wait);
    expect(pack.approximateTokens).toBe(
      Array.from(JSON.stringify(pack)).length,
    );
    const small = await contexts.prepare(agent(), request(f.wait, 1));
    expect(small.status).toBe("prepared");
    if (small.status !== "prepared") throw new Error("fixture processing");
    expect(small.context.coverage).toBe("insufficient_budget");
    expect(small.context.content).toBe("");
  });
  it("retains the existing at-least Memory gate after the input processing gate passes", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const processed = await f.audio.get(owner, f.source.id);
    expect(
      await contexts.prepare(agent(), {
        ...request(f.wait),
        requiredMemory: { objectId: processed.memoryIds[0], revision: 2 },
      }),
    ).toEqual({ status: "processing", reason: "required_memory_not_reached" });
  });
  it("rolls back publication if the input wait expires during assembly", async () => {
    const f = await fixture();
    await f.worker.processNext();
    const short = new InputWaitService(db, { now, ttlMs: 1000 });
    const wait = await short.create(agent(), { scope, inputs: [f.reference] });
    const crossing = (source: Database): Database => ({
      async query<T>(sql: string, params?: unknown[]) {
        const result = await source.query<T>(sql, params);
        if (/INSERT INTO pcl_context_reads/.test(sql))
          at = new Date(at.getTime() + 1000);
        return result;
      },
      transaction(fn) {
        return source.transaction((tx) => fn(crossing(tx)));
      },
    });
    await expect(
      new ContextService(crossing(db), { now }).prepare(
        agent(),
        request(wait.reference),
      ),
    ).rejects.toMatchObject({ code: "context_expired_during_prepare" });
    expect(
      (await db.query("SELECT id FROM pcl_context_reads")).rows,
    ).toHaveLength(0);
  });
  it("rejects unbounded or zero wait lifetimes", () => {
    for (const ttlMs of [0, -1, Infinity, 604800001])
      expect(() => new InputWaitService(db, { ttlMs })).toThrow(
        "Invalid input wait TTL",
      );
  });
});
