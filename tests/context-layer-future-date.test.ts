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
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { CompletionService } from "../src/server/context-layer/completion";
import { PortabilityService } from "../src/server/context-layer/portability";
import { interpretTime } from "../src/server/context-layer/temporal";
import type { Actor } from "../src/shared/types";
import type {
  FutureTerms,
  MemoryRef,
  PublishedContext,
  MemoryRecord,
} from "../src/shared/context-layer";
import type { ChangeFutureDate } from "../src/shared/future-review";
let db: Database, owner: Actor, memory: MemoryService;
const ref = (r: { entityId: string; revision: number }): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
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
async function prepared(scope = "work", actor = owner) {
  const c = await new ContextService(db).prepare(actor, {
    scope,
    task: "继续合成原型",
    budget: 18000,
  });
  if (c.status !== "prepared") throw Error();
  return c.context;
}
async function fixture(
  update: Partial<FutureTerms> = {},
  independentCondition = false,
) {
  const text =
      "【合成显式条件】本人计划2026-10-19提交原型，完成标准是走通流程。",
    confidence = {
      band: "medium" as const,
      reasons: ["明确合成结构化条件，不代表真实承诺"],
    };
  const capture = await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text,
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const source = { captureId: capture.entityId, revision: 1, quote: text },
    event = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成计划表达",
        text,
        occurredAt: null,
        attribution: "user",
      },
      sourceRefs: [source],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
  const person = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "entity",
      entityType: "person",
      label: "合成责任主体",
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [ref(event)],
    idempotencyKey: randomUUID(),
  });
  const terms: FutureTerms = {
    project: null,
    responsible: {
      entity: { type: "member_ref", ...ref(person) },
      attribution: "self",
    },
    recipient: null,
    deliverable: "原型",
    completionCriterion: "走通流程",
    completionEvidence: "user_report",
    occurrence: randomUUID(),
    strength: "plan",
    changeAuthority: "self",
    time: interpretTime({
      expression: "2026-10-19",
      timezone: "+08:00",
      anchor: null,
      source,
    }),
    ...update,
  };
  const directText = "【合成独立原文】此项完成标准必须走通合成流程。";
  const directSource = independentCondition
    ? await memory.ingestCapture(owner, {
        scope: "work",
        streamId: randomUUID(),
        sequence: 0,
        text: directText,
        speaker: "user",
        occurredAt: null,
        idempotencyKey: randomUUID(),
      })
    : null;
  const conditionEvent = directSource
    ? await memory.commitMemory(owner, {
        scope: "work",
        payload: {
          kind: "event",
          title: "合成独立条件表达",
          text: directText,
          occurredAt: null,
          attribution: "user",
        },
        sourceRefs: [
          { captureId: directSource.entityId, revision: 1, quote: directText },
        ],
        derivedFrom: [],
        idempotencyKey: randomUUID(),
      })
    : null;
  const item = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "future_item",
      subject: "合成原型",
      value: text,
      dueAt: terms.time?.instant ?? null,
      status: "open",
      terms,
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [
      ref(event),
      ref(person),
      ...(conditionEvent ? [ref(conditionEvent)] : []),
    ],
    idempotencyKey: randomUUID(),
  });
  const context = await prepared(),
    request: ChangeFutureDate = {
      scope: "work",
      writeEpoch: 1,
      target: ref(item),
      context: readRef(context),
      mode: "real_change",
      deadline: { expression: "2026-10-26", timezone: "+08:00" },
      statement: "【合成日期变更】本人的这一轮个人计划调整为新日期；未执行。",
      idempotencyKey: randomUUID(),
    };
  return { capture, item, context, request, terms, directSource };
}
async function counts() {
  return (
    await db.query(
      "SELECT (SELECT count(*) FROM pcl_captures) AS captures,(SELECT count(*) FROM pcl_objects) AS objects,(SELECT count(*) FROM pcl_commits) AS commits,(SELECT count(*) FROM pcl_jobs) AS jobs",
    )
  ).rows[0];
}
async function decisionSource(item: MemoryRecord) {
  const deps = await Promise.all(
      item.derivedFrom.map((r) => memory.getMemory(owner, r.objectId)),
    ),
    event = deps.find(
      (r) => r.payload.kind === "event" && r.payload.title.startsWith("本人"),
    )!;
  return memory.getCapture(owner, event.sourceRefs[0].captureId);
}
describe("controlled owner finite date changes, synthetic evidence only", () => {
  it.each(["source_correction", "real_change", "pending_agreement"] as const)(
    "%s preserves independent condition event evidence and deletion invalidates the new result",
    async (mode) => {
      const f = await fixture({}, true);
      const result = await memory.changeFutureDate(owner, {
        ...f.request,
        mode,
      });
      expect(
        (await memory.getMemory(owner, result.result.objectId))
          .dependenciesValid,
      ).toBe(true);
      await memory.deleteCapture(owner, f.directSource!.entityId, randomUUID());
      await expect(
        memory.getMemory(owner, result.result.objectId),
      ).rejects.toMatchObject({ code: "not_found" });
      const next = await prepared();
      expect(
        next.selectedRefs.some((r) => r.objectId === result.result.objectId),
      ).toBe(false);
      expect(
        next.selectedRefs.some((r) => r.objectId === f.item.entityId),
      ).toBe(false);
    },
  );
  it("updates the same personal item revision, preserving every condition other than time", async () => {
    const f = await fixture(),
      r = await memory.changeFutureDate(owner, f.request),
      next = await memory.getMemory(owner, r.result.objectId);
    expect(r.result).toEqual({ objectId: f.item.entityId, revision: 2 });
    if (next.payload.kind !== "future_item") throw Error();
    expect({ ...next.payload.terms, time: f.terms.time }).toEqual(f.terms);
    expect(next.payload).toMatchObject({
      status: "open",
      dueAt: null,
      lineage: { kind: "real_change", prior: ref(f.item) },
      terms: {
        time: { precision: "date", localDate: "2026-10-26", instant: null },
      },
    });
    const history = await memory.getHistory(owner, next.id);
    expect(
      history.map((r) =>
        r.payload.kind === "future_item"
          ? r.payload.terms?.time?.localDate
          : null,
      ),
    ).toEqual(["2026-10-19", "2026-10-26"]);
    expect(
      await new ContextService(db).validate(owner, readRef(f.context)),
    ).toEqual({ status: "stale" });
    expect(r).toMatchObject({
      mode: "real_change",
      evidenceKind: "user_report",
      independentVerification: false,
    });
  });
  it("creates a correction successor and retires the old interpretation without rewriting source or occurrence", async () => {
    const f = await fixture(),
      r = await memory.changeFutureDate(owner, {
        ...f.request,
        mode: "source_correction",
      }),
      next = await memory.getMemory(owner, r.result.objectId);
    expect(next.id).not.toBe(f.item.entityId);
    expect(next.payload).toMatchObject({
      lineage: { kind: "source_correction", prior: ref(f.item) },
      terms: {
        occurrence: f.terms.occurrence,
        time: { localDate: "2026-10-26" },
      },
    });
    expect((await memory.getMemory(owner, f.item.entityId)).superseded).toBe(
      true,
    );
    expect((await memory.getCapture(owner, f.capture.entityId)).revision).toBe(
      1,
    );
    expect(next.derivedFrom).toEqual(
      expect.arrayContaining([
        ...(await memory.getHistory(owner, f.item.entityId))[0].derivedFrom,
      ]),
    );
  });
  it("keeps the original agreement and a distinct pending date proposal for a non-unilateral item", async () => {
    const f = await fixture({
        strength: "commitment",
        changeAuthority: "agreement_required",
      }),
      r = await memory.changeFutureDate(owner, {
        ...f.request,
        mode: "pending_agreement",
      }),
      pending = await memory.getMemory(owner, r.result.objectId),
      original = await memory.getMemory(owner, f.item.entityId);
    expect(original).toMatchObject({
      revision: 1,
      superseded: false,
      payload: { terms: { time: { localDate: "2026-10-19" } } },
    });
    expect(pending.payload).toMatchObject({
      kind: "future_change",
      target: ref(f.item),
      status: "pending_agreement",
      proposedTerms: { time: { localDate: "2026-10-26" } },
    });
    expect(pending.derivedFrom).toContainEqual(ref(f.item));
    const context = await prepared();
    expect(context.selectedRefs).toEqual(
      expect.arrayContaining([ref(f.item), r.result]),
    );
    expect(context.unknowns.join(" ")).toContain("原约定继续有效");
  });
  it.each([
    { changeAuthority: "agreement_required" },
    { changeAuthority: "unresolved" },
    { strength: "commitment" },
    { strength: "expectation" },
    { responsible: { entity: null, attribution: "unresolved" } },
  ] as Partial<FutureTerms>[])(
    "rejects unilateral date replacement without partial report: %j",
    async (update) => {
      const f = await fixture(update),
        before = await counts();
      await expect(
        memory.changeFutureDate(owner, f.request),
      ).rejects.toMatchObject({ code: "agreement_required" });
      expect(await counts()).toEqual(before);
    },
  );
  it.each(["source_correction", "real_change", "pending_agreement"] as const)(
    "requires a known reality round even for %s",
    async (mode) => {
      const f = await fixture({ occurrenceStatus: "unresolved" });
      await expect(
        memory.changeFutureDate(owner, { ...f.request, mode }),
      ).rejects.toMatchObject({ code: "future_date_conflict" });
    },
  );
  it("preserves minute precision and the explicitly selected offset", async () => {
    const f = await fixture(),
      r = await memory.changeFutureDate(owner, {
        ...f.request,
        deadline: { expression: "2026-10-26 09:30", timezone: "+08:00" },
      });
    expect(
      (await memory.getMemory(owner, r.result.objectId)).payload,
    ).toMatchObject({
      dueAt: "2026-10-26T01:30:00.000Z",
      terms: { time: { precision: "minute" } },
    });
  });
  it.each([
    { expression: "2026-02-30", timezone: "+08:00" },
    { expression: "2026-10-26 25:00", timezone: "+08:00" },
    { expression: "2026-10-26", timezone: "+14:01" },
    { expression: "下周一", timezone: "+08:00" },
    { expression: "2026-10-26", timezone: "Asia/Shanghai" },
  ])(
    "rejects invalid or unsupported dates atomically: %j",
    async (deadline) => {
      const f = await fixture(),
        before = await counts();
      await expect(
        memory.changeFutureDate(owner, { ...f.request, deadline }),
      ).rejects.toMatchObject({ status: 400 });
      expect(await counts()).toEqual(before);
    },
  );
  it("never modifies a different same-name target and requires current publication selection", async () => {
    const first = await fixture(),
      second = await fixture();
    await expect(
      memory.changeFutureDate(owner, first.request),
    ).rejects.toMatchObject({ code: "future_date_conflict" });
    const current = await prepared();
    const r = await memory.changeFutureDate(owner, {
      ...first.request,
      context: readRef(current),
    });
    expect(r.result.objectId).toBe(first.item.entityId);
    expect((await memory.getMemory(owner, second.item.entityId)).revision).toBe(
      1,
    );
    const other = await prepared("personal");
    await expect(
      memory.changeFutureDate(owner, {
        ...second.request,
        context: readRef(other),
      }),
    ).rejects.toMatchObject({ code: "future_date_conflict" });
  });
  it("checks raw source corrections and wrong target base versions without accepting a late form", async () => {
    const f = await fixture();
    await expect(
      memory.changeFutureDate(owner, {
        ...f.request,
        target: { ...f.request.target, revision: 2 },
      }),
    ).rejects.toMatchObject({ code: "future_date_conflict" });
    const c = await memory.getCapture(owner, f.capture.entityId);
    await memory.ingestCapture(owner, {
      ...c.data,
      captureId: c.id,
      baseRevision: 1,
      text: "【合成】原始日期和责任需要重核。",
      idempotencyKey: randomUUID(),
    });
    await expect(
      memory.changeFutureDate(owner, f.request),
    ).rejects.toMatchObject({ code: "future_date_conflict" });
  });
  it("rejects epoch changes, maintenance, grants, clients, limited scope and additional role/authority fields", async () => {
    const f = await fixture();
    for (const actor of [
      { ...owner, clientId: "synthetic-client" },
      { ...owner, grantId: "synthetic-grant" },
      { ...owner, operations: ["read"] },
      { ...owner, scopes: ["work"] },
    ])
      await expect(
        memory.changeFutureDate(actor, f.request),
      ).rejects.toMatchObject({ status: 403 });
    for (const extra of [
      { responsibility: "other" },
      { datasetId: "default" },
      { changeAuthority: "self" },
    ])
      await expect(
        memory.changeFutureDate(owner, { ...f.request, ...extra } as never),
      ).rejects.toMatchObject({ status: 400 });
    await expect(
      memory.changeFutureDate(owner, { ...f.request, writeEpoch: 2 }),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    await db.query(
      "UPDATE pcl_owner_routes SET mode='maintenance',write_epoch=2,maintenance_token=$2 WHERE owner_id=$1",
      [owner.ownerId, randomUUID()],
    );
    await expect(
      memory.changeFutureDate(owner, f.request),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
  });
  it.each(["source_correction", "real_change", "pending_agreement"] as const)(
    "has an idempotent compound %s receipt and cannot reuse it for another request",
    async (mode) => {
      const f = await fixture(),
        input = { ...f.request, mode },
        r = await memory.changeFutureDate(owner, input),
        before = await counts();
      expect(await memory.changeFutureDate(owner, input)).toEqual({
        ...r,
        decision: { ...r.decision, duplicate: true },
      });
      expect(await counts()).toEqual(before);
      await expect(
        memory.changeFutureDate(owner, { ...input, statement: "合成不同请求" }),
      ).rejects.toMatchObject({ code: "idempotency_conflict" });
    },
  );
  it("serializes competing mode choices and keeps only the first effect", async () => {
    const f = await fixture(),
      all = await Promise.allSettled([
        memory.changeFutureDate(owner, f.request),
        memory.changeFutureDate(owner, {
          ...f.request,
          mode: "source_correction",
          idempotencyKey: randomUUID(),
        }),
      ]);
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(all.filter((r) => r.status === "rejected")).toHaveLength(1);
  });
  it("does not reopen a separately closed owner report", async () => {
    const f = await fixture();
    await new CompletionService(db).report(owner, {
      assessment: "criterion_fulfilled",
      scope: "work",
      context: readRef(f.context),
      target: ref(f.item),
      criterion: "走通流程",
      statement: "【合成报告】模拟本人报告，非真实事项执行。",
      operationId: randomUUID(),
      idempotencyKey: randomUUID(),
    });
    const c = await prepared();
    await expect(
      memory.changeFutureDate(owner, {
        ...f.request,
        target: { objectId: f.item.entityId, revision: 2 },
        context: readRef(c),
      }),
    ).rejects.toMatchObject({ code: "future_date_conflict" });
  });
  it.each(["source_correction", "real_change", "pending_agreement"] as const)(
    "rolls back the entire %s decision if Context expires during final writes",
    async (mode) => {
      const f = await fixture(),
        before = await counts();
      let at = new Date();
      const commit = MemoryService.prototype.commitMemory;
      vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
        async function (this: MemoryService, actor, input) {
          const result = await commit.call(this, actor, input);
          if (input.transition || input.payload.kind === "future_change")
            at = new Date(Date.parse(f.context.expiresAt) + 1);
          return result;
        },
      );
      await expect(
        memory.changeFutureDate(
          owner,
          { ...f.request, mode },
          { now: () => at },
        ),
      ).rejects.toMatchObject({ code: "future_date_conflict" });
      expect(await counts()).toEqual(before);
      expect((await memory.getMemory(owner, f.item.entityId)).revision).toBe(1);
    },
  );
  it.each(["source_correction", "real_change", "pending_agreement"] as const)(
    "keeps generated %s reports out of model work and propagates their revision invalidation",
    async (mode) => {
      const f = await fixture(),
        r = await memory.changeFutureDate(owner, { ...f.request, mode }),
        result = await memory.getMemory(owner, r.result.objectId),
        report = await decisionSource(result);
      expect(report.ownerDecision).toBe(true);
      expect(
        (
          await db.query("SELECT * FROM pcl_text_work WHERE capture_id=$1", [
            report.id,
          ])
        ).rows,
      ).toHaveLength(0);
      expect(
        (await db.query("SELECT * FROM pcl_text_invocations")).rows,
      ).toHaveLength(0);
      await memory.ingestCapture(owner, {
        ...report.data,
        captureId: report.id,
        baseRevision: 1,
        text: "【合成】此前日期登记有误，需重新核对。",
        idempotencyKey: randomUUID(),
      });
      expect((await memory.getMemory(owner, result.id)).dependenciesValid).toBe(
        false,
      );
      if (mode === "pending_agreement")
        expect(
          (await memory.getMemory(owner, f.item.entityId)).dependenciesValid,
        ).toBe(true);
    },
  );
  it("deleting a pending proposal report leaves the original agreement and prevents replay of the deleted result", async () => {
    const f = await fixture(),
      request = { ...f.request, mode: "pending_agreement" as const },
      r = await memory.changeFutureDate(owner, request),
      report = await decisionSource(
        await memory.getMemory(owner, r.result.objectId),
      );
    await memory.deleteCapture(owner, report.id, randomUUID());
    expect(
      (await memory.getMemory(owner, f.item.entityId)).dependenciesValid,
    ).toBe(true);
    await expect(memory.changeFutureDate(owner, request)).rejects.toMatchObject(
      { code: "entity_deleted" },
    );
  });
  it("exports/restores changed dates and pending agreements without making proposals current or re-running models", async () => {
    const f = await fixture(),
      changed = await memory.changeFutureDate(owner, f.request),
      c = await prepared(),
      pending = await memory.changeFutureDate(owner, {
        ...f.request,
        target: changed.result,
        context: readRef(c),
        mode: "pending_agreement",
        deadline: { expression: "2026-10-29", timezone: "+08:00" },
        idempotencyKey: randomUUID(),
      });
    const portable = new PortabilityService(db),
      bundle = await portable.export(owner),
      restored = await portable.restore(owner, bundle);
    expect(restored).toMatchObject({
      status: "verified_isolated",
      active: false,
    });
    const rows = (
      await db.query(
        "SELECT snapshot FROM pcl_object_versions WHERE dataset_id LIKE 'restore:%' AND object_id=$1",
        [changed.result.objectId],
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(
      (await memory.getMemory(owner, changed.result.objectId)).payload,
    ).toMatchObject({ terms: { time: { localDate: "2026-10-26" } } });
    expect(
      (await memory.getMemory(owner, pending.result.objectId)).payload,
    ).toMatchObject({ proposedTerms: { time: { localDate: "2026-10-29" } } });
  });
  it("lets another authorized internal reader continue the changed same-item version", async () => {
    const f = await fixture(),
      r = await memory.changeFutureDate(owner, f.request),
      reader = {
        ...owner,
        clientId: "synthetic-next-reader",
        scopes: ["work"],
        operations: ["read"],
      },
      next = await new ContextService(db).continue(reader, readRef(f.context));
    expect(next.status).toBe("prepared");
    if (next.status !== "prepared") throw Error();
    expect(next.context.selectedRefs).toContainEqual(r.result);
    expect(next.context.selectedRefs).not.toContainEqual(ref(f.item));
  });
});
