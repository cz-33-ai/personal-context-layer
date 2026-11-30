import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { getDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema, AuthError } from "../src/server/auth";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { BusinessSourceService } from "../src/server/context-layer/business-sources";
import {
  HttpHandoverBusinessProvider,
  businessControlSigningBytes,
  type HandoverSourceConnection,
} from "../src/server/context-layer/handover-source";
import {
  handoverBusinessSigningBytes,
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
import { handoverTermsHash } from "../src/server/context-layer/handover-evidence";
import { hash } from "../src/server/context-layer/common";
import type { Actor } from "../src/shared/types";
import type { InspectFutureHandover } from "../src/shared/future-handover";
import type {
  MemoryRef,
  FutureTerms,
  PublishedContext,
} from "../src/shared/context-layer";
import type { ReviewFutureResponsibility } from "../src/shared/future-responsibility";
let db: Database, owner: Actor, memory: MemoryService;
const ref = (r: { entityId: string; revision: number }): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
const readRef = (c: PublishedContext) => ({
  contextId: c.contextId,
  freshnessToken: c.freshnessToken,
});
const confidence = { band: "medium" as const, reasons: ["合成完整材料PG"] };
function dedicated() {
  const raw = process.env.DATABASE_URL;
  if (
    !raw ||
    process.env.PCL_SYNTHETIC_PG_ACK !== "dedicated_disposable_local_database"
  )
    throw Error("Dedicated synthetic database required");
  const url = new URL(raw);
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/pcl_synthetic_activation"
  )
    throw Error("Dedicated local database only");
}
async function prepared(budget = 40000) {
  const result = await new ContextService(db).prepare(owner, {
    scope: "work",
    task: "合成事项责任核对",
    budget,
  });
  if (result.status !== "prepared") throw Error();
  return result.context;
}
async function fixture(group = false, knownRound = false) {
  const text = "【合成】小林起草，小林校对这轮原型。";
  const capture = await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text,
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const event = await memory.commitMemory(owner, {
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
  const person = async () =>
    memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "entity",
        entityType: "person",
        label: "小林",
        identityStatus: "source_local",
        mention: { captureId: capture.entityId, revision: 1, quote: "小林" },
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [ref(event)],
      idempotencyKey: randomUUID(),
    });
  const a = await person(),
    b = await person();
  const terms: FutureTerms = {
    project: null,
    responsible: {
      entity: { type: "member_ref", ...ref(a) },
      attribution: "unresolved",
    },
    recipient: null,
    deliverable: "合成原型",
    completionCriterion: "合成流程",
    completionEvidence: "unresolved",
    occurrence: randomUUID(),
    occurrenceStatus: "unresolved",
    strength: "unresolved",
    changeAuthority: "unresolved",
    time: null,
  };
  if (knownRound) delete terms.occurrenceStatus;
  const future = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "future_item",
      subject: "合成原型",
      value: "合成候选",
      status: "open",
      dueAt: null,
      terms,
      epistemicKind: "inferred",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [ref(event), ref(a)],
    idempotencyKey: randomUUID(),
  });
  // Choose the SECOND occurrence explicitly, never a first-match fallback.
  const start = text.lastIndexOf("小林");
  const mention = await memory.recordMentionBinding(owner, {
    action: "bind",
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    mention: {
      captureId: capture.entityId,
      revision: 1,
      quote: "小林",
      textRange: { unit: "utf16", start, end: start + 2 },
    },
    entityType: "person",
    target: { type: "member_ref", ...ref(b) },
    statement: "【合成】第二处指乙",
    idempotencyKey: randomUUID(),
  });
  let groupUse: MemoryRef | undefined;
  if (group) {
    await memory.recordIdentityDecision(owner, {
      action: "relate",
      relation: "same_as",
      members: [ref(a), ref(b)],
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】仅限本范围同一对象",
      idempotencyKey: randomUUID(),
    });
    const view = await memory.getIdentityView(owner, "work");
    groupUse = (
      await memory.recordGroupUse(owner, {
        action: "register",
        reference: view.groups[0].ref,
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        statement: "【合成】明确完整组使用",
        idempotencyKey: randomUUID(),
      })
    ).result;
  }
  const input: ReviewFutureResponsibility = {
    assessment: "clarify_interpretation",
    scope: "work",
    writeEpoch: 1,
    target: ref(future),
    mention: mention.result,
    ...(groupUse ? { groupUse } : {}),
    context: readRef(await prepared()),
    statement: "【合成】明确更正此事项的责任理解",
    idempotencyKey: randomUUID(),
  };
  return {
    a,
    b,
    capture,
    event,
    future,
    mention,
    groupUse,
    input,
    terms,
    text,
  };
}

