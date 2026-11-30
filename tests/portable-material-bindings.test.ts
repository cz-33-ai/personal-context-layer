import {
  personVersionConfiguration,
  personSnapshotRow,
} from "../src/server/context-layer/portable-person-versions";
import type { z } from "zod";
import { historicalMaterialRoleSchema } from "../src/shared/portable-material-bindings";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { beforeAll, afterAll, beforeEach, it, expect } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import {
  collectMaterialBindings,
  materialKeys,
  materialAmendmentMode,
} from "../src/server/context-layer/portable-material-bindings";
import { handoverTermsHash } from "../src/server/context-layer/handover-evidence";
import { businessControlKey } from "../src/server/context-layer/handover-business-controls";
import {
  businessReceiptKey,
  type BusinessSourceData,
} from "../src/server/context-layer/business-source-record";
import {
  handoverBusinessSigningBytes,
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
import { hash } from "../src/server/context-layer/common";
import { releaseStandardSigningBytes } from "../src/server/context-layer/handover-source";
import {
  releaseStandardSchema,
  releaseStandardControlKey,
  releaseStandardContentHash,
} from "../src/server/context-layer/handover-release-standard";
import {
  validateStandardSourceData,
  standardReplayKey,
} from "../src/server/context-layer/standard-source-record";
import { prepareStandardEvidenceReference } from "../src/server/context-layer/standard-evidence";
import { prepareReleaseEvidenceReference } from "../src/server/context-layer/release-evidence";
import { validPortableMemoryRecord } from "../src/server/context-layer/memory";
import type { MemoryRecord, FutureTerms } from "../src/shared/context-layer";
import type { DirectoryParty } from "../src/shared/portable-party-directory";
let db: Database;
const issuer = generateKeyPairSync("ed25519"),
  personKey = generateKeyPairSync("ed25519"),
  at = new Date("2026-10-01T10:00:00.000Z");
const pub = (key: typeof issuer) =>
  key.publicKey.export({ type: "spki", format: "pem" }).toString();
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
});
async function fixture() {
  const ownerId = randomUUID(),
    sourceOwnerId = randomUUID(),
    sourceId = `bizsource_${randomUUID()}`;
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic binding')",
    [ownerId, `${ownerId}@example.test`],
  );
  await db.query("INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'default')", [
    ownerId,
  ]);
  const member = { objectId: "person", revision: 1 },
    target = { objectId: "future", revision: 1 },
    effectiveAt = at.toISOString(),
    iso = (delta: number) => new Date(at.getTime() + delta).toISOString(),
    criterion = "【合成】独立解除标准";
  const terms: FutureTerms = {
    project: null,
    responsible: {
      entity: { type: "member_ref", ...member },
      attribution: "other",
    },
    recipient: null,
    deliverable: "合成原型",
    completionCriterion: "合成标准",
    completionEvidence: "unresolved",
    occurrence: "synthetic-round",
    strength: "commitment",
    changeAuthority: "agreement_required",
    time: null,
    handoverBasis: {
      policyVersion: "future-handover-report-1",
      member,
      decisionEvent: { objectId: "report", revision: 1 },
      effectiveAt,
      acceptance: "unresolved",
      originalRelease: "unresolved",
      releaseCondition: criterion,
      evidenceKind: "user_report",
      independentVerification: false,
    },
  };
  const confidence = { band: "medium" as const, reasons: ["合成角色核对"] };
  const records: MemoryRecord[] = [
    {
      id: "person",
      scope: "work",
      revision: 1,
      payload: {
        kind: "entity",
        entityType: "person",
        label: "合成人物",
        identityStatus: "source_local",
        mention: { captureId: "capture", revision: 1, quote: "合成人物" },
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [],
      commitSequence: 1,
      dependenciesValid: true,
      superseded: false,
    },
    {
      id: "future",
      scope: "work",
      revision: 1,
      payload: {
        kind: "future_item",
        subject: "合成原型",
        value: "合成原计划",
        dueAt: null,
        status: "open",
        terms,
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [],
      commitSequence: 2,
      dependenciesValid: true,
      superseded: false,
    },
  ];
  for (const r of records) {
    expect(validPortableMemoryRecord(r)).toBe(true);
    await db.query(
      "INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence) VALUES($1,'default',$2,$3,$4,$5::jsonb,'[]','[]',$6)",
      [
        ownerId,
        r.id,
        r.scope,
        r.revision,
        JSON.stringify(r.payload),
        r.commitSequence,
      ],
    );
    await db.query(
      "INSERT INTO pcl_object_versions(owner_id,dataset_id,object_id,revision,snapshot,commit_sequence) VALUES($1,'default',$2,$3,$4::jsonb,$5)",
      [ownerId, r.id, r.revision, JSON.stringify(r), r.commitSequence],
    );
  }
  const binding = {
    ownerId: sourceOwnerId,
    scope: "work",
    target,
    termsHash: handoverTermsHash(terms),
    originalResponsibleHash: handoverOriginalResponsibleHash(terms.responsible),
    member,
    effectiveAt,
    releaseCriterion: criterion,
  };
  const payload: HandoverBusinessPayload = {
    policyVersion: "handover-business-evidence-1",
    receiptId: randomUUID(),
    issuerId: "issuer",
    keyId: "issuer-key",
    ownerId: sourceOwnerId,
    scope: "work",
    target,
    termsHash: binding.termsHash,
    originalResponsibleHash: binding.originalResponsibleHash,
    member,
    effectiveAt,
    issuedAt: iso(-1000),
    expiresAt: iso(600000),
    acceptance: {
      effect: "accept_new_obligation",
      principalId: "acceptor",
      acceptedAt: iso(-1000),
    },
  };
  const raw = Buffer.from(
    JSON.stringify(
      {
        payload,
        signature: sign(
          null,
          handoverBusinessSigningBytes(payload),
          issuer.privateKey,
        ).toString("base64url"),
      },
      null,
      2,
    ),
  );
  const authority = {
    ...binding,
    releaseCriterionHash: handoverReleaseCriterionHash(criterion),
    issuerId: payload.issuerId,
    keyId: payload.keyId,
    policyVersion: "handover-business-authority-1" as const,
    publicKey: pub(issuer),
    revision: 1,
    validFrom: iso(-60000),
    expiresAt: iso(3600000),
    revoked: false,
    bindings: [
      {
        role: "accept_new_obligation" as const,
        principalId: "acceptor",
        member,
      },
    ],
  };
  Reflect.deleteProperty(authority, "releaseCriterion");
  const lifecycle = {
    policyVersion: "handover-business-lifecycle-1" as const,
    ownerId: sourceOwnerId,
    issuerId: payload.issuerId,
    receiptId: payload.receiptId,
    payloadDigest: hash(payload),
    sequence: 1,
    checkedAt: iso(0),
    validUntil: iso(30000),
    revoked: false,
  };
  const data: BusinessSourceData = {
    policyVersion: "handover-business-source-1",
    qualification: "snapshot_description_only",
    originalBase64: raw.toString("base64"),
    originalDigest: createHash("sha256").update(raw).digest("hex"),
    payloadDigest: hash(payload),
    binding,
    authority,
    lifecycle,
    controls: {
      authority: {
        key: businessControlKey(authority),
        anchor: "a".repeat(64),
        version: 1,
        digest: hash(authority),
      },
      lifecycle: {
        key: businessControlKey({ receiptId: payload.receiptId }),
        anchor: "b".repeat(64),
        version: 1,
        digest: hash({ ...lifecycle, checkedAt: null, validUntil: null }),
      },
    },
    acceptedAt: iso(0),
    validUntil: iso(30000),
  };
  const save = async () =>
    db.query(
      "INSERT INTO pcl_handover_business_sources(owner_id,dataset_id,id,scope,issuer_id,receipt_key,status,data) VALUES($1,'default',$2,'work','issuer',$3,'stored',$4::jsonb) ON CONFLICT(owner_id,dataset_id,id) DO UPDATE SET data=EXCLUDED.data",
      [
        ownerId,
        sourceId,
        businessReceiptKey(payload.issuerId, payload.receiptId),
        JSON.stringify(data),
      ],
    );
  await save();
  const currentPerson = (
    await db.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(o)-'owner_id'-'dataset_id' AS row FROM pcl_objects o WHERE owner_id=$1 AND dataset_id='default' AND id='person'",
      [ownerId],
    )
  ).rows[0].row;
  if (
    Array.isArray(currentPerson.source_evidence) &&
    !currentPerson.source_evidence.length
  )
    delete currentPerson.source_evidence;
  const parties: DirectoryParty[] = [
    {
      scope: "work",
      member,
      recordHash: hash(currentPerson),
      issuerId: "issuer",
      principalId: "acceptor",
      keyId: "personal-key",
      publicKey: pub(personKey),
      roles: ["person_identity", "accept_obligation"],
    },
  ];
  const key = {
    ownerId,
    connectionId: "origin",
    issuerId: "issuer",
    keyId: "issuer-key",
    publicKey: pub(issuer),
    acceptedFrom: iso(-120000),
    acceptedThrough: iso(3600000),
    trust: "historical_material_only",
  };
  const env = {
    CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS: JSON.stringify([key]),
  };
  const input = {
    ownerId,
    datasetId: "default",
    sourceOwnerId,
    connectionId: "origin",
    parties,
    env,
  };
  return {
    ownerId,
    sourceOwnerId,
    sourceId,
    payload,
    data,
    parties,
    key,
    env,
    input,
    save,
    collect: () => collectMaterialBindings(db, input),
  };
}
it("exact actual SQL material and two histories bind issuer declaration without equating it to a personal signature", async () => {
  const f = await fixture(),
    result = await f.collect();
  expect(result?.bindings).toHaveLength(1);
  expect(result?.bindings[0]).toMatchObject({
    signatureKind: "issuer_attestation",
    purpose: "historical_issuer_acceptance_binding_only",
    sourceId: f.sourceId,
    sourceOwnerId: f.sourceOwnerId,
    principalId: "acceptor",
    member: f.payload.member,
  });
  expect(pub(issuer)).not.toBe(pub(personKey));
  expect(JSON.stringify(result)).not.toContain("合成原计划");
  expect(JSON.stringify(result)).not.toContain("originalBase64");
  expect(f.data.acceptedAt).toBe(at.toISOString());
  expect(f.data.validUntil).toBe(new Date(at.getTime() + 30000).toISOString());
});
it.each(["principalId", "member", "scope", "role", "issuer"])(
  "directory %s cannot replace the exact signed party",
  async (kind) => {
    const f = await fixture();
    if (kind === "principalId") f.parties[0].principalId = "other";
    if (kind === "member") f.parties[0].member.revision++;
    if (kind === "scope") f.parties[0].scope = "personal";
    if (kind === "role") f.parties[0].roles = ["person_identity"];
    if (kind === "issuer") f.parties[0].issuerId = "other";
    await expect(f.collect()).rejects.toMatchObject({
      code: "portable_material_party_unbound",
    });
  },
);
it.each([
  "publicKey",
  "keyId",
  "issuerId",
  "ownerId",
  "connectionId",
  "acceptedFrom",
  "acceptedThrough",
  "privateKey",
  "extra",
  "duplicate",
])("explicit issuer trust %s fails closed", async (kind) => {
  const f = await fixture(),
    k: Record<string, unknown> = { ...f.key };
  if (kind === "publicKey") k.publicKey = pub(personKey);
  else if (kind === "privateKey")
    k.publicKey = issuer.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString();
  else if (kind === "acceptedFrom") k.acceptedFrom = at.toISOString();
  else if (kind === "acceptedThrough") k.acceptedThrough = at.toISOString();
  else if (kind === "extra") k.token = "forbidden";
  else if (kind !== "duplicate") k[kind] = "other";
  f.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify(
    kind === "duplicate" ? [k, k] : [k],
  );
  await expect(f.collect()).rejects.toThrow();
});
it.each(["target", "member", "scope", "missing", "shape"])(
  "actual object history %s is independently required",
  async (kind) => {
    const f = await fixture();
    if (kind === "missing")
      await db.query(
        "DELETE FROM pcl_object_versions WHERE owner_id=$1 AND object_id='person'",
        [f.ownerId],
      );
    else
      await db.query(
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,$2::text[],$3::jsonb) WHERE owner_id=$1 AND object_id=$4",
        [
          f.ownerId,
          kind === "scope"
            ? ["scope"]
            : kind === "shape"
              ? ["unexpected"]
              : kind === "member"
                ? ["payload", "entityType"]
                : ["payload", "terms", "deliverable"],
          JSON.stringify(
            kind === "scope"
              ? "personal"
              : kind === "member"
                ? "project"
                : "changed",
          ),
          kind === "target" ? "future" : "person",
        ],
      );
    await expect(f.collect()).rejects.toThrow();
  },
);
it("source account in original signature cannot be rebound to the recipient account", async () => {
  const f = await fixture();
  f.input.sourceOwnerId = f.ownerId;
  await expect(f.collect()).rejects.toThrow();
});
it("missing source trust disables new bindings rather than retroactively granting them", async () => {
  const f = await fixture();
  expect(materialKeys({}, f.ownerId, "origin")).toBeNull();
  expect(await collectMaterialBindings(db, { ...f.input, env: {} })).toBeNull();
});
it("same principal explicitly listed with two personal keys is complete, not a duplicate issuer signature", async () => {
  const f = await fixture();
  f.parties.push({
    ...f.parties[0],
    keyId: "personal-key-2",
    publicKey: pub(issuer),
  });
  expect((await f.collect())?.bindings).toHaveLength(1);
});
it("edited original bytes cannot be authenticated by recomputing only metadata hashes", async () => {
  const f = await fixture();
  const v = JSON.parse(Buffer.from(f.data.originalBase64, "base64").toString());
  v.payload.acceptance.principalId = "other";
  const raw = Buffer.from(JSON.stringify(v));
  f.data.originalBase64 = raw.toString("base64");
  f.data.originalDigest = createHash("sha256").update(raw).digest("hex");
  f.data.payloadDigest = hash(v.payload);
  await f.save();
  await expect(f.collect()).rejects.toThrow();
});
it("a retired original material remains a historical association without rewriting its status or first window", async () => {
  const f = await fixture();
  await db.query(
    "UPDATE pcl_handover_business_sources SET status='retired' WHERE owner_id=$1",
    [f.ownerId],
  );
  expect((await f.collect())?.bindings).toHaveLength(1);
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_handover_business_sources WHERE owner_id=$1",
        [f.ownerId],
      )
    ).rows[0].status,
  ).toBe("retired");
});
it("same-version current person rewrite cannot be substituted for the original historical person", async () => {
  const f = await fixture();
  await db.query(
    "UPDATE pcl_objects SET payload=jsonb_set(payload,'{label}','\"another person\"') WHERE owner_id=$1 AND id='person'",
    [f.ownerId],
  );
  const row = (
    await db.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(o)-'owner_id'-'dataset_id' AS row FROM pcl_objects o WHERE owner_id=$1 AND id='person'",
      [f.ownerId],
    )
  ).rows[0].row;
  if (Array.isArray(row.source_evidence) && !row.source_evidence.length)
    delete row.source_evidence;
  f.parties[0].recordHash = hash(row);
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_party_unbound",
  });
});
it("a directory person raw-row digest cannot be self-replaced independently of the database", async () => {
  const f = await fixture();
  f.parties[0].recordHash = "d".repeat(64);
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_party_unbound",
  });
});
it("historical commit sequence is independently compared with the actual SQL version row", async () => {
  const f = await fixture();
  await db.query(
    "UPDATE pcl_object_versions SET commit_sequence=99 WHERE owner_id=$1 AND object_id='future'",
    [f.ownerId],
  );
  await expect(f.collect()).rejects.toThrow();
});
it.each(["standard", "amendment", "amendment_effect"])(
  "unsupported %s material blocks the complete set instead of returning only accepted rows",
  async (kind) => {
    const f = await fixture();
    if (kind === "standard")
      await db.query(
        "INSERT INTO pcl_handover_standard_sources(owner_id,dataset_id,id,scope,issuer_id,standard_key,status,data) VALUES($1,'default',$2,'work','issuer','key','stored','{}')",
        [f.ownerId, `stdsource_${randomUUID()}`],
      );
    else if (kind === "amendment")
      await db.query(
        "INSERT INTO pcl_acceptance_amendment_sources(owner_id,dataset_id,id,scope,issuer_id,history_key,parent_source_id,history_refs,data) VALUES($1,'default',$2,'work','issuer','key',$3,'[]','{}')",
        [f.ownerId, `amsource_${randomUUID()}`, f.sourceId],
      );
    else
      await db.query(
        "INSERT INTO pcl_acceptance_amendment_effects(owner_id,dataset_id,id,scope,history_key,source_id,future_id,status,data) VALUES($1,'default',$2,'work','key',$3,'future','active','{}')",
        [f.ownerId, `ameffect_${randomUUID()}`, f.sourceId],
      );
    await expect(f.collect()).rejects.toMatchObject({
      code: "portable_material_domain_pending",
    });
  },
);
it("257 actual material rows reject before any partial result is returned", async () => {
  const f = await fixture();
  await db.query(
    "INSERT INTO pcl_handover_business_sources(owner_id,dataset_id,id,scope,issuer_id,receipt_key,status,data) SELECT $1,'default','bizsource_'||n,'work','issuer','receipt-'||n,'stored','{}'::jsonb FROM generate_series(1,256) n",
    [f.ownerId],
  );
  await expect(f.collect()).rejects.toMatchObject({
    status: 413,
    code: "portable_material_capacity",
  });
});
it("a retained Memory source reference without its original body cannot produce an empty complete binding set", async () => {
  const f = await fixture();
  const evidence = sourceReference(f);
  await db.query(
    "UPDATE pcl_objects SET source_evidence=$2::jsonb WHERE owner_id=$1 AND id='future'",
    [f.ownerId, JSON.stringify([evidence])],
  );
  await db.query(
    "DELETE FROM pcl_handover_business_sources WHERE owner_id=$1",
    [f.ownerId],
  );
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_reference_unbound",
  });
});

