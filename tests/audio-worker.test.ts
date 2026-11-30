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
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { MemoryService } from "../src/server/context-layer/memory";
import { DomainError } from "../src/server/core";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";
import type { AudioProvider, AudioTranscript } from "../src/shared/audio";

let db: Database;
let at: Date;
let owner: Actor;
let other: Actor;
const now = () => at;
const text = "合成原型在周五交付。";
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
        observations: [],
      },
    ],
  })),
});
function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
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
  await db.query("DELETE FROM pcl_audio_worker_control");
  at = new Date("2026-10-10T00:00:00Z");
  const create = async (): Promise<Actor> => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [id, `${id}@example.test`],
    );
    return { ownerId: id, scopes: ["all"], operations: ["manage", "read"] };
  };
  owner = await create();
  other = await create();
});
async function ingest(p: AudioProvider, actor = owner, scope = "work") {
  return new AudioService(db, p, { now }).ingest(actor, {
    bytes: new Uint8Array([1, 2, 3]),
    filename: "synthetic.wav",
    scope,
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
}
async function ledger(actor = owner) {
  return (
    await db.query<{
      id: string;
      stage: string;
      status: string;
      period: string;
    }>(
      "SELECT id,stage,status,period FROM pcl_audio_invocations WHERE owner_id=$1 ORDER BY reserved_at,id",
      [actor.ownerId],
    )
  ).rows;
}
async function queue(actor = owner) {
  return (
    await db.query<{
      status: string;
      revision: number;
      error_code: string | null;
    }>(
      "SELECT status,revision,error_code FROM pcl_audio_work WHERE owner_id=$1 AND dataset_id='default' ORDER BY queued_turn",
      [actor.ownerId],
    )
  ).rows;
}

describe("durable audio processing with call-unit limits", () => {
  it("requires an identified model and bounded shared configuration before automatic processing", () => {
    const p = provider();
    expect(
      () => new AudioWorker(db, { ...p, understandingModel: undefined }),
    ).toThrow("Invalid audio worker configuration");
    for (const options of [
      { monthlyCallLimit: 10001 },
      { monthlyCallLimit: -1 },
      { maxConcurrent: 9 },
      { maxConcurrent: 0 },
      { leaseMs: 0 },
    ])
      expect(() => new AudioWorker(db, p, options)).toThrow(
        "Invalid audio worker configuration",
      );
  });
  it("rolls back tentative Memory if the lease expires during publication", async () => {
    const p = provider();
    const audio = await ingest(p);
    let expired = false;
    const crossesExpiry = (source: Database): Database => ({
      async query<T>(sql: string, params?: unknown[]) {
        const result = await source.query<T>(sql, params);
        if (!expired && /INSERT INTO pcl_jobs/.test(sql)) {
          expired = true;
          at = new Date(at.getTime() + 600001);
        }
        return result;
      },
      transaction(fn) {
        return source.transaction((tx) => fn(crossesExpiry(tx)));
      },
    });
    await new AudioWorker(crossesExpiry(db), p, { now }).processNext();
    expect((await db.query("SELECT id FROM pcl_captures")).rows).toHaveLength(
      0,
    );
    expect((await db.query("SELECT id FROM pcl_objects")).rows).toHaveLength(0);
    expect((await new AudioService(db, p).get(owner, audio.id)).status).toBe(
      "processing",
    );
    expect(await ledger()).toHaveLength(2);
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    expect((await worker.getProgress(owner, audio.id)).status).toBe(
      "processed",
    );
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(p.understand).toHaveBeenCalledTimes(2);
  });
  it("cannot send when invocation reservation fails", async () => {
    const p = provider();
    await ingest(p);
    const broken = (source: Database): Database => ({
      query(sql, params) {
        if (/INSERT INTO pcl_audio_invocations/.test(sql))
          throw new Error("Synthetic reservation failure");
        return source.query(sql, params);
      },
      transaction(fn) {
        return source.transaction((tx) => fn(broken(tx)));
      },
    });
    await new AudioWorker(broken(db), p, { now }).processNext();
    expect(p.transcribe).not.toHaveBeenCalled();
    expect(await ledger()).toHaveLength(0);
    expect((await queue())[0].status).toBe("retry_scheduled");
  });
  it("keeps sent units when Memory commit rolls back, then reuses ASR on retry", async () => {
    const p = provider();
    const audio = await ingest(p);
    const broken = (source: Database): Database => ({
      query(sql, params) {
        if (/INSERT INTO pcl_jobs/.test(sql))
          throw new Error("Synthetic outbox failure");
        return source.query(sql, params);
      },
      transaction(fn) {
        return source.transaction((tx) => fn(broken(tx)));
      },
    });
    const worker = new AudioWorker(broken(db), p, { now });
    await worker.processNext();
    expect(await worker.getProgress(owner, audio.id)).toMatchObject({
      status: "retry_scheduled",
      reason: "audio_commit_failed",
    });
    expect((await db.query("SELECT id FROM pcl_captures")).rows).toHaveLength(
      0,
    );
    expect((await db.query("SELECT id FROM pcl_objects")).rows).toHaveLength(0);
    expect(await ledger()).toHaveLength(2);
    at = new Date("2026-10-10T00:00:10Z");
    await new AudioWorker(db, p, { now }).processNext();
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(p.understand).toHaveBeenCalledTimes(2);
    expect(await ledger()).toHaveLength(3);
    expect((await worker.getProgress(owner, audio.id)).status).toBe(
      "processed",
    );
  });
  it("invalidates a previously published pack when processing ends without usable speech", async () => {
    const p = provider();
    p.transcribe.mockResolvedValue({ model: "synthetic-asr", segments: [] });
    await ingest(p);
    const context = new ContextService(db, { now });
    const before = await context.prepare(owner, {
      scope: "work",
      task: "继续合成任务",
      budget: 16000,
    });
    if (before.status !== "prepared")
      throw new Error("Synthetic fixture not prepared");
    const read = {
      contextId: before.context.contextId,
      freshnessToken: before.context.freshnessToken,
    };
    await new AudioWorker(db, p, { now }).processNext();
    expect((await context.validate(owner, read)).status).toBe("stale");
    const after = await context.continue(owner, read);
    if (after.status !== "prepared")
      throw new Error("Synthetic continuation not prepared");
    expect(after.context.coverage).toBe("partial");
    expect(after.context.unknowns.join()).toContain("不能推断现实中没有事项");
  });
  it("does not attach an old provider failure to a corrected generation", async () => {
    const p = provider();
    const entered = gate<void>();
    const pending = gate<void>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      await pending.promise;
      throw new DomainError(502, "Private failure", "provider_rate_limited");
    });
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    const oldRun = worker.processNext();
    await entered.promise;
    try {
      await new AudioService(db, p, { now }).reviseTranscript(owner, audio.id, {
        baseRevision: 1,
        segments: transcript("合成项目改为周一交付。").segments,
        idempotencyKey: "correct-failure",
      });
      await new AudioWorker(db, p, { now }).processNext();
    } finally {
      pending.resolve();
      await oldRun;
    }
    expect(await worker.getProgress(owner, audio.id)).toMatchObject({
      revision: 2,
      status: "processed",
      reason: null,
    });
    expect(
      (await ledger()).filter((c) => c.status === "failed_unknown"),
    ).toHaveLength(1);
    expect((await new AudioService(db, p).get(owner, audio.id)).attempts).toBe(
      1,
    );
  });
  it("removes queue and invocation metadata when the account is deleted", async () => {
    const p = provider();
    await ingest(p);
    await new AudioWorker(db, p, { now }).processNext();
    expect(await ledger()).toHaveLength(2);
    await db.query("DELETE FROM users WHERE id=$1", [owner.ownerId]);
    expect(await ledger()).toHaveLength(0);
    expect(await queue()).toHaveLength(0);
  });
  it("atomically saves audio and queue, rolling back both if enqueue fails", async () => {
    const broken = (source: Database): Database => ({
      query(sql, params) {
        if (/INSERT INTO pcl_audio_work/.test(sql))
          throw new Error("Synthetic enqueue failure");
        return source.query(sql, params);
      },
      transaction(fn) {
        return source.transaction((tx) => fn(broken(tx)));
      },
    });
    await expect(
      new AudioService(broken(db), provider()).ingest(owner, {
        bytes: new Uint8Array([1]),
        filename: "synthetic.wav",
        scope: "work",
        occurredAt: null,
        idempotencyKey: "rollback",
      }),
    ).rejects.toThrow("Synthetic enqueue failure");
    expect((await db.query("SELECT id FROM pcl_audio")).rows).toHaveLength(0);
    expect(await queue()).toHaveLength(0);
  });
  it("consumes one unit per stage and finishes exactly once", async () => {
    const p = provider();
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    expect(await worker.processNext()).toBe(true);
    expect(await worker.processNext()).toBe(false);
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(p.understand).toHaveBeenCalledTimes(1);
    expect(await worker.getProgress(owner, audio.id)).toEqual({
      audioId: audio.id,
      revision: 1,
      status: "processed",
      reason: null,
      resumeAt: null,
    });
    const calls = await ledger();
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.id)).size).toBe(2);
    expect(calls.every((c) => c.status === "returned")).toBe(true);
    expect(
      (await new AudioService(db, p).get(owner, audio.id)).processingResult,
    ).toBe("memory_created");
    expect(
      (await new AudioService(db, p).history(owner, audio.id))[0]
        .processingResult,
    ).toBe("memory_created");
  });
  it("defers before any send without failure attempts and does not block State", async () => {
    const p = provider();
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now, monthlyCallLimit: 0 });
    await worker.processNext();
    expect(await worker.processNext()).toBe(false);
    expect(p.transcribe).not.toHaveBeenCalled();
    expect(await ledger()).toHaveLength(0);
    expect((await new AudioService(db, p).get(owner, audio.id)).attempts).toBe(
      0,
    );
    expect(await worker.getProgress(owner, audio.id)).toMatchObject({
      status: "deferred",
      reason: "audio_budget_paused",
      resumeAt: "2026-11-01T00:00:00.000Z",
    });
    await new MemoryService(db).ingestCapture(owner, {
      streamId: "synthetic",
      sequence: 0,
      scope: "work",
      text: "合成文字",
      occurredAt: null,
      speaker: "user",
      idempotencyKey: "text",
    });
    expect(await new StateService(db, { now }).processPending()).toBe(true);
  });
  it("retains ASR across quota pause and resumes only understanding in the next UTC month", async () => {
    const p = provider();
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now, monthlyCallLimit: 1 });
    await worker.processNext();
    const partial = await new AudioService(db, p).get(owner, audio.id);
    expect(partial.transcript).toEqual(transcript());
    expect(partial.attempts).toBe(0);
    expect(p.understand).not.toHaveBeenCalled();
    expect(await ledger()).toHaveLength(1);
    at = new Date("2026-10-31T23:59:59Z");
    expect(await worker.processNext()).toBe(false);
    at = new Date("2026-11-01T00:00:00Z");
    expect(
      await new AudioWorker(db, p, { now, monthlyCallLimit: 1 }).processNext(),
    ).toBe(true);
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(p.understand).toHaveBeenCalledTimes(1);
    expect((await ledger()).map((c) => c.period).sort()).toEqual([
      "2026-10",
      "2026-11",
    ]);
    expect((await worker.getProgress(owner, audio.id)).status).toBe(
      "processed",
    );
  });
  it("finishes empty legal ASR without creating sources or Memory and preserves a Context gap", async () => {
    const p = provider();
    p.transcribe.mockResolvedValue({ model: "synthetic-asr", segments: [] });
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    expect(await worker.processNext()).toBe(false);
    expect(p.understand).not.toHaveBeenCalled();
    expect((await worker.getProgress(owner, audio.id)).status).toBe(
      "no_usable_audio",
    );
    expect((await db.query("SELECT id FROM pcl_captures")).rows).toHaveLength(
      0,
    );
    expect((await db.query("SELECT id FROM pcl_objects")).rows).toHaveLength(0);
    expect(
      (
        await db.query<{ sequence: number }>(
          "SELECT sequence FROM pcl_heads WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0].sequence,
    ).toBe(0);
    expect(
      (
        await new StateService(db, { now }).getState(owner, "work")
      ).unknowns.join(),
    ).toContain("不能推断现实中没有事项");
  });
  it("finishes zero events with stable source evidence but no invented Memory", async () => {
    const p = provider();
    p.understand.mockResolvedValue({ events: [] });
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    expect(await worker.processNext()).toBe(false);
    expect((await worker.getProgress(owner, audio.id)).status).toBe(
      "no_memory",
    );
    expect((await db.query("SELECT id FROM pcl_captures")).rows).toHaveLength(
      1,
    );
    expect((await db.query("SELECT id FROM pcl_objects")).rows).toHaveLength(0);
    expect(
      (
        await new StateService(db, { now }).getState(owner, "work")
      ).unknowns.join(),
    ).toContain("不表示现实中没有事项");
  });
  it("stops malformed schema without confusing it with a legal zero result", async () => {
    const p = provider();
    p.transcribe.mockResolvedValue({
      model: "synthetic-asr",
      segments: [{ ...transcript().segments[0], endMs: 0 }],
    });
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    expect(await worker.getProgress(owner, audio.id)).toMatchObject({
      status: "failed",
      reason: "invalid_transcript",
    });
    at = new Date("2026-11-01T00:00:00Z");
    expect(await worker.processNext()).toBe(false);
    expect(p.transcribe).toHaveBeenCalledTimes(1);
  });
  it("retains unknown sent units and stops retrying after three failures with backoff", async () => {
    const p = provider();
    p.transcribe.mockRejectedValue(
      new DomainError(502, "Private body", "provider_timeout"),
    );
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    expect(await worker.getProgress(owner, audio.id)).toMatchObject({
      status: "retry_scheduled",
      reason: "provider_timeout",
      resumeAt: "2026-10-10T00:00:10.000Z",
    });
    expect(await worker.processNext()).toBe(false);
    at = new Date("2026-10-10T00:00:10Z");
    await worker.processNext();
    at = new Date("2026-10-10T00:00:29Z");
    expect(await worker.processNext()).toBe(false);
    at = new Date("2026-10-10T00:00:30Z");
    await worker.processNext();
    expect((await worker.getProgress(owner, audio.id)).status).toBe("failed");
    expect(await worker.processNext()).toBe(false);
    expect(p.transcribe).toHaveBeenCalledTimes(3);
    expect((await ledger()).every((c) => c.status === "failed_unknown")).toBe(
      true,
    );
  });
  it("reuses successful ASR when understanding fails transiently", async () => {
    const p = provider();
    p.understand.mockRejectedValueOnce(
      new DomainError(502, "Private", "provider_rate_limited"),
    );
    await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    at = new Date("2026-10-10T00:00:10Z");
    await worker.processNext();
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(p.understand).toHaveBeenCalledTimes(2);
    expect(await ledger()).toHaveLength(3);
  });
  it("rejects inconsistent shared quota or model configuration", async () => {
    const p = provider();
    await new AudioWorker(db, p, { now, monthlyCallLimit: 1 }).initialize();
    await expect(
      new AudioWorker(db, p, { now, monthlyCallLimit: 2 }).initialize(),
    ).rejects.toMatchObject({ code: "audio_worker_config_mismatch" });
    await expect(
      new AudioWorker(
        db,
        { ...p, understandingModel: "different" },
        { now, monthlyCallLimit: 1 },
      ).initialize(),
    ).rejects.toMatchObject({ code: "audio_worker_config_mismatch" });
  });
  it("enforces a global active-lease limit across worker instances", async () => {
    const p = provider();
    const entered = gate<void>();
    const pending = gate<AudioTranscript>();
    p.transcribe.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    await ingest(p);
    await ingest(p, other);
    const worker = new AudioWorker(db, p, { now, maxConcurrent: 1 });
    // Select a deterministic first owner; both remain valid independent of UUID ordering.
    const firstRun = worker.processNext();
    await entered.promise;
    try {
      expect(
        await new AudioWorker(db, p, { now, maxConcurrent: 1 }).processNext(),
      ).toBe(false);
    } finally {
      pending.resolve(transcript());
      await firstRun;
    }
    expect(await worker.processNext()).toBe(true);
    expect(p.transcribe).toHaveBeenCalledTimes(2);
  });
  it("limits one active source per owner while another owner can run", async () => {
    const p = provider();
    const entered = gate<void>();
    const pending = gate<AudioTranscript>();
    p.transcribe.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    await ingest(p);
    await ingest(p);
    const worker = new AudioWorker(db, p, { now, maxConcurrent: 2 });
    const run = worker.processNext();
    await entered.promise;
    try {
      expect(
        await new AudioWorker(db, p, { now, maxConcurrent: 2 }).processNext(),
      ).toBe(false);
      await ingest(p, other);
      expect(
        await new AudioWorker(db, p, { now, maxConcurrent: 2 }).processNext(),
      ).toBe(true);
    } finally {
      pending.resolve(transcript());
      await run;
    }
    expect(await worker.processNext()).toBe(true);
  });
  it("fences a corrected version while the old understanding call returns late", async () => {
    const p = provider();
    const entered = gate<void>();
    const pending = gate<Awaited<ReturnType<typeof p.understand>>>();
    p.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now, maxConcurrent: 1 });
    const oldRun = worker.processNext();
    await entered.promise;
    const updated = "合成原型改为下周一交付。";
    try {
      await new AudioService(db, p, { now }).reviseTranscript(owner, audio.id, {
        baseRevision: 1,
        segments: transcript(updated).segments,
        idempotencyKey: "correct",
      });
      expect(
        await new AudioWorker(db, p, { now, maxConcurrent: 1 }).processNext(),
      ).toBe(true);
    } finally {
      pending.resolve({
        events: [
          {
            title: "旧表达",
            summary: text,
            evidence: [{ segmentIndex: 0, quote: text }],
            observations: [],
          },
        ],
      });
      await oldRun;
    }
    const current = await new AudioService(db, p).get(owner, audio.id);
    expect(current.revision).toBe(2);
    expect(current.status).toBe("completed");
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(p.understand).toHaveBeenCalledTimes(2);
    const memories = await new MemoryService(db).listMemory(owner, "work");
    expect(JSON.stringify(memories)).toContain(updated);
    expect(JSON.stringify(memories)).not.toContain("旧表达");
    expect(
      (await db.query("SELECT sequence FROM pcl_jobs WHERE scope IS NULL"))
        .rows,
    ).toHaveLength(0);
    expect(
      (await ledger()).filter(
        (c) => c.stage === "understand" && c.status === "returned",
      ),
    ).toHaveLength(2);
  });
  it("settles an expired invocation but cannot overwrite the replacement's quota pause", async () => {
    const p = provider();
    const entered = gate<void>();
    const pending = gate<AudioTranscript>();
    p.transcribe.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, {
      now,
      leaseMs: 1000,
      monthlyCallLimit: 1,
    });
    const oldRun = worker.processNext();
    await entered.promise;
    try {
      at = new Date(at.getTime() + 1001);
      await new AudioWorker(db, p, {
        now,
        leaseMs: 1000,
        monthlyCallLimit: 1,
      }).processNext();
    } finally {
      pending.resolve(transcript());
      await oldRun;
    }
    expect(await worker.getProgress(owner, audio.id)).toMatchObject({
      status: "deferred",
      reason: "audio_budget_paused",
    });
    expect(p.understand).not.toHaveBeenCalled();
    expect(await ledger()).toHaveLength(1);
    expect((await ledger())[0].status).toBe("returned");
    expect(
      (await new AudioService(db, p).get(owner, audio.id)).transcript,
    ).toBeNull();
  });
  it("does not recreate deleted audio or refund its potentially billed invocation", async () => {
    const p = provider();
    const entered = gate<void>();
    const pending = gate<AudioTranscript>();
    p.transcribe.mockImplementationOnce(async () => {
      entered.resolve();
      return pending.promise;
    });
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    const run = worker.processNext();
    await entered.promise;
    try {
      await new AudioService(db, p).remove(owner, audio.id);
    } finally {
      pending.resolve(transcript());
      await run;
    }
    expect(await queue()).toHaveLength(0);
    expect((await db.query("SELECT id FROM pcl_audio")).rows).toHaveLength(0);
    expect(await ledger()).toHaveLength(1);
    expect(p.understand).not.toHaveBeenCalled();
  });
  it("isolates source progress and rechecks live OAuth grants", async () => {
    const p = provider();
    const audio = await ingest(p);
    const worker = new AudioWorker(db, p, { now });
    await expect(worker.getProgress(other, audio.id)).rejects.toMatchObject({
      code: "audio_not_found",
    });
    await expect(
      worker.getProgress({ ...owner, scopes: ["personal"] }, audio.id),
    ).rejects.toMatchObject({ code: "scope_denied" });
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
    const reader = {
      ...owner,
      clientId: client,
      grantId: grant,
      scopes: ["work"],
      operations: ["read"] as Actor["operations"],
    };
    const progress = await worker.getProgress(reader, audio.id);
    expect(progress.status).toBe("saved");
    expect(JSON.stringify(progress)).not.toMatch(
      /token|sequence|filename|transcript/i,
    );
    await db.query("UPDATE oauth_grants SET revoked_at=now() WHERE id=$1", [
      grant,
    ]);
    await expect(worker.getProgress(reader, audio.id)).rejects.toMatchObject({
      code: "operation_denied",
    });
  });
  it("preserves account fairness across worker restarts", async () => {
    const p = provider();
    p.transcribe.mockResolvedValue({ model: "synthetic-asr", segments: [] });
    await ingest(p);
    await ingest(p);
    await ingest(p);
    await new AudioWorker(db, p, { now }).processNext();
    await ingest(p, other);
    await new AudioWorker(db, p, { now }).processNext();
    expect((await queue(other))[0].status).toBe("finished");
    expect((await queue()).filter((q) => q.status === "queued")).toHaveLength(
      2,
    );
  });
  it("excludes staging audio and queues", async () => {
    const p = provider();
    await ingest(p);
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'staging')",
      [owner.ownerId],
    );
    for (const table of ["pcl_heads", "pcl_audio", "pcl_audio_work"])
      await db.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('dataset_id','staging'))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id='default'`,
        [owner.ownerId],
      );
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    expect(await worker.processNext()).toBe(false);
    expect(
      (
        await db.query<{ status: string }>(
          "SELECT status FROM pcl_audio_work WHERE dataset_id='staging'",
        )
      ).rows[0].status,
    ).toBe("queued");
  });
  it("ends an expired third attempt without another model send", async () => {
    const p = provider();
    const audio = await ingest(p);
    await db.query(
      "UPDATE pcl_audio SET status='processing',attempts=3,lease_token='old',lease_expires_at=$2 WHERE id=$1",
      [audio.id, new Date(at.getTime() - 1).toISOString()],
    );
    const worker = new AudioWorker(db, p, { now });
    await worker.processNext();
    expect(await worker.getProgress(owner, audio.id)).toMatchObject({
      status: "failed",
      reason: "audio_attempts_exhausted",
    });
    expect(p.transcribe).not.toHaveBeenCalled();
    expect(await worker.processNext()).toBe(false);
  });
});
