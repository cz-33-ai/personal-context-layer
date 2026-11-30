import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import type { Actor } from "../src/shared/types";
import type {
  CaptureInput,
  MemoryPayload,
  MemoryWrite,
} from "../src/shared/context-layer";

let db: Database;
let memory: MemoryService;
let state: StateService;
let owner: Actor;
let clock: Date;
const confidence = {
  band: "medium" as const,
  reasons: ["合成测试中的待核验表达"],
};

beforeAll(async () => {
  db = await createTestDatabase();
  memory = new MemoryService(db);
  state = new StateService(db, { now: () => clock, maxEntries: 2 });
});
beforeEach(async () => {
  clock = new Date("2026-10-03T04:00:00.000Z");
  owner = {
    ownerId: randomUUID(),
    scopes: ["all"],
    operations: ["read", "manage"],
  };
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
    [owner.ownerId, `${owner.ownerId}@example.test`],
  );
});
afterAll(async () => {
  await db.close?.();
});

function captureInput(
  text = "这是合成的用户表达。",
  scope = "work",
  speaker: CaptureInput["speaker"] = "user",
): CaptureInput {
  return {
    streamId: randomUUID(),
    sequence: 0,
    scope,
    text,
    speaker,
    occurredAt: null,
    idempotencyKey: randomUUID(),
  };
}
async function event(
  text = "这是合成的用户表达。",
  scope = "work",
  speaker: CaptureInput["speaker"] = "user",
) {
  const input = captureInput(text, scope, speaker);
  const capture = await memory.ingestCapture(owner, input);
  const write: MemoryWrite = {
    scope,
    payload: {
      kind: "event",
      title: "合成表达",
      text,
      occurredAt: null,
      attribution: speaker,
    },
    sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  };
  const result = await memory.commitMemory(owner, write);
  return { input, capture, write, result };
}
async function derived(
  payload: MemoryPayload,
  root: Awaited<ReturnType<typeof event>>,
) {
  const write: MemoryWrite = {
    scope: root.input.scope,
    payload,
    sourceRefs: [],
    derivedFrom: [{ objectId: root.result.entityId, revision: 1 }],
    idempotencyKey: randomUUID(),
  };
  return { write, result: await memory.commitMemory(owner, write) };
}
function assertion(
  subject: string,
  value: string,
  facet: "project_phase" | "constraint" | "fact" = "constraint",
): MemoryPayload {
  return {
    kind: "assertion",
    subject,
    facet,
    value,
    validFrom: null,
    validUntil: null,
    epistemicKind: "inferred",
    confidence,
  };
}
function future(): MemoryPayload {
  return {
    kind: "future_item",
    subject: "合成交付",
    value: "提交可打开版本",
    dueAt: "2026-10-02T10:00:00.000Z",
    status: "open",
    epistemicKind: "reported",
    confidence,
  };
}