function sourceReference(f: Awaited<ReturnType<typeof fixture>>) {
  return {
    kind: "business_source",
    sourceId: f.sourceId,
    originalDigest: f.data.originalDigest,
    payloadDigest: f.data.payloadDigest,
    issuerId: f.payload.issuerId,
    claim: "accept_new_obligation",
    principalId: f.payload.acceptance!.principalId,
    acceptedAt: f.payload.acceptance!.acceptedAt,
    effectiveAt: f.payload.effectiveAt,
    target: f.payload.target,
    member: f.payload.member,
    differentDecision: { objectId: "different", revision: 1 },
    termsHash: f.payload.termsHash,
    originalResponsibleHash: f.payload.originalResponsibleHash,
    controls: f.data.controls,
    observedAt: f.data.acceptedAt,
    validUntil: f.data.validUntil,
  };
}

it.each(["current", "history"])(
  "complete %s Memory references bind the signed material and reject changed signed fields",
  async (plane) => {
    const f = await fixture();
    const evidence = sourceReference(f);
    const write = async () => {
      if (plane === "current")
        await db.query(
          "UPDATE pcl_objects SET source_evidence=$2::jsonb WHERE owner_id=$1 AND id='future'",
          [f.ownerId, JSON.stringify([evidence])],
        );
      else
        await db.query(
          "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{sourceEvidence}',$2::jsonb) WHERE owner_id=$1 AND object_id='future'",
          [f.ownerId, JSON.stringify([evidence])],
        );
    };
    await write();
    expect((await f.collect())?.bindings).toHaveLength(1);
    evidence.principalId = "different-principal";
    await write();
    await expect(f.collect()).rejects.toMatchObject({
      code: "portable_material_reference_unbound",
    });
  },
);
it("history-only retained references still require the actual original body", async () => {
  const f = await fixture();
  await db.query(
    "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{sourceEvidence}',$2::jsonb) WHERE owner_id=$1 AND object_id='future'",
    [f.ownerId, JSON.stringify([sourceReference(f)])],
  );
  await db.query(
    "DELETE FROM pcl_handover_business_sources WHERE owner_id=$1",
    [f.ownerId],
  );
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_reference_unbound",
  });
});
it("malformed retained Memory evidence is rejected instead of omitted", async () => {
  const f = await fixture();
  await db.query(
    "UPDATE pcl_objects SET source_evidence='{}'::jsonb WHERE owner_id=$1 AND id='future'",
    [f.ownerId],
  );
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_reference_unbound",
  });
});

