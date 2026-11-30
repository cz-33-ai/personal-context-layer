import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { TextUnderstandingService } from "../src/server/context-layer/text";
import { PortabilityService } from "../src/server/context-layer/portability";
import { CompletionService } from "../src/server/context-layer/completion";
import type { Actor } from "../src/shared/types";
import type { TextUnderstanding } from "../src/shared/text-understanding";
import type {
  PublishedContext,
  MemoryRef,
  MemoryRecord,
} from "../src/shared/context-layer";
import type { ReviewFutureCandidate } from "../src/shared/future-review";
let db: Database, owner: Actor, memory: MemoryService;
const original = "【合成核对】合成人物甲计划2026-10-16提交原型。";
const parsed: TextUnderstanding = {
  events: [
    {
      title: "合成原型讨论",
      summary: original,
      evidence: [{ quote: original }],
      observations: [
        {
          kind: "open_loop",
          subject: "合成原型",
          value: original,
          evidence: { quote: original },
          future: {
            intent: "arrangement",
            evidence: { quote: original },
            project: null,
            responsible: { text: "合成人物甲", evidence: { quote: original } },
            recipient: null,
            deliverable: { text: "原型", evidence: { quote: original } },
            completionCriterion: null,
            deadline: { text: "2026-10-16", evidence: { quote: original } },
            strength: { kind: "plan", evidence: { quote: original } },
          },
        },
      ],
    },
  ],
};
const readRef = (c: PublishedContext) => ({
  contextId: c.contextId,
  freshnessToken: c.freshnessToken,
});
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
afterEach(() => vi.restoreAllMocks());
beforeEach(async () => {
  await db.query("DELETE FROM users");
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
    [id, `${id}@example.test`],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  memory = new MemoryService(db);
});
async function fixture() {
  const c = await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text: original,
    occurredAt: null,
    speaker: "unknown",
    idempotencyKey: randomUUID(),
  });
  const batch = await new TextUnderstandingService(db).apply(owner, {
    captureId: c.entityId,
    baseRevision: 1,
    writeEpoch: 1,
    model: "synthetic-review",
    understanding: parsed,
  });
  const candidates = await Promise.all(
    batch.memories.map((r) => memory.getMemory(owner, r.objectId)),
  );
  const item = candidates.find((r) => r.payload.kind === "future_item")!;
  const target = { objectId: item.id, revision: item.revision },
    view = await memory.inspectFutureCandidate(owner, {
      scope: "work",
      target,
    });
  const context = await new ContextService(db).prepare(owner, {
    scope: "work",
    task: "核对合成原型",
    budget: 18000,
  });
  if (context.status !== "prepared") throw Error();
  const request: ReviewFutureCandidate = {
    assessment: "clarify_interpretation",
    scope: "work",
    writeEpoch: 1,
    target,
    reviewToken: view.token,
    context: readRef(context.context),
    responsibility: "self",
    occurrence: "this_item",
    strength: "plan",
    changeAuthority: "self",
    completionCriterion: "实际打开并走通原型流程",
    completionEvidence: "user_report",
    deadline: { expression: "2026-10-19", timezone: "+08:00" },
    statement: "这是本人本轮个人计划；原记录的责任归属和日期理解有误。",
    idempotencyKey: randomUUID(),
  };
  return { capture: c, item, target, view, context: context.context, request };
}
async function counts() {
  return (
    await db.query(
      "SELECT (SELECT count(*) FROM pcl_captures) AS captures,(SELECT count(*) FROM pcl_objects) AS memories,(SELECT count(*) FROM pcl_commits) AS commits,(SELECT count(*) FROM pcl_jobs) AS jobs",
    )
  ).rows[0];
}
async function newContext(actor: Actor = owner) {
  const c = await new ContextService(db).prepare(actor, {
    scope: "work",
    task: "继续合成任务",
    budget: 18000,
  });
  if (c.status !== "prepared") throw Error();
  return c.context;
}
async function reportCapture(result: MemoryRecord) {
  const events = await Promise.all(
    result.derivedFrom.map((r) => memory.getMemory(owner, r.objectId)),
  );
  const event = events.find(
    (r) => r.payload.kind === "event" && r.payload.attribution === "user",
  )!;
  return memory.getCapture(owner, event.sourceRefs[0].captureId);
}
describe("owner candidate review with synthetic text, no real model", () => {
  it("binds the exact source, target and current owner cut without name matching", async () => {
    const f = await fixture();
    expect(f.view.sources).toEqual([
      { captureId: f.capture.entityId, revision: 1, quote: original },
    ]);
    expect(f.view).toMatchObject({
      writeEpoch: 1,
      policyVersion: "future-owner-review-1",
      target: { id: f.item.id },
    });
    expect(
      await memory.inspectFutureCandidate(owner, {
        scope: "work",
        target: f.target,
      }),
    ).toEqual(f.view);
  });
  it("atomically records owner evidence, replaces only the chosen candidate and lets a second reader continue", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request),
      item = await memory.getMemory(owner, r.result.objectId);
    expect(item).toMatchObject({
      dependenciesValid: true,
      payload: {
        epistemicKind: "reported",
        status: "open",
        dueAt: null,
        lineage: { kind: "source_correction", prior: f.target },
        terms: {
          responsible: { attribution: "self" },
          time: { precision: "date", localDate: "2026-10-19", instant: null },
        },
      },
    });
    if (item.payload.kind !== "future_item") throw Error();
    expect(item.payload.terms?.occurrenceStatus).toBeUndefined();
    expect(item.id).not.toBe(f.item.id);
    expect(item.derivedFrom).toEqual(
      expect.arrayContaining(f.item.derivedFrom),
    );
    expect((await memory.getMemory(owner, f.item.id)).superseded).toBe(true);
    const raw = await memory.getCapture(owner, f.capture.entityId);
    expect(raw.data.text).toBe(original);
    expect(raw.data.speaker).toBe("unknown");
    const report = await reportCapture(item);
    expect(report.ownerDecision).toBe(true);
    expect(
      (
        await db.query("SELECT * FROM pcl_text_work WHERE capture_id=$1", [
          report.id,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      await new ContextService(db).validate(owner, readRef(f.context)),
    ).toEqual({ status: "stale" });
    const second = {
        ...owner,
        clientId: "synthetic-second-reader",
        scopes: ["work"],
        operations: ["read"],
      },
      next = await new ContextService(db).continue(second, readRef(f.context));
    expect(next.status).toBe("prepared");
    if (next.status !== "prepared") throw Error();
    expect(next.context.content).toContain("2026-10-19");
    expect(next.context.selectedRefs).toContainEqual(r.result);
    expect(next.context.selectedRefs).not.toContainEqual(f.target);
    expect(r).toMatchObject({
      evidenceKind: "user_report",
      independentVerification: false,
    });
  });
  it("keeps a source-local other person without merging or proving responsibility transfer", async () => {
    const f = await fixture();
    const r = await memory.reviewFutureCandidate(owner, {
      ...f.request,
      responsibility: "source_person",
      strength: "commitment",
      changeAuthority: "agreement_required",
      completionEvidence: "verified_receipt",
    });
    const item = await memory.getMemory(owner, r.result.objectId);
    if (
      item.payload.kind !== "future_item" ||
      f.item.payload.kind !== "future_item"
    )
      throw Error();
    expect(item.payload.terms?.responsible).toEqual({
      ...f.item.payload.terms!.responsible,
      attribution: "other",
    });
    const person = await memory.getMemory(
      owner,
      item.payload.terms!.responsible.entity!.objectId,
    );
    expect(person.payload).toMatchObject({
      identityStatus: "source_local",
      label: "合成人物甲",
    });
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_objects WHERE payload->>'kind'='entity'",
        )
      ).rows,
    ).toHaveLength(1);
  });
  it("preserves explicit unknown responsibility, round, deadline and completion gaps", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, {
        ...f.request,
        responsibility: "unresolved",
        occurrence: "unresolved",
        strength: "unresolved",
        changeAuthority: "unresolved",
        completionCriterion: null,
        completionEvidence: "unresolved",
        deadline: null,
      });
    const item = await memory.getMemory(owner, r.result.objectId);
    expect(item).toMatchObject({
      payload: {
        terms: {
          occurrenceStatus: "unresolved",
          responsible: { entity: null, attribution: "unresolved" },
          time: null,
        },
      },
    });
    const c = await newContext();
    expect(c.unknowns.join(" ")).toContain("现实轮次未决");
    expect(c.unknowns.join(" ")).toContain("责任归属未决");
  });
  it("allows minute precision with an explicit offset without manufacturing date-end timestamps", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, {
        ...f.request,
        deadline: { expression: "2026-10-19 09:30", timezone: "+08:00" },
      });
    expect(
      (await memory.getMemory(owner, r.result.objectId)).payload,
    ).toMatchObject({
      dueAt: "2026-10-19T01:30:00.000Z",
      terms: { time: { precision: "minute" } },
    });
  });
  it.each([
    { responsibility: "source_person" },
    { occurrence: "unresolved" },
    { strength: "commitment" },
    { completionCriterion: null },
  ] as const)(
    "rejects incompatible unilateral authority/completion with no partial report: %j",
    async (update) => {
      const f = await fixture(),
        before = await counts();
      await expect(
        memory.reviewFutureCandidate(owner, { ...f.request, ...update }),
      ).rejects.toMatchObject({ code: "invalid_review_authority" });
      expect(await counts()).toEqual(before);
    },
  );
  it.each([
    { expression: "2026-02-30", timezone: "+08:00" },
    { expression: "2026-10-19 25:00", timezone: "+08:00" },
    { expression: "2026-10-19", timezone: "+14:01" },
    { expression: "明天", timezone: "+08:00" },
    { expression: "2026-10-19", timezone: "Asia/Shanghai" },
  ])(
    "rejects invalid or uncovered dates without partial writes: %j",
    async (deadline) => {
      const f = await fixture(),
        before = await counts();
      await expect(
        memory.reviewFutureCandidate(owner, { ...f.request, deadline }),
      ).rejects.toMatchObject({ status: 400 });
      expect(await counts()).toEqual(before);
    },
  );
  it("has one compound idempotent receipt and cannot replay a different review", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request),
      before = await counts();
    expect(await memory.reviewFutureCandidate(owner, f.request)).toEqual({
      ...r,
      review: { ...r.review, duplicate: true },
    });
    expect(await counts()).toEqual(before);
    await expect(
      memory.reviewFutureCandidate(owner, {
        ...f.request,
        statement: "不同核对",
      }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
  });
  it("serializes competing reviews and never reinstates the retired interpretation", async () => {
    const f = await fixture();
    const all = await Promise.allSettled([
      memory.reviewFutureCandidate(owner, f.request),
      memory.reviewFutureCandidate(owner, {
        ...f.request,
        idempotencyKey: randomUUID(),
      }),
    ]);
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(all.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((await memory.getMemory(owner, f.item.id)).superseded).toBe(true);
  });
  it("rejects a stale preview after a source correction", async () => {
    const f = await fixture();
    await memory.ingestCapture(owner, {
      captureId: f.capture.entityId,
      baseRevision: 1,
      ...(await memory.getCapture(owner, f.capture.entityId)).data,
      text: "【合成核对】日期和责任均需重核。",
      idempotencyKey: randomUUID(),
    });
    const before = await counts();
    await expect(
      memory.reviewFutureCandidate(owner, f.request),
    ).rejects.toMatchObject({ code: "future_review_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("rejects owner-wide changes, wrong tokens, epochs and absent Context selection", async () => {
    const f = await fixture();
    await expect(
      memory.reviewFutureCandidate(owner, {
        ...f.request,
        reviewToken: "0".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "future_review_conflict" });
    await expect(
      memory.reviewFutureCandidate(owner, { ...f.request, writeEpoch: 2 }),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    await memory.ingestCapture(owner, {
      scope: "personal",
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】另一范围的新输入",
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    await expect(
      memory.reviewFutureCandidate(owner, f.request),
    ).rejects.toMatchObject({ code: "future_review_conflict" });
  });
  it("requires the exact candidate in a current context of the same scope", async () => {
    const f = await fixture(),
      other = await new ContextService(db).prepare(owner, {
        scope: "personal",
        task: "合成其他任务",
        budget: 18000,
      });
    if (other.status !== "prepared") throw Error();
    await expect(
      memory.reviewFutureCandidate(owner, {
        ...f.request,
        context: readRef(other.context),
      }),
    ).rejects.toMatchObject({ code: "future_review_conflict" });
  });
  it("denies clients, grant-shaped actors, limited owners and extra field authority", async () => {
    const f = await fixture();
    for (const actor of [
      { ...owner, clientId: "synthetic-agent" },
      { ...owner, grantId: "synthetic-grant" },
      { ...owner, operations: ["read"] },
      { ...owner, scopes: ["work"] },
    ]) {
      await expect(
        memory.inspectFutureCandidate(actor, {
          scope: "work",
          target: f.target,
        }),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        memory.reviewFutureCandidate(actor, f.request),
      ).rejects.toMatchObject({ status: 403 });
    }
    await expect(
      memory.reviewFutureCandidate(owner, {
        ...f.request,
        responsibleId: "invented",
      } as never),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("does not expose a foreign scope or foreign account target", async () => {
    const f = await fixture();
    await expect(
      memory.inspectFutureCandidate(owner, {
        scope: "personal",
        target: f.target,
      }),
    ).rejects.toMatchObject({ code: "future_review_conflict" });
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [id, `${id}@example.test`],
    );
    const other = { ...owner, ownerId: id };
    await expect(
      memory.inspectFutureCandidate(other, { scope: "work", target: f.target }),
    ).rejects.toMatchObject({ status: 404 });
  });
  it("does not offer reviewed/closed items through the undecided-candidate channel", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request);
    await expect(
      memory.inspectFutureCandidate(owner, { scope: "work", target: r.result }),
    ).rejects.toMatchObject({ code: "future_review_ineligible" });
  });
  it("keeps the generated report out of model processing/coverage and a later raw correction re-enters normal processing", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request),
      item = await memory.getMemory(owner, r.result.objectId),
      report = await reportCapture(item);
    await expect(
      new TextUnderstandingService(db).apply(owner, {
        captureId: report.id,
        baseRevision: 1,
        writeEpoch: 1,
        model: "synthetic",
        understanding: { events: [] },
      }),
    ).rejects.toMatchObject({ code: "owner_decision_managed" });
    expect((await newContext()).unknowns.join(" ")).not.toContain(
      "原文尚无可核验的文字处理结果",
    );
    await memory.ingestCapture(owner, {
      ...report.data,
      captureId: report.id,
      baseRevision: 1,
      text: "【合成】本人撤回此前核对，责任重新未知。",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getCapture(owner, report.id)).ownerDecision,
    ).toBeUndefined();
    expect((await memory.getMemory(owner, item.id)).dependenciesValid).toBe(
      false,
    );
    expect(
      (
        await db.query(
          "SELECT revision FROM pcl_text_work WHERE capture_id=$1",
          [report.id],
        )
      ).rows,
    ).toEqual([{ revision: 2 }]);
  });
  it("propagates original source deletion to the review without resurrecting the original candidate", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request);
    await memory.deleteCapture(owner, f.capture.entityId, randomUUID());
    expect((await newContext()).selectedRefs).not.toContainEqual(r.result);
    await expect(memory.getMemory(owner, f.item.id)).rejects.toMatchObject({
      status: 404,
    });
  });
  it("rolls the entire compound decision back when Context expires during final commit", async () => {
    const f = await fixture(),
      before = await counts();
    let at = new Date();
    const commit = MemoryService.prototype.commitMemory;
    vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
      async function (this: MemoryService, actor, input) {
        const r = await commit.call(this, actor, input);
        if (input.transition)
          at = new Date(Date.parse(f.context.expiresAt) + 1);
        return r;
      },
    );
    await expect(
      memory.reviewFutureCandidate(owner, f.request, { now: () => at }),
    ).rejects.toMatchObject({ code: "future_review_conflict" });
    expect(await counts()).toEqual(before);
    expect((await memory.getMemory(owner, f.item.id)).superseded).toBe(false);
  });
  it("exports and restores accepted owner decisions without rebuilding identities, candidates or model work", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request);
    const p = new PortabilityService(db),
      bundle = await p.export(owner),
      restored = await p.restore(owner, bundle);
    expect(restored).toMatchObject({
      active: false,
      status: "verified_isolated",
    });
    expect(
      (
        await db.query(
          "SELECT snapshot FROM pcl_object_versions WHERE dataset_id LIKE 'restore:%' AND object_id=$1",
          [r.result.objectId],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_text_work WHERE dataset_id LIKE 'restore:%'",
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("supports a separate owner completion report only after explicit personal-plan conditions", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request),
      c = await newContext();
    const completed = await new CompletionService(db).report(owner, {
      assessment: "criterion_fulfilled",
      scope: "work",
      context: readRef(c),
      target: r.result,
      criterion: f.request.completionCriterion!,
      statement: "【合成】已实际打开并走通整个原型流程。",
      operationId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    expect(completed).toMatchObject({
      status: "closed",
      evidenceKind: "user_report",
      independentVerification: false,
    });
  });
  it("rejects more than 16 source roots instead of submitting a truncated review", async () => {
    const f = await fixture(),
      extra: MemoryRef[] = [];
    for (let i = 0; i < 16; i++) {
      const text = `【合成附加依据】${i}`,
        c = await memory.ingestCapture(owner, {
          scope: "work",
          streamId: randomUUID(),
          sequence: 0,
          text,
          occurredAt: null,
          speaker: "unknown",
          idempotencyKey: randomUUID(),
        });
      const e = await memory.commitMemory(owner, {
        scope: "work",
        payload: {
          kind: "event",
          title: "合成附加表达",
          text,
          occurredAt: null,
          attribution: "unknown",
        },
        sourceRefs: [{ captureId: c.entityId, revision: 1, quote: text }],
        derivedFrom: [],
        idempotencyKey: randomUUID(),
      });
      extra.push({ objectId: e.entityId, revision: 1 });
    }
    if (f.item.payload.kind !== "future_item") throw Error();
    const more = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        ...f.item.payload,
        subject: "合成另一轮",
        ...(f.item.payload.kind === "future_item"
          ? { terms: { ...f.item.payload.terms!, occurrence: randomUUID() } }
          : {}),
      },
      sourceRefs: [],
      derivedFrom: [...f.item.derivedFrom, ...extra],
      idempotencyKey: randomUUID(),
    });
    await expect(
      memory.inspectFutureCandidate(owner, {
        scope: "work",
        target: { objectId: more.entityId, revision: 1 },
      }),
    ).rejects.toMatchObject({ code: "future_review_limit" });
  });
  it("preserves source-decision no-op provenance and rejects deleted result replays", async () => {
    const f = await fixture(),
      r = await memory.reviewFutureCandidate(owner, f.request),
      item = await memory.getMemory(owner, r.result.objectId),
      report = await reportCapture(item),
      before = await counts();
    expect(
      (
        await memory.ingestCapture(owner, {
          ...report.data,
          captureId: report.id,
          baseRevision: 1,
          idempotencyKey: randomUUID(),
        })
      ).duplicate,
    ).toBe(true);
    expect((await memory.getCapture(owner, report.id)).ownerDecision).toBe(
      true,
    );
    expect(await counts()).toEqual(before);
    await memory.deleteCapture(owner, report.id, randomUUID());
    await expect(
      memory.reviewFutureCandidate(owner, f.request),
    ).rejects.toMatchObject({ code: "entity_deleted" });
    expect((await newContext()).selectedRefs).not.toContainEqual(f.target);
  });
  it("rejects review during owner maintenance without accepting a delayed body", async () => {
    const f = await fixture();
    await db.query(
      "UPDATE pcl_owner_routes SET mode='maintenance',write_epoch=write_epoch+1,maintenance_token=$2 WHERE owner_id=$1",
      [owner.ownerId, randomUUID()],
    );
    await expect(
      memory.reviewFutureCandidate(owner, f.request),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
  });
});
