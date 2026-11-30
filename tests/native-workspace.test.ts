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
import { handleContextLayerApi } from "../src/server/context-layer-http";
import { NativeWorkspaceService } from "../src/server/context-layer/workspace";
import type {
  FutureCandidateReview,
  ChangeFutureDate,
  FutureDateReceipt,
  FutureCandidateReviewReceipt,
  ReviewFutureCandidate,
} from "../src/shared/future-review";
import { TextWorker } from "../src/server/context-layer/text-worker";
import type { InputWaitReference } from "../src/shared/context-layer";
import type { TextProgress } from "../src/shared/text-understanding";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { OutcomeService } from "../src/server/context-layer/outcomes";
import { AudioService } from "../src/server/context-layer/audio";
import type { Actor } from "../src/shared/types";
import type {
  CommitReceipt,
  PublishedContext,
  MemoryRef,
} from "../src/shared/context-layer";
import type {
  NativeWorkspaceSnapshot,
  WorkspaceRouteStatus,
} from "../src/shared/native-workspace";
// Real session/HTTP protocol with synthetic native routing; never formal migration.
let db: Database, owner: Actor, cookie: string, memory: MemoryService;
const origin = "https://native.example.test";
const confidence = { band: "high" as const, reasons: ["合成测试来源"] };
const ref = (r: CommitReceipt): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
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
  vi.stubEnv("OPENAI_API_KEY", "");
  const user = await register(
    db,
    `${randomUUID()}@example.test`,
    "SyntheticNativePassword42!",
    "合成工作台用户",
  );
  cookie = sessionCookie(await createSession(db, user.id)).split(";")[0];
  owner = { ownerId: user.id, scopes: ["all"], operations: ["manage", "read"] };
  memory = new MemoryService(db);
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl') ON CONFLICT(owner_id) DO UPDATE SET backend='pcl'",
    [owner.ownerId],
  );
});
async function call(
  path: string,
  method = "GET",
  data?: unknown,
  session = cookie,
  site = origin,
) {
  return handleApi(
    new Request(`${origin}/api${path}`, {
      method,
      headers: {
        Cookie: session,
        Origin: site,
        "Content-Type": "application/json",
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    }),
    path.split("?")[0],
    db,
  );
}
async function result<T>(
  path: string,
  method = "GET",
  data?: unknown,
  status = 200,
  session = cookie,
): Promise<T> {
  const response = await call(path, method, data, session);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return body as T;
}
const input = (text = "合成讨论原文", scope = "work") => ({
  scope,
  streamId: randomUUID(),
  sequence: 0,
  text,
  speaker: "unknown" as const,
  occurredAt: null,
  idempotencyKey: randomUUID(),
});
async function capture(text?: string, scope?: string) {
  return memory.ingestCapture(owner, input(text, scope));
}
async function prepare(): Promise<PublishedContext> {
  const p = await new ContextService(db).prepare(owner, {
    scope: "work",
    task: "继续合成任务",
    budget: 8000,
  });
  if (p.status !== "prepared") throw Error("invalid fixture");
  return p.context;
}
function contextRef(p: PublishedContext) {
  return { contextId: p.contextId, freshnessToken: p.freshnessToken };
}
async function future(
  evidenceKind: "user_report" | "verified_receipt" = "user_report",
) {
  const c = await memory.ingestCapture(owner, {
    ...input("我计划准备合成原型。"),
    speaker: "user",
  });
  const evidence = {
    captureId: c.entityId,
    revision: c.revision,
    quote: "我计划准备合成原型。",
  };
  const event = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成本人计划",
      text: evidence.quote,
      occurredAt: null,
      attribution: "user",
    },
    sourceRefs: [evidence],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  const person = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "entity",
      entityType: "person",
      label: "合成本人",
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [ref(event)],
    idempotencyKey: randomUUID(),
  });
  const target = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "future_item",
      subject: "合成原型",
      value: "准备原型",
      dueAt: null,
      status: "open",
      epistemicKind: "reported",
      confidence,
      terms: {
        project: null,
        responsible: {
          entity: { ...ref(person), type: "member_ref" },
          attribution: "self",
        },
        recipient: null,
        deliverable: "原型",
        completionCriterion: "打开并走通流程",
        completionEvidence: evidenceKind,
        occurrence: "round-1",
        strength: "plan",
        changeAuthority: "self",
        time: null,
      },
    },
    sourceRefs: [],
    derivedFrom: [ref(event), ref(person)],
    idempotencyKey: randomUUID(),
  });
  return { capture: c, target };
}
async function draft() {
  const f = await future();
  const p = await prepare();
  const outcome = await new OutcomeService(db).record(
    {
      ...owner,
      clientId: "synthetic-agent",
      scopes: ["work"],
      operations: ["read", "propose"],
    },
    {
      scope: "work",
      context: contextRef(p),
      target: ref(f.target),
      operationId: randomUUID(),
      kind: "generated_artifact",
      artifact: { title: "合成草稿", text: "合成原型流程草稿" },
      idempotencyKey: randomUUID(),
    },
  );
  return { ...f, outcome };
}
describe("native owner workspace", () => {
  it("returns only current account route control, including maintenance, without data or credentials", async () => {
    expect(await result<WorkspaceRouteStatus>("/workspace/status")).toEqual({
      backend: "pcl",
      mode: "active",
      writeEpoch: 1,
      datasetId: "default",
    });
    await capture();
    await db.query(
      "UPDATE pcl_owner_routes SET mode='maintenance',maintenance_token=$2 WHERE owner_id=$1",
      [owner.ownerId, randomUUID()],
    );
    expect(await result("/workspace/status")).toEqual({
      backend: "pcl",
      mode: "maintenance",
      writeEpoch: 1,
      datasetId: "default",
    });
    await result("/v2/workspace?scope=work", "GET", undefined, 503);
  });
  it("requires an authenticated verified production owner", async () => {
    await result("/workspace/status", "GET", undefined, 401, "");
    vi.stubEnv("NODE_ENV", "production");
    await result("/workspace/status", "GET", undefined, 403);
    await db.query("UPDATE users SET email_verified_at=now() WHERE id=$1", [
      owner.ownerId,
    ]);
    await result("/workspace/status");
  });
  it("does not permit delegated actors to use workspace controls or HTTP business lanes", async () => {
    const actor = { ...owner, clientId: "synthetic-agent" };
    await expect(
      new NativeWorkspaceService(db).status(actor),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      handleContextLayerApi(
        new Request(`${origin}/v2/workspace`),
        "/v2/workspace",
        db,
        actor,
        async () => ({}),
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("saves unknown raw text without fabricating time, identity or memory and supports idempotent creation", async () => {
    const data = { writeEpoch: 1, input: input("日期仍待确认。") };
    const c = await result<CommitReceipt>(
      "/v2/workspace/captures",
      "POST",
      data,
    );
    expect(
      (await result<CommitReceipt>("/v2/workspace/captures", "POST", data))
        .duplicate,
    ).toBe(true);
    const snap = await result<NativeWorkspaceSnapshot>(
      "/v2/workspace?scope=work",
    );
    expect(snap.captures.records[0]).toMatchObject({
      id: c.entityId,
      data: { speaker: "unknown", occurredAt: null },
    });
    expect(snap.memories.records).toEqual([]);
  });
  it("reads exact current source outside a list page and rejects queries, foreign sources and maintenance", async () => {
    const c = await capture("合成固定版本"),
      path = `/v2/workspace/captures/${c.entityId}`;
    expect(await result(path)).toMatchObject({
      writeEpoch: 1,
      capture: { id: c.entityId, revision: 1, data: { text: "合成固定版本" } },
    });
    await result(path, "PATCH", {
      writeEpoch: 1,
      baseRevision: 1,
      text: "合成新版",
      idempotencyKey: randomUUID(),
    });
    expect(await result(path)).toMatchObject({
      capture: { revision: 2, data: { text: "合成新版" } },
    });
    for (const query of ["?scope=work", "?revision=1", "?datasetId=default"])
      await result(path + query, "GET", undefined, 400);
    await result(path, "GET", undefined, 401, "");
    const other = await register(
      db,
      `${randomUUID()}@example.test`,
      "SyntheticNativePassword42!",
      "合成其他账户",
    );
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [other.id],
    );
    const otherCookie = sessionCookie(await createSession(db, other.id)).split(
      ";",
    )[0];
    await result(path, "GET", undefined, 404, otherCookie);
    await db.query(
      "UPDATE pcl_owner_routes SET mode='maintenance',write_epoch=write_epoch+1,maintenance_token=$2 WHERE owner_id=$1",
      [owner.ownerId, randomUUID()],
    );
    await result(path, "GET", undefined, 503);
  });
  it("reads current text processing through a real owner session without model calls", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    try {
      const c = await capture(),
        path = `/v2/workspace/captures/${c.entityId}/progress`;
      expect(await result(path)).toMatchObject({
        writeEpoch: 1,
        configured: false,
        progress: { captureId: c.entityId, revision: 1, status: "saved" },
      });
      vi.stubEnv("CONTEXT_LAYER_TEXT_ENABLED", "true");
      vi.stubEnv("OPENAI_API_KEY", "synthetic-key");
      expect(await result(path)).toMatchObject({
        configured: true,
        progress: { status: "saved" },
      });
      expect(fetcher).not.toHaveBeenCalled();
      await result(`${path}?scope=work`, "GET", undefined, 400);
      await result(`${path}?datasetId=default`, "GET", undefined, 400);
      await result(path, "GET", undefined, 401, "");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("reports accepted results and the new revision after correction through HTTP", async () => {
    const c = await capture(),
      path = `/v2/workspace/captures/${c.entityId}/progress`;
    const provider = {
      understandingModel: "synthetic-text",
      understand: vi.fn(async () => ({ events: [] })),
    };
    await new TextWorker(db, provider).processNext();
    expect(
      (await result<{ progress: TextProgress }>(path)).progress,
    ).toMatchObject({ status: "no_memory", revision: 1 });
    await result(`/v2/workspace/captures/${c.entityId}`, "PATCH", {
      writeEpoch: 1,
      baseRevision: 1,
      text: "合成新版，需重新理解。",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await result<{ progress: TextProgress }>(path)).progress,
    ).toMatchObject({ status: "saved", revision: 2 });
    expect(provider.understand).toHaveBeenCalledTimes(1);
    await result(`/v2/workspace/captures/${c.entityId}`, "DELETE", {
      writeEpoch: 1,
      baseRevision: 2,
      idempotencyKey: randomUUID(),
    });
    await result(path, "GET", undefined, 404);
  });
  it("hides foreign, absent and audio-located text progress", async () => {
    const u = await register(
        db,
        `${randomUUID()}@example.test`,
        "SyntheticNativePassword42!",
        "合成其他用户",
      ),
      foreign: Actor = {
        ownerId: u.id,
        scopes: ["all"],
        operations: ["manage", "read"],
      };
    const other = await memory.ingestCapture(foreign, input());
    await result(
      `/v2/workspace/captures/${other.entityId}/progress`,
      "GET",
      undefined,
      404,
    );
    await result(
      "/v2/workspace/captures/absent/progress",
      "GET",
      undefined,
      404,
    );
    const timed = await memory.ingestCapture(owner, {
      ...input(),
      sourceLocator: { startMs: 0, endMs: 1000 },
    });
    await result(
      `/v2/workspace/captures/${timed.entityId}/progress`,
      "GET",
      undefined,
      404,
    );
    const old = await capture();
    await db.query(
      "DELETE FROM pcl_text_work WHERE owner_id=$1 AND capture_id=$2",
      [owner.ownerId, old.entityId],
    );
    await result(
      `/v2/workspace/captures/${old.entityId}/progress`,
      "GET",
      undefined,
      404,
    );
  });
  it("blocks progress during maintenance and on retired native routing", async () => {
    const c = await capture(),
      path = `/v2/workspace/captures/${c.entityId}/progress`;
    await db.query(
      "UPDATE pcl_owner_routes SET mode='maintenance',write_epoch=write_epoch+1,maintenance_token=$2 WHERE owner_id=$1",
      [owner.ownerId, randomUUID()],
    );
    await result(path, "GET", undefined, 503);
    await db.query(
      "UPDATE pcl_owner_routes SET mode='active',backend='legacy',maintenance_token=NULL WHERE owner_id=$1",
      [owner.ownerId],
    );
    await result(path, "GET", undefined, 409);
  });
  it("binds an owner candidate review to current HTTP evidence, authority and publication without model calls", async () => {
    const c = await capture("【合成核对】原型日期和责任尚待核对。");
    const e = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成讨论",
        text: "【合成核对】原型日期和责任尚待核对。",
        occurredAt: null,
        attribution: "unknown",
      },
      sourceRefs: [
        {
          captureId: c.entityId,
          revision: 1,
          quote: "【合成核对】原型日期和责任尚待核对。",
        },
      ],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const f = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "future_item",
        subject: "合成原型",
        value: "合成待核对候选",
        status: "open",
        dueAt: null,
        epistemicKind: "inferred",
        confidence,
        terms: {
          project: null,
          responsible: { entity: null, attribution: "unresolved" },
          recipient: null,
          deliverable: "原型",
          completionCriterion: null,
          completionEvidence: "unresolved",
          occurrence: randomUUID(),
          occurrenceStatus: "unresolved",
          strength: "plan",
          changeAuthority: "unresolved",
          time: null,
        },
      },
      sourceRefs: [],
      derivedFrom: [ref(e)],
      idempotencyKey: randomUUID(),
    });
    const inspect = "/v2/workspace/future-review/inspect";
    const view = await result<FutureCandidateReview>(inspect, "POST", {
      writeEpoch: 1,
      input: { scope: "work", target: ref(f) },
    });
    const publication = await prepare();
    const request: ReviewFutureCandidate = {
      assessment: "clarify_interpretation",
      scope: "work",
      writeEpoch: 1,
      target: ref(f),
      reviewToken: view.token,
      context: contextRef(publication),
      responsibility: "self",
      occurrence: "this_item",
      strength: "plan",
      changeAuthority: "self",
      completionCriterion: "实际走通原型",
      completionEvidence: "user_report",
      deadline: { expression: "2026-10-19", timezone: "+08:00" },
      statement: "合成本人核对记录，属于本人这轮计划。",
      idempotencyKey: randomUUID(),
    };
    await result(
      inspect,
      "POST",
      { writeEpoch: 2, input: { scope: "work", target: ref(f) } },
      409,
    );
    await result(
      inspect,
      "POST",
      {
        writeEpoch: 1,
        input: { scope: "work", target: ref(f), datasetId: "default" },
      },
      400,
    );
    await result(
      inspect,
      "POST",
      { writeEpoch: 1, input: { scope: "work", target: ref(f) } },
      401,
      "",
    );
    await result(
      "/v2/workspace/future-review",
      "POST",
      { ...request, assessment: "real_change" },
      400,
    );
    const applied = await result<FutureCandidateReviewReceipt>(
      "/v2/workspace/future-review",
      "POST",
      request,
    );
    expect(applied).toMatchObject({
      evidenceKind: "user_report",
      independentVerification: false,
    });
    expect(
      await result("/v2/context/validate", "POST", contextRef(publication)),
    ).toEqual({ status: "stale" });
    expect(
      (await memory.getMemory(owner, applied.result.objectId)).payload,
    ).toMatchObject({
      terms: {
        responsible: { attribution: "self" },
        time: { localDate: "2026-10-19" },
      },
    });
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("handles owner date modes through current HTTP without widening authority or accepting stale reads", async () => {
    const f = await future(),
      publication = await prepare(),
      path = "/v2/workspace/future-date";
    const request: ChangeFutureDate = {
      scope: "work",
      writeEpoch: 1,
      target: ref(f.target),
      context: contextRef(publication),
      mode: "real_change",
      deadline: { expression: "2026-10-26", timezone: "+08:00" },
      statement: "【合成HTTP】调整本人这一轮个人计划，尚未执行。",
      idempotencyKey: randomUUID(),
    };
    await result(path, "POST", { ...request, responsibility: "other" }, 400);
    await result(path, "POST", { ...request, writeEpoch: 2 }, 409);
    await result(path, "POST", request, 401, "");
    const changed = await result<FutureDateReceipt>(path, "POST", request);
    expect(changed.result).toEqual({
      objectId: f.target.entityId,
      revision: 2,
    });
    expect(
      await result("/v2/context/validate", "POST", contextRef(publication)),
    ).toEqual({ status: "stale" });
    await result(
      path,
      "POST",
      { ...request, idempotencyKey: randomUUID() },
      409,
    );
    const current = await prepare(),
      pending = await result<FutureDateReceipt>(path, "POST", {
        ...request,
        target: changed.result,
        context: contextRef(current),
        mode: "pending_agreement",
        deadline: { expression: "2026-10-29", timezone: "+08:00" },
        idempotencyKey: randomUUID(),
      });
    expect(
      (await memory.getMemory(owner, changed.result.objectId)).payload,
    ).toMatchObject({ terms: { time: { localDate: "2026-10-26" } } });
    expect(
      (await memory.getMemory(owner, pending.result.objectId)).payload,
    ).toMatchObject({
      kind: "future_change",
      status: "pending_agreement",
      proposedTerms: { time: { localDate: "2026-10-29" } },
    });
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("creates and inspects fixed text waits through current owner HTTP without invoking a model", async () => {
    const c = await capture(),
      path = "/v2/workspace/text-waits",
      f = await result<{ reference: InputWaitReference }>(path, "POST", {
        writeEpoch: 1,
        input: {
          scope: "work",
          inputs: [{ captureId: c.entityId, revision: 1 }],
        },
      });
    expect(
      await result("/v2/workspace/input-waits/inspect", "POST", {
        writeEpoch: 1,
        input: f.reference,
      }),
    ).toMatchObject({
      status: "processing",
      boundary: { processorVersion: "text-candidates-1" },
    });
    const r = await result("/v2/context/prepare", "POST", {
      task: "继续合成讨论",
      scope: "work",
      budget: 8000,
      requiredInputs: f.reference,
    });
    expect(r).toMatchObject({
      status: "processing",
      reason: "required_inputs_not_ready",
    });
    expect(r).not.toHaveProperty("context");
    await result(
      path,
      "POST",
      {
        writeEpoch: 2,
        input: {
          scope: "work",
          inputs: [{ captureId: c.entityId, revision: 1 }],
        },
      },
      409,
    );
    await result(
      path,
      "POST",
      {
        writeEpoch: 1,
        input: {
          scope: "work",
          inputs: [{ captureId: c.entityId, revision: 1 }],
          priority: 999,
        },
      },
      400,
    );
    await result(
      path,
      "POST",
      {
        writeEpoch: 1,
        input: {
          scope: "work",
          inputs: [{ captureId: c.entityId, revision: 1 }],
        },
      },
      401,
      "",
    );
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("rejects duplicate/unknown query fields, unsafe scopes and client-selected datasets", async () => {
    for (const path of [
      "/v2/workspace?scope=work&scope=personal",
      "/v2/workspace?scope=all",
      "/v2/workspace?scope=work&datasetId=default",
      "/v2/workspace?scope=work&captureAfter=../escape",
    ]) {
      await result(path, "GET", undefined, 400);
    }
    await result(
      "/v2/workspace/captures",
      "POST",
      { writeEpoch: 1, input: input(), datasetId: "default" },
      400,
    );
  });
  it("uses explicit bounded source pages and reports scope inventory truncation", async () => {
    for (let i = 0; i < 32; i++) await capture(`合成来源${i}`);
    const first = await result<NativeWorkspaceSnapshot>(
      "/v2/workspace?scope=work",
    );
    expect(first.captures.records).toHaveLength(30);
    expect(first.captures.nextAfter).toBeTruthy();
    const second = await result<NativeWorkspaceSnapshot>(
      `/v2/workspace?scope=work&captureAfter=${first.captures.nextAfter}`,
    );
    expect(second.captures.records).toHaveLength(2);
    expect(second.captures.nextAfter).toBeNull();
    expect(
      new Set(
        [...first.captures.records, ...second.captures.records].map(
          (r) => r.id,
        ),
      ).size,
    ).toBe(32);
    // Scope inventory is read-only metadata; no synthetic memory authority required.
    for (let i = 0; i < 101; i++)
      await capture("合成项目资料", `project:synthetic-${i}`);
    const scopes = await result<{ scopes: string[]; complete: boolean }>(
      "/v2/workspace/scopes",
    );
    expect(scopes.scopes).toHaveLength(100);
    expect(scopes.complete).toBe(false);
  });
  it("uses explicit bounded memory pages while preserving dependency validity", async () => {
    const c = await capture();
    for (let i = 0; i < 52; i++)
      await memory.commitMemory(owner, {
        scope: "work",
        payload: {
          kind: "event",
          title: `合成${i}`,
          text: "合成讨论原文",
          occurredAt: null,
          attribution: "unknown",
        },
        sourceRefs: [
          { captureId: c.entityId, revision: 1, quote: "合成讨论原文" },
        ],
        derivedFrom: [],
        idempotencyKey: randomUUID(),
      });
    const first = await result<NativeWorkspaceSnapshot>(
      "/v2/workspace?scope=work",
    );
    expect(first.memories.records).toHaveLength(50);
    const second = await result<NativeWorkspaceSnapshot>(
      `/v2/workspace?scope=work&memoryAfter=${first.memories.nextAfter}`,
    );
    expect(second.memories.records).toHaveLength(2);
    expect(second.memories.nextAfter).toBeNull();
    expect(second.memories.records.every((m) => m.dependenciesValid)).toBe(
      true,
    );
  });
  it("isolates owner and scope in lists and prevents foreign source mutation", async () => {
    const c = await capture("合成私人正文", "personal");
    expect(
      (await result<NativeWorkspaceSnapshot>("/v2/workspace?scope=work"))
        .captures.records,
    ).toEqual([]);
    const other = await register(
      db,
      `${randomUUID()}@example.test`,
      "SyntheticNativePassword42!",
      "合成另一账户",
    );
    const otherCookie = sessionCookie(await createSession(db, other.id)).split(
      ";",
    )[0];
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [other.id],
    );
    const snap = await result<NativeWorkspaceSnapshot>(
      "/v2/workspace?scope=personal",
      "GET",
      undefined,
      200,
      otherCookie,
    );
    expect(JSON.stringify(snap)).not.toContain("合成私人正文");
    await result(
      `/v2/workspace/captures/${c.entityId}`,
      "DELETE",
      { writeEpoch: 1, baseRevision: 1, idempotencyKey: randomUUID() },
      404,
      otherCookie,
    );
  });
  it("source correction removes old dependent judgments and invalidates an existing publication immediately", async () => {
    const f = await future();
    const p = await prepare();
    const data = {
      writeEpoch: 1,
      baseRevision: 1,
      text: "更正：原计划日期和责任人仍待核对。",
      idempotencyKey: randomUUID(),
    };
    await result(`/v2/workspace/captures/${f.capture.entityId}`, "PATCH", data);
    expect(await result("/v2/context/validate", "POST", contextRef(p))).toEqual(
      { status: "stale" },
    );
    const snap = await result<NativeWorkspaceSnapshot>(
      "/v2/workspace?scope=work",
    );
    expect(
      snap.memories.records.find((m) => m.id === f.target.entityId)
        ?.dependenciesValid,
    ).toBe(false);
    expect(
      (
        await result<CommitReceipt>(
          `/v2/workspace/captures/${f.capture.entityId}`,
          "PATCH",
          data,
        )
      ).duplicate,
    ).toBe(true);
    await result(
      `/v2/workspace/captures/${f.capture.entityId}`,
      "PATCH",
      { ...data, text: "另一更正", idempotencyKey: randomUUID() },
      409,
    );
  });
  it("prevents stale-version deletion and redacts dependent data, with repeat receipt", async () => {
    const f = await future();
    const data = {
      writeEpoch: 1,
      baseRevision: 1,
      idempotencyKey: randomUUID(),
    };
    await result(
      `/v2/workspace/captures/${f.capture.entityId}`,
      "DELETE",
      { ...data, baseRevision: 2 },
      409,
    );
    await result(
      `/v2/workspace/captures/${f.capture.entityId}`,
      "DELETE",
      data,
    );
    expect(
      (
        await result<CommitReceipt>(
          `/v2/workspace/captures/${f.capture.entityId}`,
          "DELETE",
          data,
        )
      ).duplicate,
    ).toBe(true);
    const snap = await result<NativeWorkspaceSnapshot>(
      "/v2/workspace?scope=work",
    );
    expect(JSON.stringify(snap)).not.toContain("我计划准备合成原型。");
  });
  it("checks write epoch after reading the body so a delayed old form cannot cross datasets", async () => {
    const data = { writeEpoch: 1, input: input() };
    await expect(
      handleContextLayerApi(
        new Request(`${origin}/api/v2/workspace/captures`, { method: "POST" }),
        "/v2/workspace/captures",
        db,
        owner,
        async () => {
          await db.query(
            "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'synthetic-native-next')",
            [owner.ownerId],
          );
          await db.query(
            "UPDATE pcl_owner_routes SET active_dataset_id='synthetic-native-next',write_epoch=2 WHERE owner_id=$1",
            [owner.ownerId],
          );
          return data;
        },
      ),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    expect(
      (await result<NativeWorkspaceSnapshot>("/v2/workspace?scope=work"))
        .captures.records,
    ).toEqual([]);
  });
  it("refuses legacy and staged/restored routing rather than selecting a dataset from the UI", async () => {
    await db.query(
      "UPDATE pcl_owner_routes SET backend='legacy' WHERE owner_id=$1",
      [owner.ownerId],
    );
    await result("/v2/workspace?scope=work", "GET", undefined, 409);
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'restore:synthetic')",
      [owner.ownerId],
    );
    await db.query(
      "UPDATE pcl_owner_routes SET backend='pcl',active_dataset_id='restore:synthetic' WHERE owner_id=$1",
      [owner.ownerId],
    );
    await result("/v2/workspace?scope=work", "GET", undefined, 503);
  });
  it("accepting an artifact records owner review but keeps the future open", async () => {
    const d = await draft();
    const p = await prepare();
    const input = {
      scope: "work",
      context: contextRef(p),
      outcomeId: d.outcome.outcomeId,
      baseRevision: 1,
      decision: "accept_artifact",
      note: "草稿符合当前标准，尚未执行。",
      idempotencyKey: randomUUID(),
    };
    await result("/v2/workspace/outcomes/review", "POST", {
      writeEpoch: 1,
      input,
    });
    expect(
      (await memory.getMemory(owner, d.target.entityId)).payload,
    ).toMatchObject({ status: "open" });
    const fresh = await prepare();
    expect(fresh.outcomes[0]).toMatchObject({
      reviewDecision: "accept_artifact",
      completionEffect: "none",
    });
  });
  it("cannot review a draft using stale context after source correction", async () => {
    const d = await draft();
    const p = await prepare();
    await result(`/v2/workspace/captures/${d.capture.entityId}`, "PATCH", {
      writeEpoch: 1,
      baseRevision: 1,
      text: "合成计划已更正。",
      idempotencyKey: randomUUID(),
    });
    await result(
      "/v2/workspace/outcomes/review",
      "POST",
      {
        writeEpoch: 1,
        input: {
          scope: "work",
          context: contextRef(p),
          outcomeId: d.outcome.outcomeId,
          baseRevision: 1,
          decision: "accept_artifact",
          note: "旧草稿",
          idempotencyKey: randomUUID(),
        },
      },
      409,
    );
    expect((await prepare()).outcomes[0]).not.toHaveProperty("artifact");
  });
  it("records explicit whole-criterion completion as an owner report, without independent verification", async () => {
    const f = await future();
    const p = await prepare();
    const data = {
      writeEpoch: 1,
      input: {
        assessment: "criterion_fulfilled",
        scope: "work",
        context: contextRef(p),
        target: ref(f.target),
        criterion: "打开并走通流程",
        statement: "已实际走通整个合成流程。",
        operationId: randomUUID(),
        idempotencyKey: randomUUID(),
      },
    };
    expect(
      await result("/v2/workspace/completion", "POST", data),
    ).toMatchObject({
      status: "closed",
      evidenceKind: "user_report",
      independentVerification: false,
    });
    expect(
      (await memory.getMemory(owner, f.target.entityId)).payload,
    ).toMatchObject({ status: "done" });
  });
  it("refuses a user-report shortcut for external receipt requirements", async () => {
    const f = await future("verified_receipt");
    const p = await prepare();
    await result(
      "/v2/workspace/completion",
      "POST",
      {
        writeEpoch: 1,
        input: {
          assessment: "criterion_fulfilled",
          scope: "work",
          context: contextRef(p),
          target: ref(f.target),
          criterion: "打开并走通流程",
          statement: "合成完成声明。",
          operationId: randomUUID(),
          idempotencyKey: randomUUID(),
        },
      },
      409,
    );
  });
  it("rejects cross-origin mutations and oversized source text", async () => {
    expect(
      (
        await call(
          "/v2/workspace/captures",
          "POST",
          { writeEpoch: 1, input: input() },
          cookie,
          "https://foreign.example.test",
        )
      ).status,
    ).toBe(403);
    await result(
      "/v2/workspace/captures",
      "POST",
      { writeEpoch: 1, input: input("x".repeat(64001)) },
      400,
    );
  });
  it("prevents capture-fragment correction and deletion of an audio source", async () => {
    const a = await new AudioService(db, {
      understandingModel: "synthetic",
      transcribe: async () => {
        throw Error("No provider calls in this fixture");
      },
      understand: async () => {
        throw Error("No provider calls in this fixture");
      },
    }).ingest(owner, {
      scope: "work",
      bytes: new Uint8Array([1, 2, 3]),
      filename: "synthetic.wav",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    // Synthetic relation exercises the real audio-origin gate, without provider calls.
    const c = await capture();
    await db.query(
      "INSERT INTO pcl_audio_capture_links(dataset_id,owner_id,audio_id,audio_revision,capture_id,capture_revision,segment_index) VALUES('default',$1,$2,1,$3,1,0)",
      [owner.ownerId, a.id, c.entityId],
    );
    for (const method of ["PATCH", "DELETE"]) {
      await result(
        `/v2/workspace/captures/${c.entityId}`,
        method,
        {
          writeEpoch: 1,
          baseRevision: 1,
          idempotencyKey: randomUUID(),
          ...(method === "PATCH" ? { text: "更正音频" } : {}),
        },
        409,
      );
    }
  });
});
it("native recovery namespace reports the exact dataset even at the same epoch without admitting an unusable data route", async () => {
  await db.query(
    "UPDATE pcl_owner_routes SET active_dataset_id='synthetic-unadmitted-dataset' WHERE owner_id=$1",
    [owner.ownerId],
  );
  expect(await result("/workspace/status")).toEqual({
    backend: "pcl",
    mode: "active",
    writeEpoch: 1,
    datasetId: "synthetic-unadmitted-dataset",
  });
  await result("/v2/workspace?scope=work", "GET", undefined, 503);
});