async function standardRoleFixture(samePerson = false) {
  const f = await fixture(),
    root = generateKeyPairSync("ed25519"),
    iso = (d = 0) => new Date(at.getTime() + d).toISOString();
  const criterion = f.data.binding.releaseCriterion!;
  f.payload.originalRelease = {
    effect: "release_original_obligation",
    principalId: samePerson ? "declarer" : "releaser",
    criterion,
    criterionHash: handoverReleaseCriterionHash(criterion),
    condition: "condition_satisfied",
    satisfiedAt: iso(-1000),
    evidence: [
      {
        sourceId: "condition-proof",
        revision: 1,
        digest: "a".repeat(64),
        statement: "【合成】来源条件声明",
      },
    ],
  };
  f.data.authority.bindings.push({
    role: "release_original_obligation",
    principalId: f.payload.originalRelease.principalId,
    originalResponsibleHash: f.payload.originalResponsibleHash,
    criterionHash: f.payload.originalRelease.criterionHash,
  });
  const raw = Buffer.from(
    JSON.stringify({
      payload: f.payload,
      signature: sign(
        null,
        handoverBusinessSigningBytes(f.payload),
        issuer.privateKey,
      ).toString("base64url"),
    }),
  );
  f.data.originalBase64 = raw.toString("base64");
  f.data.originalDigest = createHash("sha256").update(raw).digest("hex");
  f.data.payloadDigest = hash(f.payload);
  f.data.lifecycle.payloadDigest = f.data.payloadDigest;
  f.data.controls.authority.digest = hash(f.data.authority);
  f.data.controls.lifecycle.digest = hash({
    ...f.data.lifecycle,
    checkedAt: null,
    validUntil: null,
  });
  await f.save();
  const roles: z.infer<typeof historicalMaterialRoleSchema>[] = [];
  for (const [i, principalId, role] of [
    [3, "declarer", "declare_standard"],
    [4, "releaser", "release_original_obligation"],
  ] as const) {
    if (samePerson && role === "release_original_obligation") {
      f.parties.find((p) => p.principalId === "declarer")!.roles.push(role);
      roles.push({ ...roles[0], role });
      continue;
    }
    const record = structuredClone(
      (
        await db.query<{ snapshot: MemoryRecord }>(
          "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND object_id='person'",
          [f.ownerId],
        )
      ).rows[0].snapshot,
    );
    record.id = principalId;
    record.commitSequence = i;
    await db.query(
      "INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence) VALUES($1,'default',$2,'work',1,$3::jsonb,'[]','[]',$4)",
      [f.ownerId, principalId, JSON.stringify(record.payload), i],
    );
    await db.query(
      "INSERT INTO pcl_object_versions(owner_id,dataset_id,object_id,revision,snapshot,commit_sequence) VALUES($1,'default',$2,1,$3::jsonb,$4)",
      [f.ownerId, principalId, JSON.stringify(record), i],
    );
    const current = (
      await db.query<{ row: Record<string, unknown> }>(
        "SELECT to_jsonb(o)-'owner_id'-'dataset_id' AS row FROM pcl_objects o WHERE owner_id=$1 AND id=$2",
        [f.ownerId, principalId],
      )
    ).rows[0].row;
    delete current.source_evidence;
    const party: DirectoryParty = {
      ...f.parties[0],
      principalId,
      member: { objectId: principalId, revision: 1 },
      recordHash: hash(current),
      keyId: `person-${i}`,
      publicKey: pub(generateKeyPairSync("ed25519")),
      roles: ["person_identity", role],
    };
    f.parties.push(party);
    roles.push({
      ownerId: f.ownerId,
      connectionId: "origin",
      issuerId: f.payload.issuerId,
      scope: "work",
      principalId,
      role,
      member: party.member,
      recordHash: party.recordHash,
      validFrom: iso(-60000),
      validUntil: iso(3600000),
      trust: "historical_principal_role_only",
    });
  }
  Reflect.set(
    f.env,
    "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
    JSON.stringify(roles),
  );
  f.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify([
    f.key,
    { ...f.key, signingDomain: "release_standard", publicKey: pub(root) },
  ]);
  const addStandard = async (revision = 1) => {
    const source = {
      connectionId: "standard-origin",
      issuerId: f.payload.issuerId,
      baseUrl: "https://standard.example.test/source/",
      controlPublicKey: pub(root),
    };
    const query = {
      ...f.data.binding,
      issuerId: f.payload.issuerId,
      keyId: f.payload.keyId,
      releaseCriterionHash: f.payload.originalRelease!.criterionHash,
      completionCriterionHash: handoverReleaseCriterionHash("合成标准"),
    };
    Reflect.deleteProperty(query, "releaseCriterion");
    const standard = releaseStandardSchema.parse({
      ...query,
      policyVersion: "handover-release-standard-1",
      role: "declare_original_release_standard",
      declarerPrincipalId: "declarer",
      releasePrincipalId: f.payload.originalRelease!.principalId,
      criterion,
      revision,
      validFrom: iso(-2000),
      expiresAt: iso(3600000),
      checkedAt: iso(),
      validUntil: iso(30000),
      revoked: false,
    });
    const payload = {
      policyVersion: "handover-release-standard-control-1",
      connectionId: source.connectionId,
      issuerId: f.payload.issuerId,
      plane: "authority",
      query,
      challenge: randomUUID(),
      issuedAt: iso(),
      expiresAt: iso(30000),
      data: standard,
    };
    const raw = Buffer.from(
      JSON.stringify({
        payload,
        signature: sign(
          null,
          releaseStandardSigningBytes(payload),
          root.privateKey,
        ).toString("base64url"),
      }),
    );
    const data = validateStandardSourceData({
      policyVersion: "handover-standard-source-1",
      qualification: "snapshot_description_only",
      originalBase64: raw.toString("base64"),
      originalDigest: createHash("sha256").update(raw).digest("hex"),
      payloadDigest: hash(payload),
      source,
      control: {
        key: releaseStandardControlKey(query),
        anchor: hash({
          ...source,
          policy: "handover-release-standard-control-1",
        }),
        version: revision,
        digest: releaseStandardContentHash(standard),
      },
      acceptedAt: iso(),
      validUntil: iso(10000),
    });
    const sourceId = `stdsource_${randomUUID()}`;
    await db.query(
      "INSERT INTO pcl_handover_standard_sources(owner_id,dataset_id,id,scope,issuer_id,standard_key,status,data) VALUES($1,'default',$2,'work',$3,$4,'stored',$5::jsonb)",
      [
        f.ownerId,
        sourceId,
        f.payload.issuerId,
        standardReplayKey(f.payload.issuerId, data.control.key, revision),
        JSON.stringify(data),
      ],
    );
    return { sourceId, data, standard };
  };
  return { ...f, roles, iso, root, standard: await addStandard(), addStandard };
}
it("standard roles: two distinct historical role people and separate issuer roots bind both actual materials", async () => {
  const f = await standardRoleFixture(),
    result = await f.collect();
  expect(result?.policyVersion).toBe("portable-material-role-bindings-2");
  expect(result?.bindings).toHaveLength(2);
  expect(
    result?.bindings.find((b) => b.sourceId === f.standard.sourceId),
  ).toMatchObject({
    sourceKind: "standard",
    roles: [
      {
        role: "declare_standard",
        principalId: "declarer",
        member: { objectId: "declarer", revision: 1 },
      },
      {
        role: "release_original_obligation",
        principalId: "releaser",
        member: { objectId: "releaser", revision: 1 },
      },
    ],
  });
  expect(result?.bindings.find((b) => b.sourceId === f.sourceId)).toMatchObject(
    {
      sourceKind: "business",
      roles: [
        { role: "accept_obligation", principalId: "acceptor" },
        { role: "release_original_obligation", principalId: "releaser" },
      ],
      standard: { sourceId: f.standard.sourceId },
    },
  );
});
it.each([
  "absent",
  "empty",
  "duplicate",
  "crossPerson",
  "wrongHash",
  "lateFrom",
  "earlyUntil",
  "currentRoleMissing",
])("standard roles: %s historical binding cannot be inferred", async (kind) => {
  const f = await standardRoleFixture();
  expect((await f.collect())?.bindings).toHaveLength(2);
  if (kind === "absent")
    Reflect.deleteProperty(f.env, "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES");
  if (kind === "empty") f.roles.length = 0;
  if (kind === "duplicate") f.roles.push({ ...f.roles[0] });
  if (kind === "crossPerson") f.roles[1].principalId = f.roles[0].principalId;
  if (kind === "wrongHash") f.roles[0].recordHash = "e".repeat(64);
  if (kind === "lateFrom") f.roles[0].validFrom = f.iso(1);
  if (kind === "earlyUntil") f.roles[0].validUntil = f.iso(-1);
  if (kind === "currentRoleMissing")
    f.parties.find((p) => p.principalId === "declarer")!.roles = [
      "person_identity",
    ];
  if (kind !== "absent")
    Reflect.set(
      f.env,
      "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
      JSON.stringify(f.roles),
    );
  await expect(f.collect()).rejects.toThrow();
});
it("standard roles: a business issuer key cannot substitute the independently pinned standard root", async () => {
  const f = await standardRoleFixture();
  f.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify([
    f.key,
    { ...f.key, signingDomain: "release_standard" },
  ]);
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_issuer_untrusted",
  });
});
it("standard roles: two compatible complete standards are ambiguous rather than latest-selected", async () => {
  const f = await standardRoleFixture();
  await f.addStandard(2);
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_standard_ambiguous",
  });
});
it.each(["scope", "issuer_id", "standard_key"])(
  "standard roles: actual standard row %s is independently bound",
  async (field) => {
    const f = await standardRoleFixture();
    await db.query(
      `UPDATE pcl_handover_standard_sources SET ${field}='wrong' WHERE owner_id=$1`,
      [f.ownerId],
    );
    await expect(f.collect()).rejects.toThrow();
  },
);
it("standard roles: a missing standard never promotes a release-only assertion", async () => {
  const f = await standardRoleFixture();
  await db.query(
    "DELETE FROM pcl_handover_standard_sources WHERE owner_id=$1",
    [f.ownerId],
  );
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_standard_ambiguous",
  });
});
async function controlledStandardReferences(
  f: Awaited<ReturnType<typeof standardRoleFixture>>,
) {
  const standard = prepareStandardEvidenceReference(
    f.standard.sourceId,
    f.standard.data,
    f.standard.standard,
    f.standard.data.control,
    f.sourceOwnerId,
    "work",
    at,
    at.getTime() + 9000,
  );
  const release = prepareReleaseEvidenceReference(
    f.sourceId,
    f.data,
    standard,
    f.standard.data,
    f.sourceOwnerId,
    "work",
    at,
    at.getTime() + 9000,
  );
  return { standard, release };
}
it.each(["current", "history"])(
  "standard roles: full %s standard and release references are independently reconstructed",
  async (plane) => {
    const f = await standardRoleFixture(),
      r = await controlledStandardReferences(f);
    const write = async () =>
      plane === "current"
        ? db.query(
            "UPDATE pcl_objects SET source_evidence=$2::jsonb WHERE owner_id=$1 AND id='future'",
            [f.ownerId, JSON.stringify([r.standard, r.release])],
          )
        : db.query(
            "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{sourceEvidence}',$2::jsonb) WHERE owner_id=$1 AND object_id='future'",
            [f.ownerId, JSON.stringify([r.standard, r.release])],
          );
    await write();
    expect((await f.collect())?.bindings).toHaveLength(2);
    r.release.standard.sourceId = `stdsource_${randomUUID()}`;
    await write();
    await expect(f.collect()).rejects.toMatchObject({
      code: "portable_material_reference_unbound",
    });
  },
);
it.each([
  "declarerPrincipalId",
  "releasePrincipalId",
  "completionCriterionHash",
  "declaredAt",
])(
  "standard roles: retained standard %s cannot be independently rewritten",
  async (field) => {
    const f = await standardRoleFixture(),
      r = await controlledStandardReferences(f);
    Reflect.set(
      r.standard,
      field,
      field === "declaredAt"
        ? f.iso(-1)
        : field === "completionCriterionHash"
          ? "f".repeat(64)
          : "other-principal",
    );
    await db.query(
      "UPDATE pcl_objects SET source_evidence=$2::jsonb WHERE owner_id=$1 AND id='future'",
      [f.ownerId, JSON.stringify([r.standard])],
    );
    await expect(f.collect()).rejects.toMatchObject({
      code: "portable_material_reference_unbound",
    });
  },
);
it("standard roles: source body tampering is rejected even with recomputed outer JSON hashes", async () => {
  const f = await standardRoleFixture(),
    data = structuredClone(f.standard.data),
    parsed = JSON.parse(Buffer.from(data.originalBase64, "base64").toString());
  parsed.payload.data.declarerPrincipalId = "other";
  const bytes = Buffer.from(JSON.stringify(parsed));
  data.originalBase64 = bytes.toString("base64");
  data.originalDigest = createHash("sha256").update(bytes).digest("hex");
  data.payloadDigest = hash(parsed.payload);
  await db.query(
    "UPDATE pcl_handover_standard_sources SET data=$2::jsonb WHERE owner_id=$1",
    [f.ownerId, JSON.stringify(data)],
  );
  await expect(f.collect()).rejects.toThrow();
});