async function completeFixture(
  effectiveDelta = 60000,
  distinctSubjects = false,
) {
  const f = await fixture(false, true);
  if (distinctSubjects) {
    await memory.recordIdentityDecision(owner, {
      action: "relate",
      relation: "different_from",
      members: [ref(f.a), ref(f.b)],
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】范围内明确不同主体",
      idempotencyKey: randomUUID(),
    });
    f.input.context = readRef(await prepared());
  }
  const reviewed = await memory.reviewFutureResponsibility(owner, f.input);
  const inspect = {
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    target: reviewed.result,
    member: ref(f.a),
  };
  const preview = await memory.inspectFutureHandover(owner, inspect);
  const effectiveAt = new Date(Date.now() + effectiveDelta).toISOString(),
    releaseCondition = "【合成】原义务这一轮交接标准";
  const report = await memory.reportFutureHandover(owner, {
    ...inspect,
    assessment: "report_handover",
    reviewToken: preview.token,
    effectiveAt,
    acceptance: "unresolved",
    originalRelease: "unresolved",
    releaseCondition,
    statement: "【合成】仅报告拟接手",
    idempotencyKey: randomUUID(),
  });
  const input = {
    ...inspect,
    target: report.result,
    context: readRef(await prepared()),
  };
  const current = await memory.inspectFutureHandover(owner, input);
  if (current.target.payload.kind !== "future_item") throw Error();
  const terms = current.target.payload.terms!;
  const root = generateKeyPairSync("ed25519"),
    key = generateKeyPairSync("ed25519");
  let at = Date.now();
  const iso = (delta = 0) => new Date(at + delta).toISOString();
  const source = {
    connectionId: "synthetic-business-source",
    issuerId: "synthetic-issuer",
    baseUrl: "https://business.example.test/",
    controlPublicKey: root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    tokenEnv: "PCL_HANDOVER_TOKEN_BUSINESS",
    ownerIds: [owner.ownerId],
  };
  const env = {
    CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES: JSON.stringify([source]),
    PCL_HANDOVER_TOKEN_BUSINESS: "synthetic-secret-12345678",
  };
  const binding = {
    ownerId: owner.ownerId,
    scope: "work",
    target: input.target,
    termsHash: handoverTermsHash(terms),
    originalResponsibleHash: handoverOriginalResponsibleHash(terms.responsible),
    member: input.member,
    effectiveAt,
    releaseCriterion: releaseCondition,
  };
  const payload: HandoverBusinessPayload = {
    policyVersion: "handover-business-evidence-1",
    receiptId: "synthetic-receipt",
    issuerId: source.issuerId,
    keyId: "synthetic-key",
    ...binding,
    issuedAt: iso(-1000),
    expiresAt: iso(120000),
    acceptance: {
      effect: "accept_new_obligation",
      principalId: "synthetic-acceptor",
      acceptedAt: iso(-1000),
    },
  };
  // releaseCriterion belongs to local binding, not the signed payload schema.
  Reflect.deleteProperty(payload, "releaseCriterion");
  const query = {
    ownerId: owner.ownerId,
    issuerId: source.issuerId,
    keyId: payload.keyId,
    scope: "work",
    target: input.target,
    termsHash: binding.termsHash,
    originalResponsibleHash: binding.originalResponsibleHash,
    member: input.member,
    effectiveAt,
    releaseCriterionHash: handoverReleaseCriterionHash(releaseCondition),
  };
  const authority = {
    ...query,
    policyVersion: "handover-business-authority-1",
    publicKey: key.publicKey.export({ type: "spki", format: "pem" }).toString(),
    revision: 1,
    validFrom: iso(-1000),
    expiresAt: iso(600000),
    revoked: false,
    bindings: [
      {
        role: "accept_new_obligation",
        principalId: "synthetic-acceptor",
        member: input.member,
      },
    ],
  };
  const lifecycle = {
    policyVersion: "handover-business-lifecycle-1",
    ownerId: owner.ownerId,
    issuerId: source.issuerId,
    receiptId: payload.receiptId,
    payloadDigest: hash(payload),
    sequence: 1,
    checkedAt: iso(),
    validUntil: iso(30000),
    revoked: false,
  };
  const raw = (spacing = 2) =>
    Buffer.from(
      JSON.stringify(
        {
          payload,
          signature: sign(
            null,
            handoverBusinessSigningBytes(payload),
            key.privateKey,
          ).toString("base64url"),
        },
        null,
        spacing,
      ),
    );
  const fetcher: typeof fetch = async (_url, options) => {
    const req = JSON.parse(String(options?.body));
    const data =
      req.plane === "authority"
        ? authority
        : { ...lifecycle, checkedAt: iso(), validUntil: iso(30000) };
    const p = {
      ...req,
      policyVersion: "handover-business-control-1",
      issuedAt: iso(),
      expiresAt: iso(30000),
      data,
    };
    return new Response(
      JSON.stringify({
        payload: p,
        signature: sign(
          null,
          businessControlSigningBytes(p),
          root.privateKey,
        ).toString("base64url"),
      }),
      { headers: { "content-type": "application/json" } },
    );
  };
  const provider = () =>
    new HttpHandoverBusinessProvider(
      db,
      [source],
      { ownerId: owner.ownerId, writeEpoch: 1 },
      { env, fetch: fetcher, now: () => new Date(at) },
    );
  const service = (
    options: ConstructorParameters<typeof BusinessSourceService>[1] = {},
  ) =>
    new BusinessSourceService(db, {
      providerFactory: provider,
      now: () => new Date(at),
      ...options,
    });
  return {
    privateKey: root.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    source,
    f,
    input,
    current,
    payload,
    binding,
    query,
    authority,
    lifecycle,
    raw,
    fetcher,
    provider,
    service,
    env,
    iso,
    now: () => new Date(at),
    setNow: (n: number) => (at = n),
  };
}

