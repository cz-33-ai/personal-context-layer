import { handoverReleaseCriterionHash } from "../src/server/context-layer/handover-business-evidence";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync, sign } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { getDatabase } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import {
  HttpHandoverReleaseStandardProvider,
  releaseStandardSigningBytes,
  type HandoverSourceConnection,
} from "../src/server/context-layer/handover-source";
function dedicated() {
  const raw = process.env.DATABASE_URL;
  if (
    !raw ||
    process.env.PCL_SYNTHETIC_PG_ACK !== "dedicated_disposable_local_database"
  )
    throw Error("Dedicated synthetic PostgreSQL is required");
  const url = new URL(raw);
  if (
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.pathname !== "/pcl_synthetic_activation"
  )
    throw Error("Only the named dedicated local synthetic database is allowed");
}
type Fixture = {
  ownerId: string;
  source: HandoverSourceConnection;
  privateKey: string;
  authority: Record<string, unknown>;
  query: {
    ownerId: string;
    issuerId: string;
    keyId: string;
    scope: string;
    target: { objectId: string; revision: number };
    termsHash: string;
    originalResponsibleHash: string;
    member: { objectId: string; revision: number };
    effectiveAt: string;
    releaseCriterionHash: string;
    completionCriterionHash: string;
  };
};
type Command = { fixture: Fixture; version: number; revoked: boolean };
async function worker(command: Command) {
  const db = await getDatabase(),
    { fixture: f, version, revoked } = command;
  const provider = new HttpHandoverReleaseStandardProvider(
    db,
    [f.source],
    { ownerId: f.ownerId, writeEpoch: 1 },
    {
      env: { PCL_HANDOVER_TOKEN_DEMO: "synthetic-only-credential-0123456789" },
      fetch: async (_url, options) => {
        const input = JSON.parse(String(options?.body)),
          now = Date.now(),
          payload = {
            policyVersion: "handover-release-standard-control-1",
            ...input,
            issuedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + 30000).toISOString(),
            data: {
              ...f.authority,
              revision: version,
              revoked,
              checkedAt: new Date(now).toISOString(),
              validUntil: new Date(now + 30000).toISOString(),
            },
          };
        return Response.json({
          payload,
          signature: sign(
            null,
            releaseStandardSigningBytes(payload),
            f.privateKey,
          ).toString("base64url"),
        });
      },
    },
  );
  try {
    await provider.declaration(f.query, new AbortController().signal);
    return { accepted: true };
  } catch {
    return { accepted: false };
  } finally {
    await db.close?.();
  }
}
function dispatch(command: Command): Promise<{ accepted: boolean }> {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = fork(
      fileURLToPath(import.meta.url),
      ["--worker"],
      {
        execArgv: ["--import", "tsx"],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    const timer = setTimeout(() => {
      child.kill();
      reject(Error("Synthetic worker timeout"));
    }, 20000);
    child.once("error", reject);
    child.on("message", (message) => {
      clearTimeout(timer);
      resolve(message as { accepted: boolean });
    });
    child.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(Error("Synthetic worker failed"));
      }
    });
    child.send(command);
  });
}
dedicated();
if (process.argv.includes("--worker")) {
  process.once("message", async (raw) => {
    try {
      const result = await worker(raw as Command);
      process.send?.(result);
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
    root = generateKeyPairSync("ed25519"),
    now = Date.now(),
    target = { objectId: "mem_synthetic_source_pg", revision: 1 };
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic business controls PG')",
    [ownerId, `handover-controls-${ownerId}@example.test`],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [ownerId],
  );
  const source: HandoverSourceConnection = {
      connectionId: "synthetic-pg-source",
      issuerId: "synthetic-pg-issuer",
      baseUrl: "https://synthetic-source.example.test/control/",
      controlPublicKey: root.publicKey
        .export({ type: "spki", format: "pem" })
        .toString(),
      tokenEnv: "PCL_HANDOVER_TOKEN_DEMO",
      ownerIds: [ownerId],
    },
    fixture: Fixture = {
      ownerId,
      source,
      privateKey: root.privateKey
        .export({ type: "pkcs8", format: "pem" })
        .toString(),
      query: {
        ownerId,
        issuerId: source.issuerId,
        keyId: "synthetic-business-key",
        scope: "work",
        target,
        termsHash: "a".repeat(64),
        originalResponsibleHash: "b".repeat(64),
        member: { objectId: "mem_synthetic_person_pg", revision: 1 },
        effectiveAt: new Date(now + 60000).toISOString(),
        releaseCriterionHash:
          handoverReleaseCriterionHash("【合成】当前解除标准"),
        completionCriterionHash:
          handoverReleaseCriterionHash("【合成】当前完成标准"),
      },
      authority: {
        policyVersion: "handover-release-standard-1",
        ownerId,
        scope: "work",
        target,
        termsHash: "a".repeat(64),
        originalResponsibleHash: "b".repeat(64),
        member: { objectId: "mem_synthetic_person_pg", revision: 1 },
        effectiveAt: new Date(now + 60000).toISOString(),
        releaseCriterionHash:
          handoverReleaseCriterionHash("【合成】当前解除标准"),
        completionCriterionHash:
          handoverReleaseCriterionHash("【合成】当前完成标准"),
        issuerId: source.issuerId,
        keyId: "synthetic-business-key",
        role: "declare_original_release_standard",
        declarerPrincipalId: "synthetic-declarer",
        releasePrincipalId: "synthetic-releaser",
        criterion: "【合成】当前解除标准",
        revision: 1,
        validFrom: new Date(now - 1000).toISOString(),
        expiresAt: new Date(now + 600000).toISOString(),
        revoked: false,
      },
    };
  const results = await Promise.all(
    [3, 2, 5, 4].map((version) =>
      dispatch({ fixture, version, revoked: false }),
    ),
  );
  assert(results.some((r) => r.accepted));
  let row = (
    await db.query<{ version: string; revoked: boolean; quarantined: boolean }>(
      "SELECT version,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1",
      [ownerId],
    )
  ).rows[0];
  assert.equal(Number(row.version), 5);
  assert.equal(row.quarantined, false);
  assert.equal(
    (await dispatch({ fixture, version: 6, revoked: true })).accepted,
    false,
  );
  assert.equal(
    (await dispatch({ fixture, version: 7, revoked: false })).accepted,
    false,
  );
  row = (
    await db.query<{ version: string; revoked: boolean; quarantined: boolean }>(
      "SELECT version,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1",
      [ownerId],
    )
  ).rows[0];
  assert.equal(Number(row.version), 6);
  assert.equal(row.revoked, true);
  await writeFile(
    "/tmp/pcl-release-standard-postgres-proof.json",
    JSON.stringify(
      {
        passed: true,
        protocol: "handover-release-standard-control-1",
        memoryEffect: "none",
        permission: "none",
        canApply: false,
        syntheticOwner: ownerId,
        fourCompetingProcesses: true,
        maximumAfterRace: 5,
        highestRevocationVersion: 6,
        revokedPersisted: true,
        newProcessActiveEchoRejected: true,
        sourceHttpsTransport: "mock_only",
        realExternalCalls: 0,
        migrations: 25,
      },
      null,
      2,
    ),
  );
  await db.close?.();
  console.log(
    "Dedicated local PostgreSQL: four processes preserve maximum version; revoked version 6 survives a new process and rejects active 7. HTTPS source transport is synthetic only.",
  );
}
