import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getDatabase } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { TextUnderstandingService } from "../src/server/context-layer/text";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { PortabilityService } from "../src/server/context-layer/portability";
import type { Actor } from "../src/shared/types";
import type {
  TextUnderstanding,
  TextInterpretationReceipt,
} from "../src/shared/text-understanding";
const original =
    "【专用合成验收】星桥原型由合成人物甲负责，计划2026-10-16提交。",
  scope = "project:synthetic-text-pg";
function candidate(value: string): TextUnderstanding {
  const evidence = { quote: value },
    field = (s: string) => ({ text: s, evidence });
  return {
    events: [
      {
        title: "合成讨论",
        summary: value,
        evidence: [evidence],
        observations: [
          {
            kind: "open_loop",
            subject: "合成星桥",
            value,
            evidence,
            future: {
              intent: "arrangement",
              evidence,
              project: field("星桥"),
              responsible: field(
                value.includes("合成人物乙") ? "合成人物乙" : "合成人物甲",
              ),
              recipient: null,
              deliverable: field("原型"),
              completionCriterion: null,
              deadline: field(
                value.includes("2026-10-19") ? "2026-10-19" : "2026-10-16",
              ),
              strength: { kind: "plan", evidence },
            },
          },
        ],
      },
    ],
  };
}
function guard() {
  const raw = process.env.DATABASE_URL;
  if (
    !raw ||
    process.env.PCL_SYNTHETIC_PG_ACK !== "dedicated_disposable_local_database"
  )
    throw Error("Dedicated synthetic PostgreSQL configuration required");
  const url = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/pcl_synthetic_activation" ||
    url.search
  )
    throw Error("Only the named dedicated local synthetic database is allowed");
}
function wait(child: ChildProcess, event: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => finish(Error("Synthetic participant timed out")),
      20000,
    );
    const onExit = () =>
      finish(Error("Synthetic participant exited before receipt"));
    const onMessage = (raw: unknown) => {
      if (!raw || typeof raw !== "object" || !("event" in raw)) return;
      const msg = raw as { event: string; result?: unknown };
      if (msg.event === "failed") finish(Error("Synthetic participant failed"));
      else if (msg.event === event) finish(undefined, msg.result);
    };
    function finish(error?: Error, result?: unknown) {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("exit", onExit);
      if (error) reject(error);
      else resolve(result);
    }
    child.on("message", onMessage);
    child.once("exit", onExit);
  });
}
async function childMain(ownerId: string, captureId: string) {
  const db = await getDatabase();
  try {
    const command = new Promise<void>((resolve) => {
      process.once("message", () => resolve());
    });
    process.send?.({ event: "ready" });
    await command;
    const owner: Actor = {
      ownerId,
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const result = await new TextUnderstandingService(db).apply(owner, {
      captureId,
      baseRevision: 1,
      writeEpoch: 1,
      model: "synthetic-fixture",
      understanding: candidate(original),
    });
    process.send?.({ event: "done", result });
  } finally {
    await db.close?.();
  }
}
async function main() {
  guard();
  if (process.argv[2] === "--child") {
    await childMain(process.argv[3], process.argv[4]);
    return;
  }
  const db = await getDatabase(),
    children: ChildProcess[] = [];
  try {
    const owner: Actor = {
      ownerId: `synthetic-text-pg-${randomUUID()}`,
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'unused','Synthetic')",
      [owner.ownerId, `${owner.ownerId}@example.test`],
    );
    const memory = new MemoryService(db),
      source = await memory.ingestCapture(owner, {
        scope,
        streamId: "synthetic-text-pg",
        sequence: 0,
        text: original,
        speaker: "unknown",
        occurredAt: null,
        idempotencyKey: "original",
      });
    for (let n = 0; n < 2; n++)
      children.push(
        fork(
          fileURLToPath(import.meta.url),
          ["--child", owner.ownerId, source.entityId],
          {
            execArgv: ["--import", "tsx"],
            stdio: ["ignore", "ignore", "ignore", "ipc"],
            env: { ...process.env, OPENAI_API_KEY: "" },
          },
        ),
      );
    await Promise.all(children.map((c) => wait(c, "ready")));
    const receipts = children.map((c) => wait(c, "done"));
    for (const c of children) c.send({ event: "apply" });
    const results = (await Promise.all(
      receipts,
    )) as TextInterpretationReceipt[];
    assert.equal(results.filter((r) => r.duplicate).length, 1);
    assert.deepEqual(results[0].memories, results[1].memories);
    const batches = await db.query(
      "SELECT capture_id FROM pcl_text_interpretations WHERE owner_id=$1",
      [owner.ownerId],
    );
    assert.equal(batches.rows.length, 1);
    assert.equal((await memory.listMemory(owner, scope)).length, 4);
    const context = new ContextService(db),
      agentA: Actor = {
        ownerId: owner.ownerId,
        scopes: [scope],
        operations: ["read"],
        clientId: "synthetic-reader-a",
      },
      agentB = { ...agentA, clientId: "synthetic-reader-b" };
    const published = await context.prepare(agentA, {
      scope,
      task: "继续合成原型",
      budget: 18000,
    });
    assert.equal(published.status, "prepared");
    if (published.status !== "prepared") throw Error("Missing context");
    const ref = {
      contextId: published.context.contextId,
      freshnessToken: published.context.freshnessToken,
    };
    const current = await memory.getCapture(owner, source.entityId),
      corrected = original
        .replace("合成人物甲", "合成人物乙")
        .replace("2026-10-16", "2026-10-19");
    await memory.ingestCapture(owner, {
      ...current.data,
      captureId: current.id,
      baseRevision: 1,
      text: corrected,
      idempotencyKey: "correct",
    });
    assert.equal((await context.validate(agentB, ref)).status, "stale");
    const pending = await new StateService(db).getContext(agentB, {
      scope,
      task: "继续",
      budget: 18000,
    });
    assert(!pending.content.includes("合成人物甲"));
    await new TextUnderstandingService(db).apply(owner, {
      captureId: current.id,
      baseRevision: 2,
      writeEpoch: 1,
      model: "synthetic-fixture",
      understanding: candidate(corrected),
    });
    const next = await context.continue(agentB, ref);
    assert.equal(next.status, "prepared");
    if (next.status !== "prepared") throw Error("Missing updated context");
    assert(next.context.content.includes("合成人物乙"));
    const portable = new PortabilityService(db),
      bundle = await portable.export(owner),
      restore = await portable.restore(owner, bundle);
    assert.equal(restore.status, "verified_isolated");
    assert.equal(restore.active, false);
    await memory.deleteCapture(owner, source.entityId, "delete");
    assert.equal(
      (await portable.inspect(owner, restore.runId)).status,
      "rejected",
    );
    assert.equal(
      (
        await db.query(
          "SELECT capture_id FROM pcl_text_interpretations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows.length,
      0,
    );
    console.log(
      JSON.stringify({
        status: "passed",
        database: "dedicated_local_postgresql",
        submitterProcesses: 2,
        acceptedBatches: 1,
        duplicateReceipt: true,
        oldContext: "stale",
        secondReaderContinued: true,
        archiveSchema: JSON.parse(
          new TextDecoder().decode(
            bundle.files.find((f) => f.path === "manifest.json")!.bytes,
          ),
        ).schema_version,
        isolatedRestore: true,
        deletionPropagated: true,
        externalProviderCalls: 0,
        publicTextProcessing: false,
        productionRolloutVerified: false,
      }),
    );
  } finally {
    for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
    await db.close?.();
  }
}
main().catch(() => {
  process.send?.({ event: "failed" });
  console.error(
    "Synthetic text PostgreSQL acceptance failed. Check dedicated local configuration.",
  );
  process.exitCode = 1;
});