type Seed = {
  ownerId: string;
  source: HandoverSourceConnection;
  privateKey: string;
  authority: Record<string, unknown>;
  lifecycle: Record<string, unknown>;
  query: Parameters<HttpHandoverBusinessProvider["authority"]>[0];
  input: InspectFutureHandover;
  originalBase64: string;
};
type Command = {
  seed: Seed;
  mode: "admit" | "rollback" | "revoke" | "echo" | "check" | "assess";
  sourceId?: string;
};
async function worker({ seed: f, mode, sourceId }: Command) {
  const db = await getDatabase(),
    actor: Actor = {
      ownerId: f.ownerId,
      scopes: ["all"],
      operations: ["manage", "read"],
    };
  const provider = () =>
    new HttpHandoverBusinessProvider(
      db,
      [f.source],
      { ownerId: f.ownerId, writeEpoch: 1 },
      {
        env: { [f.source.tokenEnv]: "synthetic-secret-12345678" },
        fetch: async (_url, options) => {
          const req = JSON.parse(String(options?.body)),
            now = Date.now();
          const data =
            req.plane === "authority"
              ? {
                  ...f.authority,
                  revision: mode === "revoke" ? 2 : mode === "echo" ? 3 : 1,
                  revoked: mode === "revoke",
                }
              : {
                  ...f.lifecycle,
                  checkedAt: new Date(now).toISOString(),
                  validUntil: new Date(now + 30000).toISOString(),
                };
          const payload = {
            ...req,
            policyVersion: "handover-business-control-1",
            issuedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + 30000).toISOString(),
            data,
          };
          return Response.json({
            payload,
            signature: sign(
              null,
              businessControlSigningBytes(payload),
              f.privateKey,
            ).toString("base64url"),
          });
        },
      },
    );
  try {
    if (mode === "revoke" || mode === "echo") {
      await provider().authority(f.query, new AbortController().signal);
      return { status: "unexpected_control_accept" };
    }
    const service = new BusinessSourceService(db, {
      providerFactory: provider,
      reauthorize: async (tx) => {
        if (
          mode === "rollback" &&
          (
            await tx.query(
              "SELECT id FROM pcl_handover_business_sources WHERE owner_id=$1",
              [f.ownerId],
            )
          ).rows.length
        )
          throw new AuthError("synthetic post-insert failure", 401);
      },
    });
    const result =
      mode === "assess"
        ? await service.assessConsumption(actor, sourceId!, f.input, [
            "accept_new_obligation",
          ])
        : mode === "check"
          ? await service.checkCurrent(actor, sourceId!, f.input)
          : await service.save(
              actor,
              f.input,
              Buffer.from(f.originalBase64, "base64"),
            );
    return { status: result.status, complete: result.review?.complete };
  } catch (error) {
    return {
      status:
        mode === "rollback" && error instanceof AuthError
          ? "rolled_back"
          : "rejected",
    };
  } finally {
    await db.close?.();
  }
}
function dispatch(
  command: Command,
): Promise<{ status: string; complete?: boolean }> {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), ["--worker"], {
      execArgv: ["--import", "tsx"],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(Error("Synthetic worker timeout"));
    }, 20000);
    child.once("error", reject);
    child.on("message", (value) => {
      clearTimeout(timer);
      resolve(value as { status: string; complete?: boolean });
    });
    child.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(Error("Worker failed"));
      }
    });
    child.send(command);
  });
}
dedicated();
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
  db = await getDatabase();
  await ensureAuthSchema(db);
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic source PG')",
    [id, id + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["manage", "read"] };
  memory = new MemoryService(db);
  const f = await completeFixture(-1000, true);
  const seed: Seed = {
    ownerId: id,
    source: f.source,
    privateKey: f.privateKey,
    authority: f.authority,
    lifecycle: f.lifecycle,
    query: f.query,
    input: f.input,
    originalBase64: f.raw().toString("base64"),
  };
  const before = await memory.getMemory(owner, f.input.target.objectId);
  assert.equal(
    (await dispatch({ seed, mode: "rollback" })).status,
    "rolled_back",
  );
  assert.equal(
    Number(
      (
        await db.query(
          "SELECT count(*) AS n FROM pcl_handover_business_sources WHERE owner_id=$1",
          [id],
        )
      ).rows[0].n,
    ),
    0,
  );
  const race = await Promise.all(
    Array.from({ length: 4 }, () => dispatch({ seed, mode: "admit" })),
  );
  assert.equal(race.filter((r) => r.status === "stored").length, 1);
  const initialBlocked = race.filter(
    (r) => r.status !== "stored" && r.status !== "already_stored",
  ).length;
  const retries = await Promise.all(
    Array.from({ length: initialBlocked }, () =>
      dispatch({ seed, mode: "admit" }),
    ),
  );
  assert(retries.every((r) => r.status === "already_stored"));
  assert.equal(
    race.filter((r) => r.status === "already_stored").length + retries.length,
    3,
  );
  const rows = (
    await db.query<{
      id: string;
      data: { originalBase64: string };
      status: string;
    }>(
      "SELECT id,data,status FROM pcl_handover_business_sources WHERE owner_id=$1",
      [id],
    )
  ).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.originalBase64, seed.originalBase64);
  assert.equal(
    (await new ContextService(db).validate(owner, f.input.context)).status,
    "current",
  );
  const replayBefore = (
    await db.query(
      "SELECT * FROM pcl_handover_business_replays WHERE owner_id=$1",
      [id],
    )
  ).rows[0];
  assert.equal(
    (await dispatch({ seed, mode: "check", sourceId: rows[0].id })).status,
    "current_source_claims",
  );
  const assessed = await dispatch({
    seed,
    mode: "assess",
    sourceId: rows[0].id,
  });
  assert.equal(assessed.status, "source_condition_review");
  assert.equal(assessed.complete, true);
  assert.deepEqual(
    (
      await db.query(
        "SELECT * FROM pcl_handover_business_replays WHERE owner_id=$1",
        [id],
      )
    ).rows[0],
    replayBefore,
  );
  assert.deepEqual(
    (
      await db.query(
        "SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1",
        [id],
      )
    ).rows[0].data,
    rows[0].data,
  );
  assert.equal((await dispatch({ seed, mode: "revoke" })).status, "rejected");
  assert.equal((await dispatch({ seed, mode: "echo" })).status, "rejected");
  assert.equal(
    (await dispatch({ seed, mode: "check", sourceId: rows[0].id })).status,
    "blocked",
  );
  assert.equal(
    (
      await db.query(
        "SELECT status FROM pcl_handover_business_sources WHERE owner_id=$1",
        [id],
      )
    ).rows[0].status,
    "retired",
  );
  assert.equal(
    (
      await db.query(
        "SELECT status FROM pcl_handover_business_replays WHERE owner_id=$1",
        [id],
      )
    ).rows[0].status,
    "retired",
  );
  assert.deepEqual(
    (await memory.getMemory(owner, f.input.target.objectId)).payload,
    before.payload,
  );
  await writeFile(
    "/tmp/pcl-consumption-assessment-postgres-proof.json",
    JSON.stringify(
      {
        passed: true,
        syntheticOwner: id,
        migrations: 25,
        fourCompetingProcesses: true,
        stored: 1,
        duplicates: 3,
        initialBlocked,
        explicitFreshRetries: retries.length,
        postInsertFailureRollback: true,
        exactOriginalBytesPreserved: true,
        currentObservationInNewProcess: true,
        semanticReviewMatchingInNewProcess: true,
        atomicCommitImplemented: false,
        observationDoesNotRenewOrOverwrite: true,
        retiredObservationBlocked: true,
        authorityRevocationRetiresSourceAndFloor: true,
        newProcessEchoRejected: true,
        originalMemoryUnchanged: true,
        oldContextStillCurrent: true,
        sourceHttpsTransport: "mock_only",
        realExternalCalls: 0,
        modelCalls: 0,
        permission: "none",
        canApply: false,
      },
      null,
      2,
    ),
  );
  await db.close?.();
  console.log(
    "Dedicated peer PostgreSQL: one original source, three duplicates, rollback and sticky revocation passed; HTTPS transport remains synthetic.",
  );
}
