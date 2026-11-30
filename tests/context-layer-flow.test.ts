import { describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import type { Actor } from "../src/shared/types";
import type { CaptureInput, MemoryWrite } from "../src/shared/context-layer";

const owner: Actor = {
  ownerId: "layer-flow-owner",
  scopes: ["all"],
  operations: ["read", "manage", "propose"],
};
const scope = "project:synthetic-starbridge";
const confidence = { band: "high" as const, reasons: ["合成的本人明确表达"] };
const now = () => new Date("2026-10-03T04:00:00.000Z");

async function seed(db: Database) {
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
    [owner.ownerId, "layer-flow@example.test"],
  );
}

function rejectJobInsert(db: Database): Database {
  return {
    async query(sql, params) {
      if (/INSERT\s+INTO\s+pcl_jobs/i.test(sql))
        throw new Error("Synthetic outbox write failure");
      return db.query(sql, params);
    },
    transaction(fn) {
      return db.transaction((tx) => fn(rejectJobInsert(tx)));
    },
  };
}

describe("stage A cross-module acceptance", () => {
  it("carries a correction through evidence, memory and a second read-only agent, then deletes its lineage", async () => {
    const db = await createTestDatabase();
    try {
      await seed(db);
      const memory = new MemoryService(db);
      const state = new StateService(db, { now });
      const agent: Actor = {
        ownerId: owner.ownerId,
        scopes: [scope],
        operations: ["read"],
        clientId: "synthetic-reader",
      };
      const first: CaptureInput = {
        streamId: "synthetic-meeting",
        sequence: 0,
        scope,
        text: "星桥原型由我负责，周五十八点前提交。",
        occurredAt: "2026-10-03T01:00:00.000Z",
        speaker: "user",
        sourceLocator: { startMs: 0, endMs: 4500 },
        idempotencyKey: "capture-initial",
      };
      const capture = await memory.ingestCapture(owner, first);
      const eventInput: MemoryWrite = {
        scope,
        payload: {
          kind: "event",
          title: "合成会议中的承诺",
          text: first.text,
          occurredAt: first.occurredAt,
          attribution: "user",
        },
        sourceRefs: [
          { captureId: capture.entityId, revision: 1, quote: first.text },
        ],
        derivedFrom: [],
        idempotencyKey: "event-initial",
      };
      const event = await memory.commitMemory(owner, eventInput);
      const promiseInput: MemoryWrite = {
        scope,
        payload: {
          kind: "future_item",
          subject: "星桥原型",
          value: "周五十八点前提交原型",
          dueAt: "2026-10-09T10:00:00.000Z",
          status: "open",
          epistemicKind: "reported",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: [{ objectId: event.entityId, revision: 1 }],
        idempotencyKey: "promise-initial",
      };
      const promise = await memory.commitMemory(owner, promiseInput);
      const before = await state.getContext(agent, {
        task: "准备星桥交付",
        scope,
        budget: 3000,
      });
      expect(before.content).toContain("周五");
      expect(before.memorySequence).toBe(before.stateBasedOnMemorySequence);

      const correction = {
        ...first,
        text: "更正：星桥原型由我负责，周一十八点前提交。",
      };
      await memory.ingestCapture(owner, {
        ...correction,
        captureId: capture.entityId,
        baseRevision: 1,
        idempotencyKey: "capture-correction",
      });
      const uncertain = await state.getContext(agent, {
        task: "准备星桥交付",
        scope,
        budget: 3000,
      });
      expect(uncertain.content).not.toContain("周五十八点前提交原型");
      expect(uncertain.coverage).toBe("partial");
      expect(
        (await memory.getMemory(owner, promise.entityId)).dependenciesValid,
      ).toBe(false);

      await memory.commitMemory(owner, {
        ...eventInput,
        objectId: event.entityId,
        baseRevision: 1,
        payload: {
          ...eventInput.payload,
          kind: "event",
          title: "合成会议纠正",
          text: correction.text,
          occurredAt: first.occurredAt,
          attribution: "user",
        },
        sourceRefs: [
          { captureId: capture.entityId, revision: 2, quote: correction.text },
        ],
        idempotencyKey: "event-correction",
      });
      await memory.commitMemory(owner, {
        ...promiseInput,
        objectId: promise.entityId,
        baseRevision: 1,
        payload: {
          ...promiseInput.payload,
          kind: "future_item",
          subject: "星桥原型",
          value: "周一十八点前提交原型",
          dueAt: "2026-10-12T10:00:00.000Z",
          status: "open",
          epistemicKind: "reported",
          confidence,
        },
        derivedFrom: [{ objectId: event.entityId, revision: 2 }],
        idempotencyKey: "promise-correction",
      });
      await expect(
        memory.commitMemory(owner, {
          ...promiseInput,
          objectId: promise.entityId,
          baseRevision: 1,
          idempotencyKey: "late-old-worker",
        }),
      ).rejects.toMatchObject({ status: 409 });
      const nextAgent = { ...agent, clientId: "synthetic-reader-b" };
      const after = await state.getContext(nextAgent, {
        task: "继续星桥交付",
        scope,
        budget: 3000,
      });
      expect(after.content).toContain("周一");
      expect(after.content).not.toContain("周五");
      expect(after.memorySequence).toBeGreaterThan(before.memorySequence);
      await expect(
        memory.commitMemory(agent, promiseInput),
      ).rejects.toMatchObject({ status: 403 });

      await memory.deleteCapture(owner, capture.entityId, "delete-meeting");
      const deleted = await state.getContext(nextAgent, {
        task: "继续星桥交付",
        scope,
        budget: 3000,
      });
      expect(deleted.content).not.toContain("周一十八点前提交原型");
      await expect(memory.ingestCapture(owner, first)).rejects.toMatchObject({
        status: 409,
      });
      await expect(
        memory.ingestCapture(owner, {
          ...first,
          idempotencyKey: "offline-reupload",
        }),
      ).rejects.toMatchObject({ status: 409 });
      const remaining = await db.query<{ snapshot: unknown }>(
        "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1",
        [owner.ownerId],
      );
      expect(JSON.stringify(remaining.rows)).not.toContain("星桥原型");
    } finally {
      await db.close?.();
    }
  });

  it("rolls back accepted input and its revision when the outbox cannot be persisted", async () => {
    const db = await createTestDatabase();
    try {
      await seed(db);
      const memory = new MemoryService(rejectJobInsert(db));
      await expect(
        memory.ingestCapture(owner, {
          streamId: "synthetic-rollback",
          sequence: 0,
          scope,
          text: "这个合成片段必须随 outbox 失败而回滚。",
          occurredAt: null,
          speaker: "unknown",
          idempotencyKey: "rollback-at-outbox",
        }),
      ).rejects.toThrow("Synthetic outbox write failure");
      for (const table of [
        "pcl_captures",
        "pcl_capture_versions",
        "pcl_commits",
        "pcl_jobs",
        "pcl_idempotency",
      ]) {
        const result = await db.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM ${table} WHERE owner_id=$1`,
          [owner.ownerId],
        );
        expect(result.rows[0].count).toBe(0);
      }
    } finally {
      await db.close?.();
    }
  });
});
