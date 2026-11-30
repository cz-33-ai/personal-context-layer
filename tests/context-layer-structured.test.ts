import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { AudioService } from "../src/server/context-layer/audio";
import {
  dateOverdue,
  interpretTime,
} from "../src/server/context-layer/temporal";
import type { Actor } from "../src/shared/types";
import type {
  EntityRef,
  FutureTerms,
  MemoryRef,
  MemoryWrite,
  TimeInput,
} from "../src/shared/context-layer";

// All people, tasks, dates and provider results are synthetic fixtures.
const scope = "project:synthetic-structured";
const confidence = {
  band: "high" as const,
  reasons: ["显式合成输入；不代表模型质量"],
};
let db: Database;
let owner: Actor;
let memory: MemoryService;
let state: StateService;
let person: EntityRef;
let project: EntityRef;
const now = new Date("2026-10-10T03:00:00Z");
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
    [id, `${id}@example.test`],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  memory = new MemoryService(db);
  state = new StateService(db, { now: () => now });
  const identity = await event("合成人物甲与合成项目的独立身份来源");
  person = await entity("person", "合成人物甲", identity.ref);
  project = await entity("project", "合成项目", identity.ref);
});
async function event(
  text: string,
  occurredAt: string | null = "2026-10-10T09:00:00+08:00",
  speaker: "user" | "other" | "unknown" = "user",
) {
  const cap = await memory.ingestCapture(owner, {
    streamId: randomUUID(),
    sequence: 0,
    scope,
    text,
    occurredAt,
    speaker,
    idempotencyKey: randomUUID(),
  });
  const source = { captureId: cap.entityId, revision: 1, quote: text };
  const committed = await memory.commitMemory(owner, {
    scope,
    payload: {
      kind: "event",
      title: "合成表达",
      text,
      occurredAt,
      attribution: speaker,
    },
    sourceRefs: [source],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  return { ref: { objectId: committed.entityId, revision: 1 }, source, cap };
}
function asRef(ref: MemoryRef): MemoryRef {
  return { objectId: ref.objectId, revision: ref.revision };
}
async function entity(
  entityType: "person" | "project",
  label: string,
  event: MemoryRef,
): Promise<EntityRef> {
  const committed = await memory.commitMemory(owner, {
    scope,
    payload: {
      kind: "entity",
      entityType,
      label,
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [event],
    idempotencyKey: randomUUID(),
  });
  return { objectId: committed.entityId, revision: 1, type: "member_ref" };
}
function terms(
  source: Awaited<ReturnType<typeof event>>,
  expression = "2026-10-16",
  changes: Partial<FutureTerms> = {},
): FutureTerms {
  return {
    project,
    responsible: { entity: person, attribution: "self" },
    recipient: null,
    deliverable: "可打开的原型",
    completionCriterion: "打开并完成一条合成流程",
    occurrence: "round-1",
    strength: "plan",
    changeAuthority: "self",
    time: interpretTime({
      expression,
      source: source.source,
      timezone: "+08:00",
      anchor: null,
    }),
    ...changes,
  };
}
function write(
  source: Awaited<ReturnType<typeof event>>,
  fields = terms(source),
): MemoryWrite {
  return {
    scope,
    payload: {
      kind: "future_item",
      subject: "合成项目",
      value: "交付合成原型",
      dueAt: fields.time?.instant ?? null,
      status: "open",
      epistemicKind: "reported",
      confidence,
      terms: fields,
    },
    sourceRefs: [],
    derivedFrom: [source.ref, asRef(person), asRef(project)],
    idempotencyKey: randomUUID(),
  };
}
function reader(id: string): Actor {
  return { ...owner, scopes: [scope], operations: ["read"], clientId: id };
}

describe("structured future semantics", () => {
  it("retires a mistaken interpretation atomically and gives another reader the corrected member and date", async () => {
    const original = await event("我负责，2026-10-16 提交原型。");
    const first = await memory.commitMemory(owner, write(original));
    const corrected = await event(
      "更正原记录：由合成人物乙负责，2026-10-19 提交原型。",
    );
    const personB = await entity("person", "合成人物乙", corrected.ref);
    const fields = terms(corrected, "2026-10-19", {
      responsible: { entity: personB, attribution: "other" },
      strength: "expectation",
      changeAuthority: "agreement_required",
    });
    const input = write(corrected, fields);
    input.derivedFrom = [corrected.ref, asRef(personB), asRef(project)];
    input.transition = {
      kind: "source_correction",
      prior: { objectId: first.entityId, revision: 1 },
    };
    const second = await memory.commitMemory(owner, input);
    await expect(
      memory.commitMemory(owner, write(original)),
    ).rejects.toMatchObject({ code: "occurrence_exists" });
    await expect(
      memory.commitMemory(owner, { ...input, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: "correction_superseded" });
    expect((await memory.commitMemory(owner, input)).duplicate).toBe(true);
    expect((await memory.getMemory(owner, first.entityId)).superseded).toBe(
      true,
    );
    const latest = await state.getState(reader("agent-b"), scope);
    const open = latest.entries.filter((e) => e.key === "open_loops");
    expect(open).toHaveLength(1);
    expect(open[0].terms?.responsible).toEqual(fields.responsible);
    expect(open[0].terms?.time?.localDate).toBe("2026-10-19");
    const context = await state.getContext(reader("agent-b"), {
      task: "继续准备交付",
      scope,
      budget: 16000,
    });
    // Corrected source material remains inspectable in Memory history, outside current context.
    expect(context.content).not.toContain("2026-10-16");
    expect(context.selectedRefs).toContainEqual({
      objectId: second.entityId,
      revision: 1,
    });
    expect(
      context.selectedRefs.some((r) => r.objectId === first.entityId),
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, second.entityId)).payload,
    ).toMatchObject({ lineage: { kind: "source_correction" } });
    expect(
      (await memory.getHistory(owner, first.entityId))[0].dependenciesValid,
    ).toBe(false);
  });

  it("rolls back retirement, history and sequence together if the outbox write fails", async () => {
    const original = await event("2026-10-16 提交。");
    const first = await memory.commitMemory(owner, write(original));
    const correction = await event("更正：2026-10-19 提交。");
    const input = {
      ...write(correction, terms(correction, "2026-10-19")),
      transition: {
        kind: "source_correction" as const,
        prior: { objectId: first.entityId, revision: 1 },
      },
    };
    function rejectOutbox(database: Database): Database {
      return {
        async query(sql, params) {
          if (/INSERT INTO pcl_jobs/.test(sql))
            throw new Error("synthetic outbox failure");
          return database.query(sql, params);
        },
        transaction(fn) {
          return database.transaction((tx) => fn(rejectOutbox(tx)));
        },
      };
    }
    const before = await state.getState(owner, scope);
    await expect(
      new MemoryService(rejectOutbox(db)).commitMemory(owner, input),
    ).rejects.toThrow("synthetic outbox failure");
    expect((await memory.getMemory(owner, first.entityId)).superseded).toBe(
      false,
    );
    expect((await state.getState(owner, scope)).memorySequence).toBe(
      before.memorySequence,
    );
    expect(await memory.getHistory(owner, first.entityId)).toHaveLength(1);
    await memory.commitMemory(owner, input);
    expect((await memory.getMemory(owner, first.entityId)).superseded).toBe(
      true,
    );
  });

  it("limits history and support roots to the current owner and authorized scope", async () => {
    const source = await event("2026-10-16 提交。");
    const first = await memory.commitMemory(owner, write(source));
    const denied = { ...reader("agent-b"), scopes: ["personal"] };
    await expect(
      memory.getHistory(denied, first.entityId),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      memory.getSupportRoots(denied, first.entityId),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await memory.deleteCapture(owner, source.cap.entityId, randomUUID());
    await expect(
      memory.getHistory(owner, first.entityId),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps the same occurrence ID and historical dates for a real self-plan reschedule", async () => {
    const original = await event("我计划 2026-10-16 提交。");
    const first = await memory.commitMemory(owner, write(original));
    const changed = await event("现在将我的计划改为 2026-10-19 提交。");
    const input = {
      ...write(changed, terms(changed, "2026-10-19")),
      objectId: first.entityId,
      baseRevision: 1,
      transition: {
        kind: "real_change" as const,
        prior: { objectId: first.entityId, revision: 1 },
      },
    };
    const next = await memory.commitMemory(owner, input);
    expect(next.entityId).toBe(first.entityId);
    expect(next.revision).toBe(2);
    const history = await memory.getHistory(owner, first.entityId);
    expect(history).toHaveLength(2);
    expect(history[0].payload).toMatchObject({
      terms: { time: { localDate: "2026-10-16" } },
    });
    expect(history[1].payload).toMatchObject({
      lineage: { kind: "real_change" },
      terms: { time: { localDate: "2026-10-19" } },
    });
    await expect(
      memory.commitMemory(owner, { ...input, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
  });

  it("preserves an agreement and records a unilateral intention as a pending change", async () => {
    const original = await event("我们约定 2026-10-16 提交。");
    const fields = terms(original, "2026-10-16", {
      strength: "commitment",
      changeAuthority: "agreement_required",
    });
    const first = await memory.commitMemory(owner, write(original, fields));
    const changed = await event("我想改成 2026-10-19，尚未取得对方同意。");
    const proposed = terms(changed, "2026-10-19", {
      strength: "commitment",
      changeAuthority: "agreement_required",
    });
    const target = { objectId: first.entityId, revision: 1 };
    await expect(
      memory.commitMemory(owner, {
        ...write(changed, proposed),
        objectId: first.entityId,
        baseRevision: 1,
        transition: { kind: "real_change", prior: target },
      }),
    ).rejects.toMatchObject({ code: "agreement_required" });
    await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "future_change",
        subject: "合成项目",
        value: "希望改期，等待同意",
        target,
        proposedTerms: proposed,
        status: "pending_agreement",
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [changed.ref, asRef(person), asRef(project), target],
      idempotencyKey: randomUUID(),
    });
    const latest = await state.getState(reader("agent-b"), scope);
    expect(
      latest.entries.find((e) => e.key === "open_loops")?.terms?.time
        ?.localDate,
    ).toBe("2026-10-16");
    expect(
      latest.entries.find((e) => e.key === "pending_changes")?.terms?.time
        ?.localDate,
    ).toBe("2026-10-19");
    const context = await state.getContext(reader("agent-b"), {
      scope,
      task: "继续交付",
      budget: 16000,
    });
    expect(context.content).toContain("pending_agreement");
    expect(context.coverage).toBe("partial");
  });

  it("rejects transfer of responsibility as a self-authorized plan revision", async () => {
    const original = await event("我计划 2026-10-16 提交。");
    const first = await memory.commitMemory(owner, write(original));
    const changed = await event("希望乙接手，2026-10-19 提交。");
    const personB = await entity("person", "乙", changed.ref);
    const input = write(
      changed,
      terms(changed, "2026-10-19", {
        responsible: { entity: personB, attribution: "other" },
      }),
    );
    input.derivedFrom = [changed.ref, asRef(personB), asRef(project)];
    await expect(
      memory.commitMemory(owner, {
        ...input,
        objectId: first.entityId,
        baseRevision: 1,
        transition: {
          kind: "real_change",
          prior: { objectId: first.entityId, revision: 1 },
        },
      }),
    ).rejects.toMatchObject({ code: "agreement_required" });
  });

  it("leaves ambiguous responsibility and dates unresolved", async () => {
    const source = await event("原型周五提交，谁负责尚未定。");
    const fields = terms(source, "周五", {
      responsible: { entity: null, attribution: "unresolved" },
      completionCriterion: null,
    });
    const input = write(source, fields);
    input.derivedFrom = [source.ref, asRef(project)];
    await memory.commitMemory(owner, input);
    const latest = await state.getState(reader("agent-b"), scope);
    expect(latest.entries[0].terms?.responsible.attribution).toBe("unresolved");
    expect(latest.entries[0].dueAt).toBeNull();
    expect(latest.unknowns.join(" ")).toContain("不能默认为本人义务");
    expect(latest.unknowns.join(" ")).toContain("不能猜测");
  });

  it("does not merge homonymous people, and rejects name-only or wrong-type references", async () => {
    const source = await event("合成人物甲计划 2026-10-16 提交。");
    const second = await entity("person", "合成人物甲", source.ref);
    expect(second.objectId).not.toBe(person.objectId);
    expect(
      (await memory.listMemory(owner, scope)).filter(
        (r) => r.payload.kind === "entity" && r.payload.label === "合成人物甲",
      ),
    ).toHaveLength(2);
    const input = write(
      source,
      terms(source, "2026-10-16", {
        responsible: { entity: project, attribution: "self" },
      }),
    );
    input.derivedFrom = [source.ref, asRef(project)];
    await expect(memory.commitMemory(owner, input)).rejects.toMatchObject({
      code: "invalid_entity_ref",
    });
    await expect(
      memory.commitMemory(owner, {
        ...write(source),
        payload: {
          ...write(source).payload,
          terms: {
            ...terms(source),
            responsible: {
              entity: {
                type: "group_ref",
                objectId: person.objectId,
                revision: 1,
              },
              attribution: "self",
            },
          },
        },
      } as unknown as MemoryWrite),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("rejects editing a structured item without a transition or downgrading its terms", async () => {
    const source = await event("2026-10-16 提交。");
    const first = await memory.commitMemory(owner, write(source));
    const input = {
      ...write(source),
      objectId: first.entityId,
      baseRevision: 1,
    };
    await expect(memory.commitMemory(owner, input)).rejects.toMatchObject({
      code: "missing_transition",
    });
    if (input.payload.kind !== "future_item") throw new Error("fixture");
    delete input.payload.terms;
    await expect(memory.commitMemory(owner, input)).rejects.toMatchObject({
      code: "identity_conflict",
    });
  });

  it("requires a new source, and does not accept a copied summary as a change", async () => {
    const source = await event("2026-10-16 提交。");
    const first = await memory.commitMemory(owner, write(source));
    const copied = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "另一个摘要",
        text: source.source.quote,
        occurredAt: "2026-10-10T09:00:00+08:00",
        attribution: "user",
      },
      sourceRefs: [source.source],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const input = {
      ...write(source),
      objectId: first.entityId,
      baseRevision: 1,
      transition: {
        kind: "real_change" as const,
        prior: { objectId: first.entityId, revision: 1 },
      },
    };
    input.derivedFrom = [
      { objectId: copied.entityId, revision: 1 },
      asRef(person),
      asRef(project),
    ];
    await expect(memory.commitMemory(owner, input)).rejects.toMatchObject({
      code: "missing_change_evidence",
    });
  });

  it("invalidates a structured future immediately on source revision", async () => {
    const source = await event("2026-10-16 提交。");
    const first = await memory.commitMemory(owner, write(source));
    const cap = await memory.getCapture(owner, source.cap.entityId);
    await memory.ingestCapture(owner, {
      ...cap.data,
      captureId: cap.id,
      baseRevision: 1,
      text: "更正：2026-10-19 提交。",
      idempotencyKey: randomUUID(),
    });
    const context = await state.getContext(reader("agent-b"), {
      scope,
      task: "继续",
      budget: 16000,
    });
    expect(
      context.selectedRefs.some((ref) => ref.objectId === first.entityId),
    ).toBe(false);
    expect(context.content).not.toContain("2026-10-16");
    expect(context.unknowns.join(" ")).toContain("来源已修订");
  });

  it("new rounds have distinct identities and cannot overwrite prior occurrences", async () => {
    const source = await event("2026-10-16 提交第一轮。");
    const first = await memory.commitMemory(owner, write(source));
    const next = await event("2026-10-19 提交第二轮。");
    const nextWrite = write(
      next,
      terms(next, "2026-10-19", { occurrence: "round-2" }),
    );
    await expect(
      memory.commitMemory(owner, {
        ...nextWrite,
        objectId: first.entityId,
        baseRevision: 1,
        transition: {
          kind: "real_change",
          prior: { objectId: first.entityId, revision: 1 },
        },
      }),
    ).rejects.toMatchObject({ code: "occurrence_conflict" });
    const second = await memory.commitMemory(owner, nextWrite);
    expect(second.entityId).not.toBe(first.entityId);
    expect(
      (await state.getState(owner, scope)).entries.filter(
        (e) => e.key === "open_loops",
      ),
    ).toHaveLength(2);
  });

  it("does not fabricate closure or elevate a read-only agent to a writer", async () => {
    const source = await event("2026-10-16 提交。");
    const input = write(
      source,
      terms(source, "2026-10-16", { completionCriterion: null }),
    );
    if (input.payload.kind !== "future_item") throw new Error("fixture");
    input.payload.status = "done";
    await expect(memory.commitMemory(owner, input)).rejects.toMatchObject({
      code: "invalid_transition",
    });
    input.payload.status = "open";
    await expect(
      memory.commitMemory(reader("agent-b"), input),
    ).rejects.toMatchObject({ code: "operation_denied" });
  });

  it("validates temporal source chains, precision and source-clock anchors", async () => {
    const source = await event("明天提交。", null);
    const input = write(source, terms(source, "明天"));
    await memory.commitMemory(owner, input);
    const clocked = await event(
      "明天 18:00 提交。",
      "2026-10-10T23:30:00+08:00",
    );
    const time = interpretTime(
      {
        expression: "明天 18:00",
        source: clocked.source,
        timezone: "+08:00",
        anchor: clocked.ref,
      },
      "2026-10-10T23:30:00+08:00",
    );
    await memory.commitMemory(
      owner,
      write(
        clocked,
        terms(clocked, "明天 18:00", { time, occurrence: "clocked-round" }),
      ),
    );
    expect(time.instant).toBe("2026-10-11T10:00:00.000Z");
    const forged = write(
      clocked,
      terms(clocked, "明天 18:00", {
        time: { ...time, instant: "2026-10-12T10:00:00.000Z" },
      }),
    );
    await expect(memory.commitMemory(owner, forged)).rejects.toMatchObject({
      code: "invalid_time_interpretation",
    });
    const unrelated = await event("2026-10-19 提交。");
    await expect(
      memory.commitMemory(
        owner,
        write(clocked, terms(unrelated, "2026-10-19")),
      ),
    ).rejects.toMatchObject({ code: "invalid_time_evidence" });
    const full = await event("2026-10-16 提交。");
    const dateOnly = write(full);
    if (dateOnly.payload.kind !== "future_item") throw new Error("fixture");
    dateOnly.payload.dueAt = "2026-10-16T15:59:59Z";
    await expect(memory.commitMemory(owner, dateOnly)).rejects.toMatchObject({
      code: "invalid_time_interpretation",
    });
  });

  it("does not substitute an invented Event clock for a missing source clock", async () => {
    const source = await event("明天 18:00 提交。", null);
    const invented = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "合成错误锚点",
        text: source.source.quote,
        occurredAt: "2026-10-10T09:00:00+08:00",
        attribution: "user",
      },
      sourceRefs: [source.source],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const anchored = {
      ...source,
      ref: { objectId: invented.entityId, revision: 1 },
    };
    const time = interpretTime(
      {
        expression: "明天 18:00",
        source: source.source,
        timezone: "+08:00",
        anchor: anchored.ref,
      },
      "2026-10-10T09:00:00+08:00",
    );
    await expect(
      memory.commitMemory(
        owner,
        write(anchored, terms(anchored, "明天 18:00", { time })),
      ),
    ).rejects.toMatchObject({ code: "invalid_time_interpretation" });
    const unresolved = interpretTime(
      {
        expression: "明天 18:00",
        source: source.source,
        timezone: "+08:00",
        anchor: anchored.ref,
      },
      null,
    );
    await memory.commitMemory(
      owner,
      write(anchored, terms(anchored, "明天 18:00", { time: unresolved })),
    );
    expect((await state.getState(owner, scope)).entries[0].dueAt).toBeNull();
  });

  it("counts multiple summaries and audio segments as one support root", async () => {
    const source = await event("独立来源");
    const duplicate = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "重复摘要",
        text: source.source.quote,
        occurredAt: null,
        attribution: "user",
      },
      sourceRefs: [source.source],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const assertion = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "assertion",
        subject: "合成",
        facet: "fact",
        value: "两摘要同根",
        validFrom: null,
        validUntil: null,
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [source.ref, { objectId: duplicate.entityId, revision: 1 }],
      idempotencyKey: randomUUID(),
    });
    expect(
      await memory.getSupportRoots(owner, assertion.entityId),
    ).toHaveLength(1);
    const audio = new AudioService(db, {
      understandingModel: "synthetic",
      async transcribe() {
        return {
          model: "synthetic",
          segments: [
            { text: "第一段", startMs: 0, endMs: 1000, speakerLabel: "A" },
            { text: "第二段", startMs: 1000, endMs: 2000, speakerLabel: "A" },
          ],
        };
      },
      async understand() {
        return {
          events: [
            {
              title: "同一录音",
              summary: "两段",
              evidence: [
                { segmentIndex: 0, quote: "第一段" },
                { segmentIndex: 1, quote: "第二段" },
              ],
              observations: [{ kind: "fact", subject: "合成", value: "同根" }],
            },
          ],
        };
      },
    });
    const job = await audio.ingest(owner, {
      bytes: new Uint8Array([1, 2]),
      filename: "synthetic.wav",
      scope,
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    await audio.process(owner, job.id);
    const fact = (await memory.listMemory(owner, scope)).find(
      (r) =>
        r.payload.kind === "assertion" &&
        r.payload.value === "录音推断（说话人归属未定）：同根",
    )!;
    expect(await memory.getSupportRoots(owner, fact.id)).toEqual([
      `audio:${job.id}`,
    ]);
  });
});

describe("bounded time grammar", () => {
  function input(
    expression: string,
    timezone: string | null = "+08:00",
    anchor: MemoryRef | null = null,
  ): TimeInput {
    return {
      expression,
      timezone,
      anchor,
      source: { captureId: "synthetic", revision: 1, quote: expression },
    };
  }
  it("retains calendar-date precision without end-of-day padding", () => {
    expect(interpretTime(input("2026-10-16"))).toMatchObject({
      status: "resolved",
      precision: "date",
      localDate: "2026-10-16",
      instant: null,
    });
    expect(interpretTime(input("2026-10-16 18:00"))).toMatchObject({
      precision: "minute",
      instant: "2026-10-16T10:00:00.000Z",
    });
    expect(interpretTime(input("2026-10-16T18:00+09:00", null)).instant).toBe(
      "2026-10-16T09:00:00.000Z",
    );
  });
  it("treats a calendar date as overdue only after its local day has passed", () => {
    const date = interpretTime(input("2026-10-16"));
    expect(dateOverdue(date, new Date("2026-10-16T15:59:59Z"))).toBe(false);
    expect(dateOverdue(date, new Date("2026-10-16T16:00:00Z"))).toBe(true);
  });
  it("leaves missing anchors, bare weekdays, missing years and DST zones unresolved", () => {
    for (const expression of ["明天", "周五", "10月16日"])
      expect(interpretTime(input(expression)).status).toBe("unresolved");
    expect(interpretTime(input("2026-10-16", "America/New_York")).status).toBe(
      "unresolved",
    );
    expect(interpretTime(input("2026-10-16", null)).status).toBe("unresolved");
  });
  it("anchors explicit weeks to the source's local date and rejects illegal calendar times", () => {
    const anchor = { objectId: "event", revision: 1 };
    expect(
      interpretTime(
        input("下周一", "+08:00", anchor),
        "2026-10-11T23:30:00+08:00",
      ).localDate,
    ).toBe("2026-10-12");
    expect(
      interpretTime(
        input("明天", "+08:00", anchor),
        "2026-12-31T23:30:00+08:00",
      ).localDate,
    ).toBe("2027-01-01");
    for (const expression of [
      "2026-02-30",
      "2026-10-16 24:00",
      "2026-10-16 18:61",
    ])
      expect(() => interpretTime(input(expression))).toThrow();
    expect(() => interpretTime(input("2026-10-16T18:00+09:00"))).toThrow();
  });
});
