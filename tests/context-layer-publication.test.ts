import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { AudioService } from "../src/server/context-layer/audio";
import { ensureOAuthSchema } from "../src/server/oauth";
import { interpretTime } from "../src/server/context-layer/temporal";
import type { Actor } from "../src/shared/types";
import type { MemoryRef, PublishedContext } from "../src/shared/context-layer";

// All source text, users and provider responses are synthetic.
let db: Database;
let owner: Actor;
let memory: MemoryService;
let context: ContextService;
let now: Date;
const scope = "work";
const confidence = { band: "high" as const, reasons: ["合成本人表达"] };
const ref = (value: { entityId: string; revision: number }): MemoryRef => ({
  objectId: value.entityId,
  revision: value.revision,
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
  memory = new MemoryService(db);
  now = new Date("2026-10-10T03:00:00Z");
  context = new ContextService(db, { now: () => now });
});
const reader = (): Actor => ({
  ...owner,
  scopes: [scope],
  operations: ["read"],
  clientId: "synthetic-agent-a",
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
  const source = {
    captureId: cap.entityId,
    revision: cap.revision,
    quote: text,
  };
  const receipt = await memory.commitMemory(owner, {
    scope: sourceScope,
    payload: {
      kind: "event",
      title: "合成来源",
      text,
      occurredAt: now.toISOString(),
      attribution: "user",
    },
    sourceRefs: [source],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  return { ref: ref(receipt), cap, source };
}
async function constraint(
  text = "演示前不能公开客户名称。",
  sourceScope = scope,
  dates: { validFrom?: string; validUntil?: string } = {},
) {
  const source = await event(text, sourceScope);
  const receipt = await memory.commitMemory(owner, {
    scope: sourceScope,
    payload: {
      kind: "assertion",
      facet: "constraint",
      subject: "合成项目",
      value: text,
      validFrom: dates.validFrom ?? null,
      validUntil: dates.validUntil ?? null,
      epistemicKind: "reported",
      confidence,
    },
    derivedFrom: [source.ref],
    sourceRefs: [],
    idempotencyKey: randomUUID(),
  });
  return { ref: ref(receipt), source };
}
async function prepare(
  budget = 16000,
  requiredMemory?: MemoryRef,
): Promise<PublishedContext> {
  const result = await context.prepare(reader(), {
    task: "准备原型交付",
    scope,
    budget,
    ...(requiredMemory ? { requiredMemory } : {}),
  });
  if (result.status !== "prepared")
    throw new Error("Synthetic fixture not prepared");
  return result.context;
}
const readRef = (pack: PublishedContext) => ({
  contextId: pack.contextId,
  freshnessToken: pack.freshnessToken,
});

describe("Context publication and continuation", () => {
  it("publishes an opaque scope-bound pack with a complete internal manifest and no global progress counters", async () => {
    const c = await constraint();
    const pack = await prepare();
    expect(pack.coverage).toBe("ready");
    expect(pack.queryComplete).toBe(true);
    expect(pack.coverageBasis).toBe("scope_material_only");
    expect(pack.content).toContain("不能公开");
    expect(pack.content).not.toContain("Memory sequence");
    expect(JSON.stringify(pack)).not.toMatch(
      /memorySequence|lifecycleRevision|stateBasedOnMemorySequence/,
    );
    expect(pack.approximateTokens).toBe(
      Array.from(JSON.stringify(pack)).length,
    );
    expect(pack.approximateTokens).toBeLessThanOrEqual(16000);
    const saved = await db.query<{
      token_hash: string;
      manifest: { memoryRefs: MemoryRef[]; selectedRefs: MemoryRef[] };
    }>(
      "SELECT token_hash,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id='default' AND id=$2",
      [owner.ownerId, pack.contextId],
    );
    expect(saved.rows[0].token_hash).not.toBe(pack.freshnessToken);
    expect(saved.rows[0].manifest.memoryRefs).toContainEqual(c.ref);
    expect(saved.rows[0].manifest.selectedRefs).toEqual(pack.selectedRefs);
    expect(JSON.stringify(saved.rows[0].manifest)).not.toContain("不能公开");
    expect(await context.validate(reader(), readRef(pack))).toEqual({
      status: "current",
    });
  });
  it("invalidates query dependencies when a new constraint appears without changing any old version", async () => {
    const old = await constraint();
    const pack = await prepare();
    await constraint("先确认预算，才能安排演示。");
    expect((await memory.getMemory(owner, old.ref.objectId)).revision).toBe(1);
    expect(await context.validate(reader(), readRef(pack))).toEqual({
      status: "stale",
    });
    const next = await context.continue(
      { ...reader(), clientId: "synthetic-agent-b" },
      readRef(pack),
    );
    expect(next.status).toBe("prepared");
    if (next.status === "prepared") {
      expect(next.context.content).toContain("先确认预算");
      expect(next.context.contextId).not.toBe(pack.contextId);
      expect(await context.validate(reader(), readRef(next.context))).toEqual({
        status: "current",
      });
    }
  });
  it("does not change the visible pack or token validity after unrelated private writes", async () => {
    await constraint();
    const before = await prepare();
    await constraint("私人合成资料，不应出现在工作范围。", "personal");
    expect(await context.validate(reader(), readRef(before))).toEqual({
      status: "current",
    });
    const after = await prepare();
    expect(after.content).toBe(before.content);
    expect(after.selectedRefs).toEqual(before.selectedRefs);
    expect(after.unknowns).toEqual(before.unknowns);
  });
  it("source correction invalidates a pack and continue does not reintroduce the old statement", async () => {
    const c = await constraint("按旧日期交付。");
    const pack = await prepare();
    const capture = await memory.getCapture(owner, c.source.cap.entityId);
    await memory.ingestCapture(owner, {
      ...capture.data,
      captureId: capture.id,
      baseRevision: 1,
      text: "更正：不再按旧日期交付。",
      idempotencyKey: randomUUID(),
    });
    expect(await context.validate(reader(), readRef(pack))).toEqual({
      status: "stale",
    });
    const next = await context.continue(reader(), readRef(pack));
    expect(next.status).toBe("prepared");
    if (next.status === "prepared") {
      expect(next.context.selectedRefs).not.toContainEqual(c.ref);
      expect(next.context.coverage).toBe("partial");
      expect(next.context.content).not.toContain('"value":"按旧日期交付。"');
    }
  });
  it("source deletion clears task text and manifests for that scope while leaving other scopes readable", async () => {
    const c = await constraint();
    const pack = await prepare();
    await constraint("独立的合成私人条件。", "personal");
    const other = await context.prepare(owner, {
      task: "独立私人任务",
      scope: "personal",
      budget: 16000,
    });
    expect(other.status).toBe("prepared");
    await memory.deleteCapture(owner, c.source.cap.entityId, randomUUID());
    expect(
      (
        await db.query(
          "SELECT request,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id='default' AND scope='work'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
    await expect(
      context.validate(reader(), readRef(pack)),
    ).rejects.toMatchObject({ code: "context_not_found" });
    await expect(
      context.continue(reader(), readRef(pack)),
    ).rejects.toMatchObject({ code: "context_not_found" });
    if (other.status === "prepared")
      expect(await context.validate(owner, readRef(other.context))).toEqual({
        status: "current",
      });
  });
  it("rejects forged tokens, cross-user use, scope narrowing and removed read rights without exposing old content", async () => {
    await constraint();
    const pack = await prepare();
    await expect(
      context.validate(reader(), {
        ...readRef(pack),
        freshnessToken: "x".repeat(43),
      }),
    ).rejects.toMatchObject({ code: "context_not_found" });
    await expect(
      context.validate({ ...owner, scopes: ["personal"] }, readRef(pack)),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(
      context.continue({ ...reader(), operations: ["propose"] }, readRef(pack)),
    ).rejects.toMatchObject({ code: "operation_denied" });
    const other = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Other')",
      [other, `${other}@example.test`],
    );
    await expect(
      context.validate({ ...reader(), ownerId: other }, readRef(pack)),
    ).rejects.toMatchObject({ code: "context_not_found" });
  });
  it("checks live OAuth grant scope and revocation even when the supplied Actor is stale", async () => {
    await constraint();
    const client = randomUUID();
    const grant = randomUUID();
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES($1,'Synthetic','[]')",
      [client],
    );
    await db.query(
      "INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES($1,$2,$3,'[\"work\"]','[\"read\"]')",
      [grant, owner.ownerId, client],
    );
    const actor = { ...reader(), clientId: client, grantId: grant };
    const result = await context.prepare(actor, {
      task: "准备交付",
      scope,
      budget: 16000,
    });
    if (result.status !== "prepared") throw new Error("Invalid fixture");
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"personal\"]' WHERE id=$1",
      [grant],
    );
    await expect(
      context.validate(actor, readRef(result.context)),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"work\"]',revoked_at=now() WHERE id=$1",
      [grant],
    );
    await expect(
      context.continue(actor, readRef(result.context)),
    ).rejects.toMatchObject({ code: "operation_denied" });
  });
  it("expires at TTL and rebuilds an expired stored request without reusing its body", async () => {
    await constraint();
    const pack = await prepare();
    now = new Date(now.getTime() + 300000);
    expect(await context.validate(reader(), readRef(pack))).toEqual({
      status: "expired",
    });
    const next = await context.continue(reader(), readRef(pack));
    expect(next.status).toBe("prepared");
    if (next.status === "prepared") {
      expect(next.context.asOf).toBe(now.toISOString());
      expect(next.context.contextId).not.toBe(pack.contextId);
      expect(await context.validate(reader(), readRef(next.context))).toEqual({
        status: "current",
      });
    }
  });
  it("expires before a future constraint takes effect and then includes that condition", async () => {
    const boundary = new Date(now.getTime() + 10000).toISOString();
    await constraint("明日发布前必须复核。", scope, { validFrom: boundary });
    const pack = await prepare();
    expect(pack.expiresAt).toBe(boundary);
    expect(pack.content).not.toContain('"value":"明日发布前必须复核。"');
    now = new Date(boundary);
    expect(await context.validate(reader(), readRef(pack))).toEqual({
      status: "expired",
    });
    const next = await context.continue(reader(), readRef(pack));
    expect(
      next.status === "prepared" &&
        next.context.content.includes('"value":"明日发布前必须复核。"'),
    ).toBe(true);
  });
  it("expires when an assertion ceases to be current, even when the worker has not run", async () => {
    const boundary = new Date(now.getTime() + 10000).toISOString();
    await constraint("合成条件即将到期。", scope, { validUntil: boundary });
    const pack = await prepare();
    expect(pack.expiresAt).toBe(boundary);
    now = new Date(boundary);
    expect(await context.validate(reader(), readRef(pack))).toEqual({
      status: "expired",
    });
    const next = await context.continue(reader(), readRef(pack));
    expect(next.status === "prepared" && next.context.selectedRefs.length).toBe(
      1,
    );
    if (next.status === "prepared")
      expect(next.context.coverage).toBe("partial");
  });
  it("waits for a minimum Memory version rather than returning a stale successful package", async () => {
    const c = await constraint();
    const result = await context.prepare(reader(), {
      task: "按最新条件交付",
      scope,
      requiredMemory: { ...c.ref, revision: 2 },
    });
    expect(result).toEqual({
      status: "processing",
      reason: "required_memory_not_reached",
    });
    expect(
      (
        await db.query("SELECT id FROM pcl_context_reads WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    const row = await memory.getMemory(owner, c.ref.objectId);
    await memory.commitMemory(owner, {
      scope,
      objectId: row.id,
      baseRevision: 1,
      payload: {
        ...row.payload,
        confidence: { ...confidence, reasons: ["合成新判断版本"] },
      } as typeof row.payload,
      derivedFrom: row.derivedFrom,
      sourceRefs: [],
      idempotencyKey: randomUUID(),
    });
    const next = await context.prepare(reader(), {
      task: "按最新条件交付",
      scope,
      requiredMemory: { ...c.ref, revision: 2 },
      budget: 16000,
    });
    expect(next.status).toBe("prepared");
    if (next.status === "prepared")
      expect(next.context.selectedRefs).toContainEqual({
        ...c.ref,
        revision: 2,
      });
  });
  it("rejects unavailable minimum references and references in an unauthorized scope", async () => {
    await constraint();
    const hidden = await constraint("独立私人条件。", "personal");
    await expect(
      context.prepare(reader(), {
        task: "准备",
        scope,
        requiredMemory: hidden.ref,
      }),
    ).rejects.toMatchObject({ code: "memory_reference_unavailable" });
    await expect(
      context.prepare(reader(), {
        task: "准备",
        scope,
        requiredMemory: { objectId: "missing", revision: 1 },
      }),
    ).rejects.toMatchObject({ code: "memory_reference_unavailable" });
  });
  it("counts protocol metadata in the budget and never truncates a necessary constraint into a usable package", async () => {
    await constraint("必须保留的完整条件。".repeat(40));
    const full = await prepare();
    const tight = await prepare(full.approximateTokens - 1);
    expect(
      tight.coverage === "partial" || tight.coverage === "insufficient_budget",
    ).toBe(true);
    if (tight.coverage !== "insufficient_budget")
      expect(tight.approximateTokens).toBeLessThanOrEqual(
        full.approximateTokens - 1,
      );
    const tooSmall = await prepare(1);
    expect(tooSmall.coverage).toBe("insufficient_budget");
    expect(tooSmall.content).toBe("");
    expect(tooSmall.selectedRefs).toEqual([]);
    expect(tooSmall.approximateTokens).toBeLessThan(4096);
  });
  it("does not call a truncated scope complete or publish a body from it", async () => {
    await constraint();
    const bounded = new ContextService(db, { now: () => now, window: 1 });
    const result = await bounded.prepare(reader(), {
      task: "准备",
      scope,
      budget: 16000,
    });
    expect(result.status).toBe("prepared");
    if (result.status === "prepared") {
      expect(result.context.queryComplete).toBe(false);
      expect(result.context.coverage).toBe("partial");
      expect(result.context.content).toBe("");
      expect(result.context.selectedRefs).toEqual([]);
    }
  });
  it("does not publish a credential when saving its manifest fails", async () => {
    await constraint();
    const wrap = (database: Database): Database => ({
      async query<T>(sql: string, params?: unknown[]) {
        if (sql.startsWith("INSERT INTO pcl_context_reads"))
          throw new Error("Synthetic publication failure");
        return database.query<T>(sql, params);
      },
      async transaction(fn) {
        return database.transaction((tx) => fn(wrap(tx)));
      },
    });
    await expect(
      new ContextService(wrap(db), { now: () => now }).prepare(reader(), {
        task: "准备",
        scope,
        budget: 16000,
      }),
    ).rejects.toThrow("Synthetic publication failure");
    expect(
      (
        await db.query("SELECT id FROM pcl_context_reads WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("audio intake, revision and withdrawal change the package, and removing unprocessed audio clears read metadata", async () => {
    await constraint();
    const before = await prepare();
    const audio = new AudioService(db, {
      async transcribe() {
        return {
          model: "synthetic",
          segments: [
            {
              text: "合成讨论材料。",
              startMs: 0,
              endMs: 1000,
              speakerLabel: null,
            },
          ],
        };
      },
      async understand() {
        return { events: [] };
      },
    });
    const job = await audio.ingest(owner, {
      scope,
      bytes: new Uint8Array([1]),
      filename: "synthetic.wav",
      occurredAt: now.toISOString(),
      idempotencyKey: randomUUID(),
    });
    expect(await context.validate(reader(), readRef(before))).toEqual({
      status: "stale",
    });
    const queued = await prepare();
    expect(queued.coverage).toBe("partial");
    await audio.remove(owner, job.id);
    await expect(
      context.validate(reader(), readRef(queued)),
    ).rejects.toMatchObject({ code: "context_not_found" });
    const next = await audio.ingest(owner, {
      scope,
      bytes: new Uint8Array([2]),
      filename: "synthetic.wav",
      occurredAt: now.toISOString(),
      idempotencyKey: randomUUID(),
    });
    await audio.process(owner, next.id);
    const processed = await prepare();
    await audio.reviseTranscript(owner, next.id, {
      baseRevision: 1,
      segments: [],
      idempotencyKey: randomUUID(),
    });
    expect(await context.validate(reader(), readRef(processed))).toEqual({
      status: "stale",
    });
    const withdrawn = await context.continue(reader(), readRef(processed));
    expect(
      withdrawn.status === "prepared" &&
        withdrawn.context.unknowns.some((m) => m.includes("撤回")),
    ).toBe(true);
  });
  it("keeps staged read records outside default and cascades account deletion", async () => {
    await constraint();
    const pack = await prepare();
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'staging')",
      [owner.ownerId],
    );
    await db.query(
      `INSERT INTO pcl_context_reads(owner_id,dataset_id,id,scope,token_hash,request,manifest,basis_hash,created_at,expires_at)
      SELECT owner_id,'staging',id,scope,token_hash,request,manifest,basis_hash,created_at,expires_at FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id='default' AND id=$2`,
      [owner.ownerId, pack.contextId],
    );
    await db.query(
      "DELETE FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id='default'",
      [owner.ownerId],
    );
    await expect(
      context.validate(reader(), readRef(pack)),
    ).rejects.toMatchObject({ code: "context_not_found" });
    await db.query("DELETE FROM users WHERE id=$1", [owner.ownerId]);
    expect(
      (
        await db.query("SELECT id FROM pcl_context_reads WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });
  it("rejects expanded client-owned fields and invalid bounded configuration", async () => {
    await expect(
      context.prepare(reader(), {
        task: "准备",
        scope,
        ownerId: "injected",
      } as never),
    ).rejects.toMatchObject({ code: "invalid_context" });
    expect(() => new ContextService(db, { window: 0 })).toThrow(
      "Invalid Context publication limits",
    );
    expect(() => new ContextService(db, { ttlMs: Infinity })).toThrow(
      "Invalid Context publication limits",
    );
  });
  it("does not publish or validate a current token after assembly crosses its time boundary", async () => {
    await constraint();
    const initial = now;
    const later = new Date(now.getTime() + 300000);
    let calls = 0;
    const crossing = new ContextService(db, {
      now: () => (calls++ === 0 ? initial : later),
    });
    await expect(
      crossing.prepare(reader(), { task: "准备", scope, budget: 16000 }),
    ).rejects.toMatchObject({ code: "context_expired_during_prepare" });
    expect(
      (
        await db.query("SELECT id FROM pcl_context_reads WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    const stable = await prepare();
    calls = 0;
    expect(await crossing.validate(reader(), readRef(stable))).toEqual({
      status: "expired",
    });
  });
  it("expires at the source-local day boundary for a date-only open item", async () => {
    now = new Date("2026-10-10T15:59:55Z");
    const source = await event("合成人物甲在 2026-10-10 交付原型。");
    const person = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "entity",
        entityType: "person",
        label: "合成人物甲",
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [source.ref],
      idempotencyKey: randomUUID(),
    });
    const time = interpretTime({
      expression: "2026-10-10",
      source: source.source,
      timezone: "+08:00",
      anchor: null,
    });
    await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "future_item",
        subject: "合成原型",
        value: "按来源本地日期准备",
        dueAt: null,
        status: "open",
        epistemicKind: "reported",
        confidence,
        terms: {
          project: null,
          responsible: {
            attribution: "self",
            entity: { ...ref(person), type: "member_ref" },
          },
          recipient: null,
          deliverable: "原型",
          completionCriterion: "可打开",
          occurrence: "round-date-only",
          strength: "plan",
          changeAuthority: "self",
          time,
        },
      },
      sourceRefs: [],
      derivedFrom: [source.ref, ref(person)],
      idempotencyKey: randomUUID(),
    });
    const pack = await prepare();
    expect(pack.expiresAt).toBe("2026-10-10T16:00:00.000Z");
    now = new Date(pack.expiresAt);
    expect(await context.validate(reader(), readRef(pack))).toEqual({
      status: "expired",
    });
  });
});
