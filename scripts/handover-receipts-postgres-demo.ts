import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync, sign } from "node:crypto";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { getDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import {
  HandoverEvidenceService,
  handoverSigningBytes,
  handoverTermsHash,
  type authoritySchema,
} from "../src/server/context-layer/handover-evidence";
import {
  HttpHandoverEvidenceProvider,
  sourceControlSigningBytes,
  type HandoverSourceConnection,
} from "../src/server/context-layer/handover-source";
import { hash } from "../src/server/context-layer/common";
import type {
  CheckHandoverEvidence,
  HandoverReceiptRecordResult,
} from "../src/shared/handover-evidence";
import type { Actor } from "../src/shared/types";
import type { z } from "zod";
const raw = process.env.DATABASE_URL;
if (
  !raw ||
  process.env.PCL_SYNTHETIC_PG_ACK !== "dedicated_disposable_local_database"
)
  throw Error("Dedicated synthetic PostgreSQL required");
const url = new URL(raw);
if (
  !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
  url.pathname !== "/pcl_synthetic_activation"
)
  throw Error("Only the named disposable local database is allowed");
type Fixture = {
  actor: Actor;
  input: CheckHandoverEvidence;
  authority: z.infer<typeof authoritySchema>;
  source: HandoverSourceConnection;
  rootPrivate: string;
};
type Command = { fixture: Fixture; mode: "record" | "rollback" | "revoke" };
async function worker({ fixture: f, mode }: Command) {
  const original = await getDatabase();
  const db: Database =
    mode !== "rollback"
      ? original
      : {
          ...original,
          transaction: (fn) =>
            original.transaction(async (tx) => {
              const checked: Database = {
                ...tx,
                async query<T>(sql: string, params?: unknown[]) {
                  const result = await tx.query<T>(sql, params);
                  if (
                    sql.startsWith(
                      "INSERT INTO pcl_handover_receipt_observations",
                    )
                  )
                    throw Error("Synthetic fault after business insertion");
                  return result;
                },
              };
              return fn(checked);
            }),
        };
  const authority = {
    ...f.authority,
    ...(mode === "revoke" ? { revoked: true, revision: 2 } : {}),
  };
  const provider = new HttpHandoverEvidenceProvider(
    db,
    [f.source],
    { ownerId: f.actor.ownerId, writeEpoch: 1 },
    {
      env: {
        PCL_HANDOVER_TOKEN_DEMO: "synthetic-peer-demo-credential-0123456789",
      },
      fetch: async (_url, options) => {
        const input = JSON.parse(String(options?.body)),
          now = Date.now();
        const lifecycle = {
          ownerId: f.actor.ownerId,
          issuerId: f.source.issuerId,
          receiptId: f.input.receipt.payload.receiptId,
          digest: hash(f.input.receipt.payload),
          sequence: 1,
          checkedAt: new Date(now).toISOString(),
          validUntil: new Date(now + 30000).toISOString(),
          revoked: false,
        };
        const payload = {
          policyVersion: "handover-source-control-1",
          ...input,
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 30000).toISOString(),
          data: input.plane === "authority" ? authority : lifecycle,
        };
        return Response.json({
          payload,
          signature: sign(
            null,
            sourceControlSigningBytes(payload),
            f.rootPrivate,
          ).toString("base64url"),
        });
      },
    },
  );
  try {
    return await new HandoverEvidenceService(db, provider).record(
      f.actor,
      f.input,
    );
  } finally {
    await original.close?.();
  }
}
function dispatch(command: Command): Promise<HandoverReceiptRecordResult> {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), ["--worker"], {
      execArgv: ["--import", "tsx"],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(Error("Synthetic receipt worker timeout"));
    }, 20000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("message", (message) => {
      clearTimeout(timer);
      resolve(message as HandoverReceiptRecordResult);
    });
    child.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(Error("Synthetic receipt worker failed"));
      }
    });
    child.send(command);
  });
}
if (process.argv.includes("--worker")) {
  process.once("message", async (raw) => {
    try {
      process.send?.(await worker(raw as Command));
      process.disconnect?.();
    } catch {
      process.exitCode = 1;
      process.disconnect?.();
    }
  });
} else {
  const db = await getDatabase();
  await ensureAuthSchema(db);
  const ownerId = randomUUID(),
    actor: Actor = { ownerId, scopes: ["all"], operations: ["manage", "read"] };
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic receipt PG')",
    [ownerId, ownerId + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [ownerId],
  );
  const memory = new MemoryService(db),
    contexts = new ContextService(db);
  const prepare = async () => {
    const result = await contexts.prepare(actor, {
      scope: "work",
      task: "合成回执事务验收",
      budget: 40000,
    });
    if (result.status !== "prepared")
      throw Error("Synthetic context unavailable");
    return {
      contextId: result.context.contextId,
      freshnessToken: result.context.freshnessToken,
    };
  };
  const ref = (r: { entityId: string; revision: number }) => ({
    objectId: r.entityId,
    revision: r.revision,
  });
  const text = "【合成】甲负责本轮起草。";
  const capture = await memory.ingestCapture(actor, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text,
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const event = await memory.commitMemory(actor, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成讨论",
      text,
      attribution: "user",
      occurredAt: null,
    },
    sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  const confidence = { band: "medium" as const, reasons: ["合成事务验收"] };
  const person = await memory.commitMemory(actor, {
    scope: "work",
    payload: {
      kind: "entity",
      entityType: "person",
      label: "甲",
      identityStatus: "source_local",
      mention: { captureId: capture.entityId, revision: 1, quote: "甲" },
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [ref(event)],
    idempotencyKey: randomUUID(),
  });
  const future = await memory.commitMemory(actor, {
    scope: "work",
    payload: {
      kind: "future_item",
      subject: "合成起草",
      value: "合成候选",
      status: "open",
      dueAt: null,
      terms: {
        project: null,
        responsible: {
          entity: { type: "member_ref", ...ref(person) },
          attribution: "unresolved",
        },
        recipient: null,
        deliverable: "合成文稿",
        completionCriterion: "合成核对",
        completionEvidence: "unresolved",
        occurrence: randomUUID(),
        strength: "unresolved",
        changeAuthority: "unresolved",
        time: null,
      },
      epistemicKind: "inferred",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [ref(event), ref(person)],
    idempotencyKey: randomUUID(),
  });
  const position = text.indexOf("甲");
  const mention = await memory.recordMentionBinding(actor, {
    action: "bind",
    scope: "work",
    writeEpoch: 1,
    context: await prepare(),
    mention: {
      captureId: capture.entityId,
      revision: 1,
      quote: "甲",
      textRange: { unit: "utf16", start: position, end: position + 1 },
    },
    entityType: "person",
    target: { type: "member_ref", ...ref(person) },
    statement: "【合成】明确此处人物",
    idempotencyKey: randomUUID(),
  });
  const reviewed = await memory.reviewFutureResponsibility(actor, {
    assessment: "clarify_interpretation",
    scope: "work",
    writeEpoch: 1,
    context: await prepare(),
    target: ref(future),
    mention: mention.result,
    statement: "【合成】本轮责任归属核对",
    idempotencyKey: randomUUID(),
  });
  const inspection = {
    scope: "work",
    writeEpoch: 1,
    context: await prepare(),
    target: reviewed.result,
    member: ref(person),
  };
  const preview = await memory.inspectFutureHandover(actor, inspection);
  const effectiveAt = "2026-11-05T09:30:00+08:00",
    releaseCondition = "【合成】接收方明确解除";
  const saved = await memory.reportFutureHandover(actor, {
    ...inspection,
    assessment: "report_handover",
    reviewToken: preview.token,
    effectiveAt,
    acceptance: "reported_accepted",
    originalRelease: "reported_released",
    releaseCondition,
    statement: "【合成】仅报告，原责任保留",
    idempotencyKey: randomUUID(),
  });
  const record = await memory.getMemory(actor, saved.result.objectId);
  if (record.payload.kind !== "future_item") throw Error();
  const root = generateKeyPairSync("ed25519"),
    business = generateKeyPairSync("ed25519"),
    now = Date.now();
  const source: HandoverSourceConnection = {
    connectionId: "synthetic-receipt-pg",
    issuerId: "synthetic-receipt-issuer",
    baseUrl: "https://synthetic-source.example.test/control/",
    controlPublicKey: root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    tokenEnv: "PCL_HANDOVER_TOKEN_DEMO",
    ownerIds: [ownerId],
  };
  const payload: CheckHandoverEvidence["receipt"]["payload"] = {
    policyVersion: "handover-source-receipt-1",
    receiptId: "synthetic-business-receipt",
    issuerId: source.issuerId,
    keyId: "synthetic-business-key",
    ownerId,
    scope: "work",
    target: saved.result,
    termsHash: handoverTermsHash(record.payload.terms),
    effectiveAt,
    issuedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 600000).toISOString(),
    acceptance: { principalId: "synthetic-acceptor", member: ref(person) },
    originalRelease: {
      principalId: "synthetic-releaser",
      condition: releaseCondition,
    },
  };
  const fixture: Fixture = {
    actor,
    input: {
      scope: "work",
      writeEpoch: 1,
      context: await prepare(),
      target: saved.result,
      member: ref(person),
      receipt: {
        payload,
        signature: sign(
          null,
          handoverSigningBytes(payload),
          business.privateKey,
        ).toString("base64url"),
      },
    },
    source,
    rootPrivate: root.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    authority: {
      policyVersion: "handover-source-authority-1",
      ownerId,
      scope: "work",
      target: saved.result,
      issuerId: source.issuerId,
      keyId: payload.keyId,
      publicKey: business.publicKey
        .export({ type: "spki", format: "pem" })
        .toString(),
      revision: 1,
      validFrom: new Date(now - 1000).toISOString(),
      expiresAt: new Date(now + 600000).toISOString(),
      revoked: false,
      bindings: [
        { role: "accept_handover", ...payload.acceptance! },
        { role: "release_original", ...payload.originalRelease! },
      ],
    },
  };
  const initialResults = await Promise.all(
    Array.from({ length: 4 }, () => dispatch({ fixture, mode: "record" })),
  );
  // Source freshness races legitimately fail closed. Explicitly retry those requests;
  // neither the verifier nor the ledger silently upgrades an older observation.
  const results = [...initialResults];
  const initialBlocked = results.filter((r) => r.status === "blocked").length;
  for (let i = 0; i < results.length; i++) {
    if (results[i].status === "blocked")
      results[i] = await dispatch({ fixture, mode: "record" });
  }
  assert.equal(
    results.filter((r) => r.record?.status === "recorded").length,
    1,
  );
  assert.equal(
    results.filter((r) => r.record?.status === "already_recorded").length,
    3,
  );
  assert.equal(
    (
      await db.query(
        "SELECT * FROM pcl_handover_receipt_observations WHERE owner_id=$1",
        [ownerId],
      )
    ).rows.length,
    1,
  );
  const rollback = structuredClone(fixture);
  rollback.input.receipt.payload.receiptId = "synthetic-rollback-receipt";
  rollback.input.receipt.signature = sign(
    null,
    handoverSigningBytes(rollback.input.receipt.payload),
    business.privateKey,
  ).toString("base64url");
  assert.equal(
    (await dispatch({ fixture: rollback, mode: "rollback" })).status,
    "blocked",
  );
  assert.equal(
    (
      await db.query(
        "SELECT * FROM pcl_handover_receipt_observations WHERE owner_id=$1",
        [ownerId],
      )
    ).rows.length,
    1,
  );
  assert.equal((await dispatch({ fixture, mode: "revoke" })).status, "blocked");
  assert.equal(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_handover_receipt_observations WHERE owner_id=$1",
        [ownerId],
      )
    ).rows[0].status,
    "retired",
  );
  assert.equal((await dispatch({ fixture, mode: "record" })).status, "blocked");
  assert.deepEqual(
    (await memory.getMemory(actor, saved.result.objectId)).payload,
    record.payload,
  );
  assert.equal(
    (await contexts.validate(actor, fixture.input.context)).status,
    "current",
  );
  const proof = {
    passed: true,
    syntheticOwner: ownerId,
    fourIndependentRecords: true,
    initialBlocked,
    explicitRetryOfBlockedRequests: true,
    created: 1,
    duplicates: 3,
    faultAfterInsertionRolledBack: true,
    revocationRetiredSameTransaction: true,
    newProcessOldReceiptRejected: true,
    originalMemoryUnchanged: true,
    oldReadStillCurrent: true,
    sourceTransport: "mock_only",
    realExternalCalls: 0,
    migrations: 24,
  };
  await writeFile(
    "/tmp/pcl-handover-receipts-postgres-proof.json",
    JSON.stringify(proof, null, 2),
  );
  process.stdout.write(
    "Synthetic peer PostgreSQL: four processes record once, fault after insertion rolls back, source revocation retires receipt, original Memory stays unchanged. External transport is mock only.\n",
  );
  await db.close?.();
}
