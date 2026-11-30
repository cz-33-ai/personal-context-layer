import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { OutcomeService } from "../src/server/context-layer/outcomes";
import { AudioService } from "../src/server/context-layer/audio";
import { interpretTime } from "../src/server/context-layer/temporal";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";
import type {
  FutureTerms,
  MemoryRef,
  MemoryWrite,
  PublishedContext,
} from "../src/shared/context-layer";
import type {
  ArtifactOutcomeInput,
  ArtifactReviewInput,
} from "../src/shared/outcome";

// Synthetic source, owner, Agent and artifacts only; no external execution.
let db: Database,
  owner: Actor,
  memory: MemoryService,
  context: ContextService,
  outcomes: OutcomeService,
  now: Date;
let target: MemoryRef,
  source: Awaited<ReturnType<typeof event>>,
  person: MemoryRef;
const scope = "work";
const confidence = { band: "high" as const, reasons: ["合成测试"] };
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
  await ensureOAuthSchema(db);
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
  outcomes = new OutcomeService(db, { now: () => now });
  source = await event("我计划准备一份原型，验收标准是能打开流程。");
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
async function event(text: string, sourceScope = scope) {
  const cap = await memory.ingestCapture(owner, {
    scope: sourceScope,
    streamId: randomUUID(),
    sequence: 0,
    text,
    occurredAt: now.toISOString(),
    speaker: "user",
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
      title: "合成表达",
      text,
      occurredAt: now.toISOString(),
      attribution: "user",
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
      value: "准备原型",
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
        completionCriterion: "能打开流程",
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
async function prepare(actor = agent(), budget = 16000) {
  const r = await context.prepare(actor, {
    scope,
    task: "继续准备原型",
    budget,
  });
  if (r.status !== "prepared") throw new Error("Invalid synthetic fixture");
  return r.context;
}
const readRef = (pack: PublishedContext) => ({
  contextId: pack.contextId,
  freshnessToken: pack.freshnessToken,
});
async function input(): Promise<ArtifactOutcomeInput> {
  return {
    scope,
    context: readRef(await prepare()),
    target,
    kind: "generated_artifact",
    operationId: "synthetic-prepare-1",
    artifact: { title: "原型草稿", text: "先检查流程，再核对展示内容。" },
    idempotencyKey: randomUUID(),
  };
}
async function reviewInput(outcomeId: string): Promise<ArtifactReviewInput> {
  return {
    scope,
    outcomeId,
    baseRevision: 1,
    context: readRef(await prepare(owner)),
    decision: "accept_artifact",
    note: "这份草稿通过核对，实际交付还未完成。",
    idempotencyKey: randomUUID(),
  };
}
async function change(correction = false) {
  const e = await event("更改原型的完成标准为两条流程。");
  const w = write(e, { completionCriterion: "两条流程" });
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
  const r = await db.query<{ n: string }>(
    "SELECT count(*) AS n FROM pcl_outcomes WHERE owner_id=$1",
    [owner.ownerId],
  );
  const j = await db.query<{ n: string }>(
    "SELECT count(*) AS n FROM pcl_outcome_journal WHERE owner_id=$1",
    [owner.ownerId],
  );
  return [Number(r.rows[0].n), Number(j.rows[0].n)];
}
function failingDatabase(match: string): Database {
  return {
    ...db,
    transaction: (fn) =>
      db.transaction((tx) =>
        fn({
          ...tx,
          query: async (sql, params) => {
            if (sql.startsWith(match))
              throw new Error("Injected write failure");
            return tx.query(sql, params);
          },
        }),
      ),
  };
}

describe("artifact feedback and owner review", () => {
  it("records a draft, invalidates old context and lets another authorized Agent continue", async () => {
    const request = await input();
    const receipt = await outcomes.record(agent(), request);
    expect(await context.validate(agent(), request.context)).toEqual({
      status: "stale",
    });
    const next = await context.continue(
      { ...agent(), clientId: "other-agent" },
      request.context,
    );
    expect(next.status).toBe("prepared");
    if (next.status !== "prepared") return;
    expect(next.context.outcomes).toEqual([
      expect.objectContaining({
        outcomeId: receipt.outcomeId,
        validity: "current",
        artifact: request.artifact,
        reviewDecision: null,
        attribution: "agent_generated",
        completionEffect: "none",
      }),
    ]);
    const row = await memory.getMemory(owner, target.objectId);
    expect(row.payload).toMatchObject({ status: "open" });
    expect(await counts()).toEqual([1, 1]);
    const stored = await db.query<{ data: unknown }>(
      "SELECT data FROM pcl_outcomes WHERE owner_id=$1",
      [owner.ownerId],
    );
    expect(JSON.stringify(stored.rows)).not.toContain(
      request.context.freshnessToken,
    );
  });
  it("stores owner acceptance separately, logs it once and leaves the Future open", async () => {
    const recorded = await outcomes.record(agent(), await input());
    const r = await reviewInput(recorded.outcomeId);
    expect(await outcomes.review(owner, r)).toMatchObject({
      revision: 2,
      status: "reviewed",
      duplicate: false,
    });
    expect(await outcomes.review(owner, r)).toMatchObject({
      revision: 2,
      duplicate: true,
    });
    expect(await counts()).toEqual([1, 2]);
    expect((await prepare()).outcomes[0]).toMatchObject({
      reviewDecision: "accept_artifact",
      reviewNote: r.note,
      completionEffect: "none",
    });
    expect(
      (await memory.getMemory(owner, target.objectId)).payload,
    ).toMatchObject({ status: "open" });
    await expect(
      outcomes.review(owner, { ...r, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
  });
  it("supports request_changes without inventing actual submission", async () => {
    const recorded = await outcomes.record(agent(), await input());
    const r = {
      ...(await reviewInput(recorded.outcomeId)),
      decision: "request_changes" as const,
      note: "请补齐流程说明。",
    };
    await outcomes.review(owner, r);
    expect((await prepare()).outcomes[0]).toMatchObject({
      reviewDecision: "request_changes",
      completionEffect: "none",
    });
  });
  it("replays receipt after context expiry and review without reactivating or duplicating the artifact", async () => {
    const request = await input();
    const recorded = await outcomes.record(agent(), request);
    await outcomes.review(owner, await reviewInput(recorded.outcomeId));
    now = new Date(now.getTime() + 3600000);
    expect(await outcomes.record(agent(), request)).toMatchObject({
      outcomeId: recorded.outcomeId,
      revision: 1,
      duplicate: true,
    });
    await expect(
      outcomes.record(agent(), {
        ...request,
        artifact: { ...request.artifact, text: "不同内容" },
      }),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
    expect(await counts()).toEqual([1, 2]);
  });
  it("scopes producer idempotency independently across Agents", async () => {
    const request = await input();
    const first = await outcomes.record(agent(), request);
    const second = await outcomes.record(
      { ...agent(), clientId: "agent-two" },
      { ...request, context: readRef(await prepare()) },
    );
    expect(second.outcomeId).not.toBe(first.outcomeId);
    expect(await counts()).toEqual([2, 2]);
  });
  it("rejects stale, expired and forged contexts without any writes", async () => {
    const request = await input();
    await event("临时不允许公开原型。");
    await expect(outcomes.record(agent(), request)).rejects.toMatchObject({
      code: "outcome_conflict",
    });
    const current = await input();
    now = new Date(now.getTime() + 300000);
    await expect(outcomes.record(agent(), current)).rejects.toMatchObject({
      code: "outcome_conflict",
    });
    await expect(
      outcomes.record(agent(), {
        ...current,
        context: { ...current.context, freshnessToken: "x".repeat(43) },
      }),
    ).rejects.toMatchObject({ code: "context_not_found" });
    expect(await counts()).toEqual([0, 0]);
  });
  it("does not let body fields upgrade identity or close obligations", async () => {
    const request = await input();
    for (const payload of [
      { ...request, kind: "user_statement" },
      { ...request, verified: true },
      { ...request, status: "done" },
      { ...request, ownerId: owner.ownerId },
      { ...request, datasetId: "staging" },
    ])
      await expect(
        outcomes.record(agent(), payload as ArtifactOutcomeInput),
      ).rejects.toMatchObject({ code: "invalid_outcome" });
    await expect(
      outcomes.record({ ...agent(), operations: ["read"] }, request),
    ).rejects.toMatchObject({ code: "operation_denied" });
    const recorded = await outcomes.record(agent(), request);
    await expect(
      outcomes.review(
        { ...agent(), operations: ["read", "manage"] },
        await reviewInput(recorded.outcomeId),
      ),
    ).rejects.toMatchObject({ code: "operation_denied" });
  });
  it("rejects targets outside selected context and does not accept budget-empty packs", async () => {
    const request = await input();
    await expect(
      outcomes.record(agent(), { ...request, target: person }),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
    await expect(
      outcomes.record(agent(), {
        ...request,
        context: readRef(await prepare(agent(), 1)),
      }),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
    expect(await counts()).toEqual([0, 0]);
  });
  it("withdraws reviewed artifact body after target revision changes and preserves historical review", async () => {
    const request = await input();
    const recorded = await outcomes.record(agent(), request);
    await outcomes.review(owner, await reviewInput(recorded.outcomeId));
    const newTarget = await change();
    expect(newTarget.revision).toBe(2);
    expect((await prepare()).outcomes[0]).toEqual(
      expect.objectContaining({
        validity: "needs_recheck",
        reviewDecision: "accept_artifact",
      }),
    );
    expect((await prepare()).outcomes[0]).not.toHaveProperty("artifact");
    expect((await prepare()).outcomes[0]).not.toHaveProperty(
      "completionCriterion",
    );
    expect(await outcomes.record(agent(), request)).toMatchObject({
      duplicate: true,
    });
    expect((await prepare()).outcomes[0].validity).toBe("needs_recheck");
  });
  it("date change retires a draft even when its completion criterion stays unchanged", async () => {
    await outcomes.record(agent(), await input());
    const e = await event("原型改到 2026-10-19 完成。");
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
    await memory.commitMemory(owner, w);
    const row = await memory.getMemory(owner, target.objectId);
    expect(row.payload).toMatchObject({
      terms: {
        completionCriterion: "能打开流程",
        time: { localDate: "2026-10-19" },
      },
    });
    expect((await prepare()).outcomes[0]).toMatchObject({
      validity: "needs_recheck",
    });
    expect((await prepare()).outcomes[0]).not.toHaveProperty("artifact");
  });
  it("responsible-person correction retires the old draft without inventing their acceptance", async () => {
    await outcomes.record(agent(), await input());
    const e = await event("更正原记录：原型由合成人物乙负责。");
    const other = ref(
      await memory.commitMemory(owner, {
        scope,
        payload: {
          kind: "entity",
          entityType: "person",
          label: "合成人物乙",
          epistemicKind: "reported",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: [e.ref],
        idempotencyKey: randomUUID(),
      }),
    );
    const w = write(e, {
      responsible: {
        entity: { ...other, type: "member_ref" },
        attribution: "other",
      },
      strength: "expectation",
      changeAuthority: "agreement_required",
    });
    w.derivedFrom = [e.ref, other];
    w.transition = { kind: "source_correction", prior: target };
    const replacement = ref(await memory.commitMemory(owner, w));
    expect((await prepare()).outcomes[0]).toMatchObject({
      validity: "needs_recheck",
    });
    expect((await prepare()).outcomes[0]).not.toHaveProperty("artifact");
    expect(
      (await memory.getMemory(owner, replacement.objectId)).payload,
    ).toMatchObject({
      status: "open",
      terms: {
        responsible: { attribution: "other" },
        changeAuthority: "agreement_required",
      },
    });
  });
  it("source correction retires target and blocks accepting the old draft", async () => {
    const recorded = await outcomes.record(agent(), await input());
    const review = await reviewInput(recorded.outcomeId);
    const replacement = await change(true);
    expect(replacement.objectId).not.toBe(target.objectId);
    await expect(outcomes.review(owner, review)).rejects.toMatchObject({
      code: "outcome_conflict",
    });
    await expect(
      outcomes.review(owner, {
        ...review,
        context: readRef(await prepare(owner)),
      }),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
    expect((await prepare()).outcomes[0]).toMatchObject({
      validity: "needs_recheck",
      reviewDecision: null,
    });
  });
  it("invalidates artifacts when their source is revised even without changing target revision", async () => {
    await outcomes.record(agent(), await input());
    await memory.ingestCapture(owner, {
      captureId: source.cap.entityId,
      baseRevision: 1,
      scope,
      streamId: (await memory.getCapture(owner, source.cap.entityId)).data
        .streamId,
      sequence: 0,
      text: "原始内容已撤回。",
      occurredAt: now.toISOString(),
      speaker: "user",
      idempotencyKey: randomUUID(),
    });
    expect((await memory.getMemory(owner, target.objectId)).revision).toBe(1);
    expect((await prepare()).outcomes[0]).toMatchObject({
      validity: "needs_recheck",
    });
    expect((await prepare()).outcomes[0]).not.toHaveProperty("artifact");
  });
  it("rechecks live propose permissions and revoked grants before receipt replay", async () => {
    const client = randomUUID(),
      grant = randomUUID();
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES($1,'Synthetic','[]')",
      [client],
    );
    await db.query(
      'INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES($1,$2,$3,\'["work"]\',\'["read","propose"]\')',
      [grant, owner.ownerId, client],
    );
    const actor = { ...agent(), clientId: client, grantId: grant };
    const request = await input();
    await outcomes.record(actor, request);
    await db.query(
      "UPDATE oauth_grants SET operations='[\"read\"]' WHERE id=$1",
      [grant],
    );
    await expect(outcomes.record(actor, request)).rejects.toMatchObject({
      code: "operation_denied",
    });
    await db.query(
      'UPDATE oauth_grants SET operations=\'["read","propose"]\',scopes=\'["personal"]\' WHERE id=$1',
      [grant],
    );
    await expect(outcomes.record(actor, request)).rejects.toMatchObject({
      code: "scope_denied",
    });
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"work\"]',revoked_at=now() WHERE id=$1",
      [grant],
    );
    await expect(outcomes.record(actor, request)).rejects.toMatchObject({
      code: "operation_denied",
    });
  });
  it("new same-scope constraint retires old artifact content and prevents accepting it", async () => {
    const recorded = await outcomes.record(agent(), await input());
    await event("暂停对外展示原型，先核对权限。");
    const pack = await prepare();
    expect(pack.outcomes[0].validity).toBe("needs_recheck");
    expect(pack.outcomes[0]).not.toHaveProperty("artifact");
    await expect(
      outcomes.review(owner, await reviewInput(recorded.outcomeId)),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
  });
  it("isolates owners and scope reads, and private updates do not invalidate a work pack", async () => {
    const request = await input();
    await event("私人约束。", "personal");
    expect(await context.validate(agent(), request.context)).toEqual({
      status: "current",
    });
    const recorded = await outcomes.record(agent(), request);
    await expect(
      outcomes.review(
        { ...owner, scopes: ["personal"] },
        await reviewInput(recorded.outcomeId),
      ),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      outcomes.record({ ...agent(), ownerId: randomUUID() }, request),
    ).rejects.toThrow();
    const p = await context.prepare(owner, {
      scope: "personal",
      task: "私人任务",
      budget: 16000,
    });
    expect(p.status === "prepared" && p.context.outcomes).toEqual([]);
  });
  it("keeps receipts when expired Context metadata is cleaned up", async () => {
    const request = await input();
    const recorded = await outcomes.record(agent(), request);
    now = new Date(now.getTime() + 300001);
    await prepare();
    expect(
      (
        await db.query("SELECT id FROM pcl_context_reads WHERE id=$1", [
          request.context.contextId,
        ])
      ).rows,
    ).toEqual([]);
    expect((await prepare()).outcomes[0].outcomeId).toBe(recorded.outcomeId);
    expect(await counts()).toEqual([1, 1]);
  });
  it("includes full artifact in budget and returns no partial body when it cannot fit", async () => {
    const request = await input();
    request.artifact.text = "合成草稿内容".repeat(2000);
    await outcomes.record(agent(), request);
    const pack = await prepare(agent(), 2000);
    expect(pack.coverage).toBe("insufficient_budget");
    expect(pack.outcomes).toEqual([]);
    expect(pack.content).toBe("");
    expect((await prepare(agent(), 30000)).outcomes[0].artifact).toEqual(
      request.artifact,
    );
  });
  it("bounds outcome window and reports incomplete scope without publishing body", async () => {
    const recorded = await outcomes.record(agent(), await input());
    await db.query(
      `INSERT INTO pcl_outcomes(owner_id,id,scope,producer,idempotency_key,input_hash,data,created_at)
      SELECT owner_id,'synthetic-extra-'||n,scope,producer,'synthetic-key-'||n,input_hash,data,created_at
      FROM pcl_outcomes CROSS JOIN generate_series(1,100) n WHERE owner_id=$1 AND id=$2`,
      [owner.ownerId, recorded.outcomeId],
    );
    const pack = await prepare();
    expect(pack.queryComplete).toBe(false);
    expect(pack.coverage).toBe("partial");
    expect(pack.content).toBe("");
    expect(pack.outcomes).toEqual([]);
    expect(await counts()).toEqual([101, 1]);
  });
  it("serializes concurrent retries and refuses a different second result using the old pack", async () => {
    const request = await input();
    const retries = await Promise.all([
      outcomes.record(agent(), request),
      outcomes.record(agent(), request),
    ]);
    expect(retries.map((r) => r.duplicate).sort()).toEqual([false, true]);
    await expect(
      outcomes.record(agent(), {
        ...request,
        idempotencyKey: randomUUID(),
        artifact: { title: "另一份", text: "不能沿用旧包。" },
      }),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
    expect(await counts()).toEqual([1, 1]);
  });
  it("rolls back artifact and review if journal write fails", async () => {
    const broken = new OutcomeService(
      failingDatabase("INSERT INTO pcl_outcome_journal"),
      { now: () => now },
    );
    await expect(broken.record(agent(), await input())).rejects.toThrow(
      "Injected",
    );
    expect(await counts()).toEqual([0, 0]);
    const recorded = await outcomes.record(agent(), await input());
    await expect(
      broken.review(owner, await reviewInput(recorded.outcomeId)),
    ).rejects.toThrow("Injected");
    expect((await prepare()).outcomes[0].revision).toBe(1);
    expect(await counts()).toEqual([1, 1]);
  });
  it("rolls back publication if it crosses expiry during the final journal write", async () => {
    const request = await input();
    const crossing: Database = {
      ...db,
      transaction: (fn) =>
        db.transaction((tx) =>
          fn({
            ...tx,
            query: async <T>(sql: string, params?: unknown[]) => {
              const r = await tx.query<T>(sql, params);
              if (sql.startsWith("INSERT INTO pcl_outcome_journal"))
                now = new Date(now.getTime() + 300000);
              return r;
            },
          }),
        ),
    };
    await expect(
      new OutcomeService(crossing, { now: () => now }).record(agent(), request),
    ).rejects.toMatchObject({ code: "outcome_conflict" });
    expect(await counts()).toEqual([0, 0]);
  });
  it("clears bodies, reviews and journal on source deletion and does not resurrect on replay", async () => {
    const request = await input();
    const recorded = await outcomes.record(agent(), request);
    await outcomes.review(owner, await reviewInput(recorded.outcomeId));
    await memory.deleteCapture(owner, source.cap.entityId, randomUUID());
    expect(await counts()).toEqual([0, 0]);
    await expect(outcomes.record(agent(), request)).rejects.toMatchObject({
      code: "context_not_found",
    });
  });
  it("audio removal clears same-scope outcomes even without generated Captures; other scopes survive", async () => {
    await outcomes.record(agent(), await input());
    const audio = new AudioService(db, {
      understandingModel: "synthetic",
      async transcribe() {
        throw new Error("Unused");
      },
      async understand() {
        throw new Error("Unused");
      },
    });
    const privateAudio = await audio.ingest(owner, {
      scope: "personal",
      bytes: new Uint8Array([1]),
      filename: "synthetic.wav",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    await audio.remove(owner, privateAudio.id);
    expect(await counts()).toEqual([1, 1]);
    const workAudio = await audio.ingest(owner, {
      scope,
      bytes: new Uint8Array([1]),
      filename: "synthetic.wav",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    await audio.remove(owner, workAudio.id);
    expect(await counts()).toEqual([0, 0]);
  });
  it("isolates staging and cascades account deletion through artifact and journal", async () => {
    const recorded = await outcomes.record(agent(), await input());
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'staging')",
      [owner.ownerId],
    );
    await db.query(
      "INSERT INTO pcl_outcomes(owner_id,dataset_id,id,scope,producer,idempotency_key,input_hash,data,created_at) SELECT owner_id,'staging',id,scope,producer,idempotency_key,input_hash,data,created_at FROM pcl_outcomes WHERE owner_id=$1 AND id=$2",
      [owner.ownerId, recorded.outcomeId],
    );
    expect((await prepare()).outcomes).toHaveLength(1);
    await db.query("DELETE FROM users WHERE id=$1", [owner.ownerId]);
    expect(await counts()).toEqual([0, 0]);
  });
});
