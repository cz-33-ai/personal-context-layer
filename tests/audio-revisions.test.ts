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
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import type { AudioTranscript, AudioUnderstanding } from "../src/shared/audio";
import type { Actor } from "../src/shared/types";

// Synthetic project, people, transcript and provider responses; no network or real recording.
const scope = "project:synthetic-starbridge";
const transcript: AudioTranscript = {
  model: "synthetic-asr",
  segments: [
    {
      text: "原型由合成人物甲负责，2026-10-16十八点前交付。",
      startMs: 0,
      endMs: 2000,
      speakerLabel: "A",
    },
    {
      text: "演示前不能公开客户名称。",
      startMs: 2000,
      endMs: 4000,
      speakerLabel: "B",
    },
    {
      text: "讨论范围只包含原型。",
      startMs: 4000,
      endMs: 6000,
      speakerLabel: "A",
    },
  ],
};
const corrected = [
  transcript.segments[1],
  {
    ...transcript.segments[0],
    text: "原型由合成人物乙负责，2026-10-19十八点前交付。",
  },
];
function interpretation(t: AudioTranscript): AudioUnderstanding {
  return {
    events: [
      {
        title: "合成项目讨论",
        summary: t.segments.map((s) => s.text).join(" "),
        evidence: t.segments.map((s, segmentIndex) => ({
          segmentIndex,
          quote: s.text,
        })),
        observations: t.segments.map((s) => ({
          kind: s.text.includes("不能") ? "constraint" : "open_loop",
          subject: "合成星桥项目",
          value: s.text,
        })),
      },
    ],
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
let db: Database;
let owner: Actor;
let provider: {
  transcribe: ReturnType<typeof vi.fn<() => Promise<AudioTranscript>>>;
  understand: ReturnType<
    typeof vi.fn<(t: AudioTranscript) => Promise<AudioUnderstanding>>
  >;
};
let service: AudioService;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
    [id, `${id}@example.test`],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  provider = {
    transcribe: vi.fn(async () => structuredClone(transcript)),
    understand: vi.fn(async (t) => interpretation(t)),
  };
  service = new AudioService(db, provider);
});
function reader(): Actor {
  return {
    ...owner,
    scopes: [scope],
    operations: ["read"],
    clientId: "synthetic-agent-b",
  };
}
async function queued() {
  return service.ingest(owner, {
    bytes: new Uint8Array([1, 2, 3]),
    filename: "synthetic.wav",
    scope,
    occurredAt: null,
    idempotencyKey: "synthetic-discussion",
  });
}
async function completed() {
  const audio = await queued();
  return service.process(owner, audio.id);
}
async function context() {
  return new StateService(db).getContext(reader(), {
    task: "继续准备合成项目交付，核对责任和日期",
    scope,
    budget: 18000,
  });
}

