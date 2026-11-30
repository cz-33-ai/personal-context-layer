import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { CompletionService } from "../src/server/context-layer/completion";
import { StateService } from "../src/server/context-layer/state";
import { OutcomeService } from "../src/server/context-layer/outcomes";
import { AudioService } from "../src/server/context-layer/audio";
import { interpretTime } from "../src/server/context-layer/temporal";
import type { Actor } from "../src/shared/types";
import type {
  FutureTerms,
  MemoryRef,
  MemoryWrite,
} from "../src/shared/context-layer";
import type { ReportedCompletionInput } from "../src/shared/outcome";

// Synthetic fixtures only. User report is never independent verification.
let db: Database,
  owner: Actor,
  memory: MemoryService,
  context: ContextService,
  completion: CompletionService,
  now: Date;
let target: MemoryRef,
  person: MemoryRef,
  source: Awaited<ReturnType<typeof event>>;
const scope = "work";
const confidence = { band: "high" as const, reasons: ["合成本人表达"] };
const ref = (r: { entityId: string; revision: number }): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
const agent = (): Actor => ({
  ...owner,
  scopes: [scope],
  operations: ["read", "propose"],
  clientId: "synthetic-agent",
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
  now = new Date("2026-10-10T03:00:00Z");
  memory = new MemoryService(db);
  context = new ContextService(db, { now: () => now });
  completion = new CompletionService(db, { now: () => now });
  source = await event("我计划打开并走通原型流程，完成证据采用本人报告。");
  person = ref(
    await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "entity",
        entityType: "person",
        label: "合成人物",
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [source.ref],
      idempotencyKey: randomUUID(),
    }),
  );
  target = ref(await memory.commitMemory(owner, write(source)));
});
async function event(
  text: string,
  speaker: "user" | "other" | "unknown" = "user",
  sourceScope = scope,
) {
  const cap = await memory.ingestCapture(owner, {
    scope: sourceScope,
    streamId: randomUUID(),
    sequence: 0,
    text,
    occurredAt: now.toISOString(),
    speaker,
    idempotencyKey: randomUUID(),
  });
  const evidence = {
    captureId: cap.entityId,
    revision: cap.revision,
    quote: text,
  };
  const e = await memory.commitMemory(owner, {
    scope: sourceScope,
    payload: {
      kind: "event",
      title: "合成来源",
      text,
      occurredAt: now.toISOString(),
      attribution: speaker,
    },
    sourceRefs: [evidence],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  return { cap, ref: ref(e), evidence };
}
function write(
  e: Awaited<ReturnType<typeof event>>,
  changes: Partial<FutureTerms> = {},
): MemoryWrite {
  return {
    scope,
    payload: {
      kind: "future_item",
      subject: "合成原型",
      value: "走通流程",
      dueAt: null,
      status: "open",
      epistemicKind: "reported",
      confidence,
      terms: {
        project: null,
        responsible: {
          entity: { ...person, type: "member_ref" },
          attribution: "self",
        },
        recipient: null,
        deliverable: "原型",
        completionCriterion: "打开并走通流程",
        completionEvidence: "user_report",
        occurrence: "round-1",
        strength: "plan",
        changeAuthority: "self",
        time: null,
        ...changes,
      },
    },
    sourceRefs: [],
    derivedFrom: [e.ref, person],
    idempotencyKey: randomUUID(),
  };
}
async function prepare(actor = owner, budget = 16000) {
  const p = await context.prepare(actor, {
    scope,
    task: "继续完成原型任务",
    budget,
  });
  if (p.status !== "prepared") throw new Error("Invalid synthetic fixture");
  return p.context;
}
async function input(): Promise<ReportedCompletionInput> {
  const p = await prepare();
  return {
    assessment: "criterion_fulfilled",
    scope,
    context: { contextId: p.contextId, freshnessToken: p.freshnessToken },
    target,
    criterion: "打开并走通流程",
    statement: "我已实际打开原型并从开始走到结束。",
    operationId: "synthetic-operation-1",
    idempotencyKey: randomUUID(),
  };
}
async function changed(changes: Partial<FutureTerms>, correction = false) {
  const e = await event("更正事项条件。");
  const w = write(e, changes);
  w.transition = {
    kind: correction ? "source_correction" : "real_change",
    prior: target,
  };
  if (!correction) {
    w.objectId = target.objectId;
    w.baseRevision = target.revision;
  }
  return ref(await memory.commitMemory(owner, w));
}
async function counts() {
  const result: number[] = [];
  for (const table of [
    "pcl_captures",
    "pcl_objects",
    "pcl_commits",
    "pcl_jobs",
    "pcl_idempotency",
    "pcl_future_completions",
  ]) {
    const r = await db.query<{ n: string }>(
      `SELECT count(*) AS n FROM ${table} WHERE owner_id=$1`,
      [owner.ownerId],
    );
    result.push(Number(r.rows[0].n));
  }
  return result;
}
function intercepted(callback: (sql: string) => void): Database {
  return {
    ...db,
    transaction: (fn) =>
      db.transaction((tx) =>
        fn({
          ...tx,
          query: async <T>(sql: string, params?: unknown[]) => {
            const r = await tx.query<T>(sql, params);
            callback(sql);
            return r;
          },
        }),
      ),
  };
}
async function resultSource() {
  const record = await memory.getMemory(owner, target.objectId);
  if (record.payload.kind !== "future_item" || !record.payload.completion)
    throw new Error("No completion fixture");
  const e = await memory.getMemory(
    owner,
    record.payload.completion.resultEvent.objectId,
  );
  return e.sourceRefs[0];
}

describe("owner-reported completion", () => {
  it("routes artifact review and completion journals to a native dataset while default stays unchanged", async () => {
    // Explicit synthetic fixture; no production activation path.
    const tables = [
      "pcl_heads",
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_objects",
      "pcl_object_versions",
      "pcl_commits",
      "pcl_idempotency",
      "pcl_jobs",
    ];
    const before = new Map<string, unknown>();
    await db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'native-outcomes')",
        [owner.ownerId],
      );
      for (const table of tables) {
        before.set(
          table,
          (
            await tx.query(
              `SELECT * FROM ${table} WHERE owner_id=$1 AND dataset_id='default'`,
              [owner.ownerId],
            )
          ).rows,
        );
        await tx.query(
          `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('dataset_id','native-outcomes'))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id='default'`,
          [owner.ownerId],
        );
      }
      await tx.query(
        "UPDATE pcl_owner_routes SET backend='pcl',active_dataset_id='native-outcomes',write_epoch=write_epoch+1 WHERE owner_id=$1",
        [owner.ownerId],
      );
    });
    const pack = await prepare(agent());
    const outcomes = new OutcomeService(db, { now: () => now });
    const draft = await outcomes.record(agent(), {
      scope,
      target,
      context: {
        contextId: pack.contextId,
        freshnessToken: pack.freshnessToken,
      },
      kind: "generated_artifact",
      operationId: "native-operation",
      artifact: { title: "合成原型", text: "打开并走通流程。" },
      idempotencyKey: "native-artifact",
    });
    const review = await prepare(owner);
    await outcomes.review(owner, {
      scope,
      outcomeId: draft.outcomeId,
      baseRevision: 1,
      context: {
        contextId: review.contextId,
        freshnessToken: review.freshnessToken,
      },
      decision: "accept_artifact",
      note: "合成核对",
      idempotencyKey: "native-review",
    });
    const request = await input();
    const receipt = await completion.report(owner, request);
    expect((await completion.report(owner, request)).duplicate).toBe(true);
    expect(
      (await memory.getMemory(owner, receipt.result.objectId)).payload,
    ).toMatchObject({ status: "done" });
    for (const [table, count] of [
      ["pcl_outcomes", 1],
      ["pcl_outcome_journal", 2],
      ["pcl_future_completions", 1],
    ] as const) {
      const rows = (
        await db.query(`SELECT dataset_id FROM ${table} WHERE owner_id=$1`, [
          owner.ownerId,
        ])
      ).rows;
      expect(rows).toEqual(
        Array.from({ length: count }, () => ({
          dataset_id: "native-outcomes",
        })),
      );
    }
    for (const table of tables)
      expect(
        (
          await db.query(
            `SELECT * FROM ${table} WHERE owner_id=$1 AND dataset_id='default'`,
            [owner.ownerId],
          )
        ).rows,
        table,
      ).toEqual(before.get(table));
  });
  it("closes the current Future with a new owner source, journal/outbox and explicit report identity", async () => {
    const request = await input();
    const before = await counts();
    const receipt = await completion.report(owner, request);
    expect(receipt).toMatchObject({
      status: "closed",
      result: { objectId: target.objectId, revision: 2 },
      evidenceKind: "user_report",
      independentVerification: false,
      duplicate: false,
    });
    const record = await memory.getMemory(owner, target.objectId);
    expect(record.dependenciesValid).toBe(true);
    expect(record.payload).toMatchObject({
      status: "done",
      terms: { completionEvidence: "user_report" },
      completion: {
        target,
        criterion: request.criterion,
        kind: "user_report",
        independentVerification: false,
      },
    });
    const after = await counts();
    expect(after.map((v, i) => v - before[i])).toEqual([1, 1, 3, 3, 3, 1]);
    const proof = await resultSource();
    expect(proof.quote).toContain(request.statement);
    expect((await memory.getCapture(owner, proof.captureId)).data.speaker).toBe(
      "user",
    );
    expect(await context.validate(agent(), request.context)).toEqual({
      status: "stale",
    });
    const next = await context.continue(agent(), request.context);
    expect(next.status).toBe("prepared");
    if (next.status !== "prepared") return;
    expect(next.context.closedItems).toEqual([
      expect.objectContaining({
        ref: receipt.result,
        evidenceKind: "user_report",
        independentVerification: false,
        criterion: request.criterion,
      }),
    ]);
    const open = await new StateService(db, { now: () => now }).getState(
      agent(),
      scope,
    );
    expect(
      open.entries
        .filter((e) => e.key === "open_loops")
        .some((e) => e.ref.objectId === target.objectId),
    ).toBe(false);
    expect(
      (await memory.getHistory(owner, target.objectId)).map(
        (r) => r.payload.kind === "future_item" && r.payload.status,
      ),
    ).toEqual(["open", "done"]);
  });
  it("keeps draft acceptance separate from completion and invalidates that old draft on closure", async () => {
    const outcomes = new OutcomeService(db, { now: () => now });
    const p = await prepare(agent());
    const recorded = await outcomes.record(agent(), {
      scope,
      context: { contextId: p.contextId, freshnessToken: p.freshnessToken },
      target,
      kind: "generated_artifact",
      operationId: "synthetic-draft",
      artifact: { title: "草稿", text: "流程说明。" },
      idempotencyKey: randomUUID(),
    });
    const reviewPack = await prepare();
    await outcomes.review(owner, {
      scope,
      outcomeId: recorded.outcomeId,
      baseRevision: 1,
      context: {
        contextId: reviewPack.contextId,
        freshnessToken: reviewPack.freshnessToken,
      },
      decision: "accept_artifact",
      note: "草稿通过核对。",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, target.objectId)).payload,
    ).toMatchObject({ status: "open" });
    await completion.report(owner, await input());
    const next = await prepare(agent());
    expect(next.closedItems).toHaveLength(1);
    expect(next.outcomes[0]).toMatchObject({
      validity: "target_completed",
      reviewDecision: "accept_artifact",
      completionEffect: "none",
    });
    expect(next.outcomes[0]).not.toHaveProperty("artifact");
  });
  it("rejects partial assessment and mismatched criterion without committing any source", async () => {
    const request = await input();
    const before = await counts();
    await expect(
      completion.report(owner, {
        ...request,
        assessment: "partial",
      } as unknown as ReportedCompletionInput),
    ).rejects.toMatchObject({ code: "invalid_completion" });
    await expect(
      completion.report(owner, { ...request, criterion: "只打开首页" }),
    ).rejects.toMatchObject({ code: "completion_evidence_required" });
    expect(await counts()).toEqual(before);
  });
  it.each([undefined, "unresolved", "verified_receipt"] as const)(
    "does not invent a completion evidence requirement: %s",
    async (requirement) => {
      target = await changed({ completionEvidence: requirement });
      const request = await input();
      const before = await counts();
      await expect(completion.report(owner, request)).rejects.toMatchObject({
        code: "completion_evidence_required",
      });
      expect(await counts()).toEqual(before);
      expect(
        (await memory.getMemory(owner, target.objectId)).payload,
      ).toMatchObject({ status: "open" });
    },
  );
  it.each([
    { strength: "commitment" as const },
    { occurrenceStatus: "unresolved" as const },
    { responsible: { entity: null, attribution: "unresolved" as const } },
  ])("does not close unsupported authority or identity: %j", async (terms) => {
    target = await changed(terms, true);
    const before = await counts();
    await expect(completion.report(owner, await input())).rejects.toMatchObject(
      { code: "completion_evidence_required" },
    );
    expect(await counts()).toEqual(before);
  });
  it("rejects Agent manage impersonation and body identity/verification claims", async () => {
    const request = await input();
    const before = await counts();
    await expect(
      completion.report(
        { ...agent(), operations: ["read", "manage"] },
        request,
      ),
    ).rejects.toMatchObject({ code: "operation_denied" });
    for (const payload of [
      { ...request, verified: true },
      { ...request, ownerId: owner.ownerId },
      { ...request, kind: "tool_receipt" },
      { ...request, datasetId: "staging" },
    ])
      await expect(
        completion.report(owner, payload as ReportedCompletionInput),
      ).rejects.toMatchObject({ code: "invalid_completion" });
    expect(await counts()).toEqual(before);
  });
  it("rejects expired/forged and budget-empty Context with no source writes", async () => {
    const request = await input();
    const before = await counts();
    await expect(
      completion.report(owner, {
        ...request,
        context: { ...request.context, freshnessToken: "x".repeat(43) },
      }),
    ).rejects.toMatchObject({ code: "context_not_found" });
    const small = await prepare(owner, 1);
    await expect(
      completion.report(owner, {
        ...request,
        context: {
          contextId: small.contextId,
          freshnessToken: small.freshnessToken,
        },
      }),
    ).rejects.toMatchObject({ code: "completion_conflict" });
    now = new Date(now.getTime() + 300000);
    await expect(completion.report(owner, request)).rejects.toMatchObject({
      code: "completion_conflict",
    });
    expect(await counts()).toEqual(before);
  });
  it("date correction rejects old results even when their criterion still matches", async () => {
    const request = await input();
    const e = await event("改到 2026-10-19 完成。");
    const w = write(e, {
      time: interpretTime({
        expression: "2026-10-19",
        source: e.evidence,
        timezone: "+08:00",
        anchor: null,
      }),
    });
    w.objectId = target.objectId;
    w.baseRevision = 1;
    w.transition = { kind: "real_change", prior: target };
    target = ref(await memory.commitMemory(owner, w));
    await expect(completion.report(owner, request)).rejects.toMatchObject({
      code: "completion_conflict",
    });
    await expect(
      completion.report(owner, { ...(await input()), target: request.target }),
    ).rejects.toMatchObject({ code: "completion_conflict" });
    const valid = await completion.report(owner, await input());
    expect(valid.result.revision).toBe(3);
    expect(
      (await memory.getMemory(owner, target.objectId)).payload,
    ).toMatchObject({
      lineage: { kind: "real_change" },
      terms: { time: { localDate: "2026-10-19" } },
    });
  });
  it("responsibility correction cannot be closed by a report for the old target", async () => {
    const request = await input();
    target = await changed(
      {
        responsible: {
          entity: { ...person, type: "member_ref" },
          attribution: "other",
        },
        strength: "expectation",
        changeAuthority: "agreement_required",
      },
      true,
    );
    await expect(completion.report(owner, request)).rejects.toMatchObject({
      code: "completion_conflict",
    });
    await expect(completion.report(owner, await input())).rejects.toMatchObject(
      { code: "completion_evidence_required" },
    );
  });
  it("does not accept unrelated user evidence through the low-level completion method", async () => {
    const e = await event("我今天开会了。");
    const before = await counts();
    await expect(
      memory.completeReportedFuture(owner, {
        assessment: "criterion_fulfilled",
        scope,
        target,
        criterion: "打开并走通流程",
        statement: "已经做完。",
        resultEvent: e.ref,
        operationId: "unrelated",
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "invalid_completion_evidence" });
    expect(await counts()).toEqual(before);
  });
  it("blocks direct structured close, arbitrary completion metadata and reopening a closed occurrence", async () => {
    const e = await event("已经完成。");
    const w = write(e);
    w.objectId = target.objectId;
    w.baseRevision = 1;
    if (w.payload.kind !== "future_item") throw new Error("fixture");
    w.payload.status = "done";
    await expect(memory.commitMemory(owner, w)).rejects.toMatchObject({
      code: "resolution_channel_required",
    });
    await completion.report(owner, await input());
    const newEvent = await event("再做下一次。");
    const reopen = write(newEvent);
    reopen.objectId = target.objectId;
    reopen.baseRevision = 2;
    reopen.transition = {
      kind: "real_change",
      prior: { ...target, revision: 2 },
    };
    await expect(memory.commitMemory(owner, reopen)).rejects.toMatchObject({
      code: "reopen_requires_correction",
    });
    const replacement = write(newEvent);
    replacement.transition = {
      kind: "source_correction",
      prior: { ...target, revision: 2 },
    };
    await expect(memory.commitMemory(owner, replacement)).rejects.toMatchObject(
      { code: "reopen_requires_correction" },
    );
    const nextRound = await memory.commitMemory(
      owner,
      write(newEvent, { occurrence: "round-2" }),
    );
    expect(nextRound.entityId).not.toBe(target.objectId);
  });
  it("replays a historical receipt exactly once across concurrent retries and rejects changed payload", async () => {
    const request = await input();
    const receipts = await Promise.all([
      completion.report(owner, request),
      completion.report(owner, request),
    ]);
    expect(receipts.map((r) => r.duplicate).sort()).toEqual([false, true]);
    expect(receipts[0].closureId).toBe(receipts[1].closureId);
    await expect(
      completion.report(owner, { ...request, statement: "不同报告。" }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    now = new Date(now.getTime() + 3600000);
    await prepare();
    expect(await completion.report(owner, request)).toMatchObject({
      duplicate: true,
      result: { revision: 2 },
    });
  });
  it("result source revision withdraws the completion without silently reopening it", async () => {
    const request = await input();
    await completion.report(owner, request);
    const proof = await resultSource();
    const cap = await memory.getCapture(owner, proof.captureId);
    await memory.ingestCapture(owner, {
      captureId: cap.id,
      baseRevision: cap.revision,
      ...cap.data,
      text: "刚才报告有误，实际尚未完成。",
      idempotencyKey: randomUUID(),
    });
    const record = await memory.getMemory(owner, target.objectId);
    expect(record.payload).toMatchObject({ status: "done" });
    expect(record.dependenciesValid).toBe(false);
    const next = await prepare(agent());
    expect(next.closedItems).toEqual([]);
    expect(next.unknowns.length).toBeGreaterThan(0);
    expect(await completion.report(owner, request)).toMatchObject({
      duplicate: true,
    });
    expect((await prepare()).closedItems).toEqual([]);
  });
  it("result source deletion clears the completion, target history and replay metadata", async () => {
    const request = await input();
    await completion.report(owner, request);
    const proof = await resultSource();
    await memory.deleteCapture(owner, proof.captureId, randomUUID());
    expect((await counts())[5]).toBe(0);
    await expect(
      memory.getMemory(owner, target.objectId),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_object_versions WHERE owner_id=$1 AND object_id=$2",
          [owner.ownerId, target.objectId],
        )
      ).rows,
    ).toEqual([]);
    await expect(completion.report(owner, request)).rejects.toMatchObject({
      code: "context_not_found",
    });
  });
  it("rolls back all sources, revisions, journal/outbox and receipts on final save failure", async () => {
    const request = await input();
    const before = await counts();
    const broken = new CompletionService(
      intercepted((sql) => {
        if (sql.startsWith("INSERT INTO pcl_future_completions"))
          throw new Error("Injected receipt failure");
      }),
      { now: () => now },
    );
    await expect(broken.report(owner, request)).rejects.toThrow("Injected");
    expect(await counts()).toEqual(before);
    expect((await memory.getMemory(owner, target.objectId)).revision).toBe(1);
  });
  it("rolls back when publication crosses expiry", async () => {
    const request = await input();
    const before = await counts();
    const crossing = new CompletionService(
      intercepted((sql) => {
        if (sql.startsWith("INSERT INTO pcl_future_completions"))
          now = new Date(now.getTime() + 300000);
      }),
      { now: () => now },
    );
    await expect(crossing.report(owner, request)).rejects.toMatchObject({
      code: "completion_conflict",
    });
    expect(await counts()).toEqual(before);
  });
  it("isolates scope and owners, private writes do not invalidate work report", async () => {
    const request = await input();
    await event("私人表达。", "user", "personal");
    expect(await context.validate(owner, request.context)).toEqual({
      status: "current",
    });
    await expect(
      completion.report({ ...owner, scopes: ["personal"] }, request),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      completion.report(owner, { ...request, scope: "personal" }),
    ).rejects.toMatchObject({ code: "completion_conflict" });
    const other = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Other')",
      [other, `${other}@example.test`],
    );
    await expect(
      completion.report({ ...owner, ownerId: other }, request),
    ).rejects.toMatchObject({ code: "context_not_found" });
    await completion.report(owner, request);
    const privatePack = await context.prepare(owner, {
      scope: "personal",
      task: "私人任务",
      budget: 16000,
    });
    expect(
      privatePack.status === "prepared" && privatePack.context.closedItems,
    ).toEqual([]);
  });
  it("includes completion metadata in the whole-packet budget", async () => {
    await completion.report(owner, await input());
    const tiny = await prepare(owner, 1);
    expect(tiny.coverage).toBe("insufficient_budget");
    expect(tiny.closedItems).toEqual([]);
    expect((await prepare()).closedItems[0]).toMatchObject({
      evidenceKind: "user_report",
      independentVerification: false,
    });
  });
  it("audio deletion and account deletion clear receipt metadata; staging is not a current receipt", async () => {
    const receipt = await completion.report(owner, await input());
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'staging')",
      [owner.ownerId],
    );
    await db.query(
      "INSERT INTO pcl_future_completions(owner_id,dataset_id,id,scope,idempotency_key,input_hash,receipt,created_at) SELECT owner_id,'staging',id,scope,idempotency_key,input_hash,receipt,created_at FROM pcl_future_completions WHERE owner_id=$1 AND id=$2",
      [owner.ownerId, receipt.closureId],
    );
    const audio = new AudioService(db, {
      understandingModel: "synthetic",
      async transcribe() {
        throw new Error("Unused");
      },
      async understand() {
        throw new Error("Unused");
      },
    });
    const a = await audio.ingest(owner, {
      scope,
      filename: "synthetic.wav",
      bytes: new Uint8Array([1]),
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    await audio.remove(owner, a.id);
    expect(
      (
        await db.query(
          "SELECT id FROM pcl_future_completions WHERE owner_id=$1 AND dataset_id='default'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    await db.query("DELETE FROM users WHERE id=$1", [owner.ownerId]);
    expect((await counts())[5]).toBe(0);
  });
});