it("standard roles: a release-only original never fabricates acceptance and still binds the query member identity", async () => {
  const f = await standardRoleFixture();
  delete f.payload.acceptance;
  f.data.authority.bindings = f.data.authority.bindings.filter(
    (b) => b.role !== "accept_new_obligation",
  );
  const raw = Buffer.from(
    JSON.stringify({
      payload: f.payload,
      signature: sign(
        null,
        handoverBusinessSigningBytes(f.payload),
        issuer.privateKey,
      ).toString("base64url"),
    }),
  );
  f.data.originalBase64 = raw.toString("base64");
  f.data.originalDigest = createHash("sha256").update(raw).digest("hex");
  f.data.payloadDigest = hash(f.payload);
  f.data.lifecycle.payloadDigest = f.data.payloadDigest;
  f.data.controls.authority.digest = hash(f.data.authority);
  f.data.controls.lifecycle.digest = hash({
    ...f.data.lifecycle,
    checkedAt: null,
    validUntil: null,
  });
  await f.save();
  const result = await f.collect();
  expect(result?.bindings.find((b) => b.sourceId === f.sourceId)).toMatchObject(
    {
      roles: [{ role: "release_original_obligation", principalId: "releaser" }],
    },
  );
  await db.query(
    "UPDATE pcl_objects SET payload=jsonb_set(payload,'{label}','\"rewritten query person\"') WHERE owner_id=$1 AND id='person'",
    [f.ownerId],
  );
  const current = (
    await db.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(o)-'owner_id'-'dataset_id' AS row FROM pcl_objects o WHERE owner_id=$1 AND id='person'",
      [f.ownerId],
    )
  ).rows[0].row;
  delete current.source_evidence;
  f.parties[0].recordHash = hash(current);
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_party_unbound",
  });
});

