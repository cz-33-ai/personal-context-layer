import { randomUUID } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import {
  ensureAuthSchema,
  register,
  createSession,
  sessionCookie,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import { handleNativeAudio } from "../src/server/context-layer-audio-http";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { StateService } from "../src/server/context-layer/state";
import { ContextService } from "../src/server/context-layer/context";
import type {
  AudioJob,
  AudioProvider,
  AudioTranscript,
  AudioUnderstanding,
} from "../src/shared/audio";
import {
  nativeAudioLimits,
  type NativeAudioDetail,
  type NativeAudioList,
} from "../src/shared/native-audio";
import { ContextService as LegacyContext } from "../src/server/core";
import { AudioService } from "../src/server/context-layer/audio";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { PortabilityService } from "../src/server/context-layer/portability";
import { PreparedActivationService } from "../src/server/context-layer/activation";
import { decodePortableZip } from "../src/server/context-layer/portable-zip";

import type { Actor } from "../src/shared/types";

// Real owner sessions and actual prepare/export/restore/internal activation chain.
// No SQL active-route fixture, no public activation or external providers.
const origin = "https://native-archive.example.test",
  privateText = "【合成】仅本账户的个人正文。";
let db: Database, owner: Actor, cookie: string, epochValue: number;
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
  await ensureOAuthSchema(db);
});
afterAll(async () => {
  await db.close?.();
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await db.query("DELETE FROM users");
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("CONTEXT_LAYER_AUDIO_ENABLED", "false");
  vi.stubEnv("OPENAI_API_KEY", "");
  const user = await register(
    db,
    `${randomUUID()}@example.test`,
    "SyntheticArchivePassword42!",
    "合成备份测试",
  );
  owner = { ownerId: user.id, scopes: ["all"], operations: ["read", "manage"] };
  cookie = sessionCookie(await createSession(db, user.id)).split(";")[0];
  await new LegacyContext(db).importSource(owner, {
    title: "合成旧讨论",
    content: privateText,
    scope: "personal",
  });
  const maintenance = await new MaintenanceService(db).enter(owner, {
    token: randomUUID(),
    epoch: 1,
  });
  const migration = new LegacyMigrationService(db);
  const preview = await migration.preview(owner, maintenance);
  const prep = await migration.prepare(owner, {
    maintenance,
    snapshotToken: preview.snapshotToken,
  });

  const portable = new PortabilityService(db);
  const bundle = await portable.exportPrepared(owner, {
    runId: prep.runId,
    maintenance,
  });
  const restored = await portable.restorePrepared(owner, bundle, {
    runId: prep.runId,
    maintenance,
  });

  await new PreparedActivationService(db).activate(owner, {
    preparationRunId: prep.runId,
    restoreRunId: restored.runId,
    maintenance,
    acknowledgement: "unique_truth_forward_repair_only",
    idempotencyKey: randomUUID(),
  });
  epochValue = 3;
});

function req(
  path: string,
  method = "GET",
  body?: BodyInit,
  headers: Record<string, string> = {},
  session = cookie,
) {
  return new Request(`${origin}/api${path}`, {
    method,
    headers: { Cookie: session, Origin: origin, ...headers },
    ...(body === undefined ? {} : { body }),
  });
}
const dispatch = (r: Request, override = db) =>
  handleApi(r, new URL(r.url).pathname.replace(/^\/api/, ""), override);
const get = (path: string, session = cookie) =>
  dispatch(req(path, "GET", undefined, {}, session));
const mutate = (path: string, method: string, input: unknown) =>
  dispatch(
    req(path, method, JSON.stringify(input), {
      "Content-Type": "application/json",
    }),
  );
async function data<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json();
  expect(response.status, JSON.stringify(value)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return value as T;
}
function upload(
  bytes = new Uint8Array([0, 1, 127, 128, 255]),
  extra: Record<string, string> = {},
  key = randomUUID(),
  query = "scope=work&filename=synthetic.wav",
  session = cookie,
) {
  return dispatch(
    req(
      `/v2/audio?${query}`,
      "POST",
      bytes as BodyInit,
      {
        "Content-Type": "application/octet-stream",
        "X-Workspace-Epoch": String(epochValue),
        "Idempotency-Key": key,
        ...extra,
      },
      session,
    ),
  );
}
const transcript = (
  text = "【合成】原型由合成人物甲负责，2026-10-16交付。",
): AudioTranscript => ({
  model: "synthetic-asr",
  segments: [{ text, startMs: 0, endMs: 3000, speakerLabel: "A" }],
});
function provider(): AudioProvider {
  return {
    understandingModel: "synthetic-understanding",
    transcribe: vi.fn(async () => transcript()),
    understand: vi.fn(
      async (t: AudioTranscript): Promise<AudioUnderstanding> => ({
        events: [
          {
            title: "合成讨论",
            summary: t.segments[0].text,
            evidence: [{ segmentIndex: 0, quote: t.segments[0].text }],
            observations: [
              {
                kind: "open_loop",
                subject: "合成原型",
                value: t.segments[0].text,
              },
            ],
          },
        ],
      }),
    ),
  };
}

