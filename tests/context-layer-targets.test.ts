import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { interpretTime } from "../src/server/context-layer/temporal";
import type { Actor } from "../src/shared/types";
import type {
  EntityRef,
  FutureTerms,
  MemoryRef,
  ResolveFutureDeadline,
} from "../src/shared/context-layer";

// Synthetic fixtures only; no provider, real person or external Agent.
const scope = "project:synthetic-targets";
const confidence = { band: "high" as const, reasons: ["显式合成来源"] };
const at = "2026-10-10T09:00:00+08:00";
let db: Database;
let owner: Actor;
let memory: MemoryService;
let state: StateService;
let person: EntityRef;
let project: EntityRef;
const ref = (r: { entityId: string; revision: number }): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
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
  state = new StateService(db, { now: () => new Date("2026-10-10T03:00:00Z") });
  const identity = await event("合成人物甲、合成项目的独立身份资料。");
  async function entity(
    entityType: "person" | "project",
    label: string,
  ): Promise<EntityRef> {
    return {
      ...ref(
        await memory.commitMemory(owner, {
          scope,
          payload: {
            kind: "entity",
            entityType,
            label,
            epistemicKind: "reported",
            confidence,
          },
          sourceRefs: [],
          derivedFrom: [identity.ref],
          idempotencyKey: randomUUID(),
        }),
      ),
      type: "member_ref",
    };
  }
  person = await entity("person", "合成人物甲");
  project = await entity("project", "合成项目");
});
async function event(
  text: string,
  speaker: "user" | "other" | "unknown" = "user",
) {
  const cap = await memory.ingestCapture(owner, {
    scope,
    text,
    speaker,
    occurredAt: at,
    streamId: randomUUID(),
    sequence: 0,
    idempotencyKey: randomUUID(),
  });
  const source = {
    captureId: cap.entityId,
    revision: cap.revision,
    quote: text,
  };
  const receipt = await memory.commitMemory(owner, {
    scope,
    payload: {
      kind: "event",
      title: "合成表达",
      text,
      attribution: speaker,
      occurredAt: at,
    },
    sourceRefs: [source],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  return { cap, source, ref: ref(receipt) };
}
async function future(occurrence: string, agreement = false) {
  const source = await event("我计划在 2026-10-16 18:00 交付原型。");
  const terms: FutureTerms = {
    project,
    responsible: { entity: person, attribution: "self" },
    recipient: null,
    deliverable: "原型",
    completionCriterion: "可打开",
    occurrence,
    strength: agreement ? "commitment" : "plan",
    changeAuthority: agreement ? "agreement_required" : "self",
    time: interpretTime({
      expression: "2026-10-16 18:00",
      source: source.source,
      timezone: "+08:00",
      anchor: null,
    }),
  };
  const receipt = await memory.commitMemory(owner, {
    scope,
    payload: {
      kind: "future_item",
      subject: "合成项目",
      value: source.source.quote,
      dueAt: terms.time!.instant,
      status: "open",
      terms,
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [
      source.ref,
      ref({ entityId: person.objectId, revision: person.revision }),
      ref({ entityId: project.objectId, revision: project.revision }),
    ],
    idempotencyKey: randomUUID(),
  });
  return { ref: ref(receipt), source, terms };
}
async function proposal(
  dependencies?: MemoryRef[],
  changes: Partial<FutureTerms> = {},
) {
  const source = await event("改到周三。", "unknown");
  const terms: FutureTerms = {
    project: null,
    responsible: { entity: null, attribution: "unresolved" },
    recipient: null,
    deliverable: null,
    completionCriterion: null,
    occurrence: `unresolved:${randomUUID()}`,
    occurrenceStatus: "unresolved",
    strength: "unresolved",
    changeAuthority: "unresolved",
    time: null,
    ...changes,
  };
  const receipt = await memory.commitMemory(owner, {
    scope,
    payload: {
      kind: "assertion",
      subject: "变更待定位",
      facet: "fact",
      value: "改到周三。",
      validFrom: null,
      validUntil: null,
      epistemicKind: "inferred",
      confidence,
      futureProposal: {
        intent: "change",
        status: "needs_target",
        terms,
        reasons: ["未明确目标"],
      },
    },
    sourceRefs: [],
    derivedFrom: dependencies ?? [source.ref],
    idempotencyKey: randomUUID(),
  });
  return { ref: ref(receipt), source };
}
async function request(
  target: MemoryRef,
  suppliedProposal?: Awaited<ReturnType<typeof proposal>>,
  text = "把指定事项改到 2026-10-19 18:00。",
) {
  const p = suppliedProposal ?? (await proposal());
  const user = await event(text);
  const review = await memory.reviewFutureTargets(owner, {
    scope,
    proposal: p.ref,
  });
  const input: ResolveFutureDeadline = {
    scope,
    proposal: p.ref,
    reviewToken: review.token,
    target,
    mode: "real_change",
    userEvent: user.ref,
    time: {
      expression: "2026-10-19 18:00",
      source: user.source,
      timezone: "+08:00",
      anchor: null,
    },
    idempotencyKey: randomUUID(),
  };
  return { input, review, p, user };
}
const reader = (): Actor => ({
  ...owner,
  operations: ["read"],
  scopes: [scope],
  clientId: "synthetic-agent-b",
});
async function currentContext() {
  return state.getContext(reader(), {
    task: "按最新约束继续准备交付",
    scope,
    budget: 8000,
  });
}

describe("bounded explicit future targeting", () => {
  it("does not choose the latest of two tasks; binds one exact version and a second reader completes a local checklist", async () => {
    const selected = await future("round-1");
    const untouched = await future("round-2");
    const { input, review, p } = await request(selected.ref);
    expect(review.selection).toBe("explicit_target_required");
    expect(review.complete).toBe(true);
    expect(review.candidates).toHaveLength(2);
    expect(
      (await memory.getMemory(owner, selected.ref.objectId)).revision,
    ).toBe(1);
    const receipt = await memory.resolveFutureDeadline(owner, input);
    expect(receipt.result.entityId).toBe(selected.ref.objectId);
    expect(receipt.result.revision).toBe(2);
    expect(
      (await memory.getMemory(owner, untouched.ref.objectId)).revision,
    ).toBe(1);
    expect((await memory.getMemory(owner, p.ref.objectId)).superseded).toBe(
      true,
    );
    const context = await currentContext();
    expect(context.content).not.toContain("变更待定位");
    const payloads = context.content
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line));
    const open = payloads.filter((p) => p.kind === "future_item");
    expect(open).toHaveLength(2);
    const latest = open.find((p) => p.terms.occurrence === "round-1");
    const checklist = {
      deadline: latest.terms.time.instant,
      tasks: [latest.terms.deliverable, latest.terms.completionCriterion],
    };
    expect(checklist).toEqual({
      deadline: "2026-10-19T10:00:00.000Z",
      tasks: ["原型", "可打开"],
    });
    const roots = await memory.getSupportRoots(owner, selected.ref.objectId);
    expect(roots).toContain(`capture:${p.source.cap.entityId}`);
    expect(await memory.getHistory(owner, p.ref.objectId)).toHaveLength(1);
  });
  it("requires an explicit reference even when only one task is visible", async () => {
    const f = await future("round-1");
    const { review, input } = await request(f.ref);
    expect(review.candidates).toHaveLength(1);
    expect(review.selection).toBe("explicit_target_required");
    await expect(
      memory.resolveFutureDeadline(owner, {
        ...input,
        target: { objectId: "missing", revision: 1 },
      }),
    ).rejects.toMatchObject({ code: "target_not_reviewed" });
  });
  it("keeps agreement-required obligations unchanged and replaces the unlocated proposal with a pending change", async () => {
    const f = await future("round-1", true);
    const { input, p } = await request(f.ref);
    await expect(
      memory.resolveFutureDeadline(owner, input),
    ).rejects.toMatchObject({ code: "agreement_required" });
    expect((await memory.getMemory(owner, p.ref.objectId)).superseded).toBe(
      false,
    );
    const receipt = await memory.resolveFutureDeadline(owner, {
      ...input,
      mode: "pending_agreement",
    });
    expect((await memory.getMemory(owner, f.ref.objectId)).revision).toBe(1);
    expect(
      (await memory.getMemory(owner, receipt.result.entityId)).payload.kind,
    ).toBe("future_change");
    const latest = await state.getState(reader(), scope);
    expect(
      latest.entries.filter((e) => e.key === "pending_changes"),
    ).toHaveLength(1);
    expect(
      latest.entries.find((e) => e.key === "open_loops")?.terms?.time
        ?.localDate,
    ).toBe("2026-10-16");
  });
  it("rejects stale reviews when a new candidate is added", async () => {
    const f = await future("round-1");
    const { input, p } = await request(f.ref);
    await future("round-2");
    await expect(
      memory.resolveFutureDeadline(owner, input),
    ).rejects.toMatchObject({ code: "stale_target_review" });
    expect((await memory.getMemory(owner, p.ref.objectId)).superseded).toBe(
      false,
    );
  });
  it("rejects concurrent attempts based on one review", async () => {
    const f = await future("round-1");
    const { input } = await request(f.ref);
    const results = await Promise.allSettled([
      memory.resolveFutureDeadline(owner, input),
      memory.resolveFutureDeadline(owner, {
        ...input,
        idempotencyKey: randomUUID(),
      }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const success = results.find((r) => r.status === "fulfilled");
    // PGlite serializes transactions; the owner lock is the production write boundary.
    expect(success?.status).toBe("fulfilled");
  });
  it("replays a resolved request without reactivating the proposal or adding commits", async () => {
    const f = await future("round-1");
    const { input } = await request(f.ref);
    const first = await memory.resolveFutureDeadline(owner, input);
    const before = await db.query(
      "SELECT sequence FROM pcl_heads WHERE owner_id=$1 AND dataset_id='default'",
      [owner.ownerId],
    );
    const replay = await memory.resolveFutureDeadline(owner, input);
    expect(replay.result).toEqual({ ...first.result, duplicate: true });
    expect(replay.resolution).toEqual({ ...first.resolution, duplicate: true });
    expect(
      (
        await db.query(
          "SELECT sequence FROM pcl_heads WHERE owner_id=$1 AND dataset_id='default'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual(before.rows);
    await expect(
      memory.resolveFutureDeadline(owner, {
        ...input,
        mode: "pending_agreement",
      }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
  });
  it("does not allow read clients or scope/owner changes to use a review as authority", async () => {
    const f = await future("round-1");
    const { input, p } = await request(f.ref);
    expect(
      (await memory.reviewFutureTargets(reader(), { scope, proposal: p.ref }))
        .token,
    ).toBe(input.reviewToken);
    await expect(
      memory.resolveFutureDeadline(reader(), input),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await expect(
      memory.resolveFutureDeadline({ ...owner, clientId: "bad-agent" }, input),
    ).rejects.toMatchObject({ code: "operation_denied" });
    await expect(
      memory.resolveFutureDeadline({ ...owner, scopes: ["personal"] }, input),
    ).rejects.toMatchObject({ code: "scope_denied" });
    const other = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Other')",
      [other, `${other}@example.test`],
    );
    await expect(
      memory.reviewFutureTargets(
        { ...owner, ownerId: other },
        { scope, proposal: p.ref },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });
  it("cannot bind a foreign scope target or a stale target version", async () => {
    const f = await future("round-1");
    const { input } = await request(f.ref);
    await expect(
      memory.resolveFutureDeadline(owner, {
        ...input,
        target: { ...f.ref, revision: 2 },
      }),
    ).rejects.toMatchObject({ code: "target_not_reviewed" });
    await expect(
      memory.resolveFutureDeadline(owner, { ...input, scope: "personal" }),
    ).rejects.toMatchObject({ code: "stale_proposal" });
  });
  it("does not infer the user from an unknown speaker or unrelated deadline evidence", async () => {
    const f = await future("round-1");
    const p = await proposal();
    const unknown = await event("2026-10-19 18:00", "unknown");
    const { input } = await request(f.ref, p);
    await expect(
      memory.resolveFutureDeadline(owner, {
        ...input,
        userEvent: unknown.ref,
        time: { ...input.time, source: unknown.source },
      }),
    ).rejects.toMatchObject({ code: "missing_change_evidence" });
    await expect(
      memory.resolveFutureDeadline(owner, {
        ...input,
        time: { ...input.time, source: f.source.source },
      }),
    ).rejects.toMatchObject({ code: "missing_change_evidence" });
  });
  it("rejects reuse of an old source even with a newly wrapped user Event", async () => {
    const f = await future("round-1");
    const p = await proposal();
    const e = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "重复原表达",
        text: f.source.source.quote,
        attribution: "user",
        occurredAt: at,
      },
      sourceRefs: [f.source.source],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const review = await memory.reviewFutureTargets(owner, {
      scope,
      proposal: p.ref,
    });
    await expect(
      memory.resolveFutureDeadline(owner, {
        scope,
        proposal: p.ref,
        reviewToken: review.token,
        target: f.ref,
        mode: "real_change",
        userEvent: ref(e),
        time: {
          expression: "2026-10-16 18:00",
          source: f.source.source,
          timezone: "+08:00",
          anchor: null,
        },
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "missing_change_evidence" });
  });
  it("rolls back invalid dates, preserving the proposal and allowing a later valid request", async () => {
    const f = await future("round-1");
    const { input, p } = await request(
      f.ref,
      undefined,
      "改到 2026-02-30 18:00，或 2026-10-19 18:00。",
    );
    const before = await db.query(
      "SELECT sequence FROM pcl_heads WHERE owner_id=$1 AND dataset_id='default'",
      [owner.ownerId],
    );
    await expect(
      memory.resolveFutureDeadline(owner, {
        ...input,
        time: { ...input.time, expression: "2026-02-30 18:00" },
      }),
    ).rejects.toMatchObject({ code: "invalid_calendar_time" });
    expect(
      (
        await db.query(
          "SELECT sequence FROM pcl_heads WHERE owner_id=$1 AND dataset_id='default'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual(before.rows);
    expect((await memory.getMemory(owner, p.ref.objectId)).superseded).toBe(
      false,
    );
    await memory.resolveFutureDeadline(owner, input);
  });
  it("refuses unresolved direct changes but permits a pending agreement with uncertainty", async () => {
    const f = await future("round-1");
    const { input } = await request(f.ref, undefined, "改到周三。");
    const unresolved = {
      ...input,
      time: { ...input.time, expression: "周三" },
    };
    await expect(
      memory.resolveFutureDeadline(owner, unresolved),
    ).rejects.toMatchObject({ code: "unresolved_change_time" });
    const r = await memory.resolveFutureDeadline(owner, {
      ...unresolved,
      mode: "pending_agreement",
    });
    const result = await memory.getMemory(owner, r.result.entityId);
    expect(
      result.payload.kind === "future_change" &&
        result.payload.proposedTerms.time?.status,
    ).toBe("unresolved");
  });
  it("uses the fresh Event clock for relative time and rejects a different anchor", async () => {
    const f = await future("round-1");
    const { input, user } = await request(f.ref, undefined, "改到明天 18:00。");
    const relative = {
      ...input,
      time: { ...input.time, expression: "明天 18:00", anchor: user.ref },
    };
    await expect(
      memory.resolveFutureDeadline(owner, {
        ...relative,
        time: { ...relative.time, anchor: f.source.ref },
      }),
    ).rejects.toMatchObject({ code: "invalid_time_anchor" });
    await memory.resolveFutureDeadline(owner, relative);
    const updated = await memory.getMemory(owner, f.ref.objectId);
    expect(
      updated.payload.kind === "future_item" &&
        updated.payload.terms?.time?.localDate,
    ).toBe("2026-10-11");
  });
  it("source corrections invalidate a review and invalidate a consumed proposal's result by provenance", async () => {
    const f = await future("round-1");
    const { input, p } = await request(f.ref);
    await memory.resolveFutureDeadline(owner, input);
    const cap = await memory.getCapture(owner, p.source.cap.entityId);
    await memory.ingestCapture(owner, {
      ...cap.data,
      text: "更正：没有改期。",
      captureId: cap.id,
      baseRevision: cap.revision,
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, f.ref.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await state.getState(reader(), scope)).entries.filter(
        (e) => e.key === "open_loops",
      ),
    ).toHaveLength(0);
    // Replaying a receipt cannot restore invalid dependencies.
    await memory.resolveFutureDeadline(owner, input);
    expect(
      (await memory.getMemory(owner, f.ref.objectId)).dependenciesValid,
    ).toBe(false);
  });
  it("rejects a stale proposal before any result write and refuses replay after source deletion", async () => {
    const f = await future("round-1");
    const { input, p } = await request(f.ref);
    const cap = await memory.getCapture(owner, p.source.cap.entityId);
    await memory.ingestCapture(owner, {
      ...cap.data,
      text: "撤回改期。",
      captureId: cap.id,
      baseRevision: cap.revision,
      idempotencyKey: randomUUID(),
    });
    await expect(
      memory.resolveFutureDeadline(owner, input),
    ).rejects.toMatchObject({ code: "stale_proposal" });
    const next = await request(f.ref);
    await memory.resolveFutureDeadline(owner, next.input);
    await memory.deleteCapture(owner, next.p.source.cap.entityId, randomUUID());
    await expect(
      memory.resolveFutureDeadline(owner, next.input),
    ).rejects.toMatchObject({ code: "entity_deleted" });
  });
  it("does not treat a truncated scan as complete even when many candidates are invalid", async () => {
    const f = await future("round-1");
    // Populate a large synthetic fixture directly to test bounded query behavior.
    await db.query(
      `INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence)
      SELECT owner_id,dataset_id,'bounded_'||n,scope,revision,jsonb_set(payload,'{terms,occurrence}',to_jsonb('round-'||n)),source_refs,derived_from,commit_sequence
      FROM pcl_objects CROSS JOIN generate_series(1,101) AS n WHERE owner_id=$1 AND dataset_id='default' AND id=$2`,
      [owner.ownerId, f.ref.objectId],
    );
    const { input, review } = await request(f.ref);
    expect(review.complete).toBe(false);
    expect(review.candidates).toHaveLength(100);
    await expect(
      memory.resolveFutureDeadline(owner, input),
    ).rejects.toMatchObject({ code: "incomplete_target_review" });
  });
  it("keeps staging dataset candidates outside the review", async () => {
    const f = await future("round-1");
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'staging')",
      [owner.ownerId],
    );
    await db.query(
      `INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence)
      SELECT owner_id,'staging',id,scope,revision,payload,source_refs,derived_from,commit_sequence FROM pcl_objects WHERE owner_id=$1 AND dataset_id='default' AND id=$2`,
      [owner.ownerId, f.ref.objectId],
    );
    const { review } = await request(f.ref);
    expect(review.candidates).toHaveLength(1);
    expect(review.complete).toBe(true);
  });
  it("does not consume a mixed responsibility or deliverable change as a date-only change", async () => {
    const f = await future("round-1");
    const p = await proposal(undefined, { deliverable: "新增交付物" });
    const { input } = await request(f.ref, p);
    await expect(
      memory.resolveFutureDeadline(owner, input),
    ).rejects.toMatchObject({ code: "mixed_change_proposal" });
    expect((await memory.getMemory(owner, p.ref.objectId)).superseded).toBe(
      false,
    );
    expect((await memory.getMemory(owner, f.ref.objectId)).revision).toBe(1);
  });
  it("rolls back the result, proposal retirement and journals if the final publish fails", async () => {
    const f = await future("round-1");
    const { input, p } = await request(f.ref);
    const before = await db.query(
      "SELECT sequence FROM pcl_heads WHERE owner_id=$1 AND dataset_id='default'",
      [owner.ownerId],
    );
    const wrap = (database: Database): Database => ({
      async query<T>(sql: string, params: unknown[] = []) {
        if (
          sql.startsWith("INSERT INTO pcl_commits") &&
          params[4] === "resolve_future_proposal"
        )
          throw new Error("Synthetic final publish failure");
        return database.query<T>(sql, params);
      },
      async transaction(fn) {
        return database.transaction((tx) => fn(wrap(tx)));
      },
    });
    await expect(
      new MemoryService(wrap(db)).resolveFutureDeadline(owner, input),
    ).rejects.toThrow("Synthetic final publish failure");
    expect((await memory.getMemory(owner, f.ref.objectId)).revision).toBe(1);
    expect((await memory.getMemory(owner, p.ref.objectId)).superseded).toBe(
      false,
    );
    expect(await memory.getHistory(owner, f.ref.objectId)).toHaveLength(1);
    expect(
      (
        await db.query(
          "SELECT sequence FROM pcl_heads WHERE owner_id=$1 AND dataset_id='default'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual(before.rows);
    await memory.resolveFutureDeadline(owner, input);
  });
  it("does not target proposals outside their effective interval", async () => {
    await future("round-1");
    const p = await proposal();
    const current = await memory.getMemory(owner, p.ref.objectId);
    if (current.payload.kind !== "assertion")
      throw new Error("Invalid fixture");
    const expired = await memory.commitMemory(owner, {
      objectId: current.id,
      baseRevision: current.revision,
      scope,
      payload: { ...current.payload, validUntil: "2000-01-01T00:00:00Z" },
      sourceRefs: [],
      derivedFrom: current.derivedFrom,
      idempotencyKey: randomUUID(),
    });
    await expect(
      memory.reviewFutureTargets(owner, { scope, proposal: ref(expired) }),
    ).rejects.toMatchObject({ code: "inactive_proposal" });
  });
  it("returns an empty complete review without inventing a target and excludes other scopes", async () => {
    const f = await future("round-1");
    await db.query(
      "UPDATE pcl_objects SET scope='personal' WHERE owner_id=$1 AND dataset_id='default' AND id=$2",
      [owner.ownerId, f.ref.objectId],
    );
    const p = await proposal();
    const review = await memory.reviewFutureTargets(owner, {
      scope,
      proposal: p.ref,
    });
    expect(review.candidates).toEqual([]);
    expect(review.complete).toBe(true);
    const { input } = await request(f.ref, p);
    await expect(
      memory.resolveFutureDeadline(owner, input),
    ).rejects.toMatchObject({ code: "target_not_reviewed" });
  });
});
