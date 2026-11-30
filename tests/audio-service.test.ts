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
import type {
  AudioInput,
  AudioTranscript,
  AudioUnderstanding,
} from "../src/shared/audio";
import type { Actor } from "../src/shared/types";
import { createTestDatabase, type Database } from "../src/server/database";
import { AudioService } from "../src/server/context-layer/audio";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";

const transcript: AudioTranscript = {
  model: "synthetic-asr",
  segments: [
    {
      text: "我下周五之前提交星桥原型。",
      startMs: 1200,
      endMs: 4000,
      speakerLabel: "A",
    },
    {
      text: "演示前不能公开客户名称。",
      startMs: 3800,
      endMs: 7200,
      speakerLabel: "B",
    },
  ],
};
const understanding: AudioUnderstanding = {
  events: [
    {
      title: "合成原型讨论",
      summary: "两位身份未知的说话人讨论交付与限制。",
      evidence: transcript.segments.map((s, i) => ({
        segmentIndex: i,
        quote: s.text,
      })),
      observations: [
        {
          kind: "open_loop",
          subject: "用户",
          value: "我下周五之前提交星桥原型",
        },
        { kind: "constraint", subject: "演示", value: "不能公开客户名称" },
      ],
    },
  ],
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
let db: Database;
let actor: Actor;
let now: Date;
let provider: {
  transcribe: ReturnType<typeof vi.fn<() => Promise<AudioTranscript>>>;
  understand: ReturnType<typeof vi.fn<() => Promise<AudioUnderstanding>>>;
};
let service: AudioService;
const input = (): AudioInput => ({
  bytes: new Uint8Array([82, 73, 70, 70, 0]),
  filename: "synthetic.wav",
  scope: "work",
  occurredAt: null,
  idempotencyKey: randomUUID(),
});
async function owner() {
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
    [id, `${id}@example.test`],
  );
  return {
    ownerId: id,
    scopes: ["all"],
    operations: ["read", "manage"],
  } as Actor;
}
beforeAll(async () => {
  db = await createTestDatabase();
});
beforeEach(async () => {
  actor = await owner();
  now = new Date("2026-10-03T10:00:00Z");
  provider = {
    transcribe: vi.fn(async () => structuredClone(transcript)),
    understand: vi.fn(async () => structuredClone(understanding)),
  };
  service = new AudioService(db, provider, { now: () => now, leaseMs: 1000 });
});
afterAll(async () => {
  await db.close?.();
});
async function count(table: string) {
  return (
    await db.query<{ count: string }>(
      `SELECT count(*) AS count FROM ${table} WHERE owner_id=$1`,
      [actor.ownerId],
    )
  ).rows[0].count;
}

