import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getDatabase } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { TextWorker } from "../src/server/context-layer/text-worker";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { PortabilityService } from "../src/server/context-layer/portability";
import type { Actor } from "../src/shared/types";
import type { TextUnderstanding } from "../src/shared/text-understanding";
const original = "【专用合成验收】原型由合成人物甲负责，计划2026-10-16提交。";
const scope = "project:synthetic-text-worker-pg";
function candidate(value: string): TextUnderstanding {
  const evidence = { quote: value },
    field = (text: string) => ({ text, evidence });
  return {
    events: [
      {
        title: "合成讨论",
        summary: value,
        evidence: [evidence],
        observations: [
          {
            kind: "open_loop",
            subject: "合成原型",
            value,
            evidence,
            future: {
              intent: "arrangement",
              evidence,
              project: null,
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
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) ||
    u.pathname !== "/pcl_synthetic_activation" ||
    u.search
  )
    throw Error("Only the named dedicated local synthetic database is allowed");
}
function wait(child: ChildProcess, event: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => finish(Error("Synthetic participant timed out")),
      20000,
    );
    const message = (raw: unknown) => {
      if (!raw || typeof raw !== "object" || !("event" in raw)) return;
      const m = raw as { event: string; result?: unknown };
      if (m.event === "failed") finish(Error("Synthetic participant failed"));
      else if (m.event === event) finish(undefined, m.result);
    };
    const exited = () =>
      finish(Error("Synthetic participant exited before receipt"));
    function finish(error?: Error, result?: unknown) {
      clearTimeout(timer);
      child.off("message", message);
      child.off("exit", exited);
      if (error) reject(error);
      else resolve(result);
    }
    child.on("message", message);
    child.once("exit", exited);
  });
}
async function childMain() {
  const db = await getDatabase();
  try {
    const command = new Promise<void>((r) =>
      process.once("message", () => r()),
    );
    process.send?.({ event: "ready" });
    await command;
    const w = new TextWorker(
      db,
      {
        understandingModel: "synthetic-text-worker-pg",
        async understand(input) {
          const release = new Promise<void>((r) =>
            process.once("message", () => r()),
          );
          process.send?.({ event: "entered" });
          await release;
          return candidate(input.text);
        },
      },
      { maxConcurrent: 1 },
    );
    const processed = await w.processNext();
    process.send?.({ event: "done", result: { processed } });
  } finally {
    await db.close?.();
  }
}
async function main() {
  guard();
  if (process.argv[2] === "--child") {
    await childMain();
    return;
  }
  const db = await getDatabase(),
    children: ChildProcess[] = [];
  try {
    const owner: Actor = {
      ownerId: `synthetic-text-worker-pg-${randomUUID()}`,
      scopes: ["all"],
      operations: ["manage", "read"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'unused','Synthetic')",
      [owner.ownerId, `${owner.ownerId}@example.test`],
    );
    // Explicit synthetic route fixture. This is not a formal product activation.
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [owner.ownerId],
    );
    const memory = new MemoryService(db),
      c = await memory.ingestCapture(owner, {
        streamId: "synthetic-worker",
        sequence: 0,
        scope,
        text: original,
        occurredAt: null,
        speaker: "unknown",
        idempotencyKey: "original",
      });
    for (let n = 0; n < 2; n++)
      children.push(
        fork(fileURLToPath(import.meta.url), ["--child"], {
          execArgv: ["--import", "tsx"],
          stdio: ["ignore", "ignore", "ignore", "ipc"],
          env: { ...process.env, OPENAI_API_KEY: "" },
        }),
      );
    await Promise.all(children.map((c) => wait(c, "ready")));
    let enteredChild: ChildProcess | undefined;
    const entered = new Promise<void>((resolve, reject) => {
      const handlers = new Map<ChildProcess, (raw: unknown) => void>();
      const cleanup = () => {
        for (const [child, handler] of handlers) child.off("message", handler);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(Error("No synthetic invocation admitted"));
      }, 20000);
      for (const child of children) {
        const handler = (raw: unknown) => {
          if (
            raw &&
            typeof raw === "object" &&
            "event" in raw &&
            (raw as { event: string }).event === "entered"
          ) {
            enteredChild = child;
            clearTimeout(timer);
            cleanup();
            resolve();
          }
        };
        handlers.set(child, handler);
        child.on("message", handler);
      }
    });
    const done = children.map((c) => wait(c, "done"));
    for (const child of children) child.send({ event: "apply" });
    await entered;
    const first = (await Promise.race(done)) as { processed: boolean };
    assert.equal(first.processed, false);
    assert.equal(
      (
        await db.query(
          "SELECT id FROM pcl_text_invocations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows.length,
      1,
    );
    enteredChild!.send({ event: "release" });
    const outcomes = (await Promise.all(done)) as { processed: boolean }[];
    assert.equal(outcomes.filter((x) => x.processed).length, 1);
    assert.equal(
      (
        await db.query(
          "SELECT capture_id FROM pcl_text_interpretations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows.length,
      1,
    );
    const actorA: Actor = {
        ownerId: owner.ownerId,
        scopes: [scope],
        operations: ["read"],
        clientId: "synthetic-reader-a",
      },
      actorB = { ...actorA, clientId: "synthetic-reader-b" };
    const context = new ContextService(db),
      published = await context.prepare(actorA, {
        scope,
        task: "继续合成原型",
        budget: 18000,
      });
    assert.equal(published.status, "prepared");
    if (published.status !== "prepared")
      throw Error("Missing synthetic context");
    const ref = {
      contextId: published.context.contextId,
      freshnessToken: published.context.freshnessToken,
    };
    const source = await memory.getCapture(owner, c.entityId),
      corrected = original
        .replace("合成人物甲", "合成人物乙")
        .replace("2026-10-16", "2026-10-19");
    await memory.ingestCapture(owner, {
      ...source.data,
      captureId: source.id,
      baseRevision: 1,
      text: corrected,
      idempotencyKey: "correct",
    });
    assert.equal((await context.validate(actorB, ref)).status, "stale");
    assert(
      !(
        await new StateService(db).getContext(actorB, {
          scope,
          task: "继续",
          budget: 18000,
        })
      ).content.includes("合成人物甲"),
    );
    const worker = new TextWorker(
      db,
      {
        understandingModel: "synthetic-text-worker-pg",
        async understand(input) {
          return candidate(input.text);
        },
      },
      { maxConcurrent: 1 },
    );
    await worker.processNext();
    const continued = await context.continue(actorB, ref);
    assert.equal(continued.status, "prepared");
    if (continued.status !== "prepared") throw Error("Missing updated context");
    assert(continued.context.content.includes("合成人物乙"));
    const portability = new PortabilityService(db),
      bundle = await portability.export(owner),
      r = await portability.restore(owner, bundle);
    assert.equal(r.status, "verified_isolated");
    assert.equal(r.active, false);
    const ledgerBefore = (
      await db.query("SELECT id FROM pcl_text_invocations WHERE owner_id=$1", [
        owner.ownerId,
      ])
    ).rows.length;
    await memory.deleteCapture(owner, c.entityId, "delete");
    assert.equal(
      (await portability.inspect(owner, r.runId)).status,
      "rejected",
    );
    assert.equal(
      (
        await db.query(
          "SELECT capture_id FROM pcl_text_work WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows.length,
      0,
    );
    assert.equal(
      (
        await db.query(
          "SELECT id FROM pcl_text_invocations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows.length,
      ledgerBefore,
    );
    console.log(
      JSON.stringify(
        {
          status: "passed",
          database: "dedicated_local_postgresql",
          workerProcesses: 2,
          admittedCallsAtRace: 1,
          acceptedBatchesAtRace: 1,
          oldContext: "stale",
          secondReaderContinued: true,
          archiveSchema: JSON.parse(
            new TextDecoder().decode(
              bundle.files.find((f) => f.path === "manifest.json")!.bytes,
            ),
          ).schema_version,
          isolatedRestore: true,
          deletedQueueNotReplayed: true,
          invocationQuotaRetained: true,
          externalProviderCalls: 0,
          syntheticRouteFixture: true,
          publicTextProcessing: false,
          productionRolloutVerified: false,
        },
        null,
        2,
      ),
    );
  } finally {
    for (const c of children) if (c.connected) c.kill("SIGTERM");
    await db.close?.();
  }
}
main().catch(() => {
  if (process.send) process.send({ event: "failed" });
  else
    console.error(
      "Synthetic text worker PostgreSQL verification failed; check dedicated local configuration.",
    );
  process.exitCode = 1;
});