it("standard roles: one principal may hold two explicitly configured roles for the exact same person", async () => {
  const f = await standardRoleFixture(true),
    r = await f.collect();
  expect(
    r?.bindings.find((b) => b.sourceId === f.standard.sourceId),
  ).toMatchObject({
    roles: [
      {
        role: "declare_standard",
        principalId: "declarer",
        member: { objectId: "declarer", revision: 1 },
      },
      {
        role: "release_original_obligation",
        principalId: "declarer",
        member: { objectId: "declarer", revision: 1 },
      },
    ],
  });
});
it("standard roles: the same person and principal still cannot infer an unconfigured second role", async () => {
  const f = await standardRoleFixture(true);
  expect((await f.collect())?.bindings).toHaveLength(2);
  Reflect.set(
    f.env,
    "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
    JSON.stringify(
      f.roles.filter((r) => r.role !== "release_original_obligation"),
    ),
  );
  await expect(f.collect()).rejects.toMatchObject({
    code: "portable_material_historical_role_unbound",
  });
});

it.each([undefined, "", "true", "two-roles-v2"])(
  "amendment material mode remains explicitly closed for %s",
  (mode) => {
    const env =
      mode === undefined
        ? {}
        : { CONTEXT_LAYER_PORTABILITY_MATERIAL_AMENDMENTS: mode };
    if (mode === undefined) expect(materialAmendmentMode(env)).toBe(false);
    else expect(() => materialAmendmentMode(env)).toThrow();
  },
);
it.each(["keys", "roles"])(
  "amendment material mode requires explicit %s configuration",
  (missing) => {
    const env: Record<string, string> = {
      CONTEXT_LAYER_PORTABILITY_MATERIAL_AMENDMENTS: "two-roles-v1",
      CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS: "[]",
      CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES: "[]",
    };
    delete env[
      missing === "keys"
        ? "CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS"
        : "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES"
    ];
    expect(() => materialAmendmentMode(env)).toThrow();
  },
);
it("amendment material signing domains remain independently unique and preserve the original signing identity", async () => {
  const f = await fixture();
  const keys = JSON.parse(f.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS!);
  f.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify([
    ...keys,
    ...["amendment_control", "amendment_issuer"].map((signingDomain) => ({
      ...keys[0],
      signingDomain,
    })),
  ]);
  expect(materialKeys(f.input.env, f.ownerId, "origin")).toHaveLength(3);
  const duplicate = JSON.parse(
    f.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS,
  );
  duplicate.push({ ...duplicate[1] });
  f.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS =
    JSON.stringify(duplicate);
  expect(() => materialKeys(f.input.env, f.ownerId, "origin")).toThrow();
});