describe("transcript correction and a second agent", () => {
  it("preserves a running attempt when the user submits identical text", async () => {
    const audio = await queued();
    const entered = deferred<void>();
    const release = deferred<AudioUnderstanding>();
    provider.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return release.promise;
    });
    const pending = service.process(owner, audio.id);
    await entered.promise;
    expect(
      await service.reviseTranscript(owner, audio.id, {
        baseRevision: 1,
        segments: transcript.segments,
        idempotencyKey: "same-in-flight",
      }),
    ).toMatchObject({ revision: 1, changed: false });
    release.resolve(interpretation(transcript));
    expect(await pending).toMatchObject({
      revision: 1,
      status: "completed",
      attempts: 1,
    });
  });

  it("restores the original active lease if the correction transaction fails", async () => {
    const audio = await queued();
    const entered = deferred<void>();
    const release = deferred<AudioUnderstanding>();
    provider.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return release.promise;
    });
    const pending = service.process(owner, audio.id);
    await entered.promise;
    const wrap = (database: Database): Database => ({
      query<T>(sql: string, params?: unknown[]) {
        if (sql.includes("INSERT INTO pcl_jobs"))
          throw new Error("synthetic outbox failure");
        return database.query<T>(sql, params);
      },
      transaction: (fn) => database.transaction((tx) => fn(wrap(tx))),
    });
    await expect(
      new AudioService(wrap(db), provider).reviseTranscript(owner, audio.id, {
        baseRevision: 1,
        segments: corrected,
        idempotencyKey: "failed-in-flight",
      }),
    ).rejects.toThrow("synthetic outbox failure");
    expect(await service.get(owner, audio.id)).toMatchObject({
      revision: 1,
      status: "processing",
      attempts: 1,
    });
    release.resolve(interpretation(transcript));
    expect(await pending).toMatchObject({ revision: 1, status: "completed" });
  });

  it("serializes concurrent corrections and resets exhausted attempts for the new generation", async () => {
    const old = await completed();
    const input = {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "concurrent-edit",
    };
    const receipts = await Promise.all([
      service.reviseTranscript(owner, old.id, input),
      service.reviseTranscript(owner, old.id, input),
    ]);
    expect(receipts.map((receipt) => receipt.duplicate).sort()).toEqual([
      false,
      true,
    ]);
    provider.understand.mockRejectedValue(new Error("synthetic failure"));
    for (let i = 0; i < 3; i++) await service.process(owner, old.id);
    await expect(service.process(owner, old.id)).rejects.toMatchObject({
      code: "audio_attempts_exhausted",
    });
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 2,
      segments: [corrected[0]],
      idempotencyKey: "reset-after-failure",
    });
    provider.understand.mockImplementation(async (t) => interpretation(t));
    expect(await service.process(owner, old.id)).toMatchObject({
      revision: 3,
      status: "completed",
      attempts: 1,
    });
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
  });

  it("reorders and removes segments; immediately withdraws old judgments then serves only the new version", async () => {
    const old = await completed();
    const before = await context();
    expect(before.content).toContain("合成人物甲");
    const receipt = await service.reviseTranscript(owner, old.id, {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "correct-date-person",
    });
    expect(receipt).toMatchObject({
      revision: 2,
      changed: true,
      duplicate: false,
    });
    const during = await context();
    expect(during.coverage).toBe("partial");
    expect(during.content).not.toContain("合成人物甲");
    expect(
      during.content
        .split("\n")
        .filter((line) => !line.startsWith("评估时间："))
        .join("\n"),
    ).not.toContain("2026-10-16");
    expect(during.unknowns.join(" ")).toContain("重算");
    expect(during.memorySequence).toBeGreaterThan(before.memorySequence);
    const historical = await new MemoryService(db).getMemory(
      owner,
      old.memoryIds[0],
    );
    expect(historical).toMatchObject({
      superseded: true,
      dependenciesValid: false,
    });
    const fresh = await service.process(owner, old.id);
    expect(fresh).toMatchObject({
      revision: 2,
      status: "completed",
      attempts: 1,
      transcriptOrigin: "user",
    });
    expect(fresh.captureIds).toHaveLength(2);
    expect(fresh.captureIds.every((id) => !old.captureIds.includes(id))).toBe(
      true,
    );
    const after = await context();
    expect(after.content).toContain("合成人物乙");
    expect(after.content).toContain("2026-10-19");
    expect(after.content).toContain("不能公开客户名称");
    expect(after.content).not.toContain("合成人物甲");
    expect(after.unknowns.join(" ")).not.toMatch(/重算|来源已修订/);
    const state = await new StateService(db).getState(reader(), scope);
    expect(JSON.stringify(state.entries)).not.toContain("2026-10-16");
    expect(
      state.entries.every((entry) => entry.confirmation === "unconfirmed"),
    ).toBe(true);
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
    const history = await service.history(reader(), old.id);
    expect(history.map((v) => v.revision)).toEqual([1, 2]);
    expect(history[0].transcript).toEqual(transcript);
    expect(history[1].transcript?.segments).toEqual(corrected);
    expect(
      (await new MemoryService(db).getCapture(reader(), old.captureIds[0]))
        .audioOrigin,
    ).toMatchObject({ revision: 1, current: false });
  });

  it("replays the original edit receipt without rolling back a later revision; rejects key reuse and stale bases", async () => {
    const old = await completed();
    const input = {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "edit-one",
    };
    const first = await service.reviseTranscript(owner, old.id, input);
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 2,
      segments: [corrected[0]],
      idempotencyKey: "edit-two",
    });
    expect(await service.reviseTranscript(owner, old.id, input)).toEqual({
      ...first,
      duplicate: true,
    });
    expect((await service.get(owner, old.id)).revision).toBe(3);
    await expect(
      service.reviseTranscript(owner, old.id, { ...input, segments: [] }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(
      service.reviseTranscript(owner, old.id, {
        ...input,
        idempotencyKey: "stale-edit",
      }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    expect(await service.history(owner, old.id)).toHaveLength(3);
  });

  it("keeps an identical transcript as the same generation and does not invalidate a lease", async () => {
    const old = await completed();
    const before = await context();
    expect(
      await service.reviseTranscript(owner, old.id, {
        baseRevision: 1,
        segments: transcript.segments,
        idempotencyKey: "no-change",
      }),
    ).toMatchObject({
      revision: 1,
      changed: false,
      memorySequence: before.memorySequence,
    });
    expect((await service.get(owner, old.id)).status).toBe("completed");
    expect(await service.history(owner, old.id)).toHaveLength(1);
    expect((await context()).content).toContain("合成人物甲");
  });

  it("treats an empty correction as withdrawal with no model request, and can later restore a new transcript version", async () => {
    const old = await completed();
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 1,
      segments: [],
      idempotencyKey: "withdraw",
    });
    expect(await service.process(owner, old.id)).toMatchObject({
      revision: 2,
      status: "withdrawn",
      attempts: 0,
    });
    expect(provider.understand).toHaveBeenCalledTimes(1);
    expect((await context()).content).not.toContain("合成人物甲");
    expect((await context()).unknowns.join(" ")).toContain("转录已撤回");
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 2,
      segments: corrected,
      idempotencyKey: "restore-transcript",
    });
    await service.process(owner, old.id);
    expect((await context()).content).toContain("合成人物乙");
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
  });

  it("keeps correction and recomputation gaps visible after understanding fails; retries the corrected checkpoint", async () => {
    const old = await completed();
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "correct",
    });
    provider.understand.mockRejectedValueOnce(
      new Error("PRIVATE provider body"),
    );
    expect(await service.process(owner, old.id)).toMatchObject({
      revision: 2,
      status: "failed",
      errorCode: "provider_failure",
    });
    const failed = await context();
    expect(failed.unknowns.join(" ")).toContain("理解失败");
    expect(
      failed.content
        .split("\n")
        .filter((line) => !line.startsWith("评估时间："))
        .join("\n"),
    ).not.toContain("2026-10-16");
    expect(JSON.stringify(await service.history(owner, old.id))).not.toContain(
      "PRIVATE",
    );
    await service.process(owner, old.id);
    expect((await context()).unknowns.join(" ")).not.toContain("理解失败");
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
  });

  it.each(["success", "failure"])(
    "rejects a late old %s even when both generations have attempt number one",
    async (outcome) => {
      const old = await queued();
      const entered = deferred<void>();
      const release = deferred<AudioUnderstanding>();
      provider.understand.mockImplementationOnce(async () => {
        entered.resolve();
        return release.promise;
      });
      const pending = service.process(owner, old.id);
      const rejected = expect(pending).rejects.toMatchObject({
        code: "audio_lease_lost",
      });
      await entered.promise;
      await service.reviseTranscript(owner, old.id, {
        baseRevision: 1,
        segments: corrected,
        idempotencyKey: "during-model",
      });
      expect(await service.process(owner, old.id)).toMatchObject({
        revision: 2,
        attempts: 1,
        status: "completed",
      });
      if (outcome === "success") release.resolve(interpretation(transcript));
      else release.reject(new Error("PRIVATE old failure"));
      await rejected;
      expect(await service.get(owner, old.id)).toMatchObject({
        revision: 2,
        attempts: 1,
        status: "completed",
      });
      expect((await context()).content).not.toContain("合成人物甲");
    },
  );

  it("rejects an old failure while the new generation is failed at the same attempt count", async () => {
    const old = await queued();
    const entered = deferred<void>();
    const release = deferred<AudioUnderstanding>();
    provider.understand.mockImplementationOnce(async () => {
      entered.resolve();
      return release.promise;
    });
    const pending = service.process(owner, old.id);
    const rejected = expect(pending).rejects.toMatchObject({
      code: "audio_lease_lost",
    });
    await entered.promise;
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "correct",
    });
    provider.understand.mockRejectedValueOnce(new Error("new failure"));
    expect(await service.process(owner, old.id)).toMatchObject({
      revision: 2,
      attempts: 1,
      status: "failed",
    });
    release.reject(new Error("old failure"));
    await rejected;
    expect((await service.history(owner, old.id))[1].status).toBe("failed");
  });

  it("prevents direct managed Capture edits, obsolete Event creation and obsolete derived-object updates", async () => {
    const old = await completed();
    const memory = new MemoryService(db);
    const capture = await memory.getCapture(owner, old.captureIds[0]);
    await expect(
      memory.ingestCapture(owner, {
        ...capture.data,
        captureId: capture.id,
        baseRevision: 1,
        text: "非法单段更正",
        idempotencyKey: "bypass",
      }),
    ).rejects.toMatchObject({ code: "audio_capture_managed" });
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "correct",
    });
    await expect(
      memory.commitMemory(owner, {
        scope,
        payload: {
          kind: "event",
          title: "stale",
          text: capture.data.text,
          occurredAt: null,
          attribution: "unknown",
        },
        sourceRefs: [
          { captureId: capture.id, revision: 1, quote: capture.data.text },
        ],
        derivedFrom: [],
        idempotencyKey: "old-event",
      }),
    ).rejects.toMatchObject({ code: "stale_dependency" });
    const historical = await memory.getMemory(owner, old.memoryIds[0]);
    await expect(
      memory.commitMemory(owner, {
        objectId: historical.id,
        baseRevision: 1,
        scope,
        payload: historical.payload,
        sourceRefs: historical.sourceRefs,
        derivedFrom: [],
        idempotencyKey: "revive-old",
      }),
    ).rejects.toMatchObject({ code: "stale_dependency" });
  });

  it("does not hide independent objects whose obsolete evidence still requires review", async () => {
    const old = await completed();
    await new MemoryService(db).commitMemory(owner, {
      scope,
      payload: {
        kind: "assertion",
        subject: "独立后续判断",
        facet: "constraint",
        value: "等待单独复核",
        validFrom: null,
        validUntil: null,
        epistemicKind: "inferred",
        confidence: { band: "low", reasons: ["synthetic"] },
      },
      sourceRefs: [],
      derivedFrom: [{ objectId: old.memoryIds[0], revision: 1 }],
      idempotencyKey: "independent",
    });
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "correct",
    });
    await service.process(owner, old.id);
    expect((await context()).unknowns.join(" ")).toContain("来源已修订");
  });

  it("enforces owner, scope, management channel and transcript availability; rejects malformed revisions", async () => {
    const old = await queued();
    const input = {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "correct",
    };
    await expect(
      service.reviseTranscript(owner, old.id, input),
    ).rejects.toMatchObject({ code: "transcript_unavailable" });
    await service.process(owner, old.id);
    await expect(
      service.reviseTranscript(reader(), old.id, input),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await expect(
      service.reviseTranscript(
        { ...owner, clientId: "external-manager" },
        old.id,
        input,
      ),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await expect(
      service.reviseTranscript(
        { ...owner, scopes: ["personal"] },
        old.id,
        input,
      ),
    ).rejects.toMatchObject({ code: "scope_denied" });
    const otherOwnerId = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [otherOwnerId, `${otherOwnerId}@example.test`],
    );
    await expect(
      service.history({ ...owner, ownerId: otherOwnerId }, old.id),
    ).rejects.toMatchObject({ code: "audio_not_found" });
    await expect(
      service.history({ ...owner, scopes: ["personal"] }, old.id),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      service.reviseTranscript(owner, old.id, {
        ...input,
        segments: [{ ...corrected[0], endMs: 0 }],
      }),
    ).rejects.toMatchObject({ code: "invalid_transcript_revision" });
    expect((await service.get(owner, old.id)).revision).toBe(1);
    expect(provider.understand).toHaveBeenCalledTimes(1);
  });

  it("rolls back revision, old validity, lease and edits when its outbox write fails", async () => {
    const old = await completed();
    const wrap = (database: Database): Database => ({
      query<T>(sql: string, params?: unknown[]) {
        if (sql.includes("INSERT INTO pcl_jobs"))
          throw new Error("synthetic outbox failure");
        return database.query<T>(sql, params);
      },
      transaction: (fn) => database.transaction((tx) => fn(wrap(tx))),
    });
    await expect(
      new AudioService(wrap(db), provider).reviseTranscript(owner, old.id, {
        baseRevision: 1,
        segments: corrected,
        idempotencyKey: "rollback",
      }),
    ).rejects.toThrow("synthetic outbox failure");
    expect(await service.get(owner, old.id)).toMatchObject({
      revision: 1,
      status: "completed",
      transcript,
    });
    expect(await service.history(owner, old.id)).toHaveLength(1);
    expect((await context()).content).toContain("合成人物甲");
    expect(
      (
        await db.query("SELECT * FROM pcl_audio_edits WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    expect(
      (await new MemoryService(db).getMemory(owner, old.memoryIds[0]))
        .dependenciesValid,
    ).toBe(true);
  });

  it("protects source linkage from direct parent deletion and deletes media and history across every generation", async () => {
    const old = await completed();
    await service.reviseTranscript(owner, old.id, {
      baseRevision: 1,
      segments: corrected,
      idempotencyKey: "correct",
    });
    await service.process(owner, old.id);
    await expect(
      db.query("DELETE FROM pcl_audio WHERE owner_id=$1 AND id=$2", [
        owner.ownerId,
        old.id,
      ]),
    ).rejects.toThrow(/foreign key constraint/);
    await service.remove(owner, old.id);
    for (const table of [
      "pcl_audio",
      "pcl_audio_versions",
      "pcl_audio_capture_links",
      "pcl_audio_memory_links",
      "pcl_audio_edits",
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_objects",
      "pcl_object_versions",
    ]) {
      expect(
        (
          await db.query(`SELECT * FROM ${table} WHERE owner_id=$1`, [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual([]);
    }
    await expect(service.history(owner, old.id)).rejects.toMatchObject({
      code: "audio_not_found",
    });
    expect((await context()).content).not.toContain("合成人物乙");
    await expect(queued()).rejects.toMatchObject({ code: "audio_deleted" });
  });

  it("account deletion cascades linked generations while leaving another account intact", async () => {
    await completed();
    const otherId = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [otherId, `${otherId}@example.test`],
    );
    const other = { ...owner, ownerId: otherId };
    const otherAudio = await service.ingest(other, {
      bytes: new Uint8Array([1]),
      filename: "other.wav",
      scope,
      occurredAt: null,
      idempotencyKey: "other",
    });
    await service.process(other, otherAudio.id);
    await db.query("DELETE FROM users WHERE id=$1", [owner.ownerId]);
    expect(
      (
        await db.query("SELECT * FROM pcl_audio_versions WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    expect((await service.get(other, otherAudio.id)).status).toBe("completed");
  });
});
