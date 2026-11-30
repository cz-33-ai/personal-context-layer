import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureOAuthSchema } from "../src/server/oauth";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { InputWaitService } from "../src/server/context-layer/input-wait";
import { interpretTime } from "../src/server/context-layer/temporal";
import type { Actor } from "../src/shared/types";
import type {
  FutureTerms,
  MemoryRef,
  PublishedContext,
} from "../src/shared/context-layer";
import {
  taskFieldLabels,
  type FutureTaskRequirement,
} from "../src/shared/task-requirements";
let db: Database, owner: Actor, memory: MemoryService;
const scope = "work",
  confidence = { band: "medium" as const, reasons: ["明确合成任务条件测试"] };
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
  await ensureOAuthSchema(db);
});
afterAll(async () => await db.close?.());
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
async function fixture(sourceScope = scope, patch: Partial<FutureTerms> = {}) {
  const text = "【合成】本轮原型是本人个人计划，2026-11-01按合成检查表提交。";
  const capture = await memory.ingestCapture(owner, {
    scope: sourceScope,
    streamId: randomUUID(),
    sequence: 0,
    text,
    occurredAt: "2026-10-13T09:00:00Z",
    speaker: "user",
    idempotencyKey: randomUUID(),
  });
  const source = { captureId: capture.entityId, revision: 1, quote: text };
  const event = await memory.commitMemory(owner, {
    scope: sourceScope,
    payload: {
      kind: "event",
      title: "合成任务来源",
      text,
      occurredAt: null,
      attribution: "user",
    },
    sourceRefs: [source],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  const person = await memory.commitMemory(owner, {
    scope: sourceScope,
    payload: {
      kind: "entity",
      entityType: "person",
      label: "合成责任对象",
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
    deliverable: "合成原型",
    completionCriterion: "合成检查表提交",
    completionEvidence: "user_report",
    occurrence: randomUUID(),
    strength: "plan",
    changeAuthority: "self",
    time: interpretTime({
      expression: "2026-11-01",
      timezone: "+08:00",
      anchor: null,
      source,
    }),
    ...patch,
  };
  const item = await memory.commitMemory(owner, {
    scope: sourceScope,
    payload: {
      kind: "future_item",
      subject: "合成任务事项",
      value: "合成计划",
      status: "open",
      dueAt: null,
      terms,
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [ref(event), ref(person)],
    idempotencyKey: randomUUID(),
  });
  return { capture, event, person, item, terms };
}
async function prepare(
  requiredFuture?: FutureTaskRequirement[],
  budget = 40000,
  options: ConstructorParameters<typeof ContextService>[1] = {},
) {
  const r = await new ContextService(db, options).prepare(owner, {
    scope,
    task: "核验明确选择的任务条件",
    budget,
    ...(requiredFuture ? { requiredFuture } : {}),
  });
  if (r.status !== "prepared") throw Error(JSON.stringify(r));
  return r.context;
}
const need = (
  target: MemoryRef,
  fields: FutureTaskRequirement["fields"],
): FutureTaskRequirement[] => [{ target, fields }];
describe("explicit task requirements", () => {
  it("scope material readiness without explicit fields is not task sufficiency", async () => {
    await fixture();
    const c = await prepare();
    expect(c.taskAssessment).toMatchObject({
      status: "not_evaluated",
      permission: "none",
      checks: [],
    });
    expect(await new ContextService(db).validate(owner, readRef(c))).toEqual({
      status: "current",
    });
  });
  it("checks all declared current personal-plan conditions and publishes no execution authority", async () => {
    const f = await fixture(),
      c = await prepare(
        need(
          ref(f.item),
          Object.keys(taskFieldLabels) as FutureTaskRequirement["fields"],
        ),
      );
    expect(c.taskAssessment).toMatchObject({
      status: "meets_declared_requirements",
      permission: "none",
      checks: [{ target: ref(f.item), missing: [] }],
    });
    expect(c.selectedRefs).toContainEqual(ref(f.item));
    expect(await new ContextService(db).validate(owner, readRef(c))).toEqual({
      status: "current",
      taskAssessment: c.taskAssessment,
    });
    expect(c.approximateTokens).toBe(Array.from(JSON.stringify(c)).length);
  });
  it("non-self reference may be explicit while self authority and acceptance remain unavailable", async () => {
    const f = await fixture(scope, {
        responsible: { entity: null, attribution: "unresolved" },
        changeAuthority: "agreement_required",
        completionEvidence: "verified_receipt",
      }),
      c = await prepare(
        need(ref(f.item), [
          "change_authority",
          "completion_evidence",
          "self_change",
          "self_completion",
          "responsibility",
        ]),
      );
    expect(c.taskAssessment?.status).toBe("blocked");
    expect(c.taskAssessment?.checks[0].missing.map((m) => m.field)).toEqual([
      "self_change",
      "self_completion",
      "responsibility",
    ]);
    expect(c.taskAssessment?.permission).toBe("none");
    expect(c.coverage).toBe("partial");
  });
  it("unknown physical round, strength, date and criterion are gaps despite a technical occurrence key", async () => {
    const f = await fixture(scope, {
        occurrenceStatus: "unresolved",
        strength: "unresolved",
        time: null,
        completionCriterion: null,
      }),
      c = await prepare(
        need(ref(f.item), [
          "occurrence",
          "strength",
          "deadline",
          "completion_criterion",
        ]),
      );
    expect(c.taskAssessment?.checks[0].missing.map((m) => m.field)).toEqual([
      "occurrence",
      "strength",
      "deadline",
      "completion_criterion",
    ]);
    expect(c.selectedRefs).toContainEqual(ref(f.item));
  });
  it("budget failure cannot claim fields met or publish target body", async () => {
    const f = await fixture(),
      c = await prepare(need(ref(f.item), ["strength"]), 200);
    expect(c.coverage).toBe("insufficient_budget");
    expect(c.selectedRefs).toEqual([]);
    expect(c.content).toBe("");
    expect(c.taskAssessment).toMatchObject({
      status: "blocked",
      blockers: ["content_unavailable"],
    });
    expect(c.budgetRequirement!.estimatedMinimum).toBeGreaterThan(200);
  });
  it("incomplete scope cannot evaluate or disclose truncated target material", async () => {
    const f = await fixture(),
      c = await prepare(need(ref(f.item), ["strength"]), 40000, { window: 1 });
    expect(c.queryComplete).toBe(false);
    expect(c.content).toBe("");
    expect(c.taskAssessment).toMatchObject({
      status: "blocked",
      blockers: ["query_incomplete", "content_unavailable"],
    });
    expect(c.taskAssessment!.checks[0].missing).toEqual([
      { field: "target", reason: "query_incomplete" },
    ]);
  });
  it("foreign scope, unknown object and wrong version return the same unavailable shape", async () => {
    const f = await fixture("personal");
    for (const target of [
      ref(f.item),
      { objectId: "mem_unknown", revision: 1 },
      { objectId: f.item.entityId, revision: 2 },
    ]) {
      const c = await prepare(need(target, ["strength"]));
      expect(c.taskAssessment?.checks).toEqual([
        {
          target,
          fields: ["strength"],
          missing: [{ field: "target", reason: "target_unavailable" }],
        },
      ]);
      expect(c.content).not.toContain("合成责任对象");
      expect(c.taskAssessment?.blockers).toEqual([]);
    }
  });
  it("new interpretation retires old read; continue preserves exact old target until explicitly replaced", async () => {
    const f = await fixture(),
      required = need(ref(f.item), ["strength", "occurrence"]),
      first = await prepare(required),
      svc = new ContextService(db);
    const event = await memory.ingestCapture(owner, {
      scope,
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】澄清原标准",
      occurredAt: null,
      speaker: "user",
      idempotencyKey: randomUUID(),
    });
    const report = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "合成更正",
        text: "【合成】澄清原标准",
        attribution: "user",
        occurredAt: null,
      },
      sourceRefs: [
        { captureId: event.entityId, revision: 1, quote: "【合成】澄清原标准" },
      ],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const original = await memory.getMemory(owner, f.item.entityId);
    if (original.payload.kind !== "future_item") throw Error();
    const changed = await memory.commitMemory(owner, {
      scope,
      payload: original.payload,
      transition: { kind: "source_correction", prior: ref(f.item) },
      sourceRefs: original.sourceRefs,
      derivedFrom: [...original.derivedFrom, ref(report)],
      idempotencyKey: randomUUID(),
    });
    expect(await svc.validate(owner, readRef(first))).toEqual({
      status: "stale",
    });
    const retained = await svc.continue(owner, {
      ...readRef(first),
      budget: 40000,
    });
    if (retained.status !== "prepared") throw Error();
    expect(retained.context.taskAssessment?.status).toBe("blocked");
    expect(retained.context.taskAssessment?.checks[0].target).toEqual(
      ref(f.item),
    );
    const renewed = await svc.continue(owner, {
      ...readRef(first),
      requiredFuture: need(ref(changed), ["strength", "occurrence"]),
    });
    if (renewed.status !== "prepared") throw Error();
    expect(renewed.context.taskAssessment?.status).toBe(
      "meets_declared_requirements",
    );
    expect(renewed.context.taskAssessment?.checks[0].target).toEqual(
      ref(changed),
    );
    expect(renewed.context.scope).toBe(scope);
  });
  it("exact revision mismatch cannot be treated as a requiredMemory revision barrier", async () => {
    const f = await fixture();
    const c = await prepare(
      need({ objectId: f.item.entityId, revision: 2 }, ["strength"]),
    );
    expect(c.taskAssessment?.status).toBe("blocked");
  });
  it("does not bypass fixed text input waiting", async () => {
    const f = await fixture();
    const wait = await new InputWaitService(db).createText(owner, {
      scope,
      inputs: [{ captureId: f.capture.entityId, revision: 1 }],
    });
    const r = await new ContextService(db).prepare(owner, {
      scope,
      task: "合成等待与字段核验",
      budget: 40000,
      requiredFuture: need(ref(f.item), ["strength"]),
      requiredInputs: wait.reference,
    });
    expect(r.status).toBe("processing");
    expect(r).not.toHaveProperty("context");
  });
  it.each(
    [
      [],
      [{ target: { objectId: "mem_unknown", revision: 1 }, fields: [] }],
      [
        {
          target: { objectId: "mem_unknown", revision: 1 },
          fields: ["strength", "strength"],
        },
      ],
      [
        {
          target: { objectId: "mem_unknown", revision: 1 },
          fields: ["self_consent"],
        },
      ],
      Array.from({ length: 17 }, (_, i) => ({
        target: { objectId: `mem_${i}`, revision: 1 },
        fields: ["strength"],
      })),
      [
        { target: { objectId: "mem_x", revision: 1 }, fields: ["strength"] },
        { target: { objectId: "mem_x", revision: 2 }, fields: ["deadline"] },
      ],
    ].map((requiredFuture) => ({ requiredFuture })),
  )(
    "rejects empty, duplicated, unknown or excessive requirements %j",
    async ({ requiredFuture }) => {
      await expect(
        new ContextService(db).prepare(owner, {
          scope,
          task: "合成边界",
          requiredFuture,
        } as never),
      ).rejects.toMatchObject({ code: "invalid_context" });
    },
  );
});