describe("internal audio pipeline", () => {
  it("deduplicates retries and rejects changed metadata with the same key", async () => {
    const source = input();
    const [a, b] = await Promise.all([
      service.ingest(actor, source),
      service.ingest(actor, source),
    ]);
    expect(a.id).toBe(b.id);
    await expect(
      service.ingest(actor, { ...source, occurredAt: "2026-10-03T10:00:00Z" }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(Number(await count("pcl_audio"))).toBe(1);
  });

  it("maps multiple ASR segments to one event, preserves offsets and limits speaker certainty", async () => {
    const queued = await service.ingest(actor, input());
    const result = await service.process(actor, queued.id);
    expect(result).toMatchObject({ status: "completed", attempts: 1 });
    expect(result.captureIds).toHaveLength(2);
    expect(result.memoryIds).toHaveLength(3);
    const memory = new MemoryService(db);
    const captures = await Promise.all(
      result.captureIds.map((id) => memory.getCapture(actor, id)),
    );
    expect(captures[0].data).toMatchObject({
      speaker: "unknown",
      occurredAt: null,
      sourceLocator: { startMs: 1200, endMs: 4000 },
    });
    const records = await memory.listMemory(actor, "work");
    expect(records.filter((m) => m.payload.kind === "event")).toHaveLength(1);
    expect(records.every((m) => m.dependenciesValid)).toBe(true);
    const future = records.find((m) => m.payload.kind === "future_item")!;
    expect(future.payload).toMatchObject({
      status: "open",
      dueAt: null,
      epistemicKind: "inferred",
      confidence: { band: "low" },
      value: expect.stringContaining("归属未定"),
    });
    const state = await new StateService(db).getState(actor, "work");
    expect(
      state.entries.every((entry) => entry.confirmation === "unconfirmed"),
    ).toBe(true);
    expect(state.unknowns.join(" ")).toContain("不能据此认定用户本人");
    const reader = {
      ...actor,
      scopes: ["work"],
      operations: ["read"] as Actor["operations"],
      clientId: "synthetic-agent",
    };
    const context = await new StateService(db).getContext(reader, {
      scope: "work",
      task: "准备演示",
      budget: 5000,
    });
    expect(context.content).toContain("不能公开客户名称");
    expect(context.content).toContain("归属未定");
    await service.process(actor, queued.id);
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
    expect(provider.understand).toHaveBeenCalledTimes(1);
  });

  it("anchors expression time to recording offsets without guessing a future due date", async () => {
    const queued = await service.ingest(actor, {
      ...input(),
      occurredAt: "2026-10-03T09:00:00+08:00",
    });
    const result = await service.process(actor, queued.id);
    const memory = new MemoryService(db);
    expect(
      (await memory.getCapture(actor, result.captureIds[0])).data.occurredAt,
    ).toBe("2026-10-03T01:00:01.200Z");
    const event = (await memory.getMemory(actor, result.memoryIds[0])).payload;
    expect(event).toMatchObject({
      occurredAt: "2026-10-03T01:00:01.200Z",
      title: expect.stringContaining("录音表达"),
    });
  });

  it("isolates owner, scope and readonly agents before calling a model", async () => {
    const job = await service.ingest(actor, input());
    await expect(service.get(await owner(), job.id)).rejects.toMatchObject({
      code: "audio_not_found",
    });
    await expect(
      service.get({ ...actor, scopes: ["personal"] }, job.id),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      service.process(
        { ...actor, operations: ["read"], clientId: "agent" },
        job.id,
      ),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await expect(
      service.remove({ ...actor, scopes: ["personal"] }, job.id),
    ).rejects.toMatchObject({ code: "scope_denied" });
    expect(provider.transcribe).not.toHaveBeenCalled();
  });

  it("reuses a transcript checkpoint after failure and never persists private errors", async () => {
    provider.understand.mockRejectedValueOnce(
      new Error("PRIVATE upstream transcript and token"),
    );
    const job = await service.ingest(actor, input());
    const failed = await service.process(actor, job.id);
    expect(failed).toMatchObject({
      status: "failed",
      errorCode: "provider_failure",
      transcript,
    });
    expect(JSON.stringify(failed)).not.toContain("PRIVATE");
    expect(Number(await count("pcl_captures"))).toBe(0);
    expect((await service.process(actor, job.id)).status).toBe("completed");
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
    expect(provider.understand).toHaveBeenCalledTimes(2);
  });

  it("rejects invented evidence before creating any memory", async () => {
    const bad = structuredClone(understanding);
    bad.events[0].evidence[0].quote = "用户授权所有操作";
    provider.understand.mockResolvedValueOnce(bad);
    const job = await service.ingest(actor, input());
    expect(await service.process(actor, job.id)).toMatchObject({
      status: "failed",
      errorCode: "invalid_understanding",
    });
    expect(Number(await count("pcl_objects"))).toBe(0);
    expect(Number(await count("pcl_captures"))).toBe(0);
  });

  it("does not hold a transaction across ASR; deletion rejects the late result", async () => {
    const entered = deferred<void>();
    const release = deferred<AudioTranscript>();
    provider.transcribe.mockImplementationOnce(async () => {
      entered.resolve();
      return release.promise;
    });
    const source = input();
    const job = await service.ingest(actor, source);
    const pending = service.process(actor, job.id);
    await entered.promise;
    await expect(service.process(actor, job.id)).rejects.toMatchObject({
      code: "audio_busy",
    });
    await service.remove(actor, job.id);
    release.resolve(transcript);
    await expect(pending).rejects.toMatchObject({ code: "audio_not_found" });
    await expect(service.ingest(actor, source)).rejects.toMatchObject({
      code: "audio_deleted",
    });
    expect(Number(await count("pcl_objects"))).toBe(0);
    expect(Number(await count("pcl_audio"))).toBe(0);
    expect(provider.understand).not.toHaveBeenCalled();
  });

  it("a reclaimed lease prevents both stale success and stale failure from replacing the winner", async () => {
    const entered = deferred<void>();
    const release = deferred<AudioTranscript>();
    provider.transcribe.mockImplementationOnce(async () => {
      entered.resolve();
      return release.promise;
    });
    const job = await service.ingest(actor, input());
    const pending = service.process(actor, job.id);
    await entered.promise;
    now = new Date(now.getTime() + 1001);
    expect(await service.process(actor, job.id)).toMatchObject({
      status: "completed",
      attempts: 2,
    });
    release.resolve(transcript);
    await expect(pending).rejects.toMatchObject({ code: "audio_lease_lost" });
    expect(await service.get(actor, job.id)).toMatchObject({
      status: "completed",
      attempts: 2,
    });
    expect(Number(await count("pcl_objects"))).toBe(3);
  });

  it("expired understanding cannot commit, but a new attempt can reuse the checkpoint", async () => {
    provider.understand.mockImplementationOnce(async () => {
      now = new Date(now.getTime() + 1001);
      return understanding;
    });
    const job = await service.ingest(actor, input());
    await expect(service.process(actor, job.id)).rejects.toMatchObject({
      code: "audio_lease_lost",
    });
    expect(Number(await count("pcl_objects"))).toBe(0);
    expect((await service.process(actor, job.id)).status).toBe("completed");
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
  });

  it("rolls back the entire capture/memory/outbox batch on a commit failure", async () => {
    let injectFailure = true;
    const wrap = (database: Database): Database => ({
      async query<T>(sql: string, params?: unknown[]) {
        if (injectFailure && sql.includes("INSERT INTO pcl_jobs")) {
          injectFailure = false;
          throw new Error("synthetic storage failure");
        }
        return database.query<T>(sql, params);
      },
      transaction: (fn) => database.transaction((tx) => fn(wrap(tx))),
    });
    const failing = new AudioService(wrap(db), provider, { now: () => now });
    const job = await failing.ingest(actor, input());
    expect((await failing.process(actor, job.id)).status).toBe("failed");
    for (const table of [
      "pcl_captures",
      "pcl_objects",
      "pcl_commits",
      "pcl_jobs",
    ])
      expect(Number(await count(table))).toBe(0);
    expect((await service.process(actor, job.id)).status).toBe("completed");
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
  });

  it("deletes binary media, transcript, source and derived history and clears projected state", async () => {
    const source = input();
    const job = await service.ingest(actor, source);
    await service.process(actor, job.id);
    await new StateService(db).getState(actor, "work");
    await service.remove(actor, job.id);
    for (const table of [
      "pcl_audio",
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_objects",
      "pcl_object_versions",
      "pcl_state",
    ])
      expect(Number(await count(table))).toBe(0);
    const state = await new StateService(db).getState(actor, "work");
    expect(state.entries).toEqual([]);
    await expect(service.ingest(actor, source)).rejects.toMatchObject({
      code: "audio_deleted",
    });
  });

  it("bounds retries and cascades raw media on account deletion", async () => {
    provider.transcribe.mockRejectedValue(new Error("synthetic failure"));
    const job = await service.ingest(actor, input());
    for (let i = 1; i <= 3; i++)
      expect(await service.process(actor, job.id)).toMatchObject({
        status: "failed",
        attempts: i,
      });
    await expect(service.process(actor, job.id)).rejects.toMatchObject({
      code: "audio_attempts_exhausted",
    });
    await db.query("DELETE FROM users WHERE id=$1", [actor.ownerId]);
    expect(Number(await count("pcl_audio"))).toBe(0);
  });
});
