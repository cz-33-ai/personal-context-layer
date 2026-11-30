import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getDatabase } from "../src/server/database";
import {
  ensureAuthSchema,
  createSession,
  sessionCookie,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import {
  ContextService as LegacyContext,
  DomainError,
} from "../src/server/core";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { LegacyMigrationService } from "../src/server/context-layer/legacy-migration";
import { PortabilityService } from "../src/server/context-layer/portability";
import { PreparedActivationService } from "../src/server/context-layer/activation";
import { StateService } from "../src/server/context-layer/state";
import { NativeWorkspaceService } from "../src/server/context-layer/workspace";
import { processSourceJob } from "../src/server/worker";
import { handleApi } from "../src/server/http";
import type { Actor } from "../src/shared/types";
import type {
  PreparedActivationInput,
  ActivationReceipt,
} from "../src/shared/activation";

type Message = { event: string; result?: unknown };
const origin = "https://synthetic-activation.example.test";
const sourceText = "【专用合成验收】甲负责十六日交付。";
function assertDedicatedDatabase() {
  const raw = process.env.DATABASE_URL;
  if (
    !raw ||
    process.env.PCL_SYNTHETIC_PG_ACK !== "dedicated_disposable_local_database"
  )
    throw Error("Dedicated synthetic PostgreSQL configuration is required");
  const url = new URL(raw);
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/pcl_synthetic_activation"
  )
    throw Error("Only the named dedicated local synthetic database is allowed");
}
function command() {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      process.off("message", handler);
      reject(Error("Synthetic participant command timeout"));
    }, 20000);
    const handler = (raw: unknown) => {
      if (
        raw &&
        typeof raw === "object" &&
        "event" in raw &&
        raw.event === "command"
      ) {
        clearTimeout(timer);
        process.off("message", handler);
        resolve();
      }
    };
    process.on("message", handler);
  });
}
function send(event: string, result?: unknown) {
  process.send?.({ event, result });
}
class Participant {
  readonly process: ChildProcess;
  private messages: Message[] = [];
  private waiting?: {
    event: string;
    resolve: (m: Message) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  };
  constructor(mode: string, ownerId: string, payload: string) {
    this.process = fork(
      fileURLToPath(import.meta.url),
      [mode, ownerId, payload],
      {
        execArgv: ["--import", "tsx"],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { ...process.env, OPENAI_API_KEY: "", APP_URL: origin },
      },
    );
    this.process.on("message", (raw: unknown) => {
      if (
        !raw ||
        typeof raw !== "object" ||
        !("event" in raw) ||
        typeof raw.event !== "string"
      )
        return;
      const message = raw as Message;
      if (message.event === "failed" && this.waiting) {
        clearTimeout(this.waiting.timer);
        this.waiting.reject(Error("Synthetic participant failed"));
        this.waiting = undefined;
        return;
      }
      if (this.waiting?.event === message.event) {
        clearTimeout(this.waiting.timer);
        this.waiting.resolve(message);
        this.waiting = undefined;
      } else this.messages.push(message);
    });
    this.process.on("exit", (code) => {
      if (code && this.waiting) {
        clearTimeout(this.waiting.timer);
        this.waiting.reject(Error("Synthetic participant exited"));
        this.waiting = undefined;
      }
    });
  }
  wait(event: string): Promise<Message> {
    const index = this.messages.findIndex(
      (m) => m.event === event || m.event === "failed",
    );
    if (index >= 0) {
      const m = this.messages.splice(index, 1)[0];
      return m.event === "failed"
        ? Promise.reject(Error("Synthetic participant failed"))
        : Promise.resolve(m);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = undefined;
        reject(Error("Synthetic participant timeout"));
      }, 20000);
      this.waiting = { event, resolve, reject, timer };
    });
  }
  release() {
    this.process.send({ event: "command" });
  }
  close() {
    if (this.waiting) {
      clearTimeout(this.waiting.timer);
      this.waiting.reject(Error("Synthetic participant terminated"));
      this.waiting = undefined;
    }
    if (this.process.exitCode === null) this.process.kill("SIGTERM");
  }
}
async function participant(mode: string, ownerId: string, payload: string) {
  const db = await getDatabase();
  await ensureAuthSchema(db);
  await ensureOAuthSchema(db);
  const owner: Actor = {
    ownerId,
    scopes: ["all"],
    operations: ["read", "manage"],
  };
  try {
    if (mode === "late-worker") {
      process.env.OPENAI_API_KEY = "synthetic-never-transmitted";
      // The actual worker calls its Provider; this isolated process intercepts it before networking.
      globalThis.fetch = async () => {
        const release = command();
        send("provider_wait");
        await release;
        return Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                {
                  type: "output_text",
                  text: JSON.stringify({
                    candidates: [
                      {
                        kind: "commitment",
                        subject: "合成迟到候选",
                        value: "合成迟到结果不得进入新真源",
                        status: "open",
                        evidenceKind: "inference",
                        evidenceQuote: sourceText,
                        validFrom: null,
                        validUntil: null,
                      },
                    ],
                  }),
                },
              ],
            },
          ],
        });
      };
      const claimed = await processSourceJob(db, payload, ownerId);
      send("done", { claimed });
    } else if (mode === "late-http") {
      const cookie = sessionCookie(await createSession(db, ownerId)).split(
        ";",
      )[0];
      const release = command();
      send("ready");
      await release;
      const response = await handleApi(
        new Request(`${origin}/api/import`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: "合成迟到旧网页",
            content: "合成迟到写入不得进入新真源",
            scope: "work",
          }),
        }),
        "/import",
        db,
      );
      send("done", { status: response.status, body: await response.json() });
    } else if (mode === "activate") {
      const input = JSON.parse(payload) as PreparedActivationInput;
      const release = command();
      send("ready");
      await release;
      send(
        "done",
        await new PreparedActivationService(db).activate(owner, input),
      );
    } else throw Error("Unknown synthetic participant");
  } finally {
    await db.close?.();
    process.disconnect?.();
  }
}
async function main() {
  const db = await getDatabase();
  const children: Participant[] = [];
  try {
    await ensureAuthSchema(db);
    await ensureOAuthSchema(db);
    const owner: Actor = {
      ownerId: randomUUID(),
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'unused','Synthetic PostgreSQL activation proof')",
      [owner.ownerId, `${owner.ownerId}@example.test`],
    );
    const legacy = new LegacyContext(db);
    const imported = await legacy.importSource(owner, {
      title: "专用合成数据库讨论",
      content: sourceText,
      scope: "work",
    });
    await legacy.createItem(owner, {
      kind: "commitment",
      subject: "合成项目",
      value: sourceText,
      scope: "work",
      status: "open",
      sourceIds: [imported.source.id],
      evidenceQuote: sourceText,
    });
    const worker = new Participant(
      "late-worker",
      owner.ownerId,
      imported.job.id,
    );
    children.push(worker);
    await worker.wait("provider_wait");
    const http = new Participant("late-http", owner.ownerId, "");
    children.push(http);
    await http.wait("ready");
    const usageBefore = (
      await db.query(
        "SELECT extraction_used FROM context_usage WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows;
    assert.equal(usageBefore.length, 1);
    assert.equal(usageBefore[0].extraction_used, 1);
    const maintenance = await new MaintenanceService(db).enter(owner, {
      token: randomUUID(),
      epoch: 1,
    });
    const migration = new LegacyMigrationService(db);
    const preview = await migration.preview(owner, maintenance);
    const prepared = await migration.prepare(owner, {
      maintenance,
      snapshotToken: preview.snapshotToken,
    });
    const preparation = { runId: prepared.runId, maintenance };
    const portable = new PortabilityService(db);
    const bundle = await portable.exportPrepared(owner, preparation);
    const restored = await portable.restorePrepared(owner, bundle, preparation);
    const input: PreparedActivationInput = {
      preparationRunId: prepared.runId,
      restoreRunId: restored.runId,
      maintenance,
      acknowledgement: "unique_truth_forward_repair_only",
      idempotencyKey: randomUUID(),
    };
    const first = new Participant(
        "activate",
        owner.ownerId,
        JSON.stringify(input),
      ),
      second = new Participant(
        "activate",
        owner.ownerId,
        JSON.stringify(input),
      );
    children.push(first, second);
    await Promise.all([first.wait("ready"), second.wait("ready")]);
    first.release();
    second.release();
    const committed = await Promise.all([
      first.wait("done"),
      second.wait("done"),
    ]);
    const receipts = committed.map((m) => m.result as ActivationReceipt);
    assert.equal(receipts[0].activationId, receipts[1].activationId);
    assert.equal(receipts.filter((r) => !r.duplicate).length, 1);
    assert.equal(receipts[0].writeEpoch, 3);
    worker.release();
    http.release();
    const late = await Promise.all([worker.wait("done"), http.wait("done")]);
    assert.equal((late[0].result as { claimed: boolean }).claimed, true);
    assert.deepEqual(late[1].result, {
      status: 409,
      body: {
        error: "个人数据已迁移，请使用新的入口。",
        code: "legacy_route_retired",
      },
    });
    assert.equal(
      (
        await db.query(
          "SELECT 1 FROM pcl_dataset_admissions WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows.length,
      1,
    );
    assert.equal(
      (
        await db.query("SELECT 1 FROM context_sources WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows.length,
      0,
    );
    assert.equal(
      (
        await db.query("SELECT 1 FROM context_proposals WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows.length,
      0,
    );
    assert.deepEqual(
      (
        await db.query(
          "SELECT extraction_used FROM context_usage WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
      usageBefore,
    );
    const current = await new NativeWorkspaceService(db).snapshot(
      owner,
      "work",
    );
    assert.equal(current.writeEpoch, 3);
    assert(!JSON.stringify(current).includes("合成迟到结果不得进入新真源"));
    assert(await new StateService(db).processPending(owner.ownerId));
    console.log(
      JSON.stringify({
        status: "passed",
        database: "PostgreSQL",
        participants: 4,
        activationReceipts: 1,
        duplicateReceipt: true,
        oldHttp: "rejected",
        lateWorker: "no_business_write",
        usedInvocationUnitsRetained: 1,
        newStateWorker: "processed",
        externalProviderCalls: 0,
        publicActivationAvailable: false,
        productionRolloutVerified: false,
      }),
    );
  } finally {
    for (const child of children) child.close();
    await db.close?.();
  }
}
try {
  assertDedicatedDatabase();
  process.env.APP_URL = origin;
  const [mode, ownerId, payload] = process.argv.slice(2);
  if (mode) await participant(mode, ownerId, payload);
  else await main();
} catch (error) {
  if (process.send)
    send(
      "failed",
      error instanceof DomainError ? error.code : "synthetic_proof_failed",
    );
  else
    console.error(
      error instanceof DomainError
        ? error.code
        : "Synthetic PostgreSQL proof failed; check dedicated local configuration.",
    );
  process.exitCode = 1;
}