async function personVersionFixture(last = 2) {
  const f = await fixture();
  const old = (
    await db.query<{ snapshot: MemoryRecord }>(
      "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND object_id='person' AND revision=1",
      [f.ownerId],
    )
  ).rows[0].snapshot;
  let current = old;
  for (let revision = 2; revision <= last; revision++) {
    current = {
      ...structuredClone(old),
      revision,
      commitSequence: revision + 2,
    };
    if (current.payload.kind !== "entity") throw Error("person");
    current.payload.label = `合成人物版本${revision}`;
    await db.query(
      "INSERT INTO pcl_object_versions(owner_id,dataset_id,object_id,revision,snapshot,commit_sequence) VALUES($1,'default','person',$2,$3::jsonb,$4)",
      [f.ownerId, revision, JSON.stringify(current), current.commitSequence],
    );
  }
  await db.query(
    "UPDATE pcl_objects SET revision=$2,payload=$3::jsonb,commit_sequence=$4 WHERE owner_id=$1 AND id='person'",
    [f.ownerId, last, JSON.stringify(current.payload), current.commitSequence],
  );
  const rows = (
    await db.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(v)-'owner_id'-'dataset_id' AS row FROM pcl_object_versions v WHERE owner_id=$1 AND object_id='person' ORDER BY revision",
      [f.ownerId],
    )
  ).rows.map((r) => r.row);
  const mapping = {
    ownerId: f.ownerId,
    connectionId: "origin",
    sourceOwnerId: f.sourceOwnerId,
    issuerId: "issuer",
    scope: "work",
    principalId: "acceptor",
    historicalMember: { objectId: "person", revision: 1 },
    historicalRecordHash: hash(personSnapshotRow(old)),
    currentMember: { objectId: "person", revision: last },
    currentRecordHash: hash(personSnapshotRow(current)),
    chainHash: hash(rows),
    trust: "historical_same_person_revision_only",
  };
  f.parties[0].member = mapping.currentMember;
  f.parties[0].recordHash = mapping.currentRecordHash;
  const env = {
    ...f.input.env,
    CONTEXT_LAYER_PORTABILITY_MATERIAL_AMENDMENTS: "two-roles-v1",
    CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES: "[]",
    CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS: JSON.stringify([
      mapping,
    ]),
  };
  const input = { ...f.input, env };
  return {
    ...f,
    input,
    mapping,
    old,
    current,
    collect: () => collectMaterialBindings(db, input),
    setMapping: (m: unknown) => {
      env.CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS =
        JSON.stringify(m);
    },
  };
}
it("person version association consumes an explicit contiguous chain without changing original signed references", async () => {
  const f = await personVersionFixture(3),
    r = await f.collect();
  expect(r).toMatchObject({
    policyVersion: "portable-material-role-bindings-4",
    personVersions: [f.mapping],
    bindings: [
      expect.objectContaining({
        member: { objectId: "person", revision: 1 },
        roles: [
          expect.objectContaining({
            member: { objectId: "person", revision: 1 },
          }),
        ],
      }),
    ],
  });
  expect(f.data.binding.member).toEqual({ objectId: "person", revision: 1 });
  const original = (
    await db.query<{ data: BusinessSourceData }>(
      "SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1",
      [f.ownerId],
    )
  ).rows[0].data;
  expect(original).toEqual(f.data);
});
it.each([
  "missing",
  "empty",
  "different-source",
  "different-principal",
  "historical hash",
  "current hash",
  "chain hash",
])(
  "person version association rejects %s mapping without selecting the latest person",
  async (fault) => {
    const f = await personVersionFixture();
    if (fault === "missing")
      Reflect.deleteProperty(
        f.input.env,
        "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
      );
    else if (fault === "empty") f.setMapping([]);
    else {
      const m = structuredClone(f.mapping);
      if (fault === "different-source") m.sourceOwnerId = randomUUID();
      if (fault === "different-principal") m.principalId = "other";
      if (fault === "historical hash") m.historicalRecordHash = "a".repeat(64);
      if (fault === "current hash") m.currentRecordHash = "b".repeat(64);
      if (fault === "chain hash") m.chainHash = "c".repeat(64);
      f.setMapping([m]);
    }
    await expect(f.collect()).rejects.toMatchObject({ status: 409 });
  },
);
it.each([
  "gap",
  "SQL locator",
  "commit sequence",
  "scope",
  "person kind",
  "current row",
  "tombstone",
])(
  "person version association refuses actual %s mutation even with a recomputed chain hash",
  async (fault) => {
    const f = await personVersionFixture(3);
    expect(await f.collect()).toMatchObject({
      policyVersion: "portable-material-role-bindings-4",
    });
    let sql = "";
    if (fault === "gap")
      sql =
        "DELETE FROM pcl_object_versions WHERE owner_id=$1 AND object_id='person' AND revision=2";
    if (fault === "SQL locator")
      sql =
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{revision}','7') WHERE owner_id=$1 AND object_id='person' AND revision=2";
    if (fault === "commit sequence")
      sql =
        "UPDATE pcl_object_versions SET commit_sequence=1,snapshot=jsonb_set(snapshot,'{commitSequence}','1') WHERE owner_id=$1 AND object_id='person' AND revision=2";
    if (fault === "scope")
      sql =
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{scope}','\"personal\"') WHERE owner_id=$1 AND object_id='person' AND revision=2";
    if (fault === "person kind")
      sql =
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,entityType}','\"project\"') WHERE owner_id=$1 AND object_id='person' AND revision=2";
    if (fault === "current row")
      sql =
        "UPDATE pcl_objects SET payload=jsonb_set(payload,'{label}','\"different current person\"') WHERE owner_id=$1 AND id='person'";
    if (fault === "tombstone")
      sql =
        "INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) VALUES($1,'default','memory','person')";
    await db.query(sql, [f.ownerId]);
    const rows = (
      await db.query<{ row: unknown }>(
        "SELECT to_jsonb(v)-'owner_id'-'dataset_id' AS row FROM pcl_object_versions v WHERE owner_id=$1 AND object_id='person' ORDER BY revision",
        [f.ownerId],
      )
    ).rows.map((r) => r.row);
    f.setMapping([{ ...f.mapping, chainHash: hash(rows) }]);
    await expect(f.collect()).rejects.toBeDefined();
  },
);
it.each([
  "different ID",
  "same revision",
  "backward",
  "too many revisions",
  "extra",
  "duplicate",
  "conflicting current",
  "wrong trust",
  "oversize",
])("person version configuration strictly rejects %s", async (fault) => {
  const f = await personVersionFixture(),
    m = structuredClone(f.mapping);
  let entries: unknown[] = [m];
  if (fault === "different ID") m.currentMember.objectId = "alias";
  if (fault === "same revision") m.currentMember.revision = 1;
  if (fault === "backward") {
    m.historicalMember.revision = 3;
    m.currentMember.revision = 2;
  }
  if (fault === "too many revisions") m.currentMember.revision = 34;
  if (fault === "extra") Object.assign(m, { permission: "write" });
  if (fault === "duplicate") entries.push({ ...m });
  if (fault === "conflicting current")
    entries.push({
      ...m,
      historicalMember: { objectId: "person", revision: 2 },
      currentMember: { objectId: "person", revision: 3 },
    });
  if (fault === "wrong trust") m.trust = "same_name";
  if (fault === "oversize")
    entries = Array.from({ length: 129 }, (_, i) => ({
      ...m,
      principalId: `person-${i}`,
    }));
  f.setMapping(entries);
  expect(() =>
    personVersionConfiguration(
      f.input.env,
      f.ownerId,
      "origin",
      f.sourceOwnerId,
    ),
  ).toThrow();
});
