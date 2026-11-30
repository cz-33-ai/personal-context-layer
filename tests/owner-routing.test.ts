import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService as LegacyContext } from "../src/server/core";
import { ContextService } from "../src/server/context-layer/context";
import { MemoryService } from "../src/server/context-layer/memory";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { StateService } from "../src/server/context-layer/state";
import { InputWaitService } from "../src/server/context-layer/input-wait";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { PortabilityService } from "../src/server/context-layer/portability";
import { processNextJob, processSourceJob } from "../src/server/worker";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";
import type { AudioProvider, AudioTranscript } from "../src/shared/audio";

let db: Database, owner: Actor, other: Actor, at: Date;
let maintenance: MaintenanceService;
const now = () => at;
const transcript: AudioTranscript = {
  model: "synthetic",
  segments: [
    {
      text: "合成约束：客户名称不公开。",
      startMs: 0,
      endMs: 1000,
      speakerLabel: null,
    },
  ],
};
const understanding = {
  events: [
    {
      title: "合成讨论",
      summary: transcript.segments[0].text,
      evidence: [{ segmentIndex: 0, quote: transcript.segments[0].text }],
      observations: [],
    },
  ],
};
function provider(): AudioProvider {
  return {
    understandingModel: "synthetic",
    transcribe: vi.fn(async () => transcript),
    understand: vi.fn(async () => understanding),
  };
}
function gate<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function enter(actor = owner) {
  const { writeEpoch } = await maintenance.inspect(actor);
  return maintenance.enter(actor, { token: randomUUID(), epoch: writeEpoch });
}
async function source(p = provider(), actor = owner) {
  const audio = new AudioService(db, p, { now });
  const record = await audio.ingest(actor, {
    filename: "synthetic.wav",
    occurredAt: null,
    bytes: new Uint8Array([0, 1, 128, 255]),
    scope: "work",
    idempotencyKey: randomUUID(),
  });
  return { audio, record };
}
async function capture(actor = owner) {
  return new MemoryService(db).ingestCapture(actor, {
    streamId: randomUUID(),
    sequence: 0,
    scope: "work",
    text: "合成项目约束",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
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
  const make = async (): Promise<Actor> => {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [id, `${id}@example.test`],
    );
    return {
      ownerId: id,
      scopes: ["all"],
      operations: ["read", "manage", "propose"],
    };
  };
  owner = await make();
  other = await make();
  at = new Date("2026-10-11T00:00:00Z");
  maintenance = new MaintenanceService(db);
  vi.stubEnv("OPENAI_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("owner maintenance and write epoch", () => {
  it("persists owner-bound idempotent entry/resume and refuses an old ticket after a later entry", async () => {
    const token = randomUUID();
    const ticket = await maintenance.enter(owner, { token, epoch: 1 });
    expect(ticket).toEqual({ token, epoch: 2 });
    expect(await maintenance.enter(owner, { token, epoch: 1 })).toEqual(ticket);
    expect(await maintenance.inspect(other)).toMatchObject({
      mode: "active",
      writeEpoch: 1,
    });
    await expect(maintenance.resume(other, ticket)).rejects.toMatchObject({
      code: "maintenance_conflict",
    });
    expect(await maintenance.resume(owner, ticket)).toEqual({
      mode: "active",
      writeEpoch: 3,
    });
    expect(await maintenance.resume(owner, ticket)).toEqual({
      mode: "active",
      writeEpoch: 3,
    });
    const next = await enter();
    expect(next.epoch).toBe(4);
    await expect(maintenance.resume(owner, ticket)).rejects.toMatchObject({
      code: "maintenance_conflict",
    });
    await expect(
      maintenance.enter(owner, { token: randomUUID(), epoch: 3 }),
    ).rejects.toMatchObject({ code: "maintenance_conflict" });
    expect(await maintenance.inspect(owner)).toMatchObject({
      mode: "maintenance",
      writeEpoch: 4,
    });
    await maintenance.resume(owner, next);
  });
  it("requires the trusted owner and full live management scope", async () => {
    for (const actor of [
      { ...owner, operations: ["read"] },
      { ...owner, scopes: ["work"] },
      { ...owner, clientId: "agent" },
    ])
      await expect(
        maintenance.enter(actor, { token: randomUUID(), epoch: 1 }),
      ).rejects.toMatchObject({ status: 403 });
    await expect(
      maintenance.enter(
        { ...owner, grantId: randomUUID() },
        { token: randomUUID(), epoch: 1 },
      ),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await expect(
      maintenance.enter(owner, {
        token: randomUUID(),
        epoch: 1,
        datasetId: "restore:evil",
      } as never),
    ).rejects.toMatchObject({ code: "invalid_maintenance" });
    expect(await maintenance.inspect(owner)).toMatchObject({
      mode: "active",
      writeEpoch: 1,
    });
  });
  it("blocks old reads and all business mutations while leaving another account usable", async () => {
    const legacy = new LegacyContext(db);
    const item = await legacy.createItem(owner, {
      kind: "fact",
      subject: "合成",
      value: "客户名称不公开",
      scope: "work",
    });
    await enter();
    const operations = [
      legacy.dashboard(owner),
      legacy.listItems(owner),
      legacy.getContext(owner, { task: "合成任务" }),
      legacy.searchEvidence(owner, "客户"),
      legacy.createItem(owner, {
        kind: "fact",
        subject: "合成",
        value: "v",
        scope: "work",
      }),
      legacy.updateItem(owner, item.id, {
        kind: "fact",
        subject: "合成",
        value: "v",
        scope: "work",
      }),
      legacy.deleteItem(owner, item.id),
      legacy.exportBundle(owner),
    ];
    await Promise.all(
      operations.map((op) =>
        expect(op).rejects.toMatchObject({ code: "owner_maintenance" }),
      ),
    );
    expect((await legacy.dashboard(other)).items).toEqual([]);
    expect(
      (
        await db.query("SELECT * FROM context_items WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toHaveLength(1);
  });
  it("blocks new reads, waits, Context, media and portability during maintenance", async () => {
    const p = provider(),
      { audio, record } = await source(p);
    await capture();
    const portable = new PortabilityService(db, { now });
    const bundle = await portable.export(owner);
    await enter();
    for (const call of [
      () => audio.get(owner, record.id),
      () => audio.history(owner, record.id),
      () => audio.process(owner, record.id),
      () => capture(),
      () => new MemoryService(db).listMemory(owner, "work"),
      () => new StateService(db, { now }).getState(owner, "work"),
      () => new StateService(db, { now }).getProjectionProgress(owner, "work"),
      () =>
        new ContextService(db, { now }).prepare(owner, {
          scope: "work",
          task: "合成",
        }),
      () =>
        new InputWaitService(db, { now }).create(owner, {
          scope: "work",
          inputs: [{ audioId: record.id, revision: 1 }],
        }),
      () => portable.export(owner),
      () => portable.restore(owner, bundle),
    ])
      await expect(call()).rejects.toMatchObject({ code: "owner_maintenance" });
    expect(p.transcribe).not.toHaveBeenCalled();
    expect((await db.query("SELECT id FROM pcl_restore_runs")).rows).toEqual(
      [],
    );
    await capture(other);
  });
  it("expires pre-maintenance context and wait credentials even after resuming unchanged truth", async () => {
    const { record } = await source();
    const waits = new InputWaitService(db, { now });
    const saved = await waits.create(owner, {
      scope: "work",
      inputs: [{ audioId: record.id, revision: 1 }],
    });
    const contexts = new ContextService(db, { now });
    const prepared = await contexts.prepare(owner, {
      scope: "work",
      task: "合成任务",
    });
    expect(prepared.status).toBe("prepared");
    if (prepared.status !== "prepared") throw Error("expected ready");
    const ref = {
      contextId: prepared.context.contextId,
      freshnessToken: prepared.context.freshnessToken,
    };
    expect(await contexts.validate(owner, ref)).toEqual({ status: "current" });
    const ticket = await enter();
    await maintenance.resume(owner, ticket);
    expect(await contexts.validate(owner, ref)).toEqual({ status: "stale" });
    await expect(waits.inspect(owner, saved.reference)).rejects.toMatchObject({
      code: "input_wait_not_found",
    });
    expect((await contexts.continue(owner, ref)).status).toBe("prepared");
  });
  it("never silently reads default when the route points to an unsupported dataset", async () => {
    await capture();
    await maintenance.inspect(owner);
    await db.query(
      "UPDATE pcl_owner_routes SET active_dataset_id='restore:unsupported',write_epoch=write_epoch+1 WHERE owner_id=$1",
      [owner.ownerId],
    );
    await expect(new LegacyContext(db).dashboard(owner)).rejects.toMatchObject({
      code: "dataset_route_unavailable",
    });
    await expect(
      new StateService(db).getState(owner, "work"),
    ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
    expect(await new StateService(db).processPending(owner.ownerId)).toBe(
      false,
    );
  });
  it("retires every old contract if its backend is no longer legacy", async () => {
    await maintenance.inspect(owner);
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl',write_epoch=write_epoch+1 WHERE owner_id=$1",
      [owner.ownerId],
    );
    await expect(new LegacyContext(db).dashboard(owner)).rejects.toMatchObject({
      code: "legacy_route_retired",
    });
    await expect(
      new LegacyContext(db).importSource(owner, {
        title: "合成",
        content: "合成内容",
        scope: "work",
      }),
    ).rejects.toMatchObject({ code: "legacy_route_retired" });
    expect(await processNextJob(db)).toBe(false);
    await capture();
  });
  it("both new schedulers skip paused owners without calling providers or reserving their units", async () => {
    const p = provider();
    await source(p);
    await capture();
    await enter();
    const peer = await source(p, other);
    await capture(other);
    const worker = new AudioWorker(db, p, { now });
    expect(await worker.processNext()).toBe(true);
    expect(await peer.audio.get(other, peer.record.id)).toMatchObject({
      status: "completed",
    });
    expect(await worker.processNext()).toBe(false);
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_audio_invocations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    const state = new StateService(db, { now });
    expect(await state.processPending(owner.ownerId)).toBe(false);
    expect(await state.processPending()).toBe(true);
    expect(
      (
        await db.query("SELECT status FROM pcl_jobs WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows.every((r) => r.status === "queued"),
    ).toBe(true);
  });
  for (const resume of [false, true])
    it(`rejects late direct ASR after maintenance${resume ? " and resume" : ""} without a second call`, async () => {
      const started = gate<void>(),
        pending = gate<AudioTranscript>();
      const p = provider();
      p.transcribe = vi.fn(() => {
        started.resolve();
        return pending.promise;
      });
      const { audio, record } = await source(p);
      const work = audio.process(owner, record.id);
      const rejection = expect(work).rejects.toMatchObject({
        code: "write_epoch_changed",
      });
      await started.promise;
      const ticket = await enter();
      if (resume) await maintenance.resume(owner, ticket);
      pending.resolve(transcript);
      await rejection;
      expect(p.understand).not.toHaveBeenCalled();
      expect(
        (
          await db.query(
            "SELECT transcript,status FROM pcl_audio WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows[0],
      ).toEqual({ transcript: null, status: "processing" });
      expect(
        (
          await db.query("SELECT id FROM pcl_captures WHERE owner_id=$1", [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual([]);
    });
  it("does not let a late failed direct provider mutate queue state after resume", async () => {
    const started = gate<void>(),
      pending = gate<AudioTranscript>();
    const p = provider();
    p.transcribe = vi.fn(() => {
      started.resolve();
      return pending.promise;
    });
    const { audio, record } = await source(p);
    const work = audio.process(owner, record.id);
    const rejection = expect(work).rejects.toMatchObject({
      code: "write_epoch_changed",
    });
    await started.promise;
    const ticket = await enter();
    await maintenance.resume(owner, ticket);
    pending.reject(new Error("synthetic provider failure"));
    await rejection;
    expect(
      (
        await db.query(
          "SELECT status,error_code FROM pcl_audio WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0],
    ).toEqual({ status: "processing", error_code: null });
  });
  for (const failure of [false, true])
    it(`settles the admitted worker call but fences its late ${failure ? "failure" : "result"} and next call`, async () => {
      const started = gate<void>(),
        pending = gate<AudioTranscript>();
      const p = provider();
      p.transcribe = vi.fn(() => {
        started.resolve();
        return pending.promise;
      });
      await source(p);
      const worker = new AudioWorker(db, p, { now });
      const work = worker.processNext();
      await started.promise;
      const ticket = await enter();
      await maintenance.resume(owner, ticket);
      if (failure) pending.reject(new Error("synthetic failure"));
      else pending.resolve(transcript);
      expect(await work).toBe(true);
      expect(p.understand).not.toHaveBeenCalled();
      expect(
        (
          await db.query(
            "SELECT stage,status FROM pcl_audio_invocations WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ).toEqual([
        {
          stage: "transcribe",
          status: failure ? "failed_unknown" : "returned",
        },
      ]);
      expect(
        (
          await db.query("SELECT sequence FROM pcl_commits WHERE owner_id=$1", [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual([]);
    });
  it("blocks a late semantic result after the ASR checkpoint and after resume", async () => {
    const started = gate<void>(),
      pending = gate<typeof understanding>();
    const p = provider();
    p.understand = vi.fn(() => {
      started.resolve();
      return pending.promise;
    });
    await source(p);
    const worker = new AudioWorker(db, p, { now });
    const work = worker.processNext();
    await started.promise;
    const ticket = await enter();
    await maintenance.resume(owner, ticket);
    pending.resolve(understanding);
    expect(await work).toBe(true);
    expect(
      (
        await db.query(
          "SELECT stage,status FROM pcl_audio_invocations WHERE owner_id=$1 ORDER BY stage",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([
      { stage: "transcribe", status: "returned" },
      { stage: "understand", status: "returned" },
    ]);
    expect(
      (
        await db.query("SELECT id FROM pcl_objects WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query(
          "SELECT transcript,status FROM pcl_audio WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0],
    ).toEqual({ transcript, status: "processing" });
  });
  it("resumes with a fresh attempt after lease expiry without resetting earlier call units", async () => {
    const started = gate<void>(),
      pending = gate<AudioTranscript>();
    const p = provider();
    vi.mocked(p.transcribe).mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const { audio, record } = await source(p);
    const worker = new AudioWorker(db, p, { now });
    const work = worker.processNext();
    await started.promise;
    const ticket = await enter();
    await maintenance.resume(owner, ticket);
    pending.resolve(transcript);
    await work;
    at = new Date(at.getTime() + 600001);
    expect(await worker.processNext()).toBe(true);
    expect(await audio.get(owner, record.id)).toMatchObject({
      status: "completed",
      attempts: 2,
    });
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_audio_invocations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(3);
  });
  it("the old queue skips paused owners but continues processing other owners", async () => {
    const legacy = new LegacyContext(db);
    await legacy.importSource(owner, {
      title: "合成",
      content: "我偏好简体中文回复。",
      scope: "work",
    });
    await enter();
    const peer = await legacy.importSource(other, {
      title: "合成",
      content: "我偏好简体中文回复。",
      scope: "work",
    });
    expect(await processNextJob(db)).toBe(true);
    expect(
      (
        await db.query("SELECT status FROM context_jobs WHERE id=$1", [
          peer.job.id,
        ])
      ).rows[0],
    ).toEqual({ status: "completed" });
    expect(await processNextJob(db)).toBe(false);
    expect(
      (
        await db.query(
          "SELECT extraction_used FROM context_usage WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0],
    ).toEqual({ extraction_used: 0 });
  });
  for (const failure of [false, true])
    it(`the old extractor cannot commit a late ${failure ? "failure" : "result"} across a pause and resume`, async () => {
      const imported = await new LegacyContext(db).importSource(owner, {
        title: "合成",
        content: "我偏好简体中文回复。",
        scope: "work",
      });
      vi.stubEnv("OPENAI_API_KEY", "synthetic-never-sent");
      const started = gate<void>(),
        pending = gate<Response>();
      vi.stubGlobal(
        "fetch",
        vi.fn(() => {
          started.resolve();
          return pending.promise;
        }),
      );
      const work = processSourceJob(db, imported.job.id, owner.ownerId);
      await started.promise;
      const ticket = await enter();
      await maintenance.resume(owner, ticket);
      if (failure) pending.reject(new Error("synthetic failure"));
      else
        pending.resolve(
          new Response(
            JSON.stringify({
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [
                    {
                      type: "output_text",
                      text: JSON.stringify({ candidates: [] }),
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      expect(await work).toBe(true);
      expect(
        (
          await db.query(
            "SELECT status,attempts FROM context_jobs WHERE id=$1",
            [imported.job.id],
          )
        ).rows[0],
      ).toEqual({ status: "processing", attempts: 1 });
      expect(
        (
          await db.query("SELECT id FROM context_proposals WHERE owner_id=$1", [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual([]);
      expect(
        (
          await db.query(
            "SELECT extraction_used FROM context_usage WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows[0],
      ).toEqual({ extraction_used: 1 });
    });
  it("refuses an export admitted before maintenance even if maintenance finishes during media copying", async () => {
    await source();
    let raced = false;
    const intercepted: Database = {
      query: async <T>(sql: string, params: unknown[] = []) => {
        if (!raced && sql.startsWith("SELECT bytes FROM pcl_audio")) {
          raced = true;
          const ticket = await enter();
          await maintenance.resume(owner, ticket);
        }
        return db.query<T>(sql, params);
      },
      transaction: (fn) => db.transaction(fn),
    };
    await expect(
      new PortabilityService(intercepted, { now }).export(owner),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    expect(
      (
        await db.query("SELECT id FROM pcl_export_receipts WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });

  it("excludes route controls from backups and cascades them with account deletion", async () => {
    await capture();
    const before = await maintenance.inspect(owner);
    const bundle = await new PortabilityService(db, { now }).export(owner);
    const metadata = bundle.files
      .filter((f) => f.path.startsWith("records/"))
      .map((f) => new TextDecoder().decode(f.bytes))
      .join("");
    expect(metadata).not.toContain('"pcl_owner_routes"');
    expect(metadata).not.toContain('"maintenance_token"');
    const ticket = await enter();
    await maintenance.resume(owner, ticket);
    const run = await new PortabilityService(db, { now }).restore(
      owner,
      bundle,
    );
    expect(run.status).toBe("verified_isolated");
    expect(run.active).toBe(false);
    expect((await maintenance.inspect(owner)).writeEpoch).toBe(
      before.writeEpoch + 2,
    );
    await db.query("DELETE FROM users WHERE id=$1", [owner.ownerId]);
    expect(
      (
        await db.query("SELECT * FROM pcl_owner_routes WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
});