describe("owner whole-audio HTTP and current-source lifecycle", () => {
  it("saves binary once without a Provider, records unknown anchors and exposes bounded metadata", async () => {
    const key = randomUUID();
    const a = await data<AudioJob>(await upload(undefined, {}, key));
    const b = await data<AudioJob>(await upload(undefined, {}, key));
    expect(b.id).toBe(a.id);
    expect(a.transcript).toBeNull();
    expect(a.occurredAt).toBeNull();
    expect(a.sourceTimezone).toBeNull();
    const list = await data<NativeAudioList>(await get("/v2/audio?scope=work"));
    expect(list.count).toBe(1);
    expect(list.usedBytes).toBe(5);
    expect(list.processingConfigured).toBe(false);
    expect(list.records[0].progress.status).toBe("saved");
    expect(JSON.stringify(list)).not.toMatch(
      /transcript|understandingModel|segments/,
    );
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_audio_invocations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    await data(await upload(new Uint8Array([9]), {}, key), 409);
    await data(
      await upload(
        undefined,
        {},
        randomUUID(),
        "scope=project:synthetic-audio-only&filename=synthetic.wav",
      ),
    );
    const scopes = await data<{ scopes: string[] }>(
      await get("/v2/workspace/scopes"),
    );
    expect(scopes.scopes).toContain("project:synthetic-audio-only");
  });
  it("corrects person and date over owner HTTP; old judgment exits before worker rebuild and second reader continues", async () => {
    const a = await data<AudioJob>(await upload());
    const p = provider();
    const worker = new AudioWorker(db, p);
    expect(await worker.processNext()).toBe(true);
    const agentA: Actor = {
        ownerId: owner.ownerId,
        clientId: "synthetic-agent-a",
        scopes: ["work"],
        operations: ["read"],
      },
      agentB = { ...agentA, clientId: "synthetic-agent-b" };
    const context = new ContextService(db);
    const prepared = await context.prepare(agentA, {
      scope: "work",
      task: "继续合成原型",
      budget: 18000,
    });
    expect(prepared.status).toBe("prepared");
    if (prepared.status !== "prepared") throw Error("missing context");
    const ref = {
      contextId: prepared.context.contextId,
      freshnessToken: prepared.context.freshnessToken,
    };
    const correction = transcript(
      "【合成修订】原型由合成人物乙负责，2026-10-19交付。",
    ).segments;
    await data(
      await mutate(`/v2/audio/${a.id}/transcript`, "PATCH", {
        writeEpoch: epochValue,
        baseRevision: 1,
        idempotencyKey: "owner-edit",
        segments: correction,
      }),
    );
    expect((await context.validate(agentB, ref)).status).toBe("stale");
    const interim = await new StateService(db).getContext(agentB, {
      scope: "work",
      task: "继续",
      budget: 18000,
    });
    expect(interim.content).not.toContain("合成人物甲");
    // Evaluation timestamps may legitimately share the old deadline's calendar date.
    expect(
      interim.content
        .split("\n")
        .filter((line) => !line.startsWith("评估时间："))
        .join("\n"),
    ).not.toContain("2026-10-16");
    expect(await worker.processNext()).toBe(true);
    const continued = await context.continue(agentB, ref);
    expect(continued.status).toBe("prepared");
    if (continued.status === "prepared") {
      expect(continued.context.content).toContain("合成人物乙");
      expect(continued.context.content).toContain("2026-10-19");
      expect(continued.context.content).not.toContain("合成人物甲");
    }
    expect(p.transcribe).toHaveBeenCalledTimes(1);
    expect(p.understand).toHaveBeenCalledTimes(2);
    const current = await data<NativeAudioDetail>(
      await get(`/v2/audio/${a.id}`),
    );
    expect(current.audio.revision).toBe(2);
    expect(current.progress.status).toBe("processed");
    const bundle = await new PortabilityService(db).export(owner);
    const zip = decodePortableZip(
      (
        await import("../src/server/context-layer/portable-zip")
      ).encodePortableZip(bundle),
    );
    expect(
      Array.from(zip.files.find((f) => f.path.startsWith("media/"))!.bytes),
    ).toEqual([0, 1, 127, 128, 255]);
  });
  it("reads exact private media and rejects a stale requested version", async () => {
    const a = await data<AudioJob>(await upload());
    const media = await get(`/v2/audio/${a.id}/media?revision=1`);
    expect(media.status).toBe(200);
    expect(media.headers.get("cache-control")).toBe("no-store");
    expect(media.headers.get("content-type")).toBe("audio/wav");
    expect(Array.from(new Uint8Array(await media.arrayBuffer()))).toEqual([
      0, 1, 127, 128, 255,
    ]);
    await data(await get(`/v2/audio/${a.id}/media?revision=2`), 409);
    await data(
      await get(`/v2/audio/${a.id}/media?revision=1&dataset=foreign`),
      400,
    );
  });
  it("deletes the exact whole revision, cancels old sources and controlled backup copies, and prevents old retry", async () => {
    const key = randomUUID(),
      a = await data<AudioJob>(await upload(undefined, {}, key));
    const p = provider();
    await new AudioWorker(db, p).processNext();
    const bundle = await new PortabilityService(db).export(owner);
    const restored = await new PortabilityService(db).restore(owner, bundle);
    await data(
      await mutate(`/v2/audio/${a.id}`, "DELETE", {
        writeEpoch: epochValue,
        baseRevision: 2,
      }),
      409,
    );
    await data(
      await mutate(`/v2/audio/${a.id}`, "DELETE", {
        writeEpoch: epochValue,
        baseRevision: 1,
      }),
    );
    await data(await get(`/v2/audio/${a.id}`), 404);
    await data(await upload(undefined, {}, key), 409);
    expect(
      (
        await db.query("SELECT id FROM pcl_audio WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.query(
          "SELECT capture_id FROM pcl_audio_capture_links WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (await new PortabilityService(db).inspect(owner, restored.runId)).status,
    ).toBe("rejected");
  });
  it("keeps edit idempotency but blocks stale edits and authority injection", async () => {
    const a = await data<AudioJob>(await upload());
    await new AudioWorker(db, provider()).processNext();
    const input = {
      writeEpoch: epochValue,
      baseRevision: 1,
      idempotencyKey: "edit",
      segments: transcript("【合成】更新原句").segments,
    };
    await data(await mutate(`/v2/audio/${a.id}/transcript`, "PATCH", input));
    const repeated = await data<{ duplicate: boolean }>(
      await mutate(`/v2/audio/${a.id}/transcript`, "PATCH", input),
    );
    expect(repeated.duplicate).toBe(true);
    await data(
      await mutate(`/v2/audio/${a.id}/transcript`, "PATCH", {
        ...input,
        idempotencyKey: "other-edit",
      }),
      409,
    );
    await data(
      await mutate(`/v2/audio/${a.id}/transcript`, "PATCH", {
        ...input,
        confirmed: true,
      }),
      400,
    );
  });
  it("refuses unsupported names, empty data and offset-free anchors before creating sources", async () => {
    await data(
      await upload(
        undefined,
        {},
        randomUUID(),
        "scope=work&filename=../bad.wav",
      ),
      400,
    );
    await data(
      await upload(
        undefined,
        {},
        randomUUID(),
        "scope=work&filename=notes.txt",
      ),
      400,
    );
    await data(await upload(new Uint8Array()), 400);
    await data(
      await upload(
        undefined,
        {},
        randomUUID(),
        "scope=work&filename=ok.wav&occurredAt=2026-10-12T09:00:00",
      ),
      400,
    );
    expect(
      (
        await db.query("SELECT id FROM pcl_audio WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
  it("rejects wrong transport, declared oversize and incomplete length", async () => {
    await data(await upload(undefined, { "Content-Type": "text/plain" }), 415);
    await data(
      await upload(undefined, {
        "Content-Length": String(nativeAudioLimits.fileBytes + 1),
      }),
      413,
    );
    await data(await upload(undefined, { "Content-Length": "8" }), 400);
  });
  it("cancels a stream that exceeds the actual receive bound", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(nativeAudioLimits.fileBytes + 1));
      },
      cancel,
    });
    const r = new Request(
      `${origin}/api/v2/audio?scope=work&filename=synthetic.wav`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: origin,
          "Content-Type": "application/octet-stream",
          "X-Workspace-Epoch": String(epochValue),
          "Idempotency-Key": randomUUID(),
        },
        body: stream,
        duplex: "half",
      } as RequestInit,
    );
    await data(await dispatch(r), 413);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("rejects wrong epoch, duplicate query and dataset selection", async () => {
    await data(await upload(undefined, { "X-Workspace-Epoch": "1" }), 409);
    await data(await upload(undefined, { "X-Workspace-Epoch": "3e0" }), 400);
    await data(
      await upload(
        undefined,
        {},
        randomUUID(),
        "scope=work&scope=personal&filename=synthetic.wav",
      ),
      400,
    );
    await data(
      await upload(
        undefined,
        {},
        randomUUID(),
        "scope=work&filename=synthetic.wav&dataset=default",
      ),
      400,
    );
  });
  it("blocks maintenance and foreign origin uploads", async () => {
    await data(
      await dispatch(
        req(
          "/v2/audio?scope=work&filename=synthetic.wav",
          "POST",
          new Uint8Array([1]),
          {
            "Content-Type": "application/octet-stream",
            Origin: "https://foreign.example.test",
            "X-Workspace-Epoch": "3",
            "Idempotency-Key": "cross-origin",
          },
        ),
      ),
      403,
    );
    await new MaintenanceService(db).enter(owner, {
      token: randomUUID(),
      epoch: epochValue,
    });
    epochValue++;
    await data(await upload(), 503);
    await data(await get("/v2/audio?scope=work"), 503);
  });
  it("refuses another account and delegated actors before any body consumption", async () => {
    const a = await data<AudioJob>(await upload());
    const u = await register(
      db,
      `${randomUUID()}@example.test`,
      "SyntheticOtherPassword42!",
      "合成他人",
    );
    const other = sessionCookie(await createSession(db, u.id)).split(";")[0];
    const otherActor: Actor = {
      ownerId: u.id,
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const m = await new MaintenanceService(db).enter(otherActor, {
      token: randomUUID(),
      epoch: 1,
    });
    const migrator = new LegacyMigrationService(db),
      preview = await migrator.preview(otherActor, m),
      prep = await migrator.prepare(otherActor, {
        maintenance: m,
        snapshotToken: preview.snapshotToken,
      });
    const portable = new PortabilityService(db),
      bundle = await portable.exportPrepared(otherActor, {
        runId: prep.runId,
        maintenance: m,
      }),
      restore = await portable.restorePrepared(otherActor, bundle, {
        runId: prep.runId,
        maintenance: m,
      });
    await new PreparedActivationService(db).activate(otherActor, {
      preparationRunId: prep.runId,
      restoreRunId: restore.runId,
      maintenance: m,
      acknowledgement: "unique_truth_forward_repair_only",
      idempotencyKey: randomUUID(),
    });
    await data(await get(`/v2/audio/${a.id}`, other), 404);
    await data(await get(`/v2/audio/${a.id}/media?revision=1`, other), 404);
    const listing = await data<NativeAudioList>(
      await get("/v2/audio?scope=work", other),
    );
    expect(listing.records).toHaveLength(0);
    expect(listing.usedBytes).toBe(0);
    const reader = vi.fn(async () => ({}));
    await expect(
      handleNativeAudio(
        req("/v2/audio", "POST"),
        "/v2/audio",
        db,
        { ...owner, clientId: "delegated" },
        reader,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(reader).not.toHaveBeenCalled();
  });
  it("rechecks session and epoch after reading upload bytes", async () => {
    let once = false;
    const base = db;
    const override: Database = {
      query: base.query.bind(base),
      transaction: async (fn) => {
        const result = await base.transaction(fn);
        if (!once) {
          once = true;
          await base.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [owner.ownerId],
          );
        }
        return result;
      },
    };
    const r = req(
      "/v2/audio?scope=work&filename=synthetic.wav",
      "POST",
      new Uint8Array([1]),
      {
        "Content-Type": "application/octet-stream",
        "X-Workspace-Epoch": "3",
        "Idempotency-Key": "late-body",
      },
    );
    await data(await dispatch(r, override), 409);
    expect(
      (
        await base.query("SELECT id FROM pcl_audio WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
  it("rejects a session revoked after upload preflight without writing sources", async () => {
    let once = false;
    const base = db;
    const override: Database = {
      query: base.query.bind(base),
      transaction: async (fn) => {
        const result = await base.transaction(fn);
        if (!once) {
          once = true;
          await base.query("DELETE FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ]);
        }
        return result;
      },
    };
    const r = req(
      "/v2/audio?scope=work&filename=synthetic.wav",
      "POST",
      new Uint8Array([1]),
      {
        "Content-Type": "application/octet-stream",
        "X-Workspace-Epoch": "3",
        "Idempotency-Key": "revoked-body",
      },
    );
    await data(await dispatch(r, override), 401);
    expect(
      (
        await base.query("SELECT id FROM pcl_audio WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toHaveLength(0);
  });
  it("requires login, verified production email and rate limits heavy uploads", async () => {
    await data(await get("/v2/audio?scope=work", ""), 401);
    vi.stubEnv("NODE_ENV", "production");
    await data(await get("/v2/audio?scope=work"), 403);
    vi.stubEnv("NODE_ENV", "test");
    for (let n = 0; n < 5; n++) await data(await upload());
    await data(await upload(), 429);
  });
  it("bounds stored media by byte capacity and accepts duplicate retries at capacity", async () => {
    const a = new AudioService(db, provider());
    const input = (size: number, key: string) => ({
      bytes: new Uint8Array(size),
      filename: "synthetic.wav",
      scope: "work",
      occurredAt: null,
      idempotencyKey: key,
    });
    await a.ingest(owner, input(24_000_000, "one"));
    await a.ingest(owner, input(24_000_000, "two"));
    const remaining = nativeAudioLimits.mediaBytes - 48_000_000;
    const last = await a.ingest(owner, input(remaining, "three"));
    expect((await a.ingest(owner, input(remaining, "three"))).id).toBe(last.id);
    await expect(a.ingest(owner, input(1, "four"))).rejects.toMatchObject({
      status: 413,
      code: "audio_storage_limit",
    });
  });
  it("lists 20 metadata rows and paginates; stored file count is independently bounded", async () => {
    const a = new AudioService(db, provider());
    for (let n = 0; n < 100; n++)
      await a.ingest(owner, {
        bytes: new Uint8Array([1]),
        filename: "synthetic.wav",
        scope: "work",
        occurredAt: null,
        idempotencyKey: `count-${n}`,
      });
    const page = await data<NativeAudioList>(await get("/v2/audio?scope=work"));
    expect(page.records).toHaveLength(20);
    expect(page.count).toBe(100);
    expect(page.nextAfter).toBeTruthy();
    const next = await data<NativeAudioList>(
      await get(`/v2/audio?scope=work&after=${page.nextAfter}`),
    );
    expect(
      new Set([...page.records, ...next.records].map((r) => r.id)).size,
    ).toBe(40);
    await expect(
      a.ingest(owner, {
        bytes: new Uint8Array([1]),
        filename: "synthetic.wav",
        scope: "work",
        occurredAt: null,
        idempotencyKey: "count-101",
      }),
    ).rejects.toMatchObject({ code: "audio_storage_limit" });
  });
  it("pages ten historical revision summaries without old transcript bodies", async () => {
    const a = await data<AudioJob>(await upload());
    const p = provider();
    await new AudioWorker(db, p).processNext();
    const service = new AudioService(db, p);
    for (let n = 1; n <= 12; n++)
      await service.reviseTranscript(owner, a.id, {
        baseRevision: n,
        idempotencyKey: `revision-${n}`,
        segments: transcript(`【合成】第 ${n} 次更正`).segments,
      });
    const page = await data<{
      records: Array<{ revision: number }>;
      nextBefore: number;
    }>(await get(`/v2/audio/${a.id}/history`));
    expect(page.records).toHaveLength(10);
    expect(page.records[0].revision).toBe(13);
    expect(page.nextBefore).toBe(4);
    expect(JSON.stringify(page)).not.toMatch(
      /segments|transcript"|understanding/,
    );
    const older = await data<{ records: unknown[] }>(
      await get(`/v2/audio/${a.id}/history?before=4`),
    );
    expect(older.records).toHaveLength(3);
  });
});