describe("stage A memory contracts", () => {
  it("keeps late stream chunks at their original time and accepts only one edit of the same base revision", async () => {
    const input = captureInput("先到达的后半段。");
    const later = await memory.ingestCapture(owner, {
      ...input,
      sequence: 2,
      occurredAt: "2026-10-03T02:00:00.000Z",
    });
    const earlier = await memory.ingestCapture(owner, {
      ...input,
      sequence: 0,
      text: "后来补传的前半段。",
      occurredAt: "2026-10-03T01:00:00.000Z",
      idempotencyKey: "late-chunk",
    });
    expect(
      (await memory.getCapture(owner, earlier.entityId)).data.occurredAt,
    ).toBe("2026-10-03T01:00:00.000Z");
    expect((await memory.getCapture(owner, later.entityId)).data.sequence).toBe(
      2,
    );
    const edits = await Promise.allSettled(
      ["修正甲", "修正乙"].map((text, index) =>
        memory.ingestCapture(owner, {
          ...input,
          captureId: earlier.entityId,
          baseRevision: 1,
          sequence: 0,
          occurredAt: "2026-10-03T01:00:00.000Z",
          text,
          idempotencyKey: `concurrent-edit-${index}`,
        }),
      ),
    );
    expect(edits.filter((edit) => edit.status === "fulfilled")).toHaveLength(1);
    expect(edits.filter((edit) => edit.status === "rejected")).toHaveLength(1);
    expect((await memory.getCapture(owner, earlier.entityId)).revision).toBe(2);
  });

  it("deduplicates stream retransmissions and no-op revisions while reserving every idempotency alias", async () => {
    const input = captureInput();
    const first = await memory.ingestCapture(owner, input);
    const alias = { ...input, idempotencyKey: "different-key" };
    expect(await memory.ingestCapture(owner, alias)).toEqual({
      ...first,
      duplicate: true,
    });
    await expect(
      memory.ingestCapture(owner, { ...alias, text: "不同的合成载荷" }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(
      await memory.ingestCapture(owner, {
        ...input,
        captureId: first.entityId,
        baseRevision: 1,
        idempotencyKey: "no-op-revision",
      }),
    ).toEqual({ ...first, duplicate: true });
    const commits = await db.query(
      "SELECT sequence FROM pcl_commits WHERE owner_id=$1",
      [owner.ownerId],
    );
    expect(commits.rows).toHaveLength(1);
    const keys = await db.query(
      "SELECT key FROM pcl_idempotency WHERE owner_id=$1",
      [owner.ownerId],
    );
    expect(keys.rows).toHaveLength(3);
  });

  it("isolates accounts, scopes, and read/propose clients at every entry", async () => {
    const root = await event("只属于工作范围的合成片段。");
    const otherId = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Other')",
      [otherId, `${otherId}@example.test`],
    );
    const other = { ...owner, ownerId: otherId };
    await expect(
      memory.getCapture(other, root.capture.entityId),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      memory.getMemory(other, root.result.entityId),
    ).rejects.toMatchObject({ status: 404 });
    expect(await memory.listMemory(other)).toEqual([]);
    const personal = { ...owner, scopes: ["personal"] };
    await expect(
      memory.getMemory(personal, root.result.entityId),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      state.getContext(personal, { task: "读工作", scope: "work" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(await memory.listMemory(personal)).toEqual([]);
    const client = {
      ...owner,
      clientId: "agent",
      operations: ["read", "propose", "manage"],
    };
    await expect(memory.commitMemory(client, root.write)).rejects.toMatchObject(
      { status: 403 },
    );
    await expect(
      memory.deleteCapture(client, root.capture.entityId, "client-delete"),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      memory.commitMemory(owner, {
        ...root.write,
        scope: "personal",
        idempotencyKey: "cross-scope-event",
      }),
    ).rejects.toMatchObject({ code: "scope_mismatch" });
  });

  it("does not promote unknown speakers or nonexistent quotes into user evidence", async () => {
    const root = await event("我可能会提交。", "work", "unknown");
    await expect(
      memory.commitMemory(owner, {
        ...root.write,
        payload: {
          kind: "event",
          title: "伪归因",
          text: "我会提交",
          occurredAt: null,
          attribution: "user",
        },
        idempotencyKey: "wrong-speaker",
      }),
    ).rejects.toMatchObject({ code: "invalid_attribution" });
    await expect(
      memory.commitMemory(owner, {
        ...root.write,
        sourceRefs: [
          {
            captureId: root.capture.entityId,
            revision: 1,
            quote: "肯定不存在于来源的原句",
          },
        ],
        idempotencyKey: "wrong-quote",
      }),
    ).rejects.toMatchObject({ code: "quote_mismatch" });
    await expect(
      memory.commitMemory(owner, {
        ...root.write,
        ownerId: "injected",
        idempotencyKey: "unknown-field",
      } as MemoryWrite),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("rejects dependency cycles and stale source versions without creating commits", async () => {
    const root = await event();
    const a = await derived(
      assertion("项目", "准备阶段", "project_phase"),
      root,
    );
    const bWrite = {
      ...a.write,
      payload: assertion("限制", "需先确认"),
      derivedFrom: [{ objectId: a.result.entityId, revision: 1 }],
      idempotencyKey: randomUUID(),
    };
    const b = await memory.commitMemory(owner, bWrite);
    await expect(
      memory.commitMemory(owner, {
        ...a.write,
        objectId: a.result.entityId,
        baseRevision: 1,
        derivedFrom: [{ objectId: b.entityId, revision: 1 }],
        idempotencyKey: "cycle",
      }),
    ).rejects.toMatchObject({ status: 409 });
    await memory.ingestCapture(owner, {
      ...root.input,
      captureId: root.capture.entityId,
      baseRevision: 1,
      text: "实质修正后的用户表达。",
      idempotencyKey: "source-revised",
    });
    await expect(
      memory.commitMemory(owner, { ...a.write, idempotencyKey: "old-worker" }),
    ).rejects.toMatchObject({ code: "stale_dependency" });
    expect((await memory.getMemory(owner, b.entityId)).dependenciesValid).toBe(
      false,
    );
  });

  it("requires a new user result source to close an open item, not a copied promise or another speaker", async () => {
    const root = await event("我计划提交原型。");
    const open = await derived(future(), root);
    const donePayload = {
      ...future(),
      kind: "future_item",
      subject: "合成交付",
      value: "提交可打开版本",
      dueAt: null,
      status: "done",
      epistemicKind: "reported",
      confidence,
    } as const;
    await expect(
      memory.commitMemory(owner, {
        ...open.write,
        payload: donePayload,
        idempotencyKey: "born-done",
      }),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    const copy = await memory.commitMemory(owner, {
      ...root.write,
      idempotencyKey: "copied-old-event",
    });
    await expect(
      memory.commitMemory(owner, {
        ...open.write,
        objectId: open.result.entityId,
        baseRevision: 1,
        payload: donePayload,
        derivedFrom: [{ objectId: copy.entityId, revision: 1 }],
        idempotencyKey: "copied-proof",
      }),
    ).rejects.toMatchObject({ code: "missing_resolution_evidence" });
    const agentReport = await event("原型已经提交。", "work", "other");
    await expect(
      memory.commitMemory(owner, {
        ...open.write,
        objectId: open.result.entityId,
        baseRevision: 1,
        payload: donePayload,
        derivedFrom: [{ objectId: agentReport.result.entityId, revision: 1 }],
        idempotencyKey: "agent-says-done",
      }),
    ).rejects.toMatchObject({ code: "missing_resolution_evidence" });
    const userReport = await event("我确认已在约定位置提交原型。");
    await memory.commitMemory(owner, {
      ...open.write,
      objectId: open.result.entityId,
      baseRevision: 1,
      payload: donePayload,
      derivedFrom: [{ objectId: userReport.result.entityId, revision: 1 }],
      idempotencyKey: "user-reports-done",
    });
    expect((await state.getState(owner, "work")).entries).toEqual([]);
  });
});

describe("stage A automatic state and context", () => {
  it("propagates unknown speaker attribution into state confidence and the context gap", async () => {
    const root = await event("我可能会提交。", "work", "unknown");
    await derived(future(), root);
    const snapshot = await state.getState(owner, "work");
    expect(snapshot.entries[0].confidence.band).toBe("low");
    expect(snapshot.entries[0].confirmation).toBe("unconfirmed");
    const pack = await state.getContext(owner, {
      task: "检查待办",
      scope: "work",
      budget: 4000,
    });
    expect(pack.coverage).toBe("partial");
    expect(pack.unknowns.join(" ")).toContain("说话人尚未确定");
    expect(pack.content).toContain('"band":"low"');
  });

  it("expires assertions at read time without closing an overdue commitment", async () => {
    const root = await event();
    await derived(
      {
        kind: "assertion",
        subject: "临时约束",
        facet: "constraint",
        value: "中午前只能用语音",
        validFrom: null,
        validUntil: "2026-10-03T05:00:00.000Z",
        epistemicKind: "inferred",
        confidence,
      },
      root,
    );
    await derived(future(), root);
    const before = await state.getState(owner, "work");
    expect(before.entries).toHaveLength(2);
    expect(
      before.entries.find((entry) => entry.key === "open_loops"),
    ).toMatchObject({ overdue: true, confirmation: "unconfirmed" });
    clock = new Date("2026-10-03T06:00:00.000Z");
    const after = await state.getState(owner, "work");
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0].key).toBe("open_loops");
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.memorySequence).toBe(before.memorySequence);
    expect(after.unknowns.join(" ")).toContain("到期");
  });

  it("preserves conflicting assertions as unknown rather than taking the newest value", async () => {
    const root = await event();
    await derived(assertion("星桥", "原型阶段", "project_phase"), root);
    await derived(assertion("星桥", "量产阶段", "project_phase"), root);
    const projected = await state.getState(owner, "work");
    expect(projected.entries).toEqual([]);
    expect(projected.unknowns.join(" ")).toContain("冲突");
    const pack = await state.getContext(owner, {
      task: "继续星桥",
      scope: "work",
      budget: 4000,
    });
    expect(pack.coverage).toBe("partial");
    expect(pack.content).not.toContain("量产阶段");
    expect(pack.content).not.toContain("原型阶段");
  });

  it("keeps every task-scope constraint despite a smaller state display, and accounts for the whole pack budget", async () => {
    const root = await event();
    for (let index = 0; index < 5; index++)
      await derived(
        assertion(`必要条件${index}`, `必须保留的限制${index}`),
        root,
      );
    const projected = await state.getState(owner, "work");
    expect(projected.entries).toHaveLength(2);
    expect(projected.omittedCount).toBe(3);
    const enough = await state.getContext(owner, {
      task: "按条件执行",
      scope: "work",
      budget: 8000,
    });
    for (let index = 0; index < 5; index++)
      expect(enough.content).toContain(`必须保留的限制${index}`);
    expect(enough.approximateTokens).toBe(
      Array.from(JSON.stringify(enough)).length,
    );
    expect(enough.approximateTokens).toBeLessThanOrEqual(8000);
    const limited = await state.getContext(owner, {
      task: "按条件执行",
      scope: "work",
      budget: 700,
    });
    expect(limited.coverage).toBe("insufficient_budget");
    expect(limited.selectedRefs).toEqual([]);
  });

  it("allows several independent constraints on the same subject instead of inventing a conflict", async () => {
    const root = await event();
    await derived(assertion("星桥", "预算不可超过约定上限"), root);
    await derived(assertion("星桥", "交付必须包含可打开版本"), root);
    const pack = await state.getContext(owner, {
      task: "准备星桥交付",
      scope: "work",
      budget: 5000,
    });
    expect(pack.content).toContain("预算不可超过约定上限");
    expect(pack.content).toContain("交付必须包含可打开版本");
    expect(pack.unknowns.join(" ")).not.toContain("冲突");
  });

  it("consumes pending jobs atomically and does not increment state revision merely for another read", async () => {
    const root = await event();
    await derived(assertion("项目", "准备阶段", "project_phase"), root);
    expect(await state.processPending(owner.ownerId)).toBe(true);
    expect(await state.processPending(owner.ownerId)).toBe(false);
    const before = await state.getState(owner, "work");
    clock = new Date("2026-10-03T04:10:00.000Z");
    const after = await state.getState(owner, "work");
    expect(after.revision).toBe(before.revision);
    expect(after.assessedAt).not.toBe(before.assessedAt);
    expect(
      (
        await db.query(
          "SELECT sequence FROM pcl_jobs WHERE owner_id=$1 AND status='queued'",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([]);
  });

  it("marks absent evidence as a gap and preserves no source body after deletion", async () => {
    expect(
      (await state.getContext(owner, { task: "检查义务", scope: "work" }))
        .coverage,
    ).toBe("partial");
    const root = await event("合成的待删除敏感片段。");
    await derived(
      assertion("项目", "合成的待删除敏感片段。", "project_phase"),
      root,
    );
    await state.getState(owner, "work");
    await memory.deleteCapture(owner, root.capture.entityId, "delete-root");
    const pack = await state.getContext(owner, {
      task: "检查义务",
      scope: "work",
    });
    expect(JSON.stringify(pack)).not.toContain(root.input.text);
    expect(pack.coverage).toBe("partial");
    for (const table of [
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_objects",
      "pcl_object_versions",
      "pcl_state",
    ])
      expect(
        JSON.stringify(
          (
            await db.query(`SELECT * FROM ${table} WHERE owner_id=$1`, [
              owner.ownerId,
            ])
          ).rows,
        ),
      ).not.toContain(root.input.text);
  });
});
