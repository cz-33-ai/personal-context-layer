import { createTestDatabase } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import type { Actor } from "../src/shared/types";

// Synthetic fixture only: an in-memory database, no .data, credentials or provider calls.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-context-demo",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const scope = "project:synthetic-starbridge";
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'context-demo@example.test','unused','合成演示用户')",
      [owner.ownerId],
    );
    const memory = new MemoryService(db);
    const state = new StateService(db, {
      now: () => new Date("2026-10-03T04:00:00.000Z"),
    });
    const text = "星桥原型由我负责，周五十八点前提交可打开的版本。";
    const captureInput = {
      streamId: "synthetic-audio-transcript",
      sequence: 0,
      scope,
      text,
      occurredAt: "2026-10-03T01:00:00.000Z",
      speaker: "user" as const,
      sourceLocator: { startMs: 1200, endMs: 6300 },
      idempotencyKey: "capture-one",
    };
    const capture = await memory.ingestCapture(owner, captureInput);
    const duplicate = await memory.ingestCapture(owner, {
      ...captureInput,
      idempotencyKey: "capture-retransmitted",
    });
    const event = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "合成会议中的用户表达",
        text,
        occurredAt: captureInput.occurredAt,
        attribution: "user",
      },
      sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
      derivedFrom: [],
      idempotencyKey: "event-one",
    });
    const commitment = await memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "future_item",
        subject: "星桥原型",
        value: "周五十八点前提交可打开的原型",
        dueAt: "2026-10-09T10:00:00.000Z",
        status: "open",
        epistemicKind: "reported",
        confidence: { band: "high", reasons: ["合成的明确表达，仍未独立核验"] },
      },
      sourceRefs: [],
      derivedFrom: [{ objectId: event.entityId, revision: 1 }],
      idempotencyKey: "commitment-one",
    });
    await state.processPending(owner.ownerId);
    const snapshot = await state.getState(owner, scope);
    const reader: Actor = {
      ownerId: owner.ownerId,
      scopes: [scope],
      operations: ["read"],
      clientId: "synthetic-agent",
    };
    const context = await state.getContext(reader, {
      task: "准备星桥原型交付",
      scope,
      budget: 2500,
    });
    await memory.deleteCapture(owner, capture.entityId, "delete-demo-source");
    const afterDeletion = await state.getContext(reader, {
      task: "继续准备星桥原型交付",
      scope,
      budget: 2500,
    });
    console.log(
      JSON.stringify(
        {
          mode: "synthetic_stage_a",
          database: "in_memory",
          providerCalls: 0,
          note: "Event 与承诺为显式结构化输入；本演示不代表语音识别或模型理解。",
          retransmission: {
            duplicate: duplicate.duplicate,
            sameReceipt: duplicate.sequence === capture.sequence,
          },
          acceptedCommit: commitment.sequence,
          state: snapshot,
          agentContext: context,
          afterDeletion,
        },
        null,
        2,
      ),
    );
  } finally {
    await db.close?.();
  }
}

main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Synthetic demo failed",
  );
  process.exitCode = 1;
});
