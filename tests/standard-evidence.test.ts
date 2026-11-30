import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { beforeAll, beforeEach, afterAll, it, expect } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ensureAuthSchema } from "../src/server/auth";
import { hash } from "../src/server/context-layer/common";
import { releaseStandardSigningBytes } from "../src/server/context-layer/handover-source";
import {
  releaseStandardControlKey,
  releaseStandardContentHash,
} from "../src/server/context-layer/handover-release-standard";
import { handoverReleaseCriterionHash } from "../src/server/context-layer/handover-business-evidence";
import {
  readStandardOriginal,
  standardReplayKey,
} from "../src/server/context-layer/standard-source-record";
import {
  prepareStandardEvidenceReference,
  validateStandardEvidenceMaterial,
  standardEvidenceCurrent,
} from "../src/server/context-layer/standard-evidence";
import { businessSourceEvidenceSchema } from "../src/server/context-layer/source-evidence";
let db: Database, ownerId: string;
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
});
afterAll(async () => await db.close?.());
beforeEach(async () => {
  await db.query("DELETE FROM users");
  ownerId = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic standard reference')",
    [ownerId, ownerId + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'default') ON CONFLICT DO NOTHING",
    [ownerId],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [ownerId],
  );
});
function fixture() {
  const at = Date.now(),
    iso = (offset = 0) => new Date(at + offset).toISOString(),
    root = generateKeyPairSync("ed25519");
  const source = {
    connectionId: "synthetic-standard",
    issuerId: "synthetic-issuer",
    baseUrl: "https://standard.example.test/control/",
    controlPublicKey: root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
  };
  const query = {
    ownerId,
    issuerId: source.issuerId,
    keyId: "synthetic-key",
    scope: "work",
    target: { objectId: "original-future", revision: 1 },
    member: { objectId: "source-person", revision: 1 },
    termsHash: "a".repeat(64),
    originalResponsibleHash: "b".repeat(64),
    effectiveAt: iso(-1000),
    releaseCriterionHash: handoverReleaseCriterionHash("【合成】解除标准 🧪"),
    completionCriterionHash: handoverReleaseCriterionHash("【合成】完成标准"),
  };
  const standard = {
    ...query,
    policyVersion: "handover-release-standard-1" as const,
    role: "declare_original_release_standard" as const,
    declarerPrincipalId: "synthetic-declarer",
    releasePrincipalId: "synthetic-releaser",
    criterion: "【合成】解除标准 🧪",
    revision: 1,
    validFrom: iso(-2000),
    expiresAt: iso(600000),
    checkedAt: iso(),
    validUntil: iso(30000),
    revoked: false,
  };
  const payload = {
    policyVersion: "handover-release-standard-control-1",
    connectionId: source.connectionId,
    issuerId: source.issuerId,
    plane: "authority",
    query,
    challenge: randomUUID(),
    issuedAt: iso(),
    expiresAt: iso(30000),
    data: standard,
  };
  const originalBase64 = Buffer.from(
    "  " +
      JSON.stringify(
        {
          payload,
          signature: sign(
            null,
            releaseStandardSigningBytes(payload),
            root.privateKey,
          ).toString("base64url"),
        },
        null,
        2,
      ) +
      "\n",
    "utf8",
  ).toString("base64");
  const read = readStandardOriginal({ source, originalBase64 }, new Date(at)),
    control = {
      key: releaseStandardControlKey(query),
      anchor: read.anchor,
      version: 1,
      digest: releaseStandardContentHash(standard),
    };
  const data = {
      policyVersion: "handover-standard-source-1",
      qualification: "snapshot_description_only",
      source,
      originalBase64,
      originalDigest: read.originalDigest,
      payloadDigest: read.payloadDigest,
      control,
      acceptedAt: iso(),
      validUntil: iso(10000),
    },
    sourceId = "stdsource_" + randomUUID();
  const reference = (offset = 0, limit = 30000) =>
    prepareStandardEvidenceReference(
      sourceId,
      data,
      { ...standard, checkedAt: iso(offset), validUntil: iso(offset + 30000) },
      control,
      ownerId,
      "work",
      new Date(at + offset),
      at + limit,
    );
  return {
    at,
    iso,
    source,
    data,
    query,
    standard,
    sourceId,
    control,
    reference,
  };
}
async function persist(f: ReturnType<typeof fixture>, offset = 0) {
  const key = standardReplayKey(f.source.issuerId, f.control.key, 1),
    snapshot = {
      ...f.standard,
      checkedAt: f.iso(offset),
      validUntil: f.iso(offset + 30000),
    };
  await db.query(
    "INSERT INTO pcl_handover_standard_sources(owner_id,dataset_id,id,scope,issuer_id,standard_key,status,data) VALUES($1,'default',$2,'work',$3,$4,'retired',$5::jsonb)",
    [ownerId, f.sourceId, f.source.issuerId, key, JSON.stringify(f.data)],
  );
  await db.query(
    "INSERT INTO pcl_handover_standard_replays(owner_id,standard_key,digest,binding_hash,dataset_id,source_id,status,expires_at) VALUES($1,$2,$3,$4,'default',$5,'retired',$6)",
    [
      ownerId,
      key,
      f.control.digest,
      hash({ datasetId: "default", query: f.query, control: f.control }),
      f.sourceId,
      f.data.validUntil,
    ],
  );
  await db.query(
    "INSERT INTO pcl_handover_source_controls(owner_id,issuer_id,plane,control_key,anchor_hash,version,content_hash,snapshot,checked_at) VALUES($1,$2,'authority',$3,$4,1,$5,$6::jsonb,$7)",
    [
      ownerId,
      f.source.issuerId,
      f.control.key,
      f.control.anchor,
      f.control.digest,
      JSON.stringify(snapshot),
      snapshot.checkedAt,
    ],
  );
}
it("preserves exact signed UTF8 bytes and distinct declarer/releaser while rejecting installed business Evidence", () => {
  const f = fixture(),
    ref = f.reference();
  const material = validateStandardEvidenceMaterial(
    ref,
    f.data,
    ownerId,
    "work",
  );
  expect(material.original).toEqual(
    new Uint8Array(Buffer.from(f.data.originalBase64, "base64")),
  );
  expect(ref.declarerPrincipalId).not.toBe(ref.releasePrincipalId);
  expect(businessSourceEvidenceSchema.safeParse(ref).success).toBe(false);
  expect(ref).not.toHaveProperty("original");
  expect(ref).not.toHaveProperty("criterion");
});
it("cannot change principal, target version, key, terms, completion criterion, control or either original digest", () => {
  const f = fixture(),
    r = f.reference();
  const changes = [
    { declarerPrincipalId: r.releasePrincipalId },
    { releasePrincipalId: r.declarerPrincipalId },
    { target: { ...r.target, revision: 2 } },
    { keyId: "another-key" },
    { termsHash: "c".repeat(64) },
    { originalResponsibleHash: "c".repeat(64) },
    { completionCriterionHash: "c".repeat(64) },
    { releaseCriterionHash: "c".repeat(64) },
    { control: { ...r.control, anchor: "c".repeat(64) } },
    { originalDigest: "c".repeat(64) },
    { payloadDigest: "c".repeat(64) },
  ];
  for (const change of changes)
    expect(() =>
      validateStandardEvidenceMaterial(
        { ...r, ...change },
        f.data,
        ownerId,
        "work",
      ),
    ).toThrow();
  expect(() =>
    validateStandardEvidenceMaterial(r, f.data, "another-owner", "work"),
  ).toThrow();
  expect(() =>
    validateStandardEvidenceMaterial(r, f.data, ownerId, "personal"),
  ).toThrow();
});
it("rejects old business domains, malformed UTF8, payload edits and added permission fields", () => {
  const f = fixture(),
    r = f.reference();
  expect(() =>
    validateStandardEvidenceMaterial(
      { ...r, permission: "write" } as typeof r,
      f.data,
      ownerId,
      "work",
    ),
  ).toThrow();
  for (const bytes of [
    Buffer.from([255]),
    Buffer.from(
      Buffer.from(f.data.originalBase64, "base64")
        .toString()
        .replace(
          "handover-release-standard-control-1",
          "handover-business-control-1",
        ),
    ),
    Buffer.from(
      Buffer.from(f.data.originalBase64, "base64")
        .toString()
        .replace("synthetic-declarer", "synthetic-other"),
    ),
  ])
    expect(() =>
      validateStandardEvidenceMaterial(
        r,
        { ...f.data, originalBase64: bytes.toString("base64") },
        ownerId,
        "work",
      ),
    ).toThrow();
});
it("a fresh explicit reference can bind unchanged retired history after its old root window, without renewing old rows", async () => {
  const f = fixture();
  await persist(f, 40000);
  const before = (await db.query("SELECT * FROM pcl_handover_standard_sources"))
      .rows,
    floor = (await db.query("SELECT * FROM pcl_handover_standard_replays"))
      .rows;
  const ref = f.reference(40000, 50000);
  expect(
    await standardEvidenceCurrent(
      db,
      ownerId,
      "work",
      ref,
      new Date(f.at + 40000),
    ),
  ).toBe(true);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual(floor);
  expect(ref.validUntil).toBe(f.iso(50000));
  expect(f.data.validUntil).toBe(f.iso(10000));
});
it("expired references, future observation, oversized windows and expired original standard cannot be renewed", async () => {
  const f = fixture();
  await persist(f);
  const r = f.reference();
  expect(
    await standardEvidenceCurrent(
      db,
      ownerId,
      "work",
      r,
      new Date(f.at + 30000),
    ),
  ).toBe(false);
  expect(
    await standardEvidenceCurrent(db, ownerId, "work", r, new Date(f.at - 1)),
  ).toBe(false);
  expect(() =>
    validateStandardEvidenceMaterial(
      { ...r, validUntil: f.iso(30001) },
      f.data,
      ownerId,
      "work",
    ),
  ).toThrow();
  expect(() => f.reference(600000, 610000)).toThrow();
  expect(() =>
    prepareStandardEvidenceReference(
      f.sourceId,
      f.data,
      f.standard,
      f.control,
      ownerId,
      "work",
      new Date(NaN),
      f.at + 1000,
    ),
  ).toThrow();
});
it("missing, deleted or changed local floor and wrong source columns reject the reference", async () => {
  const f = fixture();
  await persist(f);
  const r = f.reference();
  expect(
    await standardEvidenceCurrent(db, ownerId, "work", r, new Date(f.at)),
  ).toBe(true);
  for (const patch of [
    "status='deleted'",
    "dataset_id='another-dataset'",
    "source_id='stdsource_00000000-0000-0000-0000-000000000000'",
    "binding_hash='wrong'",
    "digest='wrong'",
  ]) {
    await db.transaction(async (tx) => {
      await tx.query("SAVEPOINT reference_case");
      await tx.query("UPDATE pcl_handover_standard_replays SET " + patch);
      expect(
        await standardEvidenceCurrent(tx, ownerId, "work", r, new Date(f.at)),
      ).toBe(false);
      await tx.query("ROLLBACK TO SAVEPOINT reference_case");
    });
  }
  await db.query(
    "UPDATE pcl_handover_standard_sources SET standard_key='wrong'",
  );
  expect(
    await standardEvidenceCurrent(db, ownerId, "work", r, new Date(f.at)),
  ).toBe(false);
});
it("withdrawn, quarantined, changed version/anchor and incompatible or stale snapshots reject current support", async () => {
  const f = fixture();
  await persist(f);
  const r = f.reference();
  const patches: [string, unknown[]][] = [
    ["revoked=true", []],
    ["quarantined=true", []],
    ["version=2", []],
    ["anchor_hash='wrong'", []],
    [
      "snapshot=$1::jsonb",
      [JSON.stringify({ ...f.standard, releasePrincipalId: "other" })],
    ],
    [
      "snapshot=$1::jsonb",
      [JSON.stringify({ ...f.standard, validUntil: f.iso(1) })],
    ],
    ["checked_at=$1", [f.iso(-1)]],
  ];
  for (const [sql, args] of patches)
    await db.transaction(async (tx) => {
      await tx.query("SAVEPOINT reference_case");
      await tx.query("UPDATE pcl_handover_source_controls SET " + sql, args);
      expect(
        await standardEvidenceCurrent(tx, ownerId, "work", r, new Date(f.at)),
      ).toBe(false);
      await tx.query("ROLLBACK TO SAVEPOINT reference_case");
    });
});
it("a compatible same-version control refresh never extends the first reference window or authorizes another scope", async () => {
  const f = fixture();
  await persist(f);
  const r = f.reference(0, 10000),
    refresh = {
      ...f.standard,
      checkedAt: f.iso(5000),
      validUntil: f.iso(35000),
    };
  await db.query(
    "UPDATE pcl_handover_source_controls SET snapshot=$1::jsonb,checked_at=$2",
    [JSON.stringify(refresh), refresh.checkedAt],
  );
  expect(
    await standardEvidenceCurrent(
      db,
      ownerId,
      "work",
      r,
      new Date(f.at + 5000),
    ),
  ).toBe(true);
  expect(
    await standardEvidenceCurrent(
      db,
      ownerId,
      "work",
      r,
      new Date(f.at + 10000),
    ),
  ).toBe(false);
  expect(
    await standardEvidenceCurrent(
      db,
      ownerId,
      "personal",
      r,
      new Date(f.at + 5000),
    ),
  ).toBe(false);
  expect(r.validUntil).toBe(f.iso(10000));
});
it("isolated body without current account floor/control cannot install a historical signature owner or activate restore", async () => {
  const f = fixture();
  await persist(f);
  await db.query(
    "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'isolated')",
    [ownerId],
  );
  await db.query(
    "UPDATE pcl_handover_standard_sources SET dataset_id='isolated'",
  );
  expect(
    await standardEvidenceCurrent(
      db,
      ownerId,
      "work",
      f.reference(),
      new Date(f.at),
    ),
  ).toBe(false);
  await db.query("UPDATE pcl_owner_routes SET active_dataset_id='isolated'");
  expect(
    await standardEvidenceCurrent(
      db,
      ownerId,
      "work",
      f.reference(),
      new Date(f.at),
    ),
  ).toBe(false);
});
