import { collectMaterialBindings } from "../src/server/context-layer/portable-material-bindings";
import { directoryPartySchema } from "../src/shared/portable-party-directory";
import {
  PortablePartyDirectoryService,
  directoryMembers,
} from "../src/server/context-layer/portable-party-directory";
import { PortableOriginSealsService } from "../src/server/context-layer/portable-origin-seals";
import { AmendmentMaterialsService } from "../src/server/context-layer/acceptance-amendment-materials";
import {
  amendmentFileBytes,
  matchedAmendmentOriginal,
  amendmentMatchesOriginal,
  matchedMaterials,
  matchedStoredMaterial,
  matchedConsumption,
  sendAmendmentStore,
  sendAmendmentConsumption,
} from "../src/shared/acceptance-amendment-material-client";
import NativeAmendedAcceptanceSupport, {
  NativeAmendedSupportHistory,
} from "../src/components/native-acceptance-amendment-support";
import { AmendmentStoreLocatorService } from "../src/server/context-layer/acceptance-amendment-store-locator";
import {
  amendmentStoreLocatorSchema,
  amendmentStoreLocatorResponseSchema,
} from "../src/shared/acceptance-amendment-store-locator";
import { amendmentCommandHash } from "../src/server/context-layer/acceptance-amendment-storage";
import {
  storeLocatorFromCommand,
  matchedStoreLocator,
} from "../src/shared/acceptance-amendment-store-client";
import {
  currentAmendedChoices,
  currentAmendedOriginal,
  amendedSupportCommandHash,
  matchedAmendedRegistration,
} from "../src/shared/acceptance-amendment-support-client";
import { amendmentStateDigest } from "../src/server/context-layer/acceptance-amendment-write-state";
import {
  AmendedSupportWorkbenchService,
  boundedAmendedWorkbenchResponse,
} from "../src/server/context-layer/acceptance-amendment-support-workbench";
import {
  amendedSupportChoicesRequestSchema,
  amendedSupportOriginalRequestSchema,
  amendedSupportChoicesResponseSchema,
  amendedSupportOriginalResponseSchema,
} from "../src/shared/acceptance-amendment-support-workbench";
import { AmendedAcceptanceSupportService } from "../src/server/context-layer/acceptance-amendment-supports";
import { OutcomeService } from "../src/server/context-layer/outcomes";
import * as amendmentRecord from "../src/server/context-layer/acceptance-amendment-record";
import { AcceptanceAmendmentReviewService } from "../src/server/context-layer/acceptance-amendment-review";
import {
  describeAcceptanceAmendmentEffect,
  compareAcceptanceAmendmentEffect,
  amendmentEffectSourceSchema,
  obligationAmendmentSchema,
  amendmentEventText,
} from "../src/server/context-layer/acceptance-amendment-effect";
import {
  validateAcceptanceAmendmentRecord,
  acceptanceAmendmentHistoryKey,
  type AcceptanceAmendmentRecord,
} from "../src/server/context-layer/acceptance-amendment-record";
import * as ownerRouting from "../src/server/owner-routing";
import * as amendmentMaterial from "../src/server/context-layer/acceptance-amendment-material";
import { HttpAcceptanceAmendmentProvider } from "../src/server/context-layer/acceptance-amendment-source";
import {
  amendmentControlSigningBytes,
  amendmentControlKey,
  amendmentControlQuery,
  amendmentAuthoritySchema,
  amendmentLifecycleSchema,
  encodeAmendmentControlEnvelope,
  type AmendmentControlEnvelope,
} from "../src/server/context-layer/acceptance-amendment-controls";
import {
  buildAcceptanceAmendmentBinding,
  acceptanceAmendmentSigningBytes,
  acceptanceAmendmentConsentSigningBytes,
  encodeAcceptanceAmendmentMaterial,
  type AcceptanceAmendmentPayload,
  type AcceptanceAmendmentContext,
} from "../src/server/context-layer/acceptance-amendment-material";
import NativeAcceptanceCorrection, {
  NativeCorrectionHistory,
} from "../src/components/native-acceptance-correction";
import {
  currentCorrectionMembers,
  currentCorrectionComparison,
  correctionLocated,
  correctionExpected,
  correctionSame,
} from "../src/shared/acceptance-correction-workbench";
import { DomainError } from "../src/server/core";
import { type AcceptanceCorrectionReview } from "../src/shared/acceptance-correction";
import { compareAcceptanceCorrection } from "../src/server/context-layer/acceptance-correction";
import {
  workspaceApi,
  WorkspaceApiError,
} from "../src/components/workspace-api";
import NativeAcceptanceSupport, {
  NativeSupportRegistrationHistory,
} from "../src/components/native-acceptance-support";
import {
  currentAcceptanceSupportReview,
  currentSupportChoices,
  currentSupportOriginal,
  supportRegistrationRejected,
} from "../src/shared/acceptance-support-review";
import type {
  AcceptanceSupportChoices,
  AcceptanceSupportReviewResult,
  AcceptanceSupportRegistration,
} from "../src/shared/acceptance-support";
import {
  boundedSupportReview,
  supportReviewResult,
} from "../src/server/context-layer/acceptance-support-review";
import { exactAcceptedObligation } from "../src/server/context-layer/acceptance-effect";
import { currentStandardEffectReview } from "../src/shared/standard-effect-review";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import NativeStandardEffect from "../src/components/native-standard-effect";
import { boundedStandardEffectResponse } from "../src/server/context-layer/standard-effect-preview";
import { StateService } from "../src/server/context-layer/state";
import { validateBusinessSourceData } from "../src/server/context-layer/business-source-record";
import { sourceEvidenceSchema } from "../src/server/context-layer/source-evidence-schema";
import {
  prepareReleaseEvidenceReference,
  validateReleaseEvidenceMaterial,
  releaseEvidenceCurrent,
  releaseEvidenceReferenceSchema,
} from "../src/server/context-layer/release-evidence";
import type { MemoryRecord } from "../src/shared/context-layer";
import {
  releaseStandardSchema,
  releaseStandardControlKey,
  releaseStandardContentHash,
} from "../src/server/context-layer/handover-release-standard";
import { prepareStandardEvidenceReference } from "../src/server/context-layer/standard-evidence";
import {
  HandoverQualificationService,
  qualifyHandoverSchema,
  qualificationDataSchema,
} from "../src/server/context-layer/handover-qualifications";
import { StandardSourceService } from "../src/server/context-layer/standard-sources";
import {
  validateStandardSourceData,
  standardReplayKey,
  readStandardOriginal,
} from "../src/server/context-layer/standard-source-record";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import {
  ensureAuthSchema,
  createSession,
  getSessionUser,
  sessionCookie,
  AuthError,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import {
  MemoryService,
  validPortableMemoryRecord,
} from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import {
  encodePortableZip,
  decodePortableZip,
} from "../src/server/context-layer/portable-zip";
import { BusinessSourceService } from "../src/server/context-layer/business-sources";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  HttpHandoverBusinessProvider,
  businessControlSigningBytes,
  HttpHandoverReleaseStandardProvider,
  releaseStandardSigningBytes,
} from "../src/server/context-layer/handover-source";
import {
  handoverBusinessSigningBytes,
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
  type HandoverBusinessPayload,
} from "../src/server/context-layer/handover-business-evidence";
import { handoverTermsHash } from "../src/server/context-layer/handover-evidence";
import { hash } from "../src/server/context-layer/common";
import {
  parseBundle,
  validateClosure,
  encode,
  splitRecords,
  sha,
  descriptorsForManifest,
  type PortableRecord,
  type Manifest,
} from "../src/server/context-layer/portable-format";
import type { Actor } from "../src/shared/types";
import type { PortableBundle } from "../src/shared/portability";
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
const confidence = {
  band: "medium" as const,
  reasons: ["合成完整业务材料测试"],
};
const limits = {
  maxRecords: 10000,
  metadataBytes: 16777216,
  mediaBytes: 67108864,
};
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
  await ensureOAuthSchema(db);
});
afterAll(async () => await db.close?.());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic',now())",
    [id, id + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["manage", "read"] };
  memory = new MemoryService(db);
});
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
      statement: "【合成】仅此scope明确不同主体",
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
  const fetcher = vi.fn<typeof fetch>(async (_url, options) => {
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
  });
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
    source,
    root,
    env,
    iso,
    now: () => new Date(at),
    setNow: (n: number) => (at = n),
  };
}
async function sourceCounts() {
  return (
    await db.query(
      "SELECT (SELECT count(*) FROM pcl_handover_business_sources) AS sources,(SELECT count(*) FROM pcl_handover_business_replays) AS replays",
    )
  ).rows[0];
}
function mutate(
  bundle: PortableBundle,
  change: (m: Manifest, records: PortableRecord[]) => void,
) {
  const p = parseBundle(bundle, limits),
    m = structuredClone(p.manifest),
    records = structuredClone(p.records);
  change(m, records);
  const files = splitRecords(records);
  m.files = files.map((f) => ({
    path: f.path,
    bytes: f.bytes.length,
    sha256: sha(f.bytes),
    records: (new TextDecoder().decode(f.bytes).match(/\n/g) ?? []).length,
  }));
  m.counts = Object.fromEntries(
    descriptorsForManifest(m).map(([type]) => [
      type,
      records.filter((r) => r.type === type).length,
    ]),
  );
  return { files: [{ path: "manifest.json", bytes: encode(m) }, ...files] };
}
it("stores exact signed bytes once; no Memory effect, duplicate cannot overwrite or extend", async () => {
  const p = await completeFixture(),
    s = p.service(),
    before = p.current.target.payload;
  const saved = await s.save(owner, p.input, p.raw());
  expect(saved).toMatchObject({
    status: "stored",
    permission: "none",
    canApply: false,
  });
  if (typeof saved.sourceId !== "string") throw Error();
  expect((await s.get(owner, saved.sourceId)).original).toEqual(
    new Uint8Array(p.raw()),
  );
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(before);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("current");
  p.setNow(p.now().getTime() + 1000);
  const duplicate = await s.save(owner, p.input, p.raw(0));
  expect(duplicate).toMatchObject({
    status: "already_stored",
    sourceId: saved.sourceId,
    validUntil: saved.validUntil,
  });
  expect((await s.get(owner, saved.sourceId)).original).toEqual(
    new Uint8Array(p.raw()),
  );
  expect(await sourceCounts()).toEqual({ sources: 1, replays: 1 });
});
it("pure matching Provider without authenticated durable controls cannot save", async () => {
  const p = await completeFixture();
  const s = p.service({
    providerFactory: () => ({
      authority: async () => p.authority,
      lifecycle: async () => p.lifecycle,
    }),
  });
  await expect(s.save(owner, p.input, p.raw())).rejects.toMatchObject({
    code: "business_source_control_unregistered",
  });
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("unconfigured provider and wrong exact binding make no source", async () => {
  const p = await completeFixture();
  expect(
    await p
      .service({ providerFactory: () => null })
      .save(owner, p.input, p.raw()),
  ).toMatchObject({ status: "unavailable" });
  await expect(
    p.service().save(owner, { ...p.input, writeEpoch: 2 }, p.raw()),
  ).rejects.toBeDefined();
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("post-insert session failure rolls back source and replay floor", async () => {
  const p = await completeFixture();
  const s = p.service({
    reauthorize: async (tx) => {
      const rows = await tx.query(
        "SELECT id FROM pcl_handover_business_sources",
      );
      if (rows.rows.length) throw new AuthError("synthetic revoked", 401);
    },
  });
  await expect(s.save(owner, p.input, p.raw())).rejects.toBeInstanceOf(
    AuthError,
  );
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("post-insert deadline change rolls back both records", async () => {
  const p = await completeFixture();
  const s = p.service({
    reauthorize: async (tx) => {
      if (
        (await tx.query("SELECT id FROM pcl_handover_business_sources")).rows
          .length
      )
        p.setNow(p.now().getTime() + 11000);
    },
  });
  await expect(s.save(owner, p.input, p.raw())).rejects.toMatchObject({
    code: "business_source_late",
  });
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("cancellation and bounded unavailable source never admit", async () => {
  const p = await completeFixture(),
    controller = new AbortController();
  controller.abort();
  await expect(
    p.service().save(owner, p.input, p.raw(), controller.signal),
  ).rejects.toBeDefined();
  const result = await p
    .service({
      timeoutMs: 10,
      providerFactory: () => ({
        authority: () => new Promise(() => {}),
        lifecycle: () => new Promise(() => {}),
      }),
    })
    .save(owner, p.input, p.raw());
  expect(result).toMatchObject({
    status: "blocked",
    reason: "source_unavailable",
  });
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("two concurrent admissions preserve one original source", async () => {
  const p = await completeFixture();
  const saved = await Promise.all([
    p.service().save(owner, p.input, p.raw()),
    p.service().save(owner, p.input, p.raw()),
  ]);
  expect(saved.map((r) => r.status).sort()).toEqual([
    "already_stored",
    "stored",
  ]);
  expect(await sourceCounts()).toEqual({ sources: 1, replays: 1 });
});
it("role withdrawal retires exact source and replay without changing responsibility", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  p.authority.revision = 2;
  p.authority.revoked = true;
  await p
    .provider()
    .authority(p.query, new AbortController().signal)
    .catch(() => {});
  expect((await s.get(owner, saved.sourceId)).status).toBe("retired");
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_replays")).rows[0]
      .status,
  ).toBe("retired");
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});
it("same-scope Memory commit retires qualification while preserving original source", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成新事实",
      text: p.f.text,
      attribution: "user",
      occurredAt: null,
    },
    sourceRefs: [
      { captureId: p.f.capture.entityId, revision: 1, quote: p.f.text },
    ],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  expect((await s.get(owner, saved.sourceId)).status).toBe("retired");
  expect((await s.get(owner, saved.sourceId)).original).toEqual(
    new Uint8Array(p.raw()),
  );
});
it("historical source exports schema26 and restores pending without installing trust or floor", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  expect(saved.status).toBe("stored");
  p.setNow(p.now().getTime() + 60000);
  const portability = new PortabilityService(db),
    bundle = await portability.export(owner),
    parsed = parseBundle(bundle, limits);
  expect(parsed.manifest.schema_version).toBe(26);
  const before = await sourceCounts();
  const run = await portability.restore(owner, bundle);
  expect(run).toMatchObject({ status: "lifecycle_pending", active: false });
  expect((await sourceCounts()).replays).toBe(before.replays);
  expect(
    (await db.query("SELECT count(*) AS n FROM pcl_handover_source_controls"))
      .rows[0].n,
  ).toBe(2);
  await expect(
    portability.restore(
      owner,
      mutate(bundle, (m) => {
        m.schema_version = 25;
      }),
    ),
  ).rejects.toBeDefined();
  await expect(
    portability.restore(
      owner,
      mutate(bundle, (_m, rows) => {
        const r = rows.find((r) => r.type === "pcl_handover_business_sources")!;
        (r.data.data as Record<string, unknown>).originalDigest = "0".repeat(
          64,
        );
      }),
    ),
  ).rejects.toBeDefined();
});
it("explicit deletion removes only this source; old package and receipt cannot revive it", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  const portability = new PortabilityService(db),
    bundle = await portability.export(owner);
  await s.delete(owner, saved.sourceId, 1);
  await expect(s.get(owner, saved.sourceId)).rejects.toMatchObject({
    status: 404,
  });
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_replays")).rows[0]
      .status,
  ).toBe("deleted");
  await expect(portability.restore(owner, bundle)).rejects.toBeDefined();
  expect(await s.save(owner, p.input, p.raw())).toMatchObject({
    status: "blocked",
    reason: "source_replay_retired",
  });
  expect((await memory.getMemory(owner, p.f.a.entityId)).revision).toBe(1);
  expect(
    parseBundle(await portability.export(owner), limits).manifest
      .schema_version,
  ).toBe(25);
});
it("owner HTTP requires verified session, strict bounded input, and current trusted configuration", async () => {
  const p = await completeFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  const session = await createSession(db, owner.ownerId),
    cookie = sessionCookie(session).split(";")[0];
  const path = "/v2/workspace/business-sources";
  const send = (
    method: string,
    suffix = "",
    body?: unknown,
    authenticated = true,
    raw?: string,
  ) =>
    handleApi(
      new Request("https://synthetic-native.example.test/api" + path + suffix, {
        method,
        headers: {
          "Content-Type": "application/json",
          Origin: "https://synthetic-native.example.test",
          ...(authenticated ? { Cookie: cookie } : {}),
        },
        ...(body !== undefined || raw !== undefined
          ? { body: raw ?? JSON.stringify(body) }
          : {}),
      }),
      path + suffix,
      db,
    );
  const body = { input: p.input, originalBase64: p.raw().toString("base64") };
  expect((await send("POST", "", body, false)).status).toBe(401);
  expect((await send("POST", "", { ...body, trust: [] })).status).toBe(400);
  expect(
    (await send("POST", "", undefined, true, '"' + "x".repeat(33000) + '"'))
      .status,
  ).toBe(413);
  for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
  vi.spyOn(globalThis, "fetch").mockImplementation(p.fetcher);
  const response = await send("POST", "", body);
  expect(response.status).toBe(200);
  const saved = await response.json();
  expect(saved.status).toBe("stored");
  expect(
    (await (await send("GET", "/" + saved.sourceId)).json()).originalBase64,
  ).toBe(body.originalBase64);
  expect(
    (await send("DELETE", "/" + saved.sourceId, { writeEpoch: 1 })).status,
  ).toBe(200);
});

it("another scope commit preserves qualification and client management is denied", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  const capture = await memory.ingestCapture(owner, {
    scope: "personal",
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】独立范围",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  await memory.commitMemory(owner, {
    scope: "personal",
    payload: {
      kind: "event",
      title: "合成独立事实",
      text: "【合成】独立范围",
      attribution: "user",
      occurredAt: null,
    },
    sourceRefs: [
      { captureId: capture.entityId, revision: 1, quote: "【合成】独立范围" },
    ],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  expect((await s.get(owner, saved.sourceId)).status).toBe("stored");
  await expect(
    s.get({ ...owner, clientId: "synthetic-client" }, saved.sourceId),
  ).rejects.toBeDefined();
});
it("different current control during the second network round refuses complete material", async () => {
  const p = await completeFixture();
  let round = 0;
  const original = p.fetcher.getMockImplementation()!;
  p.fetcher.mockImplementation(async (...args) => {
    round++;
    if (round === 3) p.authority.revision = 2;
    return original(...args);
  });
  await expect(p.service().save(owner, p.input, p.raw())).rejects.toMatchObject(
    { code: "business_source_controls_changed" },
  );
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("tampered original signature fails before material insertion", async () => {
  const p = await completeFixture(),
    packet = JSON.parse(p.raw().toString());
  packet.signature = "A".repeat(86);
  expect(
    await p.service().save(owner, p.input, Buffer.from(JSON.stringify(packet))),
  ).toMatchObject({ status: "blocked" });
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("same-instance owner mismatch refuses; foreign-instance ZIP stages pending material without trust", async () => {
  const p = await completeFixture();
  await p.service().save(owner, p.input, p.raw());
  const portability = new PortabilityService(db),
    bundle = await portability.export(owner),
    zip = encodePortableZip(bundle),
    decoded = decodePortableZip(zip);
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic restore owner')",
    [id, id + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  const second: Actor = {
    ownerId: id,
    scopes: ["all"],
    operations: ["manage", "read"],
  };
  await expect(portability.restore(second, decoded)).rejects.toMatchObject({
    code: "portable_origin_unverified",
  });
  const foreign = mutate(decoded, (m) => {
    m.originInstance = randomUUID();
    m.packageId = randomUUID();
  });
  const run = await portability.restore(
    second,
    decodePortableZip(encodePortableZip(foreign)),
  );
  expect(run).toMatchObject({ status: "lifecycle_pending", active: false });
  const stored = (
    await db.query<{
      data: { binding: { ownerId: string }; originalBase64: string };
    }>("SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1", [id])
  ).rows[0];
  expect(stored.data.binding.ownerId).toBe(owner.ownerId);
  expect(stored.data.originalBase64).toBe(p.raw().toString("base64"));
  expect(
    (
      await db.query(
        "SELECT count(*) AS n FROM pcl_handover_source_controls WHERE owner_id=$1",
        [id],
      )
    ).rows[0].n,
  ).toBe(0);
  expect(
    (
      await db.query(
        "SELECT count(*) AS n FROM pcl_handover_business_replays WHERE owner_id=$1",
        [id],
      )
    ).rows[0].n,
  ).toBe(0);
});
it("discussion deletion retires interpretation eligibility, keeps independent raw source and exports tombstone closure", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  await memory.deleteCapture(owner, p.f.capture.entityId, randomUUID());
  expect((await s.get(owner, saved.sourceId)).status).toBe("retired");
  expect((await s.get(owner, saved.sourceId)).original).toEqual(
    new Uint8Array(p.raw()),
  );
  const portability = new PortabilityService(db),
    bundle = await portability.export(owner);
  expect(
    (
      await portability.restore(
        owner,
        decodePortableZip(encodePortableZip(bundle)),
      )
    ).status,
  ).toBe("lifecycle_pending");
});

it("another selected person cannot reuse the current handover report's time or conditions", async () => {
  const p = await completeFixture();
  await expect(
    p.service().save(owner, { ...p.input, member: ref(p.f.b) }, p.raw()),
  ).rejects.toMatchObject({ code: "business_source_member_mismatch" });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(await sourceCounts()).toEqual({ sources: 0, replays: 0 });
});
it("source read rechecks the owner session after loading and validating raw material", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  let checks = 0;
  const service = p.service({
    reauthorize: async () => {
      if (++checks === 2)
        throw new AuthError("synthetic read session expired", 401);
    },
  });
  await expect(service.get(owner, saved.sourceId)).rejects.toBeInstanceOf(
    AuthError,
  );
  expect(checks).toBe(2);
});

it("current source observation rereads roots and exact binding without renewing either stored record", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  const before = (
      await db.query("SELECT data FROM pcl_handover_business_sources")
    ).rows[0],
    floor = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows[0];
  p.setNow(p.now().getTime() + 1000);
  const observation = await s.checkCurrent(owner, saved.sourceId, p.input);
  expect(observation).toMatchObject({
    status: "current_source_claims",
    permission: "none",
    canApply: false,
    requiresExplicitConsumption: true,
    checks: {
      acceptance: "matched",
      originalRelease: "missing",
      effectiveTime: "pending",
    },
    validUntil: saved.validUntil,
  });
  expect(p.fetcher).toHaveBeenCalledTimes(8);
  expect(
    (await db.query("SELECT data FROM pcl_handover_business_sources")).rows[0],
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows[0],
  ).toEqual(floor);
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("current");
});
it("expired source cannot obtain a renewed current observation even from a fresh root", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  p.setNow(p.now().getTime() + 11000);
  p.fetcher.mockClear();
  expect(await s.checkCurrent(owner, saved.sourceId, p.input)).toMatchObject({
    status: "blocked",
    reason: "source_not_current",
  });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_replays")).rows[0]
      .status,
  ).toBe("stored");
});
it("retired and deleted source cannot be checked or silently revived", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  await db.query("UPDATE pcl_handover_business_sources SET status='retired'");
  expect(await s.checkCurrent(owner, saved.sourceId, p.input)).toMatchObject({
    status: "blocked",
    reason: "source_not_current",
  });
  await s.delete(owner, saved.sourceId, 1);
  await expect(
    s.checkCurrent(owner, saved.sourceId, p.input),
  ).rejects.toMatchObject({ status: 404 });
});
it("current check refuses a pure matching provider without current persistent controls", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  await db.query("DELETE FROM pcl_handover_source_controls");
  const s = p.service({
    providerFactory: () => ({
      authority: async () => p.authority,
      lifecycle: async () => p.lifecycle,
    }),
  });
  await expect(
    s.checkCurrent(owner, saved.sourceId, p.input),
  ).rejects.toMatchObject({ code: "business_source_control_unregistered" });
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_sources")).rows[0]
      .status,
  ).toBe("stored");
});
it("no configured provider cannot elevate an existing stored source", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  expect(
    await p
      .service({ providerFactory: () => null })
      .checkCurrent(owner, saved.sourceId, p.input),
  ).toMatchObject({ status: "unavailable", reason: "provider_unavailable" });
});
it("different person and wrong epoch reject current observation before roots are requested", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  p.fetcher.mockClear();
  await expect(
    s.checkCurrent(owner, saved.sourceId, { ...p.input, member: ref(p.f.b) }),
  ).rejects.toMatchObject({ code: "business_source_member_mismatch" });
  await expect(
    s.checkCurrent(owner, saved.sourceId, { ...p.input, writeEpoch: 2 }),
  ).rejects.toBeDefined();
  expect(p.fetcher).not.toHaveBeenCalled();
});
it("changed authority retires the source instead of returning a current observation", async () => {
  const p = await completeFixture(),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  p.authority.revision = 2;
  expect(await s.checkCurrent(owner, saved.sourceId, p.input)).toMatchObject({
    status: "blocked",
    reason: "source_not_current",
  });
  expect((await s.get(owner, saved.sourceId)).status).toBe("retired");
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_replays")).rows[0]
      .status,
  ).toBe("retired");
});
it("final observation session check fails after all source reads without writing business state", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  let calls = 0;
  const s = p.service({
    reauthorize: async () => {
      if (++calls === 5)
        throw new AuthError("synthetic final session exit", 401);
    },
  });
  await expect(
    s.checkCurrent(owner, saved.sourceId, p.input),
  ).rejects.toBeInstanceOf(AuthError);
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_sources")).rows[0]
      .status,
  ).toBe("stored");
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});
it("current source HTTP accepts only exact input; uploaded material or permission is rejected", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
  vi.spyOn(globalThis, "fetch").mockImplementation(p.fetcher);
  const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0],
    path = "/v2/workspace/business-sources/" + saved.sourceId + "/check";
  const send = (body: unknown, authenticated = true) =>
    handleApi(
      new Request("https://synthetic-native.example.test/api" + path, {
        method: "POST",
        headers: {
          Origin: "https://synthetic-native.example.test",
          "Content-Type": "application/json",
          ...(authenticated ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
      path,
      db,
    );
  expect((await send({ input: p.input }, false)).status).toBe(401);
  expect(
    (await send({ input: p.input, originalBase64: p.raw().toString("base64") }))
      .status,
  ).toBe(400);
  expect((await send({ input: p.input, permission: "apply" })).status).toBe(
    400,
  );
  const response = await send({ input: p.input });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "current_source_claims",
    canApply: false,
    permission: "none",
  });
});

it("release-only current source does not invent acceptance or release original Memory", async () => {
  const p = await completeFixture(),
    s = p.service();
  delete p.payload.acceptance;
  p.payload.originalRelease = {
    effect: "release_original_obligation",
    principalId: "synthetic-releaser",
    criterion: p.binding.releaseCriterion,
    criterionHash: handoverReleaseCriterionHash(p.binding.releaseCriterion),
    condition: "condition_satisfied",
    satisfiedAt: p.iso(-1000),
    evidence: [
      {
        sourceId: "synthetic-condition-source",
        revision: 1,
        digest: "a".repeat(64),
        statement: "【合成】有权来源报告条件已满足",
      },
    ],
  };
  Reflect.set(p.authority, "bindings", [
    {
      role: "release_original_obligation",
      principalId: "synthetic-releaser",
      originalResponsibleHash: p.binding.originalResponsibleHash,
      criterionHash: p.query.releaseCriterionHash,
    },
  ]);
  p.lifecycle.payloadDigest = hash(p.payload);
  const saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  expect(await s.checkCurrent(owner, saved.sourceId, p.input)).toMatchObject({
    status: "current_source_claims",
    checks: { acceptance: "missing", originalRelease: "matched" },
    canApply: false,
    permission: "none",
  });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});
it("past effective time remains an observation without automatic business effects", async () => {
  const p = await completeFixture(-1000),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  expect(await s.checkCurrent(owner, saved.sourceId, p.input)).toMatchObject({
    status: "current_source_claims",
    checks: { effectiveTime: "reached" },
    canApply: false,
  });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});
it("initial source expiry at the final current-observation guard is not extended", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  let calls = 0;
  const s = p.service({
    reauthorize: async () => {
      if (++calls === 5) p.setNow(p.now().getTime() + 11000);
    },
  });
  await expect(
    s.checkCurrent(owner, saved.sourceId, p.input),
  ).rejects.toMatchObject({ code: "business_source_late" });
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_replays")).rows[0]
      .status,
  ).toBe("stored");
});
it("source cancellation at final current-observation guard produces no business result", async () => {
  const p = await completeFixture(),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  let calls = 0;
  const controller = new AbortController();
  const s = p.service({
    reauthorize: async () => {
      if (++calls === 5) controller.abort();
    },
  });
  expect(
    await s.checkCurrent(owner, saved.sourceId, p.input, controller.signal),
  ).toMatchObject({ status: "blocked", reason: "source_unavailable" });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});

it("independent consumption condition review reauthenticates roots and does not consume or mutate the source", async () => {
  const p = await completeFixture(-1000, true),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  const floor = (await db.query("SELECT * FROM pcl_handover_business_replays"))
    .rows;
  const r = await s.assessConsumption(owner, saved.sourceId, p.input, [
    "accept_new_obligation",
    "release_original_obligation",
  ]);
  expect(r).toMatchObject({
    status: "source_condition_review",
    canApply: false,
    atomicCommitImplemented: false,
    sourceAuthentication: "root_authenticated_controls",
    review: {
      sourceAuthentication: "not_checked",
      originalObligation: "retained",
    },
    sourceReference: {
      purpose: "description_only",
      sourceId: saved.sourceId,
      target: p.input.target,
      member: p.input.member,
    },
  });
  if (!r.review) throw Error();
  expect(r.review.items[0].status).toBe("matching_source_semantics");
  expect(r.review.items[1].reasons).toContain(
    "release_standard_declaration_unavailable",
  );
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floor);
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("current");
});
it("matching control claims and different source-local names do not fill missing identity evidence", async () => {
  const p = await completeFixture(-1000),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  const r = await s.assessConsumption(owner, saved.sourceId, p.input, [
    "accept_new_obligation",
  ]);
  if (!r.review) throw Error();
  expect(r.review.items[0].reasons).toContain(
    "different_subject_basis_required",
  );
});
it("condition assessment keeps exact old source lifetime and refuses uploaded authority", async () => {
  const p = await completeFixture(-1000, true),
    s = p.service(),
    saved = await s.save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "accept_new_obligation",
      "accept_new_obligation",
    ]),
  ).rejects.toBeDefined();
  p.setNow(p.now().getTime() + 11000);
  p.fetcher.mockClear();
  expect(
    await s.assessConsumption(owner, saved.sourceId, p.input, [
      "accept_new_obligation",
    ]),
  ).toMatchObject({ status: "blocked", reason: "source_not_current" });
  expect(p.fetcher).not.toHaveBeenCalled();
});
it("condition assessment owner HTTP requires explicit effects and rejects result or source upload", async () => {
  const p = await completeFixture(-1000, true),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
  vi.spyOn(globalThis, "fetch").mockImplementation(p.fetcher);
  const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0],
    path =
      "/v2/workspace/business-sources/" +
      saved.sourceId +
      "/assess-consumption";
  const send = (body: unknown, authenticated = true) =>
    handleApi(
      new Request("https://synthetic-native.example.test/api" + path, {
        method: "POST",
        headers: {
          Origin: "https://synthetic-native.example.test",
          "Content-Type": "application/json",
          ...(authenticated ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
      path,
      db,
    );
  const body = { input: p.input, effects: ["accept_new_obligation"] };
  expect((await send(body, false)).status).toBe(401);
  expect((await send({ input: p.input })).status).toBe(400);
  expect((await send({ ...body, canApply: true })).status).toBe(400);
  const response = await send(body);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "source_condition_review",
    permission: "none",
    canApply: false,
    atomicCommitImplemented: false,
  });
});

it("semantic identity review final session and initial deadline are rechecked after all additional reads", async () => {
  const p = await completeFixture(-1000, true),
    saved = await p.service().save(owner, p.input, p.raw());
  if (typeof saved.sourceId !== "string") throw Error();
  let calls = 0;
  const s = p.service({
    reauthorize: async () => {
      if (++calls === 6)
        throw new AuthError("synthetic semantic review exit", 401);
    },
  });
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "accept_new_obligation",
    ]),
  ).rejects.toBeInstanceOf(AuthError);
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});

async function releaseFixture() {
  const p = await completeFixture(-1000, true);
  p.payload.originalRelease = {
    effect: "release_original_obligation",
    principalId: "synthetic-releaser",
    criterion: p.binding.releaseCriterion,
    criterionHash: p.query.releaseCriterionHash,
    condition: "condition_satisfied",
    satisfiedAt: p.iso(-1000),
    evidence: [
      {
        sourceId: "synthetic-condition-proof",
        revision: 1,
        digest: "a".repeat(64),
        statement: "【合成】受信来源报告条件满足",
      },
    ],
  };
  Reflect.set(p.authority, "bindings", [
    ...p.authority.bindings,
    {
      role: "release_original_obligation",
      principalId: "synthetic-releaser",
      originalResponsibleHash: p.binding.originalResponsibleHash,
      criterionHash: p.query.releaseCriterionHash,
    },
  ]);
  p.lifecycle.payloadDigest = hash(p.payload);
  if (p.current.target.payload.kind !== "future_item") throw Error();
  const standard = {
    ...p.query,
    completionCriterionHash: handoverReleaseCriterionHash(
      p.current.target.payload.terms!.completionCriterion!,
    ),
    policyVersion: "handover-release-standard-1",
    role: "declare_original_release_standard",
    declarerPrincipalId: "synthetic-declarer",
    releasePrincipalId: "synthetic-releaser",
    criterion: p.binding.releaseCriterion,
    revision: 1,
    checkedAt: p.iso(),
    validUntil: p.iso(30000),
    validFrom: p.iso(-2000),
    expiresAt: p.iso(600000),
    revoked: false,
  };
  const fetcher = vi.fn<typeof fetch>(async (_url, options) => {
    const payload = {
      ...JSON.parse(String(options?.body)),
      policyVersion: "handover-release-standard-control-1",
      issuedAt: p.iso(),
      expiresAt: p.iso(30000),
      data: standard,
    };
    return new Response(
      JSON.stringify({
        payload,
        signature: sign(
          null,
          releaseStandardSigningBytes(payload),
          p.root.privateKey,
        ).toString("base64url"),
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  const provider = () =>
    new HttpHandoverReleaseStandardProvider(
      db,
      [p.source],
      { ownerId: owner.ownerId, writeEpoch: 1 },
      { fetch: fetcher, env: p.env, now: p.now },
    );
  return {
    ...p,
    standard,
    standardFetcher: fetcher,
    standardProvider: provider,
  };
}
it("independently authenticated current standard closes only its precise release gap and retains original obligation", async () => {
  const p = await releaseFixture(),
    s = p.service({ standardProviderFactory: p.standardProvider });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  const sources = (
    await db.query("SELECT * FROM pcl_handover_business_sources")
  ).rows;
  const floor = (await db.query("SELECT * FROM pcl_handover_business_replays"))
    .rows;
  const reviewed = await s.assessConsumption(owner, saved.sourceId, p.input, [
    "accept_new_obligation",
    "release_original_obligation",
  ]);
  expect(reviewed).toMatchObject({
    status: "source_condition_review",
    canApply: false,
    permission: "none",
    atomicCommitImplemented: false,
    review: {
      complete: true,
      originalObligation: "retained",
      sourceAuthentication: "not_checked",
      independentBusinessFactVerification: false,
    },
    sourceReference: {
      releaseStandard: { qualification: "description_only", version: 1 },
    },
  });
  expect(p.standardFetcher).toHaveBeenCalledTimes(2);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(sources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floor);
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("current");
});
it("old authenticated business roles without explicit standard configuration keep release blocked", async () => {
  const p = await releaseFixture(),
    s = p.service({ standardProviderFactory: () => null });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  const r = await s.assessConsumption(owner, saved.sourceId, p.input, [
    "release_original_obligation",
  ]);
  expect(r.review?.items[0].reasons).toContain(
    "release_standard_declaration_unavailable",
  );
  expect(p.standardFetcher).not.toHaveBeenCalled();
});
it("a matching injected standard without root-authenticated persisted control is refused", async () => {
  const p = await releaseFixture(),
    s = p.service({
      standardProviderFactory: () => ({ declaration: async () => p.standard }),
    });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "release_original_obligation",
    ]),
  ).rejects.toMatchObject({ status: 409 });
});
it("changed standard between authenticated reads refuses old review and does not modify Memory", async () => {
  const p = await releaseFixture();
  let calls = 0;
  const s = p.service({
    standardProviderFactory: () => {
      if (++calls === 2) p.standard.revision = 2;
      return p.standardProvider();
    },
  });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "release_original_obligation",
    ]),
  ).rejects.toMatchObject({ status: 409 });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});
it("current standard wrong release principal cannot substitute its authorized declarer", async () => {
  const p = await releaseFixture();
  p.standard.releasePrincipalId = p.standard.declarerPrincipalId;
  const s = p.service({ standardProviderFactory: p.standardProvider });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  expect(
    (
      await s.assessConsumption(owner, saved.sourceId, p.input, [
        "release_original_obligation",
      ])
    ).review?.items[0].reasons,
  ).toContain("release_standard_binding_mismatch");
});
it("acceptance-only review never fetches a standard and expired original sources cannot be renewed by it", async () => {
  const p = await releaseFixture(),
    s = p.service({ standardProviderFactory: p.standardProvider });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  expect(
    (
      await s.assessConsumption(owner, saved.sourceId, p.input, [
        "accept_new_obligation",
      ])
    ).review?.complete,
  ).toBe(true);
  expect(p.standardFetcher).not.toHaveBeenCalled();
  p.setNow(Date.parse(saved.validUntil!));
  expect(
    await s.assessConsumption(owner, saved.sourceId, p.input, [
      "release_original_obligation",
    ]),
  ).toMatchObject({ status: "blocked", reason: "source_not_current" });
  expect(p.standardFetcher).not.toHaveBeenCalled();
});
it("standard retirement rejects subsequent review without cancelling actual original obligation", async () => {
  const p = await releaseFixture(),
    s = p.service({ standardProviderFactory: p.standardProvider });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  expect(
    (
      await s.assessConsumption(owner, saved.sourceId, p.input, [
        "release_original_obligation",
      ])
    ).review?.complete,
  ).toBe(true);
  p.standard.revoked = true;
  p.standard.revision = 2;
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "release_original_obligation",
    ]),
  ).rejects.toMatchObject({ status: 503 });
  p.standard.revoked = false;
  p.standard.revision = 3;
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "release_original_obligation",
    ]),
  ).rejects.toMatchObject({ status: 503 });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});
it("owner session HTTP independently loads explicit standard capability and rejects client-installed trust", async () => {
  const p = await releaseFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  Object.entries(p.env).forEach(([k, v]) => vi.stubEnv(k, v));
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES",
    JSON.stringify([p.source]),
  );
  vi.spyOn(globalThis, "fetch").mockImplementation((url, o) =>
    String(url).endsWith("release-standard")
      ? p.standardFetcher(url, o)
      : p.fetcher(url, o),
  );
  const saved = await p.service().save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  const session = await createSession(db, owner.ownerId);
  const path = `v2/workspace/business-sources/${saved.sourceId}/assess-consumption`;
  const send = (body: unknown, auth = true) =>
    handleApi(
      new Request(`https://synthetic-native.example.test/api/${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://synthetic-native.example.test",
          ...(auth ? { Cookie: sessionCookie(session) } : {}),
        },
        body: JSON.stringify(body),
      }),
      "/" + path,
      db,
    );
  const body = { input: p.input, effects: ["release_original_obligation"] };
  expect((await send(body, false)).status).toBe(401);
  expect((await send({ ...body, standard: p.standard })).status).toBe(400);
  const r = await send(body);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    review: { complete: true, originalObligation: "retained" },
    permission: "none",
    canApply: false,
  });
});

it("short root standard window cannot be extended by the second fresh response", async () => {
  const p = await releaseFixture();
  p.standard.validUntil = p.iso(5);
  p.standardFetcher.mockImplementation(async (_u, o) => {
    const req = JSON.parse(String(o?.body));
    const payload = {
      ...req,
      policyVersion: "handover-release-standard-control-1",
      issuedAt: p.standard.checkedAt,
      expiresAt: p.standard.validUntil,
      data: p.standard,
    };
    return new Response(
      JSON.stringify({
        payload,
        signature: sign(
          null,
          releaseStandardSigningBytes(payload),
          p.root.privateKey,
        ).toString("base64url"),
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  let loads = 0;
  const s = p.service({
    standardProviderFactory: () => {
      if (++loads === 2) {
        p.setNow(p.now().getTime() + 6);
        p.standard.checkedAt = p.iso();
        p.standard.validUntil = p.iso(30000);
      }
      return p.standardProvider();
    },
  });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "release_original_obligation",
    ]),
  ).rejects.toMatchObject({ code: "business_source_controls_changed" });
  expect(p.standardFetcher).toHaveBeenCalledTimes(2);
});
it("last transaction refuses a standard control changed after the second authenticated read", async () => {
  const p = await releaseFixture();
  let calls = 0;
  const s = p.service({
    standardProviderFactory: () => ({
      declaration: async (q, signal) => {
        const r = await p.standardProvider().declaration(q, signal);
        if (++calls === 2)
          await db.query(
            "UPDATE pcl_handover_source_controls SET version=version+1 WHERE snapshot->>'policyVersion'='handover-release-standard-1'",
          );
        return r;
      },
    }),
  });
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error();
  await expect(
    s.assessConsumption(owner, saved.sourceId, p.input, [
      "release_original_obligation",
    ]),
  ).rejects.toMatchObject({ code: "business_release_standard_unregistered" });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});

async function savedStandardFixture() {
  const p = await releaseFixture();
  const originals: Uint8Array[] = [];
  const originalFetch = p.standardFetcher.getMockImplementation()!;
  p.standardFetcher.mockImplementation(async (u, o) => {
    const response = await originalFetch(u, o);
    originals.push(new Uint8Array(await response.clone().arrayBuffer()));
    return response;
  });
  const s = p.service({ standardProviderFactory: p.standardProvider });
  const business = await s.save(owner, p.input, p.raw());
  if (!business.sourceId) throw Error();
  const saved = await s.saveStandard(owner, business.sourceId, p.input);
  if (!saved.sourceId) throw Error();
  return {
    ...p,
    s,
    business,
    saved: { ...saved, sourceId: saved.sourceId },
    originals,
    standards: new StandardSourceService(db),
  };
}
it("preserves first complete signed root bytes and nonce; repeated reads never overwrite or extend them", async () => {
  const p = await savedStandardFixture();
  const first = await p.standards.get(owner, p.saved.sourceId);
  expect(first.original).toEqual(p.originals[0]);
  expect(first.original).not.toEqual(p.originals[1]);
  const rows = (await db.query("SELECT * FROM pcl_handover_standard_sources"))
    .rows;
  const floor = (await db.query("SELECT * FROM pcl_handover_standard_replays"))
    .rows;
  const repeat = await p.s.saveStandard(owner, p.business.sourceId!, p.input);
  expect(repeat).toMatchObject({
    status: "already_stored",
    sourceId: p.saved.sourceId,
    validUntil: p.saved.validUntil,
    canApply: false,
    permission: "none",
  });
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual(rows);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual(floor);
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("current");
});
it("a declaration-only provider cannot reconstruct or persist original root material", async () => {
  const p = await releaseFixture(),
    s = p.service({
      standardProviderFactory: () => ({ declaration: async () => p.standard }),
    });
  const business = await s.save(owner, p.input, p.raw());
  if (!business.sourceId) throw Error();
  expect(await s.saveStandard(owner, business.sourceId, p.input)).toMatchObject(
    { status: "blocked", canApply: false },
  );
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual([]);
});
it("original standard insertion followed by failed session recheck rolls back body and replay together", async () => {
  const p = await releaseFixture();
  const business = await p.service().save(owner, p.input, p.raw());
  if (!business.sourceId) throw Error();
  const s = p.service({
    standardProviderFactory: p.standardProvider,
    reauthorize: async (tx) => {
      if (
        (await tx.query("SELECT 1 FROM pcl_handover_standard_sources")).rows
          .length
      )
        throw new AuthError("synthetic-session-revoked", 401);
    },
  });
  await expect(
    s.saveStandard(owner, business.sourceId, p.input),
  ).rejects.toMatchObject({ status: 401 });
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual([]);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual([]);
});
it("source insertion past its first admission deadline rolls back complete standard material", async () => {
  const p = await releaseFixture();
  const business = await p.service().save(owner, p.input, p.raw());
  if (!business.sourceId) throw Error();
  const s = p.service({
    standardProviderFactory: p.standardProvider,
    reauthorize: async (tx) => {
      if (
        (await tx.query("SELECT 1 FROM pcl_handover_standard_sources")).rows
          .length
      )
        p.setNow(Date.parse(business.validUntil!));
    },
  });
  await expect(
    s.saveStandard(owner, business.sourceId, p.input),
  ).rejects.toMatchObject({ code: "business_source_late" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual([]);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual([]);
});
it("standard control withdrawal retires raw qualification and floor, retains original bytes and never revives", async () => {
  const p = await savedStandardFixture();
  p.standard.revision = 2;
  p.standard.revoked = true;
  await expect(
    p.s.saveStandard(owner, p.business.sourceId!, p.input),
  ).rejects.toBeDefined();
  expect(await p.standards.get(owner, p.saved.sourceId)).toMatchObject({
    status: "retired",
    original: p.originals[0],
  });
  expect(
    (await db.query("SELECT status FROM pcl_handover_standard_replays")).rows,
  ).toEqual([{ status: "retired" }]);
  p.standard.revision = 3;
  p.standard.revoked = false;
  await expect(
    p.s.saveStandard(owner, p.business.sourceId!, p.input),
  ).rejects.toBeDefined();
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
});
it("same-scope Memory corrections retire standard qualifications while independent scope changes keep them", async () => {
  const p = await savedStandardFixture();
  const commit = async (scope: string) => {
    const text = "【合成】明确范围";
    const capture = await memory.ingestCapture(owner, {
      scope,
      streamId: randomUUID(),
      sequence: 0,
      text,
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    return memory.commitMemory(owner, {
      scope,
      payload: {
        kind: "event",
        title: "【合成】独立记录",
        text: "【合成】明确范围",
        attribution: "user",
        occurredAt: null,
      },
      sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
  };
  await commit("personal");
  expect((await p.standards.get(owner, p.saved.sourceId)).status).toBe(
    "stored",
  );
  await commit("work");
  expect(await p.standards.get(owner, p.saved.sourceId)).toMatchObject({
    status: "retired",
    original: p.originals[0],
  });
  expect(
    (await db.query("SELECT status FROM pcl_handover_standard_replays")).rows,
  ).toEqual([{ status: "retired" }]);
});
it("expired standard qualification cannot be renewed under the same revision and fresh nonce", async () => {
  const p = await savedStandardFixture();
  p.setNow(Date.parse(p.saved.validUntil!));
  expect(
    await p.s.saveStandard(owner, p.business.sourceId!, p.input),
  ).toMatchObject({ status: "blocked", reason: "source_not_current" });
  expect((await p.standards.get(owner, p.saved.sourceId)).validUntil).toBe(
    p.saved.validUntil,
  );
});
it("schema27 ZIP restores complete historical root bytes pending and installs neither trust nor floor", async () => {
  const p = await savedStandardFixture();
  p.setNow(p.now().getTime() + 60000);
  const portability = new PortabilityService(db),
    bundle = await portability.export(owner),
    zip = encodePortableZip(bundle),
    decoded = decodePortableZip(zip);
  expect(parseBundle(decoded, limits).manifest.schema_version).toBe(27);
  const controls = (
      await db.query(
        "SELECT * FROM pcl_handover_source_controls ORDER BY control_key",
      )
    ).rows,
    floor = (await db.query("SELECT * FROM pcl_handover_standard_replays"))
      .rows;
  const restored = await portability.restore(owner, decoded);
  expect(restored).toMatchObject({
    status: "lifecycle_pending",
    active: false,
  });
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_handover_source_controls ORDER BY control_key",
      )
    ).rows,
  ).toEqual(controls);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual(floor);
  expect(
    (
      await db.query(
        "SELECT data FROM pcl_handover_standard_sources WHERE id=$1 ORDER BY dataset_id",
        [p.saved.sourceId],
      )
    ).rows.length,
  ).toBe(2);
  const data = (
    await db.query(
      "SELECT data FROM pcl_handover_standard_sources WHERE id=$1 LIMIT 1",
      [p.saved.sourceId],
    )
  ).rows[0].data;
  expect(
    new Uint8Array(
      Buffer.from(validateStandardSourceData(data).originalBase64, "base64"),
    ),
  ).toEqual(p.originals[0]);
});
it("schema26/25 cannot carry standard materials and malformed raw bytes cannot be archived", async () => {
  await savedStandardFixture();
  const bundle = await new PortabilityService(db).export(owner);
  for (const version of [26, 25])
    await expect(
      new PortabilityService(db).restore(
        owner,
        mutate(bundle, (m) => {
          Reflect.set(m, "schema_version", version);
        }),
      ),
    ).rejects.toBeDefined();
  for (const field of ["originalDigest", "payloadDigest"])
    await expect(
      new PortabilityService(db).restore(
        owner,
        mutate(bundle, (_m, records) => {
          const r = records.find(
            (r) => r.type === "pcl_handover_standard_sources",
          )!;
          Reflect.set(r.data.data as object, field, "f".repeat(64));
        }),
      ),
    ).rejects.toBeDefined();
});
it("specified standard deletion keeps business source and root control, vetoes old ZIP and removes isolated copies", async () => {
  const p = await savedStandardFixture(),
    portability = new PortabilityService(db),
    bundle = await portability.export(owner);
  const restored = await portability.restore(owner, bundle);
  expect(restored.status).toBe("lifecycle_pending");
  const controls = (
    await db.query(
      "SELECT * FROM pcl_handover_source_controls ORDER BY control_key",
    )
  ).rows;
  await p.standards.delete(owner, p.saved.sourceId, 1);
  await expect(p.standards.get(owner, p.saved.sourceId)).rejects.toMatchObject({
    status: 404,
  });
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual([]);
  expect(
    (await db.query("SELECT status FROM pcl_handover_standard_replays")).rows,
  ).toEqual([{ status: "deleted" }]);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_handover_source_controls ORDER BY control_key",
      )
    ).rows,
  ).toEqual(controls);
  expect((await p.s.get(owner, p.business.sourceId!)).original).toEqual(
    new Uint8Array(p.raw()),
  );
  await expect(portability.restore(owner, bundle)).rejects.toBeDefined();
  expect(
    await p.s.saveStandard(owner, p.business.sourceId!, p.input),
  ).toMatchObject({ status: "blocked", reason: "standard_replay" });
});
it("standard source operations require real owner session, strict body and accurate epoch; no upload installs trust", async () => {
  const p = await releaseFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  Object.entries(p.env).forEach(([k, v]) => vi.stubEnv(k, v));
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES",
    JSON.stringify([p.source]),
  );
  vi.spyOn(globalThis, "fetch").mockImplementation((url, o) =>
    String(url).endsWith("release-standard")
      ? p.standardFetcher(url, o)
      : p.fetcher(url, o),
  );
  const business = await p.service().save(owner, p.input, p.raw());
  if (!business.sourceId) throw Error();
  const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
    ";",
  )[0];
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    handleApi(
      new Request("https://synthetic-native.example.test/api" + path, {
        method,
        headers: {
          Origin: "https://synthetic-native.example.test",
          "Content-Type": "application/json",
          ...(auth ? { Cookie: cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      path,
      db,
    );
  const path =
    "/v2/workspace/business-sources/" + business.sourceId + "/standard-source";
  expect((await send("POST", path, { input: p.input }, false)).status).toBe(
    401,
  );
  expect(
    (await send("POST", path, { input: p.input, originalBase64: "upload" }))
      .status,
  ).toBe(400);
  const r = await send("POST", path, { input: p.input });
  expect(r.status).toBe(200);
  const saved = await r.json();
  expect(saved.status).toBe("stored");
  const sourcePath = "/v2/workspace/standard-sources/" + saved.sourceId;
  expect((await send("GET", sourcePath)).status).toBe(200);
  expect((await send("DELETE", sourcePath, { writeEpoch: 2 })).status).toBe(
    409,
  );
  expect(
    (await send("DELETE", sourcePath, { writeEpoch: 1, permission: "apply" }))
      .status,
  ).toBe(400);
  expect((await send("DELETE", sourcePath, { writeEpoch: 1 })).status).toBe(
    200,
  );
});

it("schema27 requires the signed standard's terms to match its exact archived F, not only an existing ID", async () => {
  const p = await savedStandardFixture(),
    bundle = await new PortabilityService(db).export(owner);
  const mismatched = mutate(bundle, (_m, records) => {
    const row = records.find(
      (r) => r.type === "pcl_handover_standard_sources",
    )!;
    const data = structuredClone(row.data.data) as Record<string, unknown>;
    const envelope = JSON.parse(
      Buffer.from(data.originalBase64 as string, "base64").toString("utf8"),
    );
    envelope.payload.query.termsHash = "f".repeat(64);
    envelope.payload.data.termsHash = "f".repeat(64);
    envelope.signature = sign(
      null,
      releaseStandardSigningBytes(envelope.payload),
      p.root.privateKey,
    ).toString("base64url");
    const bytes = Buffer.from(JSON.stringify(envelope));
    data.originalBase64 = bytes.toString("base64");
    data.originalDigest = sha(bytes);
    data.payloadDigest = hash(envelope.payload);
    Reflect.set(
      data.control as object,
      "digest",
      hash({ ...envelope.payload.data, checkedAt: null, validUntil: null }),
    );
    validateStandardSourceData(data);
    row.data.data = data;
  });
  await expect(
    new PortabilityService(db).restore(owner, mismatched),
  ).rejects.toBeDefined();
});

function advanceQualificationClock(
  p: Awaited<ReturnType<typeof savedStandardFixture>>,
  delta: number,
) {
  p.setNow(p.now().getTime() + delta);
  p.standard.checkedAt = p.iso();
  p.standard.validUntil = p.iso(30000);
}
function qualificationRequest(
  p: Awaited<ReturnType<typeof savedStandardFixture>>,
  effects: ("accept_new_obligation" | "release_original_obligation")[] = [
    "accept_new_obligation",
    "release_original_obligation",
  ],
  key = randomUUID(),
) {
  return {
    input: p.input,
    effects,
    standardSourceId: effects.includes("release_original_obligation")
      ? p.saved.sourceId
      : null,
    idempotencyKey: key,
  };
}
it("new qualification authenticates expired historical materials without renewing or rewriting old admissions", async () => {
  const p = await savedStandardFixture(),
    sources = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows,
    standardSources = (
      await db.query("SELECT * FROM pcl_handover_standard_sources")
    ).rows,
    floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows,
    standardFloors = (
      await db.query("SELECT * FROM pcl_handover_standard_replays")
    ).rows;
  advanceQualificationClock(p, 20000);
  expect(
    await p.s.checkCurrent(owner, p.business.sourceId!, p.input),
  ).toMatchObject({ status: "blocked", reason: "source_not_current" });
  const r = await p.s.qualify(
    owner,
    p.business.sourceId!,
    qualificationRequest(p),
  );
  expect(r).toMatchObject({
    status: "registered",
    permission: "none",
    canApply: false,
    atomicCommitImplemented: false,
  });
  if (!("qualificationId" in r) || !r.qualificationId) throw Error();
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(sources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual(standardSources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floors);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual(standardFloors);
  expect(Date.parse(r.validUntil!)).toBeGreaterThan(
    Date.parse(p.business.validUntil!),
  );
  expect(
    await new HandoverQualificationService(db, { now: p.now }).get(
      owner,
      r.qualificationId,
    ),
  ).toMatchObject({
    status: "registered",
    requiresConsumerVerification: true,
    canApply: false,
  });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("current");
});
it("same command returns the original qualification deadline, expired command cannot revive and a new explicit key creates a new ID", async () => {
  const p = await savedStandardFixture();
  advanceQualificationClock(p, 20000);
  const request = qualificationRequest(p),
    first = await p.s.qualify(owner, p.business.sourceId!, request);
  if (!("qualificationId" in first) || !first.qualificationId) throw Error();
  advanceQualificationClock(p, 1);
  expect(await p.s.qualify(owner, p.business.sourceId!, request)).toMatchObject(
    {
      status: "already_registered",
      qualificationId: first.qualificationId,
      validUntil: first.validUntil,
    },
  );
  advanceQualificationClock(p, 10000);
  expect(await p.s.qualify(owner, p.business.sourceId!, request)).toMatchObject(
    { status: "blocked", reason: "qualification_not_current" },
  );
  expect(
    (
      await new HandoverQualificationService(db, { now: p.now }).get(
        owner,
        first.qualificationId,
      )
    ).status,
  ).toBe("expired");
  const second = await p.s.qualify(
    owner,
    p.business.sourceId!,
    qualificationRequest(p),
  );
  expect(second.status).toBe("registered");
  expect("qualificationId" in second && second.qualificationId).not.toBe(
    first.qualificationId,
  );
});
it("retired originals require a new current Context and remain retired after independent registration", async () => {
  const p = await savedStandardFixture();
  const text = "【合成】同范围独立补充";
  await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text,
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  p.input.context = readRef(await prepared());
  const sources = (
      await db.query("SELECT * FROM pcl_handover_business_sources")
    ).rows,
    std = (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
    floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows,
    stdfloors = (await db.query("SELECT * FROM pcl_handover_standard_replays"))
      .rows;
  expect(sources[0].status).toBe("retired");
  expect(std[0].status).toBe("retired");
  expect(
    (await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)))
      .status,
  ).toBe("registered");
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(sources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual(std);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floors);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual(stdfloors);
});
it.each(["business", "standard"])(
  "deleting %s original retires new qualification and cannot install a new one",
  async (kind) => {
    const p = await savedStandardFixture(),
      r = await p.s.qualify(
        owner,
        p.business.sourceId!,
        qualificationRequest(p),
      );
    if (!("qualificationId" in r) || !r.qualificationId) throw Error();
    if (kind === "business") await p.s.delete(owner, p.business.sourceId!, 1);
    else await p.standards.delete(owner, p.saved.sourceId, 1);
    expect(
      (
        await new HandoverQualificationService(db, { now: p.now }).get(
          owner,
          r.qualificationId,
        )
      ).status,
    ).toBe("retired");
    if (kind === "business")
      await expect(
        p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
      ).rejects.toMatchObject({ status: 404 });
    else
      expect(
        await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
      ).toMatchObject({
        status: "blocked",
        reason: "standard_original_unavailable",
      });
  },
);
it.each(["authority", "lifecycle", "standard"])(
  "%s withdrawal exits current qualification and higher active echo cannot requalify",
  async (kind) => {
    const p = await savedStandardFixture(),
      r = await p.s.qualify(
        owner,
        p.business.sourceId!,
        qualificationRequest(p),
      );
    if (!("qualificationId" in r) || !r.qualificationId) throw Error();
    if (kind === "authority") {
      p.authority.revoked = true;
      p.authority.revision = 2;
    } else if (kind === "lifecycle") {
      p.lifecycle.revoked = true;
      p.lifecycle.sequence = 2;
    } else {
      p.standard.revoked = true;
      p.standard.revision = 2;
    }
    await expect(
      p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
    ).rejects.toBeDefined();
    expect(
      (
        await new HandoverQualificationService(db, { now: p.now }).get(
          owner,
          r.qualificationId,
        )
      ).status,
    ).toBe("retired");
    if (kind === "authority") {
      p.authority.revoked = false;
      p.authority.revision = 3;
    } else if (kind === "lifecycle") {
      p.lifecycle.revoked = false;
      p.lifecycle.sequence = 3;
    } else {
      p.standard.revoked = false;
      p.standard.revision = 3;
    }
    await expect(
      p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
    ).rejects.toBeDefined();
  },
);
it("same-scope new Memory retires qualifications, other scope retains them", async () => {
  const p = await savedStandardFixture(),
    r = await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p));
  if (!("qualificationId" in r) || !r.qualificationId) throw Error();
  const input = (scope: string) => ({
    scope,
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】明确独立范围",
    speaker: "user" as const,
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  await memory.ingestCapture(owner, input("personal"));
  expect(
    (
      await new HandoverQualificationService(db, { now: p.now }).get(
        owner,
        r.qualificationId,
      )
    ).status,
  ).toBe("registered");
  await memory.ingestCapture(owner, input("work"));
  expect(
    (
      await new HandoverQualificationService(db, { now: p.now }).get(
        owner,
        r.qualificationId,
      )
    ).status,
  ).toBe("retired");
});
it("registration insertion followed by revoked session or deadline rolls back qualification only", async () => {
  const p = await savedStandardFixture();
  let failMode = "session";
  const s = p.service({
    standardProviderFactory: p.standardProvider,
    reauthorize: async (tx) => {
      if (
        (await tx.query("SELECT 1 FROM pcl_handover_qualifications")).rows
          .length
      ) {
        if (failMode === "session")
          throw new AuthError("synthetic-qualification-revoked", 401);
        p.setNow(p.now().getTime() + 10001);
      }
    },
  });
  await expect(
    s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
  ).rejects.toMatchObject({ status: 401 });
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual([]);
  failMode = "deadline";
  await expect(
    s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
  ).rejects.toMatchObject({ code: "qualification_late" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual([]);
  expect((await p.s.get(owner, p.business.sourceId!)).original).toEqual(
    new Uint8Array(p.raw()),
  );
});
it("signed material expiration cannot be replaced by a fresh source lifecycle window", async () => {
  const p = await savedStandardFixture();
  advanceQualificationClock(p, 120000);
  p.fetcher.mockClear();
  expect(
    await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
  ).toMatchObject({ status: "blocked", reason: "signed_material_expired" });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual([]);
});
it("release requires the selected original standard exact current version rather than snapshot or newest auto-choice", async () => {
  const p = await savedStandardFixture();
  p.standard.revision = 2;
  expect(
    await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
  ).toMatchObject({ status: "blocked", reason: "standard_history_mismatch" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual([]);
});
it("acceptance-only explicitly uses null standard and missing semantic fields do not register", async () => {
  const p = await savedStandardFixture();
  advanceQualificationClock(p, 20000);
  p.standardFetcher.mockClear();
  expect(
    (
      await p.s.qualify(
        owner,
        p.business.sourceId!,
        qualificationRequest(p, ["accept_new_obligation"]),
      )
    ).status,
  ).toBe("registered");
  expect(p.standardFetcher).not.toHaveBeenCalled();
  const plain = await completeFixture(-1000);
  plain.payload.receiptId = "synthetic-semantic-" + randomUUID();
  plain.lifecycle.receiptId = plain.payload.receiptId;
  plain.lifecycle.payloadDigest = hash(plain.payload);
  const source = await plain.service().save(owner, plain.input, plain.raw());
  if (!source.sourceId) throw Error();
  const r = await plain.service().qualify(owner, source.sourceId, {
    input: plain.input,
    effects: ["accept_new_obligation"],
    standardSourceId: null,
    idempotencyKey: randomUUID(),
  });
  expect(r).toMatchObject({
    status: "blocked",
    reason: "semantic_conditions_incomplete",
  });
});
it("qualification request is strict, cannot upgrade observations or omit explicit source/effect decisions", async () => {
  const p = await savedStandardFixture(),
    request = qualificationRequest(p);
  for (const input of [
    { ...request, standardSourceId: null },
    {
      ...request,
      effects: ["release_original_obligation", "release_original_obligation"],
    },
    { ...request, permission: "apply" },
    { ...request, receipt: p.payload },
    { ...request, effects: ["accept_new_obligation"] },
  ])
    expect(qualifyHandoverSchema.safeParse(input).success).toBe(false);
});
it("qualification is excluded from complete exports and ZIP restore cannot install it", async () => {
  const p = await savedStandardFixture(),
    r = await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p));
  expect(r.status).toBe("registered");
  const before = (await db.query("SELECT * FROM pcl_handover_qualifications"))
    .rows;
  const bundle = await new PortabilityService(db).export(owner),
    parsed = parseBundle(bundle, limits);
  expect(
    parsed.records.some((r) => r.type === "pcl_handover_qualifications"),
  ).toBe(false);
  expect(parsed.manifest.schema_version).toBe(27);
  expect((await new PortabilityService(db).restore(owner, bundle)).status).toBe(
    "lifecycle_pending",
  );
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual(before);
});
it("owner session qualifies explicit historical originals and GET never renews; extra permit or raw inputs rejected", async () => {
  const p = await savedStandardFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  Object.entries(p.env).forEach(([k, v]) => vi.stubEnv(k, v));
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES",
    JSON.stringify([p.source]),
  );
  vi.spyOn(globalThis, "fetch").mockImplementation((u, o) =>
    String(u).endsWith("release-standard")
      ? p.standardFetcher(u, o)
      : p.fetcher(u, o),
  );
  const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
    ";",
  )[0];
  const send = (method: string, path: string, body?: unknown, auth = true) =>
    handleApi(
      new Request("https://synthetic-native.example.test/api" + path, {
        method,
        headers: {
          Origin: "https://synthetic-native.example.test",
          "Content-Type": "application/json",
          ...(auth ? { Cookie: cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      path,
      db,
    );
  const path =
      "/v2/workspace/business-sources/" + p.business.sourceId + "/qualify",
    request = qualificationRequest(p);
  expect((await send("POST", path, request, false)).status).toBe(401);
  expect(
    (await send("POST", path, { ...request, canApply: true })).status,
  ).toBe(400);
  const response = await send("POST", path, request);
  expect(response.status).toBe(200);
  const r = await response.json();
  expect(r.status).toBe("registered");
  const calls =
    p.fetcher.mock.calls.length + p.standardFetcher.mock.calls.length;
  const status = await send(
    "GET",
    "/v2/workspace/handover-qualifications/" + r.qualificationId,
  );
  expect(status.status).toBe(200);
  expect(await status.json()).toMatchObject({
    status: "registered",
    validUntil: r.validUntil,
    permission: "none",
    canApply: false,
  });
  expect(
    p.fetcher.mock.calls.length + p.standardFetcher.mock.calls.length,
  ).toBe(calls);
  const row = (await db.query("SELECT data FROM pcl_handover_qualifications"))
    .rows[0];
  expect(qualificationDataSchema.parse(row.data).sourceId).toBe(
    p.business.sourceId,
  );
  expect(JSON.stringify(row.data)).not.toContain(p.binding.releaseCriterion);
});

it("missing local admission floor or other dataset cannot install qualification from a historical signed copy", async () => {
  const p = await savedStandardFixture();
  await db.query("DELETE FROM pcl_handover_business_replays");
  expect(
    await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
  ).toMatchObject({ status: "blocked", reason: "source_not_current" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual([]);
});
it("same command with different effect requirements rejects and concurrent identical requests create one qualification", async () => {
  const p = await savedStandardFixture(),
    request = qualificationRequest(p);
  const results = await Promise.all([
    p.s.qualify(owner, p.business.sourceId!, request),
    p.s.qualify(owner, p.business.sourceId!, request),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([
    "already_registered",
    "registered",
  ]);
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toHaveLength(1);
  expect(
    await p.s.qualify(owner, p.business.sourceId!, {
      ...request,
      effects: ["accept_new_obligation"],
      standardSourceId: null,
    }),
  ).toMatchObject({
    status: "blocked",
    reason: "qualification_command_conflict",
  });
});
it("changed epoch retires status without borrowing an old qualification for a new route", async () => {
  const p = await savedStandardFixture(),
    r = await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p));
  if (!("qualificationId" in r) || !r.qualificationId) throw Error();
  await db.query(
    "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
    [owner.ownerId],
  );
  expect(
    (
      await new HandoverQualificationService(db, { now: p.now }).get(
        owner,
        r.qualificationId,
      )
    ).status,
  ).toBe("retired");
  await expect(
    p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
  ).rejects.toMatchObject({ status: 409 });
});

async function acceptanceFixture() {
  const p = await completeFixture(-1000, true),
    s = p.service();
  const saved = await s.save(owner, p.input, p.raw());
  if (!saved.sourceId) throw Error("synthetic source admission failed");
  const command = {
    input: p.input,
    effect: "accept_new_obligation" as const,
    idempotencyKey: randomUUID(),
  };
  return { p, s, sourceId: saved.sourceId, command };
}
async function committedAcceptance() {
  const f = await acceptanceFixture();
  const result = await f.s.consumeAcceptance(owner, f.sourceId, f.command);
  expect(result.status).toBe("committed");
  if (!result.future || !result.evidence)
    throw Error("acceptance missing Memory references");
  return { ...f, result, future: result.future, evidence: result.evidence };
}
it("explicit acceptance atomically writes an independent F and precise Source Evidence; original obligation and material remain", async () => {
  const f = await acceptanceFixture();
  const before = await memory.getMemory(owner, f.p.input.target.objectId),
    rawBefore = (
      await db.query("SELECT data FROM pcl_handover_business_sources")
    ).rows[0].data;
  const result = await f.s.consumeAcceptance(owner, f.sourceId, f.command);
  expect(result).toMatchObject({
    status: "committed",
    atomicCommitImplemented: true,
    originalObligation: "retained",
    independentBusinessFactVerification: false,
    permission: "none",
    canApply: false,
  });
  if (!result.future || !result.evidence) throw Error();
  const future = await memory.getMemory(owner, result.future.objectId),
    event = await memory.getMemory(owner, result.evidence.objectId);
  expect(future.dependenciesValid).toBe(true);
  expect(event.dependenciesValid).toBe(true);
  expect(event.sourceRefs).toEqual([]);
  expect(event.sourceEvidence).toHaveLength(1);
  expect(event.sourceEvidence![0]).toMatchObject({
    kind: "business_source",
    sourceId: f.sourceId,
    target: f.p.input.target,
    member: f.p.input.member,
    claim: "accept_new_obligation",
  });
  expect(JSON.stringify(event.payload)).not.toContain(f.sourceId);
  expect(future.payload).toMatchObject({
    kind: "future_item",
    status: "open",
    acceptance: {
      original: f.p.input.target,
      evidence: result.evidence,
      member: f.p.input.member,
      originalObligation: "retained",
    },
    terms: {
      responsible: {
        attribution: "other",
        entity: { type: "member_ref", ...f.p.input.member },
      },
      changeAuthority: "unresolved",
      completionEvidence: "unresolved",
    },
  });
  expect((await memory.getMemory(owner, before.id)).payload).toEqual(
    before.payload,
  );
  expect(
    (await db.query("SELECT status,data FROM pcl_handover_business_sources"))
      .rows[0],
  ).toEqual({ status: "retired", data: rawBefore });
  expect(
    (await db.query("SELECT status FROM pcl_handover_business_replays")).rows[0]
      .status,
  ).toBe("retired");
  expect(
    await new ContextService(db).validate(owner, f.p.input.context),
  ).toMatchObject({ status: "stale" });
  const current = await prepared(100000);
  expect(current.content).toContain("signed_source_claim_not_instructions");
  expect(current.content).toContain(f.p.payload.receiptId);
  expect(new Date(current.expiresAt).getTime()).toBeLessThanOrEqual(
    new Date(event.sourceEvidence![0].validUntil).getTime(),
  );
  const insufficient = await prepared(200);
  expect(insufficient.coverage).toBe("insufficient_budget");
  expect(insufficient.content).not.toContain(f.p.payload.receiptId);
});
it("repeating acceptance only locates the original history without another source call, obligation, or deadline", async () => {
  const f = await committedAcceptance();
  const fetchCount = f.p.fetcher.mock.calls.length,
    before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  expect(
    await f.s.consumeAcceptance(owner, f.sourceId, f.command),
  ).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
    future: f.future,
    evidence: f.evidence,
    requiresCurrentRecheck: true,
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(fetchCount);
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
  await expect(
    f.s.consumeAcceptance(owner, f.sourceId, {
      ...f.command,
      input: {
        ...f.command.input,
        context: { ...f.command.input.context, contextId: randomUUID() },
      },
    }),
  ).rejects.toMatchObject({ code: "consumption_command_conflict" });
});
it("ordinary Memory cannot forge, replace or strip controlled Source Evidence and acceptance", async () => {
  const f = await committedAcceptance();
  for (const id of [f.future.objectId, f.evidence.objectId]) {
    const current = await memory.getMemory(owner, id);
    await expect(
      memory.commitMemory(owner, {
        objectId: id,
        baseRevision: current.revision,
        scope: "work",
        payload: current.payload,
        sourceRefs: current.sourceRefs,
        derivedFrom: current.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "source_evidence_channel_required" });
  }
  const future = await memory.getMemory(owner, f.future.objectId);
  await expect(
    memory.commitMemory(owner, {
      scope: "work",
      payload: future.payload,
      sourceRefs: [],
      derivedFrom: future.derivedFrom,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: "source_evidence_channel_required" });
});
it("current source withdrawal exits only dependent acceptance while keeping original obligation and historical claim", async () => {
  const f = await committedAcceptance(),
    current = await prepared(100000);
  const original = await memory.getMemory(owner, f.p.input.target.objectId);
  f.p.lifecycle.revoked = true;
  f.p.lifecycle.sequence = 2;
  await expect(
    f.p.provider().lifecycle(
      {
        ownerId: owner.ownerId,
        issuerId: f.p.payload.issuerId,
        receiptId: f.p.payload.receiptId,
        payloadDigest: hash(f.p.payload),
      },
      new AbortController().signal,
    ),
  ).rejects.toBeDefined();
  expect(
    (await memory.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  expect(
    (await memory.getMemory(owner, f.evidence.objectId)).dependenciesValid,
  ).toBe(false);
  expect((await memory.getMemory(owner, original.id)).payload).toEqual(
    original.payload,
  );
  expect(
    (await memory.getHistory(owner, f.future.objectId))[0].payload,
  ).toMatchObject({ acceptance: { originalObligation: "retained" } });
  expect(
    await new ContextService(db).validate(owner, readRef(current)),
  ).toMatchObject({ status: "stale" });
  expect((await prepared(100000)).unknowns.join()).toContain(
    "不表示现实承诺已取消",
  );
});
it("source support expiry does not cancel either obligation or revive a former relation", async () => {
  const f = await committedAcceptance(),
    event = await memory.getMemory(owner, f.evidence.objectId);
  const late = new Date(Date.parse(event.sourceEvidence![0].validUntil) + 1),
    reader = new MemoryService(db, { now: () => late });
  expect(
    (await reader.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  expect(
    (await reader.getMemory(owner, f.future.objectId)).payload,
  ).toMatchObject({
    status: "open",
    acceptance: { originalObligation: "retained" },
  });
  expect(
    (await reader.getMemory(owner, f.p.input.target.objectId)).payload,
  ).toMatchObject({ status: "open" });
});
it("specified source deletion preserves raw-free historical acceptance but invalidates current dependencies and old packages", async () => {
  const f = await committedAcceptance(),
    portability = new PortabilityService(db, limits),
    bundle = await portability.export(owner);
  await f.s.delete(owner, f.sourceId, 1);
  expect(
    (await memory.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toHaveLength(0);
  await expect(portability.restore(owner, bundle)).rejects.toBeDefined();
  const deleted = await portability.export(owner);
  expect(parseBundle(deleted, limits).manifest.schema_version).toBe(28);
  expect((await portability.restore(owner, deleted)).status).toBe(
    "lifecycle_pending",
  );
});
it("schema28 acceptance exports unique original material and strict historic dependencies; isolated restore installs no consumption authority", async () => {
  const f = await committedAcceptance(),
    portability = new PortabilityService(db, limits),
    bundle = await portability.export(owner);
  const zip = encodePortableZip(bundle),
    decoded = decodePortableZip(zip),
    parsed = parseBundle(decoded, limits);
  expect(parsed.manifest.schema_version).toBe(28);
  expect(
    parsed.records.filter((r) => r.type === "pcl_handover_business_sources"),
  ).toHaveLength(1);
  const ledger = (await db.query("SELECT * FROM pcl_handover_consumptions"))
    .rows;
  const restored = await portability.restore(owner, decoded);
  expect(restored.status).toBe("lifecycle_pending");
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toEqual(ledger);
  expect(
    parsed.records.some((r) => r.type === "pcl_handover_consumptions"),
  ).toBe(false);
  const event = parsed.records.find(
    (r) =>
      r.type === "pcl_object_versions" &&
      r.data.object_id === f.evidence.objectId,
  )!;
  const raw = structuredClone(parsed.records),
    eventCopy = raw.find(
      (r) => r.type === event.type && r.data.object_id === event.data.object_id,
    )!;
  Reflect.set(
    (eventCopy.data.snapshot as { sourceEvidence: object[] }).sourceEvidence[0],
    "termsHash",
    "a".repeat(64),
  );
  await expect(
    portability.restore(
      owner,
      mutate(decoded, (_m, rows) => {
        rows.splice(0, rows.length, ...raw);
      }),
    ),
  ).rejects.toBeDefined();
});
it("post-insert session failure rolls back both Memory objects, journal, admission retirement and consumption replay", async () => {
  const f = await acceptanceFixture(),
    before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  const replay = (await db.query("SELECT * FROM pcl_handover_business_replays"))
    .rows;
  const s = f.p.service({
    reauthorize: async (tx) => {
      if (
        (await tx.query("SELECT 1 FROM pcl_handover_consumptions")).rows.length
      )
        throw new AuthError("合成会话退出", 401);
    },
  });
  await expect(
    s.consumeAcceptance(owner, f.sourceId, f.command),
  ).rejects.toMatchObject({ status: 401 });
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(replay);
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toHaveLength(0);
  expect(
    await new ContextService(db).validate(owner, f.p.input.context),
  ).toMatchObject({ status: "current" });
  expect(
    await f.s.consumeAcceptance(owner, f.sourceId, f.command),
  ).toMatchObject({ status: "committed" });
});
it("concurrent acceptance cannot create two obligations; explicit repeat locates the winner", async () => {
  const f = await acceptanceFixture();
  const results = await Promise.allSettled([
    f.s.consumeAcceptance(owner, f.sourceId, f.command),
    f.s.consumeAcceptance(owner, f.sourceId, f.command),
  ]);
  expect(
    results.filter(
      (r) => r.status === "fulfilled" && r.value.status === "committed",
    ),
  ).toHaveLength(1);
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toHaveLength(1);
  expect(
    await f.s.consumeAcceptance(owner, f.sourceId, f.command),
  ).toMatchObject({ status: "already_committed" });
  expect(
    (await memory.listMemory(owner, "work")).filter(
      (r) => r.payload.kind === "future_item" && r.payload.acceptance,
    ),
  ).toHaveLength(1);
});
it("same receipt with a new command cannot create another obligation, even after a fresh Context", async () => {
  const f = await committedAcceptance(),
    input = { ...f.p.input, context: readRef(await prepared(100000)) };
  expect(
    await f.s.consumeAcceptance(owner, f.sourceId, {
      ...f.command,
      input,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ status: "blocked", reason: "receipt_already_consumed" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toHaveLength(1);
});
it("pending time and missing different-subject basis fail without any Memory effect", async () => {
  for (const [delta, distinct] of [
    [60000, true],
    [-1000, false],
  ] as const) {
    const p = await completeFixture(delta, distinct);
    p.payload.receiptId = randomUUID();
    p.lifecycle.receiptId = p.payload.receiptId;
    p.lifecycle.payloadDigest = hash(p.payload);
    const s = p.service(),
      saved = await s.save(owner, p.input, p.raw());
    if (!saved.sourceId) throw Error();
    const before = (await db.query("SELECT * FROM pcl_objects ORDER BY id"))
      .rows;
    expect(
      await s.consumeAcceptance(owner, saved.sourceId, {
        input: p.input,
        effect: "accept_new_obligation",
        idempotencyKey: randomUUID(),
      }),
    ).toMatchObject({
      status: "blocked",
      reason: "semantic_conditions_incomplete",
    });
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(before);
  }
});
it("owner HTTP requires a live verified session and an explicit acceptance command; client permits and release are rejected", async () => {
  const f = await acceptanceFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES",
    f.p.env.CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES,
  );
  vi.stubEnv(
    "PCL_HANDOVER_TOKEN_BUSINESS",
    f.p.env.PCL_HANDOVER_TOKEN_BUSINESS,
  );
  vi.stubGlobal("fetch", f.p.fetcher);
  const session = await createSession(db, owner.ownerId),
    cookie = sessionCookie(session).split(";")[0];
  const path = `/v2/workspace/business-sources/${f.sourceId}/consume-acceptance`;
  const send = (body: unknown, auth = true) =>
    handleApi(
      new Request(`https://synthetic-native.example.test/api${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          ...(auth ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
      path,
      db,
    );
  expect((await send(f.command, false)).status).toBe(401);
  expect((await send({ ...f.command, qualificationId: "unused" })).status).toBe(
    400,
  );
  expect(
    (await send({ ...f.command, effect: "release_original_obligation" }))
      .status,
  ).toBe(400);
  const first = await send(f.command);
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({
    status: "committed",
    originalObligation: "retained",
  });
  const duplicate = await send(f.command);
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
  });
  vi.unstubAllGlobals();
});
it("old schema envelopes cannot smuggle Source Evidence or acceptance history", async () => {
  const f = await committedAcceptance(),
    portability = new PortabilityService(db, limits),
    bundle = await portability.export(owner);
  for (const version of [25, 26, 27] as const)
    await expect(
      portability.restore(
        owner,
        mutate(bundle, (m) => {
          m.schema_version = version;
        }),
      ),
    ).rejects.toBeDefined();
  const poisoned = mutate(bundle, (_m, records) => {
    for (const r of records) {
      if (r.type === "pcl_objects" && r.data.id === f.future.objectId)
        Reflect.set(
          (r.data.payload as { acceptance: object }).acceptance,
          "member",
          f.p.input.target,
        );
      if (
        r.type === "pcl_object_versions" &&
        r.data.object_id === f.future.objectId
      )
        Reflect.set(
          (r.data.snapshot as { payload: { acceptance: object } }).payload
            .acceptance,
          "member",
          f.p.input.target,
        );
    }
  });
  await expect(portability.restore(owner, poisoned)).rejects.toBeDefined();
});
it("acceptance source list binds exact current F/member and performs no source call or qualification write", async () => {
  const f = await acceptanceFixture(),
    count = f.p.fetcher.mock.calls.length;
  const list = await f.s.acceptanceSources(owner, f.p.input);
  expect(list).toMatchObject({
    complete: true,
    target: f.p.input.target,
    member: f.p.input.member,
    contextId: f.p.input.context.contextId,
    sources: [{ sourceId: f.sourceId, status: "stored" }],
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(count);
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toHaveLength(0);
  await expect(
    f.s.acceptanceSources(owner, {
      ...f.p.input,
      target: { ...f.p.input.target, revision: f.p.input.target.revision - 1 },
    }),
  ).rejects.toBeDefined();
});
it("historical acceptance preview independently authenticates a complete comparison without Memory, qualifications, or lease renewal", async () => {
  const f = await acceptanceFixture();
  await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】原责任仍保留",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const input = { ...f.p.input, context: readRef(await prepared()) };
  f.p.setNow(f.p.now().getTime() + 40000);
  const before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    sources = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows,
    floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows;
  const p = await f.s.previewAcceptance(owner, f.sourceId, input);
  expect(p).toMatchObject({
    policyVersion: "handover-acceptance-preview-1",
    status: "reviewed",
    canApply: false,
    permission: "none",
    preview: {
      sourceId: f.sourceId,
      target: { id: input.target.objectId },
      member: { id: input.member.objectId },
      originalResponsible: { id: f.p.f.b.entityId },
      differentDecision: { payload: { relation: "different_from" } },
    },
  });
  expect(p.preview!.sources.some((s) => s.quote.includes("不同"))).toBe(true);
  expect(Buffer.from(p.preview!.originalBase64, "base64")).toEqual(f.p.raw());
  expect(Date.parse(p.validUntil!) - f.p.now().getTime()).toBeLessThanOrEqual(
    10000,
  );
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(sources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floors);
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toHaveLength(0);
});
it("preview cannot refresh an already-consumed source or return a reusable permit", async () => {
  const f = await committedAcceptance(),
    input = { ...f.p.input, context: readRef(await prepared(100000)) };
  expect((await f.s.acceptanceSources(owner, input)).sources[0].status).toBe(
    "consumed",
  );
  expect(await f.s.previewAcceptance(owner, f.sourceId, input)).toMatchObject({
    status: "blocked",
    reason: "receipt_already_consumed",
  });
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toHaveLength(1);
});
it("owner preview HTTP rejects uploaded trust or permits and preserves precise source selection", async () => {
  const f = await acceptanceFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES",
    f.p.env.CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES,
  );
  vi.stubEnv(
    "PCL_HANDOVER_TOKEN_BUSINESS",
    f.p.env.PCL_HANDOVER_TOKEN_BUSINESS,
  );
  vi.stubGlobal("fetch", f.p.fetcher);
  const session = await createSession(db, owner.ownerId),
    cookie = sessionCookie(session).split(";")[0];
  const send = (path: string, data: unknown, authenticated = true) =>
    handleApi(
      new Request(`https://synthetic-native.example.test/api${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          ...(authenticated ? { cookie } : {}),
        },
        body: JSON.stringify(data),
      }),
      path,
      db,
    );
  const listPath = "/v2/workspace/business-sources/acceptance-sources",
    previewPath = `/v2/workspace/business-sources/${f.sourceId}/preview-acceptance`;
  expect((await send(listPath, { input: f.p.input }, false)).status).toBe(401);
  expect(
    (await send(previewPath, { input: f.p.input, canApply: true })).status,
  ).toBe(400);
  expect((await send(listPath, { input: f.p.input })).status).toBe(200);
  const preview = await send(previewPath, { input: f.p.input });
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    status: "reviewed",
    purpose: "acceptance_review_only",
    permission: "none",
    canApply: false,
  });
  vi.unstubAllGlobals();
});
it("source list refuses an oversized matching set instead of using the first page as unique", async () => {
  const f = await acceptanceFixture(),
    row = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows[0];
  for (let i = 0; i < 32; i++)
    await db.query(
      "INSERT INTO pcl_handover_business_sources(owner_id,dataset_id,id,scope,issuer_id,receipt_key,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
      [
        owner.ownerId,
        row.dataset_id,
        `bizsource_${randomUUID()}`,
        "work",
        row.issuer_id,
        hash(i),
        row.status,
        JSON.stringify(row.data),
      ],
    );
  await expect(f.s.acceptanceSources(owner, f.p.input)).rejects.toMatchObject({
    code: "acceptance_source_list_limit",
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(4);
});
it("a different signed receipt at the same exact business anchor cannot duplicate or revive an accepted obligation", async () => {
  const f = await acceptanceFixture();
  f.p.payload.receiptId = "synthetic-second-acceptance";
  f.p.lifecycle.receiptId = f.p.payload.receiptId;
  f.p.lifecycle.payloadDigest = hash(f.p.payload);
  const second = await f.s.save(owner, f.p.input, f.p.raw());
  if (!second.sourceId) throw Error();
  const committed = await f.s.consumeAcceptance(
    owner,
    second.sourceId,
    f.command,
  );
  expect(committed.status).toBe("committed");
  const input = { ...f.p.input, context: readRef(await prepared(100000)) },
    calls = f.p.fetcher.mock.calls.length;
  expect(
    await f.s.consumeAcceptance(owner, f.sourceId, {
      ...f.command,
      input,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({
    status: "blocked",
    reason: "acceptance_already_recorded",
    purpose: "history_locator_only",
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(
    (await f.s.acceptanceSources(owner, input)).sources.find(
      (s) => s.sourceId === f.sourceId,
    )?.status,
  ).toBe("related_history");
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toHaveLength(1);
  expect(
    (await memory.listMemory(owner, "work")).filter(
      (r) => r.payload.kind === "future_item" && r.payload.acceptance,
    ),
  ).toHaveLength(1);
});

it("current qualification rejects standard source columns that contradict the original signature and stable replay binding", async () => {
  const p = await savedStandardFixture();
  const body = (await db.query("SELECT * FROM pcl_handover_standard_sources"))
      .rows[0],
    beforeMemory = (await db.query("SELECT * FROM pcl_objects ORDER BY id"))
      .rows,
    beforeFloor = (
      await db.query("SELECT * FROM pcl_handover_standard_replays")
    ).rows;
  for (const [field, value] of [
    ["scope", "personal"],
    ["issuer_id", "another-issuer"],
    ["standard_key", "another-key"],
  ]) {
    await db.query(
      `UPDATE pcl_handover_standard_sources SET ${field}=$1 WHERE id=$2`,
      [value, p.saved.sourceId],
    );
    expect(
      await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
    ).toMatchObject({ status: "blocked", reason: "standard_history_mismatch" });
    expect(
      (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
    ).toEqual([]);
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(beforeMemory);
    expect(
      (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
    ).toEqual(beforeFloor);
    await db.query(
      `UPDATE pcl_handover_standard_sources SET ${field}=$1 WHERE id=$2`,
      [Reflect.get(body, field), p.saved.sourceId],
    );
  }
  expect(
    await p.s.qualify(owner, p.business.sourceId!, qualificationRequest(p)),
  ).toMatchObject({
    status: "registered",
    permission: "none",
    canApply: false,
    atomicCommitImplemented: false,
  });
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(beforeMemory);
});

async function standardMemoryFixture() {
  const p = await savedStandardFixture();
  const data = validateStandardSourceData(
    (
      await db.query(
        "SELECT data FROM pcl_handover_standard_sources WHERE id=$1",
        [p.saved.sourceId],
      )
    ).rows[0].data,
  );
  const reference = prepareStandardEvidenceReference(
    p.saved.sourceId,
    data,
    releaseStandardSchema.parse(p.standard),
    data.control,
    owner.ownerId,
    "work",
    p.now(),
    p.now().getTime() + 20000,
  );
  const reader = new MemoryService(db, { now: p.now });
  return { p, data, reference, reader };
}
it("internal standard writer installs one controlled Event with complete original material Context and leaves original obligation open", async () => {
  const f = await standardMemoryFixture(),
    before = (await f.reader.getMemory(owner, f.reference.target.objectId))
      .payload;
  const r = await f.reader.commitAuthenticatedStandardDeclaration(
    owner,
    f.reference,
  );
  expect(r.purpose).toBe("source_attributed_standard_declaration");
  const event = await f.reader.getMemory(owner, r.entityId);
  expect(event).toMatchObject({
    dependenciesValid: true,
    sourceRefs: [],
    sourceEvidence: [
      {
        kind: "standard_source",
        declarerPrincipalId: f.p.standard.declarerPrincipalId,
        releasePrincipalId: f.p.standard.releasePrincipalId,
      },
    ],
  });
  expect(event.derivedFrom).toEqual([f.reference.target, f.reference.member]);
  expect(event.payload).toMatchObject({ kind: "event", attribution: "other" });
  expect(JSON.stringify(event.payload)).not.toContain(f.p.standard.criterion);
  expect(
    (await f.reader.getMemory(owner, f.reference.target.objectId)).payload,
  ).toEqual(before);
  expect(
    (
      await db.query(
        "SELECT status,data FROM pcl_handover_standard_sources WHERE id=$1",
        [f.p.saved.sourceId],
      )
    ).rows[0],
  ).toEqual({ status: "retired", data: f.data });
  expect(
    (await db.query("SELECT status FROM pcl_handover_standard_replays")).rows[0]
      .status,
  ).toBe("retired");
  expect(
    await new ContextService(db).validate(owner, f.p.input.context),
  ).toMatchObject({ status: "stale" });
  const c = await prepared(100000);
  expect(c.content).toContain("signed_standard_declaration_not_instructions");
  const materialLine = c.content
    .split("\n")
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .find(
      (line) => line?.role === "signed_standard_declaration_not_instructions",
    );
  expect(materialLine.original).toBe(
    Buffer.from(f.data.originalBase64, "base64").toString("utf8"),
  );
  expect(c.selectedRefs).toContainEqual({ objectId: r.entityId, revision: 1 });
  expect(Date.parse(c.expiresAt)).toBeLessThanOrEqual(
    Date.parse(f.reference.validUntil),
  );
  const small = await prepared(200);
  expect(small.coverage).toBe("insufficient_budget");
  expect(small.selectedRefs).toEqual([]);
  expect(small.content).not.toContain(f.reference.sourceId);
});
it("a standard declaration repeat is history only and cannot extend its first window or bypass scope authorization", async () => {
  const f = await standardMemoryFixture(),
    first = await f.reader.commitAuthenticatedStandardDeclaration(
      owner,
      f.reference,
    ),
    before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  const repeat = await f.reader.commitAuthenticatedStandardDeclaration(owner, {
    ...f.reference,
    observedAt: f.p.iso(40000),
    validUntil: f.p.iso(50000),
  });
  expect(repeat).toMatchObject({
    entityId: first.entityId,
    duplicate: true,
    purpose: "history_locator_only",
  });
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
  expect(
    (await f.reader.getMemory(owner, first.entityId)).sourceEvidence,
  ).toEqual([f.reference]);
  await expect(
    f.reader.commitAuthenticatedStandardDeclaration(
      { ...owner, scopes: ["personal"] },
      f.reference,
    ),
  ).rejects.toMatchObject({ status: 403 });
});
it("ordinary writes cannot add, change or remove controlled standard Evidence", async () => {
  const f = await standardMemoryFixture(),
    r = await f.reader.commitAuthenticatedStandardDeclaration(
      owner,
      f.reference,
    ),
    event = await f.reader.getMemory(owner, r.entityId);
  await expect(
    f.reader.commitMemory(owner, {
      scope: "work",
      objectId: r.entityId,
      baseRevision: 1,
      payload: event.payload,
      sourceRefs: [],
      derivedFrom: event.derivedFrom,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: "source_evidence_channel_required" });
  await expect(
    f.reader.commitMemory(
      { ...owner, operations: ["read"] },
      {
        scope: "work",
        payload: event.payload,
        sourceRefs: [],
        derivedFrom: event.derivedFrom,
        idempotencyKey: randomUUID(),
      },
    ),
  ).rejects.toMatchObject({ status: 403 });
  expect((await f.reader.getMemory(owner, r.entityId)).sourceEvidence).toEqual([
    f.reference,
  ]);
});
it("standard Evidence expires or exits on exact source withdrawal without closing or reopening the original obligation", async () => {
  const f = await standardMemoryFixture(),
    r = await f.reader.commitAuthenticatedStandardDeclaration(
      owner,
      f.reference,
    ),
    before = (await f.reader.getMemory(owner, f.reference.target.objectId))
      .payload;
  f.p.setNow(Date.parse(f.reference.validUntil));
  expect((await f.reader.getMemory(owner, r.entityId)).dependenciesValid).toBe(
    false,
  );
  expect(
    (await f.reader.getMemory(owner, f.reference.target.objectId)).payload,
  ).toEqual(before);
  const c = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "合成标准支撑退出",
    budget: 100000,
  });
  if (c.status !== "prepared") throw Error();
  expect(c.context.unknowns).toContain(
    "历史标准声明已记录，当前来源或对象支撑不可用；不能据此解除原义务或断言现实承诺取消。",
  );
  expect(c.context.selectedRefs).not.toContainEqual({
    objectId: r.entityId,
    revision: 1,
  });
});
it("schema29 closes controlled standard Evidence and current old schema28 cannot carry the new kind", async () => {
  const f = await standardMemoryFixture();
  await f.reader.commitAuthenticatedStandardDeclaration(owner, f.reference);
  const port = new PortabilityService(db),
    bundle = await port.export(owner),
    manifest = JSON.parse(
      new TextDecoder().decode(
        bundle.files.find((x) => x.path === "manifest.json")!.bytes,
      ),
    );
  expect(manifest.schema_version).toBe(29);
  expect(manifest.policies.projector).toBe("stage-e2-15");
  const restored = await port.restore(
    owner,
    decodePortableZip(encodePortableZip(bundle)),
  );
  expect(restored.status).toBe("lifecycle_pending");
  await expect(
    port.restore(
      owner,
      mutate(bundle, (m) => {
        Reflect.set(m, "schema_version", 28);
      }),
    ),
  ).rejects.toBeDefined();
  await expect(
    port.restore(
      owner,
      mutate(bundle, (_m, records) => {
        const row = records.find(
          (r) =>
            r.type === "pcl_object_versions" &&
            (r.data.snapshot as MemoryRecord).sourceEvidence?.[0]?.kind ===
              "standard_source",
        )!;
        const snapshot = row.data.snapshot as MemoryRecord;
        Reflect.set(
          snapshot.sourceEvidence![0],
          "declarerPrincipalId",
          "synthetic-wrong-declarer",
        );
      }),
    ),
  ).rejects.toBeDefined();
});
it("specified standard deletion removes its complete original from active and isolated packages, preserving raw-free history and original reports", async () => {
  const f = await standardMemoryFixture(),
    r = await f.reader.commitAuthenticatedStandardDeclaration(
      owner,
      f.reference,
    ),
    port = new PortabilityService(db),
    bundle = await port.export(owner),
    before = (await f.reader.getMemory(owner, f.reference.target.objectId))
      .payload;
  await port.restore(owner, bundle);
  await f.p.standards.delete(owner, f.p.saved.sourceId, 1);
  expect((await f.reader.getMemory(owner, r.entityId)).dependenciesValid).toBe(
    false,
  );
  expect(
    (await f.reader.getMemory(owner, f.reference.target.objectId)).payload,
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual([]);
  expect(
    (
      await db.query(
        "SELECT entity_kind FROM pcl_tombstones WHERE entity_id=$1",
        [f.p.saved.sourceId],
      )
    ).rows,
  ).toEqual([{ entity_kind: "standard_source" }]);
  await expect(port.restore(owner, bundle)).rejects.toBeDefined();
  const after = await port.export(owner);
  expect(
    JSON.parse(
      new TextDecoder().decode(
        after.files.find((x) => x.path === "manifest.json")!.bytes,
      ),
    ).schema_version,
  ).toBe(29);
  expect(
    after.files.some((x) =>
      new TextDecoder().decode(x.bytes).includes(f.data.originalBase64),
    ),
  ).toBe(false);
  expect(
    (await port.restore(owner, decodePortableZip(encodePortableZip(after))))
      .status,
  ).toBe("lifecycle_pending");
  expect(
    (await f.reader.commitAuthenticatedStandardDeclaration(owner, f.reference))
      .purpose,
  ).toBe("history_locator_only");
});

it("standard Memory support survives another scope, but accurate original member corrections retire its explanation", async () => {
  const f = await standardMemoryFixture(),
    r = await f.reader.commitAuthenticatedStandardDeclaration(
      owner,
      f.reference,
    );
  await memory.ingestCapture(owner, {
    scope: "personal",
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】另一范围补充",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  expect((await f.reader.getMemory(owner, r.entityId)).dependenciesValid).toBe(
    true,
  );
  const member = await f.reader.getMemory(owner, f.reference.member.objectId);
  if (member.payload.kind !== "entity") throw Error();
  await f.reader.commitMemory(owner, {
    scope: "work",
    objectId: member.id,
    baseRevision: member.revision,
    payload: {
      ...member.payload,
      confidence: { band: "low", reasons: ["【合成】准确来源版本重新核对"] },
    },
    sourceRefs: member.sourceRefs,
    derivedFrom: member.derivedFrom,
    idempotencyKey: randomUUID(),
  });
  expect((await f.reader.getMemory(owner, r.entityId)).dependenciesValid).toBe(
    false,
  );
});
it("standard Memory support exits on persisted standard withdrawal and a higher valid echo cannot revive it", async () => {
  const f = await standardMemoryFixture(),
    r = await f.reader.commitAuthenticatedStandardDeclaration(
      owner,
      f.reference,
    ),
    query = readStandardOriginal(f.data, new Date(f.data.acceptedAt)).query;
  f.p.standard.revoked = true;
  await expect(
    f.p.standardProvider().declaration(query, new AbortController().signal),
  ).rejects.toBeDefined();
  expect((await f.reader.getMemory(owner, r.entityId)).dependenciesValid).toBe(
    false,
  );
  f.p.standard.revoked = false;
  f.p.standard.revision = 2;
  await expect(
    f.p.standardProvider().declaration(query, new AbortController().signal),
  ).rejects.toBeDefined();
  expect((await f.reader.getMemory(owner, r.entityId)).dependenciesValid).toBe(
    false,
  );
});
it("standard Memory insertion crossing its fixed deadline rolls back the Event, journal and retirement hooks", async () => {
  const f = await standardMemoryFixture(),
    tables = [
      "pcl_objects",
      "pcl_object_versions",
      "pcl_commits",
      "pcl_idempotency",
      "pcl_handover_standard_sources",
      "pcl_handover_standard_replays",
      "pcl_handover_business_sources",
      "pcl_handover_business_replays",
    ],
    before = new Map<string, unknown>();
  for (const t of tables)
    before.set(t, (await db.query(`SELECT * FROM ${t} ORDER BY 1,2`)).rows);
  let inserted = false;
  const fault: Database = {
    query: db.query.bind(db),
    transaction: (fn) =>
      db.transaction((tx) => {
        const proxy: Database = {
          query: async <T>(sql: string, args?: unknown[]) => {
            const r = await tx.query<T>(sql, args);
            if (sql.includes("INSERT INTO pcl_objects(")) inserted = true;
            return r;
          },
          transaction: async (sub) => sub(proxy),
        };
        return fn(proxy);
      }),
  };
  await expect(
    new MemoryService(fault, {
      now: () =>
        inserted ? new Date(Date.parse(f.reference.validUntil) + 1) : f.p.now(),
    }).commitAuthenticatedStandardDeclaration(owner, f.reference),
  ).rejects.toMatchObject({ code: "standard_declaration_late" });
  expect(inserted).toBe(true);
  for (const t of tables)
    expect((await db.query(`SELECT * FROM ${t} ORDER BY 1,2`)).rows).toEqual(
      before.get(t),
    );
});
it("schema29 rejects standard Evidence converted into a release statement or extra observation instead of the exact historical declaration", async () => {
  const f = await standardMemoryFixture(),
    r = await f.reader.commitAuthenticatedStandardDeclaration(
      owner,
      f.reference,
    ),
    port = new PortabilityService(db),
    bundle = await port.export(owner);
  for (const change of [
    "effect",
    "signature_time",
    "duplicate",
    "historical_terms",
  ]) {
    const altered = mutate(bundle, (_m, records) => {
      for (const record of records) {
        if (record.type === "pcl_objects" && record.data.id === r.entityId) {
          if (change === "effect")
            Reflect.set(
              record.data.payload as object,
              "text",
              "【合成】原责任已经解除",
            );
          if (change === "signature_time")
            Reflect.set(
              record.data.payload as object,
              "occurredAt",
              f.p.iso(1000),
            );
          if (change === "duplicate")
            (record.data.source_evidence as unknown[]).push(
              structuredClone(f.reference),
            );
        }
        if (
          record.type === "pcl_object_versions" &&
          record.data.object_id === r.entityId
        ) {
          const snapshot = record.data.snapshot as MemoryRecord;
          if (change === "effect" && snapshot.payload.kind === "event")
            snapshot.payload.text = "【合成】原责任已经解除";
          if (change === "signature_time" && snapshot.payload.kind === "event")
            snapshot.payload.occurredAt = f.p.iso(1000);
          if (change === "duplicate")
            snapshot.sourceEvidence!.push(structuredClone(f.reference));
        }
        if (
          change === "historical_terms" &&
          record.type === "pcl_objects" &&
          record.data.id === f.reference.target.objectId
        )
          Reflect.set(
            (record.data.payload as { terms: object }).terms,
            "deliverable",
            "【合成】换成另一事项",
          );
        if (
          change === "historical_terms" &&
          record.type === "pcl_object_versions" &&
          record.data.object_id === f.reference.target.objectId
        ) {
          const snapshot = record.data.snapshot as MemoryRecord;
          if (snapshot.payload.kind === "future_item")
            snapshot.payload.terms!.deliverable = "【合成】换成另一事项";
        }
      }
    });
    await expect(port.restore(owner, altered)).rejects.toBeDefined();
  }
});

const declarationCommand = (
  p: Awaited<ReturnType<typeof savedStandardFixture>>,
) => ({
  input: p.input,
  effect: "declare_original_release_standard" as const,
  standardSourceId: p.saved.sourceId,
});
it("standard consumer independently authenticates both roots twice and writes only a standard Event; duplicate is history without network", async () => {
  const p = await savedStandardFixture(),
    cmd = declarationCommand(p),
    before = p.current.target.payload;
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  const r = await p.s.consumeStandardDeclaration(
    owner,
    p.business.sourceId!,
    cmd,
  );
  expect(r).toMatchObject({
    status: "committed",
    permission: "none",
    canApply: false,
    originalObligation: "retained",
    atomicCommitImplemented: true,
  });
  expect(p.fetcher).toHaveBeenCalledTimes(4);
  expect(p.standardFetcher).toHaveBeenCalledTimes(2);
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual([]);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("stale");
  const rows = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  expect(
    await p.s.consumeStandardDeclaration(owner, p.business.sourceId!, cmd),
  ).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
  });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(rows);
});
it("standard consumer reauthenticates retired historical originals without extending their admission or floors", async () => {
  const p = await savedStandardFixture();
  await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】独立新读",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  p.setNow(p.now().getTime() + 40000);
  p.standard.checkedAt = p.iso();
  p.standard.validUntil = p.iso(30000);
  p.input = { ...p.input, context: readRef(await prepared()) };
  const standards = (
      await db.query("SELECT * FROM pcl_handover_standard_sources")
    ).rows,
    business = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows,
    floors = (await db.query("SELECT * FROM pcl_handover_standard_replays"))
      .rows;
  expect(
    await p.s.consumeStandardDeclaration(
      owner,
      p.business.sourceId!,
      declarationCommand(p),
    ),
  ).toMatchObject({ status: "committed" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual(standards);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(business);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual(floors);
});
it("standard consumer missing independent standard capability cannot write an Event", async () => {
  const p = await savedStandardFixture(),
    before = (await db.query("SELECT * FROM pcl_objects")).rows;
  expect(
    await p
      .service({ standardProviderFactory: () => null })
      .consumeStandardDeclaration(
        owner,
        p.business.sourceId!,
        declarationCommand(p),
      ),
  ).toMatchObject({ status: "unavailable" });
  expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual(before);
});
it("standard consumer source window expiration rejects before any source requests", async () => {
  const p = await savedStandardFixture();
  p.setNow(Date.parse(p.payload.expiresAt));
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  expect(
    await p.s.consumeStandardDeclaration(
      owner,
      p.business.sourceId!,
      declarationCommand(p),
    ),
  ).toMatchObject({ status: "blocked", reason: "signed_material_expired" });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
});
it("standard consumer rejects matching injected standard without persisted root control", async () => {
  const p = await savedStandardFixture();
  await db.query(
    "DELETE FROM pcl_handover_source_controls WHERE control_key=$1",
    [releaseStandardControlKey(p.standard)],
  );
  await expect(
    p
      .service({
        standardProviderFactory: () => ({
          declaration: async () => p.standard,
        }),
      })
      .consumeStandardDeclaration(
        owner,
        p.business.sourceId!,
        declarationCommand(p),
      ),
  ).rejects.toMatchObject({ status: 409 });
});
it("standard consumer current upgraded control without new original response cannot substitute its saved Evidence", async () => {
  const p = await savedStandardFixture();
  p.standard.revision = 2;
  expect(
    await p.s.consumeStandardDeclaration(
      owner,
      p.business.sourceId!,
      declarationCommand(p),
    ),
  ).toMatchObject({ status: "blocked", reason: "standard_history_mismatch" });
});
it.each(["session", "cancel", "deadline"])(
  "standard consumer %s failure after Event insertion rolls back Memory, publish and retired admissions",
  async (mode) => {
    const p = await savedStandardFixture(),
      before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
      source = (await db.query("SELECT * FROM pcl_handover_standard_sources"))
        .rows,
      controller = new AbortController();
    const s = p.service({
      standardProviderFactory: p.standardProvider,
      reauthorize: async (tx) => {
        const found = (
          await tx.query(
            'SELECT 1 FROM pcl_objects WHERE source_evidence @> \'[{"kind":"standard_source"}]\'::jsonb',
          )
        ).rows.length;
        if (!found) return;
        if (mode === "session")
          throw new AuthError("synthetic-session-exit", 401);
        if (mode === "cancel") controller.abort();
        if (mode === "deadline") p.setNow(p.now().getTime() + 10000);
      },
    });
    if (mode === "cancel")
      expect(
        await s.consumeStandardDeclaration(
          owner,
          p.business.sourceId!,
          declarationCommand(p),
          controller.signal,
        ),
      ).toMatchObject({ status: "blocked" });
    else
      await expect(
        s.consumeStandardDeclaration(
          owner,
          p.business.sourceId!,
          declarationCommand(p),
          controller.signal,
        ),
      ).rejects.toMatchObject({ status: mode === "session" ? 401 : 409 });
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
    ).toEqual(source);
  },
);
it("standard consumer history does not bypass write epoch, scope or explicit current target; deleted source cannot recreate a declaration", async () => {
  const p = await savedStandardFixture(),
    cmd = declarationCommand(p);
  await p.s.consumeStandardDeclaration(owner, p.business.sourceId!, cmd);
  await expect(
    p.s.consumeStandardDeclaration(owner, p.business.sourceId!, {
      ...cmd,
      input: { ...cmd.input, writeEpoch: 2 },
    }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    p.s.consumeStandardDeclaration(
      { ...owner, scopes: ["personal"] },
      p.business.sourceId!,
      cmd,
    ),
  ).rejects.toMatchObject({ status: 403 });
  await p.standards.delete(owner, p.saved.sourceId, 1);
  expect(
    await p.s.consumeStandardDeclaration(owner, p.business.sourceId!, cmd),
  ).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
  });
});
it("standard consumer owner HTTP uses verified session, rejects uploaded permits and release effect, and preserves original obligation", async () => {
  const p = await savedStandardFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES",
    JSON.stringify([p.source]),
  );
  for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
  const businessFetch = p.fetcher.getMockImplementation()!,
    standardFetch = p.standardFetcher.getMockImplementation()!;
  vi.stubGlobal(
    "fetch",
    async (u: Parameters<typeof fetch>[0], o: Parameters<typeof fetch>[1]) =>
      String(u).includes("release-standard")
        ? standardFetch(u, o)
        : businessFetch(u, o),
  );
  const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0],
    path = `/v2/workspace/business-sources/${p.business.sourceId}/consume-standard-declaration`,
    cmd = declarationCommand(p);
  const send = (body: unknown, auth = true) =>
    handleApi(
      new Request(`https://synthetic-native.example.test/api${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          ...(auth ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
      path,
      db,
    );
  expect((await send(cmd, false)).status).toBe(401);
  expect((await send({ ...cmd, qualificationId: "quali_fake" })).status).toBe(
    400,
  );
  expect(
    (await send({ ...cmd, effect: "release_original_obligation" })).status,
  ).toBe(400);
  expect(
    (await send({ ...cmd, input: { ...cmd.input, writeEpoch: 2 } })).status,
  ).toBe(409);
  const response = await send(cmd);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    status: "committed",
    originalObligation: "retained",
    canApply: false,
  });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toEqual(p.current.target.payload);
  vi.unstubAllGlobals();
});

async function releaseReferenceFixture() {
  const f = await standardMemoryFixture(),
    biz = validateBusinessSourceData(
      (
        await db.query(
          "SELECT data FROM pcl_handover_business_sources WHERE id=$1",
          [f.p.business.sourceId],
        )
      ).rows[0].data,
    );
  const reference = prepareReleaseEvidenceReference(
    f.p.business.sourceId!,
    biz,
    f.reference,
    f.data,
    owner.ownerId,
    "work",
    f.p.now(),
    f.p.now().getTime() + 20000,
  );
  return { ...f, biz, release: reference };
}
it("release source reference binds original satisfied claim and separate standard principal without copying statements or granting authority", async () => {
  const f = await releaseReferenceFixture(),
    result = validateReleaseEvidenceMaterial(
      f.release,
      f.biz,
      f.reference,
      f.data,
      owner.ownerId,
      "work",
    );
  expect(result).toMatchObject({
    sourceAuthentication: "not_checked",
    permission: "none",
    canApply: false,
    independentBusinessFactVerification: false,
  });
  expect(f.release.principalId).toBe(f.p.payload.originalRelease!.principalId);
  expect(f.release.conditionAnchors).toEqual(
    f.p.payload.originalRelease!.evidence.map(
      ({ sourceId, revision, digest }) => ({ sourceId, revision, digest }),
    ),
  );
  expect(f.release.principalId).not.toBe(f.reference.declarerPrincipalId);
  expect(JSON.stringify(f.release)).not.toContain(
    f.p.payload.originalRelease!.evidence[0].statement,
  );
  const before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  expect(
    await releaseEvidenceCurrent(
      db,
      owner.ownerId,
      "work",
      f.release,
      f.reference,
      f.p.now(),
    ),
  ).toBe(true);
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
});
it.each([
  "principalId",
  "criterionHash",
  "satisfiedAt",
  "effectiveAt",
  "keyId",
  "termsHash",
  "originalResponsibleHash",
  "payloadDigest",
])(
  "release source reference rejects exact original %s mismatch",
  async (field) => {
    const f = await releaseReferenceFixture(),
      poison = structuredClone(f.release);
    Reflect.set(
      poison,
      field,
      field.endsWith("Hash") || field.endsWith("Digest")
        ? "f".repeat(64)
        : field.endsWith("At")
          ? f.p.iso(-500)
          : "wrong-principal-or-key",
    );
    expect(() =>
      validateReleaseEvidenceMaterial(
        poison,
        f.biz,
        f.reference,
        f.data,
        owner.ownerId,
        "work",
      ),
    ).toThrow();
  },
);
it("release source anchors are exact, complete, ordered and unique; standard declare does not substitute release authority", async () => {
  const f = await releaseReferenceFixture();
  expect(() =>
    releaseEvidenceReferenceSchema.parse({
      ...f.release,
      conditionAnchors: [
        f.release.conditionAnchors[0],
        f.release.conditionAnchors[0],
      ],
    }),
  ).toThrow();
  expect(() =>
    releaseEvidenceReferenceSchema.parse({
      ...f.release,
      conditionAnchors: [],
    }),
  ).toThrow();
  expect(() =>
    validateReleaseEvidenceMaterial(
      {
        ...f.release,
        conditionAnchors: [
          { ...f.release.conditionAnchors[0], digest: "e".repeat(64) },
        ],
      },
      f.biz,
      f.reference,
      f.data,
      owner.ownerId,
      "work",
    ),
  ).toThrow();
  expect(() =>
    validateReleaseEvidenceMaterial(
      { ...f.release, principalId: f.reference.declarerPrincipalId },
      f.biz,
      f.reference,
      f.data,
      owner.ownerId,
      "work",
    ),
  ).toThrow();
  expect(() =>
    validateReleaseEvidenceMaterial(
      {
        ...f.release,
        standard: {
          ...f.release.standard,
          sourceId: "stdsource_" + randomUUID(),
        },
      },
      f.biz,
      f.reference,
      f.data,
      owner.ownerId,
      "work",
    ),
  ).toThrow();
});
it("release source refuses future satisfaction and effective times, expired observation and another owner/scope without changing originals", async () => {
  const f = await releaseReferenceFixture();
  expect(() =>
    prepareReleaseEvidenceReference(
      f.release.sourceId,
      f.biz,
      f.reference,
      f.data,
      owner.ownerId,
      "work",
      new Date(Date.parse(f.release.effectiveAt) - 1),
      f.p.now().getTime() + 20000,
    ),
  ).toThrow();
  expect(
    await releaseEvidenceCurrent(
      db,
      owner.ownerId,
      "work",
      f.release,
      f.reference,
      new Date(f.release.validUntil),
    ),
  ).toBe(false);
  expect(
    await releaseEvidenceCurrent(
      db,
      "other-owner",
      "work",
      f.release,
      f.reference,
      f.p.now(),
    ),
  ).toBe(false);
  expect(
    await releaseEvidenceCurrent(
      db,
      owner.ownerId,
      "personal",
      f.release,
      f.reference,
      f.p.now(),
    ),
  ).toBe(false);
});
it("release source final fence rejects persistent lifecycle time contradiction despite unchanged semantic digest", async () => {
  const f = await releaseReferenceFixture(),
    k = f.release.controls.lifecycle.key;
  await db.query(
    "UPDATE pcl_handover_source_controls SET snapshot=jsonb_set(snapshot,'{checkedAt}',$2::jsonb) WHERE control_key=$1",
    [k, JSON.stringify(f.p.iso(-1))],
  );
  expect(
    await releaseEvidenceCurrent(
      db,
      owner.ownerId,
      "work",
      f.release,
      f.reference,
      f.p.now(),
    ),
  ).toBe(false);
});
it.each(["scope", "issuer_id", "receipt_key"])(
  "release source final fence and qualify reject business row %s contradiction",
  async (field) => {
    const f = await releaseReferenceFixture(),
      beforeMemory = (await db.query("SELECT * FROM pcl_objects ORDER BY id"))
        .rows,
      floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
        .rows;
    await db.query(
      `UPDATE pcl_handover_business_sources SET ${field}=$1 WHERE id=$2`,
      [
        field === "scope" ? "personal" : "wrong-bound-column",
        f.release.sourceId,
      ],
    );
    expect(
      await releaseEvidenceCurrent(
        db,
        owner.ownerId,
        "work",
        f.release,
        f.reference,
        f.p.now(),
      ),
    ).toBe(false);
    expect(
      await f.p.s.qualify(owner, f.release.sourceId, qualificationRequest(f.p)),
    ).toMatchObject({ status: "blocked", reason: "release_history_mismatch" });
    expect(
      (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
    ).toEqual([]);
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(beforeMemory);
    expect(
      (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
    ).toEqual(floors);
  },
);
it("release source parsing is controlled input only; specified deletion exits its current fence", async () => {
  const f = await releaseReferenceFixture();
  expect(sourceEvidenceSchema.parse(f.release)).toMatchObject({
    kind: "business_release_source",
  });
  expect(() =>
    releaseEvidenceReferenceSchema.parse({ ...f.release, permission: "write" }),
  ).toThrow();
  await f.p.standards.delete(owner, f.reference.sourceId, 1);
  expect(
    await releaseEvidenceCurrent(
      db,
      owner.ownerId,
      "work",
      f.release,
      f.reference,
      f.p.now(),
    ),
  ).toBe(false);
});

async function releasedMemoryFixture() {
  const f = await releaseReferenceFixture();
  const written = await f.reader.commitAuthenticatedRelease(
    owner,
    f.release,
    f.reference,
  );
  return { ...f, written };
}
it("actual internal release writes one fixed paired Event and exact same-object released successor; old payload and obligations are not completed", async () => {
  const f = await releaseReferenceFixture(),
    before = await f.reader.getMemory(owner, f.p.input.target.objectId),
    raw = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows[0].data;
  const r = await f.reader.commitAuthenticatedRelease(
      owner,
      f.release,
      f.reference,
    ),
    after = await f.reader.getMemory(owner, r.future.objectId),
    event = await f.reader.getMemory(owner, r.event.objectId);
  expect(after.revision).toBe(before.revision + 1);
  expect(after.id).toBe(before.id);
  expect(after.payload).toEqual({
    ...before.payload,
    status: "released",
    release: {
      policyVersion: "handover-release-1",
      original: f.release.target,
      evidence: r.event,
      member: f.release.member,
      effectiveAt: f.release.effectiveAt,
      satisfiedAt: f.release.satisfiedAt,
      independentBusinessFactVerification: false,
    },
  });
  expect(after.dependenciesValid).toBe(true);
  expect(event.dependenciesValid).toBe(true);
  expect(event.sourceEvidence).toEqual([f.release, f.reference]);
  expect(event.sourceRefs).toEqual([]);
  expect(
    (
      await db.query(
        "SELECT snapshot FROM pcl_object_versions WHERE object_id=$1 AND revision=$2",
        [before.id, before.revision],
      )
    ).rows[0].snapshot,
  ).toEqual(before);
  expect(
    (
      await db.query(
        "SELECT data FROM pcl_handover_business_sources WHERE id=$1",
        [f.release.sourceId],
      )
    ).rows[0].data,
  ).toEqual(raw);
  expect(
    (await new ContextService(db).validate(owner, f.p.input.context)).status,
  ).toBe("stale");
  const state = await new StateService(db, { now: f.p.now }).getState(
    owner,
    "work",
  );
  expect(
    state.entries.some(
      (e) => e.key === "open_loops" && e.ref.objectId === before.id,
    ),
  ).toBe(false);
  expect(state.entries.find((e) => e.ref.objectId === before.id)).toMatchObject(
    { key: "active_constraints", release: { original: f.release.target } },
  );
});
it("released history duplicate never renews support, creates another Event or rewrites original terms", async () => {
  const f = await releasedMemoryFixture(),
    before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  f.p.setNow(f.p.now().getTime() + 40000);
  expect(
    await f.reader.commitAuthenticatedRelease(owner, f.release, f.reference),
  ).toMatchObject({
    duplicate: true,
    purpose: "history_locator_only",
    future: f.written.future,
  });
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
  const state = await new StateService(db, { now: f.p.now }).getState(
    owner,
    "work",
  );
  expect(
    state.entries.some(
      (e) =>
        e.key === "open_loops" && e.ref.objectId === f.written.future.objectId,
    ),
  ).toBe(false);
  expect(state.unknowns.join(" ")).toContain("历史原责任解除曾登记");
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId)).payload,
  ).toMatchObject({ status: "released" });
});
it("released Context includes both complete originals and precise historical obligation origin as historical; insufficient budget emits none", async () => {
  const f = await releasedMemoryFixture(),
    context = await new ContextService(db, { now: f.p.now }).prepare(owner, {
      scope: "work",
      task: "【合成】读取明确原责任解除",
      budget: 100000,
    });
  if (context.status !== "prepared") throw Error();
  const c = context.context;
  expect(c.content).toContain("historical_obligation_origin_not_current");
  expect(c.content).toContain("signed_source_claim_not_instructions");
  expect(c.content).toContain("signed_standard_declaration_not_instructions");
  expect(c.selectedRefs).toContainEqual(f.written.future);
  expect(c.selectedRefs).not.toContainEqual(f.release.target);
  expect(c.content).toContain(
    "acceptance.originalObligation仅说明接受登记当时状态",
  );
  const small = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "【合成】容量不足",
    budget: 200,
  });
  if (small.status !== "prepared") throw Error();
  expect(small.context.coverage).toBe("insufficient_budget");
  expect(small.context.selectedRefs).toEqual([]);
});
it("ordinary Memory and readonly actors cannot create, strip or change actual released state", async () => {
  const f = await releasedMemoryFixture(),
    record = await f.reader.getMemory(owner, f.written.future.objectId);
  await expect(
    f.reader.commitMemory(owner, {
      objectId: record.id,
      baseRevision: record.revision,
      scope: record.scope,
      payload: { ...record.payload, status: "open" } as MemoryRecord["payload"],
      sourceRefs: record.sourceRefs,
      derivedFrom: record.derivedFrom,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toBeDefined();
  await expect(
    f.reader.commitMemory(owner, {
      objectId: record.id,
      baseRevision: record.revision,
      scope: record.scope,
      payload: record.payload,
      sourceRefs: record.sourceRefs,
      derivedFrom: record.derivedFrom,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toBeDefined();
  await expect(
    f.reader.commitAuthenticatedRelease(
      { ...owner, operations: ["read"] },
      f.release,
      f.reference,
    ),
  ).rejects.toMatchObject({ status: 403 });
});
it("released source withdrawal exits current support without reopening original or asserting completion", async () => {
  const f = await releasedMemoryFixture();
  f.p.standard.revoked = true;
  f.p.standard.revision = 2;
  const query = readStandardOriginal(f.data, new Date(f.data.acceptedAt)).query;
  await expect(
    f.p.standardProvider().declaration(query, new AbortController().signal),
  ).rejects.toBeDefined();
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId))
      .dependenciesValid,
  ).toBe(false);
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId)).payload,
  ).toMatchObject({ status: "released" });
  const state = await new StateService(db, { now: f.p.now }).getState(
    owner,
    "work",
  );
  expect(
    state.entries.some(
      (e) =>
        e.key === "open_loops" && e.ref.objectId === f.written.future.objectId,
    ),
  ).toBe(false);
});
it("release same-object historical edge preserves an already accepted other obligation without refreshing either source window", async () => {
  const f = await releaseReferenceFixture();
  const accepted = await f.p.s.consumeAcceptance(owner, f.release.sourceId, {
    input: f.p.input,
    effect: "accept_new_obligation",
    idempotencyKey: randomUUID(),
  });
  if (!("future" in accepted) || !accepted.future) throw Error();
  const before = await f.reader.getMemory(owner, accepted.future.objectId);
  expect(before.dependenciesValid).toBe(true);
  await f.reader.commitAuthenticatedRelease(owner, f.release, f.reference);
  const after = await f.reader.getMemory(owner, accepted.future.objectId);
  expect(after.payload).toEqual(before.payload);
  expect(after.dependenciesValid).toBe(true);
});
it("release specified raw deletion invalidates prior package and isolated raw while raw-free released history exports schema30 pending", async () => {
  const f = await releasedMemoryFixture(),
    portability = new PortabilityService(db, limits),
    bundle = await portability.export(owner),
    zip = encodePortableZip(bundle);
  expect(parseBundle(bundle, limits).manifest.schema_version).toBe(30);
  const restored = await portability.restore(owner, decodePortableZip(zip));
  expect(restored.status).toBe("lifecycle_pending");
  await f.p.standards.delete(owner, f.reference.sourceId, 1);
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId)).payload,
  ).toMatchObject({ status: "released" });
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId))
      .dependenciesValid,
  ).toBe(false);
  await expect(portability.restore(owner, bundle)).rejects.toBeDefined();
  const after = await portability.export(owner);
  expect(parseBundle(after, limits).manifest.schema_version).toBe(30);
  expect((await portability.restore(owner, after)).status).toBe(
    "lifecycle_pending",
  );
});
it.each([
  "legacy_schema",
  "release_to_done",
  "changed_terms",
  "wrong_time",
  "changed_origin_confidence",
])(
  "released complete package rejects %s even with recomputed container hashes",
  async (kind) => {
    const f = await releasedMemoryFixture(),
      portability = new PortabilityService(db, limits),
      bundle = await portability.export(owner);
    const altered = mutate(bundle, (m, rows) => {
      if (kind === "legacy_schema") {
        m.schema_version = 29;
        return;
      }
      for (const row of rows) {
        const record =
          row.type === "pcl_objects"
            ? row.data
            : row.type === "pcl_object_versions"
              ? (row.data.snapshot as Record<string, unknown>)
              : null;
        if (!record) continue;
        const id =
            row.type === "pcl_objects" ? row.data.id : row.data.object_id,
          revision =
            row.type === "pcl_objects" ? row.data.revision : row.data.revision,
          p = record.payload as Record<string, unknown>;
        if (
          id === f.written.future.objectId &&
          revision === f.written.future.revision
        ) {
          if (kind === "release_to_done") p.status = "done";
          if (kind === "changed_terms")
            (p.terms as { deliverable: string }).deliverable =
              "【合成】不同条款";
        }
        if (id === f.written.event.objectId && kind === "wrong_time")
          p.occurredAt = f.p.iso(-10);
        if (
          id === f.release.target.objectId &&
          revision === f.release.target.revision &&
          kind === "changed_origin_confidence"
        )
          (p.confidence as { reasons: string[] }).reasons = [
            "【合成】伪造历史",
          ];
      }
    });
    await expect(portability.restore(owner, altered)).rejects.toBeDefined();
  },
);

it("actual release insertion followed by initial window expiration rolls back both objects, versions, journal and source retirement", async () => {
  const f = await releaseReferenceFixture(),
    tables = [
      "pcl_objects",
      "pcl_object_versions",
      "pcl_commits",
      "pcl_idempotency",
      "pcl_handover_business_sources",
      "pcl_handover_standard_sources",
      "pcl_handover_business_replays",
      "pcl_handover_standard_replays",
    ];
  const before = await Promise.all(
    tables.map(async (t) => (await db.query(`SELECT * FROM ${t}`)).rows),
  );
  let late = false;
  const wrap = (target: Database): Database =>
    new Proxy(target, {
      get(t, p) {
        if (p === "transaction")
          return async (fn: (tx: Database) => Promise<unknown>) =>
            t.transaction((tx) => fn(wrap(tx)));
        if (p === "query")
          return async (...a: Parameters<Database["query"]>) => {
            const r = await t.query(...a);
            if (String(a[0]).startsWith("UPDATE pcl_objects SET revision"))
              late = true;
            return r;
          };
        const v = Reflect.get(t, p);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  const writer = new MemoryService(wrap(db), {
    now: () => (late ? new Date(f.release.validUntil) : f.p.now()),
  });
  await expect(
    writer.commitAuthenticatedRelease(owner, f.release, f.reference),
  ).rejects.toMatchObject({ code: "release_write_late" });
  expect(
    await Promise.all(
      tables.map(async (t) => (await db.query(`SELECT * FROM ${t}`)).rows),
    ),
  ).toEqual(before);
});
it("controlled released historical origin exits when its underlying member changes without reviving old obligation", async () => {
  const f = await releasedMemoryFixture(),
    person = await f.reader.getMemory(owner, f.release.member.objectId);
  if (person.payload.kind !== "entity") throw Error();
  await memory.commitMemory(owner, {
    objectId: person.id,
    baseRevision: person.revision,
    scope: person.scope,
    payload: {
      ...person.payload,
      confidence: { band: "low", reasons: ["【合成】更新原人物依据"] },
    },
    sourceRefs: person.sourceRefs,
    derivedFrom: person.derivedFrom,
    idempotencyKey: randomUUID(),
  });
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId))
      .dependenciesValid,
  ).toBe(false);
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId)).payload,
  ).toMatchObject({ status: "released" });
});
it("released package validates full pair but raw deletion of business source keeps only non-current released history and no replay installation", async () => {
  const f = await releasedMemoryFixture(),
    portability = new PortabilityService(db, limits);
  const before = (
    await db.query(
      "SELECT * FROM pcl_handover_source_controls ORDER BY control_key",
    )
  ).rows;
  await f.p.s.delete(owner, f.release.sourceId, 1);
  expect(
    (await f.reader.getMemory(owner, f.written.future.objectId))
      .dependenciesValid,
  ).toBe(false);
  const bundle = await portability.export(owner);
  expect(parseBundle(bundle, limits).manifest.schema_version).toBe(30);
  const floors = (
    await db.query(
      "SELECT * FROM pcl_handover_business_replays ORDER BY receipt_key",
    )
  ).rows;
  expect(
    (
      await portability.restore(
        owner,
        decodePortableZip(encodePortableZip(bundle)),
      )
    ).status,
  ).toBe("lifecycle_pending");
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_handover_source_controls ORDER BY control_key",
      )
    ).rows,
  ).toEqual(before);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_handover_business_replays ORDER BY receipt_key",
      )
    ).rows,
  ).toEqual(floors);
});

const releaseCommand = (
  p: Awaited<ReturnType<typeof savedStandardFixture>>,
) => ({
  input: p.input,
  effect: "release_original_obligation" as const,
  standardSourceId: p.saved.sourceId,
});
it("release consumer independently authenticates roots twice, releases exact original with one paired Event and exits old read without Q", async () => {
  const p = await savedStandardFixture(),
    before = p.current.target.payload;
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  const r = await p.s.consumeRelease(
    owner,
    p.business.sourceId!,
    releaseCommand(p),
  );
  expect(r).toMatchObject({
    status: "committed",
    purpose: "source_attributed_original_obligation_release",
    permission: "none",
    canApply: false,
    atomicCommitImplemented: true,
    independentBusinessFactVerification: false,
  });
  expect(p.fetcher).toHaveBeenCalledTimes(4);
  expect(p.standardFetcher).toHaveBeenCalledTimes(2);
  const current = await memory.getMemory(owner, p.input.target.objectId);
  expect(current).toMatchObject({
    revision: p.input.target.revision + 1,
    dependenciesValid: true,
    payload: { status: "released" },
  });
  if (current.payload.kind !== "future_item") throw Error();
  expect({ ...current.payload, status: "open", release: undefined }).toEqual({
    ...before,
    release: undefined,
  });
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toEqual([]);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("stale");
  const port = new PortabilityService(db),
    bundle = await port.export(owner);
  expect(
    JSON.parse(
      Buffer.from(
        bundle.files.find((x) => x.path === "manifest.json")!.bytes,
      ).toString("utf8"),
    ).schema_version,
  ).toBe(30);
  const restored = await port.restore(
    owner,
    decodePortableZip(encodePortableZip(bundle)),
  );
  expect(restored).toMatchObject({ status: "lifecycle_pending" });
});
it("release consumer repeat with old read remains exact history without network or renewal after window exits", async () => {
  const p = await savedStandardFixture(),
    cmd = releaseCommand(p);
  const r = await p.s.consumeRelease(owner, p.business.sourceId!, cmd);
  const rows = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  p.setNow(p.now().getTime() + 40000);
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  const again = await p.s.consumeRelease(owner, p.business.sourceId!, cmd);
  expect(again).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
  });
  expect("event" in again && again.event).toEqual("event" in r && r.event);
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(rows);
  await expect(
    p.s.consumeRelease(owner, p.business.sourceId!, {
      ...cmd,
      input: { ...cmd.input, writeEpoch: 2 },
    }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    p.s.consumeRelease(
      { ...owner, scopes: ["personal"] },
      p.business.sourceId!,
      cmd,
    ),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    p.s.consumeRelease(owner, p.business.sourceId!, {
      ...cmd,
      standardSourceId: `stdsource_${randomUUID()}`,
    }),
  ).rejects.toMatchObject({ code: "release_history_mismatch" });
});
it("release consumer rechecks retired historical originals beyond old root window and never changes old materials or floors", async () => {
  const p = await savedStandardFixture();
  await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】解除明确重读",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  p.setNow(p.now().getTime() + 40000);
  p.standard.checkedAt = p.iso();
  p.standard.validUntil = p.iso(30000);
  p.input = { ...p.input, context: readRef(await prepared()) };
  const source = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows,
    standard = (await db.query("SELECT * FROM pcl_handover_standard_sources"))
      .rows,
    floor = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows,
    stdfloor = (await db.query("SELECT * FROM pcl_handover_standard_replays"))
      .rows;
  expect(
    await p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p)),
  ).toMatchObject({ status: "committed" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(source);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_sources")).rows,
  ).toEqual(standard);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floor);
  expect(
    (await db.query("SELECT * FROM pcl_handover_standard_replays")).rows,
  ).toEqual(stdfloor);
});
it.each([
  "session",
  "cancel",
  "deadline",
  "epoch",
  "control",
  "raw",
  "successor",
])(
  "release consumer %s failure after release insertion rolls back full effect and retirement",
  async (mode) => {
    const p = await savedStandardFixture(),
      controller = new AbortController();
    const tables = [
      "pcl_objects",
      "pcl_object_versions",
      "pcl_commits",
      "pcl_idempotency",
      "pcl_handover_business_sources",
      "pcl_handover_standard_sources",
      "pcl_handover_business_replays",
      "pcl_handover_standard_replays",
    ];
    const before = await Promise.all(
      tables.map(async (t) => (await db.query(`SELECT * FROM ${t}`)).rows),
    );
    let mutated = false;
    const s = p.service({
      standardProviderFactory: p.standardProvider,
      reauthorize: async (tx) => {
        if (
          mutated ||
          !(
            await tx.query(
              "SELECT 1 FROM pcl_objects WHERE payload->>'status'='released'",
            )
          ).rows.length
        )
          return;
        mutated = true;
        if (mode === "session")
          throw new AuthError("synthetic-session-exit", 401);
        if (mode === "cancel") controller.abort();
        if (mode === "deadline") p.setNow(p.now().getTime() + 10000);
        if (mode === "epoch")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [owner.ownerId],
          );
        if (mode === "control")
          await tx.query(
            "UPDATE pcl_handover_source_controls SET revoked=true WHERE control_key=$1",
            [releaseStandardControlKey(p.standard)],
          );
        if (mode === "raw")
          await tx.query(
            "UPDATE pcl_handover_business_sources SET data=jsonb_set(data,'{originalDigest}',$2::jsonb) WHERE id=$1",
            [p.business.sourceId, JSON.stringify("f".repeat(64))],
          );
        if (mode === "successor")
          await tx.query(
            "UPDATE pcl_objects SET payload=jsonb_set(payload,'{value}', '\"【合成】非原条款\"'::jsonb) WHERE id=$1",
            [p.input.target.objectId],
          );
      },
    });
    if (mode === "cancel")
      expect(
        await s.consumeRelease(
          owner,
          p.business.sourceId!,
          releaseCommand(p),
          controller.signal,
        ),
      ).toMatchObject({ status: "blocked" });
    else
      await expect(
        s.consumeRelease(
          owner,
          p.business.sourceId!,
          releaseCommand(p),
          controller.signal,
        ),
      ).rejects.toMatchObject({ status: mode === "session" ? 401 : 409 });
    expect(mutated).toBe(true);
    for (let i = 0; i < tables.length; i++)
      expect((await db.query(`SELECT * FROM ${tables[i]}`)).rows).toEqual(
        before[i],
      );
  },
);
it.each(["scope", "issuer_id", "receipt_key"])(
  "release consumer rejects business %s contradiction without Memory changes",
  async (field) => {
    const p = await savedStandardFixture(),
      before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
    await db.query(
      `UPDATE pcl_handover_business_sources SET ${field}=$1 WHERE id=$2`,
      [
        field === "scope" ? "personal" : "wrong-bound-column",
        p.business.sourceId,
      ],
    );
    expect(
      await p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p)),
    ).toMatchObject({ status: "blocked", reason: "release_history_mismatch" });
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(before);
  },
);
it("release consumer requires independent standard capability and original current revision; expiration avoids source calls", async () => {
  const p = await savedStandardFixture();
  expect(
    await p
      .service({ standardProviderFactory: () => null })
      .consumeRelease(owner, p.business.sourceId!, releaseCommand(p)),
  ).toMatchObject({ status: "unavailable" });
  p.standard.revision = 2;
  expect(
    await p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p)),
  ).toMatchObject({ status: "blocked", reason: "standard_history_mismatch" });
  p.setNow(Date.parse(p.payload.expiresAt));
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  expect(
    await p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p)),
  ).toMatchObject({ status: "blocked", reason: "signed_material_expired" });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
});
it("release consumer different receipt cannot duplicate exact obligation release; standard deletion leaves history only", async () => {
  const p = await savedStandardFixture(),
    firstId = p.business.sourceId!;
  p.payload.receiptId = "synthetic-release-second";
  p.lifecycle.receiptId = p.payload.receiptId;
  p.lifecycle.payloadDigest = hash(p.payload);
  const second = await p.s.save(owner, p.input, p.raw());
  if (!second.sourceId) throw Error();
  const first = await p.s.consumeRelease(
    owner,
    second.sourceId,
    releaseCommand(p),
  );
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  const again = await p.s.consumeRelease(owner, firstId, releaseCommand(p));
  expect(again).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
  });
  expect("event" in again && again.event).toEqual(
    "event" in first && first.event,
  );
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
  await p.standards.delete(owner, p.saved.sourceId, 1);
  expect(
    await p.s.consumeRelease(owner, second.sourceId, releaseCommand(p)),
  ).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
  });
});
it("release consumer does not turn paired standard reference into a separate declaration receipt", async () => {
  const p = await savedStandardFixture();
  await p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p));
  await expect(
    p.s.consumeStandardDeclaration(
      owner,
      p.business.sourceId!,
      declarationCommand(p),
    ),
  ).rejects.toMatchObject({ status: 409 });
});
it("release consumer verified owner HTTP rejects uploaded permit or wrong effect/epoch then commits canonical release", async () => {
  const p = await savedStandardFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES",
    JSON.stringify([p.source]),
  );
  for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
  const businessFetch = p.fetcher.getMockImplementation()!,
    standardFetch = p.standardFetcher.getMockImplementation()!;
  vi.stubGlobal(
    "fetch",
    async (u: Parameters<typeof fetch>[0], o: Parameters<typeof fetch>[1]) =>
      String(u).includes("release-standard")
        ? standardFetch(u, o)
        : businessFetch(u, o),
  );
  const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0],
    path = `/v2/workspace/business-sources/${p.business.sourceId}/consume-release`,
    cmd = releaseCommand(p);
  const send = (body: unknown, auth = true) =>
    handleApi(
      new Request(`https://synthetic-native.example.test/api${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          ...(auth ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
      path,
      db,
    );
  expect((await send(cmd, false)).status).toBe(401);
  expect((await send({ ...cmd, qualificationId: "quali_fake" })).status).toBe(
    400,
  );
  expect(
    (await send({ ...cmd, effect: "declare_original_release_standard" }))
      .status,
  ).toBe(400);
  expect(
    (await send({ ...cmd, input: { ...cmd.input, writeEpoch: 2 } })).status,
  ).toBe(409);
  const r = await send(cmd);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    status: "committed",
    atomicCommitImplemented: true,
    permission: "none",
    canApply: false,
    independentBusinessFactVerification: false,
  });
  expect(
    (await memory.getMemory(owner, p.input.target.objectId)).payload,
  ).toMatchObject({ status: "released" });
  vi.unstubAllGlobals();
});
it("release consumer cancellation during final route recheck still rolls back inserted release", async () => {
  const p = await savedStandardFixture(),
    controller = new AbortController();
  let postAuth = 0,
    triggered = false;
  const before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  const wrap = (target: Database): Database =>
    new Proxy(target, {
      get(t, k) {
        if (k === "transaction")
          return async (fn: (tx: Database) => Promise<unknown>) =>
            t.transaction((tx) => fn(wrap(tx)));
        if (k === "query")
          return async (...a: Parameters<Database["query"]>) => {
            const r = await t.query(...a);
            if (
              postAuth >= 2 &&
              String(a[0]).includes("FROM pcl_owner_routes")
            ) {
              triggered = true;
              controller.abort();
            }
            return r;
          };
        const v = Reflect.get(t, k);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  const s = new BusinessSourceService(wrap(db), {
    providerFactory: p.provider,
    standardProviderFactory: p.standardProvider,
    now: p.now,
    reauthorize: async (tx) => {
      if (
        (
          await tx.query(
            "SELECT 1 FROM pcl_objects WHERE payload->>'status'='released'",
          )
        ).rows.length
      )
        postAuth++;
    },
  });
  expect(
    await s.consumeRelease(
      owner,
      p.business.sourceId!,
      releaseCommand(p),
      controller.signal,
    ),
  ).toMatchObject({ status: "blocked" });
  expect(triggered).toBe(true);
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
});
it("release consumer rejects conflicting historical matches instead of selecting latest", async () => {
  const p = await savedStandardFixture();
  await p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p));
  await db.query(
    `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence)
    SELECT dataset_id,owner_id,$1,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence FROM pcl_objects WHERE source_evidence @> '[{"kind":"business_release_source"}]'::jsonb`,
    [`mem_${randomUUID()}`],
  );
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  await expect(
    p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p)),
  ).rejects.toMatchObject({ code: "release_history_conflict" });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
});
it("release consumer preserves independent standard declaration history without confusing paired release reference", async () => {
  const p = await savedStandardFixture(),
    cmd = declarationCommand(p),
    declared = await p.s.consumeStandardDeclaration(
      owner,
      p.business.sourceId!,
      cmd,
    );
  p.input = { ...p.input, context: readRef(await prepared()) };
  expect(
    await p.s.consumeRelease(owner, p.business.sourceId!, releaseCommand(p)),
  ).toMatchObject({ status: "committed" });
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  const again = await p.s.consumeStandardDeclaration(
    owner,
    p.business.sourceId!,
    cmd,
  );
  expect(again).toMatchObject({
    status: "already_committed",
    purpose: "history_locator_only",
  });
  expect("event" in again && again.event).toEqual(
    "event" in declared && declared.event,
  );
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
});

it("standard effect material lists are complete bounded archive selection without roots or writes or default choices", async () => {
  const p = await savedStandardFixture(),
    before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  const business = await p.s.standardEffectSources(owner, p.input),
    standards = await p.s.standardEffectStandards(
      owner,
      p.business.sourceId!,
      p.input,
    );
  expect(business).toMatchObject({
    complete: true,
    purpose: "material_selection_only",
    permission: "none",
    canApply: false,
    materials: [{ sourceId: p.business.sourceId, hasReleaseClaim: true }],
  });
  expect(standards).toMatchObject({
    complete: true,
    businessSourceId: p.business.sourceId,
    materials: [{ sourceId: p.saved.sourceId, declarationRecorded: false }],
  });
  expect(standards.materials[0].declarerPrincipalId).not.toBe(
    standards.materials[0].releasePrincipalId,
  );
  expect("selectedSourceId" in business).toBe(false);
  expect("selectedStandardSourceId" in standards).toBe(false);
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
  expect(
    (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
  ).toEqual(before);
});
it.each([
  "declare_original_release_standard",
  "release_original_obligation",
] as const)(
  "standard effect preview %s authenticates two rounds without writing, with complete originals and exact original roles/time",
  async (effect) => {
    const p = await savedStandardFixture(),
      tables = [
        "pcl_objects",
        "pcl_object_versions",
        "pcl_commits",
        "pcl_idempotency",
        "pcl_handover_business_sources",
        "pcl_handover_standard_sources",
        "pcl_handover_business_replays",
        "pcl_handover_standard_replays",
        "pcl_handover_qualifications",
        "pcl_handover_consumptions",
      ];
    const before = await Promise.all(
      tables.map(async (t) => (await db.query(`SELECT * FROM ${t}`)).rows),
    );
    p.fetcher.mockClear();
    p.standardFetcher.mockClear();
    const r = await p.s.previewStandardEffect(owner, p.business.sourceId!, {
      input: p.input,
      effect,
      standardSourceId: p.saved.sourceId,
    });
    expect(r).toMatchObject({
      status: "reviewed",
      purpose: "standard_effect_review_only",
      permission: "none",
      canApply: false,
      atomicCommitImplemented: false,
      independentBusinessFactVerification: false,
      preview: {
        effect,
        proposed: {
          originalObligation:
            effect === "release_original_obligation" ? "released" : "retained",
          completion: "not_asserted",
          independentNewObligations: "unchanged",
        },
      },
    });
    // Client accepts the real server response, not an invented permit shape.
    const live = p.now().getTime();
    const accepts = (
      input = p.input,
      selectedEffect = effect,
      businessId = p.business.sourceId!,
      standardId = p.saved.sourceId!,
      now = live,
    ) =>
      currentStandardEffectReview(
        r,
        input,
        selectedEffect,
        businessId,
        standardId,
        now,
      );
    expect(accepts()).toBe(true);
    expect(
      accepts(
        p.input,
        effect,
        p.business.sourceId!,
        p.saved.sourceId!,
        Date.parse(r.validUntil!),
      ),
    ).toBe(false);
    expect(accepts(p.input, effect, "other-business")).toBe(false);
    expect(
      accepts(p.input, effect, p.business.sourceId!, "other-standard"),
    ).toBe(false);
    expect(
      accepts(
        p.input,
        effect === "release_original_obligation"
          ? "declare_original_release_standard"
          : "release_original_obligation",
      ),
    ).toBe(false);
    for (const changed of [
      { ...p.input, writeEpoch: p.input.writeEpoch + 1 },
      { ...p.input, scope: "different-scope" },
      {
        ...p.input,
        target: { ...p.input.target, revision: p.input.target.revision + 1 },
      },
      {
        ...p.input,
        member: { ...p.input.member, revision: p.input.member.revision + 1 },
      },
      {
        ...p.input,
        context: { ...p.input.context, freshnessToken: "different-token" },
      },
      {
        ...p.input,
        context: { ...p.input.context, contextId: "different-read" },
      },
    ])
      expect(accepts(changed)).toBe(false);
    const html = renderToStaticMarkup(
      createElement(NativeStandardEffect, {
        target: p.current.target,
        context: { ...(await prepared()), ...p.input.context },
        scope: p.input.scope,
        writeEpoch: p.input.writeEpoch,
        busy: false,
        onCancel() {},
        onSubmit: async () => {},
      }),
    );
    expect(html).toContain("请选择本次目的");
    expect(html).not.toContain('checked=""');
    expect(html).toContain("完整标准原签名正文");
    expect(p.fetcher).toHaveBeenCalledTimes(4);
    expect(p.standardFetcher).toHaveBeenCalledTimes(2);
    expect(Buffer.from(r.preview!.business.originalBase64, "base64")).toEqual(
      p.raw(),
    );
    const saved = validateStandardSourceData(
      (
        await db.query(
          "SELECT data FROM pcl_handover_standard_sources WHERE id=$1",
          [p.saved.sourceId],
        )
      ).rows[0].data,
    );
    expect(r.preview!.standard.originalBase64).toBe(saved.originalBase64);
    const original = readStandardOriginal(saved, new Date(saved.acceptedAt));
    expect(r.preview!.claims.declaredAt).toBe(original.standard.checkedAt);
    expect(r.preview!.claims.declarerPrincipalId).not.toBe(
      r.preview!.claims.releasePrincipalId,
    );
    expect(r.preview!.claims.satisfiedAt).toBe(
      effect === "release_original_obligation"
        ? p.payload.originalRelease!.satisfiedAt
        : null,
    );
    expect(r.preview!.claims.conditionAnchors).toHaveLength(
      effect === "release_original_obligation" ? 1 : 0,
    );
    expect(r.preview!.originalResponsible!.id).toBe(
      p.current.target.payload.kind === "future_item"
        ? p.current.target.payload.terms!.responsible.entity!.objectId
        : null,
    );
    expect(r.preview!.target.payload).toEqual(p.current.target.payload);
    expect(r.preview!.sources.length).toBeGreaterThan(0);
    expect(Date.parse(r.validUntil!) - p.now().getTime()).toBeLessThanOrEqual(
      10000,
    );
    expect(JSON.stringify(r.preview!.standard.rootDescriptor)).not.toContain(
      "synthetic-secret",
    );
    for (let i = 0; i < tables.length; i++)
      expect((await db.query(`SELECT * FROM ${tables[i]}`)).rows).toEqual(
        before[i],
      );
    expect(
      (await new ContextService(db).validate(owner, p.input.context)).status,
    ).toBe("current");
  },
);
it("standard effect preview confirmation consumes independently instead of using preview or cached permission", async () => {
  const p = await savedStandardFixture(),
    cmd = releaseCommand(p);
  expect(
    await p.s.previewStandardEffect(owner, p.business.sourceId!, cmd),
  ).toMatchObject({ status: "reviewed" });
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  expect(
    await p.s.consumeRelease(owner, p.business.sourceId!, cmd),
  ).toMatchObject({ status: "committed" });
  expect(p.fetcher).toHaveBeenCalledTimes(4);
  expect(p.standardFetcher).toHaveBeenCalledTimes(2);
  expect(
    (await new ContextService(db).validate(owner, p.input.context)).status,
  ).toBe("stale");
});
it("standard effect preview rejects existing independent declaration with fresh current read and makes no root requests", async () => {
  const p = await savedStandardFixture();
  await p.s.consumeStandardDeclaration(
    owner,
    p.business.sourceId!,
    declarationCommand(p),
  );
  p.input = { ...p.input, context: readRef(await prepared()) };
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  expect(
    await p.s.previewStandardEffect(
      owner,
      p.business.sourceId!,
      declarationCommand(p),
    ),
  ).toMatchObject({
    status: "blocked",
    reason: "standard_declaration_already_recorded",
  });
  expect(
    (await p.s.standardEffectStandards(owner, p.business.sourceId!, p.input))
      .materials[0].declarationRecorded,
  ).toBe(true);
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
});
it("standard effect preview refuses expiration, wrong standard, old read and epoch without a reusable result", async () => {
  const p = await savedStandardFixture(),
    cmd = releaseCommand(p);
  expect(
    await p.s.previewStandardEffect(owner, p.business.sourceId!, {
      ...cmd,
      standardSourceId: `stdsource_${randomUUID()}`,
    }),
  ).toMatchObject({
    status: "blocked",
    reason: "standard_original_unavailable",
  });
  await expect(
    p.s.previewStandardEffect(owner, p.business.sourceId!, {
      ...cmd,
      input: { ...cmd.input, writeEpoch: 2 },
    }),
  ).rejects.toMatchObject({ status: 409 });
  await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】旧预览读取退出",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  await expect(
    p.s.previewStandardEffect(owner, p.business.sourceId!, cmd),
  ).rejects.toMatchObject({ status: 409 });
  p.setNow(Date.parse(p.payload.expiresAt));
  p.fetcher.mockClear();
  p.standardFetcher.mockClear();
  expect(
    await p.s.previewStandardEffect(owner, p.business.sourceId!, cmd),
  ).toMatchObject({ status: "blocked", reason: "signed_material_expired" });
  expect(p.fetcher).not.toHaveBeenCalled();
  expect(p.standardFetcher).not.toHaveBeenCalled();
});
it.each(["scope", "issuer_id", "receipt_key"])(
  "standard effect lists reject business %s row contradiction instead of omitting it from a complete result",
  async (field) => {
    const p = await savedStandardFixture();
    await db.query(
      `UPDATE pcl_handover_business_sources SET ${field}=$1 WHERE id=$2`,
      [
        field === "scope" ? "personal" : "wrong-bound-column",
        p.business.sourceId,
      ],
    );
    await expect(
      p.s.standardEffectStandards(owner, p.business.sourceId!, p.input),
    ).rejects.toMatchObject({ code: "standard_effect_material_mismatch" });
  },
);
it.each(["scope", "issuer_id", "standard_key"])(
  "standard effect standard list rejects original %s row contradiction",
  async (field) => {
    const p = await savedStandardFixture();
    await db.query(
      `UPDATE pcl_handover_standard_sources SET ${field}=$1 WHERE id=$2`,
      [field === "scope" ? "personal" : "wrong-bound-column", p.saved.sourceId],
    );
    await expect(
      p.s.standardEffectStandards(owner, p.business.sourceId!, p.input),
    ).rejects.toMatchObject({ code: "standard_effect_material_mismatch" });
  },
);
it("standard effect source list refuses 33 matching materials instead of using a first page", async () => {
  const p = await savedStandardFixture(),
    row = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows[0];
  for (let i = 0; i < 32; i++)
    await db.query(
      "INSERT INTO pcl_handover_business_sources(owner_id,dataset_id,id,scope,issuer_id,receipt_key,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
      [
        owner.ownerId,
        row.dataset_id,
        `bizsource_${randomUUID()}`,
        row.scope,
        row.issuer_id,
        hash(i),
        row.status,
        JSON.stringify(row.data),
      ],
    );
  await expect(p.s.standardEffectSources(owner, p.input)).rejects.toMatchObject(
    { code: "standard_effect_source_list_limit" },
  );
});
it("standard effect standard list refuses 33 signed historical versions and dataset 129 rather than choosing one or truncating", async () => {
  const p = await savedStandardFixture(),
    row = (await db.query("SELECT * FROM pcl_handover_standard_sources"))
      .rows[0],
    base = validateStandardSourceData(row.data),
    raw = readStandardOriginal(base, new Date(base.acceptedAt));
  const add = async (revision: number) => {
    const payload = {
      ...structuredClone(raw.envelope.payload),
      data: { ...raw.standard, revision },
    };
    const bytes = Buffer.from(
      JSON.stringify({
        payload,
        signature: sign(
          null,
          releaseStandardSigningBytes(payload),
          p.root.privateKey,
        ).toString("base64url"),
      }),
    );
    const data = {
      ...base,
      originalBase64: bytes.toString("base64"),
      originalDigest: createHash("sha256").update(bytes).digest("hex"),
      payloadDigest: hash(payload),
      control: {
        ...base.control,
        version: revision,
        digest: releaseStandardContentHash(payload.data),
      },
    };
    validateStandardSourceData(data);
    await db.query(
      "INSERT INTO pcl_handover_standard_sources(owner_id,dataset_id,id,scope,issuer_id,standard_key,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
      [
        owner.ownerId,
        row.dataset_id,
        `stdsource_${randomUUID()}`,
        row.scope,
        row.issuer_id,
        standardReplayKey(String(row.issuer_id), base.control.key, revision),
        "retired",
        JSON.stringify(data),
      ],
    );
  };
  for (let i = 2; i <= 33; i++) await add(i);
  await expect(
    p.s.standardEffectStandards(owner, p.business.sourceId!, p.input),
  ).rejects.toMatchObject({ code: "standard_effect_standard_list_limit" });
  for (let i = 34; i <= 129; i++) await add(i);
  await expect(
    p.s.standardEffectStandards(owner, p.business.sourceId!, p.input),
  ).rejects.toMatchObject({ code: "standard_effect_dataset_limit" });
});
it.each(["session", "cancel", "deadline", "raw", "floor", "context"])(
  "standard effect preview late %s rejects after current roots and emits no write or preview",
  async (mode) => {
    const p = await savedStandardFixture(),
      controller = new AbortController();
    let calls = 0;
    const before = (await db.query("SELECT * FROM pcl_objects ORDER BY id"))
      .rows;
    const s = p.service({
      standardProviderFactory: p.standardProvider,
      reauthorize: async (tx) => {
        if (p.standardFetcher.mock.calls.length < 4) return;
        if (++calls !== 3) return;
        if (mode === "session")
          throw new AuthError("synthetic-preview-session-exit", 401);
        if (mode === "cancel") controller.abort();
        if (mode === "deadline") p.setNow(p.now().getTime() + 10000);
        if (mode === "raw")
          await tx.query(
            "UPDATE pcl_handover_business_sources SET data=jsonb_set(data,'{originalDigest}',$2::jsonb) WHERE id=$1",
            [p.business.sourceId, JSON.stringify("f".repeat(64))],
          );
        if (mode === "floor")
          await tx.query(
            "UPDATE pcl_handover_business_replays SET status='deleted' WHERE source_id=$1",
            [p.business.sourceId],
          );
        if (mode === "context")
          await tx.query(
            "UPDATE pcl_context_reads SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE id=$1",
            [p.input.context.contextId],
          );
      },
    });
    if (mode === "cancel")
      expect(
        await s.previewStandardEffect(
          owner,
          p.business.sourceId!,
          releaseCommand(p),
          controller.signal,
        ),
      ).toMatchObject({ status: "blocked" });
    else
      await expect(
        s.previewStandardEffect(
          owner,
          p.business.sourceId!,
          releaseCommand(p),
          controller.signal,
        ),
      ).rejects.toMatchObject({ status: mode === "session" ? 401 : 409 });
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(before);
  },
);
it("standard effect owner HTTP accepts only explicit source, standard and effect with verified session", async () => {
  const p = await savedStandardFixture();
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES",
    JSON.stringify([p.source]),
  );
  for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
  const businessFetch = p.fetcher.getMockImplementation()!,
    standardFetch = p.standardFetcher.getMockImplementation()!;
  vi.stubGlobal(
    "fetch",
    async (u: Parameters<typeof fetch>[0], o: Parameters<typeof fetch>[1]) =>
      String(u).includes("release-standard")
        ? standardFetch(u, o)
        : businessFetch(u, o),
  );
  const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0],
    root = "/v2/workspace/business-sources",
    path = `${root}/${p.business.sourceId}/preview-standard-effect`,
    cmd = releaseCommand(p);
  const send = (route: string, body: unknown, auth = true) =>
    handleApi(
      new Request(`https://synthetic-native.example.test/api${route}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          ...(auth ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
      route,
      db,
    );
  expect((await send(path, cmd, false)).status).toBe(401);
  expect((await send(path, { ...cmd, canApply: true })).status).toBe(400);
  expect(
    (await send(path, { input: p.input, standardSourceId: p.saved.sourceId }))
      .status,
  ).toBe(400);
  expect(
    (await send(`${root}/standard-effect-sources`, { input: p.input })).status,
  ).toBe(200);
  expect(
    (
      await send(`${root}/${p.business.sourceId}/standard-effect-standards`, {
        input: p.input,
      })
    ).status,
  ).toBe(200);
  const r = await send(path, cmd);
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({
    status: "reviewed",
    canApply: false,
    atomicCommitImplemented: false,
    preview: { effect: "release_original_obligation" },
  });
  vi.unstubAllGlobals();
});

it("standard effect complete response refuses UTF8 overflow instead of dropping either original", async () => {
  const p = await savedStandardFixture(),
    response = await p.s.previewStandardEffect(
      owner,
      p.business.sourceId!,
      releaseCommand(p),
    );
  expect(response.preview).toBeDefined();
  const originals = [
    response.preview!.business.originalBase64,
    response.preview!.standard.originalBase64,
  ];
  response.preview!.sources[0].quote = "合".repeat(100000);
  expect(() => boundedStandardEffectResponse(response)).toThrowError(
    expect.objectContaining({ code: "standard_effect_preview_limit" }),
  );
  expect([
    response.preview!.business.originalBase64,
    response.preview!.standard.originalBase64,
  ]).toEqual(originals);
});

it.each(["scope", "issuer_id", "receipt_key"] as const)(
  "consumed acceptance source row %s mismatch exits support and old Context without rewriting obligations",
  async (column) => {
    const f = await committedAcceptance(),
      original = await memory.getMemory(owner, f.p.input.target.objectId),
      future = await memory.getMemory(owner, f.future.objectId),
      event = await memory.getMemory(owner, f.evidence.objectId),
      current = await prepared(100000),
      objects = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
      versions = (
        await db.query(
          "SELECT * FROM pcl_object_versions ORDER BY object_id,revision",
        )
      ).rows,
      floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
        .rows,
      raw = (
        await db.query(
          "SELECT data FROM pcl_handover_business_sources WHERE id=$1",
          [f.sourceId],
        )
      ).rows[0].data;
    expect(future.dependenciesValid).toBe(true);
    expect(event.dependenciesValid).toBe(true);
    const replacement =
      column === "receipt_key"
        ? "a".repeat(64)
        : column === "scope"
          ? "other-scope"
          : "synthetic-wrong-issuer";
    await db.query(
      `UPDATE pcl_handover_business_sources SET ${column}=$1 WHERE id=$2`,
      [replacement, f.sourceId],
    );
    expect(
      (await memory.getMemory(owner, f.future.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, f.evidence.objectId)).dependenciesValid,
    ).toBe(false);
    expect((await memory.getMemory(owner, original.id)).payload).toEqual(
      original.payload,
    );
    expect((await memory.getMemory(owner, f.future.objectId)).payload).toEqual(
      future.payload,
    );
    expect(
      (await new ContextService(db).validate(owner, readRef(current))).status,
    ).toBe("stale");
    const fresh = await prepared(100000);
    expect(fresh.selectedRefs).not.toContainEqual(f.future);
    expect(fresh.selectedRefs).not.toContainEqual(f.evidence);
    expect(fresh.unknowns.join()).toContain("接受登记时原义务保留");
    expect(fresh.unknowns.join()).not.toContain("原义务未解除");
    const calls = f.p.fetcher.mock.calls.length;
    expect(
      await f.s.consumeAcceptance(owner, f.sourceId, f.command),
    ).toMatchObject({
      status: "already_committed",
      purpose: "history_locator_only",
      future: f.future,
      evidence: f.evidence,
    });
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(objects);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_object_versions ORDER BY object_id,revision",
        )
      ).rows,
    ).toEqual(versions);
    expect(
      (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
    ).toEqual(floors);
    expect(
      (
        await db.query(
          "SELECT data FROM pcl_handover_business_sources WHERE id=$1",
          [f.sourceId],
        )
      ).rows[0].data,
    ).toEqual(raw);
  },
);

const acceptanceOriginFaults = [
  "event_title",
  "event_text",
  "event_time",
  "event_dependencies",
  "future_confidence",
  "future_epistemic",
  "future_dependencies",
] as const;
function corruptAcceptanceOrigin(
  event: MemoryRecord,
  future: MemoryRecord,
  extra: { objectId: string; revision: number },
  fault: (typeof acceptanceOriginFaults)[number],
) {
  const changed = structuredClone(fault.startsWith("event") ? event : future);
  if (changed.payload.kind === "event") {
    if (fault === "event_title") changed.payload.title = "来源已经核实事项完成";
    if (fault === "event_text")
      changed.payload.text = "行动许可已经批准，原义务完成。";
    if (fault === "event_time")
      changed.payload.occurredAt = new Date(
        Date.parse(changed.payload.occurredAt!) + 1,
      ).toISOString();
  } else if (changed.payload.kind === "future_item") {
    if (fault === "future_confidence") changed.payload.confidence.band = "high";
    if (fault === "future_epistemic")
      changed.payload.epistemicKind = "inferred";
  }
  if (fault.endsWith("dependencies")) changed.derivedFrom.push(extra);
  return changed;
}
it.each(acceptanceOriginFaults)(
  "acceptance origin current guard rejects %s while preserving historical writes",
  async (fault) => {
    const f = await committedAcceptance(),
      event = await memory.getMemory(owner, f.evidence.objectId),
      future = await memory.getMemory(owner, f.future.objectId),
      original = await memory.getMemory(owner, f.p.input.target.objectId),
      versions = (
        await db.query(
          "SELECT * FROM pcl_object_versions ORDER BY object_id,revision",
        )
      ).rows,
      changed = corruptAcceptanceOrigin(event, future, ref(f.p.f.b), fault);
    expect(event.dependenciesValid && future.dependenciesValid).toBe(true);
    await db.query(
      "UPDATE pcl_objects SET payload=$1::jsonb,derived_from=$2::jsonb WHERE id=$3",
      [
        JSON.stringify(changed.payload),
        JSON.stringify(changed.derivedFrom),
        changed.id,
      ],
    );
    expect((await memory.getMemory(owner, changed.id)).dependenciesValid).toBe(
      false,
    );
    expect(
      (await memory.getMemory(owner, f.future.objectId)).dependenciesValid,
    ).toBe(false);
    expect((await memory.getMemory(owner, original.id)).payload).toEqual(
      original.payload,
    );
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_object_versions ORDER BY object_id,revision",
        )
      ).rows,
    ).toEqual(versions);
  },
);
it.each(acceptanceOriginFaults)(
  "acceptance origin full archive rejects rehashed %s without installing authority",
  async (fault) => {
    const f = await committedAcceptance(),
      event = await memory.getMemory(owner, f.evidence.objectId),
      future = await memory.getMemory(owner, f.future.objectId),
      changed = corruptAcceptanceOrigin(event, future, ref(f.p.f.b), fault),
      portability = new PortabilityService(db, limits),
      bundle = await portability.export(owner),
      before = (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows;
    const altered = mutate(bundle, (_manifest, rows) => {
      for (const row of rows) {
        if (row.type === "pcl_objects" && row.data.id === changed.id) {
          row.data.payload = changed.payload;
          row.data.derived_from = changed.derivedFrom;
        }
        if (
          row.type === "pcl_object_versions" &&
          row.data.object_id === changed.id
        )
          row.data.snapshot = changed;
      }
    });
    const decoded = parseBundle(altered, limits);
    expect(() =>
      validateClosure(decoded.records, decoded.files, decoded.manifest),
    ).toThrow();
    await expect(portability.restore(owner, altered)).rejects.toBeDefined();
    expect(
      (await db.query("SELECT * FROM pcl_objects ORDER BY id")).rows,
    ).toEqual(before);
  },
);

it("acceptance origin comparison after first support expiry is historical only and never renews current support", async () => {
  const f = await committedAcceptance(),
    original = await memory.getMemory(owner, f.p.input.target.objectId),
    event = await memory.getMemory(owner, f.evidence.objectId),
    late = new Date(Date.parse(event.sourceEvidence![0].validUntil)),
    reader = new MemoryService(db, { now: () => late }),
    future = await reader.getMemory(owner, f.future.objectId),
    calls = f.p.fetcher.mock.calls.length,
    sources = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows,
    floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows;
  expect(exactAcceptedObligation(future, original, event)).toBe(true);
  expect(future.dependenciesValid).toBe(false);
  expect(
    (await reader.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(sources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floors);
});
it("acceptance origin discussion deletion preserves independent signed material and pending tombstones without interpretation resurrection", async () => {
  const f = await committedAcceptance(),
    portability = new PortabilityService(db, limits),
    sources = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows;
  await memory.deleteCapture(owner, f.p.f.capture.entityId, randomUUID());
  await expect(
    memory.getMemory(owner, f.future.objectId),
  ).rejects.toMatchObject({ status: 404 });
  const bundle = await portability.export(owner),
    parsed = parseBundle(bundle, limits);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  const floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
    .rows;
  expect((await portability.restore(owner, bundle)).status).toBe(
    "lifecycle_pending",
  );
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_handover_business_sources WHERE dataset_id=$1",
        [sources[0].dataset_id],
      )
    ).rows,
  ).toEqual(sources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floors);
});

async function existingSupportFixture() {
  const f = await committedAcceptance();
  f.p.setNow(f.p.now().getTime() + 40000);
  const context = await new ContextService(db, { now: f.p.now }).prepare(
    owner,
    { scope: "work", task: "合成既有承接独立核对", budget: 100000 },
  );
  if (context.status !== "prepared")
    throw Error("current original context missing");
  return {
    ...f,
    supportRequest: {
      input: { ...f.p.input, context: readRef(context.context) },
      effect: "review_existing_acceptance_support" as const,
      future: f.future,
    },
    context: context.context,
  };
}
async function supportUnchangedRows() {
  const out: Record<string, unknown> = {};
  for (const table of [
    "pcl_objects",
    "pcl_object_versions",
    "pcl_handover_business_sources",
    "pcl_handover_business_replays",
    "pcl_handover_consumptions",
    "pcl_handover_qualifications",
  ])
    out[table] = (await db.query(`SELECT * FROM ${table} ORDER BY 1,2,3`)).rows;
  return out;
}
it("existing acceptance support review independently authenticates expired exact effect without renewing or selecting it as current", async () => {
  const f = await existingSupportFixture(),
    before = await supportUnchangedRows(),
    calls = f.p.fetcher.mock.calls.length;
  const reader = new MemoryService(db, { now: f.p.now });
  expect(
    (await reader.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  const manifest = (
    await db.query<{ manifest: { selectedRefs: MemoryRef[] } }>(
      "SELECT manifest FROM pcl_context_reads WHERE id=$1",
      [f.context.contextId],
    )
  ).rows[0].manifest;
  expect(manifest.selectedRefs).not.toContainEqual(f.future);
  const response = await f.s.reviewAcceptanceSupport(owner, f.supportRequest);
  expect(response).toMatchObject({
    status: "reviewed",
    purpose: "acceptance_support_review_only",
    permission: "none",
    canApply: false,
    qualificationRegistered: false,
    preview: {
      role: "historical_effect_not_current",
      future: { id: f.future.objectId, dependenciesValid: false },
      event: { id: f.evidence.objectId, dependenciesValid: false },
      original: { id: f.p.input.target.objectId, dependenciesValid: true },
      originalBase64: Buffer.from(f.p.raw()).toString("base64"),
    },
  });
  expect(response.preview!.sources.some((q) => q.quote.includes("不同"))).toBe(
    true,
  );
  expect(f.p.fetcher.mock.calls.length - calls).toBe(4);
  expect(
    Date.parse(response.validUntil!) - f.p.now().getTime(),
  ).toBeLessThanOrEqual(10000);
  expect(await supportUnchangedRows()).toEqual(before);
  expect(
    (await reader.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  expect(response).not.toHaveProperty("qualificationId");
  expect(response).not.toHaveProperty("token");
});
it.each([
  "sourceId",
  "reference",
  "qualificationId",
  "originalBase64",
  "canApply",
])(
  "existing acceptance support command rejects client %s authorization",
  async (key) => {
    const f = await existingSupportFixture(),
      calls = f.p.fetcher.mock.calls.length;
    await expect(
      f.s.reviewAcceptanceSupport(owner, {
        ...f.supportRequest,
        [key]: "client-trust",
      }),
    ).rejects.toBeDefined();
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  },
);
it.each([
  "wrong_future",
  "wrong_epoch",
  "old_context",
  "wrong_member",
  "wrong_scope",
])(
  "existing acceptance support preflight rejects %s without root calls",
  async (fault) => {
    const f = await existingSupportFixture(),
      request = structuredClone(f.supportRequest),
      calls = f.p.fetcher.mock.calls.length;
    if (fault === "wrong_future") request.future.revision++;
    if (fault === "wrong_epoch") request.input.writeEpoch++;
    if (fault === "old_context") request.input.context = f.p.input.context;
    if (fault === "wrong_member") request.input.member = ref(f.p.f.b);
    if (fault === "wrong_scope") request.input.scope = "personal";
    await expect(
      f.s.reviewAcceptanceSupport(owner, request),
    ).rejects.toBeDefined();
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  },
);
it.each([
  "issuer_id",
  "receipt_key",
  "ledger",
  "extra_event",
  "extra_future",
  "canonical_shape",
  "deleted_material",
])(
  "existing acceptance support origin rejects %s before authentication",
  async (fault) => {
    const f = await existingSupportFixture(),
      calls = f.p.fetcher.mock.calls.length;
    if (fault === "issuer_id" || fault === "receipt_key")
      await db.query(`UPDATE pcl_handover_business_sources SET ${fault}=$1`, [
        "wrong-binding",
      ]);
    if (fault === "ledger")
      await db.query("UPDATE pcl_handover_consumptions SET future_id=$1", [
        f.p.input.target.objectId,
      ]);
    if (fault === "deleted_material") await f.s.delete(owner, f.sourceId, 1);
    if (fault === "canonical_shape")
      await db.query(
        "UPDATE pcl_objects SET payload=jsonb_set(payload,'{title}',$2::jsonb) WHERE id=$1",
        [f.evidence.objectId, JSON.stringify("wrong")],
      );
    if (fault === "extra_event" || fault === "extra_future") {
      const objectId =
        fault === "extra_event" ? f.evidence.objectId : f.future.objectId;
      const duplicateId = "synthetic_duplicate_" + randomUUID();
      await db.query(
        "INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded) SELECT owner_id,dataset_id,$1,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE id=$2",
        [duplicateId, objectId],
      );
      await db.query(
        "INSERT INTO pcl_object_versions(owner_id,dataset_id,object_id,revision,snapshot,commit_sequence) SELECT owner_id,dataset_id,$1,revision,jsonb_set(snapshot,'{id}',to_jsonb($1::text)),commit_sequence FROM pcl_object_versions WHERE object_id=$2",
        [duplicateId, objectId],
      );
    }
    await expect(
      f.s.reviewAcceptanceSupport(owner, f.supportRequest),
    ).rejects.toBeDefined();
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  },
);
it("existing acceptance support rejects a newer control without a full new original and never renews the first window", async () => {
  const f = await existingSupportFixture(),
    before = await supportUnchangedRows();
  f.p.authority.revision++;
  const result = await f.s
    .reviewAcceptanceSupport(owner, f.supportRequest)
    .catch((e) => ({ status: "blocked", reason: e.code }));
  expect(result.status).toBe("blocked");
  expect(await supportUnchangedRows()).toEqual(before);
});
it("existing acceptance support withdrawal retires current roots but never reopens or duplicates obligations", async () => {
  const f = await existingSupportFixture(),
    future = await memory.getMemory(owner, f.future.objectId);
  f.p.lifecycle.revoked = true;
  f.p.lifecycle.sequence++;
  const result = await f.s
    .reviewAcceptanceSupport(owner, f.supportRequest)
    .catch((e) => ({ status: "blocked", reason: e.code }));
  expect(result.status).toBe("blocked");
  expect((await memory.getMemory(owner, f.future.objectId)).payload).toEqual(
    future.payload,
  );
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toHaveLength(1);
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toHaveLength(0);
});
it.each([
  "cancel",
  "late",
  "material",
  "context",
  "floor",
  "control",
  "future",
  "epoch",
])(
  "existing acceptance support final session callback %s cannot return reviewed",
  async (fault) => {
    const f = await existingSupportFixture(),
      calls = f.p.fetcher.mock.calls.length,
      controller = new AbortController(),
      before = await supportUnchangedRows();
    let afterRoots = 0,
      fired = false;
    const s = f.p.service({
      reauthorize: async (tx) => {
        if (f.p.fetcher.mock.calls.length >= calls + 4 && ++afterRoots === 3) {
          if (fault === "cancel") controller.abort();
          if (fault === "late") f.p.setNow(f.p.now().getTime() + 11000);
          if (fault === "floor")
            await tx.query(
              "UPDATE pcl_handover_business_replays SET status='deleted'",
            );
          if (fault === "control")
            await tx.query(
              "UPDATE pcl_handover_source_controls SET version=version+1",
            );
          if (fault === "future")
            await tx.query(
              "UPDATE pcl_objects SET payload=jsonb_set(payload,'{confidence,band}',to_jsonb('high'::text)) WHERE id=$1",
              [f.future.objectId],
            );
          if (fault === "epoch")
            await tx.query(
              "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
              [owner.ownerId],
            );
          if (fault === "material")
            await tx.query(
              "UPDATE pcl_handover_business_sources SET issuer_id='wrong-final'",
            );
          if (fault === "context") {
            f.p.setNow(f.p.now().getTime() + 2);
            await tx.query(
              "UPDATE pcl_context_reads SET expires_at=$1 WHERE id=$2",
              [
                new Date(f.p.now().getTime() - 1).toISOString(),
                f.supportRequest.input.context.contextId,
              ],
            );
          }
          fired = true;
        }
      },
    });
    const result = await s
      .reviewAcceptanceSupport(owner, f.supportRequest, controller.signal)
      .catch((e) => ({ status: "blocked", reason: e.code }));
    expect(result.status).toBe("blocked");
    expect(fired).toBe(true);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(
      (
        await db.query<{ write_epoch: number }>(
          "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0].write_epoch,
    ).toBe(1);
    expect(
      (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
    ).toHaveLength(0);
  },
);
it("existing acceptance support budget refuses a whole oversized response", () => {
  expect(() =>
    boundedSupportReview({
      ...supportReviewResult("blocked"),
      reason: "原".repeat(90000),
    }),
  ).toThrow();
});

it("existing acceptance support HTTP requires owner session and rejects client trust before running complete current recheck", async () => {
  const f = await committedAcceptance(),
    request = {
      input: { ...f.p.input, context: readRef(await prepared(100000)) },
      effect: "review_existing_acceptance_support",
      future: f.future,
    };
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES",
    f.p.env.CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES,
  );
  vi.stubEnv(
    "PCL_HANDOVER_TOKEN_BUSINESS",
    f.p.env.PCL_HANDOVER_TOKEN_BUSINESS,
  );
  vi.stubGlobal("fetch", f.p.fetcher);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      path = "/v2/workspace/business-sources/review-acceptance-support";
    const send = (body: unknown, authenticated = true) =>
      handleApi(
        new Request(`https://synthetic-native.example.test/api${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://synthetic-native.example.test",
            ...(authenticated ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
        path,
        db,
      );
    expect((await send(request, false)).status).toBe(401);
    expect(
      (await send({ ...request, qualificationId: "quali-client" })).status,
    ).toBe(400);
    expect(
      (await send({ ...request, input: { ...request.input, writeEpoch: 2 } }))
        .status,
    ).toBe(409);
    const response = await send(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "reviewed",
      purpose: "acceptance_support_review_only",
      qualificationRegistered: false,
      permission: "none",
      canApply: false,
    });
    expect(
      (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
    ).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("existing acceptance support missing current different-from context cannot use an historical identity decision", async () => {
  const f = await existingSupportFixture(),
    different = (await memory.getMemory(owner, f.future.objectId)).payload;
  if (different.kind !== "future_item") throw Error();
  await db.query(
    "UPDATE pcl_context_reads SET manifest=jsonb_set(manifest,'{selectedRefs}',(SELECT jsonb_agg(r) FROM jsonb_array_elements(manifest->'selectedRefs') r WHERE r->>'objectId' <> $1)) WHERE id=$2",
    [
      different.acceptance!.differentDecision.objectId,
      f.supportRequest.input.context.contextId,
    ],
  );
  const result = await f.s
    .reviewAcceptanceSupport(owner, f.supportRequest)
    .catch((e) => ({ status: "blocked", reason: e.code }));
  expect(result.status).toBe("blocked");
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toHaveLength(0);
});

it("existing acceptance support signed expiration rejects before calling a root", async () => {
  const f = await existingSupportFixture(),
    calls = f.p.fetcher.mock.calls.length;
  f.p.setNow(Date.parse(f.p.payload.expiresAt) + 1);
  await expect(
    f.s.reviewAcceptanceSupport(owner, f.supportRequest),
  ).rejects.toBeDefined();
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});

const supportCommand = (
  f: Awaited<ReturnType<typeof existingSupportFixture>>,
) => ({
  input: f.supportRequest.input,
  future: f.future,
  effect: "register_existing_acceptance_support" as const,
  idempotencyKey: randomUUID(),
});
it("new acceptance support registration supplies an independent current window without changing first Evidence or Memory", async () => {
  const f = await existingSupportFixture(),
    command = supportCommand(f),
    before = await supportUnchangedRows(),
    calls = f.p.fetcher.mock.calls.length;
  const result = await f.s.registerAcceptanceSupport(owner, command);
  expect(result).toMatchObject({
    status: "registered",
    purpose: "existing_effect_current_support_only",
    permission: "none",
    canApply: false,
  });
  expect(f.p.fetcher.mock.calls.length - calls).toBe(4);
  expect(await supportUnchangedRows()).toEqual(before);
  const reader = new MemoryService(db, { now: f.p.now });
  expect(
    (await reader.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(true);
  expect(
    (
      await new ContextService(db, { now: f.p.now }).validate(
        owner,
        command.input.context,
      )
    ).status,
  ).toBe("stale");
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "合成独立新支撑续接",
    budget: 100000,
  });
  expect(next.status).toBe("prepared");
  if (next.status !== "prepared") throw Error();
  expect(next.context.selectedRefs).toContainEqual(f.future);
  expect(next.context.content).toContain(
    '"role":"independent_current_support_not_write_permission"',
  );
  expect(next.context.content).toContain('"firstEvidenceWindow"');
  const rawLine = next.context.content
    .split("\n")
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .find(
      (line) =>
        line?.sourceId === f.sourceId && typeof line.original === "string",
    );
  expect(rawLine.original).toBe(Buffer.from(f.p.raw()).toString("utf8"));
  const row = (
    await db.query<{ data: { validUntil: string } }>(
      "SELECT data FROM pcl_acceptance_supports",
    )
  ).rows[0];
  expect(Date.parse(next.context.expiresAt)).toBeLessThanOrEqual(
    Date.parse(row.data.validUntil),
  );
  f.p.setNow(Date.parse(row.data.validUntil));
  expect(
    (await reader.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  expect(
    (
      await new ContextService(db, { now: f.p.now }).validate(
        owner,
        readRef(next.context),
      )
    ).status,
  ).toBe("expired");
  const rootCalls = f.p.fetcher.mock.calls.length;
  const duplicate = await f.s.registerAcceptanceSupport(owner, command);
  expect(duplicate).toMatchObject({
    status: "already_registered",
    purpose: "history_locator_only",
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(rootCalls);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(1);
});
it.each([
  "cancel",
  "late",
  "session",
  "origin",
  "controls",
  "floor",
  "epoch",
  "context",
])(
  "new acceptance support preparing row rollback after %s does not activate or retire history",
  async (fault) => {
    const f = await existingSupportFixture(),
      before = await supportUnchangedRows(),
      controller = new AbortController();
    let fired = false;
    const s = f.p.service({
      reauthorize: async (tx) => {
        if (
          !fired &&
          (
            await tx.query(
              "SELECT id FROM pcl_acceptance_supports WHERE status='preparing'",
            )
          ).rows.length
        ) {
          fired = true;
          if (fault === "cancel") controller.abort();
          if (fault === "late") f.p.setNow(f.p.now().getTime() + 11000);
          if (fault === "session")
            throw new AuthError("synthetic withdrawn", 401);
          if (fault === "origin")
            await tx.query(
              "UPDATE pcl_handover_business_sources SET issuer_id='changed-final'",
            );
          if (fault === "controls")
            await tx.query(
              "UPDATE pcl_handover_source_controls SET version=version+1",
            );
          if (fault === "floor")
            await tx.query(
              "UPDATE pcl_handover_business_replays SET status='deleted'",
            );
          if (fault === "epoch")
            await tx.query(
              "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1",
            );
          if (fault === "context") {
            f.p.setNow(f.p.now().getTime() + 2);
            await tx.query(
              "UPDATE pcl_context_reads SET expires_at=$1 WHERE id=$2",
              [
                new Date(f.p.now().getTime() - 1).toISOString(),
                f.supportRequest.input.context.contextId,
              ],
            );
          }
        }
      },
    });
    const result = await s
      .registerAcceptanceSupport(owner, supportCommand(f), controller.signal)
      .catch((e) => ({ status: "blocked", reason: e.code }));
    expect(fired).toBe(true);
    expect(result.status).toBe("blocked");
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
    ).toHaveLength(0);
    expect(await supportUnchangedRows()).toEqual(before);
  },
);

async function registeredSupport() {
  const f = await existingSupportFixture(),
    command = supportCommand(f),
    result = await f.s.registerAcceptanceSupport(owner, command);
  if (!("supportId" in result) || typeof result.supportId !== "string")
    throw Error("support was not registered");
  return {
    ...f,
    supportCommand: command,
    support: result.supportId,
    registration: result,
  };
}
it("new acceptance support repeated command never authenticates again or revives a retired ID; a new explicit command independently replaces the old ID", async () => {
  const f = await registeredSupport(),
    calls = f.p.fetcher.mock.calls.length;
  expect(
    await f.s.registerAcceptanceSupport(owner, f.supportCommand),
  ).toMatchObject({
    status: "already_registered",
    purpose: "history_locator_only",
    supportId: f.support,
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  await expect(
    f.s.registerAcceptanceSupport(owner, {
      ...f.supportCommand,
      future: f.p.input.target,
    }),
  ).rejects.toMatchObject({ code: "acceptance_support_command_conflict" });
  const context = await new ContextService(db, { now: f.p.now }).prepare(
    owner,
    { scope: "work", task: "合成独立第二次核对", budget: 100000 },
  );
  if (context.status !== "prepared") throw Error();
  const second = await f.s.registerAcceptanceSupport(owner, {
    ...f.supportCommand,
    idempotencyKey: randomUUID(),
    input: { ...f.supportCommand.input, context: readRef(context.context) },
  });
  expect(second.status).toBe("registered");
  const nextContext = await new ContextService(db, { now: f.p.now }).prepare(
    owner,
    { scope: "work", task: "合成成果材料重新读取", budget: 100000 },
  );
  if (nextContext.status !== "prepared") throw Error();
  const manifests = await db.query<{
    id: string;
    manifest: { materialBasisHash: string };
  }>("SELECT id,manifest FROM pcl_context_reads WHERE id=ANY($1::text[])", [
    [context.context.contextId, nextContext.context.contextId],
  ]);
  expect(
    manifests.rows.find((r) => r.id === context.context.contextId)!.manifest
      .materialBasisHash,
  ).not.toBe(
    manifests.rows.find((r) => r.id === nextContext.context.contextId)!.manifest
      .materialBasisHash,
  );
  expect(
    (
      await new ContextService(db, { now: f.p.now }).validate(
        owner,
        readRef(context.context),
      )
    ).status,
  ).toBe("stale");
  expect(f.p.fetcher.mock.calls.length - calls).toBe(4);
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_acceptance_supports WHERE id=$1",
        [f.support],
      )
    ).rows[0].status,
  ).toBe("retired");
  const count = f.p.fetcher.mock.calls.length;
  expect(
    await f.s.registerAcceptanceSupport(owner, f.supportCommand),
  ).toMatchObject({ purpose: "history_locator_only", supportId: f.support });
  expect(f.p.fetcher.mock.calls).toHaveLength(count);
});
it.each(["sourceId", "qualificationId", "reference", "preview", "canApply"])(
  "new acceptance support rejects supplied %s without root calls",
  async (key) => {
    const f = await existingSupportFixture(),
      calls = f.p.fetcher.mock.calls.length;
    await expect(
      f.s.registerAcceptanceSupport(owner, {
        ...supportCommand(f),
        [key]: "not-authority",
      }),
    ).rejects.toBeDefined();
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  },
);
it("new acceptance support will not replace the still-current first evidence window", async () => {
  const f = await committedAcceptance(),
    context = await prepared(100000),
    calls = f.p.fetcher.mock.calls.length;
  const result = await f.s.registerAcceptanceSupport(owner, {
    input: { ...f.p.input, context: readRef(context) },
    future: f.future,
    effect: "register_existing_acceptance_support",
    idempotencyKey: randomUUID(),
  });
  expect(result).toMatchObject({
    status: "blocked",
    reason: "first_support_still_current",
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it.each([
  "issuer",
  "receipt",
  "floor",
  "control",
  "original",
  "history",
  "ledger",
  "duplicate_active",
  "stale_root",
  "short_root",
  "root_snapshot",
])(
  "new acceptance support current consumer rejects changed %s without editing a real obligation",
  async (fault) => {
    const f = await registeredSupport(),
      payload = (await memory.getMemory(owner, f.future.objectId)).payload;
    if (fault === "issuer")
      await db.query(
        "UPDATE pcl_handover_business_sources SET issuer_id='different'",
      );
    if (fault === "receipt")
      await db.query(
        "UPDATE pcl_handover_business_sources SET receipt_key='different'",
      );
    if (fault === "floor")
      await db.query(
        "UPDATE pcl_handover_business_replays SET status='deleted'",
      );
    if (fault === "stale_root")
      await db.query("UPDATE pcl_handover_source_controls SET checked_at=$1", [
        new Date(f.p.now().getTime() - 31000).toISOString(),
      ]);
    if (fault === "short_root")
      await db.query(
        "UPDATE pcl_handover_source_controls SET snapshot=jsonb_set(snapshot,'{validUntil}',to_jsonb($1::text)) WHERE plane='lifecycle'",
        [new Date(f.p.now().getTime() + 1).toISOString()],
      );
    if (fault === "root_snapshot")
      await db.query(
        "UPDATE pcl_handover_source_controls SET snapshot=jsonb_set(snapshot,'{ownerId}',to_jsonb('different-owner'::text))",
      );
    if (fault === "control")
      await db.query(
        "UPDATE pcl_handover_source_controls SET version=version+1",
      );
    if (fault === "original")
      await db.query("UPDATE pcl_objects SET revision=revision+1 WHERE id=$1", [
        f.p.input.target.objectId,
      ]);
    if (fault === "history")
      await db.query(
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,title}',to_jsonb('invalid'::text)) WHERE object_id=$1",
        [f.evidence.objectId],
      );
    if (fault === "ledger")
      await db.query("UPDATE pcl_handover_consumptions SET future_id=$1", [
        f.p.input.target.objectId,
      ]);
    if (fault === "duplicate_active")
      await db.query(
        "INSERT INTO pcl_acceptance_supports(owner_id,dataset_id,id,scope,command_key,input_hash,issuer_id,source_id,event_id,future_id,status,data) SELECT owner_id,dataset_id,$1,scope,$2,input_hash,issuer_id,source_id,event_id,future_id,status,data FROM pcl_acceptance_supports",
        ["support_" + randomUUID(), randomUUID()],
      );
    expect(
      (
        await new MemoryService(db, { now: f.p.now }).getMemory(
          owner,
          f.future.objectId,
        )
      ).dependenciesValid,
    ).toBe(false);
    expect((await memory.getMemory(owner, f.future.objectId)).payload).toEqual(
      payload,
    );
  },
);
it("new acceptance support is retired by same-scope Memory publication, while another scope preserves it", async () => {
  const f = await registeredSupport();
  await memory.ingestCapture(owner, {
    scope: "personal",
    streamId: randomUUID(),
    sequence: 0,
    text: "合成另一范围",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        f.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(true);
  await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text: "合成同范围变更",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_acceptance_supports WHERE id=$1",
        [f.support],
      )
    ).rows[0].status,
  ).toBe("retired");
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        f.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(false);
});
it("new acceptance support source deletion retires the exact qualification and does not reopen either obligation", async () => {
  const f = await registeredSupport(),
    before = (await memory.getMemory(owner, f.future.objectId)).payload;
  await f.s.delete(owner, f.sourceId, 1);
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_acceptance_supports WHERE id=$1",
        [f.support],
      )
    ).rows[0].status,
  ).toBe("retired");
  const future = await new MemoryService(db, { now: f.p.now }).getMemory(
    owner,
    f.future.objectId,
  );
  expect(future.payload).toEqual(before);
  expect(future.dependenciesValid).toBe(false);
  expect(
    (await memory.getMemory(owner, f.p.input.target.objectId)).payload,
  ).toMatchObject({ status: "open" });
});
it("new acceptance support complete ZIP restores pending without importing current qualifications, controls or floors", async () => {
  await registeredSupport();
  const portability = new PortabilityService(db, limits),
    before = (
      await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")
    ).rows,
    floors = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows;
  const bundle = decodePortableZip(
      encodePortableZip(await portability.export(owner)),
    ),
    parsed = parseBundle(bundle, limits);
  expect(parsed.manifest.schema_version).toBe(28);
  expect(parsed.manifest.policies.projector).toBe("stage-e2-15");
  expect(
    parsed.records.some((r) => String(r.type) === "pcl_acceptance_supports"),
  ).toBe(false);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  expect((await portability.restore(owner, bundle)).status).toBe(
    "lifecycle_pending",
  );
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")).rows,
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floors);
});

it("new acceptance support owner GET is read-only, verifies current dependencies and reports expiry without refreshing", async () => {
  const f = await registeredSupport(),
    { AcceptanceSupportService } =
      await import("../src/server/context-layer/acceptance-supports"),
    getter = new AcceptanceSupportService(db, { now: f.p.now }),
    calls = f.p.fetcher.mock.calls.length;
  expect(await getter.get(owner, f.support)).toMatchObject({
    status: "registered",
    supportId: f.support,
    permission: "none",
    canApply: false,
  });
  const data = (
    await db.query<{ data: { validUntil: string } }>(
      "SELECT data FROM pcl_acceptance_supports WHERE id=$1",
      [f.support],
    )
  ).rows[0].data;
  f.p.setNow(Date.parse(data.validUntil));
  expect(await getter.get(owner, f.support)).toMatchObject({
    status: "expired",
    validUntil: data.validUntil,
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it("new acceptance support owner/dataset/epoch and read-only clients cannot register or install a qualification", async () => {
  const f = await existingSupportFixture(),
    command = supportCommand(f),
    calls = f.p.fetcher.mock.calls.length;
  await expect(
    f.s.registerAcceptanceSupport(
      { ...owner, clientId: "synthetic-agent" },
      command,
    ),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    f.s.registerAcceptanceSupport(owner, {
      ...command,
      input: { ...command.input, writeEpoch: 2 },
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(0);
});
it("new acceptance support registration shares the 1024 owner history cap and refuses without trimming old rows", async () => {
  const f = await existingSupportFixture(),
    command = supportCommand(f);
  await db.query(
    "INSERT INTO pcl_handover_qualifications(owner_id,dataset_id,id,scope,command_key,input_hash,issuer_id,source_id,status,data) SELECT $1,'default','synthetic_quali_'||i,'work','synthetic_capacity_'||i,'hash','issuer','source','retired','{}'::jsonb FROM generate_series(1,1024) i",
    [owner.ownerId],
  );
  await expect(
    f.s.registerAcceptanceSupport(owner, command),
  ).rejects.toMatchObject({ code: "acceptance_support_limit" });
  expect(
    (await db.query("SELECT * FROM pcl_handover_qualifications")).rows,
  ).toHaveLength(1024);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(0);
});
it("new acceptance support context refuses an incomplete full original budget", async () => {
  const f = await registeredSupport(),
    context = await new ContextService(db, { now: f.p.now }).prepare(owner, {
      scope: "work",
      task: "合成预算不足",
      budget: 200,
    });
  expect(context.status).toBe("prepared");
  if (context.status !== "prepared") throw Error();
  expect(context.context.coverage).toBe("insufficient_budget");
  expect(context.context.selectedRefs).toEqual([]);
  expect(context.context.content).not.toContain(f.support);
});
it("new acceptance support current root revocation retires support, invalidates old Agent-style reads and keeps real payloads", async () => {
  const f = await registeredSupport(),
    current = await new ContextService(db, { now: f.p.now }).prepare(owner, {
      scope: "work",
      task: "合成当前支撑读取",
      budget: 100000,
    }),
    payload = (await memory.getMemory(owner, f.future.objectId)).payload;
  if (current.status !== "prepared") throw Error();
  f.p.lifecycle.sequence++;
  f.p.lifecycle.revoked = true;
  await f.p
    .provider()
    .lifecycle(
      {
        ownerId: owner.ownerId,
        issuerId: f.p.payload.issuerId,
        receiptId: f.p.payload.receiptId,
        payloadDigest: hash(f.p.payload),
      },
      new AbortController().signal,
    )
    .catch(() => {});
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_acceptance_supports WHERE id=$1",
        [f.support],
      )
    ).rows[0].status,
  ).toBe("retired");
  expect(
    (
      await new ContextService(db, { now: f.p.now }).validate(
        owner,
        readRef(current.context),
      )
    ).status,
  ).toBe("stale");
  const future = await new MemoryService(db, { now: f.p.now }).getMemory(
    owner,
    f.future.objectId,
  );
  expect(future.dependenciesValid).toBe(false);
  expect(future.payload).toEqual(payload);
});
it("new acceptance support current original discussion deletion retains independent material and exports pending tombstones", async () => {
  const f = await registeredSupport(),
    sources = (await db.query("SELECT * FROM pcl_handover_business_sources"))
      .rows;
  await memory.deleteCapture(owner, f.p.f.capture.entityId, randomUUID());
  expect(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM pcl_acceptance_supports WHERE id=$1",
        [f.support],
      )
    ).rows[0].status,
  ).toBe("retired");
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_sources")).rows,
  ).toEqual(sources);
  const p = new PortabilityService(db, limits),
    b = await p.export(owner);
  expect((await p.restore(owner, b)).status).toBe("lifecycle_pending");
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(1);
});
it("new acceptance support programmatic owner HTTP rejects client permits and registers only after complete independent authentication", async () => {
  const f = await existingSupportFixture(),
    command = supportCommand(f);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubEnv(
    "CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES",
    f.p.env.CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES,
  );
  vi.stubEnv(
    "PCL_HANDOVER_TOKEN_BUSINESS",
    f.p.env.PCL_HANDOVER_TOKEN_BUSINESS,
  );
  vi.stubGlobal("fetch", f.p.fetcher);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      path = "/v2/workspace/business-sources/register-acceptance-support";
    const send = (body: unknown, auth = true) =>
      handleApi(
        new Request(`https://synthetic-native.example.test/api${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://synthetic-native.example.test",
            ...(auth ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
        path,
        db,
      );
    expect((await send(command, false)).status).toBe(401);
    expect(
      (await send({ ...command, qualificationId: "old-preview" })).status,
    ).toBe(400);
    expect(
      (await send({ ...command, input: { ...command.input, writeEpoch: 2 } }))
        .status,
    ).toBe(409);
    const response = await send(command);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "registered",
      permission: "none",
      canApply: false,
    });
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
it("new acceptance support preparing qualification is invisible to Memory and leaves its prior Context valid until atomic publication", async () => {
  const f = await existingSupportFixture();
  let observed = false;
  const service = f.p.service({
    reauthorize: async (tx) => {
      if (
        !observed &&
        (
          await tx.query(
            "SELECT id FROM pcl_acceptance_supports WHERE status='preparing'",
          )
        ).rows.length
      ) {
        observed = true;
        expect(
          (
            await new MemoryService(tx, { now: f.p.now }).getMemory(
              owner,
              f.future.objectId,
            )
          ).dependenciesValid,
        ).toBe(false);
        expect(
          (
            await new ContextService(tx, { now: f.p.now }).validate(
              owner,
              f.supportRequest.input.context,
            )
          ).status,
        ).toBe("current");
      }
    },
  });
  expect(
    (await service.registerAcceptanceSupport(owner, supportCommand(f))).status,
  ).toBe("registered");
  expect(observed).toBe(true);
  expect(
    (
      await new ContextService(db, { now: f.p.now }).validate(
        owner,
        f.supportRequest.input.context,
      )
    ).status,
  ).toBe("stale");
});
it("new acceptance support concurrent explicit commands create one active qualification from one current Context", async () => {
  const f = await existingSupportFixture(),
    command = supportCommand(f);
  const results = await Promise.all(
    [0, 1, 2, 3].map(() =>
      f.s
        .registerAcceptanceSupport(owner, command)
        .catch((e) => ({ status: "blocked", reason: e.code })),
    ),
  );
  expect(results.filter((r) => r.status === "registered")).toHaveLength(1);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(1);
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toHaveLength(1);
});
it("new acceptance support refuses ambiguous active histories rather than repairing them by selecting latest", async () => {
  const f = await registeredSupport();
  await db.query(
    "INSERT INTO pcl_acceptance_supports(owner_id,dataset_id,id,scope,command_key,input_hash,issuer_id,source_id,event_id,future_id,status,data) SELECT owner_id,dataset_id,$1,scope,$2,input_hash,issuer_id,source_id,event_id,future_id,status,data FROM pcl_acceptance_supports",
    ["support_" + randomUUID(), randomUUID()],
  );
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "合成冲突支撑",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error();
  await expect(
    f.s.registerAcceptanceSupport(owner, {
      ...f.supportCommand,
      idempotencyKey: randomUUID(),
      input: { ...f.supportCommand.input, context: readRef(next.context) },
    }),
  ).rejects.toMatchObject({ code: "acceptance_support_history_conflict" });
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(2);
});

it("acceptance support workbench lists exact expired historical effects without roots, permits or a current selectedRef", async () => {
  const f = await existingSupportFixture(),
    calls = f.p.fetcher.mock.calls.length,
    before = await supportUnchangedRows();
  const list = await f.s.acceptanceSupportEffects(
    owner,
    f.supportRequest.input,
  );
  expect(list).toMatchObject({
    policyVersion: "acceptance-support-effects-1",
    purpose: "historical_effect_selection_only",
    permission: "none",
    canApply: false,
    complete: true,
    input: f.supportRequest.input,
  });
  expect(list.effects).toHaveLength(1);
  expect(list.effects[0]).toMatchObject({
    future: f.future,
    event: f.evidence,
    support: "historical_effect_not_current",
  });
  expect(f.context.selectedRefs).not.toContainEqual(f.future);
  expect(currentSupportChoices(list, f.supportRequest.input)).toBe(true);
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(await supportUnchangedRows()).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(0);
});
it("acceptance support workbench does not mark an independently supported effect as a renewed first Evidence window", async () => {
  const f = await registeredSupport();
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "合成工作台新支撑",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error();
  const input = { ...f.supportRequest.input, context: readRef(next.context) },
    calls = f.p.fetcher.mock.calls.length;
  const list = await f.s.acceptanceSupportEffects(owner, input);
  expect(list.effects[0].support).toBe("independent_support_current");
  expect(
    Date.parse(list.effects[0].firstEvidenceWindow.validUntil),
  ).toBeLessThan(f.p.now().getTime());
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it("acceptance support workbench refuses an overfull effect list instead of returning a first page", async () => {
  const f = await existingSupportFixture();
  for (let i = 0; i < 32; i++)
    await db.query(
      "INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded) SELECT owner_id,dataset_id,$1,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE id=$2",
      ["synthetic_list_" + i, f.future.objectId],
    );
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "合成完整清单上限",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error();
  await expect(
    f.s.acceptanceSupportEffects(owner, {
      ...f.supportRequest.input,
      context: readRef(next.context),
    }),
  ).rejects.toMatchObject({ code: "acceptance_support_list_limit" });
});
it.each(["cancel", "epoch", "material", "future"])(
  "acceptance support workbench final %s changes refuse the complete list and roll back",
  async (fault) => {
    const f = await existingSupportFixture(),
      before = await supportUnchangedRows(),
      abort = new AbortController();
    let n = 0;
    const service = f.p.service({
      reauthorize: async (tx) => {
        if (++n !== 2) return;
        if (fault === "cancel") abort.abort();
        if (fault === "epoch")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [owner.ownerId],
          );
        if (fault === "material")
          await tx.query(
            "UPDATE pcl_handover_business_sources SET issuer_id='wrong-list-final'",
          );
        if (fault === "future")
          await tx.query(
            "UPDATE pcl_objects SET payload=jsonb_set(payload,'{subject}',to_jsonb('wrong'::text)) WHERE id=$1",
            [f.future.objectId],
          );
      },
    });
    await expect(
      service.acceptanceSupportEffects(
        owner,
        f.supportRequest.input,
        abort.signal,
      ),
    ).rejects.toBeDefined();
    expect(await supportUnchangedRows()).toEqual(before);
  },
);
it("acceptance support workbench owner and exact epoch guards reject read-only Agents before listing", async () => {
  const f = await existingSupportFixture(),
    calls = f.p.fetcher.mock.calls.length;
  await expect(
    f.s.acceptanceSupportEffects(
      { ...owner, clientId: "synthetic-readonly" },
      f.supportRequest.input,
    ),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    f.s.acceptanceSupportEffects(owner, {
      ...f.supportRequest.input,
      writeEpoch: 2,
    }),
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    f.s.acceptanceSupportEffects(owner, {
      ...f.supportRequest.input,
      scope: "personal",
    }),
  ).rejects.toBeDefined();
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it("acceptance support workbench unknown registration history is a pure locator, never an implicit registration retry", async () => {
  const f = await existingSupportFixture(),
    command = supportCommand(f),
    calls = f.p.fetcher.mock.calls.length,
    before = await supportUnchangedRows();
  expect(
    await f.s.acceptanceSupportRegistrationHistory(owner, command),
  ).toMatchObject({
    status: "history_not_found",
    purpose: "history_locator_only",
    permission: "none",
    canApply: false,
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(0);
  const r = await f.s.registerAcceptanceSupport(owner, command),
    afterCalls = f.p.fetcher.mock.calls.length;
  if (!("supportId" in r) || typeof r.supportId !== "string")
    throw Error("support missing");
  expect(
    await f.s.acceptanceSupportRegistrationHistory(owner, command),
  ).toMatchObject({
    status: "already_registered",
    purpose: "history_locator_only",
    supportId: r.supportId,
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(afterCalls);
  expect(await supportUnchangedRows()).toEqual(before);
  await expect(
    f.s.acceptanceSupportRegistrationHistory(owner, {
      ...command,
      future: command.input.target,
    }),
  ).rejects.toMatchObject({ status: 409 });
});
it.each([
  "expired",
  "frame",
  "future",
  "event",
  "member",
  "raw",
  "purpose",
  "permission",
])(
  "acceptance support workbench client rejects %s previews from a real service response",
  async (fault) => {
    const f = await existingSupportFixture(),
      list = await f.s.acceptanceSupportEffects(owner, f.supportRequest.input),
      r = await f.s.reviewAcceptanceSupport(owner, f.supportRequest);
    expect(
      currentAcceptanceSupportReview(
        r,
        f.supportRequest.input,
        list.effects[0],
        f.p.now().getTime(),
      ),
    ).toBe(true);
    const changed = structuredClone(r);
    if (!changed.preview) throw Error();
    if (fault === "expired") changed.validUntil = f.p.now().toISOString();
    if (fault === "frame")
      changed.preview.input.context.freshnessToken = "wrong";
    if (fault === "future") changed.preview.future.id = "wrong";
    if (fault === "event") changed.preview.event.id = "wrong";
    if (fault === "member") changed.preview.member.revision++;
    if (fault === "raw") changed.preview.originalBase64 = "";
    if (fault === "purpose")
      Object.assign(changed, { purpose: "current_write_permission" });
    if (fault === "permission") Object.assign(changed, { canApply: true });
    expect(
      currentAcceptanceSupportReview(
        changed,
        f.supportRequest.input,
        list.effects[0],
        f.p.now().getTime(),
      ),
    ).toBe(false);
  },
);
it("acceptance support workbench never accepts an incomplete or duplicate list and renders no initial selection or confirmation", async () => {
  const f = await existingSupportFixture(),
    list = await f.s.acceptanceSupportEffects(owner, f.supportRequest.input);
  expect(
    currentSupportChoices(
      { ...list, complete: false } as unknown as AcceptanceSupportChoices,
      f.supportRequest.input,
    ),
  ).toBe(false);
  expect(
    currentSupportChoices(
      { ...list, effects: [...list.effects, ...list.effects] },
      f.supportRequest.input,
    ),
  ).toBe(false);
  expect(
    currentSupportChoices(
      { ...list, input: { ...list.input, writeEpoch: 2 } },
      f.supportRequest.input,
    ),
  ).toBe(false);
  const html = renderToStaticMarkup(
    createElement(NativeAcceptanceSupport, {
      target: await memory.getMemory(owner, f.p.input.target.objectId),
      context: f.context,
      scope: "work",
      writeEpoch: 1,
      busy: false,
      onCancel: () => {},
      onPending: () => {},
      onLocated: async () => {},
      onRejected: () => {},
    }),
  );
  expect(html).toContain("请选择准确的承接记录");
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain(f.future.objectId);
  const recovery = renderToStaticMarkup(
    createElement(NativeSupportRegistrationHistory, {
      command: supportCommand(f),
      onLocated: async () => {},
    }),
  );
  expect(recovery).toContain("只查询本次登记历史");
  expect(recovery).toContain("不重新登记");
});
it("acceptance support workbench HTTP list and history lookup enforce owner, strict bodies and epochs without authentication requests", async () => {
  const f = await existingSupportFixture(),
    calls = f.p.fetcher.mock.calls.length;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const send = (path: string, body: unknown, auth = true) =>
      handleApi(
        new Request(`https://synthetic-native.example.test/api${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://synthetic-native.example.test",
            ...(auth ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
        path,
        db,
      );
    const path = "/v2/workspace/business-sources/acceptance-support-effects",
      body = { input: f.supportRequest.input };
    expect((await send(path, body, false)).status).toBe(401);
    expect(
      (await send(path, { ...body, sourceId: "client-choice" })).status,
    ).toBe(400);
    expect(
      (await send(path, { input: { ...body.input, writeEpoch: 2 } })).status,
    ).toBe(409);
    const r = await send(path, body);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({
      purpose: "historical_effect_selection_only",
      complete: true,
    });
    const originalPath =
        "/v2/workspace/business-sources/acceptance-support-original",
      originalBody = { input: body.input, future: f.future };
    expect(
      (
        await send(originalPath, {
          ...originalBody,
          qualificationId: "client-preview",
        })
      ).status,
    ).toBe(400);
    const originalResponse = await send(originalPath, originalBody);
    expect(originalResponse.status).toBe(200);
    expect(await originalResponse.json()).toMatchObject({
      purpose: "historical_effect_comparison_only",
      qualificationRegistered: false,
    });
    const history = await send(
      "/v2/workspace/business-sources/acceptance-support-registration-history",
      supportCommand(f),
    );
    expect(history.status).toBe(200);
    expect(await history.json()).toMatchObject({
      status: "history_not_found",
      purpose: "history_locator_only",
    });
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  } finally {
    vi.useRealTimers();
  }
});

it("acceptance support workbench original comparison is complete and readable before the short current preview, with no roots or qualification", async () => {
  const f = await existingSupportFixture(),
    list = await f.s.acceptanceSupportEffects(owner, f.supportRequest.input),
    calls = f.p.fetcher.mock.calls.length,
    before = await supportUnchangedRows();
  const r = await f.s.acceptanceSupportOriginal(owner, f.supportRequest);
  expect(r).toMatchObject({
    policyVersion: "acceptance-support-original-1",
    purpose: "historical_effect_comparison_only",
    permission: "none",
    canApply: false,
    qualificationRegistered: false,
  });
  expect(
    currentSupportOriginal(r, f.supportRequest.input, list.effects[0]),
  ).toBe(true);
  expect(Buffer.from(r.comparison.originalBase64, "base64")).toEqual(
    Buffer.from(f.p.raw()),
  );
  expect(r.comparison.future.dependenciesValid).toBe(false);
  expect(
    r.comparison.original.sourceRefs.every((q) =>
      r.comparison.sources.some((s) => hash(s) === hash(q)),
    ),
  ).toBe(true);
  expect(
    currentAcceptanceSupportReview(
      r as unknown as AcceptanceSupportReviewResult,
      f.supportRequest.input,
      list.effects[0],
      f.p.now().getTime(),
    ),
  ).toBe(false);
  expect(
    currentSupportOriginal(
      {
        ...r,
        comparison: {
          ...r.comparison,
          future: { ...r.comparison.future, id: "wrong-selected-effect" },
        },
      },
      f.supportRequest.input,
      list.effects[0],
    ),
  ).toBe(false);
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(await supportUnchangedRows()).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(0);
});
it.each(["cancel", "material", "context"])(
  "acceptance support workbench original final %s invalidation refuses raw comparison and rolls back",
  async (fault) => {
    const f = await existingSupportFixture(),
      before = await supportUnchangedRows(),
      abort = new AbortController();
    let n = 0;
    const service = f.p.service({
      reauthorize: async (tx) => {
        if (++n !== 2) return;
        if (fault === "cancel") abort.abort();
        if (fault === "material")
          await tx.query(
            "UPDATE pcl_handover_business_sources SET issuer_id='wrong-original-final'",
          );
        if (fault === "context") {
          f.p.setNow(f.p.now().getTime() + 2);
          await tx.query(
            "UPDATE pcl_context_reads SET expires_at=$1 WHERE id=$2",
            [
              new Date(f.p.now().getTime() - 1).toISOString(),
              f.supportRequest.input.context.contextId,
            ],
          );
        }
      },
    });
    await expect(
      service.acceptanceSupportOriginal(owner, f.supportRequest, abort.signal),
    ).rejects.toBeDefined();
    expect(await supportUnchangedRows()).toEqual(before);
  },
);
it("acceptance support workbench first window remains first window and does not imply registration permission", async () => {
  const f = await committedAcceptance();
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "合成首次支撑清单",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error();
  const list = await f.s.acceptanceSupportEffects(owner, {
    ...f.p.input,
    context: readRef(next.context),
  });
  expect(list.effects[0].support).toBe("first_window_current");
  expect(list.permission).toBe("none");
  expect(list.canApply).toBe(false);
});
it("acceptance support workbench definite first-window refusal is not confused with an unknown registration result", async () => {
  const f = await committedAcceptance();
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "合成首次窗拒绝",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error();
  const result = await f.s.registerAcceptanceSupport(owner, {
    input: { ...f.p.input, context: readRef(next.context) },
    future: f.future,
    effect: "register_existing_acceptance_support",
    idempotencyKey: randomUUID(),
  });
  expect(result.status).toBe("blocked");
  expect(
    supportRegistrationRejected(result as AcceptanceSupportRegistration),
  ).toBe(true);
  expect(
    supportRegistrationRejected({
      ...result,
      status: "history_not_found",
      purpose: "history_locator_only",
    } as AcceptanceSupportRegistration),
  ).toBe(false);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
  ).toHaveLength(0);
});
it("acceptance support workbench separates definitive HTTP rejection from transport failure and forwards preview cancellation", async () => {
  const controller = new AbortController(),
    fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "当前读取已变化" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  try {
    const failure = await workspaceApi(
      "/synthetic",
      "POST",
      {},
      controller.signal,
    ).catch((e) => e);
    expect(failure).toBeInstanceOf(WorkspaceApiError);
    if (!(failure instanceof WorkspaceApiError))
      throw Error("expected HTTP rejection");
    expect(failure.status).toBe(409);
    expect(failure.message).toBe("当前读取已变化");
    expect(fetcher.mock.calls[0][1].signal).toBe(controller.signal);
    fetcher.mockRejectedValueOnce(new TypeError("connection lost"));
    const unknown = await workspaceApi("/synthetic", "POST", {}).catch(
      (e) => e,
    );
    expect(unknown).not.toBeInstanceOf(WorkspaceApiError);
    if (!(unknown instanceof Error)) throw Error("expected transport error");
    expect(unknown.message).toBe("connection lost");
  } finally {
    vi.unstubAllGlobals();
  }
});

async function correctionReport() {
  const text = "【合成】本人纠正记录理解；没有取得另一方改期或改变责任的同意。",
    capture = await memory.ingestCapture(owner, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text,
      speaker: "user",
      occurredAt: new Date().toISOString(),
      idempotencyKey: randomUUID(),
    });
  return ref(
    await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成本人纠错报告",
        text,
        occurredAt: new Date().toISOString(),
        attribution: "user",
      },
      sourceRefs: [
        {
          captureId: capture.entityId,
          revision: capture.revision,
          quote: text,
        },
      ],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    }),
  );
}
function strippedCorrection(future: MemoryRecord, report: MemoryRef) {
  if (future.payload.kind !== "future_item") throw Error();
  const payload = structuredClone(future.payload);
  delete payload.acceptance;
  return {
    scope: future.scope,
    payload,
    sourceRefs: [],
    derivedFrom: [...future.derivedFrom, report],
    transition: {
      kind: "source_correction" as const,
      prior: { objectId: future.id, revision: future.revision },
    },
    idempotencyKey: randomUUID(),
  };
}
it("controlled correction cannot strip acceptance through a new interpretation ID", async () => {
  const f = await committedAcceptance(),
    report = await correctionReport(),
    future = await memory.getMemory(owner, f.future.objectId),
    before = await supportUnchangedRows();
  await expect(
    memory.commitMemory(owner, strippedCorrection(future, report)),
  ).rejects.toMatchObject({
    code: "source_evidence_channel_required",
    status: 409,
  });
  expect(await supportUnchangedRows()).toEqual(before);
});
it("controlled correction field review cannot retire accepted F or leave a partial owner report", async () => {
  const f = await committedAcceptance(),
    context = await prepared(100000),
    input = {
      scope: "work",
      target: f.future,
      writeEpoch: 1,
      context: readRef(context),
    },
    preview = await memory.inspectFutureFields(owner, input),
    before = await supportUnchangedRows(),
    captures = (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows;
  await expect(
    memory.reviewFutureFields(owner, {
      ...input,
      assessment: "clarify_interpretation",
      reviewToken: preview.token,
      occurrence: "this_item",
      strength: "commitment",
      changeAuthority: "unresolved",
      completionCriterion: "【合成】本人认为应采用的新标准",
      completionEvidence: "unresolved",
      statement: "【合成】只纠正理解，没有另一方同意",
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: "source_evidence_channel_required" });
  expect(await supportUnchangedRows()).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
  ).toEqual(captures);
  expect(
    (await new ContextService(db).validate(owner, readRef(context))).status,
  ).toBe("current");
});
it("controlled correction date review cannot replace accepted obligation with owner interpretation", async () => {
  const f = await committedAcceptance(),
    context = await prepared(100000),
    before = await supportUnchangedRows();
  await expect(
    memory.changeFutureDate(owner, {
      scope: "work",
      target: f.future,
      writeEpoch: 1,
      context: readRef(context),
      mode: "source_correction",
      deadline: { expression: "2026-12-20", timezone: "+08:00" },
      statement: "【合成】本人认为日期理解有误，并非对方同意",
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({ code: "source_evidence_channel_required" });
  expect(await supportUnchangedRows()).toEqual(before);
});
it("controlled correction current reader rejects forged ordinary lineage targeting accepted F", async () => {
  const f = await committedAcceptance(),
    original = await memory.getMemory(owner, f.p.input.target.objectId),
    changed = {
      ...original.payload,
      lineage: { kind: "source_correction", prior: f.future },
    },
    context = await prepared(100000);
  await db.query("UPDATE pcl_objects SET payload=$1::jsonb WHERE id=$2", [
    JSON.stringify(changed),
    original.id,
  ]);
  expect((await memory.getMemory(owner, original.id)).dependenciesValid).toBe(
    false,
  );
  expect(
    (await memory.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(false);
  expect(
    (await new ContextService(db).validate(owner, readRef(context))).status,
  ).toBe("stale");
});
it("controlled correction archive rejects rehashed ordinary lineage targeting accepted F", async () => {
  const f = await committedAcceptance(),
    original = await memory.getMemory(owner, f.p.f.future.entityId),
    changed = {
      ...original.payload,
      lineage: { kind: "source_correction", prior: f.future },
    },
    portability = new PortabilityService(db, limits),
    bundle = await portability.export(owner);
  const altered = mutate(bundle, (_manifest, rows) => {
    for (const row of rows) {
      if (row.type === "pcl_objects" && row.data.id === original.id)
        row.data.payload = changed;
      if (
        row.type === "pcl_object_versions" &&
        row.data.object_id === original.id
      )
        row.data.snapshot = {
          ...(row.data.snapshot as object),
          payload: changed,
        };
    }
  });
  const parsed = parseBundle(altered, limits);
  expect(() =>
    validateClosure(parsed.records, parsed.files, parsed.manifest),
  ).toThrow();
  await expect(portability.restore(owner, altered)).rejects.toBeDefined();
});

it("controlled correction rejection preserves registered support, current Context and all command material", async () => {
  const f = await existingSupportFixture(),
    report = await correctionReport(),
    contextService = new ContextService(db, { now: f.p.now });
  const read = await contextService.prepare(owner, {
    scope: "work",
    task: "合成拒绝更正原子守卫",
    budget: 100000,
  });
  if (read.status !== "prepared") throw Error();
  const registration = await f.s.registerAcceptanceSupport(owner, {
    ...supportCommand(f),
    input: { ...f.supportRequest.input, context: readRef(read.context) },
  });
  expect(registration.status).toBe("registered");
  const next = await contextService.prepare(owner, {
    scope: "work",
    task: "合成拒绝写入前读取",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error();
  const reader = new MemoryService(db, { now: f.p.now }),
    future = await reader.getMemory(owner, f.future.objectId),
    before = await supportUnchangedRows(),
    supports = (
      await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")
    ).rows,
    calls = f.p.fetcher.mock.calls.length;
  expect(future.dependenciesValid).toBe(true);
  await expect(
    reader.commitMemory(owner, strippedCorrection(future, report)),
  ).rejects.toMatchObject({ code: "source_evidence_channel_required" });
  expect(await supportUnchangedRows()).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")).rows,
  ).toEqual(supports);
  expect(
    (await contextService.validate(owner, readRef(next.context))).status,
  ).toBe("current");
  expect(
    (await reader.getMemory(owner, f.future.objectId)).dependenciesValid,
  ).toBe(true);
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it("controlled correction pending date proposal retains accepted payload and does not report agreement", async () => {
  const f = await committedAcceptance(),
    context = await prepared(100000),
    future = await memory.getMemory(owner, f.future.objectId),
    original = await memory.getMemory(owner, f.p.input.target.objectId);
  const response = await memory.changeFutureDate(owner, {
    scope: "work",
    target: f.future,
    writeEpoch: 1,
    context: readRef(context),
    mode: "pending_agreement",
    deadline: { expression: "2026-12-20", timezone: "+08:00" },
    statement: "【合成】待另一方同意，不改原承诺",
    idempotencyKey: randomUUID(),
  });
  const proposal = await memory.getMemory(owner, response.result.objectId);
  expect(proposal.payload).toMatchObject({
    kind: "future_change",
    status: "pending_agreement",
    target: f.future,
  });
  expect(proposal.derivedFrom).toContainEqual(f.future);
  const after = await memory.getMemory(owner, f.future.objectId);
  expect(after.payload).toEqual(future.payload);
  expect(after.superseded).toBe(false);
  expect((await memory.getMemory(owner, original.id)).payload).toEqual(
    original.payload,
  );
  expect(
    (await new ContextService(db).validate(owner, readRef(context))).status,
  ).toBe("stale");
});
it("controlled correction of ordinary original retires exact acceptance support without rebinding old signature", async () => {
  const f = await registeredSupport(),
    reader = new MemoryService(db, { now: f.p.now }),
    contextService = new ContextService(db, { now: f.p.now }),
    read = await contextService.prepare(owner, {
      scope: "work",
      task: "合成原项理解更正",
      budget: 100000,
    });
  if (read.status !== "prepared") throw Error();
  const original = await reader.getMemory(owner, f.p.input.target.objectId),
    future = await reader.getMemory(owner, f.future.objectId),
    sources = (
      await db.query(
        "SELECT data FROM pcl_handover_business_sources ORDER BY id",
      )
    ).rows,
    floor = (
      await db.query("SELECT * FROM pcl_handover_business_replays ORDER BY 1,2")
    ).rows,
    ledger = (
      await db.query("SELECT * FROM pcl_handover_consumptions ORDER BY 1,2")
    ).rows;
  expect(future.dependenciesValid).toBe(true);
  const result = await reader.changeFutureDate(
    owner,
    {
      scope: "work",
      target: f.p.input.target,
      writeEpoch: 1,
      context: readRef(read.context),
      mode: "source_correction",
      deadline: { expression: "2026-12-20", timezone: "+08:00" },
      statement: "【合成】更正原记录理解，不宣称第三方同意",
      idempotencyKey: randomUUID(),
    },
    { now: f.p.now },
  );
  expect(result.result.objectId).not.toBe(original.id);
  const after = await reader.getMemory(owner, f.future.objectId);
  expect(after.payload).toEqual(future.payload);
  expect(after.dependenciesValid).toBe(false);
  expect((await reader.getMemory(owner, original.id)).payload).toEqual(
    original.payload,
  );
  expect((await reader.getMemory(owner, original.id)).superseded).toBe(true);
  expect(
    (
      await db.query("SELECT status FROM pcl_acceptance_supports WHERE id=$1", [
        f.support,
      ])
    ).rows[0].status,
  ).toBe("retired");
  expect(
    (await contextService.validate(owner, readRef(read.context))).status,
  ).toBe("stale");
  expect(
    (
      await db.query(
        "SELECT data FROM pcl_handover_business_sources ORDER BY id",
      )
    ).rows,
  ).toEqual(sources);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays ORDER BY 1,2"))
      .rows,
  ).toEqual(floor);
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions ORDER BY 1,2"))
      .rows,
  ).toEqual(ledger);
  const calls = f.p.fetcher.mock.calls.length;
  expect(
    await f.s.registerAcceptanceSupport(owner, f.supportCommand),
  ).toMatchObject({ purpose: "history_locator_only", supportId: f.support });
  const fresh = await contextService.prepare(owner, {
    scope: "work",
    task: "合成更正后明确续读",
    budget: 100000,
  });
  if (fresh.status !== "prepared") throw Error();
  expect(fresh.context.selectedRefs).not.toContainEqual(f.future);
  const retry = await f.s
    .registerAcceptanceSupport(owner, {
      ...f.supportCommand,
      idempotencyKey: randomUUID(),
      input: { ...f.supportCommand.input, context: readRef(fresh.context) },
    })
    .catch((e) => ({ status: "blocked", code: e.code }));
  expect(retry.status).toBe("blocked");
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});

function correctionComparisonRequest(
  f: Awaited<ReturnType<typeof existingSupportFixture>>,
): AcceptanceCorrectionReview {
  return {
    input: f.supportRequest.input,
    future: f.future,
    intent: "record_interpretation",
    changes: [
      {
        field: "deliverable",
        expected:
          f.p.current.target.payload.kind === "future_item"
            ? f.p.current.target.payload.terms!.deliverable
            : null,
        proposed: "【合成】拟核对的交付物",
      },
    ],
    statement: "【合成】本人认为记录理解有误，不是新条款同意。",
  };
}
it.each(["record_interpretation", "propose_terms_change"] as const)(
  "controlled field comparison %s binds complete historical material and never renews expired support or stores owner claims",
  async (intent) => {
    const f = await existingSupportFixture(),
      command = { ...correctionComparisonRequest(f), intent },
      before = await supportUnchangedRows(),
      calls = f.p.fetcher.mock.calls.length,
      q = (await db.query("SELECT * FROM pcl_acceptance_supports")).rows;
    const result = await f.s.reviewAcceptanceCorrection(owner, command);
    expect(result).toMatchObject({
      purpose: "controlled_correction_comparison_only",
      permission: "none",
      canApply: false,
      sourceAuthentication: "not_checked",
      qualificationRegistered: false,
      ownerStatementStored: false,
      effectWriteImplemented: false,
      assessment:
        intent === "record_interpretation"
          ? "owner_interpretation_claim_only"
          : "pending_agreement_only",
      requiresNewSignedMaterialForEffect: true,
      request: command,
      comparison: {
        role: "historical_effect_not_current",
        future: { id: f.future.objectId, dependenciesValid: false },
        originalBase64: Buffer.from(f.p.raw()).toString("base64"),
      },
    });
    expect(result.comparison.original.payload).toEqual(
      (await memory.getMemory(owner, command.input.target.objectId)).payload,
    );
    expect(result.proposedMembers).toEqual([]);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
    ).toEqual(q);
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
    expect(
      (
        await new ContextService(db, { now: f.p.now }).validate(
          owner,
          command.input.context,
        )
      ).status,
    ).toBe("current");
    expect(f.context.selectedRefs).not.toContainEqual(f.future);
  },
);
it("controlled field comparison covers seven exact fields without turning owner consent words into authority", async () => {
  const f = await existingSupportFixture(),
    future = await memory.getMemory(owner, f.future.objectId);
  if (future.payload.kind !== "future_item" || !future.payload.terms)
    throw Error();
  const p = future.payload,
    t = p.terms!,
    command: AcceptanceCorrectionReview = {
      ...correctionComparisonRequest(f),
      statement: "【合成】本人说已批准和同意，并不能成为第三方证据。",
      changes: [
        {
          field: "dueAt",
          expected: p.dueAt,
          proposed: "2026-12-20T12:00:00+08:00",
        },
        {
          field: "deliverable",
          expected: t.deliverable,
          proposed: "【合成】另一交付物",
        },
        {
          field: "completionCriterion",
          expected: t.completionCriterion,
          proposed: "【合成】另一标准",
        },
        {
          field: "responsible",
          expected: f.p.input.member,
          proposed: ref(f.p.f.b),
        },
        {
          field: "strength",
          expected: t.strength,
          proposed: t.strength === "commitment" ? "plan" : "commitment",
        },
        {
          field: "changeAuthority",
          expected: t.changeAuthority,
          proposed: "self",
        },
        {
          field: "completionEvidence",
          expected: t.completionEvidence!,
          proposed: "user_report",
        },
      ],
    };
  const result = await f.s.reviewAcceptanceCorrection(owner, command);
  expect(result.request.changes).toEqual(command.changes);
  expect(result.assessment).toBe("owner_interpretation_claim_only");
  expect(result.proposedMembers).toHaveLength(1);
  expect(result.proposedMembers[0]).toMatchObject({
    id: f.p.f.b.entityId,
    revision: 1,
    dependenciesValid: true,
  });
  expect(result.comparison.future.payload).toEqual(future.payload);
  expect(result.requiresNewSignedMaterialForEffect).toBe(true);
  expect(result.permission).toBe("none");
});
it.each([
  "qualificationId",
  "preview",
  "sourceId",
  "originalBase64",
  "reference",
  "permission",
  "idempotencyKey",
])(
  "controlled field comparison rejects client %s before reading material",
  async (key) => {
    const f = await existingSupportFixture(),
      calls = f.p.fetcher.mock.calls.length;
    await expect(
      f.s.reviewAcceptanceCorrection(owner, {
        ...correctionComparisonRequest(f),
        [key]: "not-authority",
      } as never),
    ).rejects.toBeDefined();
    expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  },
);
it.each([
  "duplicate",
  "empty",
  "too_many",
  "round",
  "name",
  "date_without_offset",
  "invalid_date",
  "blank",
  "implicit_intent",
])(
  "controlled field comparison refuses malformed %s changes",
  async (fault) => {
    const f = await existingSupportFixture(),
      command = correctionComparisonRequest(f),
      body = structuredClone(command) as unknown as Record<string, unknown>;
    if (fault === "duplicate")
      body.changes = [...command.changes, ...command.changes];
    if (fault === "empty") body.changes = [];
    if (fault === "too_many") body.changes = Array(8).fill(command.changes[0]);
    if (fault === "round")
      body.changes = [
        {
          field: "occurrence",
          expected: "technical-old",
          proposed: "technical-new",
        },
      ];
    if (fault === "name")
      body.changes = [
        {
          field: "responsible",
          expected: f.p.input.member,
          proposed: { name: "小林" },
        },
      ];
    if (fault === "date_without_offset")
      body.changes = [
        { field: "dueAt", expected: null, proposed: "2026-12-20T12:00:00" },
      ];
    if (fault === "invalid_date")
      body.changes = [
        { field: "dueAt", expected: null, proposed: "2026-02-30T12:00:00Z" },
      ];
    if (fault === "blank") body.statement = "   ";
    if (fault === "implicit_intent") delete body.intent;
    await expect(
      f.s.reviewAcceptanceCorrection(owner, body as never),
    ).rejects.toBeDefined();
  },
);
it("controlled field comparison refuses a stale exact expected value or no-op without modifying its current basis", async () => {
  const f = await existingSupportFixture(),
    command = correctionComparisonRequest(f),
    before = await supportUnchangedRows();
  await expect(
    f.s.reviewAcceptanceCorrection(owner, {
      ...command,
      changes: [
        { field: "deliverable", expected: "wrong-old-value", proposed: "new" },
      ],
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: "acceptance_correction_expected_conflict",
  });
  await expect(
    f.s.reviewAcceptanceCorrection(owner, {
      ...command,
      changes: [
        {
          field: "deliverable",
          expected: command.changes[0].expected as string,
          proposed: command.changes[0].expected as string,
        },
      ],
    }),
  ).rejects.toMatchObject({
    status: 400,
    code: "acceptance_correction_no_change",
  });
  expect(await supportUnchangedRows()).toEqual(before);
});
it.each(["wrong_version", "not_selected", "not_person"])(
  "controlled field comparison rejects %s proposed responsibility even when a name might match",
  async (fault) => {
    const f = await existingSupportFixture(),
      command = correctionComparisonRequest(f),
      proposed = fault === "not_person" ? f.p.input.target : ref(f.p.f.b);
    if (fault === "wrong_version") proposed.revision++;
    if (fault === "not_selected") {
      await db.query(
        "UPDATE pcl_context_reads SET manifest=jsonb_set(manifest,'{selectedRefs}',COALESCE((SELECT jsonb_agg(v) FROM jsonb_array_elements(manifest->'selectedRefs') v WHERE v->>'objectId'<>$1),'[]'::jsonb)) WHERE id=$2",
        [proposed.objectId, command.input.context.contextId],
      );
    }
    await expect(
      f.s.reviewAcceptanceCorrection(owner, {
        ...command,
        changes: [
          { field: "responsible", expected: f.p.input.member, proposed },
        ],
      }),
    ).rejects.toMatchObject({ status: 409 });
  },
);
it.each([
  "cancel",
  "session",
  "epoch",
  "material",
  "context",
  "future",
  "proposed_member",
])(
  "controlled field comparison final %s change refuses the entire response and rolls back injected mutations",
  async (fault) => {
    const f = await existingSupportFixture(),
      command = correctionComparisonRequest(f),
      before = await supportUnchangedRows(),
      controller = new AbortController();
    command.changes.push({
      field: "responsible",
      expected: f.p.input.member,
      proposed: ref(f.p.f.b),
    });
    let checks = 0,
      fired = false;
    const service = f.p.service({
      reauthorize: async (tx) => {
        if (++checks !== 4) return;
        fired = true;
        if (fault === "cancel") controller.abort();
        if (fault === "session")
          throw new AuthError("synthetic revoked session", 401);
        if (fault === "epoch")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [owner.ownerId],
          );
        if (fault === "material")
          await tx.query(
            "UPDATE pcl_handover_business_sources SET issuer_id='wrong-final'",
          );
        if (fault === "future")
          await tx.query(
            "UPDATE pcl_objects SET payload=jsonb_set(payload,'{confidence,band}',to_jsonb('high'::text)) WHERE id=$1",
            [f.future.objectId],
          );
        if (fault === "proposed_member")
          await tx.query(
            "UPDATE pcl_objects SET revision=revision+1 WHERE id=$1",
            [f.p.f.b.entityId],
          );
        if (fault === "context") {
          f.p.setNow(f.p.now().getTime() + 2);
          await tx.query(
            "UPDATE pcl_context_reads SET expires_at=$1 WHERE id=$2",
            [
              new Date(f.p.now().getTime() - 1).toISOString(),
              command.input.context.contextId,
            ],
          );
        }
      },
    });
    await expect(
      service.reviewAcceptanceCorrection(owner, command, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(
      (
        await db.query(
          "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0].write_epoch,
    ).toBe(1);
  },
);
it("controlled field comparison whole response budget rejects complete raw plus differences rather than truncating", async () => {
  const f = await existingSupportFixture(),
    request = correctionComparisonRequest(f),
    original = await f.s.acceptanceSupportOriginal(owner, f.supportRequest);
  original.comparison.originalBase64 += "原".repeat(90000);
  expect(() => compareAcceptanceCorrection(request, original, [])).toThrowError(
    expect.objectContaining({ code: "acceptance_correction_limit" }),
  );
});
it("controlled field comparison HTTP requires owner session, explicit intent and current epoch; never offers a write permit", async () => {
  const f = await existingSupportFixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  try {
    const command = correctionComparisonRequest(f),
      path = "/v2/workspace/business-sources/review-acceptance-correction",
      cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      send = (body: unknown, auth = true) =>
        handleApi(
          new Request(`https://synthetic-native.example.test/api${path}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://synthetic-native.example.test",
              ...(auth ? { cookie } : {}),
            },
            body: JSON.stringify(body),
          }),
          path,
          db,
        );
    expect((await send(command, false)).status).toBe(401);
    expect((await send({ ...command, permission: "allow" })).status).toBe(400);
    expect(
      (await send({ ...command, input: { ...command.input, writeEpoch: 2 } }))
        .status,
    ).toBe(409);
    const response = await send(command);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      purpose: "controlled_correction_comparison_only",
      permission: "none",
      canApply: false,
      ownerStatementStored: false,
      effectWriteImplemented: false,
    });
  } finally {
    vi.useRealTimers();
  }
});
it("controlled field comparison preserves registered current support and owner captures without changing its first window", async () => {
  const f = await registeredSupport(),
    service = new ContextService(db, { now: f.p.now }),
    read = await service.prepare(owner, {
      scope: "work",
      task: "合成当前新支撑下逐项对照",
      budget: 100000,
    });
  if (read.status !== "prepared") throw Error();
  const command = {
      ...correctionComparisonRequest(f),
      input: { ...f.supportRequest.input, context: readRef(read.context) },
    },
    before = await supportUnchangedRows(),
    supports = (
      await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")
    ).rows,
    captures = (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
    calls = f.p.fetcher.mock.calls.length;
  const result = await f.s.reviewAcceptanceCorrection(owner, command);
  expect(result.comparison.future.dependenciesValid).toBe(true);
  expect(result.comparison.role).toBe("historical_effect_not_current");
  expect(result.ownerStatementStored).toBe(false);
  expect(await supportUnchangedRows()).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")).rows,
  ).toEqual(supports);
  expect(
    (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
  ).toEqual(captures);
  expect((await service.validate(owner, readRef(read.context))).status).toBe(
    "current",
  );
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it("controlled field comparison treats equivalent date instants as no change while requiring the literal exact old value", async () => {
  const f = await existingSupportFixture(),
    original = await f.s.acceptanceSupportOriginal(owner, f.supportRequest);
  if (original.comparison.future.payload.kind !== "future_item") throw Error();
  // Pure field comparator input, not a fabricated authenticated origin or service success.
  original.comparison.future.payload.dueAt = "2026-12-20T04:00:00.000Z";
  const request: AcceptanceCorrectionReview = {
    ...correctionComparisonRequest(f),
    changes: [
      {
        field: "dueAt",
        expected: "2026-12-20T04:00:00.000Z",
        proposed: "2026-12-20T12:00:00+08:00",
      },
    ],
  };
  expect(() => compareAcceptanceCorrection(request, original, [])).toThrowError(
    expect.objectContaining({ code: "acceptance_correction_no_change" }),
  );
  request.changes = [
    {
      field: "dueAt",
      expected: "2026-12-20T12:00:00+08:00",
      proposed: "2026-12-21T04:00:00.000Z",
    },
  ];
  expect(() => compareAcceptanceCorrection(request, original, [])).toThrowError(
    expect.objectContaining({
      code: "acceptance_correction_expected_conflict",
    }),
  );
});

async function correctionReportFixture() {
  const f = await registeredSupport(),
    reader = new MemoryService(db, { now: f.p.now }),
    contextService = new ContextService(db, { now: f.p.now }),
    read = await contextService.prepare(owner, {
      scope: "work",
      task: "合成本人理解更正报告",
      budget: 100000,
    });
  if (read.status !== "prepared") throw Error();
  const command = {
    ...correctionComparisonRequest(f),
    intent: "record_interpretation" as const,
    idempotencyKey: randomUUID(),
    input: { ...f.supportRequest.input, context: readRef(read.context) },
  };
  return {
    ...f,
    reader,
    contextService,
    read: read.context,
    correctionCommand: command,
  };
}
it("owner interpretation correction kernel stores one owner report and retires the exact pair without installing new terms", async () => {
  const f = await correctionReportFixture(),
    beforeFuture = await f.reader.getMemory(owner, f.future.objectId),
    beforeOriginal = await f.reader.getMemory(owner, f.p.input.target.objectId),
    calls = f.p.fetcher.mock.calls.length,
    originalRaw = (
      await db.query("SELECT data FROM pcl_handover_business_sources")
    ).rows,
    floor = (await db.query("SELECT * FROM pcl_handover_business_replays"))
      .rows,
    ledger = (await db.query("SELECT * FROM pcl_handover_consumptions")).rows;
  const result = await f.reader.recordAcceptanceInterpretationCorrection(
    owner,
    f.correctionCommand,
  );
  expect(result).toMatchObject({
    purpose: "owner_interpretation_report_only",
    duplicate: false,
  });
  const report = await f.reader.getMemory(owner, result.report.objectId);
  expect(report.dependenciesValid).toBe(true);
  expect(report.payload).toMatchObject({
    kind: "event",
    attribution: "user",
    interpretationCorrection: {
      effect: "retire_interpretation_only",
      future: f.future,
      externalConsent: false,
      realObligation: "unchanged",
    },
  });
  expect(await f.reader.getMemory(owner, f.future.objectId)).toMatchObject({
    superseded: true,
    dependenciesValid: false,
    payload: beforeFuture.payload,
  });
  expect(
    (await f.reader.getMemory(owner, f.evidence.objectId)).superseded,
  ).toBe(true);
  expect((await f.reader.getMemory(owner, beforeOriginal.id)).payload).toEqual(
    beforeOriginal.payload,
  );
  expect((await f.reader.getMemory(owner, beforeOriginal.id)).superseded).toBe(
    false,
  );
  expect((await f.contextService.validate(owner, readRef(f.read))).status).toBe(
    "stale",
  );
  expect(
    (
      await db.query("SELECT status FROM pcl_acceptance_supports WHERE id=$1", [
        f.support,
      ])
    ).rows[0].status,
  ).toBe("retired");
  expect(
    (await db.query("SELECT data FROM pcl_handover_business_sources")).rows,
  ).toEqual(originalRaw);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays")).rows,
  ).toEqual(floor);
  expect(
    (await db.query("SELECT * FROM pcl_handover_consumptions")).rows,
  ).toEqual(ledger);
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(
    await f.reader.recordAcceptanceInterpretationCorrection(
      owner,
      f.correctionCommand,
    ),
  ).toMatchObject({
    purpose: "history_locator_only",
    report: result.report,
    duplicate: true,
  });
  const next = await f.contextService.prepare(owner, {
    scope: "work",
    task: "合成更正后明确续读",
    budget: 100000,
  });
  expect(next.status).toBe("prepared");
  if (next.status !== "prepared") throw Error();
  expect(next.context.selectedRefs).toContainEqual(result.report);
  expect(next.context.selectedRefs).not.toContainEqual(f.future);
  expect(next.context.selectedRefs).not.toContainEqual(f.evidence);
  expect(next.context.content).toContain(
    "historical_correction_comparison_only",
  );
  expect(next.context.content).toContain(f.p.payload.receiptId);
  const bundle = await new PortabilityService(db, limits).export(owner),
    parsed = parseBundle(bundle, limits);
  expect(parsed.manifest.schema_version).toBe(31);
  expect(parsed.manifest.policies.projector).toBe("stage-e2-15");
  validateClosure(parsed.records, parsed.files, parsed.manifest);
});

it("owner interpretation correction kernel refuses generic forgery and stripping of the sealed report", async () => {
  const f = await correctionReportFixture(),
    result = await f.reader.recordAcceptanceInterpretationCorrection(
      owner,
      f.correctionCommand,
    ),
    report = await f.reader.getMemory(owner, result.report.objectId);
  await expect(
    f.reader.commitMemory(owner, {
      scope: "work",
      payload: report.payload,
      sourceRefs: report.sourceRefs,
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({
    code: "interpretation_correction_channel_required",
  });
  if (report.payload.kind !== "event") throw Error();
  const payload = { ...report.payload };
  delete payload.interpretationCorrection;
  await expect(
    f.reader.commitMemory(owner, {
      objectId: report.id,
      baseRevision: 1,
      scope: "work",
      payload,
      sourceRefs: report.sourceRefs,
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({
    code: "interpretation_correction_channel_required",
  });
});
it("owner interpretation correction kernel keeps exact history idempotent and refuses a second correction or new consumption", async () => {
  const f = await correctionReportFixture(),
    result = await f.reader.recordAcceptanceInterpretationCorrection(
      owner,
      f.correctionCommand,
    ),
    calls = f.p.fetcher.mock.calls.length;
  const same = await Promise.all(
    Array.from({ length: 4 }, () =>
      f.reader.recordAcceptanceInterpretationCorrection(
        owner,
        f.correctionCommand,
      ),
    ),
  );
  expect(
    same.every(
      (r) => r.duplicate && r.report.objectId === result.report.objectId,
    ),
  ).toBe(true);
  await expect(
    f.reader.recordAcceptanceInterpretationCorrection(owner, {
      ...f.correctionCommand,
      statement: "【合成】不同请求同key",
    }),
  ).rejects.toMatchObject({ code: "idempotency_conflict" });
  await expect(
    f.reader.recordAcceptanceInterpretationCorrection(owner, {
      ...f.correctionCommand,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({ status: 409 });
  expect(
    await f.s.consumeAcceptance(owner, f.sourceId, f.command),
  ).toMatchObject({
    purpose: "history_locator_only",
    future: f.future,
    evidence: f.evidence,
  });
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_objects WHERE payload ? 'interpretationCorrection'",
      )
    ).rows,
  ).toHaveLength(1);
});
it.each([
  "cancel",
  "late",
  "epoch",
  "future",
  "raw",
  "floor",
  "control",
  "report",
  "capture",
  "historical_version",
  "qualification",
])(
  "owner interpretation correction kernel post-insertion %s refuses and rolls back the entire batch",
  async (fault) => {
    const f = await correctionReportFixture(),
      before = await supportUnchangedRows(),
      caps = (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
      quals = (
        await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")
      ).rows,
      controller = new AbortController();
    let fired = false;
    const wrap = (target: Database): Database =>
      new Proxy(target, {
        get(t, k) {
          if (k === "transaction")
            return async (fn: (tx: Database) => Promise<unknown>) =>
              t.transaction((tx) => fn(wrap(tx)));
          if (k === "query")
            return async (...args: Parameters<Database["query"]>) => {
              const r = await t.query(...args);
              if (
                !fired &&
                String(args[0]).startsWith("INSERT INTO pcl_objects(") &&
                String(args[0]).includes("'[]'::jsonb") &&
                JSON.stringify(args[1]).includes(
                  "acceptance-interpretation-correction-1",
                )
              ) {
                fired = true;
                if (fault === "cancel") controller.abort();
                if (fault === "late")
                  f.p.setNow(Date.parse(f.read.expiresAt) + 1);
                if (fault === "epoch")
                  await t.query(
                    "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
                    [owner.ownerId],
                  );
                if (fault === "future")
                  await t.query(
                    "UPDATE pcl_objects SET payload=jsonb_set(payload,'{value}',to_jsonb('changed'::text)) WHERE id=$1",
                    [f.future.objectId],
                  );
                if (fault === "raw")
                  await t.query(
                    "UPDATE pcl_handover_business_sources SET issuer_id='wrong-final'",
                  );
                if (fault === "floor")
                  await t.query(
                    "UPDATE pcl_handover_business_replays SET status='deleted'",
                  );
                if (fault === "control")
                  await t.query(
                    "UPDATE pcl_handover_source_controls SET version=version+1",
                  );
                if (fault === "report")
                  await t.query(
                    "UPDATE pcl_objects SET payload=jsonb_set(payload,'{text}',to_jsonb('changed owner report'::text)) WHERE payload ? 'interpretationCorrection'",
                  );
                if (fault === "capture")
                  await t.query(
                    "UPDATE pcl_captures SET data=jsonb_set(data,'{text}',to_jsonb('changed owner raw'::text)) WHERE id NOT IN (SELECT capture_id FROM pcl_capture_versions WHERE capture_id=ANY($1::text[]))",
                    [caps.map((c) => c.id)],
                  );
                if (fault === "historical_version")
                  await t.query(
                    "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,value}',to_jsonb('changed old version'::text)) WHERE object_id=$1",
                    [f.future.objectId],
                  );
                if (fault === "qualification")
                  await t.query(
                    "UPDATE pcl_acceptance_supports SET data=jsonb_set(data,'{validUntil}',to_jsonb('2099-12-20T00:00:00.000Z'::text))",
                  );
              }
              return r;
            };
          const v = Reflect.get(t, k);
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
    await expect(
      new MemoryService(wrap(db), {
        now: f.p.now,
      }).recordAcceptanceInterpretationCorrection(
        owner,
        f.correctionCommand,
        controller.signal,
      ),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
    ).toEqual(caps);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id"))
        .rows,
    ).toEqual(quals);
    expect(
      (
        await db.query(
          "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0].write_epoch,
    ).toBe(1);
  },
);
it.each(["owner_report", "original_discussion", "business_material"])(
  "owner interpretation correction kernel deletion of %s never revives old interpretation or qualifies a restored bundle",
  async (kind) => {
    const f = await correctionReportFixture(),
      result = await f.reader.recordAcceptanceInterpretationCorrection(
        owner,
        f.correctionCommand,
      ),
      report = await f.reader.getMemory(owner, result.report.objectId),
      portability = new PortabilityService(db, limits);
    if (kind === "owner_report")
      await f.reader.deleteCapture(
        owner,
        report.sourceRefs[0].captureId,
        randomUUID(),
      );
    if (kind === "original_discussion")
      await f.reader.deleteCapture(owner, f.p.f.capture.entityId, randomUUID());
    if (kind === "business_material") await f.s.delete(owner, f.sourceId, 1);
    if (kind !== "original_discussion")
      expect(
        (await f.reader.getMemory(owner, f.future.objectId)).superseded,
      ).toBe(true);
    if (kind !== "owner_report") {
      expect(
        (await f.reader.getMemory(owner, result.report.objectId))
          .dependenciesValid,
      ).toBe(true);
      const read = await f.contextService.prepare(owner, {
        scope: "work",
        task: "合成删除后只读更正报告",
        budget: 100000,
      });
      expect(read.status).toBe("prepared");
      if (read.status === "prepared") {
        expect(read.context.content).toContain(
          "historical_correction_comparison_only",
        );
        expect(read.context.selectedRefs).not.toContainEqual(f.future);
      }
    }
    const bundle = await portability.export(owner),
      bytes = encodePortableZip(bundle),
      decoded = decodePortableZip(bytes);
    const supports = (
        await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")
      ).rows,
      floor = (
        await db.query(
          "SELECT * FROM pcl_handover_business_replays ORDER BY 1,2",
        )
      ).rows;
    expect((await portability.restore(owner, decoded)).status).toBe(
      "lifecycle_pending",
    );
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id"))
        .rows,
    ).toEqual(supports);
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_handover_business_replays ORDER BY 1,2",
        )
      ).rows,
    ).toEqual(floor);
  },
);
it.each(["old_schema", "new_terms", "old_value", "consent", "unretire"])(
  "owner interpretation correction kernel archive rejects rehashed %s without installing trust",
  async (fault) => {
    const f = await correctionReportFixture(),
      result = await f.reader.recordAcceptanceInterpretationCorrection(
        owner,
        f.correctionCommand,
      ),
      bundle = await new PortabilityService(db, limits).export(owner);
    const altered = mutate(bundle, (m, rows) => {
      if (fault === "old_schema") m.schema_version = 30;
      for (const row of rows) {
        if (
          fault === "unretire" &&
          row.type === "pcl_objects" &&
          row.data.id === f.future.objectId
        )
          row.data.superseded = false;
        const p = (
          row.type === "pcl_objects"
            ? row.data.payload
            : row.type === "pcl_object_versions"
              ? (row.data.snapshot as { payload?: unknown })?.payload
              : undefined
        ) as
          | {
              interpretationCorrection?: {
                changes: Array<{ expected: unknown; proposed: unknown }>;
                externalConsent: boolean;
              };
            }
          | undefined;
        if (!p?.interpretationCorrection) continue;
        if (fault === "new_terms")
          p.interpretationCorrection.changes[0].proposed = "signed and agreed";
        if (fault === "old_value")
          p.interpretationCorrection.changes[0].expected =
            "wrong original value";
        if (fault === "consent")
          p.interpretationCorrection.externalConsent = true;
      }
    });
    const decoded = parseBundle(altered, limits);
    expect(() =>
      validateClosure(decoded.records, decoded.files, decoded.manifest),
    ).toThrow();
    expect(
      (await f.reader.getMemory(owner, result.report.objectId))
        .dependenciesValid,
    ).toBe(true);
  },
);
it("owner interpretation correction kernel initial concurrent command saves one report and required history never fits a tiny Context", async () => {
  const f = await correctionReportFixture();
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      f.reader.recordAcceptanceInterpretationCorrection(
        owner,
        f.correctionCommand,
      ),
    ),
  );
  expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
  expect(new Set(results.map((r) => r.report.objectId)).size).toBe(1);
  const small = await f.contextService.prepare(owner, {
    scope: "work",
    task: "合成完整对照容量不足",
    budget: 200,
  });
  expect(small.status).toBe("prepared");
  if (small.status !== "prepared") throw Error();
  expect(small.context.coverage).toBe("insufficient_budget");
  expect(small.context.selectedRefs).toEqual([]);
  expect(small.context.content).not.toContain(
    "historical_correction_comparison_only",
  );
});
it("owner interpretation correction kernel rejects proposals and injected review authorization before any write", async () => {
  const f = await correctionReportFixture(),
    before = await supportUnchangedRows();
  for (const patch of [
    { intent: "propose_terms_change" },
    { qualificationId: "untrusted_preview" },
    { permission: "write" },
  ])
    await expect(
      f.reader.recordAcceptanceInterpretationCorrection(owner, {
        ...f.correctionCommand,
        ...patch,
      } as typeof f.correctionCommand),
    ).rejects.toMatchObject({ status: 400 });
  expect(await supportUnchangedRows()).toEqual(before);
});
it("owner interpretation correction kernel exact old fields reject a rehashed canonical report and matching rewritten owner raw", async () => {
  const f = await correctionReportFixture(),
    result = await f.reader.recordAcceptanceInterpretationCorrection(
      owner,
      f.correctionCommand,
    ),
    bundle = await new PortabilityService(db, limits).export(owner);
  const { interpretationCorrectionText } =
    await import("../src/shared/acceptance-interpretation-correction");
  const report = await f.reader.getMemory(owner, result.report.objectId);
  if (
    report.payload.kind !== "event" ||
    !report.payload.interpretationCorrection
  )
    throw Error();
  const payload = report.payload;
  const metadata = structuredClone(payload.interpretationCorrection!);
  metadata.changes[0].expected = "wrong original value";
  const text = interpretationCorrectionText(metadata);
  const altered = mutate(bundle, (_m, rows) => {
    for (const row of rows) {
      const snapshot =
        row.type === "pcl_object_versions"
          ? (row.data.snapshot as MemoryRecord)
          : undefined;
      if (row.type === "pcl_objects" && row.data.id === report.id) {
        row.data.payload = {
          ...payload,
          interpretationCorrection: metadata,
          text,
        };
        row.data.source_refs = report.sourceRefs.map((r) => ({
          ...r,
          quote: text,
        }));
      }
      if (snapshot?.id === report.id) {
        snapshot.payload = {
          ...payload,
          interpretationCorrection: metadata,
          text,
        };
        snapshot.sourceRefs = report.sourceRefs.map((r) => ({
          ...r,
          quote: text,
        }));
      }
      if (
        (row.type === "pcl_captures" &&
          row.data.id === report.sourceRefs[0].captureId) ||
        (row.type === "pcl_capture_versions" &&
          row.data.capture_id === report.sourceRefs[0].captureId)
      )
        (row.data.data as { text: string }).text = text;
    }
  });
  const parsed = parseBundle(altered, limits);
  expect(() =>
    validateClosure(parsed.records, parsed.files, parsed.manifest),
  ).toThrow();
});
it("owner correction consumer saves with independent session checks and only locates the same complete command afterward", async () => {
  const f = await correctionReportFixture(),
    reauthorize = vi.fn(async () => {}),
    service = new BusinessSourceService(db, { now: f.p.now, reauthorize }),
    calls = f.p.fetcher.mock.calls.length;
  const before = await service.acceptanceCorrectionHistory(
    owner,
    f.correctionCommand,
  );
  expect(before).toMatchObject({
    status: "history_not_found",
    purpose: "history_locator_only",
    requestStillMayBeInFlight: true,
    permission: "none",
    canApply: false,
  });
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_objects WHERE payload ? 'interpretationCorrection'",
      )
    ).rows,
  ).toHaveLength(0);
  reauthorize.mockClear();
  const saved = await service.recordAcceptanceCorrection(
    owner,
    f.correctionCommand,
  );
  expect(saved).toMatchObject({
    status: "recorded",
    ownerStatementStored: true,
    purpose: "owner_interpretation_report_only",
    permission: "none",
    canApply: false,
    externalConsent: false,
    realObligation: "unchanged",
    qualificationRegistered: false,
  });
  expect(reauthorize).toHaveBeenCalledTimes(4);
  expect(saved.report).toBeDefined();
  const repeated = await service.recordAcceptanceCorrection(
      owner,
      f.correctionCommand,
    ),
    history = await service.acceptanceCorrectionHistory(
      owner,
      f.correctionCommand,
    );
  expect(repeated).toMatchObject({
    status: "history_found",
    report: saved.report,
    purpose: "history_locator_only",
  });
  expect(history).toMatchObject({
    status: "history_found",
    report: saved.report,
    purpose: "history_locator_only",
  });
  expect((await f.contextService.validate(owner, readRef(f.read))).status).toBe(
    "stale",
  );
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
  await expect(
    service.recordAcceptanceCorrection(owner, {
      ...f.correctionCommand,
      statement: "【合成】另一个请求同key",
    }),
  ).rejects.toMatchObject({ code: "idempotency_conflict" });
});
it("owner correction consumer requires an actual owner-session checker and rejects OAuth actors before any persistence", async () => {
  const f = await correctionReportFixture(),
    before = await supportUnchangedRows();
  await expect(
    f.s.recordAcceptanceCorrection(owner, f.correctionCommand),
  ).rejects.toMatchObject({
    code: "acceptance_correction_session_unavailable",
  });
  const s = new BusinessSourceService(db, {
    now: f.p.now,
    reauthorize: async () => {},
  });
  await expect(
    s.recordAcceptanceCorrection(
      { ...owner, clientId: "synthetic-agent" },
      f.correctionCommand,
    ),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    s.acceptanceCorrectionHistory(
      { ...owner, scopes: ["work"] },
      f.correctionCommand,
    ),
  ).rejects.toMatchObject({ status: 403 });
  expect(await supportUnchangedRows()).toEqual(before);
});
it.each([
  "session",
  "cancel",
  "deadline",
  "context",
  "epoch",
  "dataset",
  "source",
  "control",
  "report",
])(
  "owner correction consumer final session hook %s refuses and rolls back report, interpretation exit and Q retirement",
  async (fault) => {
    const f = await correctionReportFixture(),
      before = await supportUnchangedRows(),
      caps = (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
      supports = (
        await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")
      ).rows,
      controller = new AbortController();
    let count = 0,
      fired = false;
    const s = new BusinessSourceService(db, {
      now: f.p.now,
      reauthorize: async (tx) => {
        count++;
        if (count !== 4) return;
        fired = true;
        expect(
          (
            await tx.query(
              "SELECT * FROM pcl_objects WHERE payload ? 'interpretationCorrection'",
            )
          ).rows,
        ).toHaveLength(1);
        if (fault === "session")
          throw new DomainError(
            401,
            "合成写后会话退出",
            "synthetic_session_revoked",
          );
        if (fault === "cancel") controller.abort();
        if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
        if (fault === "context")
          await tx.query(
            "UPDATE pcl_context_reads SET token_hash='changed' WHERE owner_id=$1 AND id=$2",
            [owner.ownerId, f.read.contextId],
          );
        if (fault === "epoch")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
            [owner.ownerId],
          );
        if (fault === "dataset") {
          await tx.query(
            "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'synthetic-next')",
            [owner.ownerId],
          );
          await tx.query(
            "UPDATE pcl_owner_routes SET active_dataset_id='synthetic-next' WHERE owner_id=$1",
            [owner.ownerId],
          );
        }
        if (fault === "source")
          await tx.query(
            "UPDATE pcl_handover_business_sources SET issuer_id='wrong' WHERE id=$1",
            [f.sourceId],
          );
        if (fault === "control")
          await tx.query(
            "UPDATE pcl_handover_source_controls SET version=version+1 WHERE owner_id=$1",
            [owner.ownerId],
          );
        if (fault === "report")
          await tx.query(
            "UPDATE pcl_objects SET payload=jsonb_set(payload,'{text}',to_jsonb('changed'::text)) WHERE payload ? 'interpretationCorrection'",
          );
      },
    });
    const pending = s.recordAcceptanceCorrection(
      owner,
      f.correctionCommand,
      controller.signal,
    );
    const code =
      fault === "session"
        ? "synthetic_session_revoked"
        : fault === "deadline"
          ? "acceptance_correction_consumer_late"
          : fault === "epoch"
            ? "write_epoch_changed"
            : fault === "dataset"
              ? "acceptance_correction_route_changed"
              : "interpretation_correction_conflict";
    if (fault === "cancel")
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    else await expect(pending).rejects.toMatchObject({ code });
    expect(fired).toBe(true);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
    ).toEqual(caps);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id"))
        .rows,
    ).toEqual(supports);
    expect(
      (
        await db.query(
          "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows[0].write_epoch,
    ).toBe(1);
  },
);
it.each(["first", "expired"])(
  "owner correction consumer %s support permits only owner report and never registers a new Q",
  async (mode) => {
    const f = await committedAcceptance();
    if (mode === "expired") f.p.setNow(f.p.now().getTime() + 40000);
    const contextService = new ContextService(db, { now: f.p.now }),
      read = await contextService.prepare(owner, {
        scope: "work",
        task: "合成首次支撑本人更正",
        budget: 100000,
      });
    if (read.status !== "prepared") throw Error();
    const command = {
      ...correctionComparisonRequest({
        ...f,
        context: read.context,
        supportRequest: {
          effect: "review_existing_acceptance_support",
          future: f.future,
          input: { ...f.p.input, context: readRef(read.context) },
        },
      }),
      intent: "record_interpretation" as const,
      idempotencyKey: randomUUID(),
    };
    const s = new BusinessSourceService(db, {
      now: f.p.now,
      reauthorize: async () => {},
    });
    expect((await s.recordAcceptanceCorrection(owner, command)).status).toBe(
      "recorded",
    );
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_supports")).rows,
    ).toHaveLength(0);
    expect((await s.recordAcceptanceCorrection(owner, command)).purpose).toBe(
      "history_locator_only",
    );
  },
);
it("owner correction consumer unknown response recovers only the exact history, including explicit report deletion, without network or repeated writes", async () => {
  const f = await correctionReportFixture(),
    s = new BusinessSourceService(db, {
      now: f.p.now,
      reauthorize: async () => {},
    }),
    calls = f.p.fetcher.mock.calls.length;
  await Promise.resolve()
    .then(async () => {
      await s.recordAcceptanceCorrection(owner, f.correctionCommand);
      throw Error("synthetic response lost after commit");
    })
    .catch(() => {});
  const history = await s.acceptanceCorrectionHistory(
    owner,
    f.correctionCommand,
  );
  expect(history.status).toBe("history_found");
  if (history.status !== "history_found") throw Error();
  const report = await f.reader.getMemory(owner, history.report.objectId);
  await f.reader.deleteCapture(
    owner,
    report.sourceRefs[0].captureId,
    randomUUID(),
  );
  expect(
    await s.acceptanceCorrectionHistory(owner, f.correctionCommand),
  ).toMatchObject({
    status: "history_deleted",
    purpose: "history_locator_only",
    report: history.report,
  });
  expect(
    await s.recordAcceptanceCorrection(owner, f.correctionCommand),
  ).toMatchObject({
    status: "history_deleted",
    purpose: "history_locator_only",
    report: history.report,
  });
  expect((await f.reader.getMemory(owner, f.future.objectId)).superseded).toBe(
    true,
  );
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it("owner correction consumer owner HTTP validates session, exact command and epoch; history endpoints never rewrite", async () => {
  const f = await correctionReportFixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const send = (suffix: string, body: unknown, auth = true) => {
      const path = `/v2/workspace/business-sources/${suffix}`;
      return handleApi(
        new Request(`https://synthetic-native.example.test/api${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://synthetic-native.example.test",
            ...(auth ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
        path,
        db,
      );
    };
    expect(
      (await send("record-acceptance-correction", f.correctionCommand, false))
        .status,
    ).toBe(401);
    for (const patch of [
      { preview: {} },
      { qualificationId: "old" },
      { intent: "propose_terms_change" },
    ])
      expect(
        (
          await send("record-acceptance-correction", {
            ...f.correctionCommand,
            ...patch,
          })
        ).status,
      ).toBe(400);
    expect(
      (
        await send("record-acceptance-correction", {
          ...f.correctionCommand,
          input: { ...f.correctionCommand.input, writeEpoch: 2 },
        })
      ).status,
    ).toBe(409);
    const pending = await send(
      "acceptance-correction-history",
      f.correctionCommand,
    );
    expect(pending.status).toBe(200);
    expect(await pending.json()).toMatchObject({
      status: "history_not_found",
      requestStillMayBeInFlight: true,
    });
    const stored = await send(
      "record-acceptance-correction",
      f.correctionCommand,
    );
    expect(stored.status).toBe(200);
    const body = await stored.json();
    expect(body).toMatchObject({
      status: "recorded",
      permission: "none",
      canApply: false,
      realObligation: "unchanged",
    });
    const history = await send(
      "acceptance-correction-history",
      f.correctionCommand,
    );
    expect(history.status).toBe(200);
    expect(await history.json()).toMatchObject({
      status: "history_found",
      report: body.report,
      purpose: "history_locator_only",
    });
  } finally {
    vi.useRealTimers();
  }
});
it("owner correction consumer initial concurrent commands persist exactly one report and no second obligation", async () => {
  const f = await correctionReportFixture(),
    s = new BusinessSourceService(db, {
      now: f.p.now,
      reauthorize: async () => {},
    }),
    calls = f.p.fetcher.mock.calls.length;
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      s.recordAcceptanceCorrection(owner, f.correctionCommand),
    ),
  );
  expect(results.filter((r) => r.status === "recorded")).toHaveLength(1);
  expect(results.filter((r) => r.status === "history_found")).toHaveLength(3);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_objects WHERE payload ? 'interpretationCorrection'",
      )
    ).rows,
  ).toHaveLength(1);
  expect(f.p.fetcher.mock.calls).toHaveLength(calls);
});
it("owner correction consumer actual session loss after owner HTTP insertion rolls back the entire write", async () => {
  const f = await correctionReportFixture(),
    before = await supportUnchangedRows(),
    caps = (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  let fired = false;
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    const wrap = (target: Database): Database =>
      new Proxy(target, {
        get(t, k) {
          if (k === "transaction")
            return async (fn: (tx: Database) => Promise<unknown>) =>
              t.transaction((tx) => fn(wrap(tx)));
          if (k === "query")
            return async (...args: Parameters<Database["query"]>) => {
              const r = await t.query(...args);
              if (
                !fired &&
                String(args[0]).startsWith("INSERT INTO pcl_objects(") &&
                JSON.stringify(args[1]).includes(
                  "acceptance-interpretation-correction-1",
                )
              ) {
                fired = true;
                await t.query("DELETE FROM sessions WHERE user_id=$1", [
                  owner.ownerId,
                ]);
              }
              return r;
            };
          const value = Reflect.get(t, k);
          return typeof value === "function" ? value.bind(t) : value;
        },
      });
    const path = "/v2/workspace/business-sources/record-acceptance-correction";
    const response = await handleApi(
      new Request(`https://synthetic-native.example.test/api${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          cookie,
        },
        body: JSON.stringify(f.correctionCommand),
      }),
      path,
      wrap(db),
    );
    expect(fired).toBe(true);
    expect(response.status).toBe(401);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
    ).toEqual(caps);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
  } finally {
    vi.useRealTimers();
  }
});
it.each(["cancel", "deadline"])(
  "owner correction consumer final route read %s cannot escape the last deadline and cancellation check",
  async (fault) => {
    const f = await correctionReportFixture(),
      before = await supportUnchangedRows(),
      controller = new AbortController();
    let auth = 0,
      finalRouteReads = 0,
      fired = false;
    const wrap = (target: Database): Database =>
      new Proxy(target, {
        get(t, k) {
          if (k === "transaction")
            return async (fn: (tx: Database) => Promise<unknown>) =>
              t.transaction((tx) => fn(wrap(tx)));
          if (k === "query")
            return async (...args: Parameters<Database["query"]>) => {
              const r = await t.query(...args);
              if (
                auth >= 4 &&
                String(args[0]).includes(
                  "FROM pcl_owner_routes WHERE owner_id=$1 FOR UPDATE",
                )
              ) {
                finalRouteReads++;
                if (finalRouteReads === 2) {
                  fired = true;
                  if (fault === "cancel") controller.abort();
                  else f.p.setNow(f.p.now().getTime() + 10000);
                }
              }
              return r;
            };
          const value = Reflect.get(t, k);
          return typeof value === "function" ? value.bind(t) : value;
        },
      });
    const s = new BusinessSourceService(wrap(db), {
      now: f.p.now,
      reauthorize: async () => {
        auth++;
      },
    });
    const pending = s.recordAcceptanceCorrection(
      owner,
      f.correctionCommand,
      controller.signal,
    );
    if (fault === "cancel")
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    else
      await expect(pending).rejects.toMatchObject({
        code: "acceptance_correction_consumer_late",
      });
    expect(fired).toBe(true);
    expect(await supportUnchangedRows()).toEqual(before);
  },
);
it("owner correction consumer history rejects altered complete commands and stale epoch, and detects late ledger changes", async () => {
  const f = await correctionReportFixture(),
    s = new BusinessSourceService(db, {
      now: f.p.now,
      reauthorize: async () => {},
    });
  await s.recordAcceptanceCorrection(owner, f.correctionCommand);
  await expect(
    s.acceptanceCorrectionHistory(owner, {
      ...f.correctionCommand,
      statement: "【合成】不同本人声明",
    }),
  ).rejects.toMatchObject({ code: "idempotency_conflict" });
  await expect(
    s.acceptanceCorrectionHistory(owner, {
      ...f.correctionCommand,
      input: { ...f.correctionCommand.input, writeEpoch: 2 },
    }),
  ).rejects.toMatchObject({ code: "write_epoch_changed" });
  const before = (
    await db.query(
      "SELECT * FROM pcl_idempotency WHERE owner_id=$1 ORDER BY key",
      [owner.ownerId],
    )
  ).rows;
  let checked = 0;
  const late = new BusinessSourceService(db, {
    now: f.p.now,
    reauthorize: async (tx) => {
      checked++;
      if (checked === 3)
        await tx.query(
          "UPDATE pcl_idempotency SET input_hash='changed' WHERE owner_id=$1 AND key=$2",
          [owner.ownerId, f.correctionCommand.idempotencyKey],
        );
    },
  });
  await expect(
    late.acceptanceCorrectionHistory(owner, f.correctionCommand),
  ).rejects.toMatchObject({ code: "idempotency_conflict" });
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_idempotency WHERE owner_id=$1 ORDER BY key",
        [owner.ownerId],
      )
    ).rows,
  ).toEqual(before);
});
it("owner correction consumer complete save exports a real schema31 ZIP and restores only pending without installing current trust", async () => {
  const f = await correctionReportFixture(),
    s = new BusinessSourceService(db, {
      now: f.p.now,
      reauthorize: async () => {},
    }),
    saved = await s.recordAcceptanceCorrection(owner, f.correctionCommand),
    portability = new PortabilityService(db, limits);
  expect(saved.status).toBe("recorded");
  const before = (
      await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")
    ).rows,
    floor = (
      await db.query("SELECT * FROM pcl_handover_business_replays ORDER BY 1,2")
    ).rows;
  const bundle = await portability.export(owner),
    bytes = encodePortableZip(bundle),
    decoded = decodePortableZip(bytes),
    parsed = parseBundle(decoded, limits);
  expect(parsed.manifest.schema_version).toBe(31);
  expect(bytes.byteLength).toBeGreaterThan(0);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  expect((await portability.restore(owner, decoded)).status).toBe(
    "lifecycle_pending",
  );
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_supports ORDER BY id")).rows,
  ).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_handover_business_replays ORDER BY 1,2"))
      .rows,
  ).toEqual(floor);
});
it("owner correction consumer owner HTTP refuses a session that expires during its transaction even when transaction now still considers it valid", async () => {
  const f = await correctionReportFixture(),
    before = await supportUnchangedRows(),
    caps = (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  let fired = false;
  let boundary: Record<string, unknown> | undefined;
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    const wrap = (target: Database): Database =>
      new Proxy(target, {
        get(t, k) {
          if (k === "transaction")
            return async (fn: (tx: Database) => Promise<unknown>) =>
              t.transaction((tx) => fn(wrap(tx)));
          if (k === "query")
            return async (...args: Parameters<Database["query"]>) => {
              const r = await t.query(...args);
              if (
                !fired &&
                String(args[0]).startsWith("INSERT INTO pcl_objects(") &&
                JSON.stringify(args[1]).includes(
                  "acceptance-interpretation-correction-1",
                )
              ) {
                fired = true;
                vi.setSystemTime(new Date(f.p.now().getTime() + 1000));
                await t.query(
                  "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 millisecond' WHERE user_id=$1",
                  [owner.ownerId],
                );
                boundary = (
                  await t.query(
                    "SELECT expires_at > now() AS transaction_valid, expires_at > clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
                    [owner.ownerId],
                  )
                ).rows[0];
              }
              return r;
            };
          const value = Reflect.get(t, k);
          return typeof value === "function" ? value.bind(t) : value;
        },
      });
    const path = "/v2/workspace/business-sources/record-acceptance-correction";
    const response = await handleApi(
      new Request(`https://synthetic-native.example.test/api${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          cookie,
        },
        body: JSON.stringify(f.correctionCommand),
      }),
      path,
      wrap(db),
    );
    expect(fired).toBe(true);
    expect(boundary).toMatchObject({
      transaction_valid: true,
      actually_valid: false,
    });
    expect(response.status).toBe(401);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
    ).toEqual(caps);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
  } finally {
    vi.useRealTimers();
  }
});

it("correction workbench binds the complete person list, raw material, seven-field review and exact result to real service responses", async () => {
  const f = await correctionReportFixture(),
    c = f.correctionCommand;
  const service = new BusinessSourceService(db, {
    now: f.p.now,
    reauthorize: async () => {},
  });
  const request = { input: c.input, future: c.future };
  const list = await service.acceptanceSupportEffects(owner, c.input),
    choice = list.effects.find((e) => e.future.objectId === c.future.objectId)!;
  const original = await service.acceptanceSupportOriginal(owner, {
    ...request,
    effect: "review_existing_acceptance_support",
  });
  const people = await service.acceptanceCorrectionMembers(owner, request);
  expect(currentCorrectionMembers(people, request, f.read)).toBe(true);
  expect(people.members.length).toBeGreaterThan(0);
  for (const fault of [
    "incomplete",
    "duplicate",
    "version",
    "scope",
    "group",
    "context",
  ]) {
    const bad = structuredClone(people),
      context = structuredClone(f.read);
    if (fault === "incomplete") Object.assign(bad, { complete: false });
    if (fault === "duplicate") bad.members.push(bad.members[0]);
    if (fault === "version") bad.members[0].revision++;
    if (fault === "scope") bad.members[0].scope = "personal";
    if (fault === "group" && bad.members[0].payload.kind === "entity")
      Object.assign(bad.members[0].payload, { entityType: "group" });
    if (fault === "context") context.contextId = randomUUID();
    expect(currentCorrectionMembers(bad, request, context)).toBe(false);
  }
  const { idempotencyKey: _key, ...reviewRequest } = structuredClone(c);
  void _key;
  const proposed = people.members.find(
    (m) =>
      !correctionSame(
        correctionExpected(original.comparison.future, "responsible"),
        { objectId: m.id, revision: m.revision },
      ),
  )!;
  reviewRequest.changes.push({
    field: "responsible",
    expected: correctionExpected(
      original.comparison.future,
      "responsible",
    ) as MemoryRef,
    proposed: { objectId: proposed.id, revision: proposed.revision },
  });
  const r = await service.reviewAcceptanceCorrection(owner, reviewRequest),
    started = f.p.now().getTime();
  expect(
    currentCorrectionComparison(
      r,
      reviewRequest,
      original,
      choice,
      f.read,
      started,
      started,
    ),
  ).toBe(true);
  for (const fault of [
    "permission",
    "raw",
    "future",
    "expected",
    "statement",
    "purpose",
    "source",
    "consent",
    "stored",
    "context",
    "expired",
    "backwards",
    "proposedMember",
  ]) {
    const bad = structuredClone(r),
      context = structuredClone(f.read);
    let now = started;
    if (fault === "permission") Object.assign(bad, { canApply: true });
    if (fault === "raw") bad.comparison.originalBase64 = "";
    if (fault === "future") bad.comparison.future.revision++;
    if (fault === "expected")
      Object.assign(bad.request.changes[0], { expected: "改写原值" });
    if (fault === "statement") bad.request.statement += "不同";
    if (fault === "purpose") Object.assign(bad, { purpose: "permission" });
    if (fault === "source")
      Object.assign(bad, { sourceAuthentication: "verified" });
    if (fault === "consent")
      Object.assign(bad, { assessment: "pending_agreement_only" });
    if (fault === "stored") Object.assign(bad, { ownerStatementStored: true });
    if (fault === "context") context.freshnessToken = "b".repeat(43);
    if (fault === "expired") now += 10000;
    if (fault === "backwards") now--;
    if (fault === "proposedMember") bad.proposedMembers[0].revision++;
    expect(
      currentCorrectionComparison(
        bad,
        reviewRequest,
        original,
        choice,
        context,
        started,
        now,
      ),
    ).toBe(false);
  }
  const html = renderToStaticMarkup(
    createElement(NativeAcceptanceCorrection, {
      target: await f.reader.getMemory(owner, c.input.target.objectId),
      context: f.read,
      scope: "work",
      writeEpoch: 1,
      busy: false,
      onCancel: () => {},
      onPending: () => {},
      onLocated: async () => {},
      onRejected: () => {},
    }),
  );
  expect(html).toContain("请选择承接记录");
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain(c.future.objectId);
  const saved = await service.recordAcceptanceCorrection(owner, c);
  expect(correctionLocated(saved)).toBe(true);
  expect(correctionLocated(saved, true)).toBe(false);
  const history = await service.acceptanceCorrectionHistory(owner, c);
  expect(correctionLocated(history, true)).toBe(true);
  for (const bad of [
    null,
    {},
    { ...saved, permission: "write" },
    { ...saved, report: undefined },
    { ...saved, externalConsent: true },
    { ...saved, realObligation: "cancelled" },
    { ...saved, duplicate: true },
    { ...saved, qualificationId: "not-permit" },
  ])
    expect(correctionLocated(bad)).toBe(false);
  const h = renderToStaticMarkup(
    createElement(NativeCorrectionHistory, {
      command: c,
      onLocated: async () => {},
    }),
  );
  expect(h).toContain("只查询本次更正历史");
  expect(h).not.toContain(c.statement);
});
it.each(["session", "cancel", "deadline", "dataset", "person"])(
  "correction workbench person list rolls back final %s changes",
  async (fault) => {
    const f = await correctionReportFixture(),
      c = f.correctionCommand,
      abort = new AbortController();
    let calls = 0;
    const before = (
      await db.query("SELECT id,revision,payload FROM pcl_objects ORDER BY id")
    ).rows;
    const s = new BusinessSourceService(db, {
      now: f.p.now,
      reauthorize: async (tx) => {
        if (++calls !== 4) return;
        if (fault === "session")
          throw new DomainError(401, "会话失效", "synthetic_session_invalid");
        if (fault === "cancel") abort.abort();
        if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
        if (fault === "dataset") {
          await tx.query(
            "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'synthetic-other')",
            [owner.ownerId],
          );
          await tx.query(
            "UPDATE pcl_owner_routes SET active_dataset_id='synthetic-other' WHERE owner_id=$1",
            [owner.ownerId],
          );
        }
        if (fault === "person")
          await tx.query(
            "UPDATE pcl_objects SET payload=jsonb_set(payload,'{label}','\"changed\"') WHERE id=$1",
            [c.input.member.objectId],
          );
      },
    });
    const failure = s.acceptanceCorrectionMembers(
      owner,
      { input: c.input, future: c.future },
      abort.signal,
    );
    if (fault === "cancel")
      await expect(failure).rejects.toMatchObject({ name: "AbortError" });
    else if (fault === "session")
      await expect(failure).rejects.toMatchObject({
        code: "synthetic_session_invalid",
      });
    else if (fault === "deadline")
      await expect(failure).rejects.toMatchObject({
        code: "acceptance_correction_members_late",
      });
    else await expect(failure).rejects.toBeInstanceOf(DomainError);
    expect(calls).toBeGreaterThanOrEqual(4);
    expect(
      (
        await db.query(
          "SELECT id,revision,payload FROM pcl_objects ORDER BY id",
        )
      ).rows,
    ).toEqual(before);
  },
);
it("correction workbench person list refuses more than 32 complete selected people instead of returning a first page", async () => {
  const f = await correctionReportFixture(),
    member = await f.reader.getMemory(
      owner,
      f.correctionCommand.input.member.objectId,
    );
  for (let i = 0; i < 32; i++)
    await memory.commitMemory(owner, {
      scope: "work",
      payload: member.payload,
      sourceRefs: member.sourceRefs,
      derivedFrom: member.derivedFrom,
      idempotencyKey: randomUUID(),
    });
  const read = await f.contextService.prepare(owner, {
    scope: "work",
    task: "合成完整人物清单超限",
    budget: 100000,
  });
  if (read.status !== "prepared") throw Error();
  const s = new BusinessSourceService(db, {
    now: f.p.now,
    reauthorize: async () => {},
  });
  await expect(
    s.acceptanceCorrectionMembers(owner, {
      input: { ...f.correctionCommand.input, context: readRef(read.context) },
      future: f.future,
    }),
  ).rejects.toMatchObject({ code: "acceptance_correction_members_limit" });
});
it("correction workbench members HTTP is owner-only, strict and bounded without root authentication", async () => {
  const f = await correctionReportFixture(),
    request = { input: f.correctionCommand.input, future: f.future },
    calls = f.p.fetcher.mock.calls.length;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const send = (body: unknown, auth = true) =>
      handleApi(
        new Request(
          "https://synthetic-native.example.test/api/v2/workspace/business-sources/acceptance-correction-members",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: "https://synthetic-native.example.test",
              ...(auth ? { cookie } : {}),
            },
            body: JSON.stringify(body),
          },
        ),
        "/v2/workspace/business-sources/acceptance-correction-members",
        db,
      );
    expect((await send(request, false)).status).toBe(401);
    expect((await send({ ...request, preview: "not-permit" })).status).toBe(
      400,
    );
    expect(
      (await send({ ...request, input: { ...request.input, writeEpoch: 2 } }))
        .status,
    ).toBe(409);
    const r = await send(request);
    expect(r.status).toBe(200);
    expect(currentCorrectionMembers(await r.json(), request, f.read)).toBe(
      true,
    );
    expect(f.p.fetcher.mock.calls.length).toBe(calls);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

async function amendmentReviewFixture(
  remainingOriginalMs?: number,
  realClock = false,
) {
  const f = await existingSupportFixture();
  if (realClock || remainingOriginalMs !== undefined) {
    f.p.setNow(
      realClock
        ? Date.now()
        : Date.parse(f.p.payload.expiresAt) - remainingOriginalMs!,
    );
    const context = await new ContextService(db, { now: f.p.now }).prepare(
      owner,
      { scope: "work", task: "合成原文到期核对", budget: 100000 },
    );
    if (context.status !== "prepared") throw Error("current context missing");
    f.context = context.context;
    f.supportRequest.input.context = readRef(context.context);
  }
  const original = await f.s.acceptanceSupportOriginal(owner, f.supportRequest),
    root = generateKeyPairSync("ed25519"),
    issuer = generateKeyPairSync("ed25519"),
    holder = generateKeyPairSync("ed25519"),
    authorizer = generateKeyPairSync("ed25519");
  const publicPem = (key: typeof root) =>
    key.publicKey.export({ type: "spki", format: "pem" }).toString();
  const principal = f.p.payload.acceptance!.principalId;
  const bindingInput: AcceptanceAmendmentContext = {
    ownerId: owner.ownerId,
    datasetId: "default",
    original,
    context: f.context,
    changes: [
      {
        field: "deliverable" as const,
        expected:
          original.comparison.future.payload.kind === "future_item"
            ? original.comparison.future.payload.terms!.deliverable
            : null,
        proposed: "【合成】另行明确的新交付物",
      },
    ],
    effectiveAt: f.p.iso(-1),
    holderKeyId: "amendment-holder-key",
    authorizer: {
      principalId: "amendment-authorizer",
      keyId: "amendment-authorizer-key",
      record: original.comparison.originalResponsible,
    },
  };
  const { requiredParties, ...binding } = buildAcceptanceAmendmentBinding(
    bindingInput,
    f.p.now(),
  );
  const payload: AcceptanceAmendmentPayload = {
    ...binding,
    policyVersion: "acceptance-terms-amendment-evidence-1",
    effect: "amend_same_holder_terms",
    amendmentId: "synthetic-amendment-review",
    keyId: "amendment-material-key",
    issuedAt: f.p.iso(-2),
    expiresAt: f.p.iso(3600000),
    parties: requiredParties.map((p) => ({ ...p, consentedAt: f.p.iso(-3) })),
  };
  expect(
    payload.parties.find((p) => p.role === "obligation_holder_consent")!
      .principalId,
  ).toBe(principal);
  const signed = (p = payload) =>
    encodeAcceptanceAmendmentMaterial({
      payload: p,
      signature: sign(
        null,
        acceptanceAmendmentSigningBytes(p),
        issuer.privateKey,
      ).toString("base64url"),
      consentSignatures: p.parties.map((party) => ({
        role: party.role,
        principalId: party.principalId,
        keyId: party.keyId,
        member: party.member,
        signature: sign(
          null,
          acceptanceAmendmentConsentSigningBytes(p, party),
          party.role === "obligation_holder_consent"
            ? holder.privateKey
            : authorizer.privateKey,
        ).toString("base64url"),
      })),
    });
  const connection = {
    connectionId: "synthetic-amendment-review",
    issuerId: payload.issuerId,
    baseUrl: "https://synthetic-amendment.example.test/control/",
    controlPublicKey: publicPem(root),
    tokenEnv: "PCL_AMENDMENT_TOKEN_REVIEW",
    ownerIds: [owner.ownerId],
  };
  const env = {
    CONTEXT_LAYER_ACCEPTANCE_AMENDMENT_SOURCES: JSON.stringify([connection]),
    PCL_AMENDMENT_TOKEN_REVIEW: "synthetic-amendment-review-secret",
  };
  let change: (e: AmendmentControlEnvelope, n: number) => void = () => {},
    version = 1;
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const request = JSON.parse(String(init!.body)),
      n = fetcher.mock.calls.length;
    const data =
      request.plane === "authority"
        ? {
            policyVersion: "acceptance-amendment-authority-1",
            query: request.query,
            revision: version,
            checkedAt: f.p.iso(),
            validUntil: f.p.iso(30000),
            revoked: false,
            publicKey: publicPem(issuer),
            keyValidFrom: new Date(
              Date.parse(payload.issuedAt) - 100000,
            ).toISOString(),
            keyExpiresAt: payload.expiresAt,
            bindings: payload.parties.map((p) => ({
              ...p,
              publicKey: publicPem(
                p.role === "obligation_holder_consent" ? holder : authorizer,
              ),
              validFrom: new Date(
                Date.parse(payload.issuedAt) - 100000,
              ).toISOString(),
              expiresAt: payload.expiresAt,
            })),
          }
        : {
            policyVersion: "acceptance-amendment-lifecycle-1",
            query: request.query,
            sequence: version,
            checkedAt: f.p.iso(),
            validUntil: f.p.iso(30000),
            revoked: false,
          };
    const e: AmendmentControlEnvelope = {
      payload: {
        ...request,
        policyVersion: "acceptance-amendment-control-1",
        issuedAt: f.p.iso(),
        expiresAt: f.p.iso(30000),
        data,
      },
      signature: "x".repeat(86),
    };
    change(e, n);
    e.signature = sign(
      null,
      amendmentControlSigningBytes(e.payload),
      root.privateKey,
    ).toString("base64url");
    return new Response(encodeAmendmentControlEnvelope(e), {
      headers: { "Content-Type": "application/json" },
    });
  });
  const request = {
    input: f.supportRequest.input,
    future: f.future,
    effect: "review_same_holder_terms_amendment" as const,
    originalBase64: Buffer.from(signed()).toString("base64"),
  };
  const service = (
    authorize: (tx: Database, actor: Actor) => Promise<void> = async () => {},
  ) =>
    new AcceptanceAmendmentReviewService(db, {
      now: f.p.now,
      env,
      fetch: fetcher,
      reauthorize: authorize,
    });
  return {
    ...f,
    bindingInput,
    connection,
    payload,
    signed,
    request,
    fetcher,
    service,
    env,
    change: (fn: typeof change) => {
      change = fn;
    },
    version: (n: number) => {
      version = n;
    },
  };
}
it("complete amendment owner review independently verifies four new roots and exact original closure without material, Memory or Q writes", async () => {
  const f = await amendmentReviewFixture(),
    before = await supportUnchangedRows(),
    captures = (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows;
  const r = await f.service().review(owner, f.request);
  expect(r).toMatchObject({
    status: "reviewed",
    purpose: "acceptance_amendment_review_only",
    permission: "none",
    canApply: false,
    materialStored: false,
    qualificationRegistered: false,
    effectWriteImplemented: false,
    realObligation: "unchanged",
    currentDependencyAuthentication: "checked_local_exact",
  });
  expect(f.fetcher).toHaveBeenCalledTimes(4);
  expect(r.rounds).toHaveLength(2);
  expect(r.material.originalBase64).toBe(f.request.originalBase64);
  expect(r.material.payload).toEqual(f.payload);
  expect(await supportUnchangedRows()).toEqual(before);
  expect(
    (await db.query("SELECT * FROM pcl_captures ORDER BY id")).rows,
  ).toEqual(captures);
  expect(r.comparison.future.dependenciesValid).toBe(false);
  expect(new Date(r.validUntil).getTime()).toBe(f.p.now().getTime() + 10000);
  const proofs = r.rounds
    .flatMap((round) => [round.authority, round.lifecycle])
    .map(
      (o) =>
        JSON.parse(Buffer.from(o.originalBase64, "base64").toString()).payload
          .challenge,
    );
  expect(new Set(proofs).size).toBe(4);
});
it.each([
  "owner",
  "dataset",
  "priorValue",
  "proposedTerms",
  "authorizer",
  "extraPreview",
  "badBase64",
  "noSession",
  "agent",
])(
  "complete amendment preflight rejects %s before new roots",
  async (fault) => {
    const f = await amendmentReviewFixture(),
      request = structuredClone(f.request),
      p = structuredClone(f.payload);
    if (fault === "owner") p.ownerId = "other";
    if (fault === "dataset") p.datasetId = "other";
    if (fault === "priorValue")
      Object.assign(p.changes[0], { expected: "wrong old value" });
    if (fault === "proposedTerms")
      Object.assign(p.proposedBusiness as object, {
        value: "different obligation",
      });
    if (fault === "authorizer")
      p.parties.find((p) => p.role === "authorize_terms_change")!.member
        .revision++;
    if (
      [
        "owner",
        "dataset",
        "priorValue",
        "proposedTerms",
        "authorizer",
      ].includes(fault)
    )
      request.originalBase64 = Buffer.from(f.signed(p)).toString("base64");
    if (fault === "extraPreview")
      Object.assign(request, { preview: "not a permit" });
    if (fault === "badBase64") request.originalBase64 += "\n";
    const service =
      fault === "noSession"
        ? new AcceptanceAmendmentReviewService(db, { now: f.p.now })
        : f.service();
    await expect(
      service.review(
        fault === "agent" ? { ...owner, clientId: "synthetic-agent" } : owner,
        request,
      ),
    ).rejects.toBeDefined();
    expect(f.fetcher).toHaveBeenCalledTimes(0);
  },
);
it.each([
  "revoked",
  "quarantined",
  "floorVersion",
  "floorDigest",
  "sourceDeleted",
  "reportRetired",
])(
  "original %s cannot be reopened by new signed amendment roots",
  async (fault) => {
    const f = await amendmentReviewFixture();
    if (fault === "revoked")
      await db.query(
        "UPDATE pcl_handover_source_controls SET revoked=true WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "quarantined")
      await db.query(
        "UPDATE pcl_handover_source_controls SET quarantined=true WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "floorVersion")
      await db.query(
        "UPDATE pcl_handover_source_controls SET version=version+1 WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "floorDigest")
      await db.query(
        "UPDATE pcl_handover_source_controls SET content_hash=repeat('a',64) WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "sourceDeleted")
      await db.query(
        "DELETE FROM pcl_handover_business_sources WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "reportRetired")
      await db.query(
        "UPDATE pcl_objects SET superseded=true WHERE owner_id=$1 AND id=ANY($2::text[])",
        [owner.ownerId, [f.future.objectId, f.evidence.objectId]],
      );
    await expect(f.service().review(owner, f.request)).rejects.toBeDefined();
    expect(f.fetcher).toHaveBeenCalledTimes(0);
  },
);
it.each([
  "role",
  "publicKey",
  "lifecycleRevoked",
  "secondVersion",
  "shrunkWindow",
  "secondStale",
  "expiredTotal",
])(
  "full amendment two-round review rejects %s without installing any new terms",
  async (fault) => {
    const f = await amendmentReviewFixture(),
      before = await supportUnchangedRows();
    f.change((e, n) => {
      const d = e.payload.data as Record<string, unknown>;
      if (fault === "role" && n === 1) {
        const a = d.bindings as { principalId: string }[];
        a[0].principalId = "not authorized";
      }
      if (fault === "publicKey" && n === 1)
        d.publicKey = generateKeyPairSync("ed25519")
          .publicKey.export({ type: "spki", format: "pem" })
          .toString();
      if (fault === "lifecycleRevoked" && n === 2) d.revoked = true;
      if (fault === "secondVersion" && n === 3) d.revision = 2;
      if (fault === "shrunkWindow" && n === 3) {
        e.payload.expiresAt = f.p.iso(500);
        d.validUntil = e.payload.expiresAt;
      }
      if (fault === "secondStale" && n === 3) {
        e.payload.issuedAt = f.p.iso(-1);
        d.checkedAt = e.payload.issuedAt;
      }
      if (fault === "expiredTotal" && n === 4)
        f.p.setNow(f.p.now().getTime() + 10000);
    });
    await expect(f.service().review(owner, f.request)).rejects.toBeDefined();
    expect(f.fetcher.mock.calls.length).toBeGreaterThan(0);
    expect(await supportUnchangedRows()).toEqual(before);
  },
);
it.each([
  "cancel",
  "session",
  "epoch",
  "context",
  "raw",
  "oldControl",
  "newControl",
  "member",
  "history",
  "capture",
])(
  "full amendment final %s fault rejects after all four roots and rolls back final transaction mutations",
  async (fault) => {
    const f = await amendmentReviewFixture(),
      c = new AbortController(),
      before = await supportUnchangedRows();
    let final = false,
      fired = false;
    const finalTables = [
      "pcl_owner_routes",
      "pcl_context_reads",
      "pcl_captures",
      "pcl_handover_source_controls",
    ];
    const rows = async (tx: Database) =>
      Promise.all(
        finalTables.map(
          async (table) =>
            (await tx.query(`SELECT * FROM ${table} ORDER BY 1,2,3`)).rows,
        ),
      );
    let finalBefore: unknown;
    const original = HttpAcceptanceAmendmentProvider.prototype.lifecycle;
    vi.spyOn(
      HttpAcceptanceAmendmentProvider.prototype,
      "lifecycle",
    ).mockImplementation(async function (
      this: HttpAcceptanceAmendmentProvider,
      ...args
    ) {
      const r = await original.apply(this, args);
      if (f.fetcher.mock.calls.length === 4) final = true;
      return r;
    });
    const s = f.service(async (tx) => {
      if (!final || fired) return;
      fired = true;
      finalBefore = await rows(tx);
      if (fault === "cancel") c.abort();
      if (fault === "session")
        throw new DomainError(
          401,
          "Synthetic session expired",
          "unauthenticated",
        );
      if (fault === "epoch")
        await tx.query(
          "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
          [owner.ownerId],
        );
      if (fault === "context")
        await tx.query(
          "UPDATE pcl_context_reads SET expires_at=$1 WHERE id=$2",
          [f.p.iso(-1), f.request.input.context.contextId],
        );
      if (fault === "raw")
        await tx.query(
          "UPDATE pcl_handover_business_sources SET issuer_id='wrong' WHERE owner_id=$1",
          [owner.ownerId],
        );
      if (fault === "oldControl")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET revoked=true WHERE owner_id=$1 AND snapshot->>'policyVersion' NOT LIKE 'acceptance-amendment-%'",
          [owner.ownerId],
        );
      if (fault === "newControl")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET version=version+1 WHERE owner_id=$1 AND snapshot->>'policyVersion' LIKE 'acceptance-amendment-%'",
          [owner.ownerId],
        );
      if (fault === "member")
        await tx.query(
          "UPDATE pcl_objects SET revision=revision+1 WHERE owner_id=$1 AND id=$2",
          [owner.ownerId, f.request.input.member.objectId],
        );
      if (fault === "history")
        await tx.query(
          "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,value}',to_jsonb('wrong'::text)) WHERE owner_id=$1 AND object_id=$2",
          [owner.ownerId, f.future.objectId],
        );
      if (fault === "capture")
        await tx.query(
          "UPDATE pcl_captures SET data=jsonb_set(data,'{text}',to_jsonb('wrong raw'::text)) WHERE owner_id=$1",
          [owner.ownerId],
        );
    });
    await expect(s.review(owner, f.request, c.signal)).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(await supportUnchangedRows()).toEqual(before);
    expect(await rows(db)).toEqual(finalBefore);
  },
);

it("complete amendment review is bounded by original signed receipt expiry without extending its window", async () => {
  const f = await amendmentReviewFixture(5000);
  const r = await f.service().review(owner, f.request);
  expect(r.validUntil).toBe(f.p.payload.expiresAt);
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});
it("complete amendment accepts fresh same-content second observations while retaining first-round deadline", async () => {
  const f = await amendmentReviewFixture(),
    started = f.p.now().getTime();
  f.change((_e, n) => {
    if (n === 2) f.p.setNow(started + 100);
  });
  const r = await f.service().review(owner, f.request);
  expect(r.validUntil).toBe(new Date(started + 10000).toISOString());
  expect(r.rounds[1].authority.control.checkedAt).not.toBe(
    r.rounds[0].authority.control.checkedAt,
  );
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});

it.each(["cancel", "deadline"])(
  "full amendment rejects %s during the last route read after final proofs",
  async (fault) => {
    const f = await amendmentReviewFixture(),
      c = new AbortController();
    const original = ownerRouting.requireOwnerRoute;
    let fired = false;
    let prepared = 0;
    const prepare = amendmentMaterial.prepareAcceptanceAmendmentMaterial;
    vi.spyOn(
      amendmentMaterial,
      "prepareAcceptanceAmendmentMaterial",
    ).mockImplementation((...args) => {
      const result = prepare(...args);
      if (f.fetcher.mock.calls.length === 4) prepared++;
      return result;
    });
    vi.spyOn(ownerRouting, "requireOwnerRoute").mockImplementation(
      async (...args) => {
        const r = await original(...args);
        if (!fired && prepared === 2 && args[4] === "default") {
          fired = true;
          if (fault === "cancel") c.abort();
          else f.p.setNow(f.p.now().getTime() + 10000);
        }
        return r;
      },
    );
    await expect(
      f.service().review(owner, f.request, c.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
  },
);

async function amendmentRecordFixture(
  configure?: (f: Awaited<ReturnType<typeof amendmentReviewFixture>>) => void,
) {
  const f = await amendmentReviewFixture();
  configure?.(f);
  const startedAt = f.p.iso();
  const review = await f.service().review(owner, f.request);
  const context = f.context;
  const data: AcceptanceAmendmentRecord = {
    policyVersion: "acceptance-amendment-source-1",
    qualification: "snapshot_description_only",
    originalBase64: review.material.originalBase64,
    originalDigest: review.material.originalDigest,
    payloadDigest: review.material.payloadDigest,
    connection: {
      connectionId: f.connection.connectionId,
      issuerId: f.connection.issuerId,
      baseUrl: f.connection.baseUrl,
      controlPublicKey: f.connection.controlPublicKey,
    },
    rounds: review.rounds.map((r) => ({
      authority: r.authority.originalBase64,
      lifecycle: r.lifecycle.originalBase64,
    })),
    startedAt,
    verifiedAt: f.p.iso(),
    validUntil: review.validUntil,
    historicalContext: {
      scope: context.scope,
      queryComplete: true,
      selectedRefs: context.selectedRefs,
      asOf: context.asOf,
      expiresAt: context.expiresAt,
    },
  };
  return { f, data };
}
it("amendment record retains complete raw material and four signed roots as historical integrity only without persistence", async () => {
  const { f, data } = await amendmentRecordFixture();
  const before = await supportUnchangedRows(),
    r = validateAcceptanceAmendmentRecord(data, f.bindingInput);
  expect(r).toMatchObject({
    purpose: "historical_amendment_record_integrity_only",
    permission: "none",
    canApply: false,
    sourceAuthentication: "not_checked",
    currentDependencies: "not_checked",
    qualificationRegistered: false,
    materialStored: false,
    restoreTrust: "pending",
  });
  expect(r.data).toEqual(data);
  f.p.setNow(f.p.now().getTime() + 86400000);
  expect(validateAcceptanceAmendmentRecord(data, f.bindingInput).data).toEqual(
    data,
  );
  expect(await supportUnchangedRows()).toEqual(before);
});
it.each([
  "raw",
  "base64",
  "digest",
  "payloadDigest",
  "root",
  "challenge",
  "plane",
  "rootKey",
  "http",
  "credential",
  "preview",
  "permission",
  "context",
  "readToken",
  "expired",
  "extended",
  "shortened",
  "started",
  "binding",
  "oversize",
  "depth",
])(
  "amendment record rejects %s corruption instead of storing or granting trust",
  async (fault) => {
    const { f, data } = await amendmentRecordFixture(),
      value = structuredClone(data);
    const binding = structuredClone(f.bindingInput);
    if (fault === "raw")
      value.originalBase64 = Buffer.from(
        f.signed({ ...f.payload, amendmentId: "other" }),
      ).toString("base64");
    if (fault === "base64") value.originalBase64 += "\n";
    if (fault === "digest") value.originalDigest = "a".repeat(64);
    if (fault === "payloadDigest") value.payloadDigest = "a".repeat(64);
    if (fault === "root")
      value.rounds[1].authority = value.rounds[1].authority.slice(1);
    if (fault === "challenge")
      value.rounds[1] = structuredClone(value.rounds[0]);
    if (fault === "plane")
      value.rounds[1].authority = value.rounds[1].lifecycle;
    if (fault === "rootKey")
      value.connection.controlPublicKey = generateKeyPairSync("ed25519")
        .publicKey.export({ type: "spki", format: "pem" })
        .toString();
    if (fault === "http")
      value.connection.baseUrl = "http://synthetic.example.test/";
    if (fault === "credential")
      Object.assign(value.connection, {
        tokenEnv: "PCL_AMENDMENT_TOKEN_SECRET",
      });
    if (fault === "preview") Object.assign(value, { preview: "not-permit" });
    if (fault === "permission") Object.assign(value, { permission: "write" });
    if (fault === "context") value.historicalContext.selectedRefs = [];
    if (fault === "readToken")
      Object.assign(value.historicalContext, {
        freshnessToken: "must-not-export",
      });
    if (fault === "expired") value.verifiedAt = value.validUntil;
    if (fault === "extended") value.validUntil = f.p.iso(10001);
    if (fault === "shortened") value.validUntil = f.p.iso(9999);
    if (fault === "started") value.startedAt = f.p.iso(1);
    if (fault === "binding")
      binding.original.comparison.sourceId = "bizsource_wrong";
    if (fault === "oversize")
      Object.assign(value, { extra: "x".repeat(1048576) });
    if (fault === "depth") {
      let d: unknown = {};
      for (let i = 0; i < 35; i++) d = { d };
      Object.assign(value, { extra: d });
    }
    expect(() => validateAcceptanceAmendmentRecord(value, binding)).toThrow(
      expect.objectContaining({ code: "acceptance_amendment_record_invalid" }),
    );
  },
);
it("amendment material history key excludes replacement issuer, dataset, material, party and key while preserving stable effect scope and successor", async () => {
  const { f } = await amendmentRecordFixture(),
    key = acceptanceAmendmentHistoryKey(f.payload);
  const next = structuredClone(f.payload);
  next.issuerId = "other-issuer";
  next.datasetId = "other-dataset";
  next.amendmentId = "other-amendment";
  next.keyId = "other-key";
  next.parties[0].principalId = "other-person";
  next.proposedBusiness = { different: "replacement" };
  expect(acceptanceAmendmentHistoryKey(next)).toBe(key);
  next.scope = "personal";
  expect(acceptanceAmendmentHistoryKey(next)).not.toBe(key);
  next.scope = f.payload.scope;
  next.future.objectId = "other-effect";
  next.successor.objectId = "other-effect";
  expect(acceptanceAmendmentHistoryKey(next)).not.toBe(key);
  next.future.revision = 2;
  next.successor.revision = 3;
  expect(() => acceptanceAmendmentHistoryKey(next)).toThrow();
});

const amendmentStoreCommand = (
  f: Awaited<ReturnType<typeof amendmentReviewFixture>>,
) => ({
  ...f.request,
  effect: "store_same_holder_terms_amendment" as const,
  idempotencyKey: randomUUID(),
});
it("amendment full store atomically preserves raw material, exact history and pending ZIP without Memory effect", async () => {
  const f = await amendmentReviewFixture(),
    s = f.service(),
    command = amendmentStoreCommand(f),
    before = await supportUnchangedRows();
  const stored = await s.store(owner, command);
  expect(stored.status).toBe("stored");
  expect(f.fetcher).toHaveBeenCalledTimes(4);
  const raw = await s.get(owner, stored.sourceId!);
  expect(raw.data.originalBase64).toBe(command.originalBase64);
  expect(raw.currentTrust).toBe("pending");
  expect(await supportUnchangedRows()).toEqual(before);
  const calls = f.fetcher.mock.calls.length;
  expect((await s.store(owner, command)).status).toBe("history_found");
  expect((await s.history(owner, command)).status).toBe("history_found");
  expect(f.fetcher.mock.calls.length).toBe(calls);
  const port = new PortabilityService(db, { now: f.p.now });
  const bundle = await port.export(owner);
  const parsed = parseBundle(bundle, limits);
  expect(parsed.manifest.schema_version).toBe(32);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  const zip = encodePortableZip(bundle);
  expect(zip.byteLength).toBeGreaterThan(0);
  expect((await port.restore(owner, decodePortableZip(zip))).status).toBe(
    "lifecycle_pending",
  );
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_history")).rows,
  ).toHaveLength(1);
});

it("amendment store history is exact, never retries another command and survives expiry or deletion without root renewal", async () => {
  const f = await amendmentReviewFixture(),
    s = f.service(),
    c = amendmentStoreCommand(f);
  expect(await s.history(owner, c)).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
  const r = await s.store(owner, c),
    calls = f.fetcher.mock.calls.length;
  await expect(
    s.store(owner, { ...c, idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: "acceptance_amendment_already_recorded" });
  await expect(
    s.store(owner, {
      ...c,
      originalBase64: Buffer.from(
        f.signed({ ...f.payload, amendmentId: "changed" }),
      ).toString("base64"),
    }),
  ).rejects.toMatchObject({ code: "acceptance_amendment_command_conflict" });
  expect(f.fetcher.mock.calls.length).toBe(calls);
  await s.delete(owner, r.sourceId!, 1);
  await expect(s.get(owner, r.sourceId!)).rejects.toMatchObject({
    status: 404,
  });
  expect((await s.history(owner, c)).status).toBe("deleted");
  f.p.setNow(f.p.now().getTime() + 86400000);
  expect((await s.store(owner, c)).status).toBe("deleted");
  expect(f.fetcher.mock.calls.length).toBe(calls);
  expect(
    (await db.query("SELECT status FROM pcl_acceptance_amendment_history"))
      .rows,
  ).toEqual([{ status: "deleted" }]);
});
it("amendment four concurrent identical stores yield one raw row and one minimal history", async () => {
  const f = await amendmentReviewFixture(),
    c = amendmentStoreCommand(f);
  const r = await Promise.allSettled(
    Array.from({ length: 4 }, () => f.service().store(owner, c)),
  );
  expect(
    r.filter((x) => x.status === "fulfilled").length,
  ).toBeGreaterThanOrEqual(1);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
  ).toHaveLength(1);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_history")).rows,
  ).toHaveLength(1);
  expect((await f.service().store(owner, c)).status).toBe("history_found");
});
it.each([
  "cancel",
  "session",
  "deadline",
  "epoch",
  "dataset",
  "context",
  "original",
  "oldControl",
  "newControl",
  "newRaw",
  "extraRaw",
  "newHistory",
])(
  "amendment store rolls back entire raw and history on post-insert %s failure",
  async (fault) => {
    const f = await amendmentReviewFixture(),
      c = amendmentStoreCommand(f),
      abort = new AbortController(),
      before = await supportUnchangedRows();
    let fired = false;
    const s = f.service(async (tx) => {
      if (
        fired ||
        !(await tx.query("SELECT 1 FROM pcl_acceptance_amendment_sources")).rows
          .length
      )
        return;
      fired = true;
      if (fault === "cancel") abort.abort();
      if (fault === "session")
        throw new DomainError(
          401,
          "Synthetic expired session",
          "unauthenticated",
        );
      if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
      if (fault === "epoch")
        await tx.query(
          "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1 WHERE owner_id=$1",
          [owner.ownerId],
        );
      if (fault === "dataset") {
        await tx.query(
          "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'changed')",
          [owner.ownerId],
        );
        await tx.query(
          "UPDATE pcl_owner_routes SET active_dataset_id='changed' WHERE owner_id=$1",
          [owner.ownerId],
        );
      }
      if (fault === "context")
        await tx.query(
          "UPDATE pcl_context_reads SET expires_at=$1 WHERE id=$2",
          [f.p.iso(-1), c.input.context.contextId],
        );
      if (fault === "original")
        await tx.query(
          "UPDATE pcl_handover_business_sources SET issuer_id='wrong' WHERE owner_id=$1",
          [owner.ownerId],
        );
      if (fault === "oldControl")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET revoked=true WHERE owner_id=$1 AND snapshot->>'policyVersion' NOT LIKE 'acceptance-amendment-%'",
          [owner.ownerId],
        );
      if (fault === "newControl")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET version=version+1 WHERE owner_id=$1 AND snapshot->>'policyVersion' LIKE 'acceptance-amendment-%'",
          [owner.ownerId],
        );
      if (fault === "newRaw")
        await tx.query(
          "UPDATE pcl_acceptance_amendment_sources SET parent_source_id='changed'",
        );
      if (fault === "extraRaw")
        await tx.query(
          "INSERT INTO pcl_acceptance_amendment_sources SELECT owner_id,dataset_id,$1,scope,issuer_id,$2,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources",
          [`amsource_${randomUUID()}`, "changed"],
        );
      if (fault === "newHistory")
        await tx.query(
          "UPDATE pcl_acceptance_amendment_history SET original_digest=$1",
          ["a".repeat(64)],
        );
    });
    await expect(s.store(owner, c, abort.signal)).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_history")).rows,
    ).toHaveLength(0);
    expect(await supportUnchangedRows()).toEqual(before);
  },
);
it.each(["explicit", "parent", "capture"])(
  "amendment %s deletion removes embedded raw and invalidates old packages and isolated copies",
  async (kind) => {
    const f = await amendmentReviewFixture(),
      s = f.service(),
      command = amendmentStoreCommand(f),
      r = await s.store(owner, command),
      port = new PortabilityService(db, { now: f.p.now });
    const bundle = await port.export(owner),
      restored = await port.restore(
        owner,
        decodePortableZip(encodePortableZip(bundle)),
      );
    expect(restored.status).toBe("lifecycle_pending");
    if (kind === "explicit") await s.delete(owner, r.sourceId!, 1);
    if (kind === "parent") await f.s.delete(owner, f.sourceId, 1);
    if (kind === "capture")
      await new MemoryService(db).deleteCapture(
        owner,
        f.p.f.capture.entityId,
        randomUUID(),
      );
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect((await s.history(owner, command)).status).toBe("deleted");
    expect(
      (await db.query("SELECT status FROM pcl_export_receipts")).rows.every(
        (x) => x.status === "revoked",
      ),
    ).toBe(true);
    expect(
      (await db.query("SELECT status FROM pcl_restore_runs")).rows.every(
        (x) => x.status === "rejected",
      ),
    ).toBe(true);
    await expect(port.restore(owner, bundle)).rejects.toBeDefined();
    const after = await port.export(owner),
      parsedAfter = parseBundle(after, limits);
    expect(parsedAfter.manifest.schema_version).toBe(32);
    validateClosure(
      parsedAfter.records,
      parsedAfter.files,
      parsedAfter.manifest,
    );
    expect(
      (await port.restore(owner, decodePortableZip(encodePortableZip(after))))
        .status,
    ).toBe("lifecycle_pending");
  },
);
it("amendment raw closure rejects rewritten package rows even after file hashes are recomputed", async () => {
  const f = await amendmentReviewFixture(),
    s = f.service(),
    r = await s.store(owner, amendmentStoreCommand(f)),
    port = new PortabilityService(db, { now: f.p.now }),
    bundle = await port.export(owner);
  for (const fault of ["history", "parent", "refs", "original", "legacy"]) {
    const altered = mutate(bundle, (m, rows) => {
      const row = rows.find(
        (x) => x.type === "pcl_acceptance_amendment_sources",
      )!;
      if (fault === "history") row.data.history_key = "a".repeat(64);
      if (fault === "parent") row.data.parent_source_id = "bizsource_wrong";
      if (fault === "refs") row.data.history_refs = [];
      if (fault === "original") {
        const v = rows.find(
          (x) =>
            x.type === "pcl_object_versions" &&
            x.data.object_id === f.future.objectId,
        )!;
        ((v.data.snapshot as MemoryRecord).payload as { value: string }).value =
          "rewritten";
      }
      if (fault === "legacy") m.schema_version = 31;
    });
    expect(() => {
      const p = parseBundle(altered, limits);
      validateClosure(p.records, p.files, p.manifest);
    }).toThrow();
  }
  await s.delete(owner, r.sourceId!, 1);
  const renamed = mutate(bundle, (_m, rows) => {
    rows.find((x) => x.type === "pcl_acceptance_amendment_sources")!.data.id =
      `amsource_${randomUUID()}`;
  });
  await expect(port.restore(owner, renamed)).rejects.toMatchObject({
    code: "portable_current_restriction",
  });
});
it("amendment historical raw survives unrelated new Memory while not making any new obligation", async () => {
  const f = await amendmentReviewFixture(),
    s = f.service(),
    r = await s.store(owner, amendmentStoreCommand(f));
  await new MemoryService(db).ingestCapture(owner, {
    scope: "personal",
    streamId: randomUUID(),
    sequence: 0,
    text: "【合成】无关来源",
    speaker: "user",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  expect((await s.get(owner, r.sourceId!)).status).toBe("historical_material");
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});

it("amendment owner HTTP enforces session, strict command, dedicated body budget, epoch and historical-only read/delete", async () => {
  const f = await amendmentReviewFixture(),
    command = amendmentStoreCommand(f);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.fetcher);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const send = (
      suffix: string,
      body?: unknown,
      method = "POST",
      auth = true,
    ) => {
      const path = `/v2/workspace/business-sources/${suffix}`;
      return handleApi(
        new Request(`https://synthetic-native.example.test/api${path}`, {
          method,
          headers: {
            "content-type": "application/json",
            origin: "https://synthetic-native.example.test",
            ...(auth ? { cookie } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        path,
        db,
      );
    };
    expect(
      (await send("store-acceptance-amendment", command, "POST", false)).status,
    ).toBe(401);
    expect(
      (
        await send("store-acceptance-amendment", {
          ...command,
          preview: "not-permit",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send("store-acceptance-amendment", {
          ...command,
          originalBase64: "x".repeat(400000),
        })
      ).status,
    ).toBe(413);
    expect(
      (
        await send("store-acceptance-amendment", {
          ...command,
          input: { ...command.input, writeEpoch: 2 },
        })
      ).status,
    ).toBe(409);
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(
      await (await send("acceptance-amendment-history", command)).json(),
    ).toMatchObject({
      status: "history_not_found",
      requestStillMayBeInFlight: true,
    });
    const response = await send("store-acceptance-amendment", command);
    expect(response.status).toBe(200);
    const r = await response.json();
    expect(r).toMatchObject({
      status: "stored",
      materialStored: true,
      permission: "none",
      currentTrust: "pending",
    });
    expect(
      (await send(`acceptance-amendments/${r.sourceId}`, undefined, "GET"))
        .status,
    ).toBe(200);
    expect(
      (
        await send(
          `acceptance-amendments/${r.sourceId}`,
          { writeEpoch: 1 },
          "DELETE",
        )
      ).status,
    ).toBe(200);
    expect(
      await (await send("acceptance-amendment-history", command)).json(),
    ).toMatchObject({ status: "deleted" });
    expect(f.fetcher).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
it("amendment owner HTTP rejects actual session expiry after raw insertion and rolls back raw, history and session mutation", async () => {
  const f = await amendmentReviewFixture(),
    command = amendmentStoreCommand(f),
    before = await supportUnchangedRows();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.fetcher);
  let fired = false,
    boundary: Record<string, unknown> | undefined;
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    const wrap = (target: Database): Database =>
      new Proxy(target, {
        get(t, k) {
          if (k === "transaction")
            return async (fn: (tx: Database) => Promise<unknown>) =>
              t.transaction((tx) => fn(wrap(tx)));
          if (k === "query")
            return async (...args: Parameters<Database["query"]>) => {
              const r = await t.query(...args);
              if (
                !fired &&
                String(args[0]).startsWith(
                  "INSERT INTO pcl_acceptance_amendment_sources",
                )
              ) {
                fired = true;
                vi.setSystemTime(new Date(f.p.now().getTime() + 1000));
                await t.query(
                  "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 millisecond' WHERE user_id=$1",
                  [owner.ownerId],
                );
                boundary = (
                  await t.query(
                    "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
                    [owner.ownerId],
                  )
                ).rows[0];
              }
              return r;
            };
          const v = Reflect.get(t, k);
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
    const path = "/v2/workspace/business-sources/store-acceptance-amendment";
    const r = await handleApi(
      new Request(`https://synthetic-native.example.test/api${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://synthetic-native.example.test",
          cookie,
        },
        body: JSON.stringify(command),
      }),
      path,
      wrap(db),
    );
    expect(fired).toBe(true);
    expect(boundary).toMatchObject({
      transaction_valid: true,
      actually_valid: false,
    });
    expect(r.status).toBe(401);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_history")).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
    expect(await supportUnchangedRows()).toEqual(before);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
it.each(["cancel", "deadline"])(
  "amendment store final route %s after full write fences rolls back both inserted rows",
  async (fault) => {
    const f = await amendmentReviewFixture(),
      c = amendmentStoreCommand(f),
      abort = new AbortController();
    let fired = false;
    const route = ownerRouting.requireOwnerRoute;
    vi.spyOn(ownerRouting, "requireOwnerRoute").mockImplementation(
      async (...args) => {
        const r = await route(...args);
        if (
          !fired &&
          args[4] === "default" &&
          (
            await args[0].query(
              "SELECT 1 FROM pcl_acceptance_amendment_sources",
            )
          ).rows.length
        ) {
          fired = true;
          if (fault === "cancel") abort.abort();
          else f.p.setNow(f.p.now().getTime() + 10000);
        }
        return r;
      },
    );
    await expect(
      f.service().store(owner, c, abort.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_history")).rows,
    ).toHaveLength(0);
  },
);
it("amendment minimal history capacity is owner-wide and never trimmed to accept new material", async () => {
  const f = await amendmentReviewFixture();
  await db.query(
    "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) SELECT $1,'history-'||n,'command-'||n,'old','personal','other','other','default','old','deleted' FROM generate_series(1,128) n",
    [owner.ownerId],
  );
  await expect(
    f.service().store(owner, amendmentStoreCommand(f)),
  ).rejects.toMatchObject({ code: "acceptance_amendment_limit" });
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_history")).rows,
  ).toHaveLength(128);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
  ).toHaveLength(0);
});
it("amendment stored body and deletion are isolated from another owner", async () => {
  const f = await amendmentReviewFixture(),
    s = f.service(),
    r = await s.store(owner, amendmentStoreCommand(f)),
    id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic other',now())",
    [id, id + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  const other = { ...owner, ownerId: id };
  await expect(s.get(other, r.sourceId!)).rejects.toMatchObject({
    status: 404,
  });
  await expect(s.delete(other, r.sourceId!, 1)).rejects.toMatchObject({
    status: 404,
  });
  expect((await s.get(owner, r.sourceId!)).data.originalBase64).toBe(
    f.request.originalBase64,
  );
});

it("amendment deletion final fence rejects a retagged copy reinserted during session recheck", async () => {
  const f = await amendmentReviewFixture(),
    c = amendmentStoreCommand(f),
    stored = await f.service().store(owner, c),
    row = (await db.query("SELECT * FROM pcl_acceptance_amendment_sources"))
      .rows[0];
  let fired = false;
  const s = f.service(async (tx) => {
    if (
      fired ||
      (await tx.query("SELECT 1 FROM pcl_acceptance_amendment_sources")).rows
        .length
    )
      return;
    fired = true;
    await tx.query(
      "INSERT INTO pcl_acceptance_amendment_sources SELECT (jsonb_populate_record(NULL::pcl_acceptance_amendment_sources,$1::jsonb)).*",
      [
        JSON.stringify({
          ...row,
          id: `amsource_${randomUUID()}`,
          history_key: "changed",
        }),
      ],
    );
  });
  await expect(s.delete(owner, stored.sourceId!, 1)).rejects.toMatchObject({
    code: "acceptance_amendment_delete_changed",
  });
  expect(fired).toBe(true);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
  ).toEqual([row]);
  expect((await f.service().history(owner, c)).status).toBe("history_found");
});

const effectSourceId = () => `amsource_${randomUUID()}`;
it("amendment effect construction preserves the original acceptance and sole obligation ID without writing or authenticating current trust", async () => {
  const { f, data } = await amendmentRecordFixture(),
    before = await supportUnchangedRows(),
    original = structuredClone(f.bindingInput),
    raw = structuredClone(data),
    sourceId = effectSourceId(),
    eventId = `mem_${randomUUID()}`,
    r = describeAcceptanceAmendmentEffect(
      sourceId,
      eventId,
      data,
      f.bindingInput,
    );
  expect(r).toMatchObject({
    purpose: "acceptance_amendment_effect_description_only",
    permission: "none",
    canApply: false,
    currentDependencies: "not_checked",
    sourceAuthentication: "not_checked",
    effectWriteImplemented: false,
    qualificationRegistered: false,
    currentTermsInstalled: false,
  });
  expect(r.effects.successor).toMatchObject({
    objectId: f.future.objectId,
    revision: 2,
    sourceEvidence: [],
    payload: {
      status: "open",
      acceptance:
        f.bindingInput.original.comparison.future.payload.kind === "future_item"
          ? f.bindingInput.original.comparison.future.payload.acceptance
          : undefined,
      amendment: {
        prior: f.future,
        evidence: { objectId: eventId, revision: 1 },
        sourceId,
        independentBusinessFactVerification: false,
      },
    },
  });
  expect(r.effects.event).toMatchObject({
    objectId: eventId,
    revision: 1,
    payload: {
      kind: "event",
      text: amendmentEventText,
      attribution: "other",
      occurredAt: f.payload.effectiveAt,
    },
  });
  const source = r.effects.event.sourceEvidence[0];
  expect(amendmentEffectSourceSchema.parse(source)).toEqual(source);
  expect(source.historicalRefs).toHaveLength(7);
  expect(source.query.parties.map((p) => p.role).sort()).toEqual([
    "authorize_terms_change",
    "obligation_holder_consent",
  ]);
  expect(source.observedAt).toBe(data.verifiedAt);
  expect(source.validUntil).toBe(data.validUntil);
  expect(source.historyKey).toBe(acceptanceAmendmentHistoryKey(f.payload));
  for (const desc of [r.effects.event, r.effects.successor]) {
    expect(desc.derivedFrom.some((d) => d.objectId === f.future.objectId)).toBe(
      false,
    );
    expect(
      desc.derivedFrom.some(
        (d) => d.objectId === f.bindingInput.original.comparison.event.id,
      ),
    ).toBe(false);
    expect(desc).not.toHaveProperty("dependenciesValid");
    expect(desc).not.toHaveProperty("commitSequence");
  }
  expect(
    compareAcceptanceAmendmentEffect(
      r.effects,
      sourceId,
      eventId,
      data,
      f.bindingInput,
    ).matches,
  ).toBe(true);
  expect(f.bindingInput).toEqual(original);
  expect(data).toEqual(raw);
  expect(await supportUnchangedRows()).toEqual(before);
  expect(f.fetcher).toHaveBeenCalledTimes(4);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
  ).toEqual([]);
});
it.each(["dueAt", "deliverable", "completionCriterion", "all_three"])(
  "amendment effect constructs only the exact %s changes and keeps historical dates and responsibility intact",
  async (kind) => {
    const { f, data } = await amendmentRecordFixture((f) => {
      const future = f.bindingInput.original.comparison.future;
      if (future.payload.kind !== "future_item") throw Error("fixture");
      const p = future.payload;
      const changes: AcceptanceCorrectionReview["changes"] = [];
      if (kind === "dueAt" || kind === "all_three")
        changes.push({
          field: "dueAt",
          expected: p.dueAt,
          proposed: f.p.iso(200000000),
        });
      if (kind === "deliverable" || kind === "all_three")
        changes.push({
          field: "deliverable",
          expected: p.terms!.deliverable,
          proposed: "【合成】修订后交付物",
        });
      if (kind === "completionCriterion" || kind === "all_three")
        changes.push({
          field: "completionCriterion",
          expected: p.terms!.completionCriterion,
          proposed: "【合成】修订后标准",
        });
      f.bindingInput.changes = changes;
      const { requiredParties: _parties, ...binding } =
        buildAcceptanceAmendmentBinding(f.bindingInput, f.p.now());
      void _parties;
      Object.assign(f.payload, binding);
      f.request.originalBase64 = Buffer.from(f.signed()).toString("base64");
    });
    const before = structuredClone(f.bindingInput.original.comparison.future),
      r = describeAcceptanceAmendmentEffect(
        effectSourceId(),
        `mem_${randomUUID()}`,
        data,
        f.bindingInput,
      ),
      proposed = r.effects.successor.payload as Record<string, unknown>;
    expect({
      subject: proposed.subject,
      value: proposed.value,
      dueAt: proposed.dueAt,
      terms: proposed.terms,
    }).toEqual(f.payload.proposedBusiness);
    const terms = proposed.terms as Record<string, unknown>;
    if (before.payload.kind !== "future_item") throw Error("fixture");
    expect(terms.responsible).toEqual(before.payload.terms!.responsible);
    expect(terms.strength).toEqual(before.payload.terms!.strength);
    expect(terms.changeAuthority).toEqual(
      before.payload.terms!.changeAuthority,
    );
    expect(terms.completionEvidence).toEqual(
      before.payload.terms!.completionEvidence,
    );
    expect(terms.time).toEqual(
      kind === "dueAt" || kind === "all_three"
        ? null
        : before.payload.terms!.time,
    );
    expect(f.bindingInput.original.comparison.future).toEqual(before);
  },
);
it.each([
  "event_title",
  "event_text",
  "event_attribution",
  "event_time",
  "event_revision",
  "event_scope",
  "event_origin",
  "successor_id",
  "successor_revision",
  "successor_scope",
  "successor_status",
  "successor_subject",
  "successor_confidence",
  "successor_time",
  "successor_due",
  "successor_responsible",
  "acceptance",
  "amendment_prior",
  "amendment_event",
  "amendment_source",
  "amendment_key",
  "amendment_verification",
  "source_kind",
  "source_id",
  "source_query",
  "source_roles",
  "source_history",
  "source_proof",
  "source_control",
  "source_record",
  "source_window",
  "historical_edge",
  "cycle",
  "new_source",
  "permit",
  "current_flag",
  "sequence",
  "extra",
  "depth",
  "oversize",
])(
  "amendment effect exact comparison rejects %s without promoting descriptions to permission",
  async (fault) => {
    const { f, data } = await amendmentRecordFixture(),
      sourceId = effectSourceId(),
      eventId = `mem_${randomUUID()}`,
      r = describeAcceptanceAmendmentEffect(
        sourceId,
        eventId,
        data,
        f.bindingInput,
      ),
      v = structuredClone(r.effects),
      ep = v.event.payload as Record<string, unknown>,
      fp = v.successor.payload as Record<string, unknown>,
      a = fp.amendment as Record<string, unknown>,
      source = v.event.sourceEvidence[0];
    if (fault === "event_title") ep.title = "本人修改";
    if (fault === "event_text") ep.text = "原义务已解除";
    if (fault === "event_attribution") ep.attribution = "user";
    if (fault === "event_time") ep.occurredAt = f.p.iso(1);
    if (fault === "event_revision") v.event.revision++;
    if (fault === "event_scope") v.event.scope = "personal";
    if (fault === "event_origin") v.event.derivedFrom.pop();
    if (fault === "successor_id") v.successor.objectId = `mem_${randomUUID()}`;
    if (fault === "successor_revision") v.successor.revision = 3;
    if (fault === "successor_scope") v.successor.scope = "personal";
    if (fault === "successor_status") fp.status = "released";
    if (fault === "successor_subject") fp.subject = "another";
    if (fault === "successor_confidence")
      fp.confidence = { band: "high", reasons: ["independent fact verified"] };
    if (fault === "successor_time")
      (fp.terms as Record<string, unknown>).time = {
        expression: "forged old time",
      };
    if (fault === "successor_due") fp.dueAt = f.p.iso(999999999);
    if (fault === "successor_responsible")
      (fp.terms as Record<string, unknown>).responsible = {
        entity: null,
        attribution: "self",
      };
    if (fault === "acceptance") delete fp.acceptance;
    if (fault === "amendment_prior")
      a.prior = { objectId: f.future.objectId, revision: 2 };
    if (fault === "amendment_event") a.evidence = f.future;
    if (fault === "amendment_source") a.sourceId = effectSourceId();
    if (fault === "amendment_key") a.historyKey = "a".repeat(64);
    if (fault === "amendment_verification")
      a.independentBusinessFactVerification = true;
    if (fault === "source_kind")
      Object.assign(source, { kind: "business_source" });
    if (fault === "source_id") source.sourceId = effectSourceId();
    if (fault === "source_query") source.query.datasetId = "replacement";
    if (fault === "source_roles")
      source.query.parties[0].principalId = "replacement";
    if (fault === "source_history") source.historicalRefs[0].revision++;
    if (fault === "source_proof")
      source.roundProofDigests[0].authority = "a".repeat(64);
    if (fault === "source_control") source.controls.lifecycle.version++;
    if (fault === "source_record") source.recordDigest = "a".repeat(64);
    if (fault === "source_window") source.validUntil = f.p.iso(30000);
    if (fault === "historical_edge") v.successor.derivedFrom.push(f.future);
    if (fault === "cycle")
      v.event.derivedFrom.push({ objectId: eventId, revision: 1 });
    if (fault === "new_source")
      v.successor.sourceEvidence.push(structuredClone(source));
    if (fault === "permit")
      Object.assign(v, { permission: "write", canApply: true });
    if (fault === "current_flag")
      Object.assign(v.successor, { dependenciesValid: true });
    if (fault === "sequence") Object.assign(v.event, { commitSequence: 1 });
    if (fault === "extra") Object.assign(a, { released: true });
    if (fault === "depth") {
      let d: unknown = {};
      for (let i = 0; i < 35; i++) d = { d };
      ep.extra = d;
    }
    if (fault === "oversize") ep.extra = "x".repeat(1048576);
    expect(
      compareAcceptanceAmendmentEffect(
        v,
        sourceId,
        eventId,
        data,
        f.bindingInput,
      ),
    ).toMatchObject({
      matches: false,
      permission: "none",
      canApply: false,
      effectWriteImplemented: false,
    });
  },
);
it("amendment effect rejects reused event IDs, wrong historical binding and future effective material", async () => {
  const { f, data } = await amendmentRecordFixture(),
    sourceId = effectSourceId();
  for (const old of [
    f.bindingInput.original.comparison.future,
    f.bindingInput.original.comparison.event,
    f.bindingInput.original.comparison.original,
  ]) {
    expect(() =>
      describeAcceptanceAmendmentEffect(sourceId, old.id, data, f.bindingInput),
    ).toThrow();
  }
  const changed = structuredClone(f.bindingInput);
  if (changed.original.comparison.future.payload.kind !== "future_item")
    throw Error("fixture");
  changed.original.comparison.future.payload.value = "replacement";
  expect(() =>
    describeAcceptanceAmendmentEffect(
      sourceId,
      `mem_${randomUUID()}`,
      data,
      changed,
    ),
  ).toThrow();
  expect(() =>
    describeAcceptanceAmendmentEffect(
      "bizsource_00000000-0000-4000-8000-000000000001",
      `mem_${randomUUID()}`,
      data,
      f.bindingInput,
    ),
  ).toThrow();
  expect(() =>
    describeAcceptanceAmendmentEffect(
      sourceId,
      "name-picked-event",
      data,
      f.bindingInput,
    ),
  ).toThrow();
  const amendment = obligationAmendmentSchema.safeParse({
    policyVersion: "handover-release-1",
  });
  expect(amendment.success).toBe(false);
});
it("amendment effect descriptions remain historical after expiry and ordinary writes stay closed while archive shape is recognized", async () => {
  const { f, data } = await amendmentRecordFixture(),
    sourceId = effectSourceId(),
    eventId = `mem_${randomUUID()}`,
    before = await supportUnchangedRows(),
    r = describeAcceptanceAmendmentEffect(
      sourceId,
      eventId,
      data,
      f.bindingInput,
    );
  f.p.setNow(f.p.now().getTime() + 86400000);
  expect(
    compareAcceptanceAmendmentEffect(
      r.effects,
      sourceId,
      eventId,
      data,
      f.bindingInput,
    ),
  ).toMatchObject({
    matches: true,
    currentDependencies: "not_checked",
    canApply: false,
  });
  const proposed = r.effects.successor;
  expect(
    validPortableMemoryRecord({
      id: proposed.objectId,
      revision: 2,
      scope: proposed.scope,
      payload: proposed.payload,
      sourceRefs: [],
      derivedFrom: proposed.derivedFrom,
      commitSequence: 99,
      dependenciesValid: true,
      superseded: false,
    }),
  ).toBe(true);
  await expect(
    new MemoryService(db, { now: f.p.now }).commitMemory(owner, {
      objectId: proposed.objectId,
      baseRevision: 1,
      scope: proposed.scope,
      payload:
        proposed.payload as import("../src/shared/context-layer").MemoryPayload,
      sourceRefs: [],
      derivedFrom: proposed.derivedFrom,
      idempotencyKey: randomUUID(),
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: "source_evidence_channel_required",
  });
  expect(await supportUnchangedRows()).toEqual(before);
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});
it("amendment effect construction returns independent copies and comparison rejects non-JSON or cyclic descriptions", async () => {
  const { f, data } = await amendmentRecordFixture(),
    sourceId = effectSourceId(),
    eventId = `mem_${randomUUID()}`,
    before = structuredClone(f.bindingInput),
    raw = structuredClone(data),
    r = describeAcceptanceAmendmentEffect(
      sourceId,
      eventId,
      data,
      f.bindingInput,
    );
  r.effects.event.sourceEvidence[0].query.parties[0].principalId = "mutated";
  (r.effects.successor.payload as Record<string, unknown>).value = "mutated";
  expect(f.bindingInput).toEqual(before);
  expect(data).toEqual(raw);
  for (const value of [
    undefined,
    NaN,
    new Date(),
    { event: undefined },
    { d: Infinity },
    { d: () => 1 },
  ])
    expect(
      compareAcceptanceAmendmentEffect(
        value,
        sourceId,
        eventId,
        data,
        f.bindingInput,
      ).matches,
    ).toBe(false);
  const symbolic = describeAcceptanceAmendmentEffect(
    sourceId,
    eventId,
    data,
    f.bindingInput,
  ).effects;
  expect(
    compareAcceptanceAmendmentEffect(
      symbolic,
      sourceId,
      eventId,
      data,
      f.bindingInput,
    ).matches,
  ).toBe(true);
  Object.assign(symbolic, { [Symbol("not-json")]: true });
  expect(
    compareAcceptanceAmendmentEffect(
      symbolic,
      sourceId,
      eventId,
      data,
      f.bindingInput,
    ).matches,
  ).toBe(false);
  const loop: Record<string, unknown> = {};
  loop.loop = loop;
  expect(
    compareAcceptanceAmendmentEffect(
      loop,
      sourceId,
      eventId,
      data,
      f.bindingInput,
    ).matches,
  ).toBe(false);
});

it("amendment effect cannot construct a future-effective declaration as an already reached effect", async () => {
  const { f, data } = await amendmentRecordFixture((f) => {
    f.bindingInput.effectiveAt = f.p.iso(1000);
    f.payload.effectiveAt = f.bindingInput.effectiveAt;
    f.request.originalBase64 = Buffer.from(f.signed()).toString("base64");
  });
  expect(Date.parse(f.payload.effectiveAt)).toBeGreaterThan(
    Date.parse(data.verifiedAt),
  );
  expect(() =>
    describeAcceptanceAmendmentEffect(
      effectSourceId(),
      `mem_${randomUUID()}`,
      data,
      f.bindingInput,
    ),
  ).toThrow(
    expect.objectContaining({ code: "acceptance_amendment_effect_invalid" }),
  );
});
it("amendment effect retains two explicit roles for the same person while deduplicating only exact current dependency refs", async () => {
  const { f, data } = await amendmentRecordFixture((f) => {
    const holder = f.payload.parties.find(
      (p) => p.role === "obligation_holder_consent",
    )!;
    f.bindingInput.authorizer.principalId = holder.principalId;
    f.bindingInput.authorizer.record =
      f.bindingInput.original.comparison.member;
    const { requiredParties, ...binding } = buildAcceptanceAmendmentBinding(
      f.bindingInput,
      f.p.now(),
    );
    Object.assign(f.payload, binding);
    f.payload.parties = requiredParties.map((p) => ({
      ...p,
      consentedAt: f.p.iso(-3),
    }));
    f.request.originalBase64 = Buffer.from(f.signed()).toString("base64");
  });
  const r = describeAcceptanceAmendmentEffect(
      effectSourceId(),
      `mem_${randomUUID()}`,
      data,
      f.bindingInput,
    ),
    roles = r.effects.event.sourceEvidence[0].query.parties,
    holder = f.bindingInput.original.comparison.member;
  expect(roles).toHaveLength(2);
  expect(new Set(roles.map((p) => p.role)).size).toBe(2);
  expect(new Set(roles.map((p) => p.principalId)).size).toBe(1);
  expect(
    r.effects.event.derivedFrom.filter((r) => r.objectId === holder.id),
  ).toEqual([{ objectId: holder.id, revision: holder.revision }]);
});

async function storedAmendmentReviewFixture() {
  const f = await amendmentReviewFixture();
  const saved = await f.service().store(owner, amendmentStoreCommand(f));
  expect(saved.status).toBe("stored");
  f.fetcher.mockClear();
  return {
    ...f,
    storedRequest: {
      input: f.request.input,
      future: f.request.future,
      sourceId: saved.sourceId!,
      effect: "review_stored_same_holder_terms_amendment" as const,
    },
  };
}
async function storedAmendmentRows() {
  return Promise.all(
    [
      "pcl_acceptance_amendment_sources",
      "pcl_acceptance_amendment_history",
    ].map(
      async (table) =>
        (await db.query(`SELECT * FROM ${table} ORDER BY 1,2,3`)).rows,
    ),
  );
}
it("stored amendment consumption review performs four fresh challenges after the stored frame expires without rewriting it or installing effects", async () => {
  const f = await storedAmendmentReviewFixture(),
    before = await storedAmendmentRows(),
    memory = await supportUnchangedRows();
  const old = (await f.service().get(owner, f.storedRequest.sourceId)).data;
  f.p.setNow(Date.parse(old.validUntil) + 1);
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "【合成】已存修订的新当前核验",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error("context missing");
  const request = {
    ...f.storedRequest,
    input: { ...f.storedRequest.input, context: readRef(next.context) },
  };
  const result = await f.service().reviewStored(owner, request);
  expect(result).toMatchObject({
    purpose: "stored_amendment_consumption_review_only",
    permission: "none",
    canApply: false,
    materialStored: false,
    effectWriteImplemented: false,
    qualificationRegistered: false,
    currentTermsInstalled: false,
    sourceId: request.sourceId,
    storedVerifiedAt: old.verifiedAt,
    storedValidUntil: old.validUntil,
    independentBusinessFactVerification: false,
  });
  expect(result.verification.originalBase64).toBe(old.originalBase64);
  expect(result.storedRecordDigest).toBe(
    amendmentMaterial.acceptanceAmendmentDigest(old),
  );
  expect(result.verificationDigest).toBe(
    amendmentMaterial.acceptanceAmendmentDigest(result.verification),
  );
  expect(Date.parse(result.verification.startedAt)).toBe(f.p.now().getTime());
  expect(Date.parse(result.verification.validUntil)).toBeLessThanOrEqual(
    f.p.now().getTime() + 10000,
  );
  const challenges = (data: AcceptanceAmendmentRecord) =>
    data.rounds
      .flatMap((r) => [r.authority, r.lifecycle])
      .map(
        (b) =>
          JSON.parse(Buffer.from(b, "base64").toString()).payload.challenge,
      );
  expect(
    new Set([...challenges(old), ...challenges(result.verification)]).size,
  ).toBe(8);
  expect(f.fetcher).toHaveBeenCalledTimes(4);
  expect(await storedAmendmentRows()).toEqual(before);
  expect(await supportUnchangedRows()).toEqual(memory);
  const again = await f.service().reviewStored(owner, request);
  expect(
    new Set([
      ...challenges(result.verification),
      ...challenges(again.verification),
    ]).size,
  ).toBe(8);
  expect(f.fetcher).toHaveBeenCalledTimes(8);
  expect(await storedAmendmentRows()).toEqual(before);
});
it("stored amendment consumption review rejects raw material, preview, qualifications, keys and untrusted locator substitutions before root requests", async () => {
  const f = await storedAmendmentReviewFixture();
  for (const extra of [
    { originalBase64: f.request.originalBase64 },
    { preview: "old" },
    { qualificationId: "old" },
    { idempotencyKey: "store-key" },
    { verification: {} },
    { effect: "store_same_holder_terms_amendment" },
    { sourceId: "amsource_not-a-uuid" },
  ])
    await expect(
      f
        .service()
        .reviewStored(owner, { ...f.storedRequest, ...extra } as never),
    ).rejects.toBeDefined();
  await expect(
    f.service().reviewStored({ ...owner, clientId: "agent" }, f.storedRequest),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    f.service().reviewStored({ ...owner, grantId: "grant" }, f.storedRequest),
  ).rejects.toMatchObject({ status: 403 });
  await expect(
    new AcceptanceAmendmentReviewService(db, { now: f.p.now }).reviewStored(
      owner,
      f.storedRequest,
    ),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.fetcher).not.toHaveBeenCalled();
});
it.each([
  "missing",
  "deleted",
  "tombstone",
  "sourceScope",
  "issuer",
  "parent",
  "refs",
  "ledgerDigest",
  "ledgerDataset",
  "duplicateLedger",
  "historicalObject",
  "otherOwner",
  "wrongFuture",
  "wrongEpoch",
])(
  "stored amendment consumption review rejects %s in actual stored closure before roots",
  async (fault) => {
    const f = await storedAmendmentReviewFixture();
    let actor = owner,
      request = f.storedRequest;
    if (fault === "missing")
      await db.query(
        "DELETE FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "deleted")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET status='deleted' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "tombstone")
      await db.query(
        "INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) VALUES($1,'default','amendment_source',$2)",
        [owner.ownerId, request.sourceId],
      );
    if (fault === "sourceScope")
      await db.query(
        "UPDATE pcl_acceptance_amendment_sources SET scope='personal' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "issuer")
      await db.query(
        "UPDATE pcl_acceptance_amendment_sources SET issuer_id='different' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "parent")
      await db.query(
        "UPDATE pcl_acceptance_amendment_sources SET parent_source_id='missing' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "refs")
      await db.query(
        "UPDATE pcl_acceptance_amendment_sources SET history_refs='[]'::jsonb WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "ledgerDigest")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET original_digest=$2 WHERE owner_id=$1",
        [owner.ownerId, "0".repeat(64)],
      );
    if (fault === "ledgerDataset")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET dataset_id='other' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "duplicateLedger")
      await db.query(
        "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) SELECT owner_id,$2,$3,command_hash,scope,future_id,source_id,dataset_id,original_digest,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1",
        [owner.ownerId, "a".repeat(64), "b".repeat(64)],
      );
    if (fault === "historicalObject")
      await db.query(
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,value}',to_jsonb('changed'::text)) WHERE owner_id=$1 AND object_id=$2",
        [owner.ownerId, request.future.objectId],
      );
    if (fault === "otherOwner") {
      const id = randomUUID();
      await db.query(
        "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic other',now())",
        [id, id + "@example.test"],
      );
      await db.query(
        "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
        [id],
      );
      actor = { ...owner, ownerId: id };
    }
    if (fault === "wrongFuture")
      request = { ...request, future: { ...request.future, revision: 2 } };
    if (fault === "wrongEpoch")
      request = { ...request, input: { ...request.input, writeEpoch: 2 } };
    await expect(
      f.service().reviewStored(actor, request),
    ).rejects.toBeDefined();
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each([
  "storedRaw",
  "ledger",
  "sourceSet",
  "historySet",
  "session",
  "cancel",
  "deadline",
  "oldControl",
  "newControl",
])(
  "stored amendment consumption review final %s fault rejects and rolls back without changing stored material",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      before = await storedAmendmentRows(),
      memory = await supportUnchangedRows(),
      controller = new AbortController();
    let freshFrame = false,
      fired = false;
    const oldFrame = (await f.service().get(owner, f.storedRequest.sourceId))
      .data;
    const original = amendmentRecord.validateAcceptanceAmendmentRecord;
    vi.spyOn(
      amendmentRecord,
      "validateAcceptanceAmendmentRecord",
    ).mockImplementation((...args) => {
      const r = original(...args);
      if (r.data.rounds[0].authority !== oldFrame.rounds[0].authority)
        freshFrame = true;
      return r;
    });
    const s = f.service(async (tx) => {
      if (!freshFrame || fired) return;
      fired = true;
      if (fault === "storedRaw")
        await tx.query(
          "UPDATE pcl_acceptance_amendment_sources SET data=jsonb_set(data,'{originalBase64}',to_jsonb('changed'::text)) WHERE owner_id=$1",
          [owner.ownerId],
        );
      if (fault === "ledger")
        await tx.query(
          "UPDATE pcl_acceptance_amendment_history SET command_hash=$2 WHERE owner_id=$1",
          [owner.ownerId, "a".repeat(64)],
        );
      if (fault === "sourceSet")
        await tx.query(
          "INSERT INTO pcl_acceptance_amendment_sources(owner_id,dataset_id,id,scope,issuer_id,history_key,parent_source_id,history_refs,data) SELECT owner_id,dataset_id,$2,scope,issuer_id,$3,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
          [owner.ownerId, `amsource_${randomUUID()}`, "a".repeat(64)],
        );
      if (fault === "historySet")
        await tx.query(
          "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) SELECT owner_id,$2,$3,command_hash,scope,future_id,$4,dataset_id,original_digest,status FROM pcl_acceptance_amendment_history WHERE owner_id=$1",
          [
            owner.ownerId,
            "a".repeat(64),
            "b".repeat(64),
            `amsource_${randomUUID()}`,
          ],
        );
      if (fault === "session")
        throw new DomainError(
          401,
          "Synthetic expired session",
          "unauthenticated",
        );
      if (fault === "cancel") controller.abort();
      if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
      if (fault === "oldControl")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET revoked=true WHERE owner_id=$1 AND snapshot->>'policyVersion' NOT LIKE 'acceptance-amendment-%'",
          [owner.ownerId],
        );
      if (fault === "newControl")
        await tx.query(
          "UPDATE pcl_handover_source_controls SET version=version+1 WHERE owner_id=$1 AND snapshot->>'policyVersion' LIKE 'acceptance-amendment-%'",
          [owner.ownerId],
        );
    });
    await expect(
      s.reviewStored(owner, f.storedRequest, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(await storedAmendmentRows()).toEqual(before);
    expect(await supportUnchangedRows()).toEqual(memory);
  },
);
it.each(["cancel", "deadline", "storedRow", "ledger"])(
  "stored amendment consumption review rejects %s during its final route fence",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      before = await storedAmendmentRows(),
      controller = new AbortController();
    let armed = false,
      fired = false;
    const original = ownerRouting.requireOwnerRoute;
    const oldFrame = (await f.service().get(owner, f.storedRequest.sourceId))
      .data;
    const prepare = amendmentRecord.validateAcceptanceAmendmentRecord;
    vi.spyOn(
      amendmentRecord,
      "validateAcceptanceAmendmentRecord",
    ).mockImplementation((...args) => {
      const r = prepare(...args);
      if (r.data.rounds[0].authority !== oldFrame.rounds[0].authority)
        armed = true;
      return r;
    });
    vi.spyOn(ownerRouting, "requireOwnerRoute").mockImplementation(
      async (...args) => {
        const r = await original(...args);
        if (armed && !fired && args[4] === "default") {
          fired = true;
          if (fault === "cancel") controller.abort();
          if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
          if (fault === "storedRow")
            await args[0].query(
              "UPDATE pcl_acceptance_amendment_sources SET issuer_id='changed' WHERE owner_id=$1",
              [owner.ownerId],
            );
          if (fault === "ledger")
            await args[0].query(
              "UPDATE pcl_acceptance_amendment_history SET command_hash=$2 WHERE owner_id=$1",
              [owner.ownerId, "a".repeat(64)],
            );
        }
        return r;
      },
    );
    await expect(
      f.service().reviewStored(owner, f.storedRequest, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(await storedAmendmentRows()).toEqual(before);
  },
);
it("stored amendment consumption review includes the initial stored read in its ten-second window", async () => {
  const f = await storedAmendmentReviewFixture();
  let fired = false;
  const s = f.service(async () => {
    if (fired) return;
    fired = true;
    f.p.setNow(f.p.now().getTime() + 10000);
  });
  await expect(s.reviewStored(owner, f.storedRequest)).rejects.toMatchObject({
    code: "acceptance_amendment_late",
  });
  expect(fired).toBe(true);
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("stored amendment consumption review does not restart the deadline after a slow initial read", async () => {
  const f = await storedAmendmentReviewFixture(),
    started = f.p.now().getTime();
  let fired = false;
  const s = f.service(async () => {
    if (fired) return;
    fired = true;
    f.p.setNow(started + 9000);
  });
  f.change((_e, n) => {
    if (n === 1) f.p.setNow(started + 10001);
  });
  await expect(s.reviewStored(owner, f.storedRequest)).rejects.toMatchObject({
    code: "acceptance_amendment_late",
  });
  expect(fired).toBe(true);
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});
it("stored amendment consumption review refuses future-effective stored material before fresh roots", async () => {
  const f = await amendmentReviewFixture();
  f.payload.effectiveAt = f.p.iso(1000);
  f.request.originalBase64 = Buffer.from(f.signed()).toString("base64");
  const saved = await f.service().store(owner, amendmentStoreCommand(f));
  f.fetcher.mockClear();
  await expect(
    f.service().reviewStored(owner, {
      input: f.request.input,
      future: f.request.future,
      sourceId: saved.sourceId!,
      effect: "review_stored_same_holder_terms_amendment",
    }),
  ).rejects.toMatchObject({ code: "acceptance_amendment_not_effective" });
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("amendment atomic consumption writes one same-ID successor and independent current evidence while old Context exits", async () => {
  const f = await storedAmendmentReviewFixture(),
    old = await new MemoryService(db, { now: f.p.now }).getMemory(
      owner,
      f.future.objectId,
    );
  const command = {
    ...f.storedRequest,
    effect: "consume_same_holder_terms_amendment" as const,
    idempotencyKey: randomUUID(),
  };
  const result = await f.service().consume(owner, command);
  expect(result).toMatchObject({
    status: "consumed",
    effectWriteImplemented: true,
    currentTermsInstalled: true,
    future: { objectId: f.future.objectId, revision: 2 },
  });
  const memory = new MemoryService(db, { now: f.p.now }),
    next = await memory.getMemory(owner, f.future.objectId);
  expect(next.revision).toBe(2);
  expect(next.dependenciesValid).toBe(true);
  expect(next.payload.kind).toBe("future_item");
  if (next.payload.kind !== "future_item" || old.payload.kind !== "future_item")
    throw Error("kind");
  expect(next.payload.terms!.deliverable).toBe(f.payload.changes[0].proposed);
  expect(next.payload.acceptance).toEqual(old.payload.acceptance);
  expect(
    (
      await new ContextService(db, { now: f.p.now }).validate(
        owner,
        f.request.input.context,
      )
    ).status,
  ).toBe("stale");
  const calls = f.fetcher.mock.calls.length;
  expect(calls).toBe(4);
  expect(await f.service().consume(owner, command)).toMatchObject({
    purpose: "history_locator_only",
    status: "history_found",
    currentTermsInstalled: false,
  });
  expect(f.fetcher.mock.calls.length).toBe(calls);
  const port = new PortabilityService(db, { now: f.p.now }),
    bundle = await port.export(owner);
  expect(parseBundle(bundle, limits).manifest.schema_version).toBe(33);
  validateClosure(
    parseBundle(bundle, limits).records,
    parseBundle(bundle, limits).files,
    parseBundle(bundle, limits).manifest,
  );
});

const amendmentConsumeCommand = (
  f: Pick<
    Awaited<ReturnType<typeof storedAmendmentReviewFixture>>,
    "storedRequest"
  >,
) => ({
  ...f.storedRequest,
  effect: "consume_same_holder_terms_amendment" as const,
  idempotencyKey: randomUUID(),
});
async function amendmentAtomicRows() {
  return Promise.all(
    [
      "pcl_objects",
      "pcl_object_versions",
      "pcl_tombstones",
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_heads",
      "pcl_commits",
      "pcl_jobs",
      "pcl_idempotency",
      "pcl_context_reads",
      "pcl_owner_routes",
      "pcl_handover_business_sources",
      "pcl_handover_business_replays",
      "pcl_handover_consumptions",
      "pcl_handover_qualifications",
      "pcl_acceptance_supports",
      "pcl_acceptance_amendment_sources",
      "pcl_acceptance_amendment_history",
      "pcl_acceptance_amendment_effects",
      "pcl_acceptance_amendment_consumptions",
      "pcl_amended_acceptance_supports",
    ].map(
      async (table) =>
        (await db.query(`SELECT * FROM ${table} ORDER BY 1,2,3`)).rows,
    ),
  );
}
it.each([
  "session",
  "cancel",
  "deadline",
  "epoch",
  "context",
  "raw",
  "rawHistory",
  "original",
  "future",
  "event",
  "effect",
  "consumption",
  "floor",
  "control",
])(
  "amendment atomic consumption rolls back every Memory and proof row after post-write %s failure",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f),
      before = await amendmentAtomicRows(),
      controller = new AbortController();
    let fired = false;
    const s = f.service(async (tx) => {
      if (
        fired ||
        !(await tx.query("SELECT 1 FROM pcl_acceptance_amendment_consumptions"))
          .rows.length
      )
        return;
      fired = true;
      if (fault === "session")
        throw new DomainError(401, "合成会话失效", "synthetic_session_invalid");
      if (fault === "cancel") controller.abort();
      if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
      const sql: Record<string, string> = {
        epoch: "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1",
        context: "UPDATE pcl_context_reads SET token_hash='changed'",
        raw: "UPDATE pcl_acceptance_amendment_sources SET issuer_id='changed'",
        rawHistory:
          "UPDATE pcl_acceptance_amendment_history SET command_hash=repeat('a',64)",
        original:
          "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,value}','\"changed\"') WHERE revision=1",
        future:
          "UPDATE pcl_objects SET payload=jsonb_set(payload,'{value}','\"changed\"') WHERE revision=2",
        event:
          "UPDATE pcl_objects SET commit_sequence=commit_sequence+1 WHERE id IN (SELECT id FROM pcl_acceptance_amendment_effects)",
        effect:
          "UPDATE pcl_acceptance_amendment_effects SET data=jsonb_set(data,'{storedRecordDigest}','\"changed\"')",
        consumption:
          "UPDATE pcl_acceptance_amendment_consumptions SET command_hash=repeat('a',64)",
        floor: "UPDATE pcl_handover_business_replays SET digest=repeat('a',64)",
        control: "UPDATE pcl_handover_source_controls SET revoked=true",
      };
      if (sql[fault]) await tx.query(sql[fault]);
    });
    await expect(s.consume(owner, c, controller.signal)).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it.each(["cancel", "deadline"])(
  "amendment atomic consumption rolls back %s during the last route read",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      before = await amendmentAtomicRows(),
      controller = new AbortController(),
      original = ownerRouting.requireOwnerRoute;
    let fired = false;
    vi.spyOn(ownerRouting, "requireOwnerRoute").mockImplementation(
      async (...args) => {
        const r = await original(...args);
        if (
          !fired &&
          args[4] === "default" &&
          (
            await args[0].query(
              "SELECT 1 FROM pcl_acceptance_amendment_consumptions",
            )
          ).rows.length
        ) {
          fired = true;
          if (fault === "cancel") controller.abort();
          else f.p.setNow(f.p.now().getTime() + 10000);
        }
        return r;
      },
    );
    await expect(
      f.service().consume(owner, amendmentConsumeCommand(f), controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it("amendment atomic consumption exposes the new version to an explicit new Context with complete historical comparison and pending byte ZIP only", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f),
    rawBefore = await storedAmendmentRows();
  const r = await f.service().consume(owner, c);
  if (r.status !== "consumed") throw Error("consume");
  const readonly = {
      ownerId: owner.ownerId,
      scopes: ["work"],
      operations: ["read"] as Actor["operations"],
    },
    cs = new ContextService(db, { now: f.p.now });
  expect((await cs.validate(readonly, c.input.context)).status).toBe("stale");
  const prepared = await cs.prepare(readonly, {
    scope: "work",
    task: "【合成】按新条款续接",
    budget: 100000,
  });
  expect(prepared.status).toBe("prepared");
  if (prepared.status !== "prepared") throw Error("context");
  expect(prepared.context.selectedRefs).toContainEqual({
    objectId: c.future.objectId,
    revision: 2,
  });
  expect(prepared.context.selectedRefs).not.toContainEqual(c.future);
  const material = JSON.stringify(prepared.context);
  expect(material).toContain(
    "signed_amendment_current_terms_with_exact_historical_comparison",
  );
  expect(material).toContain(f.request.originalBase64);
  expect(material).toContain(f.bindingInput.original.comparison.originalBase64);
  expect(await storedAmendmentRows()).toEqual(rawBefore);
  const port = new PortabilityService(db, { now: f.p.now }),
    bundle = await port.export(owner),
    zip = encodePortableZip(bundle);
  const parsed = parseBundle(decodePortableZip(zip), limits);
  expect(parsed.manifest.schema_version).toBe(33);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  expect(
    parsed.records.some(
      (x) => x.type === "pcl_acceptance_amendment_consumptions",
    ),
  ).toBe(false);
  const controls = (
    await db.query(
      "SELECT * FROM pcl_handover_source_controls ORDER BY 1,2,3,4",
    )
  ).rows;
  expect((await port.restore(owner, decodePortableZip(zip))).status).toBe(
    "lifecycle_pending",
  );
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_consumptions"))
      .rows,
  ).toHaveLength(1);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_handover_source_controls ORDER BY 1,2,3,4",
      )
    ).rows,
  ).toEqual(controls);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_handover_qualifications WHERE status='registered'",
      )
    ).rows,
  ).toHaveLength(0);
});
it.each(["newControl", "oldControl", "oldEvent", "ledger", "raw", "person"])(
  "amendment current support exits on %s without returning the old version",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    const cs = new ContextService(db, { now: f.p.now }),
      p = await cs.prepare(owner, {
        scope: "work",
        task: "【合成】当前支撑退出",
        budget: 100000,
      });
    if (p.status !== "prepared") throw Error("context");
    const sql: Record<string, string> = {
      newControl:
        "UPDATE pcl_handover_source_controls SET revoked=true WHERE control_key LIKE 'acceptance-amendment-control-key-1%'",
      oldControl:
        "UPDATE pcl_handover_source_controls SET revoked=true WHERE control_key NOT LIKE 'acceptance-amendment-control-key-1%'",
      oldEvent: "UPDATE pcl_objects SET superseded=true WHERE id=$1",
      ledger:
        "UPDATE pcl_acceptance_amendment_consumptions SET status='deleted'",
      raw: "UPDATE pcl_acceptance_amendment_sources SET issuer_id='changed'",
      person: "UPDATE pcl_objects SET revision=revision+1 WHERE id=$1",
    };
    // Control keys are hashed namespaces, so select the exact keys from the new evidence.
    if (fault === "newControl" || fault === "oldControl") {
      const e = (
        await db.query<{
          source_evidence: Array<{
            controls: {
              authority: { key: string };
              lifecycle: { key: string };
            };
          }>;
        }>(
          "SELECT source_evidence FROM pcl_objects WHERE id IN (SELECT id FROM pcl_acceptance_amendment_effects)",
        )
      ).rows[0].source_evidence[0];
      await db.query(
        `UPDATE pcl_handover_source_controls SET revoked=true WHERE control_key ${fault === "newControl" ? "=ANY" : "<>ALL"}($1::text[])`,
        [[e.controls.authority.key, e.controls.lifecycle.key]],
      );
    } else
      await db.query(
        sql[fault],
        fault === "oldEvent"
          ? [f.bindingInput.original.comparison.event.id]
          : fault === "person"
            ? [c.input.member.objectId]
            : [],
      );
    const next = await new MemoryService(db, { now: f.p.now }).getMemory(
      owner,
      c.future.objectId,
    );
    expect(next.revision).toBe(2);
    expect(next.dependenciesValid).toBe(false);
    expect((await cs.validate(owner, readRef(p.context))).status).not.toBe(
      "current",
    );
  },
);
it("amendment first support expires exactly once and duplicate history cannot renew or repeat it", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f),
    r = await f.service().consume(owner, c);
  if (r.status !== "consumed") throw Error("consume");
  const before = (
    await db.query("SELECT * FROM pcl_acceptance_amendment_effects")
  ).rows;
  if (!("validUntil" in r)) throw Error("consume result");
  f.p.setNow(Date.parse(r.validUntil));
  const next = await new MemoryService(db, { now: f.p.now }).getMemory(
    owner,
    c.future.objectId,
  );
  expect(next.revision).toBe(2);
  expect(next.dependenciesValid).toBe(false);
  expect(await f.service().consume(owner, c)).toMatchObject({
    purpose: "history_locator_only",
    status: "history_found",
    currentTermsInstalled: false,
  });
  await expect(
    f.service().consume(owner, { ...c, idempotencyKey: randomUUID() }),
  ).rejects.toBeDefined();
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_effects")).rows,
  ).toEqual(before);
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});
it.each(["explicit", "parent", "capture"])(
  "amendment atomic %s deletion clears fresh proof copies and invalidates old schema33 ZIPs",
  async (kind) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f),
      s = f.service();
    await s.consume(owner, c);
    const port = new PortabilityService(db, { now: f.p.now }),
      before = await port.export(owner);
    expect(
      (await port.restore(owner, decodePortableZip(encodePortableZip(before))))
        .status,
    ).toBe("lifecycle_pending");
    if (kind === "explicit") await s.delete(owner, c.sourceId, 1);
    if (kind === "parent") await f.s.delete(owner, f.sourceId, 1);
    if (kind === "capture")
      await new MemoryService(db).deleteCapture(
        owner,
        f.p.f.capture.entityId,
        randomUUID(),
      );
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_effects")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
    ).toHaveLength(0);
    expect(
      (
        await db.query(
          "SELECT status FROM pcl_acceptance_amendment_consumptions",
        )
      ).rows,
    ).toEqual([{ status: "deleted" }]);
    expect(await s.consume(owner, c)).toMatchObject({
      status: "deleted",
      purpose: "history_locator_only",
    });
    await expect(port.restore(owner, before)).rejects.toBeDefined();
    const after = await port.export(owner),
      parsed = parseBundle(after, limits);
    expect(parsed.manifest.schema_version).toBe(33);
    validateClosure(parsed.records, parsed.files, parsed.manifest);
    expect(
      (await port.restore(owner, decodePortableZip(encodePortableZip(after))))
        .status,
    ).toBe("lifecycle_pending");
    expect(
      (
        await db.query(
          "SELECT status FROM pcl_export_receipts WHERE status<>'revoked'",
        )
      ).rows.length,
    ).toBe(1); // only the post-deletion export
  },
);
it("amendment atomic four-way race creates one event, one successor history and one consumption ledger", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  const results = await Promise.allSettled(
    Array.from({ length: 4 }, () => f.service().consume(owner, c)),
  );
  expect(
    results.filter(
      (r) => r.status === "fulfilled" && r.value.status === "consumed",
    ),
  ).toHaveLength(1);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_effects")).rows,
  ).toHaveLength(1);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_consumptions"))
      .rows,
  ).toHaveLength(1);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_object_versions WHERE object_id=$1 AND revision=2",
        [c.future.objectId],
      )
    ).rows,
  ).toHaveLength(1);
});
it("amendment schema33 rejects rehashed effect, successor, window and legacy-schema substitutions", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  await f.service().consume(owner, c);
  const bundle = await new PortabilityService(db, { now: f.p.now }).export(
    owner,
  );
  for (const fault of ["effect", "successor", "window", "legacy"]) {
    const altered = mutate(bundle, (m, rows) => {
      const effect = rows.find(
        (x) => x.type === "pcl_acceptance_amendment_effects",
      )!;
      if (fault === "effect")
        effect.data.source_id = `amsource_${randomUUID()}`;
      if (fault === "window")
        (
          effect.data.data as { verification: { validUntil: string } }
        ).verification.validUntil = f.p.iso(11000);
      if (fault === "successor") {
        const v = rows.find(
          (x) =>
            x.type === "pcl_object_versions" &&
            x.data.object_id === c.future.objectId &&
            x.data.revision === 2,
        )!;
        ((v.data.snapshot as MemoryRecord).payload as { value: string }).value =
          "changed";
      }
      if (fault === "legacy") m.schema_version = 32;
    });
    expect(() => {
      const p = parseBundle(altered, limits);
      validateClosure(p.records, p.files, p.manifest);
    }).toThrow();
  }
});
it("amendment atomic consumption installs only a signed new date and keeps the complete prior time as history", async () => {
  const f = await amendmentReviewFixture(),
    prior = f.bindingInput.original.comparison.future;
  if (prior.payload.kind !== "future_item") throw Error("prior");
  f.bindingInput.changes = [
    {
      field: "dueAt",
      expected: prior.payload.dueAt,
      proposed: f.p.iso(200000000),
    },
  ];
  const { requiredParties: unused, ...binding } =
    buildAcceptanceAmendmentBinding(f.bindingInput, f.p.now());
  void unused;
  Object.assign(f.payload, binding);
  f.request.originalBase64 = Buffer.from(f.signed()).toString("base64");
  const saved = await f.service().store(owner, amendmentStoreCommand(f));
  f.fetcher.mockClear();
  await f.service().consume(owner, {
    input: f.request.input,
    future: f.future,
    sourceId: saved.sourceId!,
    effect: "consume_same_holder_terms_amendment",
    idempotencyKey: randomUUID(),
  });
  const next = await new MemoryService(db, { now: f.p.now }).getMemory(
    owner,
    f.future.objectId,
  );
  if (next.payload.kind !== "future_item") throw Error("next");
  expect(next.revision).toBe(2);
  expect(next.dependenciesValid).toBe(true);
  expect(next.payload.dueAt).toBe(f.bindingInput.changes[0].proposed);
  expect(next.payload.terms!.time).toBeNull();
  const old = (
    await db.query<{ snapshot: MemoryRecord }>(
      "SELECT snapshot FROM pcl_object_versions WHERE object_id=$1 AND revision=1",
      [f.future.objectId],
    )
  ).rows[0].snapshot;
  expect(old.payload).toEqual(prior.payload);
  const state = await new StateService(db, { now: f.p.now }).getState(
    owner,
    "work",
  );
  const entry = state.entries.find((e) => e.ref.objectId === f.future.objectId);
  expect(entry).toMatchObject({
    ref: { objectId: f.future.objectId, revision: 2 },
    dueAt: f.bindingInput.changes[0].proposed,
  });
  const ctx = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "【合成】按新日期续接",
    budget: 100000,
  });
  if (ctx.status !== "prepared") throw Error("context");
  expect(ctx.context.selectedRefs).toContainEqual({
    objectId: f.future.objectId,
    revision: 2,
  });
  expect(JSON.stringify(ctx.context)).toContain("historical_comparison");
});
it("amendment atomic consumption rejects untrusted permits and material instead of borrowing a stored review result", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  for (const extra of [
    { preview: "x" },
    { originalBase64: f.request.originalBase64 },
    { verification: {} },
    { qualificationId: "x" },
    { storeKey: "x" },
    { effect: "review_stored_same_holder_terms_amendment" },
  ])
    await expect(
      f.service().consume(owner, { ...c, ...extra } as never),
    ).rejects.toBeDefined();
  for (const actor of [
    { ...owner, clientId: "agent" },
    { ...owner, grantId: "grant" },
  ])
    await expect(f.service().consume(actor, c)).rejects.toMatchObject({
      status: 403,
    });
  expect(f.fetcher).not.toHaveBeenCalled();
  await f.service().consume(owner, c);
  await expect(
    f.service().consume(owner, { ...c, sourceId: `amsource_${randomUUID()}` }),
  ).rejects.toMatchObject({ code: "acceptance_amendment_command_conflict" });
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});
it.each(["work", "personal"])(
  "amendment first support obeys normal publication retirement for %s scope",
  async (scope) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    const before = (
      await db.query("SELECT * FROM pcl_acceptance_amendment_effects")
    ).rows[0];
    await new MemoryService(db, { now: f.p.now }).ingestCapture(owner, {
      scope,
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】新发布",
      occurredAt: f.p.iso(),
      speaker: "user",
      idempotencyKey: randomUUID(),
    });
    const next = await new MemoryService(db, { now: f.p.now }).getMemory(
      owner,
      c.future.objectId,
    );
    expect(next.dependenciesValid).toBe(scope !== "work");
    expect(next.revision).toBe(2);
    const effect = (
      await db.query("SELECT * FROM pcl_acceptance_amendment_effects")
    ).rows[0];
    expect(effect).toEqual({
      ...before,
      status: scope === "work" ? "retired" : "active",
    });
  },
);
it("amendment consumed and deleted history both count toward the owner capacity without trimming", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  for (let i = 0; i < 128; i++)
    await db.query(
      "INSERT INTO pcl_acceptance_amendment_consumptions(owner_id,history_key,command_key,command_hash,dataset_id,scope,source_id,event_id,future_id,status) VALUES($1,$2,$3,$4,'historical-dataset','work',$5,$6,$7,$8)",
      [
        owner.ownerId,
        createHash("sha256").update(`h${i}`).digest("hex"),
        createHash("sha256").update(`k${i}`).digest("hex"),
        "a".repeat(64),
        `amsource_${randomUUID()}`,
        `mem_${randomUUID()}`,
        `mem_${randomUUID()}`,
        i % 2 ? "deleted" : "consumed",
      ],
    );
  await expect(f.service().consume(owner, c)).rejects.toMatchObject({
    code: "acceptance_amendment_write_limit",
  });
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_consumptions"))
      .rows,
  ).toHaveLength(128);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_effects")).rows,
  ).toHaveLength(0);
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        c.future.objectId,
      )
    ).revision,
  ).toBe(1);
});
it("amendment deletion clears same-body retagged raw and proof copies with their minimum owner histories", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  await f.service().consume(owner, c);
  const sourceCopy = `amsource_${randomUUID()}`,
    eventCopy = `mem_${randomUUID()}`,
    copyKey = "b".repeat(64);
  await db.query(
    "INSERT INTO pcl_acceptance_amendment_sources SELECT owner_id,dataset_id,$1,scope,issuer_id,$2,parent_source_id,history_refs,data FROM pcl_acceptance_amendment_sources",
    [sourceCopy, copyKey],
  );
  await db.query(
    "INSERT INTO pcl_acceptance_amendment_history SELECT owner_id,$1,$2,command_hash,dataset_id,scope,$3,future_id,original_digest,status FROM pcl_acceptance_amendment_history",
    [copyKey, "c".repeat(64), sourceCopy],
  );
  await db.query(
    "INSERT INTO pcl_acceptance_amendment_effects SELECT owner_id,dataset_id,$1,scope,$2,$3,future_id,status,data FROM pcl_acceptance_amendment_effects",
    [eventCopy, copyKey, sourceCopy],
  );
  await db.query(
    "INSERT INTO pcl_acceptance_amendment_consumptions SELECT owner_id,$1,$2,command_hash,dataset_id,scope,$3,$4,future_id,status FROM pcl_acceptance_amendment_consumptions",
    [copyKey, "d".repeat(64), sourceCopy, eventCopy],
  );
  await f.service().delete(owner, c.sourceId, 1);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows,
  ).toHaveLength(0);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_effects")).rows,
  ).toHaveLength(0);
  for (const table of [
    "pcl_acceptance_amendment_history",
    "pcl_acceptance_amendment_consumptions",
  ])
    expect((await db.query(`SELECT status FROM ${table}`)).rows).toEqual([
      { status: "deleted" },
      { status: "deleted" },
    ]);
});
it("amendment explicit deletion rolls back a last-route same-body proof reinsertion under different IDs", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  await f.service().consume(owner, c);
  const before = await amendmentAtomicRows(),
    effect = (await db.query("SELECT * FROM pcl_acceptance_amendment_effects"))
      .rows[0];
  let fired = false;
  const s = f.service(async (tx) => {
    if (
      fired ||
      (await tx.query("SELECT * FROM pcl_acceptance_amendment_sources")).rows
        .length
    )
      return;
    fired = true;
    await tx.query(
      "INSERT INTO pcl_acceptance_amendment_effects(owner_id,dataset_id,id,scope,history_key,source_id,future_id,status,data) VALUES($1,'default',$2,'work',$3,$4,$5,'retired',$6::jsonb)",
      [
        owner.ownerId,
        `mem_${randomUUID()}`,
        "a".repeat(64),
        `amsource_${randomUUID()}`,
        c.future.objectId,
        JSON.stringify(effect.data),
      ],
    );
  });
  await expect(s.delete(owner, c.sourceId, 1)).rejects.toMatchObject({
    code: "acceptance_amendment_delete_changed",
  });
  expect(fired).toBe(true);
  expect(await amendmentAtomicRows()).toEqual(before);
});
it("amendment current support rejects extra stored wrapper material and exact old lifecycle timestamp mismatch", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  await f.service().consume(owner, c);
  const effect = (
    await db.query("SELECT * FROM pcl_acceptance_amendment_effects")
  ).rows[0];
  await db.query(
    "UPDATE pcl_acceptance_amendment_effects SET data=jsonb_set(data,'{unexpected}','\"not admitted\"')",
  );
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        c.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(false);
  await db.query("UPDATE pcl_acceptance_amendment_effects SET data=$1::jsonb", [
    JSON.stringify(effect.data),
  ]);
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        c.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(true);
  const controls = (
    await db.query<{
      source_evidence: Array<{ controls: { lifecycle: { key: string } } }>;
    }>("SELECT source_evidence FROM pcl_objects WHERE id=$1", [
      f.bindingInput.original.comparison.event.id,
    ])
  ).rows[0].source_evidence;
  await db.query(
    "UPDATE pcl_handover_source_controls SET checked_at=checked_at - interval '1 millisecond' WHERE control_key=$1",
    [controls[0].controls.lifecycle.key],
  );
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        c.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(false);
});
it("amendment atomic publication retires old Q and old artifact basis while a second explicit reader uses new terms", async () => {
  const f = await amendmentReviewFixture(),
    cs = new ContextService(db, { now: f.p.now });
  expect(
    (await f.s.registerAcceptanceSupport(owner, supportCommand(f))).status,
  ).toBe("registered");
  const old = await cs.prepare(owner, {
    scope: "work",
    task: "【合成】修订前成果",
    budget: 100000,
  });
  if (old.status !== "prepared") throw Error("old context");
  const producer = {
    ...owner,
    clientId: "synthetic-amendment-producer",
    operations: ["read", "propose"] as Actor["operations"],
  };
  const outcomes = new OutcomeService(db, { now: f.p.now });
  const first = await outcomes.record(producer, {
    scope: "work",
    context: readRef(old.context),
    target: f.future,
    operationId: randomUUID(),
    kind: "generated_artifact",
    artifact: { title: "【合成】旧条款成果", text: "旧交付物草稿" },
    idempotencyKey: randomUUID(),
  });
  const current = await cs.prepare(owner, {
    scope: "work",
    task: "【合成】修订前最新读取",
    budget: 100000,
  });
  if (current.status !== "prepared") throw Error("current context");
  f.request.input.context = readRef(current.context);
  const stored = await f.service().store(owner, amendmentStoreCommand(f));
  const c = {
    input: f.request.input,
    future: f.future,
    sourceId: stored.sourceId!,
    effect: "consume_same_holder_terms_amendment" as const,
    idempotencyKey: randomUUID(),
  };
  await f.service().consume(owner, c);
  expect(
    (await db.query("SELECT status FROM pcl_acceptance_supports")).rows,
  ).toEqual([{ status: "retired" }]);
  expect((await cs.validate(producer, readRef(current.context))).status).toBe(
    "stale",
  );
  const next = await cs.prepare(producer, {
    scope: "work",
    task: "【合成】修订后成果",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error("next context");
  expect(
    next.context.outcomes.find((o) => o.outcomeId === first.outcomeId)
      ?.validity,
  ).toBe("needs_recheck");
  const second = await outcomes.record(producer, {
    scope: "work",
    context: readRef(next.context),
    target: { objectId: f.future.objectId, revision: 2 },
    operationId: randomUUID(),
    kind: "generated_artifact",
    artifact: { title: "【合成】新条款成果", text: "新交付物草稿" },
    idempotencyKey: randomUUID(),
  });
  const row = (
    await db.query<{ data: { materialBasisHash: string } }>(
      "SELECT data FROM pcl_outcomes WHERE id=$1",
      [second.outcomeId],
    )
  ).rows[0];
  const manifest = (
    await db.query<{ manifest: { materialBasisHash: string } }>(
      "SELECT manifest FROM pcl_context_reads WHERE id=$1",
      [next.context.contextId],
    )
  ).rows[0].manifest;
  expect(row.data.materialBasisHash).toBe(manifest.materialBasisHash);
  const ownerNext = await cs.prepare(owner, {
    scope: "work",
    task: "【合成】本人核对新成果",
    budget: 100000,
  });
  if (ownerNext.status !== "prepared") throw Error("owner context");
  expect(
    ownerNext.context.outcomes.find((o) => o.outcomeId === second.outcomeId)
      ?.validity,
  ).toBe("current");
});
it("amendment consumption fences unrelated amendment control rows across network rounds", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f),
    key = "a".repeat(64);
  await db.query(
    "INSERT INTO pcl_handover_source_controls SELECT owner_id,issuer_id,plane,$1,anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls WHERE snapshot->>'policyVersion' LIKE 'acceptance-amendment-%' AND plane='authority' LIMIT 1",
    [key],
  );
  let fired = false;
  const s = f.service(async (tx) => {
    if (fired || f.fetcher.mock.calls.length !== 4) return;
    fired = true;
    await tx.query(
      "UPDATE pcl_handover_source_controls SET content_hash=repeat('f',64) WHERE control_key=$1",
      [key],
    );
  });
  await expect(s.consume(owner, c)).rejects.toMatchObject({
    code: "acceptance_amendment_origin_changed",
  });
  expect(fired).toBe(true);
  expect(
    (await db.query("SELECT * FROM pcl_acceptance_amendment_consumptions"))
      .rows,
  ).toHaveLength(0);
});
it.each([
  "storedScope",
  "storedFuture",
  "duplicateStored",
  "ledgerScope",
  "rawTombstone",
  "effectTombstone",
])(
  "amendment current exact ledger and tombstone closure rejects %s",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    if (fault === "storedScope")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET scope='personal'",
      );
    if (fault === "storedFuture")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET future_id='changed'",
      );
    if (fault === "duplicateStored")
      await db.query(
        "INSERT INTO pcl_acceptance_amendment_history SELECT owner_id,repeat('e',64),repeat('f',64),command_hash,dataset_id,scope,source_id,future_id,original_digest,status FROM pcl_acceptance_amendment_history",
      );
    if (fault === "ledgerScope")
      await db.query(
        "UPDATE pcl_acceptance_amendment_consumptions SET scope='personal'",
      );
    if (fault === "rawTombstone")
      await db.query(
        "INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) VALUES($1,'default','amendment_source',$2)",
        [owner.ownerId, c.sourceId],
      );
    if (fault === "effectTombstone")
      await db.query(
        "INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) SELECT owner_id,dataset_id,'amendment_effect',id FROM pcl_acceptance_amendment_effects",
      );
    expect(
      (
        await new MemoryService(db, { now: f.p.now }).getMemory(
          owner,
          c.future.objectId,
        )
      ).dependenciesValid,
    ).toBe(false);
  },
);
it.each([
  "originalPayload",
  "personPayload",
  "differencePayload",
  "authorizerPayload",
  "dependencySequence",
  "duplicateOldEvent",
  "epoch",
])(
  "amendment current original dependency closure rejects %s without reinstalling old dates",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    if (fault === "epoch")
      await db.query("UPDATE pcl_owner_routes SET write_epoch=write_epoch+1");
    else if (fault === "duplicateOldEvent") {
      const id = `mem_${randomUUID()}`;
      await db.query(
        "INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded) SELECT owner_id,dataset_id,$1,scope,revision,payload,source_refs,source_evidence,derived_from,commit_sequence,superseded FROM pcl_objects WHERE id=$2",
        [id, f.bindingInput.original.comparison.event.id],
      );
      await db.query(
        "INSERT INTO pcl_object_versions(owner_id,object_id,revision,snapshot,commit_sequence,dataset_id) SELECT owner_id,$1,revision,jsonb_set(snapshot,'{id}',to_jsonb($1::text)),commit_sequence,dataset_id FROM pcl_object_versions WHERE object_id=$2 AND revision=1",
        [id, f.bindingInput.original.comparison.event.id],
      );
    } else {
      const target =
        fault === "originalPayload"
          ? c.input.target.objectId
          : fault === "personPayload"
            ? c.input.member.objectId
            : fault === "differencePayload"
              ? f.bindingInput.original.comparison.differentDecision.id
              : f.bindingInput.authorizer.record.id;
      await db.query(
        fault === "dependencySequence"
          ? "UPDATE pcl_objects SET commit_sequence=commit_sequence+1 WHERE id=$1"
          : "UPDATE pcl_objects SET payload=jsonb_set(payload,'{confidence,reasons}','[\"changed\"]') WHERE id=$1",
        [target],
      );
    }
    const next = await new MemoryService(db, { now: f.p.now }).getMemory(
      owner,
      c.future.objectId,
    );
    expect(next.revision).toBe(2);
    expect(next.dependenciesValid).toBe(false);
  },
);

it("amendment consumption history locates a stale expired command and deletion without roots, raw reads or renewal", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  const before = await amendmentAtomicRows();
  expect(await f.service().consumptionHistory(owner, c)).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
    purpose: "history_locator_only",
    currentTermsInstalled: false,
  });
  expect(await amendmentAtomicRows()).toEqual(before);
  expect(f.fetcher).not.toHaveBeenCalled();
  const consumed = await f.service().consume(owner, c);
  if (!("evidence" in consumed) || !("future" in consumed))
    throw Error("consumed shape");
  f.fetcher.mockClear();
  f.p.setNow(f.p.now().getTime() + 11000);
  const saved = await amendmentAtomicRows();
  const rawFree = new Proxy(db, {
    get(t, k) {
      if (k === "transaction")
        return async (
          fn: (tx: Database) => Promise<unknown>,
        ): Promise<unknown> =>
          t.transaction((tx) =>
            fn(
              new Proxy(tx, {
                get(target, key) {
                  if (key === "query")
                    return (...args: Parameters<Database["query"]>) => {
                      if (
                        /FROM pcl_(acceptance_amendment_sources|handover_source_controls)/.test(
                          String(args[0]),
                        )
                      )
                        throw Error("history read raw/control");
                      return target.query(...args);
                    };
                  const v = Reflect.get(target, key);
                  return typeof v === "function" ? v.bind(target) : v;
                },
              }),
            ),
          );
      const v = Reflect.get(t, k);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  const history = new AcceptanceAmendmentReviewService(rawFree, {
    now: f.p.now,
    reauthorize: async () => {},
  });
  expect(await history.consumptionHistory(owner, c)).toMatchObject({
    status: "history_found",
    evidence: consumed.evidence,
    future: consumed.future,
    currentTermsInstalled: false,
  });
  expect(await f.service().consume(owner, c)).toMatchObject({
    status: "history_found",
    currentTermsInstalled: false,
  });
  expect(await amendmentAtomicRows()).toEqual(saved);
  await f.service().delete(owner, c.sourceId, 1);
  const deleted = await amendmentAtomicRows();
  expect(await history.consumptionHistory(owner, c)).toMatchObject({
    status: "deleted",
    sourceId: c.sourceId,
    currentTermsInstalled: false,
  });
  expect(await amendmentAtomicRows()).toEqual(deleted);
  expect(f.fetcher).not.toHaveBeenCalled();
});
it.each([
  "scope",
  "source_id",
  "future_id",
  "dataset_id",
  "history_key",
  "event_id",
  "command_hash",
])(
  "amendment consumption history refuses a changed exact ledger %s without trusting it as current",
  async (field) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    f.fetcher.mockClear();
    await db.query(
      `UPDATE pcl_acceptance_amendment_consumptions SET ${field}=$1`,
      [
        field.endsWith("hash") || field === "history_key"
          ? "a".repeat(64)
          : "changed",
      ],
    );
    const before = await amendmentAtomicRows();
    await expect(
      f.service().consumptionHistory(owner, c),
    ).rejects.toBeDefined();
    await expect(f.service().consume(owner, c)).rejects.toBeDefined();
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each(["source_id", "event_id", "future_id"])(
  "amendment consumption history rejects a second owner effect sharing %s even under another command and dataset",
  async (field) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    f.fetcher.mockClear();
    const row = (
      await db.query("SELECT * FROM pcl_acceptance_amendment_consumptions")
    ).rows[0];
    await db.query(
      "INSERT INTO pcl_acceptance_amendment_consumptions(owner_id,history_key,command_key,command_hash,dataset_id,scope,source_id,event_id,future_id,status) VALUES($1,$2,$3,$4,'other-dataset','work',$5,$6,$7,'deleted')",
      [
        owner.ownerId,
        "a".repeat(64),
        "b".repeat(64),
        "c".repeat(64),
        field === "source_id" ? row.source_id : `amsource_${randomUUID()}`,
        field === "event_id" ? row.event_id : `mem_${randomUUID()}`,
        field === "future_id" ? row.future_id : `mem_${randomUUID()}`,
      ],
    );
    const before = await amendmentAtomicRows();
    await expect(
      f.service().consumptionHistory(owner, c),
    ).rejects.toMatchObject({
      code: "acceptance_amendment_consumption_history_conflict",
    });
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each([128, 129])(
  "amendment consumption history reads the complete %i owner ledger without trimming deleted entries",
  async (count) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    for (let i = 0; i < count; i++)
      await db.query(
        "INSERT INTO pcl_acceptance_amendment_consumptions(owner_id,history_key,command_key,command_hash,dataset_id,scope,source_id,event_id,future_id,status) VALUES($1,$2,$3,$4,'older','work',$5,$6,$7,'deleted')",
        [
          owner.ownerId,
          createHash("sha256").update(`history${i}`).digest("hex"),
          createHash("sha256").update(`command${i}`).digest("hex"),
          "a".repeat(64),
          `amsource_${randomUUID()}`,
          `mem_${randomUUID()}`,
          `mem_${randomUUID()}`,
        ],
      );
    const before = await amendmentAtomicRows();
    if (count === 128)
      expect(await f.service().consumptionHistory(owner, c)).toMatchObject({
        status: "history_not_found",
        requestStillMayBeInFlight: true,
      });
    else
      await expect(
        f.service().consumptionHistory(owner, c),
      ).rejects.toMatchObject({ code: "acceptance_amendment_write_limit" });
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("amendment consumption history binds the complete original command and requires the same live owner route", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  await f.service().consume(owner, c);
  f.fetcher.mockClear();
  for (const changed of [
    { ...c, sourceId: `amsource_${randomUUID()}` },
    { ...c, future: { ...c.future, objectId: `mem_${randomUUID()}` } },
    { ...c, input: { ...c.input, scope: "personal" } },
    { ...c, input: { ...c.input, writeEpoch: 2 } },
  ])
    await expect(
      f.service().consumptionHistory(owner, changed),
    ).rejects.toBeDefined();
  expect(
    await f
      .service()
      .consumptionHistory(owner, { ...c, idempotencyKey: randomUUID() }),
  ).toMatchObject({ status: "history_not_found" });
  await db.query("INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'changed')", [
    owner.ownerId,
  ]);
  await db.query(
    "UPDATE pcl_owner_routes SET active_dataset_id='changed',write_epoch=2 WHERE owner_id=$1",
    [owner.ownerId],
  );
  await expect(f.service().consumptionHistory(owner, c)).rejects.toBeDefined();
  expect(f.fetcher).not.toHaveBeenCalled();
});
it.each([
  "session",
  "cancel",
  "deadline",
  "epoch",
  "ledger",
  "set",
  "snapshot",
])(
  "amendment consumption history rolls back its final authorization %s mutation",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    f.fetcher.mockClear();
    const before = await amendmentAtomicRows(),
      controller = new AbortController();
    let calls = 0,
      fired = false;
    const s = f.service(async (tx) => {
      if (++calls !== 3) return;
      fired = true;
      if (fault === "session")
        throw new DomainError(401, "合成会话退出", "synthetic_session_invalid");
      if (fault === "cancel") controller.abort();
      if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
      if (fault === "epoch")
        await tx.query("UPDATE pcl_owner_routes SET write_epoch=write_epoch+1");
      if (fault === "ledger")
        await tx.query(
          "UPDATE pcl_acceptance_amendment_consumptions SET command_hash=repeat('a',64)",
        );
      if (fault === "set")
        await tx.query("DELETE FROM pcl_acceptance_amendment_consumptions");
      if (fault === "snapshot")
        await tx.query(
          "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,value}',to_jsonb('changed'::text)) WHERE object_id=$1 AND revision=2",
          [c.future.objectId],
        );
    });
    await expect(
      s.consumptionHistory(owner, c, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each(["cancel", "deadline", "ledger", "snapshot"])(
  "amendment consumption history rejects %s after its last asynchronous route read",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f);
    await f.service().consume(owner, c);
    f.fetcher.mockClear();
    const before = await amendmentAtomicRows(),
      controller = new AbortController();
    let fired = false;
    const original = ownerRouting.requireOwnerRoute;
    vi.spyOn(ownerRouting, "requireOwnerRoute").mockImplementation(
      async (...args) => {
        const r = await original(...args);
        if (!fired && args[4] === "default") {
          fired = true;
          if (fault === "cancel") controller.abort();
          if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
          if (fault === "ledger")
            await args[0].query(
              "UPDATE pcl_acceptance_amendment_consumptions SET status='deleted'",
            );
          if (fault === "snapshot")
            await args[0].query(
              "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{scope}',to_jsonb('personal'::text)) WHERE object_id=$1 AND revision=2",
              [c.future.objectId],
            );
        }
        return r;
      },
    );
    await expect(
      f.service().consumptionHistory(owner, c, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("amendment consumption history requires full owner access and an independent server session callback", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  for (const actor of [
    { ...owner, clientId: "synthetic-agent" },
    { ...owner, grantId: "synthetic-grant" },
    { ...owner, scopes: ["work"] },
    { ...owner, operations: ["read"] },
  ]) {
    await expect(
      f.service().consumptionHistory(actor as typeof owner, c),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      f.service().consume(actor as typeof owner, c),
    ).rejects.toMatchObject({ status: 403 });
  }
  expect(
    await f
      .service()
      .consumptionHistory({ ...owner, operations: ["manage"] }, c),
  ).toMatchObject({ status: "history_not_found" });
  await expect(
    new AcceptanceAmendmentReviewService(db).consumptionHistory(owner, c),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.fetcher).not.toHaveBeenCalled();
});

function amendmentHttpSetup(
  f: Pick<
    Awaited<ReturnType<typeof storedAmendmentReviewFixture>>,
    "p" | "env" | "fetcher"
  >,
) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(f.p.now());
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.fetcher);
}
const amendmentHttpCleanup = () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
};
async function amendmentHttpSend(
  cookie: string,
  suffix: string,
  body: unknown,
  target: Database = db,
  signal?: AbortSignal,
) {
  const path = `/v2/workspace/business-sources/${suffix}`;
  return handleApi(
    new Request(`https://synthetic-native.example.test/api${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://synthetic-native.example.test",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
      signal,
    }),
    path,
    target,
  );
}
it("amendment consumption owner HTTP independently consumes and locates exact commands with its original body budget", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  amendmentHttpSetup(f);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    for (const suffix of [
      "consume-acceptance-amendment",
      "acceptance-amendment-consumption-history",
    ]) {
      expect((await amendmentHttpSend("", suffix, c)).status).toBe(401);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...c,
            preview: "not-permit",
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...c,
            idempotencyKey: "x".repeat(33000),
          })
        ).status,
      ).toBe(413);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...c,
            effect: "review_stored_same_holder_terms_amendment",
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...c,
            input: { ...c.input, writeEpoch: 2 },
          })
        ).status,
      ).toBe(409);
    }
    expect(
      await (
        await amendmentHttpSend(
          cookie,
          "acceptance-amendment-consumption-history",
          c,
        )
      ).json(),
    ).toMatchObject({
      status: "history_not_found",
      requestStillMayBeInFlight: true,
    });
    expect(f.fetcher).not.toHaveBeenCalled();
    const r = await amendmentHttpSend(
      cookie,
      "consume-acceptance-amendment",
      c,
    );
    expect(r.status).toBe(200);
    const saved = await r.json();
    expect(saved).toMatchObject({
      status: "consumed",
      permission: "none",
      canApply: false,
      currentTermsInstalled: true,
      qualificationRegistered: false,
      future: { objectId: c.future.objectId, revision: 2 },
    });
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    f.fetcher.mockClear();
    for (const suffix of [
      "consume-acceptance-amendment",
      "acceptance-amendment-consumption-history",
    ])
      expect(
        await (await amendmentHttpSend(cookie, suffix, c)).json(),
      ).toMatchObject({
        status: "history_found",
        evidence: saved.evidence,
        currentTermsInstalled: false,
      });
    await f.service().delete(owner, c.sourceId, 1);
    expect(
      await (
        await amendmentHttpSend(
          cookie,
          "acceptance-amendment-consumption-history",
          c,
        )
      ).json(),
    ).toMatchObject({ status: "deleted" });
    expect(f.fetcher).not.toHaveBeenCalled();
    await db.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
      owner.ownerId,
    ]);
    expect(
      (
        await amendmentHttpSend(
          cookie,
          "acceptance-amendment-consumption-history",
          c,
        )
      ).status,
    ).toBe(403);
  } finally {
    amendmentHttpCleanup();
  }
});
it.each(["delete", "expire", "unverify", "cancel", "deadline"])(
  "amendment consumption owner HTTP rolls back every effect when the actual session changes by %s after INSERT",
  async (fault) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f),
      before = await amendmentAtomicRows();
    amendmentHttpSetup(f);
    const controller = new AbortController();
    let fired = false;
    let boundary: Record<string, unknown> | undefined;
    try {
      const cookie = sessionCookie(
          await createSession(db, owner.ownerId),
        ).split(";")[0],
        sessions = (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows;
      const wrap = (target: Database): Database =>
        new Proxy(target, {
          get(t, k) {
            if (k === "transaction")
              return async (fn: (tx: Database) => Promise<unknown>) =>
                t.transaction((tx) => fn(wrap(tx)));
            if (k === "query")
              return async (...args: Parameters<Database["query"]>) => {
                const r = await t.query(...args);
                if (
                  !fired &&
                  String(args[0]).startsWith(
                    "INSERT INTO pcl_acceptance_amendment_consumptions",
                  )
                ) {
                  fired = true;
                  if (fault === "cancel") controller.abort();
                  if (fault === "deadline")
                    vi.setSystemTime(new Date(f.p.now().getTime() + 10000));
                  if (fault === "delete")
                    await t.query("DELETE FROM sessions WHERE user_id=$1", [
                      owner.ownerId,
                    ]);
                  if (fault === "unverify")
                    await t.query(
                      "UPDATE users SET email_verified_at=NULL WHERE id=$1",
                      [owner.ownerId],
                    );
                  if (fault === "expire") {
                    vi.setSystemTime(new Date(f.p.now().getTime() + 1000));
                    await t.query(
                      "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 millisecond' WHERE user_id=$1",
                      [owner.ownerId],
                    );
                    boundary = (
                      await t.query(
                        "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
                        [owner.ownerId],
                      )
                    ).rows[0];
                  }
                }
                return r;
              };
            const v = Reflect.get(t, k);
            return typeof v === "function" ? v.bind(t) : v;
          },
        });
      const response = await amendmentHttpSend(
        cookie,
        "consume-acceptance-amendment",
        c,
        wrap(db),
        controller.signal,
      );
      expect(fired).toBe(true);
      if (fault === "cancel") expect(response.status).not.toBe(200);
      else
        expect(response.status).toBe(
          fault === "unverify" ? 403 : fault === "deadline" ? 409 : 401,
        );
      if (fault === "expire")
        expect(boundary).toMatchObject({
          transaction_valid: true,
          actually_valid: false,
        });
      expect(f.fetcher).toHaveBeenCalledTimes(4);
      expect(await amendmentAtomicRows()).toEqual(before);
      expect(
        (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual(sessions);
      expect(
        (
          await db.query("SELECT email_verified_at FROM users WHERE id=$1", [
            owner.ownerId,
          ])
        ).rows[0].email_verified_at,
      ).not.toBeNull();
    } finally {
      amendmentHttpCleanup();
    }
  },
);
it("amendment consumption history never leaks another owner's command locator", async () => {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  await f.service().consume(owner, c);
  f.fetcher.mockClear();
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic',now())",
    [id, `${id}@example.test`],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  const actor = { ...owner, ownerId: id };
  expect(await f.service().consumptionHistory(actor, c)).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
  expect(f.fetcher).not.toHaveBeenCalled();
});
it.each(["ownerId", "datasetId", "scope"])(
  "amendment consumption history rejects a cross-bound historical query %s",
  async (field) => {
    const f = await storedAmendmentReviewFixture(),
      c = amendmentConsumeCommand(f),
      r = await f.service().consume(owner, c);
    if (!("evidence" in r)) throw Error("consumption shape");
    expect(await f.service().consumptionHistory(owner, c)).toMatchObject({
      status: "history_found",
    });
    f.fetcher.mockClear();
    await db.query(
      "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,ARRAY['sourceEvidence','0','query',$1],to_jsonb($2::text)) WHERE owner_id=$3 AND object_id=$4 AND revision=1",
      [
        field,
        field === "ownerId"
          ? randomUUID()
          : field === "scope"
            ? "personal"
            : "other-dataset",
        owner.ownerId,
        r.evidence.objectId,
      ],
    );
    const before = await amendmentAtomicRows();
    await expect(
      f.service().consumptionHistory(owner, c),
    ).rejects.toMatchObject({
      code: "acceptance_amendment_consumption_history_conflict",
    });
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("amendment consumption owner HTTP rejects natural SQL session expiry on the real clock after INSERT", async () => {
  vi.useRealTimers();
  const f = await amendmentReviewFixture(undefined, true),
    stored = await f.service().store(owner, amendmentStoreCommand(f));
  if (!stored.sourceId) throw Error("stored source missing");
  const c = {
      input: f.request.input,
      future: f.request.future,
      sourceId: stored.sourceId,
      effect: "consume_same_holder_terms_amendment" as const,
      idempotencyKey: randomUUID(),
    },
    before = await amendmentAtomicRows();
  f.fetcher.mockClear();
  f.change((e) => {
    const at = new Date().toISOString(),
      until = new Date(Date.now() + 30000).toISOString();
    e.payload.issuedAt = at;
    e.payload.expiresAt = until;
    const data = (
      e.payload.plane === "authority"
        ? amendmentAuthoritySchema
        : amendmentLifecycleSchema
    ).parse(e.payload.data);
    e.payload.data = { ...data, checkedAt: at, validUntil: until };
  });
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.fetcher);
  let fired = false,
    initial: Record<string, unknown> | undefined,
    boundary: Record<string, unknown> | undefined;
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    const wrap = (target: Database): Database =>
      new Proxy(target, {
        get(t, k) {
          if (k === "transaction")
            return async (fn: (tx: Database) => Promise<unknown>) =>
              t.transaction((tx) => fn(wrap(tx)));
          if (k === "query")
            return async (...args: Parameters<Database["query"]>) => {
              const r = await t.query(...args);
              if (
                !fired &&
                String(args[0]).startsWith(
                  "INSERT INTO pcl_acceptance_amendment_consumptions",
                )
              ) {
                fired = true;
                initial = (
                  await t.query(
                    "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS initially_valid",
                    [owner.ownerId],
                  )
                ).rows[0];
                await new Promise((resolve) => setTimeout(resolve, 100));
                boundary = (
                  await t.query(
                    "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
                    [owner.ownerId],
                  )
                ).rows[0];
              }
              return r;
            };
          const v = Reflect.get(t, k);
          return typeof v === "function" ? v.bind(t) : v;
        },
      });
    const response = await amendmentHttpSend(
      cookie,
      "consume-acceptance-amendment",
      c,
      wrap(db),
    );
    expect(fired).toBe(true);
    expect(initial).toMatchObject({ initially_valid: true });
    expect(boundary).toMatchObject({
      transaction_valid: true,
      actually_valid: false,
    });
    expect(response.status).toBe(401);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
  } finally {
    vi.unstubAllGlobals();
  }
});

async function amendedSupportFixture() {
  const f = await storedAmendmentReviewFixture(),
    c = amendmentConsumeCommand(f);
  const consumed = await f.service().consume(owner, c);
  expect(consumed.status).toBe("consumed");
  f.p.setNow(f.p.now().getTime() + 11000);
  const context = await new ContextService(db, { now: f.p.now }).prepare(
    owner,
    { scope: "work", task: "【合成】修订后独立支撑", budget: 100000 },
  );
  if (context.status !== "prepared") throw Error("context");
  expect(context.context.selectedRefs).not.toContainEqual({
    objectId: c.future.objectId,
    revision: 2,
  });
  expect(context.context.content).toContain(
    "historical_amended_effect_not_current",
  );
  expect(context.context.content).toContain(f.request.originalBase64);
  const command = {
    input: { ...c.input, context: readRef(context.context) },
    future: { objectId: c.future.objectId, revision: 2 as const },
    effect: "register_amended_acceptance_support" as const,
    idempotencyKey: "amended-fresh-support",
  };
  const service = (
    options: ConstructorParameters<
      typeof AmendedAcceptanceSupportService
    >[1] = {},
  ) =>
    new AmendedAcceptanceSupportService(db, {
      now: f.p.now,
      env: f.env,
      fetch: f.fetcher,
      reauthorize: async () => {},
      ...options,
    });
  return { ...f, c, consumed, command, supportService: service };
}
it("amended support registers four new roots after expiry and permits explicit F2 context without rewriting the effect", async () => {
  const f = await amendedSupportFixture(),
    m = new MemoryService(db, { now: f.p.now }),
    before = await amendmentAtomicRows();
  expect(
    (await m.getMemory(owner, f.c.future.objectId)).dependenciesValid,
  ).toBe(false);
  f.fetcher.mockClear();
  const registered = await f.supportService().register(owner, f.command);
  expect(registered.status).toBe("registered");
  expect(f.fetcher).toHaveBeenCalledTimes(4);
  expect(
    (await m.getMemory(owner, f.c.future.objectId)).dependenciesValid,
  ).toBe(true);
  const after = await amendmentAtomicRows();
  expect(after[0]).toEqual(before[0]);
  expect(after[1]).toEqual(before[1]);
  const next = await new ContextService(db, { now: f.p.now }).prepare(owner, {
    scope: "work",
    task: "【合成】修订后独立支撑",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error("context");
  expect(next.context.selectedRefs).toContainEqual(f.command.future);
  expect(JSON.stringify(next)).toContain(registered.supportId);
  expect(
    (
      await new ContextService(db, { now: f.p.now }).validate(
        owner,
        f.command.input.context,
      )
    ).status,
  ).toBe("stale");
  const count = f.fetcher.mock.calls.length;
  expect((await f.supportService().register(owner, f.command)).purpose).toBe(
    "history_locator_only",
  );
  expect(f.fetcher.mock.calls.length).toBe(count);
  const row = (
    await db.query<{ data: unknown }>(
      "SELECT data FROM pcl_amended_acceptance_supports",
    )
  ).rows[0];
  expect(JSON.stringify(row.data)).not.toContain("originalBase64");
  expect(JSON.stringify(row.data)).not.toContain(
    f.command.input.context.freshnessToken,
  );
});
it.each([
  "session",
  "cancel",
  "deadline",
  "epoch",
  "context",
  "raw",
  "floor",
  "control",
  "future",
  "event",
  "newProof",
  "newMetadata",
  "history",
  "unrelatedControl",
])(
  "amended support final %s fault rolls back preparation, publication and new qualification",
  async (fault) => {
    const f = await amendedSupportFixture(),
      controller = new AbortController();
    let fired = false;
    const before = await amendmentAtomicRows();
    const service = f.supportService({
      reauthorize: async (tx) => {
        if (
          fired ||
          !(
            await tx.query(
              "SELECT 1 FROM pcl_amended_acceptance_supports WHERE status='registered'",
            )
          ).rows.length
        )
          return;
        fired = true;
        if (fault === "session")
          throw new DomainError(401, "合成会话到期", "synthetic_session");
        if (fault === "cancel") controller.abort();
        if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
        const sql: Record<string, string> = {
          epoch: "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1",
          context: "UPDATE pcl_context_reads SET token_hash='changed'",
          raw: "UPDATE pcl_acceptance_amendment_sources SET issuer_id='changed'",
          floor:
            "UPDATE pcl_handover_business_replays SET digest=repeat('a',64)",
          control: "UPDATE pcl_handover_source_controls SET revoked=true",
          future:
            "UPDATE pcl_objects SET commit_sequence=commit_sequence+1 WHERE revision=2",
          event:
            "UPDATE pcl_objects SET superseded=true WHERE id IN (SELECT id FROM pcl_acceptance_amendment_effects)",
          newProof:
            "UPDATE pcl_amended_acceptance_supports SET data=jsonb_set(data,'{rounds,0,authority}','\"changed\"')",
          newMetadata:
            "UPDATE pcl_amended_acceptance_supports SET history_key=repeat('a',64)",
          history:
            "UPDATE pcl_acceptance_amendment_consumptions SET command_hash=repeat('a',64)",
          unrelatedControl:
            "UPDATE pcl_handover_source_controls SET checked_at=checked_at+interval '1 millisecond' WHERE control_key NOT IN (SELECT source_evidence->0->'controls'->'authority'->>'key' FROM pcl_objects WHERE id IN (SELECT id FROM pcl_acceptance_amendment_effects))",
        };
        if (sql[fault]) await tx.query(sql[fault]);
      },
    });
    await expect(
      service.register(owner, f.command, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it.each([
  "original",
  "holder",
  "authorizer",
  "oldEvent",
  "F2",
  "oldFloor",
  "oldRevoke",
  "newRevoke",
  "rawTombstone",
  "effectTombstone",
  "oldSignatureExpiry",
  "duplicateLedger",
])(
  "amended support refuses %s as a negative state before any new root request",
  async (fault) => {
    const f = await amendedSupportFixture();
    f.fetcher.mockClear();
    const ids = {
      original: f.c.input.target.objectId,
      holder: f.c.input.member.objectId,
      authorizer: f.bindingInput.authorizer.record.id,
      oldEvent: f.bindingInput.original.comparison.event.id,
      F2: f.c.future.objectId,
    };
    if (fault in ids)
      await db.query("UPDATE pcl_objects SET superseded=true WHERE id=$1", [
        ids[fault as keyof typeof ids],
      ]);
    if (fault === "oldFloor")
      await db.query(
        "UPDATE pcl_handover_business_replays SET digest=repeat('a',64)",
      );
    if (fault === "oldRevoke" || fault === "newRevoke")
      await db.query(
        `UPDATE pcl_handover_source_controls SET revoked=true WHERE control_key ${fault === "newRevoke" ? "IN" : "NOT IN"}(SELECT source_evidence->0->'controls'->'authority'->>'key' FROM pcl_objects WHERE id IN(SELECT id FROM pcl_acceptance_amendment_effects))`,
      );
    if (fault === "rawTombstone" || fault === "effectTombstone")
      await db.query(
        "INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) SELECT owner_id,dataset_id,$1," +
          (fault === "rawTombstone" ? "source_id" : "id") +
          " FROM pcl_acceptance_amendment_effects",
        [fault === "rawTombstone" ? "amendment_source" : "amendment_effect"],
      );
    if (fault === "oldSignatureExpiry")
      f.p.setNow(Date.parse(f.p.payload.expiresAt));
    if (fault === "duplicateLedger")
      await db.query(
        "INSERT INTO pcl_acceptance_amendment_consumptions SELECT owner_id,repeat('d',64),repeat('e',64),command_hash,dataset_id,scope,source_id,event_id,future_id,status FROM pcl_acceptance_amendment_consumptions",
      );
    const refreshed = await new ContextService(db, { now: f.p.now }).prepare(
      owner,
      { scope: "work", task: "【合成】负面状态的新读取", budget: 100000 },
    );
    if (refreshed.status !== "prepared") throw Error("context");
    f.command.input.context = readRef(refreshed.context);
    await expect(
      f.supportService().register(owner, f.command),
    ).rejects.toBeDefined();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(
      (await db.query("SELECT 1 FROM pcl_amended_acceptance_supports")).rows,
    ).toHaveLength(0);
  },
);
it("amended support keeps first-root 30 second support separate from its 10 second registration and cannot extend the old consumption", async () => {
  const f = await amendedSupportFixture(),
    started = f.p.now().getTime(),
    old = (await db.query("SELECT data FROM pcl_acceptance_amendment_effects"))
      .rows;
  f.fetcher.mockClear();
  f.change((_e, n) => {
    if (n === 2) f.p.setNow(started + 1000);
  });
  const r = await f.supportService().register(owner, f.command);
  if (!("validUntil" in r) || typeof r.validUntil !== "string")
    throw Error("register");
  expect(Date.parse(r.validUntil)).toBe(started + 30000);
  expect(
    (await db.query("SELECT data FROM pcl_acceptance_amendment_effects")).rows,
  ).toEqual(old);
  const challenges = f.fetcher.mock.calls.map(
    (call) => JSON.parse(String(call[1]!.body)).challenge,
  );
  expect(new Set(challenges).size).toBe(4);
  f.p.setNow(started + 11000);
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        f.c.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(true);
  f.p.setNow(Date.parse(r.validUntil));
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        f.c.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(false);
  const calls = f.fetcher.mock.calls.length;
  expect((await f.supportService().register(owner, f.command)).purpose).toBe(
    "history_locator_only",
  );
  expect(f.fetcher.mock.calls.length).toBe(calls);
});
it.each(["explicit", "parent", "capture"])(
  "amended support %s deletion clears retagged proof copies and retains only minimal deleted command locators",
  async (kind) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    await db.query(
      "INSERT INTO pcl_amended_acceptance_supports SELECT owner_id,'synthetic-other','amended_support_copy',scope,'copy-key',input_hash,'copy-source',repeat('a',64),event_id,future_id,repeat('b',64),repeat('c',64),status,jsonb_set(jsonb_set(data,'{originalDigest}',to_jsonb(repeat('d',64))),'{payloadDigest}',to_jsonb(repeat('e',64))) FROM pcl_amended_acceptance_supports",
    );
    const port = new PortabilityService(db, { now: f.p.now }),
      before = await port.export(owner);
    if (kind === "explicit") await f.service().delete(owner, f.c.sourceId, 1);
    if (kind === "parent") await f.s.delete(owner, f.sourceId, 1);
    if (kind === "capture")
      await new MemoryService(db).deleteCapture(
        owner,
        f.p.f.capture.entityId,
        randomUUID(),
      );
    expect(
      (
        await db.query(
          "SELECT status,data FROM pcl_amended_acceptance_supports",
        )
      ).rows,
    ).toEqual([
      { status: "deleted", data: null },
      { status: "deleted", data: null },
    ]);
    expect((await f.supportService().history(owner, f.command)).status).toBe(
      "deleted",
    );
    await expect(port.restore(owner, before)).rejects.toBeDefined();
  },
);
it("amended support authenticates a later explicit registration without rewriting Memory and never exports or restores the live Q", async () => {
  const f = await amendedSupportFixture();
  const first = await f.supportService().register(owner, f.command);
  if (!("validUntil" in first) || typeof first.validUntil !== "string")
    throw Error("register");
  f.p.setNow(Date.parse(first.validUntil));
  const cs = new ContextService(db, { now: f.p.now }),
    context = await cs.prepare(owner, {
      scope: "work",
      task: "【合成】再次明确核验",
      budget: 100000,
    });
  if (context.status !== "prepared") throw Error("context");
  f.fetcher.mockClear();
  f.version(2);
  const second = await f.supportService().register(owner, {
    ...f.command,
    input: { ...f.command.input, context: readRef(context.context) },
    idempotencyKey: randomUUID(),
  });
  expect(second.status).toBe("registered");
  expect(second.supportId).not.toBe(first.supportId);
  expect(f.fetcher).toHaveBeenCalledTimes(4);
  expect(
    (
      await db.query(
        "SELECT status FROM pcl_amended_acceptance_supports ORDER BY status",
      )
    ).rows,
  ).toEqual([{ status: "registered" }, { status: "retired" }]);
  const port = new PortabilityService(db, { now: f.p.now }),
    bundle = await port.export(owner),
    zip = encodePortableZip(bundle),
    decoded = decodePortableZip(zip),
    parsed = parseBundle(decoded, limits);
  expect(parsed.manifest.schema_version).toBe(33);
  expect(JSON.stringify(parsed.records)).not.toContain(second.supportId);
  validateClosure(parsed.records, parsed.files, parsed.manifest);
  const before = (
    await db.query("SELECT * FROM pcl_amended_acceptance_supports ORDER BY id")
  ).rows;
  expect((await port.restore(owner, decoded)).status).toBe("lifecycle_pending");
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_amended_acceptance_supports ORDER BY id",
      )
    ).rows,
  ).toEqual(before);
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        f.c.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(true);
});
it("amended support four contenders register a single Q and exact command history never initiates authentication", async () => {
  const f = await amendedSupportFixture();
  f.fetcher.mockClear();
  const miss = await f.supportService().history(owner, f.command);
  expect(miss.status).toBe("history_not_found");
  expect(miss.requestStillMayBeInFlight).toBe(true);
  expect(f.fetcher).not.toHaveBeenCalled();
  const results = await Promise.allSettled(
    Array.from({ length: 4 }, () =>
      f.supportService().register(owner, f.command),
    ),
  );
  expect(
    results.filter(
      (r) => r.status === "fulfilled" && r.value.status === "registered",
    ),
  ).toHaveLength(1);
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_amended_acceptance_supports WHERE status='registered'",
      )
    ).rows,
  ).toHaveLength(1);
  await expect(
    f.supportService().history(owner, {
      ...f.command,
      input: { ...f.command.input, scope: "personal" },
    }),
  ).rejects.toMatchObject({ code: "amended_support_command_conflict" });
});

it("amended support current read refuses ambiguous active locators even when a copy changes source and history", async () => {
  const f = await amendedSupportFixture();
  await f.supportService().register(owner, f.command);
  const memory = new MemoryService(db, { now: f.p.now });
  expect(
    (await memory.getMemory(owner, f.c.future.objectId)).dependenciesValid,
  ).toBe(true);
  await db.query(
    "INSERT INTO pcl_amended_acceptance_supports SELECT owner_id,dataset_id,'ambiguous-copy',scope,'ambiguous-key',input_hash,'different-source',repeat('a',64),event_id,future_id,original_digest,payload_digest,status,data FROM pcl_amended_acceptance_supports",
  );
  expect(
    (await memory.getMemory(owner, f.c.future.objectId)).dependenciesValid,
  ).toBe(false);
});
it.each(["proof", "expiry", "command", "epoch", "controlColumns"])(
  "amended support current %s tampering exits F2 without reinstating F1",
  async (fault) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    const memory = new MemoryService(db, { now: f.p.now });
    expect(
      (await memory.getMemory(owner, f.c.future.objectId)).dependenciesValid,
    ).toBe(true);
    const sql: Record<string, string> = {
      proof:
        "UPDATE pcl_amended_acceptance_supports SET data=jsonb_set(data,'{rounds,1,lifecycle}','\"changed\"')",
      expiry:
        "UPDATE pcl_amended_acceptance_supports SET data=jsonb_set(data,'{validUntil}',to_jsonb(to_char((data->>'validUntil')::timestamptz+interval '1 millisecond','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')))",
      command:
        "UPDATE pcl_amended_acceptance_supports SET input_hash=repeat('a',64)",
      epoch: "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1",
      controlColumns:
        "UPDATE pcl_handover_source_controls SET version=version+1",
    };
    await db.query(sql[fault]);
    const r = await memory.getMemory(owner, f.c.future.objectId);
    expect(r.revision).toBe(2);
    expect(r.dependenciesValid).toBe(false);
    expect(
      r.payload.kind === "future_item" && r.payload.amendment,
    ).toBeTruthy();
  },
);
it.each(["sameScope", "otherScope"])(
  "amended support normal %s publication retains the correct qualification boundary",
  async (kind) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    await new MemoryService(db, { now: f.p.now }).ingestCapture(owner, {
      streamId: randomUUID(),
      sequence: 0,
      scope: kind === "sameScope" ? "work" : "personal",
      speaker: "user",
      occurredAt: f.p.iso(),
      text: "【合成】另一条记录",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await db.query("SELECT status FROM pcl_amended_acceptance_supports"))
        .rows,
    ).toEqual([{ status: kind === "sameScope" ? "retired" : "registered" }]);
    expect(
      (
        await new MemoryService(db, { now: f.p.now }).getMemory(
          owner,
          f.c.future.objectId,
        )
      ).dependenciesValid,
    ).toBe(kind === "otherScope");
  },
);
it("amended support new Q changes the material basis and requires another permitted reader to obtain a new Context", async () => {
  const f = await amendedSupportFixture();
  await f.supportService().register(owner, f.command);
  const cs = new ContextService(db, { now: f.p.now }),
    reader = {
      ...owner,
      clientId: "synthetic-amended-reader",
      operations: ["read", "propose"] as Actor["operations"],
    };
  const current = await cs.prepare(reader, {
    scope: "work",
    task: "【合成】按修订条款交付",
    budget: 100000,
  });
  if (current.status !== "prepared") throw Error("context");
  const outcome = await new OutcomeService(db, { now: f.p.now }).record(
    reader,
    {
      scope: "work",
      context: readRef(current.context),
      target: f.command.future,
      operationId: randomUUID(),
      kind: "generated_artifact",
      artifact: { title: "【合成】条款成果", text: "合成草稿" },
      idempotencyKey: randomUUID(),
    },
  );
  const ownerRead = await cs.prepare(owner, {
    scope: "work",
    task: "【合成】明确再次核验",
    budget: 100000,
  });
  if (ownerRead.status !== "prepared") throw Error("context");
  const newer = await f.supportService().register(owner, {
    ...f.command,
    input: { ...f.command.input, context: readRef(ownerRead.context) },
    idempotencyKey: randomUUID(),
  });
  expect(newer.status).toBe("registered");
  expect((await cs.validate(reader, readRef(current.context))).status).toBe(
    "stale",
  );
  const next = await cs.prepare(reader, {
    scope: "work",
    task: "【合成】重新取得当前条款",
    budget: 100000,
  });
  if (next.status !== "prepared") throw Error("context");
  expect(
    next.context.outcomes.find((o) => o.outcomeId === outcome.outcomeId)
      ?.validity,
  ).toBe("needs_recheck");
  expect(JSON.stringify(next.context)).toContain(newer.supportId);
  const small = await cs.prepare(owner, {
    scope: "work",
    task: "【合成】容量不足",
    budget: 200,
  });
  if (small.status !== "prepared") throw Error("context");
  expect(small.context.coverage).toBe("insufficient_budget");
  expect(small.context.selectedRefs).toEqual([]);
});
it.each(["delete", "naturalExpiry"])(
  "amended support actual SQL session %s after preparation rolls back the qualification and normal publication",
  async (fault) => {
    vi.useRealTimers();
    const f = await amendedSupportFixture(),
      cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      request = new Request("https://synthetic.example.test/", {
        headers: { Cookie: cookie },
      }),
      before = await amendmentAtomicRows(),
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    let fired = false;
    await expect(
      f
        .supportService({
          reauthorize: async (tx) => {
            if (
              !fired &&
              (
                await tx.query(
                  "SELECT 1 FROM pcl_amended_acceptance_supports WHERE status='registered'",
                )
              ).rows.length
            ) {
              fired = true;
              if (fault === "delete")
                await tx.query("DELETE FROM sessions WHERE user_id=$1", [
                  owner.ownerId,
                ]);
              else {
                const initial = (
                  await tx.query<{ valid: boolean }>(
                    "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS valid",
                    [owner.ownerId],
                  )
                ).rows[0];
                expect(initial.valid).toBe(true);
                await new Promise((resolve) => setTimeout(resolve, 100));
                expect(
                  (
                    await tx.query(
                      "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
                      [owner.ownerId],
                    )
                  ).rows[0],
                ).toEqual({ transaction_valid: true, actually_valid: false });
              }
            }
            if (!(await getSessionUser(tx, request)))
              throw new DomainError(401, "合成会话已到期", "session_invalid");
          },
        })
        .register(owner, f.command),
    ).rejects.toMatchObject({ status: 401 });
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
  },
);
it.each(["revoked", "role", "secondVersion"])(
  "amended support independently rejects fresh %s root material without a Q or second effect",
  async (fault) => {
    const f = await amendedSupportFixture();
    f.fetcher.mockClear();
    f.change((e, n) => {
      const data = (
        e.payload.plane === "authority"
          ? amendmentAuthoritySchema
          : amendmentLifecycleSchema
      ).parse(e.payload.data);
      if (fault === "revoked" && n === 1)
        e.payload.data = { ...data, revoked: true };
      if (fault === "role" && n === 3 && "bindings" in data)
        e.payload.data = {
          ...data,
          bindings: data.bindings.map((b, i) =>
            i === 0 ? { ...b, principalId: "different-authorizer" } : b,
          ),
        };
      if (fault === "secondVersion" && n === 3 && "revision" in data)
        e.payload.data = { ...data, revision: data.revision + 1 };
    });
    await expect(
      f.supportService().register(owner, f.command),
    ).rejects.toBeDefined();
    expect(f.fetcher.mock.calls.length).toBeGreaterThan(0);
    expect(
      (await db.query("SELECT * FROM pcl_amended_acceptance_supports")).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_acceptance_amendment_consumptions"))
        .rows,
    ).toHaveLength(1);
  },
);
it.each([1023, 1024])(
  "amended support shares the complete owner history capacity at %s without trimming deleted rows",
  async (count) => {
    const f = await amendedSupportFixture();
    await db.query(
      "INSERT INTO pcl_amended_acceptance_supports(owner_id,dataset_id,id,scope,command_key,input_hash,source_id,history_key,event_id,future_id,original_digest,payload_digest,status,data) SELECT $1,'older-dataset','old-'||n,'personal','old-key-'||n,repeat('a',64),'old-source',repeat('b',64),'old-event','old-future',repeat('c',64),repeat('d',64),'deleted',NULL FROM generate_series(1,$2) n",
      [owner.ownerId, count],
    );
    if (count === 1024)
      await expect(
        f.supportService().register(owner, f.command),
      ).rejects.toMatchObject({ code: "amended_support_limit" });
    else
      expect((await f.supportService().register(owner, f.command)).status).toBe(
        "registered",
      );
    expect(
      Number(
        (
          await db.query<{ n: string }>(
            "SELECT count(*) AS n FROM pcl_amended_acceptance_supports",
          )
        ).rows[0].n,
      ),
    ).toBe(1024);
    expect(
      (
        await db.query(
          "SELECT 1 FROM pcl_amended_acceptance_supports WHERE status='deleted'",
        )
      ).rows,
    ).toHaveLength(count);
  },
);
it("amended support includes existing retired acceptance qualifications in the shared owner limit", async () => {
  const f = await amendedSupportFixture();
  await db.query(
    "INSERT INTO pcl_acceptance_supports(owner_id,dataset_id,id,scope,command_key,input_hash,issuer_id,source_id,event_id,future_id,status,data) SELECT $1,'default','old-'||n,'personal','old-key-'||n,repeat('a',64),'issuer','source','event','future','retired','{}'::jsonb FROM generate_series(1,1024) n",
    [owner.ownerId],
  );
  await expect(
    f.supportService().register(owner, f.command),
  ).rejects.toMatchObject({ code: "amended_support_limit" });
  expect(
    (await db.query("SELECT 1 FROM pcl_amended_acceptance_supports")).rows,
  ).toHaveLength(0);
});
it.each(["cancel", "expire", "setChanged"])(
  "amended support final asynchronous route %s cannot commit a partial qualification",
  async (fault) => {
    const f = await amendedSupportFixture(),
      before = await amendmentAtomicRows(),
      controller = new AbortController();
    let armed = false,
      fired = false;
    await expect(
      f
        .supportService({
          reauthorize: async (tx) => {
            if (
              armed ||
              !(
                await tx.query(
                  "SELECT 1 FROM pcl_amended_acceptance_supports WHERE status='registered'",
                )
              ).rows.length
            )
              return;
            armed = true;
            const query = tx.query.bind(tx);
            tx.query = async <T>(sql: string, params?: unknown[]) => {
              const r = await query<T>(sql, params);
              if (
                !fired &&
                sql.includes("FROM pcl_owner_routes") &&
                sql.includes("FOR UPDATE")
              ) {
                fired = true;
                if (fault === "cancel") controller.abort();
                if (fault === "expire") f.p.setNow(f.p.now().getTime() + 10000);
                if (fault === "setChanged")
                  await query(
                    "UPDATE pcl_amended_acceptance_supports SET input_hash=repeat('a',64)",
                  );
              }
              return r;
            };
          },
        })
        .register(owner, f.command, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it("amended support requires an explicit owner command and a live session callback before networking", async () => {
  const f = await amendedSupportFixture();
  f.fetcher.mockClear();
  for (const extra of [
    { sourceId: f.c.sourceId },
    { preview: {} },
    { originalBase64: f.request.originalBase64 },
    { supportId: "borrowed" },
    { permission: "write" },
  ])
    await expect(
      f.supportService().register(owner, { ...f.command, ...extra }),
    ).rejects.toBeDefined();
  for (const actor of [
    { ...owner, clientId: "synthetic-agent" },
    { ...owner, grantId: "borrowed" },
    { ...owner, scopes: ["work"] },
  ])
    await expect(
      f.supportService().register(actor, f.command),
    ).rejects.toMatchObject({ status: 403 });
  await expect(
    new AmendedAcceptanceSupportService(db, {
      now: f.p.now,
      env: f.env,
      fetch: f.fetcher,
    }).register(owner, f.command),
  ).rejects.toMatchObject({ status: 503 });
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("amended support clips its new window to the original Context without moving the consumed ten second frame", async () => {
  const f = await amendedSupportFixture(),
    started = f.p.now().getTime(),
    cs = new ContextService(db, { now: f.p.now, ttlMs: 20000 }),
    context = await cs.prepare(owner, {
      scope: "work",
      task: "【合成】较短读取窗口",
      budget: 100000,
    });
  if (context.status !== "prepared") throw Error("context");
  const r = await f.supportService().register(owner, {
    ...f.command,
    input: { ...f.command.input, context: readRef(context.context) },
  });
  if (!("validUntil" in r) || typeof r.validUntil !== "string")
    throw Error("register");
  expect(Date.parse(r.validUntil)).toBe(started + 20000);
});
it("amended support rejects operation clock rollback between fresh root requests", async () => {
  const f = await amendedSupportFixture(),
    started = f.p.now().getTime();
  f.fetcher.mockClear();
  f.change((_e, n) => {
    if (n === 1) f.p.setNow(started + 2000);
    if (n === 2) f.p.setNow(started + 1000);
  });
  await expect(
    f.supportService().register(owner, f.command),
  ).rejects.toBeDefined();
  expect(
    (await db.query("SELECT 1 FROM pcl_amended_acceptance_supports")).rows,
  ).toHaveLength(0);
});
it.each(["originalPerson", "captureCurrent"])(
  "amended support exact transitive %s history cannot be rewritten under an unchanged revision",
  async (fault) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    const memory = new MemoryService(db, { now: f.p.now });
    expect(
      (await memory.getMemory(owner, f.c.future.objectId)).dependenciesValid,
    ).toBe(true);
    if (fault === "originalPerson")
      await db.query(
        "UPDATE pcl_objects SET payload=jsonb_set(payload,'{confidence,reasons}','[\"changed without a revision\"]'::jsonb) WHERE id=$1",
        [f.bindingInput.original.comparison.originalResponsible.id],
      );
    else
      await db.query(
        "UPDATE pcl_captures SET data=jsonb_set(data,'{text}',to_jsonb((data->>'text')||'【合成】同版额外正文')) WHERE id=$1",
        [f.p.f.capture.entityId],
      );
    expect(
      (await memory.getMemory(owner, f.c.future.objectId)).dependenciesValid,
    ).toBe(false);
  },
);
it.each(["explicit", "parent", "capture"])(
  "amended support %s deletion rejects a final callback reinsertion whose outer locators and digests were all retagged",
  async (kind) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    const before = await amendmentAtomicRows(),
      proof = (
        await db.query<{ data: unknown }>(
          "SELECT data FROM pcl_amended_acceptance_supports",
        )
      ).rows[0].data;
    let fired = false;
    const insert = async (tx: Database) => {
      if (
        fired ||
        !(
          await tx.query(
            "SELECT 1 FROM pcl_amended_acceptance_supports WHERE status='deleted'",
          )
        ).rows.length
      )
        return;
      fired = true;
      await tx.query(
        "INSERT INTO pcl_amended_acceptance_supports(owner_id,dataset_id,id,scope,command_key,input_hash,source_id,history_key,event_id,future_id,original_digest,payload_digest,status,data) VALUES($1,'different-dataset','last-copy','work','last-copy-key',repeat('a',64),'different-source',repeat('b',64),'different-event','different-future',repeat('c',64),repeat('d',64),'retired',jsonb_set(jsonb_set($2::jsonb,'{originalDigest}',to_jsonb(repeat('e',64))),'{payloadDigest}',to_jsonb(repeat('f',64))))",
        [owner.ownerId, JSON.stringify(proof)],
      );
    };
    if (kind === "explicit")
      await expect(
        f.service(insert).delete(owner, f.c.sourceId, 1),
      ).rejects.toBeDefined();
    if (kind === "parent")
      await expect(
        new BusinessSourceService(db, {
          now: f.p.now,
          reauthorize: insert,
        }).delete(owner, f.sourceId, 1),
      ).rejects.toBeDefined();
    if (kind === "capture") {
      const wrap = (target: Database): Database =>
        new Proxy(target, {
          get(t, k) {
            if (k === "transaction")
              return async (fn: (tx: Database) => Promise<unknown>) =>
                t.transaction((tx) => fn(wrap(tx)));
            if (k === "query")
              return async (...args: Parameters<Database["query"]>) => {
                const r = await t.query(...args);
                if (String(args[0]).includes("INSERT INTO pcl_jobs"))
                  await insert(t);
                return r;
              };
            const v = Reflect.get(t, k);
            return typeof v === "function" ? v.bind(t) : v;
          },
        });
      await expect(
        new MemoryService(wrap(db), { now: f.p.now }).deleteCapture(
          owner,
          f.p.f.capture.entityId,
          randomUUID(),
        ),
      ).rejects.toBeDefined();
    }
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);

it.each(["ownerId", "datasetId", "scope"])(
  "amended support owner entry history rejects exact event query %s mismatch",
  async (field) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    expect((await f.supportService().history(owner, f.command)).status).toBe(
      "history_found",
    );
    f.fetcher.mockClear();
    await db.query(
      "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,$3::text[],to_jsonb('different-binding'::text)) WHERE owner_id=$1 AND object_id=$2 AND revision=1",
      [
        owner.ownerId,
        (
          await db.query<{ event_id: string }>(
            "SELECT event_id FROM pcl_amended_acceptance_supports",
          )
        ).rows[0].event_id,
        ["sourceEvidence", "0", "query", field],
      ],
    );
    await expect(
      f.supportService().history(owner, f.command),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

const amendedSupportEntry = "register-amended-acceptance-support";
const amendedSupportHistoryEntry = "amended-acceptance-support-history";
function amendedSupportEntryDatabase(
  afterRegistered: (tx: Database) => Promise<void>,
) {
  let fired = false;
  const wrap = (target: Database): Database =>
    new Proxy(target, {
      get(t, k) {
        if (k === "transaction")
          return async (fn: (tx: Database) => Promise<unknown>) =>
            t.transaction((tx) => fn(wrap(tx)));
        if (k === "query")
          return async (...args: Parameters<Database["query"]>) => {
            const r = await t.query(...args);
            if (
              !fired &&
              String(args[0]).startsWith(
                "UPDATE pcl_amended_acceptance_supports SET status='registered'",
              )
            ) {
              fired = true;
              await afterRegistered(t);
            }
            return r;
          };
        const v = Reflect.get(t, k);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  return { db: wrap(db), fired: () => fired };
}
it("amended support owner entry enforces exact schema and body limits, registers independently and locates expired or deleted commands without roots", async () => {
  const f = await amendedSupportFixture();
  amendmentHttpSetup(f);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    f.fetcher.mockClear();
    for (const suffix of [amendedSupportEntry, amendedSupportHistoryEntry]) {
      expect((await amendmentHttpSend("", suffix, f.command)).status).toBe(401);
      for (const extra of [
        "sourceId",
        "preview",
        "Q",
        "originalBase64",
        "roots",
        "permission",
      ])
        expect(
          (
            await amendmentHttpSend(cookie, suffix, {
              ...f.command,
              [extra]: "not-permission",
            })
          ).status,
        ).toBe(400);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...f.command,
            future: { ...f.command.future, revision: 1 },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...f.command,
            effect: "register_existing_acceptance_support",
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...f.command,
            idempotencyKey: "x".repeat(33000),
          })
        ).status,
      ).toBe(413);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...f.command,
            input: { ...f.command.input, writeEpoch: 2 },
          })
        ).status,
      ).toBe(409);
    }
    const before = await amendmentAtomicRows();
    const missing = await amendmentHttpSend(
      cookie,
      amendedSupportHistoryEntry,
      f.command,
    );
    expect(missing.status).toBe(200);
    expect(await missing.json()).toMatchObject({
      status: "history_not_found",
      commandHash: hash(f.command),
      future: f.command.future,
      requestStillMayBeInFlight: true,
    });
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
    const response = await amendmentHttpSend(
      cookie,
      amendedSupportEntry,
      f.command,
    );
    expect(response.status).toBe(200);
    const saved = await response.json();
    expect(saved).toMatchObject({
      status: "registered",
      purpose: "amended_effect_current_support_only",
      commandHash: hash(f.command),
      future: f.command.future,
      qualificationRegistered: true,
      currentTermsInstalled: false,
      permission: "none",
      canApply: false,
    });
    expect(saved.supportId).toMatch(/^amended_support_/);
    expect(Date.parse(saved.validUntil)).toBeGreaterThan(
      Date.parse(saved.registeredAt),
    );
    expect(JSON.stringify(saved)).not.toContain("rounds");
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    f.fetcher.mockClear();
    vi.setSystemTime(new Date(Date.parse(saved.validUntil) + 1));
    for (const suffix of [amendedSupportEntry, amendedSupportHistoryEntry]) {
      const found = await amendmentHttpSend(cookie, suffix, f.command);
      expect(found.status).toBe(200);
      expect(await found.json()).toMatchObject({
        status: "history_found",
        supportId: saved.supportId,
        commandHash: saved.commandHash,
        future: saved.future,
        registeredAt: saved.registeredAt,
        validUntil: saved.validUntil,
        qualificationRegistered: false,
        currentTermsInstalled: false,
      });
    }
    expect(
      (
        await amendmentHttpSend(cookie, amendedSupportHistoryEntry, {
          ...f.command,
          input: {
            ...f.command.input,
            context: {
              ...f.command.input.context,
              freshnessToken: "x".repeat(43),
            },
          },
        })
      ).status,
    ).toBe(409);
    await f.service().delete(owner, f.c.sourceId, 1);
    const removed = await amendmentHttpSend(
      cookie,
      amendedSupportHistoryEntry,
      f.command,
    );
    expect(removed.status).toBe(200);
    const deleted = await removed.json();
    expect(deleted).toMatchObject({
      status: "deleted",
      supportId: saved.supportId,
      commandHash: saved.commandHash,
      sourceId: saved.sourceId,
      historyKey: saved.historyKey,
      eventId: saved.eventId,
    });
    expect(deleted).not.toHaveProperty("registeredAt");
    expect(deleted).not.toHaveProperty("validUntil");
    expect(f.fetcher).not.toHaveBeenCalled();
    await db.query("UPDATE users SET email_verified_at=NULL WHERE id=$1", [
      owner.ownerId,
    ]);
    for (const suffix of [amendedSupportEntry, amendedSupportHistoryEntry])
      expect((await amendmentHttpSend(cookie, suffix, f.command)).status).toBe(
        403,
      );
  } finally {
    amendmentHttpCleanup();
  }
});
it.each(["delete", "expire", "unverify", "cancel", "deadline"])(
  "amended support owner entry rolls back Q and publication on actual post-write %s",
  async (fault) => {
    const f = await amendedSupportFixture(),
      before = await amendmentAtomicRows(),
      controller = new AbortController();
    amendmentHttpSetup(f);
    f.fetcher.mockClear();
    try {
      const cookie = sessionCookie(
          await createSession(db, owner.ownerId),
        ).split(";")[0],
        sessions = (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows;
      const injected = amendedSupportEntryDatabase(async (tx) => {
        if (fault === "delete")
          await tx.query("DELETE FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ]);
        if (fault === "expire")
          await tx.query(
            "UPDATE sessions SET expires_at=clock_timestamp()-interval '1 millisecond' WHERE user_id=$1",
            [owner.ownerId],
          );
        if (fault === "unverify")
          await tx.query(
            "UPDATE users SET email_verified_at=NULL WHERE id=$1",
            [owner.ownerId],
          );
        if (fault === "cancel") controller.abort();
        if (fault === "deadline")
          vi.setSystemTime(new Date(f.p.now().getTime() + 10000));
      });
      const response = await amendmentHttpSend(
        cookie,
        amendedSupportEntry,
        f.command,
        injected.db,
        controller.signal,
      );
      expect(injected.fired()).toBe(true);
      if (fault === "cancel") expect(response.status).not.toBe(200);
      else
        expect(response.status).toBe(
          fault === "unverify" ? 403 : fault === "deadline" ? 409 : 401,
        );
      expect(f.fetcher).toHaveBeenCalledTimes(4);
      expect(await amendmentAtomicRows()).toEqual(before);
      expect(
        (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual(sessions);
      expect(
        (
          await db.query("SELECT email_verified_at FROM users WHERE id=$1", [
            owner.ownerId,
          ])
        ).rows[0].email_verified_at,
      ).not.toBeNull();
    } finally {
      amendmentHttpCleanup();
    }
  },
);
it("amended support owner entry rejects natural SQL session expiry after actual INSERT without mocking Date", async () => {
  vi.useRealTimers();
  const f = await amendmentReviewFixture(undefined, true),
    stored = await f.service().store(owner, amendmentStoreCommand(f));
  if (!stored.sourceId) throw Error("stored source missing");
  const consumeCommand = {
    input: f.request.input,
    future: f.request.future,
    sourceId: stored.sourceId,
    effect: "consume_same_holder_terms_amendment" as const,
    idempotencyKey: randomUUID(),
  };
  const consumed = await f.service().consume(owner, consumeCommand);
  if (
    consumed.status !== "consumed" ||
    !("validUntil" in consumed) ||
    !consumed.validUntil
  )
    throw Error("effect missing");
  await new Promise((resolve) =>
    setTimeout(
      resolve,
      Math.max(0, Date.parse(consumed.validUntil) - Date.now() + 2),
    ),
  );
  const context = await new ContextService(db).prepare(owner, {
    scope: "work",
    task: "【合成】真实钟新支撑入口",
    budget: 100000,
  });
  if (context.status !== "prepared") throw Error("context missing");
  const command = {
    input: { ...f.request.input, context: readRef(context.context) },
    future: { objectId: f.request.future.objectId, revision: 2 as const },
    effect: "register_amended_acceptance_support" as const,
    idempotencyKey: randomUUID(),
  };
  f.change((e) => {
    const at = new Date().toISOString(),
      until = new Date(Date.now() + 30000).toISOString();
    e.payload.issuedAt = at;
    e.payload.expiresAt = until;
    const data = (
      e.payload.plane === "authority"
        ? amendmentAuthoritySchema
        : amendmentLifecycleSchema
    ).parse(e.payload.data);
    e.payload.data = { ...data, checkedAt: at, validUntil: until };
  });
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.fetcher);
  f.fetcher.mockClear();
  try {
    const before = await amendmentAtomicRows(),
      cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    const injected = amendedSupportEntryDatabase(async (tx) => {
      expect(
        (
          await tx.query(
            "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS initially_valid",
            [owner.ownerId],
          )
        ).rows[0],
      ).toMatchObject({ initially_valid: true });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
            [owner.ownerId],
          )
        ).rows[0],
      ).toEqual({ transaction_valid: true, actually_valid: false });
    });
    const response = await amendmentHttpSend(
      cookie,
      amendedSupportEntry,
      command,
      injected.db,
    );
    expect(injected.fired()).toBe(true);
    expect(response.status).toBe(401);
    expect(f.fetcher).toHaveBeenCalledTimes(4);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
  } finally {
    amendmentHttpCleanup();
  }
});
it.each(["agent", "grant", "scope", "readOnly"])(
  "amended support owner entry service refuses %s before roots",
  async (kind) => {
    const f = await amendedSupportFixture();
    f.fetcher.mockClear();
    const actor = {
      ...owner,
      ...(kind === "agent"
        ? { clientId: "synthetic-agent" }
        : kind === "grant"
          ? { grantId: "synthetic-grant" }
          : kind === "scope"
            ? { scopes: ["work"] }
            : { operations: ["read"] }),
    } as Actor;
    await expect(
      f.supportService().register(actor, f.command),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      f.supportService().history(actor, f.command),
    ).rejects.toMatchObject({ status: 403 });
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each(["ledger", "snapshot", "cancel", "deadline"])(
  "amended support owner entry history refuses a final asynchronous route %s change",
  async (fault) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    const before = await amendmentAtomicRows(),
      controller = new AbortController();
    let fired = false;
    const originalRoute = ownerRouting.requireOwnerRoute;
    const spy = vi
      .spyOn(ownerRouting, "requireOwnerRoute")
      .mockImplementation(async (...args) => {
        const route = await originalRoute(...args);
        if (!fired && args[4]) {
          fired = true;
          if (fault === "ledger")
            await args[0].query(
              "UPDATE pcl_amended_acceptance_supports SET scope='personal' WHERE owner_id=$1",
              [owner.ownerId],
            );
          if (fault === "snapshot")
            await args[0].query(
              "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{value}',to_jsonb('changed'::text)) WHERE owner_id=$1 AND object_id=(SELECT event_id FROM pcl_amended_acceptance_supports LIMIT 1)",
              [owner.ownerId],
            );
          if (fault === "cancel") controller.abort();
          if (fault === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
        }
        return route;
      });
    try {
      await expect(
        f.supportService().history(owner, f.command, controller.signal),
      ).rejects.toBeDefined();
      expect(fired).toBe(true);
      expect(await amendmentAtomicRows()).toEqual(before);
    } finally {
      spy.mockRestore();
    }
  },
);
it.each(["query", "signature", "duplicateChallenge"])(
  "amended support owner entry history rejects stored four-root %s corruption without authentication requests",
  async (fault) => {
    const f = await amendedSupportFixture();
    await f.supportService().register(owner, f.command);
    f.fetcher.mockClear();
    const row = (
      await db.query<{
        id: string;
        data: { rounds: { authority: string; lifecycle: string }[] };
      }>("SELECT id,data FROM pcl_amended_acceptance_supports")
    ).rows[0];
    if (fault === "duplicateChallenge") row.data.rounds[1] = row.data.rounds[0];
    else {
      const e = JSON.parse(
        Buffer.from(row.data.rounds[0].authority, "base64").toString("utf8"),
      );
      if (fault === "query") e.payload.query.ownerId = "different-owner";
      else e.signature = "A".repeat(86);
      row.data.rounds[0].authority = Buffer.from(JSON.stringify(e)).toString(
        "base64",
      );
    }
    await db.query(
      "UPDATE pcl_amended_acceptance_supports SET data=$2::jsonb WHERE id=$1",
      [row.id, JSON.stringify(row.data)],
    );
    await expect(
      f.supportService().history(owner, f.command),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

it("amended support owner entry history rejects a substituted public connection with four self-signed roots", async () => {
  const f = await amendedSupportFixture();
  await f.supportService().register(owner, f.command);
  f.fetcher.mockClear();
  const row = (
      await db.query<{
        id: string;
        data: {
          connection: { controlPublicKey: string };
          rounds: { authority: string; lifecycle: string }[];
        };
      }>("SELECT id,data FROM pcl_amended_acceptance_supports")
    ).rows[0],
    key = generateKeyPairSync("ed25519");
  row.data.connection.controlPublicKey = key.publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  for (const round of row.data.rounds)
    for (const plane of ["authority", "lifecycle"] as const) {
      const envelope = JSON.parse(
        Buffer.from(round[plane], "base64").toString("utf8"),
      );
      envelope.signature = sign(
        null,
        amendmentControlSigningBytes(envelope.payload),
        key.privateKey,
      ).toString("base64url");
      round[plane] = Buffer.from(
        encodeAmendmentControlEnvelope(envelope),
      ).toString("base64");
    }
  await db.query(
    "UPDATE pcl_amended_acceptance_supports SET data=$2::jsonb WHERE id=$1",
    [row.id, JSON.stringify(row.data)],
  );
  await expect(
    f.supportService().history(owner, f.command),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.fetcher).not.toHaveBeenCalled();
});

async function exactWorkbenchControls() {
  return (
    await db.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(c) AS row FROM pcl_handover_source_controls c ORDER BY owner_id,issuer_id,plane,control_key",
    )
  ).rows.map((r) => r.row);
}
function amendedWorkbench(
  f: Awaited<ReturnType<typeof amendedSupportFixture>>,
  options: ConstructorParameters<typeof AmendedSupportWorkbenchService>[1] = {},
) {
  return new AmendedSupportWorkbenchService(db, {
    now: f.p.now,
    reauthorize: async () => {},
    ...options,
  });
}
it("amended workbench returns complete exact F2 and both original signatures after the first window without roots or writes", async () => {
  const f = await amendedSupportFixture(),
    service = amendedWorkbench(f),
    before = await amendmentAtomicRows();
  f.fetcher.mockClear();
  const choices = await service.choices(owner, { input: f.command.input });
  expect(choices.policyVersion).toBe("acceptance-amendment-support-effects-1");
  expect(amendedSupportChoicesResponseSchema.safeParse(choices).success).toBe(
    true,
  );
  if (choices.policyVersion !== "acceptance-amendment-support-effects-1")
    throw Error("choices");
  expect(choices.effects).toHaveLength(1);
  expect(choices.effects[0].future).toEqual(f.command.future);
  expect(choices).toMatchObject({
    ownerId: owner.ownerId,
    writeEpoch: f.command.input.writeEpoch,
    permission: "none",
    canApply: false,
    complete: true,
    qualificationRegistered: false,
  });
  const original = await service.original(owner, {
    input: f.command.input,
    future: f.command.future,
  });
  expect(amendedSupportOriginalResponseSchema.safeParse(original).success).toBe(
    true,
  );
  if (original.policyVersion !== "acceptance-amendment-support-original-1")
    throw Error("original");
  expect(original.amendment.originalBase64).toBe(f.request.originalBase64);
  expect(original.records.future.id).toBe(f.command.future.objectId);
  expect(original.records.future.revision).toBe(2);
  expect(original.records.prior.id).toBe(f.command.future.objectId);
  expect(original.records.prior.revision).toBe(1);
  expect(Object.keys(original.records)).toHaveLength(9);
  expect(original.originalAcceptance.originalBase64).not.toBe(
    original.amendment.originalBase64,
  );
  expect(
    (
      await new MemoryService(db, { now: f.p.now }).getMemory(
        owner,
        f.command.future.objectId,
      )
    ).dependenciesValid,
  ).toBe(false);
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(await amendmentAtomicRows()).toEqual(before);
});

it("amended workbench strict shared commands refuse extra authority, first versions and malformed context", async () => {
  const f = await amendedSupportFixture();
  for (const extra of [
    "effect",
    "preview",
    "sourceId",
    "originalBase64",
    "qualification",
    "idempotencyKey",
  ])
    expect(
      amendedSupportChoicesRequestSchema.safeParse({
        input: f.command.input,
        [extra]: "forbidden",
      }).success,
    ).toBe(false);
  expect(
    amendedSupportOriginalRequestSchema.safeParse({
      input: f.command.input,
      future: { ...f.command.future, revision: 1 },
    }).success,
  ).toBe(false);
  expect(
    amendedSupportChoicesRequestSchema.safeParse({
      input: {
        ...f.command.input,
        context: { ...f.command.input.context, freshnessToken: "short" },
      },
    }).success,
  ).toBe(false);
});
it.each(["agent", "grant", "scope", "readOnly", "noSession"])(
  "amended workbench refuses %s before roots or reads",
  async (kind) => {
    const f = await amendedSupportFixture(),
      before = await amendmentAtomicRows();
    f.fetcher.mockClear();
    const actor = {
      ...owner,
      ...(kind === "agent"
        ? { clientId: "synthetic-agent" }
        : kind === "grant"
          ? { grantId: "synthetic-grant" }
          : kind === "scope"
            ? { scopes: ["work"] }
            : kind === "readOnly"
              ? { operations: ["read"] }
              : {}),
    } as Actor;
    const service =
      kind === "noSession"
        ? new AmendedSupportWorkbenchService(db, { now: f.p.now })
        : amendedWorkbench(f);
    await expect(
      service.choices(actor, { input: f.command.input }),
    ).rejects.toMatchObject({ status: kind === "noSession" ? 503 : 403 });
    await expect(
      service.original(actor, {
        input: f.command.input,
        future: f.command.future,
      }),
    ).rejects.toMatchObject({ status: kind === "noSession" ? 503 : 403 });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it.each(["target", "member", "future", "epoch", "context"])(
  "amended workbench refuses exact %s mismatch without selecting another effect",
  async (kind) => {
    const f = await amendedSupportFixture(),
      before = await amendmentAtomicRows();
    f.fetcher.mockClear();
    const input = structuredClone(f.command.input),
      future = structuredClone(f.command.future);
    if (kind === "target" || kind === "member") input[kind].revision += 1;
    if (kind === "future") future.objectId = "mem_missing_amended_effect";
    if (kind === "epoch") input.writeEpoch += 1;
    if (kind === "context") input.context.freshnessToken = "x".repeat(43);
    await expect(
      amendedWorkbench(f).original(owner, { input, future }),
    ).rejects.toMatchObject({ status: kind === "context" ? 404 : 409 });
    if (kind === "target" || kind === "member")
      await expect(
        amendedWorkbench(f).choices(owner, { input }),
      ).rejects.toMatchObject({ status: 409 });
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it.each([
  "raw",
  "storedHistory",
  "consumption",
  "currentF2",
  "historicalF1",
  "control",
  "person",
  "capture",
])(
  "amended workbench rejects preexisting %s corruption without upgrading history to current permission",
  async (kind) => {
    const f = await amendedSupportFixture();
    if (kind === "raw")
      await db.query(
        "UPDATE pcl_acceptance_amendment_sources SET issuer_id='wrong-workbench-issuer'",
      );
    if (kind === "storedHistory")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET status='deleted'",
      );
    if (kind === "consumption")
      await db.query(
        "UPDATE pcl_acceptance_amendment_consumptions SET future_id='wrong-workbench-future'",
      );
    if (kind === "currentF2")
      await db.query(
        "UPDATE pcl_objects SET payload=jsonb_set(payload,'{subject}',to_jsonb('changed'::text)) WHERE id=$1",
        [f.command.future.objectId],
      );
    if (kind === "historicalF1")
      await db.query(
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,subject}',to_jsonb('changed'::text)) WHERE object_id=$1 AND revision=1",
        [f.command.future.objectId],
      );
    if (kind === "control")
      await db.query("UPDATE pcl_handover_source_controls SET revoked=true");
    if (kind === "person")
      await db.query(
        "UPDATE pcl_objects SET payload=jsonb_set(payload,'{label}',to_jsonb('same-revision-mutation'::text)) WHERE id=$1",
        [f.command.input.member.objectId],
      );
    if (kind === "capture")
      await db.query(
        "UPDATE pcl_captures SET data=jsonb_set(data,'{text}',to_jsonb('same-revision-mutation'::text))",
      );
    const before = await amendmentAtomicRows();
    f.fetcher.mockClear();
    await expect(
      amendedWorkbench(f).original(owner, {
        input: f.command.input,
        future: f.command.future,
      }),
    ).rejects.toBeDefined();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it.each([
  "cancel",
  "deadline",
  "rollbackClock",
  "context",
  "epoch",
  "raw",
  "ledger",
  "historical",
  "unrelatedControl",
  "unrelatedMicrosecond",
])(
  "amended workbench final %s change rejects complete output and rolls the whole transaction back",
  async (kind) => {
    const f = await amendedSupportFixture();
    if (kind === "unrelatedControl" || kind === "unrelatedMicrosecond")
      await db.query(
        "INSERT INTO pcl_handover_source_controls SELECT owner_id,issuer_id,plane,'unrelated-workbench-control',anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls LIMIT 1",
      );
    const before = await amendmentAtomicRows(),
      controlBefore = await exactWorkbenchControls(),
      controller = new AbortController();
    let calls = 0;
    const service = amendedWorkbench(f, {
      reauthorize: async (tx) => {
        if (++calls !== 2) return;
        if (kind === "cancel") controller.abort();
        if (kind === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
        if (kind === "rollbackClock") f.p.setNow(f.p.now().getTime() - 1);
        if (kind === "context")
          await tx.query(
            "UPDATE pcl_context_reads SET manifest=jsonb_set(manifest,'{queryComplete}','false'::jsonb) WHERE id=$1",
            [f.command.input.context.contextId],
          );
        if (kind === "epoch")
          await tx.query(
            "UPDATE pcl_owner_routes SET write_epoch=write_epoch+1",
          );
        if (kind === "raw")
          await tx.query(
            "UPDATE pcl_acceptance_amendment_sources SET issuer_id='wrong-final-issuer'",
          );
        if (kind === "ledger")
          await tx.query(
            "UPDATE pcl_acceptance_amendment_consumptions SET command_hash=repeat('c',64)",
          );
        if (kind === "historical")
          await tx.query(
            "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{commitSequence}','999999'::jsonb) WHERE object_id=$1 AND revision=1",
            [f.command.future.objectId],
          );
        if (kind === "unrelatedControl" || kind === "unrelatedMicrosecond")
          expect(
            (
              await tx.query(
                "UPDATE pcl_handover_source_controls SET checked_at=checked_at+$1::interval WHERE control_key='unrelated-workbench-control' RETURNING control_key",
                [
                  kind === "unrelatedMicrosecond"
                    ? "1 microsecond"
                    : "1 millisecond",
                ],
              )
            ).rows,
          ).toHaveLength(1);
      },
    });
    f.fetcher.mockClear();
    await expect(
      service.original(
        owner,
        { input: f.command.input, future: f.command.future },
        controller.signal,
      ),
    ).rejects.toBeDefined();
    expect(calls).toBe(2);
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(await exactWorkbenchControls()).toEqual(controlBefore);
  },
);
it.each(["cancel", "deadline", "ledger", "rawCopy"])(
  "amended workbench final asynchronous route %s changes refuse list and roll back",
  async (kind) => {
    const f = await amendedSupportFixture(),
      before = await amendmentAtomicRows(),
      controller = new AbortController();
    let armed = false,
      fired = false,
      calls = 0;
    const actual = ownerRouting.requireOwnerRoute;
    vi.spyOn(ownerRouting, "requireOwnerRoute").mockImplementation(
      async (...args) => {
        const route = await actual(...args);
        if (armed && !fired && args[4] === "default") {
          fired = true;
          if (kind === "cancel") controller.abort();
          if (kind === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
          if (kind === "ledger")
            await args[0].query(
              "UPDATE pcl_acceptance_amendment_consumptions SET command_hash=repeat('a',64)",
            );
          if (kind === "rawCopy")
            await args[0].query(
              "UPDATE pcl_acceptance_amendment_sources SET issuer_id='late-copy-change'",
            );
        }
        return route;
      },
    );
    const service = amendedWorkbench(f, {
      reauthorize: async () => {
        if (++calls === 2) armed = true;
      },
    });
    await expect(
      service.choices(owner, { input: f.command.input }, controller.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);

it("amended workbench response budgets enforce complete 32 items, UTF8 metadata and full original boundaries without trimming", async () => {
  const f = await amendedSupportFixture(),
    service = amendedWorkbench(f);
  const choices = await service.choices(owner, { input: f.command.input });
  const original = await service.original(owner, {
    input: f.command.input,
    future: f.command.future,
  });
  if (
    choices.policyVersion !== "acceptance-amendment-support-effects-1" ||
    original.policyVersion !== "acceptance-amendment-support-original-1"
  )
    throw Error("response");
  const full = {
    ...choices,
    effects: Array.from({ length: 32 }, (_, i) => ({
      ...choices.effects[0],
      future: { objectId: `mem_candidate_${i}`, revision: 2 as const },
      event: { objectId: `mem_event_${i}`, revision: 1 },
    })),
  };
  expect(boundedAmendedWorkbenchResponse(full, false)).toEqual(full);
  expect(() =>
    boundedAmendedWorkbenchResponse(
      { ...full, effects: [...full.effects, full.effects[0]] },
      false,
    ),
  ).toThrow();
  const byteBound = (
    response: typeof choices | typeof original,
    limit: number,
    isOriginal: boolean,
  ) => {
    const padded = structuredClone(response);
    const target: Record<string, unknown> = isOriginal
      ? ((padded as typeof original).records.future.payload as Record<
          string,
          unknown
        >)
      : (padded as typeof choices).effects[0];
    const key = isOriginal ? "value" : "subject";
    target[key] = "界";
    const remaining = limit - Buffer.byteLength(JSON.stringify(padded), "utf8");
    target[key] = "界" + "a".repeat(remaining);
    expect(Buffer.byteLength(JSON.stringify(padded), "utf8")).toBe(limit);
    expect(boundedAmendedWorkbenchResponse(padded, isOriginal)).toEqual(padded);
    target[key] += "界";
    expect(() =>
      boundedAmendedWorkbenchResponse(padded, isOriginal),
    ).toThrowError(
      expect.objectContaining({ code: "amended_workbench_limit" }),
    );
  };
  byteBound(choices, 65536, false);
  byteBound(original, 786432, true);
  expect(() =>
    boundedAmendedWorkbenchResponse({ ...original, permission: "write" }, true),
  ).toThrow();
  expect(() =>
    boundedAmendedWorkbenchResponse(
      { ...original, preview: { canApply: true } },
      true,
    ),
  ).toThrow();
});
it("amended workbench refuses a changed overfull actual F2 set instead of treating a stale read as a first page", async () => {
  const f = await amendedSupportFixture();
  await db.query(
    "INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence,superseded,source_evidence) SELECT owner_id,dataset_id,'overflow-amended-'||n,scope,revision,payload,source_refs,derived_from,commit_sequence,superseded,source_evidence FROM pcl_objects CROSS JOIN generate_series(1,128) n WHERE id=$1",
    [f.command.future.objectId],
  );
  const before = await amendmentAtomicRows();
  await expect(
    amendedWorkbench(f).choices(owner, { input: f.command.input }),
  ).rejects.toMatchObject({ code: "amended_workbench_context" });
  expect(await amendmentAtomicRows()).toEqual(before);
});
it("amended workbench HTTP enforces exact owner bodies and the unchanged request budget while returning complete historical originals", async () => {
  const f = await amendedSupportFixture();
  amendmentHttpSetup(f);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    f.fetcher.mockClear();
    const before = await amendmentAtomicRows();
    for (const [suffix, body] of [
      ["amended-acceptance-support-effects", { input: f.command.input }],
      [
        "amended-acceptance-support-original",
        { input: f.command.input, future: f.command.future },
      ],
    ] as const) {
      expect((await amendmentHttpSend("", suffix, body)).status).toBe(401);
      for (const extra of [
        "effect",
        "preview",
        "originalBase64",
        "qualification",
        "idempotencyKey",
      ])
        expect(
          (
            await amendmentHttpSend(cookie, suffix, {
              ...body,
              [extra]: "forbidden",
            })
          ).status,
        ).toBe(400);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...body,
            padding: "界".repeat(11000),
          })
        ).status,
      ).toBe(413);
      expect(
        (
          await amendmentHttpSend(cookie, suffix, {
            ...body,
            input: { ...body.input, writeEpoch: 2 },
          })
        ).status,
      ).toBe(409);
      const response = await amendmentHttpSend(cookie, suffix, body);
      expect(response.status).toBe(200);
      const envelope = await response.json();
      const schema = suffix.endsWith("effects")
        ? amendedSupportChoicesResponseSchema
        : amendedSupportOriginalResponseSchema;
      expect(schema.safeParse(envelope).success).toBe(true);
      expect(envelope).toMatchObject({
        ownerId: owner.ownerId,
        datasetId: "default",
        writeEpoch: 1,
        permission: "none",
        canApply: false,
        qualificationRegistered: false,
        currentTermsInstalled: false,
      });
      if (suffix.endsWith("original"))
        expect(envelope.amendment.originalBase64).toBe(
          f.request.originalBase64,
        );
    }
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(await amendmentAtomicRows()).toEqual(before);
  } finally {
    amendmentHttpCleanup();
  }
});
function amendedWorkbenchReadDatabase(
  afterRead: (tx: Database) => Promise<void>,
) {
  let reads = 0,
    fired = false;
  const wrap = (target: Database): Database =>
    new Proxy(target, {
      get(t, k) {
        if (k === "transaction")
          return async (fn: (tx: Database) => Promise<unknown>) =>
            t.transaction((tx) => fn(wrap(tx)));
        if (k === "query")
          return async (...args: Parameters<Database["query"]>) => {
            const r = await t.query(...args);
            if (
              String(args[0]).startsWith(
                "SELECT id,payload FROM pcl_objects",
              ) &&
              ++reads === 2
            ) {
              fired = true;
              await afterRead(t);
            }
            return r;
          };
        const v = Reflect.get(t, k);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  return { db: wrap(db), fired: () => fired };
}
it.each(["session", "verified", "cancel"])(
  "amended workbench HTTP actual final %s withdrawal rolls back without disclosing originals",
  async (kind) => {
    const f = await amendedSupportFixture(),
      controller = new AbortController();
    amendmentHttpSetup(f);
    try {
      const cookie = sessionCookie(
        await createSession(db, owner.ownerId),
      ).split(";")[0];
      const before = await amendmentAtomicRows(),
        sessions = (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows;
      const injected = amendedWorkbenchReadDatabase(async (tx) => {
        if (kind === "session")
          await tx.query("DELETE FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ]);
        if (kind === "verified")
          await tx.query(
            "UPDATE users SET email_verified_at=NULL WHERE id=$1",
            [owner.ownerId],
          );
        if (kind === "cancel") controller.abort();
      });
      const response = await amendmentHttpSend(
        cookie,
        "amended-acceptance-support-original",
        { input: f.command.input, future: f.command.future },
        injected.db,
        controller.signal,
      );
      expect(injected.fired()).toBe(true);
      if (kind !== "cancel")
        expect(response.status).toBe(kind === "session" ? 401 : 403);
      else expect(response.status).not.toBe(200);
      const body = await response.text();
      expect(body).not.toContain(f.request.originalBase64);
      expect(await amendmentAtomicRows()).toEqual(before);
      expect(
        (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual(sessions);
      expect(
        (
          await db.query("SELECT email_verified_at FROM users WHERE id=$1", [
            owner.ownerId,
          ])
        ).rows[0].email_verified_at,
      ).not.toBeNull();
    } finally {
      amendmentHttpCleanup();
    }
  },
);

it("amended workbench HTTP uses actual SQL natural session expiry after reading without simulating Date", async () => {
  const f = await amendmentReviewFixture(undefined, true);
  const saved = await f.service().store(owner, amendmentStoreCommand(f));
  if (!saved.sourceId) throw Error("stored source");
  const consumed = await f.service().consume(owner, {
    input: f.request.input,
    future: f.request.future,
    sourceId: saved.sourceId,
    effect: "consume_same_holder_terms_amendment",
    idempotencyKey: randomUUID(),
  });
  if (
    consumed.status !== "consumed" ||
    !("validUntil" in consumed) ||
    !consumed.validUntil
  )
    throw Error("consumed effect");
  await new Promise((resolve) =>
    setTimeout(
      resolve,
      Math.max(0, Date.parse(consumed.validUntil) - Date.now() + 2),
    ),
  );
  const context = await new ContextService(db).prepare(owner, {
    scope: "work",
    task: "【合成】真实钟完整对照读取",
    budget: 100000,
  });
  if (context.status !== "prepared") throw Error("context");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  for (const [k, v] of Object.entries(f.env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", f.fetcher);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const before = await amendmentAtomicRows(),
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    const injected = amendedWorkbenchReadDatabase(async (tx) => {
      await tx.query(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1",
        [owner.ownerId],
      );
      expect(
        (
          await tx.query(
            "SELECT expires_at>clock_timestamp() AS initially_valid FROM sessions WHERE user_id=$1",
            [owner.ownerId],
          )
        ).rows[0].initially_valid,
      ).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
            [owner.ownerId],
          )
        ).rows[0],
      ).toEqual({ transaction_valid: true, actually_valid: false });
    });
    const response = await amendmentHttpSend(
      cookie,
      "amended-acceptance-support-original",
      {
        input: { ...f.request.input, context: readRef(context.context) },
        future: { objectId: f.request.future.objectId, revision: 2 },
      },
      injected.db,
    );
    expect(injected.fired()).toBe(true);
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(f.request.originalBase64);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["consume", "register", "consumeMicrosecond", "registerMicrosecond"])(
  "amended workbench timestamp fence also protects existing %s writes from an unrelated SQL Date mutation",
  async (kind) => {
    const f = kind.startsWith("consume")
      ? await storedAmendmentReviewFixture()
      : await amendedSupportFixture();
    await db.query(
      "INSERT INTO pcl_handover_source_controls SELECT owner_id,issuer_id,plane,'unrelated-date-write-fence',anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls LIMIT 1",
    );
    const before = await amendmentAtomicRows(),
      controls = await exactWorkbenchControls();
    let fired = false;
    const callback = async (tx: Database) => {
      if (
        fired ||
        !(
          await tx.query(
            kind.startsWith("consume")
              ? "SELECT 1 FROM pcl_acceptance_amendment_consumptions WHERE status='consumed'"
              : "SELECT 1 FROM pcl_amended_acceptance_supports WHERE status='registered'",
          )
        ).rows.length
      )
        return;
      fired = true;
      expect(
        (
          await tx.query(
            "UPDATE pcl_handover_source_controls SET checked_at=checked_at+$1::interval WHERE control_key='unrelated-date-write-fence' RETURNING control_key",
            [kind.endsWith("Microsecond") ? "1 microsecond" : "1 millisecond"],
          )
        ).rows,
      ).toHaveLength(1);
    };
    if (kind.startsWith("consume"))
      await expect(
        f.service(callback).consume(owner, amendmentConsumeCommand(f)),
      ).rejects.toMatchObject({ status: 409 });
    else {
      if (!("supportService" in f)) throw Error("support fixture");
      await expect(
        f.supportService({ reauthorize: callback }).register(owner, f.command),
      ).rejects.toMatchObject({ status: 409 });
    }
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
    const afterControls = await exactWorkbenchControls();
    // The network phase may have committed newer observations of the two exact
    // amendment roots. This unrelated row must still roll back byte for byte.
    expect(
      afterControls.filter(
        (r) => r.control_key === "unrelated-date-write-fence",
      ),
    ).toEqual(
      controls.filter((r) => r.control_key === "unrelated-date-write-fence"),
    );
    expect(
      afterControls.map((r) => [
        r.issuer_id,
        r.plane,
        r.control_key,
        r.version,
        r.anchor_hash,
        r.revoked,
        r.quarantined,
      ]),
    ).toEqual(
      controls.map((r) => [
        r.issuer_id,
        r.plane,
        r.control_key,
        r.version,
        r.anchor_hash,
        r.revoked,
        r.quarantined,
      ]),
    );
  },
);
it.each(["explicit", "parent", "capture"])(
  "amended workbench refuses %s deleted material without leaking either original or reviving an effect",
  async (kind) => {
    const f = await amendedSupportFixture();
    if (kind === "explicit") await f.service().delete(owner, f.c.sourceId, 1);
    if (kind === "parent") await f.s.delete(owner, f.sourceId, 1);
    if (kind === "capture")
      await new MemoryService(db).deleteCapture(
        owner,
        f.p.f.capture.entityId,
        randomUUID(),
      );
    const before = await amendmentAtomicRows();
    f.fetcher.mockClear();
    await expect(
      amendedWorkbench(f).original(owner, {
        input: f.command.input,
        future: f.command.future,
      }),
    ).rejects.toBeDefined();
    await expect(
      amendedWorkbench(f).choices(owner, { input: f.command.input }),
    ).rejects.toBeDefined();
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

it("amended workbench shared whole-row digest retains actual Date values and ignores only row ordering", () => {
  const a = {
    controls: [
      { id: "a", checked_at: new Date("2026-10-28T00:00:00.000Z") },
      { id: "b", checked_at: new Date("2026-10-28T00:00:01.000Z") },
    ],
  };
  const b = structuredClone(a);
  b.controls[0].checked_at = new Date("2026-10-28T00:00:00.001Z");
  expect(amendmentStateDigest(a)).not.toBe(amendmentStateDigest(b));
  expect(amendmentStateDigest(a)).toBe(
    amendmentStateDigest({ controls: [...a.controls].reverse() }),
  );
  expect(amendmentStateDigest(a)).toBe(
    amendmentStateDigest(JSON.parse(JSON.stringify(a))),
  );
});

it("amended UI guards bind actual complete choices, both signed originals and registration results to the exact owner dataset command", async () => {
  const f = await amendedSupportFixture(),
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 },
    service = amendedWorkbench(f);
  f.fetcher.mockClear();
  const choices = currentAmendedChoices(
    await service.choices(owner, { input: f.command.input }),
    binding,
    f.command.input,
    f.p.now().getTime(),
  );
  expect(choices).not.toBeNull();
  const raw = await service.original(owner, {
    input: f.command.input,
    future: f.command.future,
  });
  const original = await currentAmendedOriginal(
    raw,
    binding,
    f.command.input,
    choices!.effects[0],
    f.p.now().getTime(),
  );
  expect(original).not.toBeNull();
  expect(await amendedSupportCommandHash(f.command)).toBe(hash(f.command));
  expect(f.fetcher).not.toHaveBeenCalled();
  const registered = await f.supportService().register(owner, f.command);
  expect(registered).toMatchObject(binding);
  expect(
    (
      await matchedAmendedRegistration(
        registered,
        binding,
        f.command,
        "register",
      )
    )?.status,
  ).toBe("registered");
  const history = await f.supportService().history(owner, f.command);
  expect(
    (await matchedAmendedRegistration(history, binding, f.command, "history"))
      ?.status,
  ).toBe("history_found");
  await f.service().delete(owner, f.c.sourceId, 1);
  expect(
    (
      await matchedAmendedRegistration(
        await f.supportService().history(owner, f.command),
        binding,
        f.command,
        "history",
      )
    )?.status,
  ).toBe("deleted");
});
it("amended UI rejects partial, duplicate, oversized, stale and cross-bound choices from a real response", async () => {
  const f = await amendedSupportFixture(),
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 };
  const response = await amendedWorkbench(f).choices(owner, {
    input: f.command.input,
  });
  if (response.policyVersion !== "acceptance-amendment-support-effects-1")
    throw Error("choices");
  for (const change of [
    { ...response, ownerId: "other" },
    { ...response, datasetId: "other" },
    { ...response, writeEpoch: 2 },
    { ...response, complete: false },
    { ...response, effects: [...response.effects, response.effects[0]] },
    { ...response, validUntil: f.p.now().toISOString() },
    { ...response, checkedAt: new Date(f.p.now().getTime() + 1).toISOString() },
    {
      ...response,
      effects: [
        {
          ...response.effects[0],
          future: { ...f.command.future, revision: 1 },
        },
      ],
    },
    {
      ...response,
      effects: [{ ...response.effects[0], subject: "界".repeat(22000) }],
    },
  ])
    expect(
      currentAmendedChoices(
        change,
        binding,
        f.command.input,
        f.p.now().getTime(),
      ),
    ).toBeNull();
  expect(
    currentAmendedChoices(
      response,
      binding,
      {
        ...f.command.input,
        context: { ...f.command.input.context, freshnessToken: "b".repeat(43) },
      },
      f.p.now().getTime(),
    ),
  ).toBeNull();
});
it("amended UI independently correlates nine histories and both raw byte digests rather than trusting self-consistent transport flags", async () => {
  const f = await amendedSupportFixture(),
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 },
    service = amendedWorkbench(f);
  const choices = await service.choices(owner, { input: f.command.input }),
    original = await service.original(owner, {
      input: f.command.input,
      future: f.command.future,
    });
  if (
    choices.policyVersion !== "acceptance-amendment-support-effects-1" ||
    original.policyVersion !== "acceptance-amendment-support-original-1"
  )
    throw Error("responses");
  expect(
    await currentAmendedOriginal(
      original,
      binding,
      f.command.input,
      choices.effects[0],
      f.p.now().getTime(),
    ),
  ).not.toBeNull();
  for (const kind of [
    "owner",
    "dataset",
    "epoch",
    "command",
    "source",
    "event",
    "F1",
    "F2",
    "person",
    "authorizer",
    "originalBytes",
    "amendmentBytes",
    "expiry",
    "oversized",
  ] as const) {
    const v = structuredClone(original);
    if (kind === "owner") v.ownerId = "other";
    if (kind === "dataset") v.datasetId = "other";
    if (kind === "epoch") v.writeEpoch++;
    if (kind === "command") v.input.member.revision++;
    if (kind === "source") v.sourceId = "amsource_" + randomUUID();
    if (kind === "event") v.event.objectId = "mem_" + randomUUID();
    if (kind === "F1") v.records.prior.revision++;
    if (kind === "F2") v.records.future.id = "mem_" + randomUUID();
    if (kind === "person") v.records.member.revision++;
    if (kind === "authorizer") v.records.authorizer.id = "mem_" + randomUUID();
    if (kind === "originalBytes")
      v.originalAcceptance.originalBase64 =
        Buffer.from("{}").toString("base64");
    if (kind === "amendmentBytes")
      v.amendment.originalBase64 = Buffer.from("{}").toString("base64");
    if (kind === "expiry") v.validUntil = f.p.now().toISOString();
    if (kind === "oversized")
      (v.records.future.payload as Record<string, unknown>).value = "界".repeat(
        270000,
      );
    expect(
      await currentAmendedOriginal(
        v,
        binding,
        f.command.input,
        choices.effects[0],
        f.p.now().getTime(),
      ),
      kind,
    ).toBeNull();
  }
});
it("amended UI keeps not-found and malformed registration responses distinct from a confirmed exact historical result", async () => {
  const f = await amendedSupportFixture(),
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 };
  const missing = await f.supportService().history(owner, f.command);
  expect(
    (await matchedAmendedRegistration(missing, binding, f.command, "history"))
      ?.status,
  ).toBe("history_not_found");
  const registered = await f.supportService().register(owner, f.command);
  expect(
    await matchedAmendedRegistration(registered, binding, f.command, "history"),
  ).toBeNull();
  for (const change of [
    { ...registered, ownerId: "other" },
    { ...registered, datasetId: "other" },
    { ...registered, writeEpoch: 2 },
    { ...registered, commandHash: "b".repeat(64) },
    { ...registered, future: { ...f.command.future, objectId: "other" } },
    { ...registered, qualificationRegistered: false },
    { ...registered, purpose: "history_locator_only" },
    {
      ...registered,
      validUntil: new Date(
        Date.parse(registered.registeredAt!) + 31000,
      ).toISOString(),
    },
  ])
    expect(
      await matchedAmendedRegistration(change, binding, f.command, "register"),
    ).toBeNull();
  expect(
    await matchedAmendedRegistration(
      registered,
      binding,
      { ...f.command, input: { ...f.command.input, scope: "personal" } },
      "register",
    ),
  ).toBeNull();
});
it("amended UI starts with explicit selection and reading, and recovery rendering never sends a request or reconstructs confirmation", async () => {
  const f = await amendedSupportFixture(),
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 },
    fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  try {
    const props = {
      binding,
      input: f.command.input,
      contextExpiresAt: new Date(f.p.now().getTime() + 60000).toISOString(),
      busy: false,
      onCancel: vi.fn(),
      onPending: vi.fn(),
      onLocated: vi.fn(),
      onRejected: vi.fn(),
    };
    const html = renderToStaticMarkup(
      createElement(NativeAmendedAcceptanceSupport, props),
    );
    expect(html).toContain("读取修订事项清单");
    expect(html).not.toContain("独立核验并登记当前依据");
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain(f.request.originalBase64);
    const recovery = renderToStaticMarkup(
      createElement(NativeAmendedSupportHistory, {
        binding,
        command: f.command,
        onLocated: vi.fn(),
      }),
    );
    expect(recovery).toContain("只查询本次登记历史");
    expect(recovery).not.toContain(f.request.originalBase64);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

const storeLocator = (command: ReturnType<typeof amendmentStoreCommand>) => ({
  scope: command.input.scope,
  writeEpoch: command.input.writeEpoch,
  future: { ...command.future, revision: 1 as const },
  idempotencyKey: command.idempotencyKey,
  originalCommandHash: amendmentCommandHash(command),
  originalDigest: createHash("sha256")
    .update(Buffer.from(command.originalBase64, "base64"))
    .digest("hex"),
});
const locatorService = (
  f: Pick<Awaited<ReturnType<typeof amendmentReviewFixture>>, "p">,
  options: ConstructorParameters<typeof AmendmentStoreLocatorService>[1] = {},
) =>
  new AmendmentStoreLocatorService(db, {
    now: f.p.now,
    reauthorize: async () => {},
    ...options,
  });
async function storeLocatorFixture() {
  const f = await amendmentReviewFixture(),
    command = amendmentStoreCommand(f);
  const saved = await f.service().store(owner, command);
  if (!saved.sourceId) throw Error("stored source");
  f.fetcher.mockClear();
  return { ...f, command, saved, locator: storeLocator(command) };
}
it("store locator independently finds exact original commands without body, Context renewal or new roots", async () => {
  const f = await amendmentReviewFixture(),
    command = amendmentStoreCommand(f),
    locator = storeLocator(command);
  const before = await amendmentAtomicRows();
  const missing = await locatorService(f).locate(owner, locator);
  expect(missing).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
    purpose: "history_locator_only",
    locator,
  });
  expect(await amendmentAtomicRows()).toEqual(before);
  expect(f.fetcher).not.toHaveBeenCalled();
  const saved = await f.service().store(owner, command);
  f.fetcher.mockClear();
  f.p.setNow(f.p.now().getTime() + 86400000 * 3);
  await db.query(
    "UPDATE pcl_handover_source_controls SET revoked=true,quarantined=true WHERE owner_id=$1",
    [owner.ownerId],
  );
  const storedBefore = await amendmentAtomicRows(),
    controls = await exactWorkbenchControls();
  const found = await locatorService(f).locate(owner, locator);
  expect(amendmentStoreLocatorResponseSchema.safeParse(found).success).toBe(
    true,
  );
  expect(found).toMatchObject({
    status: "history_found",
    sourceId: saved.sourceId,
    ownerId: owner.ownerId,
    datasetId: "default",
    writeEpoch: 1,
    locator,
    materialStored: false,
    currentTrust: "pending",
    canApply: false,
  });
  expect(JSON.stringify(found)).not.toContain(command.originalBase64);
  expect(JSON.stringify(found)).not.toMatch(
    /originalBase64|connection|rounds|freshnessToken|contextId|proof/,
  );
  expect(found).toHaveProperty("storedVerifiedAt");
  expect(await amendmentAtomicRows()).toEqual(storedBefore);
  expect(await exactWorkbenchControls()).toEqual(controls);
  expect(f.fetcher).not.toHaveBeenCalled();
});
it.each(["scope", "future", "hash", "digest", "epoch"])(
  "store locator rejects an exact original key with mismatched %s instead of finding another command",
  async (kind) => {
    const f = await storeLocatorFixture(),
      locator = structuredClone(f.locator);
    if (kind === "scope") locator.scope = "personal";
    if (kind === "future") locator.future.objectId = "mem_other";
    if (kind === "hash") locator.originalCommandHash = "a".repeat(64);
    if (kind === "digest") locator.originalDigest = "b".repeat(64);
    if (kind === "epoch") locator.writeEpoch++;
    await expect(
      locatorService(f).locate(owner, locator),
    ).rejects.toMatchObject({ status: 409 });
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each(["amendment", "parent", "capture"])(
  "store locator %s deletion returns only minimal history and never reads raw objects or controls",
  async (kind) => {
    const f = await storeLocatorFixture();
    if (kind === "amendment")
      await f.service().delete(owner, f.saved.sourceId!, 1);
    if (kind === "parent")
      await f.s.delete(owner, f.bindingInput.original.comparison.sourceId, 1);
    if (kind === "capture")
      await new MemoryService(db, { now: f.p.now }).deleteCapture(
        owner,
        f.bindingInput.original.comparison.sources[0].captureId,
        randomUUID(),
      );
    let rawReads = 0,
      historyReads = 0;
    const target = locatorDatabase(async (_tx, sql) => {
      if (
        /FROM pcl_(acceptance_amendment_sources|object_versions|capture_versions|handover_source_controls)/.test(
          sql,
        )
      )
        rawReads++;
      if (sql.endsWith(") locator_history")) historyReads++;
    });
    const result = await new AmendmentStoreLocatorService(target, {
      now: f.p.now,
      reauthorize: async () => {},
    }).locate(owner, f.locator);
    expect(result).toMatchObject({
      status: "deleted",
      sourceId: f.saved.sourceId,
      locator: f.locator,
      requestStillMayBeInFlight: false,
    });
    expect(result).not.toHaveProperty("storedVerifiedAt");
    expect(historyReads).toBe(3);
    expect(rawReads).toBe(0);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("store locator rejects agents, missing owner session and scope grants before reading source bytes", async () => {
  const f = await amendmentReviewFixture(),
    locator = storeLocator(amendmentStoreCommand(f));
  for (const actor of [
    { ...owner, clientId: "synthetic" },
    { ...owner, grantId: "synthetic" },
    { ...owner, scopes: ["work"] },
    { ...owner, operations: ["read"] },
  ])
    await expect(
      locatorService(f).locate(actor as typeof owner, locator),
    ).rejects.toMatchObject({ status: 403 });
  await expect(
    new AmendmentStoreLocatorService(db).locate(owner, locator),
  ).rejects.toMatchObject({ status: 503 });
  expect(
    await locatorService(f).locate(
      { ...owner, operations: ["manage"] },
      locator,
    ),
  ).toMatchObject({ status: "history_not_found" });
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("store locator cannot use another owner's raw or original history after switching its key", async () => {
  const f = await storeLocatorFixture(),
    id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'synthetic','Synthetic other',now())",
    [id, id + "@example.test"],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  const other = { ...owner, ownerId: id };
  expect(await locatorService(f).locate(other, f.locator)).toMatchObject({
    status: "history_not_found",
    ownerId: other.ownerId,
  });
  expect(
    await locatorService(f).locate(owner, {
      ...f.locator,
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
  expect(f.fetcher).not.toHaveBeenCalled();
});
it.each(["source", "command", "future"])(
  "store locator refuses duplicate %s locators in the complete owner history",
  async (column) => {
    const f = await storeLocatorFixture();
    const row = (
      await db.query<Record<string, string>>(
        "SELECT * FROM pcl_acceptance_amendment_history WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows[0];
    const future = column === "future" ? row.future_id : "mem_second_locator";
    const historyKey = amendmentMaterial.acceptanceAmendmentDigest({
      policyVersion: "acceptance-amendment-material-history-1",
      scope: column === "future" ? "personal" : "work",
      futureId: future,
      successorRevision: 2,
    });
    await db.query(
      "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'deleted')",
      [
        owner.ownerId,
        historyKey,
        hash(randomUUID()),
        column === "command" ? row.command_hash : hash(randomUUID()),
        column === "future" ? "personal" : "work",
        future,
        column === "source" ? row.source_id : `amsource_${randomUUID()}`,
        "default",
        hash(randomUUID()),
      ],
    );
    await expect(
      locatorService(f).locate(owner, f.locator),
    ).rejects.toMatchObject({ code: "amendment_store_locator_changed" });
  },
);
it("store locator checks all 128 histories including deleted entries and refuses the 129th without clipping", async () => {
  const f = await storeLocatorFixture();
  for (let i = 0; i < 127; i++) {
    const future = `mem_locator_capacity_${i}`;
    await db.query(
      "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) VALUES($1,$2,$3,$4,'work',$5,$6,'default',$7,'deleted')",
      [
        owner.ownerId,
        amendmentMaterial.acceptanceAmendmentDigest({
          policyVersion: "acceptance-amendment-material-history-1",
          scope: "work",
          futureId: future,
          successorRevision: 2,
        }),
        hash(randomUUID()),
        hash(randomUUID()),
        future,
        `amsource_${randomUUID()}`,
        hash(randomUUID()),
      ],
    );
  }
  expect(await locatorService(f).locate(owner, f.locator)).toMatchObject({
    status: "history_found",
  });
  const future = "mem_locator_overflow";
  await db.query(
    "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) VALUES($1,$2,$3,$4,'work',$5,$6,'default',$7,'deleted')",
    [
      owner.ownerId,
      amendmentMaterial.acceptanceAmendmentDigest({
        policyVersion: "acceptance-amendment-material-history-1",
        scope: "work",
        futureId: future,
        successorRevision: 2,
      }),
      hash(randomUUID()),
      hash(randomUUID()),
      future,
      `amsource_${randomUUID()}`,
      hash(randomUUID()),
    ],
  );
  await expect(
    locatorService(f).locate(owner, f.locator),
  ).rejects.toMatchObject({ code: "amendment_store_locator_changed" });
  expect(
    (
      await db.query(
        "SELECT * FROM pcl_acceptance_amendment_history WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(129);
});
it.each(["history", "snapshot", "quote", "parent", "tombstone", "anchor"])(
  "store locator rejects preexisting %s corruption without trusting signed snapshots",
  async (kind) => {
    const f = await storeLocatorFixture();
    if (kind === "history")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET original_digest=$2 WHERE owner_id=$1",
        [owner.ownerId, "a".repeat(64)],
      );
    if (kind === "snapshot")
      await db.query(
        "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,value}','\"wrong historical body\"') WHERE owner_id=$1 AND object_id=$2",
        [owner.ownerId, f.future.objectId],
      );
    if (kind === "quote")
      await db.query(
        "UPDATE pcl_capture_versions SET data=jsonb_set(data,'{text}','\"wrong original quote\"') WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (kind === "parent")
      await db.query(
        "UPDATE pcl_acceptance_amendment_sources SET parent_source_id='missing-parent' WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (kind === "tombstone")
      await db.query(
        "INSERT INTO pcl_tombstones(owner_id,dataset_id,entity_kind,entity_id) VALUES($1,'default','amendment_source',$2)",
        [owner.ownerId, f.saved.sourceId],
      );
    if (kind === "anchor")
      expect(
        (
          await db.query(
            "UPDATE pcl_handover_source_controls SET anchor_hash=$2 WHERE owner_id=$1 AND issuer_id=$3 AND control_key=$4 RETURNING plane",
            [
              owner.ownerId,
              "a".repeat(64),
              f.payload.issuerId,
              amendmentMaterial.acceptanceAmendmentDigest({
                policyVersion: "acceptance-amendment-control-key-1",
                scope: f.payload.scope,
                futureId: f.future.objectId,
              }),
            ],
          )
        ).rows,
      ).toHaveLength(2);
    await expect(
      locatorService(f).locate(owner, f.locator),
    ).rejects.toMatchObject({
      status: kind === "snapshot" || kind === "quote" ? 400 : 409,
    });
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("store locator binds the public root connection to the original stable anchor even with valid replacement signatures", async () => {
  const f = await storeLocatorFixture();
  const row = (
    await db.query<{ data: AcceptanceAmendmentRecord }>(
      "SELECT data FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0];
  const root = generateKeyPairSync("ed25519"),
    data = structuredClone(row.data);
  data.connection.controlPublicKey = root.publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  for (const round of data.rounds)
    for (const plane of ["authority", "lifecycle"] as const) {
      const envelope = JSON.parse(
        Buffer.from(round[plane], "base64").toString(),
      ) as AmendmentControlEnvelope;
      envelope.signature = sign(
        null,
        amendmentControlSigningBytes(envelope.payload),
        root.privateKey,
      ).toString("base64url");
      round[plane] = Buffer.from(
        encodeAmendmentControlEnvelope(envelope),
      ).toString("base64");
    }
  expect(validateAcceptanceAmendmentRecord(data, f.bindingInput).purpose).toBe(
    "historical_amendment_record_integrity_only",
  );
  await db.query(
    "UPDATE pcl_acceptance_amendment_sources SET data=$2::jsonb WHERE owner_id=$1",
    [owner.ownerId, JSON.stringify(data)],
  );
  await expect(
    locatorService(f).locate(owner, f.locator),
  ).rejects.toMatchObject({ code: "amendment_store_locator_changed" });
});
it.each([
  "history",
  "raw",
  "snapshot",
  "controlMicrosecond",
  "cancel",
  "deadline",
  "backwards",
])(
  "store locator final %s fault rejects output and rolls transaction changes back",
  async (kind) => {
    const f = await storeLocatorFixture(),
      abort = new AbortController(),
      before = await amendmentAtomicRows(),
      controls = await exactWorkbenchControls();
    let calls = 0,
      fired = false;
    const service = locatorService(f, {
      reauthorize: async (tx) => {
        if (++calls !== 3) return;
        fired = true;
        if (kind === "history")
          await tx.query(
            "UPDATE pcl_acceptance_amendment_history SET status='deleted' WHERE owner_id=$1",
            [owner.ownerId],
          );
        if (kind === "raw")
          await tx.query(
            "UPDATE pcl_acceptance_amendment_sources SET issuer_id='wrong' WHERE owner_id=$1",
            [owner.ownerId],
          );
        if (kind === "snapshot")
          await tx.query(
            "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{confidence}','null') WHERE owner_id=$1 AND object_id=$2",
            [owner.ownerId, f.future.objectId],
          );
        if (kind === "controlMicrosecond")
          expect(
            (
              await tx.query(
                "UPDATE pcl_handover_source_controls SET checked_at=checked_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING checked_at",
                [owner.ownerId],
              )
            ).rows.length,
          ).toBeGreaterThan(0);
        if (kind === "cancel") abort.abort();
        if (kind === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
        if (kind === "backwards") f.p.setNow(f.p.now().getTime() - 1);
      },
    });
    await expect(
      service.locate(owner, f.locator, abort.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(await exactWorkbenchControls()).toEqual(controls);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

function locatorDatabase(
  afterQuery: (
    tx: Database,
    sql: string,
    result: { rows: Record<string, unknown>[] },
  ) => Promise<void>,
) {
  const wrap = (target: Database): Database =>
    new Proxy(target, {
      get(t, k) {
        if (k === "transaction")
          return async (fn: (tx: Database) => Promise<unknown>) =>
            t.transaction((tx) => fn(wrap(tx)));
        if (k === "query")
          return async (...args: Parameters<Database["query"]>) => {
            const result = await t.query(...args);
            await afterQuery(t, String(args[0]), result);
            return result;
          };
        const value = Reflect.get(t, k);
        return typeof value === "function" ? value.bind(t) : value;
      },
    });
  return wrap(db);
}
it.each(["owner_id", "dataset_id", "scope"])(
  "store locator rejects actual historical row query metadata crossing %s",
  async (column) => {
    const f = await storeLocatorFixture();
    let fired = false;
    const target = locatorDatabase(async (_tx, sql, r) => {
      if (sql.includes("FROM (SELECT * FROM pcl_object_versions")) {
        expect(r.rows.length).toBeGreaterThan(0);
        fired = true;
        const row = r.rows[0].row as Record<string, unknown>;
        if (column === "scope")
          (row.snapshot as Record<string, unknown>).scope = "personal";
        else row[column] = "wrong-query-binding";
      }
    });
    await expect(
      new AmendmentStoreLocatorService(target, {
        now: f.p.now,
        reauthorize: async () => {},
      }).locate(owner, f.locator),
    ).rejects.toMatchObject({ code: "amendment_store_locator_changed" });
    expect(fired).toBe(true);
  },
);
it("store locator stored ledger cannot be rebound to another dataset", async () => {
  const f = await storeLocatorFixture();
  expect(
    (
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET dataset_id='isolated-other' WHERE owner_id=$1 RETURNING history_key",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(1);
  await expect(
    locatorService(f).locate(owner, f.locator),
  ).rejects.toMatchObject({ code: "amendment_store_locator_changed" });
});
it.each(["cancel", "deadline", "collection"])(
  "store locator final async route %s change is checked after route and rolled back",
  async (kind) => {
    const f = await storeLocatorFixture(),
      before = await amendmentAtomicRows(),
      abort = new AbortController();
    let calls = 0,
      fired = false;
    const original = ownerRouting.requireOwnerRoute;
    vi.spyOn(ownerRouting, "requireOwnerRoute").mockImplementation(
      async (...args) => {
        const result = await original(...args);
        if (++calls === 2) {
          fired = true;
          if (kind === "cancel") abort.abort();
          if (kind === "deadline") f.p.setNow(f.p.now().getTime() + 10000);
          if (kind === "collection")
            await args[0].query(
              "UPDATE pcl_acceptance_amendment_history SET command_hash=$2 WHERE owner_id=$1",
              [owner.ownerId, "a".repeat(64)],
            );
        }
        return result;
      },
    );
    await expect(
      locatorService(f).locate(owner, f.locator, abort.signal),
    ).rejects.toBeDefined();
    expect(fired).toBe(true);
    expect(await amendmentAtomicRows()).toEqual(before);
  },
);
it("store locator owner HTTP accepts only bodyless exact locator schema with the unchanged request budget", async () => {
  const f = await storeLocatorFixture();
  amendmentHttpSetup(f);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      suffix = "acceptance-amendment-store-locator";
    expect((await amendmentHttpSend("", suffix, f.locator)).status).toBe(401);
    for (const field of [
      "input",
      "context",
      "originalBase64",
      "preview",
      "effect",
      "sourceId",
      "qualification",
      "rounds",
    ]) {
      const bad = { ...f.locator, [field]: "forbidden" };
      expect(amendmentStoreLocatorSchema.safeParse(bad).success).toBe(false);
      expect((await amendmentHttpSend(cookie, suffix, bad)).status).toBe(400);
    }
    for (const bad of [
      { ...f.locator, future: { ...f.locator.future, revision: 2 } },
      { ...f.locator, originalCommandHash: "short" },
      { ...f.locator, originalDigest: "G".repeat(64) },
    ])
      expect((await amendmentHttpSend(cookie, suffix, bad)).status).toBe(400);
    expect(
      (
        await amendmentHttpSend(cookie, suffix, {
          ...f.locator,
          padding: "界".repeat(11000),
        })
      ).status,
    ).toBe(413);
    const result = await amendmentHttpSend(cookie, suffix, f.locator);
    expect(result.status).toBe(200);
    const found = await result.json();
    expect(amendmentStoreLocatorResponseSchema.safeParse(found).success).toBe(
      true,
    );
    expect(found).toMatchObject({
      status: "history_found",
      locator: f.locator,
    });
    expect(JSON.stringify(found)).not.toMatch(
      /originalBase64|rounds|connection|freshnessToken/,
    );
    expect(f.fetcher).not.toHaveBeenCalled();
  } finally {
    amendmentHttpCleanup();
  }
});
it.each(["session", "verified", "cancel"])(
  "store locator owner HTTP final actual %s failure does not disclose results and rolls session changes back",
  async (kind) => {
    const f = await storeLocatorFixture(),
      abort = new AbortController();
    amendmentHttpSetup(f);
    try {
      const cookie = sessionCookie(
          await createSession(db, owner.ownerId),
        ).split(";")[0],
        before = await amendmentAtomicRows(),
        sessions = (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows;
      let reads = 0,
        fired = false;
      const target = locatorDatabase(async (tx, sql) => {
        if (!sql.endsWith(") locator_history") || ++reads !== 2) return;
        fired = true;
        if (kind === "session")
          await tx.query("DELETE FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ]);
        if (kind === "verified")
          await tx.query(
            "UPDATE users SET email_verified_at=NULL WHERE id=$1",
            [owner.ownerId],
          );
        if (kind === "cancel") abort.abort();
      });
      const response = await amendmentHttpSend(
        cookie,
        "acceptance-amendment-store-locator",
        f.locator,
        target,
        abort.signal,
      );
      expect(fired).toBe(true);
      expect(response.status).not.toBe(200);
      if (kind !== "cancel")
        expect(response.status).toBe(kind === "session" ? 401 : 403);
      expect(await response.text()).not.toContain(f.saved.sourceId);
      expect(await amendmentAtomicRows()).toEqual(before);
      expect(
        (
          await db.query("SELECT * FROM sessions WHERE user_id=$1", [
            owner.ownerId,
          ])
        ).rows,
      ).toEqual(sessions);
      expect(
        (
          await db.query("SELECT email_verified_at FROM users WHERE id=$1", [
            owner.ownerId,
          ])
        ).rows[0].email_verified_at,
      ).not.toBeNull();
    } finally {
      amendmentHttpCleanup();
    }
  },
);
it("store locator owner HTTP uses SQL natural expiry during history reading without mocking Date", async () => {
  const f = await amendmentReviewFixture(undefined, true),
    command = amendmentStoreCommand(f),
    saved = await f.service().store(owner, command),
    locator = storeLocator(command);
  if (!saved.sourceId) throw Error("stored source");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubGlobal("fetch", f.fetcher);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      before = await amendmentAtomicRows(),
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    let reads = 0,
      fired = false;
    const target = locatorDatabase(async (tx, sql) => {
      if (!sql.endsWith(") locator_history") || ++reads !== 2) return;
      fired = true;
      const r = await tx.query<{ initially_valid: boolean }>(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS initially_valid",
        [owner.ownerId],
      );
      expect(r.rows).toEqual([{ initially_valid: true }]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ).toEqual([{ transaction_valid: true, actually_valid: false }]);
    });
    const response = await amendmentHttpSend(
      cookie,
      "acceptance-amendment-store-locator",
      locator,
      target,
    );
    expect(fired).toBe(true);
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(saved.sourceId);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("store locator remains historical after actual F2 consumption and never requires the obsolete F1 as current", async () => {
  const f = await storeLocatorFixture();
  expect(
    (
      await f.service().consume(owner, {
        input: f.command.input,
        future: f.command.future,
        sourceId: f.saved.sourceId!,
        effect: "consume_same_holder_terms_amendment",
        idempotencyKey: randomUUID(),
      })
    ).status,
  ).toBe("consumed");
  f.fetcher.mockClear();
  const before = await amendmentAtomicRows();
  expect(await locatorService(f).locate(owner, f.locator)).toMatchObject({
    status: "history_found",
    locator: f.locator,
    currentTermsInstalled: false,
  });
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(await amendmentAtomicRows()).toEqual(before);
});
it("store locator refuses an overflowing complete raw collection without using a first page", async () => {
  const f = await storeLocatorFixture();
  const source = (
    await db.query(
      "SELECT * FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows[0];
  for (let i = 0; i < 128; i++)
    await db.query(
      "INSERT INTO pcl_acceptance_amendment_sources SELECT (jsonb_populate_record(NULL::pcl_acceptance_amendment_sources,$1::jsonb)).*",
      [
        JSON.stringify({
          ...source,
          id: `amsource_${randomUUID()}`,
          history_key: hash(randomUUID()),
        }),
      ],
    );
  expect(
    (
      await db.query(
        "SELECT id FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(129);
  await expect(
    locatorService(f).locate(owner, f.locator),
  ).rejects.toMatchObject({ code: "amendment_store_locator_changed" });
});
it("store locator a missing command reads three complete ledgers and never reads raw material or controls", async () => {
  const f = await amendmentReviewFixture(),
    locator = storeLocator(amendmentStoreCommand(f));
  let reads = 0,
    raw = 0;
  const target = locatorDatabase(async (_tx, sql) => {
    if (sql.endsWith(") locator_history")) reads++;
    if (
      /FROM pcl_(acceptance_amendment_sources|object_versions|capture_versions|handover_source_controls)/.test(
        sql,
      )
    )
      raw++;
  });
  expect(
    await new AmendmentStoreLocatorService(target, {
      now: f.p.now,
      reauthorize: async () => {},
    }).locate(owner, locator),
  ).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
  expect(reads).toBe(3);
  expect(raw).toBe(0);
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("store recovery client hashes the actual complete signed store command and exactly correlates the real historical response", async () => {
  const f = await storeLocatorFixture(),
    locator = await storeLocatorFromCommand(f.command);
  expect(locator).toEqual(f.locator);
  expect(locator.originalCommandHash).toBe(amendmentCommandHash(f.command));
  const result = await locatorService(f).locate(owner, locator),
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 };
  expect(await matchedStoreLocator(result, binding, locator)).toEqual(result);
  expect(
    await matchedStoreLocator(
      { ...result, ownerId: randomUUID() },
      binding,
      locator,
    ),
  ).toBeNull();
  expect(
    await matchedStoreLocator(
      { ...result, historyKey: "a".repeat(64) },
      binding,
      locator,
    ),
  ).toBeNull();
  expect(
    await matchedStoreLocator(result, binding, {
      ...locator,
      originalCommandHash: "a".repeat(64),
    }),
  ).toBeNull();
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("store recovery client keeps actual not-found and deleted results separate and never promotes an expired record", async () => {
  const f = await amendmentReviewFixture(),
    command = amendmentStoreCommand(f),
    locator = await storeLocatorFromCommand(command),
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 };
  const missing = await locatorService(f).locate(owner, locator);
  expect(await matchedStoreLocator(missing, binding, locator)).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
  const saved = await f.service().store(owner, command);
  f.fetcher.mockClear();
  f.p.setNow(f.p.now().getTime() + 86400000);
  expect(
    await matchedStoreLocator(
      await locatorService(f).locate(owner, locator),
      binding,
      locator,
    ),
  ).toMatchObject({
    status: "history_found",
    materialStored: false,
    currentTermsInstalled: false,
    currentTrust: "pending",
  });
  await f.service().delete(owner, saved.sourceId!, 1);
  expect(
    await matchedStoreLocator(
      await locatorService(f).locate(owner, locator),
      binding,
      locator,
    ),
  ).toMatchObject({ status: "deleted", currentTrust: "pending" });
  expect(f.fetcher).not.toHaveBeenCalled();
});

const materialService = (
  f: Pick<Awaited<ReturnType<typeof amendmentReviewFixture>>, "p">,
  authorize: (tx: Database) => Promise<void> = async () => {},
) =>
  new AmendmentMaterialsService(db, { now: f.p.now, reauthorize: authorize });
it("material workbench complete real service save, reentry, stored GET and separate consume use accurate client correlation", async () => {
  const f = await amendmentReviewFixture(),
    request = { input: f.request.input, future: f.request.future },
    binding = { ownerId: owner.ownerId, datasetId: "default", writeEpoch: 1 };
  const empty = await materialService(f).list(owner, request);
  expect(empty.materialState).toBe("absent");
  expect(empty.materials).toEqual([]);
  expect(f.fetcher).not.toHaveBeenCalled();
  const original = f.bindingInput.original,
    file = amendmentFileBytes(f.signed());
  expect(amendmentMatchesOriginal(file, binding, original)).toBe(true);
  const originalChoice = (
    await f.s.acceptanceSupportEffects(owner, request.input)
  ).effects.find((c) => c.future.objectId === request.future.objectId)!;
  expect(
    await matchedAmendmentOriginal(
      original,
      binding,
      request.input,
      originalChoice,
    ),
  ).toEqual(original);
  const tamperedOriginal = structuredClone(original);
  tamperedOriginal.comparison.originalBase64 = Buffer.from(
    '{"synthetic":"wrong raw"}',
  ).toString("base64");
  expect(
    await matchedAmendmentOriginal(
      tamperedOriginal,
      binding,
      request.input,
      originalChoice,
    ),
  ).toBeNull();

  for (const fault of [
    "holder",
    "authority",
    "proof",
    "snapshot",
    "expected",
    "proposed",
  ]) {
    const copy = structuredClone(file),
      p = copy.material.payload;
    if (fault === "holder")
      p.parties.find(
        (x) => x.role === "obligation_holder_consent",
      )!.member.objectId = "other";
    if (fault === "authority")
      p.parties.find(
        (x) => x.role === "authorize_terms_change",
      )!.member.objectId = "other";
    if (fault === "proof")
      copy.material.consentSignatures[0].principalId = "other";
    if (fault === "snapshot")
      (p.originalEffect as Record<string, unknown>).originalDigest = "0".repeat(
        64,
      );
    if (fault === "expected") p.changes[0].expected = "wrong-original";
    if (fault === "proposed") p.changes[0].proposed = "unmatched-proposed";
    expect(amendmentMatchesOriginal(copy, binding, original), fault).toBe(
      false,
    );
  }

  const command = amendmentStoreCommand(f),
    events: string[] = [];
  const saved = await sendAmendmentStore(
    command,
    (c) => {
      events.push("remember");
      expect(c.originalCommandHash).toBe(amendmentCommandHash(command));
      expect(JSON.stringify(c)).not.toContain("originalBase64");
    },
    () => {},
    async (c) => {
      events.push("send");
      return f.service().store(owner, c);
    },
  );
  expect(events).toEqual(["remember", "send"]);
  expect(saved.locator.originalDigest).toBe(
    file.material.payload
      ? createHash("sha256").update(f.signed()).digest("hex")
      : "",
  );
  const calls = f.fetcher.mock.calls.length,
    before = await amendmentAtomicRows();
  const list = await materialService(f).list(owner, request);
  expect(list.materialState).toBe("stored");
  expect(list.materials).toHaveLength(1);
  expect(
    matchedMaterials(
      { ...list, materialState: "consumed", materials: [] },
      binding,
      request,
      f.p.now().getTime(),
    ),
  ).toBeNull();

  expect(matchedMaterials(list, binding, request, f.p.now().getTime())).toEqual(
    list,
  );
  expect(await amendmentAtomicRows()).toEqual(before);
  expect(f.fetcher.mock.calls.length).toBe(calls);
  const choice = list.materials[0],
    get = await f.service().get(owner, choice.sourceId);
  expect(await matchedStoredMaterial(get, binding, original, choice)).toEqual(
    file,
  );
  expect(
    await matchedStoredMaterial(
      { ...get, sourceId: "amsource_c75168b2-7014-4d7c-bf78-d95fa8a1539c" },
      binding,
      original,
      choice,
    ),
  ).toBeNull();
  const consume = {
    input: request.input,
    future: request.future,
    sourceId: choice.sourceId,
    effect: "consume_same_holder_terms_amendment" as const,
    idempotencyKey: randomUUID(),
  };
  const missing = await f.service().consumptionHistory(owner, consume);
  expect((await matchedConsumption(missing, binding, consume))?.status).toBe(
    "history_not_found",
  );
  events.length = 0;
  const result = await sendAmendmentConsumption(
    consume,
    (c) => {
      events.push("remember");
      expect(c).toEqual(consume);
    },
    () => {},
    async (c) => {
      events.push("consume");
      return f.service().consume(owner, c);
    },
  );
  expect(events).toEqual(["remember", "consume"]);
  expect((await matchedConsumption(result, binding, consume))?.status).toBe(
    "consumed",
  );
  expect(f.fetcher.mock.calls.length).toBe(calls + 4);
  const history = await f.service().consumptionHistory(owner, consume);
  expect((await matchedConsumption(history, binding, consume))?.status).toBe(
    "history_found",
  );
  expect(
    await matchedConsumption(
      { ...history, commandHash: "0".repeat(64) },
      binding,
      consume,
    ),
  ).toBeNull();
  expect(
    await matchedConsumption(
      history,
      { ...binding, datasetId: "other" },
      consume,
    ),
  ).toBeNull();
  expect(f.fetcher.mock.calls.length).toBe(calls + 4);
});
it("material workbench only exact current F1 reentry, deleted history and no duplicate save", async () => {
  const f = await storeLocatorFixture(),
    request = { input: f.request.input, future: f.request.future };
  expect((await materialService(f).list(owner, request)).materialState).toBe(
    "stored",
  );
  await f.service().delete(owner, f.saved.sourceId!, 1);
  f.fetcher.mockClear();
  const rows = await amendmentAtomicRows(),
    list = await materialService(f).list(owner, request);
  expect(list.materialState).toBe("deleted");
  expect(list.materials).toEqual([]);
  expect(await amendmentAtomicRows()).toEqual(rows);
  expect(f.fetcher).not.toHaveBeenCalled();
});
it.each(["foreign", "F2", "extra", "Context"])(
  "material workbench rejects %s selection without new roots",
  async (kind) => {
    const f = await storeLocatorFixture(),
      request = structuredClone({
        input: f.request.input,
        future: f.request.future,
      });
    if (kind === "foreign") request.future.objectId = "other-F1";
    if (kind === "F2") request.future.revision = 2;
    if (kind === "Context")
      request.input.context.freshnessToken = "b".repeat(43);
    const value =
      kind === "extra" ? { ...request, sourceId: f.saved.sourceId } : request;
    await expect(materialService(f).list(owner, value)).rejects.toThrow();
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("material workbench final exact SQL microsecond collection change rolls back", async () => {
  const f = await storeLocatorFixture(),
    request = { input: f.request.input, future: f.request.future };
  let calls = 0;
  await materialService(f, async () => {
    calls++;
  }).list(owner, request);
  expect(calls).toBeGreaterThan(3);
  const before = await exactWorkbenchControls();
  let count = 0,
    changed = 0;
  await expect(
    materialService(f, async (tx) => {
      if (++count === calls) {
        const r = await tx.query(
          "UPDATE pcl_handover_source_controls SET checked_at=checked_at+interval '1 microsecond' WHERE owner_id=$1 RETURNING control_key",
          [owner.ownerId],
        );
        changed = r.rows.length;
      }
    }).list(owner, request),
  ).rejects.toMatchObject({ code: "amendment_materials_changed" });
  expect(changed).toBeGreaterThan(0);
  expect(await exactWorkbenchControls()).toEqual(before);
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("material workbench list real owner HTTP is complete, bounded and never requests roots", async () => {
  const f = await storeLocatorFixture();
  amendmentHttpSetup(f);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const response = await amendmentHttpSend(
      cookie,
      "acceptance-amendment-materials",
      { input: f.request.input, future: f.request.future },
    );
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.complete).toBe(true);
    expect(result.materials).toHaveLength(1);
    expect(f.fetcher).not.toHaveBeenCalled();
  } finally {
    amendmentHttpCleanup();
  }
});
it.each([
  "anchor",
  "historicalCapture",
  "rawDigest",
  "ledger",
  "currentPerson",
])(
  "material workbench refuses %s drift in actual stored/current closure",
  async (fault) => {
    const f = await storeLocatorFixture(),
      request = { input: f.request.input, future: f.request.future };
    if (fault === "anchor") {
      const r = await db.query(
        "UPDATE pcl_handover_source_controls SET anchor_hash=$2 WHERE owner_id=$1 AND control_key=$3 RETURNING control_key",
        [
          owner.ownerId,
          hash("wrong-root"),
          amendmentControlKey(amendmentControlQuery(f.payload)),
        ],
      );
      expect(r.rows).toHaveLength(2);
    }
    if (fault === "historicalCapture")
      await db.query(
        "UPDATE pcl_capture_versions SET data=jsonb_set(data,'{text}','\"changed synthetic quote\"') WHERE owner_id=$1",
        [owner.ownerId],
      );
    if (fault === "rawDigest")
      await db.query(
        "UPDATE pcl_acceptance_amendment_sources SET data=jsonb_set(data,'{originalDigest}',to_jsonb($2::text)) WHERE owner_id=$1",
        [owner.ownerId, "0".repeat(64)],
      );
    if (fault === "ledger")
      await db.query(
        "UPDATE pcl_acceptance_amendment_history SET original_digest=$2 WHERE owner_id=$1",
        [owner.ownerId, "0".repeat(64)],
      );
    if (fault === "currentPerson")
      await db.query(
        "UPDATE pcl_objects SET payload=jsonb_set(payload,'{confidence,reasons}','[\"changed synthetic person\"]') WHERE owner_id=$1 AND id=$2",
        [owner.ownerId, request.input.member.objectId],
      );
    const before = await amendmentAtomicRows();
    await expect(materialService(f).list(owner, request)).rejects.toThrow();
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it.each(["cancel", "expiry", "backwards"])(
  "material workbench final %s fence returns no material and rolls back callback changes",
  async (fault) => {
    const f = await storeLocatorFixture(),
      request = { input: f.request.input, future: f.request.future };
    let callbacks = 0;
    await materialService(f, async () => {
      callbacks++;
    }).list(owner, request);
    let n = 0,
      fired = false;
    const controller = new AbortController();
    await expect(
      new AmendmentMaterialsService(db, {
        now: f.p.now,
        reauthorize: async () => {
          if (++n !== callbacks) return;
          fired = true;
          if (fault === "cancel") controller.abort();
          if (fault === "expiry") f.p.setNow(f.p.now().getTime() + 10001);
          if (fault === "backwards") f.p.setNow(f.p.now().getTime() - 1);
        },
      }).list(owner, request, controller.signal),
    ).rejects.toThrow();
    expect(fired).toBe(true);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("material workbench complete active dataset raw bound rejects 129 rows without first-page selection", async () => {
  const f = await storeLocatorFixture(),
    source = (
      await db.query(
        "SELECT * FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows[0];
  for (let i = 0; i < 128; i++)
    await db.query(
      "INSERT INTO pcl_acceptance_amendment_sources SELECT (jsonb_populate_record(NULL::pcl_acceptance_amendment_sources,$1::jsonb)).*",
      [
        JSON.stringify({
          ...source,
          id: `amsource_${randomUUID()}`,
          history_key: hash(randomUUID()),
          scope: "personal",
        }),
      ],
    );
  expect(
    (
      await db.query(
        "SELECT id FROM pcl_acceptance_amendment_sources WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(129);
  await expect(
    materialService(f).list(owner, {
      input: f.request.input,
      future: f.request.future,
    }),
  ).rejects.toMatchObject({ code: "amendment_materials_changed" });
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("material workbench HTTP natural session expiry rejects the list with SQL rollback without mocking Date", async () => {
  const f = await amendmentReviewFixture(undefined, true),
    saved = await f.service().store(owner, amendmentStoreCommand(f));
  f.fetcher.mockClear();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
  vi.stubGlobal("fetch", f.fetcher);
  try {
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      before = await amendmentAtomicRows(),
      sessions = (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    let fired = false;
    const target = locatorDatabase(async (tx, sql) => {
      if (fired || !sql.endsWith(") material_source")) return;
      fired = true;
      const r = await tx.query(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1 RETURNING expires_at>clock_timestamp() AS initially_valid",
        [owner.ownerId],
      );
      expect(r.rows).toEqual([{ initially_valid: true }]);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(
        (
          await tx.query(
            "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ).toEqual([{ transaction_valid: true, actually_valid: false }]);
    });
    const response = await amendmentHttpSend(
      cookie,
      "acceptance-amendment-materials",
      { input: f.request.input, future: f.request.future },
      target,
    );
    expect(fired).toBe(true);
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain(saved.sourceId);
    expect(await amendmentAtomicRows()).toEqual(before);
    expect(
      (
        await db.query("SELECT * FROM sessions WHERE user_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(sessions);
    expect(f.fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

it.each(["missingSession", "agent", "partialScope"])(
  "material workbench refuses %s before returning any material",
  async (kind) => {
    const f = await storeLocatorFixture(),
      actor = {
        ...owner,
        ...(kind === "agent"
          ? { clientId: "synthetic-agent" }
          : kind === "partialScope"
            ? { scopes: ["work"] }
            : {}),
      },
      request = { input: f.request.input, future: f.request.future };
    const service =
      kind === "missingSession"
        ? new AmendmentMaterialsService(db, { now: f.p.now })
        : materialService(f);
    await expect(service.list(actor, request)).rejects.toThrow();
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);
it("material workbench counts complete owner saved history including deleted rows without trimming", async () => {
  const f = await storeLocatorFixture(),
    request = { input: f.request.input, future: f.request.future };
  for (let i = 0; i < 128; i++) {
    const future = `mem_material_capacity_${i}`;
    await db.query(
      "INSERT INTO pcl_acceptance_amendment_history(owner_id,history_key,command_key,command_hash,scope,future_id,source_id,dataset_id,original_digest,status) VALUES($1,$2,$3,$4,'personal',$5,$6,'default',$7,'deleted')",
      [
        owner.ownerId,
        amendmentMaterial.acceptanceAmendmentDigest({
          policyVersion: "acceptance-amendment-material-history-1",
          scope: "personal",
          futureId: future,
          successorRevision: 2,
        }),
        hash(randomUUID()),
        hash(randomUUID()),
        future,
        `amsource_${randomUUID()}`,
        hash(randomUUID()),
      ],
    );
    if (i === 126)
      expect(
        (await materialService(f).list(owner, request)).materials,
      ).toHaveLength(1);
  }
  expect(
    (
      await db.query(
        "SELECT history_key FROM pcl_acceptance_amendment_history WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows,
  ).toHaveLength(129);
  await expect(materialService(f).list(owner, request)).rejects.toMatchObject({
    code: "amendment_materials_changed",
  });
  expect(f.fetcher).not.toHaveBeenCalled();
});
it("material workbench must not call an unproven consumed ledger an applied revision while actual F1 remains current", async () => {
  const f = await storeLocatorFixture();
  const r = await db.query(
    "INSERT INTO pcl_acceptance_amendment_consumptions(owner_id,history_key,command_key,command_hash,dataset_id,scope,source_id,event_id,future_id,status) VALUES($1,$2,$3,$4,'default','work',$5,$6,$7,'consumed') RETURNING history_key",
    [
      owner.ownerId,
      acceptanceAmendmentHistoryKey(f.payload),
      hash(randomUUID()),
      hash(randomUUID()),
      f.saved.sourceId,
      `mem_${randomUUID()}`,
      f.request.future.objectId,
    ],
  );
  expect(r.rows).toHaveLength(1);
  expect(
    (
      await db.query(
        "SELECT revision FROM pcl_objects WHERE owner_id=$1 AND id=$2",
        [owner.ownerId, f.request.future.objectId],
      )
    ).rows,
  ).toEqual([{ revision: 1 }]);
  await expect(
    materialService(f).list(owner, {
      input: f.request.input,
      future: f.request.future,
    }),
  ).rejects.toMatchObject({ code: "amendment_materials_changed" });
  expect(f.fetcher).not.toHaveBeenCalled();
});
async function portableMaterialAssociationFixture(
  profile?: "standard" | "declared" | "released" | "amendment" | "amended",
  upgradePeople = false,
) {
  const amendmentFixture =
    profile === "amendment" || profile === "amended"
      ? await amendmentReviewFixture(undefined, true)
      : undefined;
  const amendmentSaved = amendmentFixture
    ? await amendmentFixture
        .service()
        .store(owner, amendmentStoreCommand(amendmentFixture))
    : undefined;
  if (profile === "amended" && amendmentFixture && amendmentSaved)
    expect(
      await amendmentFixture.service().consume(owner, {
        input: amendmentFixture.request.input,
        future: amendmentFixture.request.future,
        sourceId: amendmentSaved.sourceId!,
        effect: "consume_same_holder_terms_amendment",
        idempotencyKey: randomUUID(),
      }),
    ).toMatchObject({ status: "consumed" });
  const standardFixture =
    profile && !amendmentFixture ? await savedStandardFixture() : undefined;
  const f =
    standardFixture ??
    amendmentFixture?.p ??
    (await completeFixture(-1000, true));
  const saved =
    standardFixture?.business ??
    (amendmentFixture
      ? { status: "stored" as const, sourceId: amendmentFixture.sourceId }
      : await f.service().save(owner, f.input, f.raw()));
  if (profile === "released" && standardFixture)
    expect(
      await standardFixture.s.consumeRelease(
        owner,
        standardFixture.business.sourceId!,
        releaseCommand(standardFixture),
      ),
    ).toMatchObject({ status: "committed" });
  if (profile === "declared" && standardFixture)
    expect(
      await standardFixture.s.consumeStandardDeclaration(
        owner,
        standardFixture.business.sourceId!,
        declarationCommand(standardFixture),
      ),
    ).toMatchObject({ status: "committed" });
  const rolePeople: {
    member: MemoryRef;
    principalId: string;
    role: "declare_standard" | "release_original_obligation";
  }[] = [];
  if (standardFixture)
    for (const [principalId, role] of [
      [standardFixture.standard.declarerPrincipalId, "declare_standard"],
      [
        standardFixture.standard.releasePrincipalId,
        "release_original_obligation",
      ],
    ] as const) {
      const result = await memory.commitMemory(owner, {
        scope: "work",
        payload: structuredClone(f.current.member.payload),
        sourceRefs: [],
        derivedFrom: [ref(f.f.event)],
        idempotencyKey: randomUUID(),
      });
      rolePeople.push({ member: ref(result), principalId, role });
    }
  if (saved.status !== "stored" || typeof saved.sourceId !== "string")
    throw Error("material source not stored");
  const historicalPeople = await directoryMembers(db, owner.ownerId, "default");
  if (upgradePeople)
    for (const person of historicalPeople) {
      const current = await new MemoryService(db, { now: f.now }).getMemory(
        owner,
        person.member.objectId,
      );
      if (current.payload.kind !== "entity") throw Error("person fixture");
      await new MemoryService(db, { now: f.now }).commitMemory(owner, {
        objectId: current.id,
        baseRevision: current.revision,
        scope: current.scope,
        payload: {
          ...current.payload,
          confidence: { band: "low", reasons: ["【合成】人物准确版本核对"] },
        },
        sourceRefs: current.sourceRefs,
        derivedFrom: current.derivedFrom,
        idempotencyKey: randomUUID(),
      });
    }
  const destination = await createTestDatabase();
  await ensureAuthSchema(destination);
  await ensureOAuthSchema(destination);
  const recipient: Actor = {
    ownerId: randomUUID(),
    scopes: ["all"],
    operations: ["manage", "read"],
  };
  await destination.query(
    "INSERT INTO users(id,email,password_hash,name,email_verified_at) VALUES($1,$2,'fixture','Synthetic material recipient',clock_timestamp())",
    [recipient.ownerId, `${recipient.ownerId}@example.test`],
  );
  await destination.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [recipient.ownerId],
  );
  const bundle = await new PortabilityService(db, { now: f.now }).export(owner),
    manifest = JSON.parse(new TextDecoder().decode(bundle.files[0].bytes));
  const restored = await new PortabilityService(destination, {
    now: f.now,
  }).restore(recipient, decodePortableZip(encodePortableZip(bundle)));
  const originRoot = generateKeyPairSync("ed25519"),
    directoryRoot = generateKeyPairSync("ed25519"),
    personalRoot = generateKeyPairSync("ed25519");
  const publicPem = (k: typeof originRoot) =>
      k.publicKey.export({ type: "spki", format: "pem" }).toString(),
    privatePem = (k: typeof originRoot) =>
      k.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const people = await directoryMembers(db, owner.ownerId, "default");
  const env = {
    CONTEXT_LAYER_PORTABILITY_SIGNERS: JSON.stringify([
      {
        ownerId: owner.ownerId,
        keyEnv: "PCL_PORTABILITY_SIGNING_KEY_MATERIAL",
      },
    ]),
    PCL_PORTABILITY_SIGNING_KEY_MATERIAL: privatePem(originRoot),
    CONTEXT_LAYER_PORTABILITY_ORIGINS: JSON.stringify([
      {
        connectionId: "origin",
        ownerId: recipient.ownerId,
        sourceOwnerId: owner.ownerId,
        sourceInstance: manifest.originInstance,
        sourcePortabilityId: manifest.ownerPortabilityId,
        publicKey: publicPem(originRoot),
      },
    ]),
    CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES: JSON.stringify([
      {
        connectionId: "origin",
        url: "https://source.example.test/api/portability/origin-package-seal",
        tokenEnv: "PCL_PORTABILITY_SEAL_TOKEN_MATERIAL",
      },
    ]),
    PCL_PORTABILITY_SEAL_TOKEN_MATERIAL: "s".repeat(43),
    CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES: JSON.stringify([
      {
        authorityId: "directory",
        sourceOwnerId: owner.ownerId,
        targetOwnerId: recipient.ownerId,
        sourceInstance: manifest.originInstance,
        sourcePortabilityId: manifest.ownerPortabilityId,
        sourceDatasetId: "default",
        accountSubjectId: "account-subject",
        revision: 1,
        status: "active",
        validFrom: f.iso(-60000),
        expiresAt: f.iso(3600000),
        keyEnv: "PCL_PARTY_DIRECTORY_KEY_MATERIAL",
        parties: people.map((m, i) => ({
          scope: m.scope,
          member: m.member,
          issuerId: f.payload.issuerId,
          principalId:
            rolePeople.find((r) => r.member.objectId === m.member.objectId)
              ?.principalId ??
            (m.member.objectId === f.input.member.objectId
              ? f.payload.acceptance!.principalId
              : `other-person-${i}`),
          keyId: `person-key-${i}`,
          publicKey: publicPem(personalRoot),
          roles: rolePeople.some((r) => r.member.objectId === m.member.objectId)
            ? [
                "person_identity",
                rolePeople.find((r) => r.member.objectId === m.member.objectId)!
                  .role,
              ]
            : m.member.objectId === f.input.member.objectId
              ? ["person_identity", "accept_obligation"]
              : ["person_identity"],
        })),
      },
    ]),
    PCL_PARTY_DIRECTORY_KEY_MATERIAL: privatePem(directoryRoot),
    CONTEXT_LAYER_PORTABILITY_PARTY_AUTHORITIES: JSON.stringify([
      {
        ownerId: recipient.ownerId,
        connectionId: "origin",
        authorityId: "directory",
        accountSubjectId: "account-subject",
        sourceOwnerId: owner.ownerId,
        sourceInstance: manifest.originInstance,
        sourcePortabilityId: manifest.ownerPortabilityId,
        publicKey: publicPem(directoryRoot),
        url: "https://source.example.test/api/portability/origin-party-directory",
        tokenEnv: "PCL_PARTY_DIRECTORY_TOKEN_MATERIAL",
      },
    ]),
    PCL_PARTY_DIRECTORY_TOKEN_MATERIAL: "d".repeat(43),
    CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS: JSON.stringify([
      {
        ownerId: recipient.ownerId,
        connectionId: "origin",
        issuerId: f.payload.issuerId,
        keyId: f.payload.keyId,
        publicKey: f.authority.publicKey,
        acceptedFrom: f.iso(-60000),
        acceptedThrough: f.iso(3600000),
        trust: "historical_material_only",
      },
    ]),
  };
  if (standardFixture) {
    env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify([
      ...JSON.parse(env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS),
      {
        ...JSON.parse(env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS)[0],
        signingDomain: "release_standard",
        publicKey: standardFixture.source.controlPublicKey,
      },
    ]);
    Reflect.set(
      env,
      "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
      JSON.stringify(
        rolePeople.map((r) => ({
          ownerId: recipient.ownerId,
          connectionId: "origin",
          issuerId: f.payload.issuerId,
          scope: "work",
          principalId: r.principalId,
          role: r.role,
          member: r.member,
          recordHash: historicalPeople.find(
            (p) => p.member.objectId === r.member.objectId,
          )!.recordHash,
          validFrom: f.iso(-60000),
          validUntil: f.iso(3600000),
          trust: "historical_principal_role_only",
        })),
      ),
    );
  }
  if (amendmentFixture && amendmentSaved) {
    const record = (
      await db.query<{ data: AcceptanceAmendmentRecord }>(
        "SELECT data FROM pcl_acceptance_amendment_sources WHERE id=$1",
        [amendmentSaved.sourceId],
      )
    ).rows[0].data;
    const authority = amendmentAuthoritySchema.parse(
      JSON.parse(Buffer.from(record.rounds[0].authority, "base64").toString())
        .payload.data,
    );
    const configuration = JSON.parse(
      env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES,
    );
    for (const party of configuration[0].parties) {
      const signed = amendmentFixture.payload.parties.find(
        (p) => p.member.objectId === party.member.objectId,
      );
      if (!signed) continue;
      party.principalId = signed.principalId;
      party.keyId = signed.keyId;
      party.publicKey = authority.bindings.find(
        (p) => p.role === signed.role,
      )!.publicKey;
      party.roles = [...new Set([...party.roles, signed.role])];
    }
    env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES =
      JSON.stringify(configuration);
    env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify([
      ...JSON.parse(env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS),
      ...(["amendment_control", "amendment_issuer"] as const).map(
        (signingDomain) => ({
          ownerId: recipient.ownerId,
          connectionId: "origin",
          issuerId: amendmentFixture.payload.issuerId,
          keyId: amendmentFixture.payload.keyId,
          signingDomain,
          publicKey:
            signingDomain === "amendment_control"
              ? record.connection.controlPublicKey
              : authority.publicKey,
          acceptedFrom: f.iso(-60000),
          acceptedThrough: f.iso(3600000),
          trust: "historical_material_only",
        }),
      ),
    ]);
    Reflect.set(
      env,
      "CONTEXT_LAYER_PORTABILITY_MATERIAL_AMENDMENTS",
      "two-roles-v1",
    );
    Reflect.set(
      env,
      "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
      JSON.stringify(
        amendmentFixture.payload.parties.map((p) => ({
          ownerId: recipient.ownerId,
          connectionId: "origin",
          issuerId: amendmentFixture.payload.issuerId,
          scope: "work",
          principalId: p.principalId,
          role: p.role,
          member: p.member,
          recordHash: historicalPeople.find(
            (m) => m.member.objectId === p.member.objectId,
          )!.recordHash,
          validFrom: f.iso(-60000),
          validUntil: f.iso(3600000),
          trust: "historical_principal_role_only",
        })),
      ),
    );
  }
  if (upgradePeople) {
    Reflect.set(
      env,
      "CONTEXT_LAYER_PORTABILITY_MATERIAL_AMENDMENTS",
      "two-roles-v1",
    );
    if (!Reflect.has(env, "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES"))
      Reflect.set(env, "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES", "[]");
    const configured = JSON.parse(
      env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES,
    )[0].parties as {
      issuerId: string;
      principalId: string;
      scope: string;
      member: MemoryRef;
    }[];
    const links = [];
    for (const party of configured) {
      const old = historicalPeople.find(
        (p) => p.member.objectId === party.member.objectId,
      )!;
      const current = people.find(
        (p) => p.member.objectId === party.member.objectId,
      )!;
      const chain = (
        await db.query<{ row: unknown }>(
          "SELECT to_jsonb(v)-'owner_id'-'dataset_id' AS row FROM pcl_object_versions v WHERE owner_id=$1 AND object_id=$2 AND revision >= $3 AND revision <= $4 ORDER BY revision",
          [
            owner.ownerId,
            party.member.objectId,
            old.member.revision,
            current.member.revision,
          ],
        )
      ).rows.map((r) => r.row);
      links.push({
        ownerId: recipient.ownerId,
        connectionId: "origin",
        sourceOwnerId: owner.ownerId,
        issuerId: party.issuerId,
        scope: party.scope,
        principalId: party.principalId,
        historicalMember: old.member,
        historicalRecordHash: old.recordHash,
        currentMember: current.member,
        currentRecordHash: current.recordHash,
        chainHash: hash(chain),
        trust: "historical_same_person_revision_only",
      });
    }
    Reflect.set(
      env,
      "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
      JSON.stringify(links),
    );
  }
  await new PortableOriginSealsService(destination, {
    env,
    now: f.now,
    reauthorize: async () => {},
    fetch: async (_u, init) =>
      Response.json(
        await new PortableOriginSealsService(db, {
          env,
          now: f.now,
          reauthorize: async () => {},
        }).issue(
          owner,
          JSON.parse(String(init?.body)),
          init?.signal ?? undefined,
        ),
      ),
  }).register(recipient, {
    writeEpoch: 1,
    connectionId: "origin",
    restoreRunId: restored.runId,
    idempotencyKey: randomUUID(),
  });
  const transport = vi.fn<typeof fetch>(async (_u, init) =>
    Response.json(
      await new PortablePartyDirectoryService(db, {
        env,
        now: f.now,
        reauthorize: async () => {},
      }).issue(
        owner,
        JSON.parse(String(init?.body)),
        init?.signal ?? undefined,
      ),
    ),
  );
  const command = {
    writeEpoch: 1,
    connectionId: "origin",
    restoreRunId: restored.runId,
    idempotencyKey: randomUUID(),
  };
  const service = (
    connection = destination,
    reauthorize: (tx: Database) => Promise<void> = async () => {},
  ) =>
    new PortablePartyDirectoryService(connection, {
      env,
      now: f.now,
      fetch: transport,
      reauthorize,
    });
  const status = () =>
    service().status(recipient, {
      writeEpoch: 1,
      restoreRunId: restored.runId,
    });
  return {
    f,
    saved,
    standardFixture,
    amendmentFixture,
    amendmentSaved,
    rolePeople,
    destination,
    recipient,
    restored,
    env,
    command,
    service,
    status,
    transport,
  };
}
it("portable material association: real save, two databases and ZIP register complete original acceptance links", async () => {
  const p = await portableMaterialAssociationFixture();
  try {
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      associationRegistered: true,
      materialBindingsRegistered: true,
      activationAvailable: false,
    });
    expect(await p.status()).toMatchObject({
      partyAssociationCurrent: true,
      materialBindingsCurrent: true,
      materialBindingCount: 1,
      currentTrust: "pending",
    });
    const row = (
      await p.destination.query<{
        data: { bindings: { signatureKind: string; sourceOwnerId: string }[] };
      }>(
        "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
        [p.recipient.ownerId],
      )
    ).rows[0];
    expect(row.data.bindings[0]).toMatchObject({
      signatureKind: "issuer_attestation",
      sourceOwnerId: owner.ownerId,
    });
    expect(JSON.stringify(row)).not.toContain(p.f.raw().toString("base64"));
    expect(p.restored.status).toBe("lifecycle_pending");
    p.transport.mockClear();
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      status: "history_found",
    });
    expect(p.transport).not.toHaveBeenCalled();
  } finally {
    await p.destination.close?.();
  }
});
it("portable material association: current material key withdrawal retires cached links", async () => {
  const p = await portableMaterialAssociationFixture();
  try {
    await p.service().register(p.recipient, p.command);
    p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = "[]";
    expect(await p.status()).toMatchObject({
      materialBindingsCurrent: false,
      partyAssociationCurrent: false,
    });
  } finally {
    await p.destination.close?.();
  }
});
it("portable material association: bad independent issuer key never commits either qualification", async () => {
  const p = await portableMaterialAssociationFixture();
  try {
    const keys = JSON.parse(p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS);
    keys[0].publicKey = generateKeyPairSync("ed25519")
      .publicKey.export({ type: "spki", format: "pem" })
      .toString();
    p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify(keys);
    await expect(
      p.service().register(p.recipient, p.command),
    ).rejects.toMatchObject({ code: "portable_material_issuer_untrusted" });
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(await p.service().history(p.recipient, p.command)).toMatchObject({
      status: "history_reserved",
    });
  } finally {
    await p.destination.close?.();
  }
});
it("portable material association: actual metadata INSERT then session callback failure rolls back all final writes", async () => {
  const p = await portableMaterialAssociationFixture();
  let reached = false;
  try {
    const reauthorize = async (tx: Database) => {
      if (
        (
          await tx.query(
            "SELECT 1 FROM pcl_portability_material_bindings WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows.length
      ) {
        reached = true;
        throw new DomainError(401, "synthetic expired", "unauthenticated");
      }
    };
    await expect(
      p.service(p.destination, reauthorize).register(p.recipient, p.command),
    ).rejects.toMatchObject({ status: 401 });
    expect(reached).toBe(true);
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(await p.service().history(p.recipient, p.command)).toMatchObject({
      status: "history_reserved",
    });
  } finally {
    await p.destination.close?.();
  }
});
it("portable material association: expired first material window remains historical and is never renewed", async () => {
  const p = await portableMaterialAssociationFixture();
  try {
    const original = (
      await db.query<{ data: unknown }>(
        "SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1 AND id=$2",
        [owner.ownerId, p.saved.sourceId],
      )
    ).rows[0].data;
    p.f.setNow(p.f.now().getTime() + 180000);
    await new PortableOriginSealsService(p.destination, {
      env: p.env,
      now: p.f.now,
      reauthorize: async () => {},
      fetch: async (_u, init) =>
        Response.json(
          await new PortableOriginSealsService(db, {
            env: p.env,
            now: p.f.now,
            reauthorize: async () => {},
          }).issue(
            owner,
            JSON.parse(String(init?.body)),
            init?.signal ?? undefined,
          ),
        ),
    }).register(p.recipient, { ...p.command, idempotencyKey: randomUUID() });
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      materialBindingsRegistered: true,
      currentTrust: "pending",
      canApply: false,
    });
    expect(
      (
        await db.query<{ data: unknown }>(
          "SELECT data FROM pcl_handover_business_sources WHERE owner_id=$1 AND id=$2",
          [owner.ownerId, p.saved.sourceId],
        )
      ).rows[0].data,
    ).toEqual(original);
  } finally {
    await p.destination.close?.();
  }
});
function interceptPortableMaterial(
  db: Database,
  after: (tx: Database) => Promise<void>,
  finalReferenceRead = false,
): Database {
  let reached = false,
    inserted = false;
  const wrap = (connection: Database): Database => ({
    query: async <T>(sql: string, params?: unknown[]) => {
      const r = await connection.query<T>(sql, params);
      if (sql.startsWith("INSERT INTO pcl_portability_material_bindings"))
        inserted = true;
      if (
        !reached &&
        (finalReferenceRead
          ? inserted && sql.startsWith("SELECT snapshot->'sourceEvidence'")
          : sql.startsWith("INSERT INTO pcl_portability_material_bindings"))
      ) {
        reached = true;
        await after(connection);
      }
      return r;
    },
    transaction: (fn) => connection.transaction((tx) => fn(wrap(tx))),
  });
  return wrap(db);
}
it("portable material association: INSERT then unrelated SQL microsecond change rejects and restores the user row", async () => {
  const p = await portableMaterialAssociationFixture();
  let reached = false;
  try {
    const old = (
      await p.destination.query(
        "SELECT to_jsonb(u) AS row FROM users u WHERE id=$1",
        [p.recipient.ownerId],
      )
    ).rows;
    const intercepted = interceptPortableMaterial(p.destination, async (tx) => {
      reached = true;
      const changed = await tx.query(
        "UPDATE users SET created_at=created_at+interval '1 microsecond' WHERE id=$1 RETURNING to_jsonb(users) AS row",
        [p.recipient.ownerId],
      );
      expect(changed.rows).toHaveLength(1);
      expect(changed.rows).not.toEqual(old);
    });
    await expect(
      p.service(intercepted).register(p.recipient, p.command),
    ).rejects.toThrow();
    expect(reached).toBe(true);
    expect(
      (
        await p.destination.query(
          "SELECT to_jsonb(u) AS row FROM users u WHERE id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toEqual(old);
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(await p.service().history(p.recipient, p.command)).toMatchObject({
      status: "history_reserved",
    });
  } finally {
    await p.destination.close?.();
  }
});
async function portableNaturalMaterialExpiry(
  stage: "metadata INSERT" | "final reference read",
  profile?: "standard" | "amendment",
  upgradePeople = false,
) {
  const p = await portableMaterialAssociationFixture(profile, upgradePeople);
  let reached = false;
  try {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_URL", "https://target.example.test");
    for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
    vi.stubGlobal("fetch", p.transport);
    const cookie = sessionCookie(
      await createSession(p.destination, p.recipient.ownerId),
    );
    if (stage === "final reference read")
      await p.destination.query(
        "UPDATE sessions SET expires_at=clock_timestamp()+interval '5 seconds' WHERE user_id=$1",
        [p.recipient.ownerId],
      );
    const intercepted = interceptPortableMaterial(
      p.destination,
      async (tx) => {
        reached = true;
        if (stage === "metadata INSERT")
          await tx.query(
            "UPDATE sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE user_id=$1",
            [p.recipient.ownerId],
          );
        expect(
          (
            await tx.query<{ valid: boolean }>(
              "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE user_id=$1",
              [p.recipient.ownerId],
            )
          ).rows[0].valid,
        ).toBe(true);
        const waitMs =
          stage === "metadata INSERT"
            ? 100
            : Number(
                (
                  await tx.query<{ remaining: number }>(
                    "SELECT EXTRACT(EPOCH FROM(expires_at-clock_timestamp()))*1000 AS remaining FROM sessions WHERE user_id=$1",
                    [p.recipient.ownerId],
                  )
                ).rows[0].remaining,
              ) + 50;
        expect(waitMs).toBeGreaterThan(0);
        expect(waitMs).toBeLessThan(5100);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
        expect(
          (
            await tx.query<{
              transaction_valid: boolean;
              actually_valid: boolean;
            }>(
              "SELECT expires_at>now() AS transaction_valid,expires_at>clock_timestamp() AS actually_valid FROM sessions WHERE user_id=$1",
              [p.recipient.ownerId],
            )
          ).rows[0],
        ).toEqual({ transaction_valid: true, actually_valid: false });
      },
      stage === "final reference read",
    );
    const response = await handleApi(
      new Request(
        "https://target.example.test/api/v2/portability/register-origin-party-directory",
        {
          method: "POST",
          headers: {
            Origin: "https://target.example.test",
            Cookie: cookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(p.command),
        },
      ),
      "/v2/portability/register-origin-party-directory",
      intercepted,
    );
    expect(reached).toBe(true);
    expect(response.status).toBe(401);
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await p.destination.query<{ valid: boolean }>(
          "SELECT expires_at>clock_timestamp() AS valid FROM sessions WHERE user_id=$1",
          [p.recipient.ownerId],
        )
      ).rows[0].valid,
    ).toBe(stage === "metadata INSERT");
    expect(await p.service().history(p.recipient, p.command)).toMatchObject({
      status: "history_reserved",
    });
  } finally {
    vi.unstubAllGlobals();
    await p.destination.close?.();
  }
}
it.each(["metadata INSERT", "final reference read"] as const)(
  "portable material association: actual HTTP natural session expiry after %s is 401 with all final writes rolled back",
  async (stage) => portableNaturalMaterialExpiry(stage),
);

it.each(["cancel", "deadline", "configuration", "metadata"])(
  "portable material association: metadata INSERT then %s change cannot commit",
  async (kind) => {
    const p = await portableMaterialAssociationFixture(),
      abort = new AbortController();
    let reached = false;
    try {
      const intercepted = interceptPortableMaterial(
        p.destination,
        async (tx) => {
          reached = true;
          if (kind === "cancel") abort.abort();
          if (kind === "deadline") p.f.setNow(p.f.now().getTime() + 10000);
          if (kind === "configuration")
            p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = "[]";
          if (kind === "metadata") {
            const changed = await tx.query(
              "UPDATE pcl_portability_material_bindings SET data=jsonb_set(data,'{bindings,0,principalId}','\"wrong-principal\"') WHERE owner_id=$1 RETURNING owner_id",
              [p.recipient.ownerId],
            );
            expect(changed.rows).toHaveLength(1);
          }
        },
      );
      await expect(
        p.service(intercepted).register(p.recipient, p.command, abort.signal),
      ).rejects.toThrow();
      expect(reached).toBe(true);
      expect(
        (
          await p.destination.query(
            "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(await p.service().history(p.recipient, p.command)).toMatchObject({
        status: "history_reserved",
      });
    } finally {
      await p.destination.close?.();
    }
  },
);
it("portable material association: its actual metadata and keys are absent from the exported ZIP", async () => {
  const p = await portableMaterialAssociationFixture();
  try {
    await p.service().register(p.recipient, p.command);
    const archive = decodePortableZip(
      encodePortableZip(
        await new PortabilityService(p.destination, { now: p.f.now }).export(
          p.recipient,
        ),
      ),
    );
    const text = archive.files
      .map((file) => new TextDecoder().decode(file.bytes))
      .join("");
    expect(text).not.toContain("portable-material-role-bindings-1");
    expect(text).not.toContain("historical_material_only");
    expect(text).not.toContain(p.command.idempotencyKey);
    expect(await p.status()).toMatchObject({ materialBindingsCurrent: true });
  } finally {
    await p.destination.close?.();
  }
});
it("portable material association: old directory history cannot be retroactively promoted when issuer trust is later configured", async () => {
  const p = await portableMaterialAssociationFixture();
  try {
    const keys = p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS;
    Reflect.deleteProperty(p.env, "CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS");
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      materialBindingsRegistered: false,
    });
    p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = keys;
    p.transport.mockClear();
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      status: "history_found",
    });
    expect(p.transport).not.toHaveBeenCalled();
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(await p.status()).toMatchObject({ materialBindingsCurrent: false });
  } finally {
    await p.destination.close?.();
  }
});
it("portable material association: self-consistent cached metadata is independently rebuilt from original signatures", async () => {
  const p = await portableMaterialAssociationFixture();
  try {
    await p.service().register(p.recipient, p.command);
    const changed = await p.destination.query(
      "UPDATE pcl_portability_material_bindings SET data=jsonb_set(data,'{bindings,0,principalId}','\"another-principal\"') WHERE owner_id=$1 RETURNING owner_id",
      [p.recipient.ownerId],
    );
    expect(changed.rows).toHaveLength(1);
    expect(await p.status()).toMatchObject({
      partyAssociationCurrent: true,
      materialBindingsCurrent: false,
    });
  } finally {
    await p.destination.close?.();
  }
});

it.each(["standard", "declared", "released"] as const)(
  "portable standard association: real %s save and effect history survives two-database ZIP association",
  async (profile) => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      expect(await p.service().register(p.recipient, p.command)).toMatchObject({
        associationRegistered: true,
        materialBindingsRegistered: true,
        currentTrust: "pending",
        activationAvailable: false,
      });
      expect(await p.status()).toMatchObject({
        partyAssociationCurrent: true,
        materialBindingsCurrent: true,
        materialBindingCount: 2,
      });
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("APP_URL", "https://target.example.test");
      for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
      const cookie = sessionCookie(
        await createSession(p.destination, p.recipient.ownerId),
      );
      const response = await handleApi(
        new Request(
          `https://target.example.test/api/v2/portability/restores/${p.restored.runId}`,
          { headers: { Cookie: cookie } },
        ),
        `/v2/portability/restores/${p.restored.runId}`,
        p.destination,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        active: false,
        status: "lifecycle_pending",
        partyAssociation: {
          materialBindingsCurrent: true,
          materialBindingCount: 2,
          activationAvailable: false,
        },
      });
      const row = (
        await p.destination.query<{
          data: {
            policyVersion: string;
            bindings: {
              roles: { principalId: string; role: string; member: MemoryRef }[];
            }[];
          };
        }>(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows[0].data;
      expect(row.policyVersion).toBe("portable-material-role-bindings-2");
      const all = row.bindings.flatMap((b) => b.roles);
      for (const r of p.rolePeople)
        expect(all).toContainEqual(
          expect.objectContaining({
            principalId: r.principalId,
            role: r.role,
            member: r.member,
          }),
        );
      p.transport.mockClear();
      expect(await p.service().register(p.recipient, p.command)).toMatchObject({
        status: "history_found",
      });
      expect(p.transport).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      await p.destination.close?.();
    }
  },
);
it.each(["historicalRole", "standardRoot", "directoryRole"])(
  "portable standard association: %s withdrawal refuses new qualification atomically",
  async (kind) => {
    const p = await portableMaterialAssociationFixture("standard");
    try {
      if (kind === "historicalRole")
        Reflect.set(p.env, "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES", "[]");
      if (kind === "standardRoot")
        p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS = JSON.stringify(
          JSON.parse(p.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS).filter(
            (k: { signingDomain?: string }) => !k.signingDomain,
          ),
        );
      if (kind === "directoryRole") {
        const c = JSON.parse(p.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES);
        c[0].parties.find(
          (r: { principalId: string }) =>
            r.principalId === p.rolePeople[0].principalId,
        ).roles = ["person_identity"];
        p.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES = JSON.stringify(c);
      }
      await expect(
        p.service().register(p.recipient, p.command),
      ).rejects.toThrow();
      expect(
        (
          await p.destination.query(
            "SELECT 1 FROM pcl_portability_material_bindings WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT 1 FROM pcl_portability_party_controls WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(await p.service().history(p.recipient, p.command)).toMatchObject({
        status: "history_reserved",
      });
    } finally {
      await p.destination.close?.();
    }
  },
);
it("portable standard association: current status independently rejects rewritten historical role metadata", async () => {
  const p = await portableMaterialAssociationFixture("released");
  try {
    await p.service().register(p.recipient, p.command);
    const changed = await p.destination.query(
      "UPDATE pcl_portability_material_bindings SET data=jsonb_set(data,'{bindings,0,roles,0,historicalRoleHash}',$2::jsonb) WHERE owner_id=$1 RETURNING owner_id",
      [p.recipient.ownerId, JSON.stringify("d".repeat(64))],
    );
    expect(changed.rows).toHaveLength(1);
    expect(await p.status()).toMatchObject({
      partyAssociationCurrent: true,
      materialBindingsCurrent: false,
      materialBindingCount: 0,
    });
  } finally {
    await p.destination.close?.();
  }
});
it.each(["roles", "session", "microsecond"])(
  "portable standard association: v2 INSERT then %s change rolls back metadata and qualification",
  async (kind) => {
    const p = await portableMaterialAssociationFixture("standard");
    let reached = false;
    try {
      const intercepted = interceptPortableMaterial(
        p.destination,
        async (tx) => {
          reached = true;
          if (kind === "roles")
            Reflect.set(
              p.env,
              "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
              "[]",
            );
          if (kind === "session")
            throw new DomainError(
              401,
              "synthetic session ended",
              "unauthenticated",
            );
          if (kind === "microsecond") {
            const r = await tx.query(
              "UPDATE users SET created_at=created_at+interval '1 microsecond' WHERE id=$1 RETURNING id",
              [p.recipient.ownerId],
            );
            expect(r.rows).toHaveLength(1);
          }
        },
      );
      await expect(
        p.service(intercepted).register(p.recipient, p.command),
      ).rejects.toThrow();
      expect(reached).toBe(true);
      expect(
        (
          await p.destination.query(
            "SELECT 1 FROM pcl_portability_material_bindings WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT 1 FROM pcl_portability_party_controls WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(await p.service().history(p.recipient, p.command)).toMatchObject({
        status: "history_reserved",
      });
    } finally {
      await p.destination.close?.();
    }
  },
);

it("portable standard association: natural SQL session expiry during the final material reference read is HTTP401 and atomic rollback", async () =>
  portableNaturalMaterialExpiry("final reference read", "standard"));
it("portable standard association: role configuration withdrawal retires current v2 association without rewriting history", async () => {
  const p = await portableMaterialAssociationFixture("standard");
  try {
    await p.service().register(p.recipient, p.command);
    p.transport.mockClear();
    Reflect.set(p.env, "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES", "[]");
    expect(await p.status()).toMatchObject({
      partyAssociationCurrent: false,
      materialBindingsCurrent: false,
    });
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      status: "history_found",
    });
    expect(p.transport).not.toHaveBeenCalled();
    expect(
      (
        await p.destination.query(
          "SELECT 1 FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(1);
  } finally {
    await p.destination.close?.();
  }
});

it.each(["amendment", "amended"] as const)(
  "portable amendment association: real %s source and two personal signatures bind exact history after ZIP restore",
  async (profile) => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      expect(await p.service().register(p.recipient, p.command)).toMatchObject({
        associationRegistered: true,
        materialBindingsRegistered: true,
        currentTrust: "pending",
        activationAvailable: false,
      });
      expect(await p.status()).toMatchObject({
        materialBindingsCurrent: true,
        materialBindingCount: 2,
        activationAvailable: false,
      });
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("APP_URL", "https://target.example.test");
      for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
      const cookie = sessionCookie(
        await createSession(p.destination, p.recipient.ownerId),
      );
      const path = `/v2/portability/restores/${p.restored.runId}`;
      const response = await handleApi(
        new Request(`https://target.example.test/api${path}`, {
          headers: { cookie },
        }),
        path,
        p.destination,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        active: false,
        status: "lifecycle_pending",
        partyAssociation: {
          materialBindingsCurrent: true,
          materialBindingCount: 2,
          activationAvailable: false,
        },
      });
      const metadata = (
        await p.destination.query<{ data: Record<string, unknown> }>(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows[0].data;
      expect(metadata.policyVersion).toBe("portable-material-role-bindings-3");
      expect(metadata.bindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceKind: "amendment",
            sourceId: p.amendmentSaved!.sourceId,
            signatureKind: "source_and_two_role_signatures",
            roles: expect.arrayContaining(
              p.amendmentFixture!.payload.parties.map((party) =>
                expect.objectContaining({
                  role: party.role,
                  principalId: party.principalId,
                  keyId: party.keyId,
                  member: party.member,
                }),
              ),
            ),
            effects:
              profile === "amended"
                ? [
                    expect.objectContaining({
                      futureId: p.amendmentFixture!.future.objectId,
                    }),
                  ]
                : [],
          }),
        ]),
      );
      const calls = p.transport.mock.calls.length;
      expect(await p.service().register(p.recipient, p.command)).toMatchObject({
        status: "history_found",
      });
      expect(p.transport).toHaveBeenCalledTimes(calls);
    } finally {
      await p.destination.close?.();
    }
  },
);

async function amendmentAssociationCollector(
  p: Awaited<ReturnType<typeof portableMaterialAssociationFixture>>,
) {
  const people = await directoryMembers(db, owner.ownerId, "default");
  const parties: ReturnType<typeof directoryPartySchema.parse>[] = JSON.parse(
    p.env.CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES,
  )[0].parties.map((party: Record<string, unknown>) =>
    directoryPartySchema.parse({
      ...party,
      recordHash: people.find((m) => hash(m.member) === hash(party.member))!
        .recordHash,
    }),
  );
  const env: Record<string, string | undefined> = { ...p.env };
  for (const key of [
    "CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS",
    "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
  ])
    env[key] = JSON.stringify(
      JSON.parse(env[key]!).map((r: Record<string, unknown>) => ({
        ...r,
        ownerId: owner.ownerId,
      })),
    );
  const input = {
    ownerId: owner.ownerId,
    datasetId: "default",
    sourceOwnerId: owner.ownerId,
    connectionId: "origin",
    parties,
    env,
  };
  const collect = () => collectMaterialBindings(db, input);
  expect(await collect()).toMatchObject({
    policyVersion: "portable-material-role-bindings-3",
    bindings: expect.any(Array),
  });
  return { input, collect };
}
it.each([
  "control root",
  "issuer key",
  "holder role",
  "role interval",
  "personal key",
  "key id",
])(
  "portable amendment association: independent %s mismatch rejects exact saved signatures",
  async (fault) => {
    const p = await portableMaterialAssociationFixture("amendment");
    try {
      const c = await amendmentAssociationCollector(p);
      const keys = JSON.parse(
          c.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS!,
        ),
        roles = JSON.parse(
          c.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES!,
        );
      if (fault === "control root" || fault === "issuer key") {
        keys.find(
          (k: { signingDomain?: string }) =>
            k.signingDomain ===
            (fault === "control root"
              ? "amendment_control"
              : "amendment_issuer"),
        ).publicKey = generateKeyPairSync("ed25519")
          .publicKey.export({ type: "spki", format: "pem" })
          .toString();
        c.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS =
          JSON.stringify(keys);
      }
      if (fault === "holder role")
        roles.splice(
          roles.findIndex(
            (r: { role: string }) => r.role === "obligation_holder_consent",
          ),
          1,
        );
      if (fault === "role interval")
        roles[0].validFrom = p.f.now().toISOString();
      c.input.env.CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES =
        JSON.stringify(roles);
      const party = c.input.parties.find((p) =>
        p.roles.includes("obligation_holder_consent"),
      )!;
      if (fault === "personal key")
        party.publicKey = generateKeyPairSync("ed25519")
          .publicKey.export({ type: "spki", format: "pem" })
          .toString();
      if (fault === "key id") party.keyId = "borrowed-key";
      await expect(c.collect()).rejects.toMatchObject({ status: 409 });
    } finally {
      await p.destination.close?.();
    }
  },
);
it.each([
  "object locator",
  "capture history",
  "seven refs",
  "parent",
  "effect digest",
  "effect epoch",
  "effect absent",
  "event body",
  "reference digest",
])(
  "portable amendment association: actual %s mutation rejects the entire historical set",
  async (fault) => {
    const p = await portableMaterialAssociationFixture("amended");
    try {
      const c = await amendmentAssociationCollector(p);
      let sql = "";
      if (fault === "object locator")
        sql =
          "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{id}','\"wrong-object\"') WHERE object_id=$1";
      if (fault === "capture history")
        sql =
          "UPDATE pcl_capture_versions SET data=jsonb_set(data,'{text}','\"wrong original quotation\"') WHERE capture_id IN (SELECT id FROM pcl_captures)";
      if (fault === "seven refs")
        sql =
          "UPDATE pcl_acceptance_amendment_sources SET history_refs='[]'::jsonb";
      if (fault === "parent")
        sql =
          "UPDATE pcl_acceptance_amendment_sources SET parent_source_id='missing-parent'";
      if (fault === "effect digest")
        sql =
          "UPDATE pcl_acceptance_amendment_effects SET data=jsonb_set(data,'{storedRecordDigest}',to_jsonb(repeat('f',64)))";
      if (fault === "effect epoch")
        sql =
          "UPDATE pcl_acceptance_amendment_effects SET data=jsonb_set(data,'{writeEpoch}','0')";
      if (fault === "effect absent")
        sql = "DELETE FROM pcl_acceptance_amendment_effects";
      if (fault === "event body")
        sql =
          "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{payload,value}','\"rewritten event\"') WHERE object_id IN (SELECT id FROM pcl_acceptance_amendment_effects)";
      if (fault === "reference digest")
        sql =
          "UPDATE pcl_objects SET source_evidence=jsonb_set(source_evidence,'{0,recordDigest}',to_jsonb(repeat('e',64))) WHERE id IN (SELECT id FROM pcl_acceptance_amendment_effects)";
      const changed = await db.query(
        sql + (fault === "effect absent" ? " RETURNING id" : " RETURNING 1"),
        fault === "object locator"
          ? [p.amendmentFixture!.payload.future.objectId]
          : [],
      );
      expect(changed.rows.length).toBeGreaterThan(0);
      await expect(c.collect()).rejects.toBeDefined();
    } finally {
      await p.destination.close?.();
    }
  },
);
it.each(["configuration", "session", "microsecond"])(
  "portable amendment association: final metadata INSERT then %s failure rolls back all association writes",
  async (fault) => {
    const p = await portableMaterialAssociationFixture("amendment");
    let reached = false;
    try {
      const intercepted = interceptPortableMaterial(
        p.destination,
        async (tx) => {
          reached = true;
          if (fault === "session")
            throw new DomainError(
              401,
              "合成会话失效",
              "synthetic_session_invalid",
            );
          if (fault === "configuration")
            Reflect.set(
              p.env,
              "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES",
              "[]",
            );
          if (fault === "microsecond")
            expect(
              (
                await tx.query(
                  "UPDATE users SET created_at=created_at+interval '1 microsecond' WHERE id=$1 RETURNING id",
                  [p.recipient.ownerId],
                )
              ).rows,
            ).toHaveLength(1);
        },
      );
      await expect(
        p.service(intercepted).register(p.recipient, p.command),
      ).rejects.toBeDefined();
      expect(reached).toBe(true);
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_portability_material_bindings WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(await p.service().history(p.recipient, p.command)).toMatchObject({
        status: "history_reserved",
      });
    } finally {
      await p.destination.close?.();
    }
  },
);
it("portable amendment association: last material read naturally expired actual HTTP session returns 401 and rolls back", async () =>
  portableNaturalMaterialExpiry("final reference read", "amendment"));
it("portable amendment association: current status independently rejects modified cached role metadata and never activates restore", async () => {
  const p = await portableMaterialAssociationFixture("amended");
  try {
    await p.service().register(p.recipient, p.command);
    expect(await p.status()).toMatchObject({ materialBindingsCurrent: true });
    expect(
      (
        await p.destination.query(
          "UPDATE pcl_portability_material_bindings SET data=jsonb_set(data,'{bindings,0,originalDigest}',to_jsonb(repeat('a',64))) WHERE owner_id=$1 RETURNING owner_id",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(1);
    expect(await p.status()).toMatchObject({
      materialBindingsCurrent: false,
      activationAvailable: false,
    });
  } finally {
    await p.destination.close?.();
  }
});
it("portable amendment association: independently self-signed consumption control roots cannot borrow a trusted stored source", async () => {
  const p = await portableMaterialAssociationFixture("amended");
  try {
    const c = await amendmentAssociationCollector(p);
    const effect = (
      await db.query<{
        id: string;
        data: {
          storedRecordDigest: string;
          writeEpoch: number;
          verification: Omit<AcceptanceAmendmentRecord, "originalBase64">;
        };
      }>("SELECT id,data FROM pcl_acceptance_amendment_effects")
    ).rows[0];
    const raw = (
      await db.query<{ data: AcceptanceAmendmentRecord }>(
        "SELECT data FROM pcl_acceptance_amendment_sources",
      )
    ).rows[0].data;
    const root = generateKeyPairSync("ed25519");
    const record = {
      ...effect.data.verification,
      originalBase64: raw.originalBase64,
    };
    record.connection.controlPublicKey = root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
    for (const round of record.rounds)
      for (const plane of ["authority", "lifecycle"] as const) {
        const envelope: AmendmentControlEnvelope = JSON.parse(
          Buffer.from(round[plane], "base64").toString(),
        );
        envelope.signature = sign(
          null,
          amendmentControlSigningBytes(envelope.payload),
          root.privateKey,
        ).toString("base64url");
        round[plane] = Buffer.from(
          encodeAmendmentControlEnvelope(envelope),
        ).toString("base64");
      }
    const binding = p.amendmentFixture!.bindingInput;
    // Cryptographically valid under its replacement root and complete original history.
    expect(
      validateAcceptanceAmendmentRecord(record, binding).historyKey,
    ).toBeDefined();
    const described = describeAcceptanceAmendmentEffect(
      p.amendmentSaved!.sourceId!,
      effect.id,
      record,
      binding,
    );
    const reference = described.effects.event.sourceEvidence;
    const { originalBase64: _original, ...verification } = record;
    expect(_original).toBe(raw.originalBase64);
    await db.query(
      "UPDATE pcl_acceptance_amendment_effects SET data=$1::jsonb WHERE id=$2",
      [JSON.stringify({ ...effect.data, verification }), effect.id],
    );
    await db.query(
      "UPDATE pcl_objects SET source_evidence=$1::jsonb WHERE id=$2",
      [JSON.stringify(reference), effect.id],
    );
    await db.query(
      "UPDATE pcl_object_versions SET snapshot=jsonb_set(snapshot,'{sourceEvidence}',$1::jsonb) WHERE object_id=$2",
      [JSON.stringify(reference), effect.id],
    );
    await expect(c.collect()).rejects.toMatchObject({
      code: "portable_material_issuer_untrusted",
    });
  } finally {
    await p.destination.close?.();
  }
});
it("portable amendment association: historical roles withdrawn after registration retire current qualification without rewriting original history", async () => {
  const p = await portableMaterialAssociationFixture("amended");
  try {
    await p.service().register(p.recipient, p.command);
    expect(await p.status()).toMatchObject({ materialBindingsCurrent: true });
    const before = (
      await p.destination.query(
        "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
        [p.recipient.ownerId],
      )
    ).rows;
    Reflect.set(p.env, "CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES", "[]");
    expect(await p.status()).toMatchObject({
      materialBindingsCurrent: false,
      activationAvailable: false,
    });
    const calls = p.transport.mock.calls.length;
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      status: "history_found",
      activationAvailable: false,
    });
    expect(p.transport).toHaveBeenCalledTimes(calls);
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toEqual(before);
  } finally {
    await p.destination.close?.();
  }
});

it.each([
  undefined,
  "standard",
  "declared",
  "released",
  "amendment",
  "amended",
] as const)(
  "portable person version association: actual %s material history remains signed at the old person while ZIP directory binds the new version",
  async (profile) => {
    const p = await portableMaterialAssociationFixture(profile, true);
    try {
      expect(await p.service().register(p.recipient, p.command)).toMatchObject({
        associationRegistered: true,
        materialBindingsRegistered: true,
        activationAvailable: false,
      });
      expect(await p.status()).toMatchObject({
        materialBindingsCurrent: true,
        materialBindingCount: profile ? 2 : 1,
        activationAvailable: false,
      });
      const meta = (
        await p.destination.query<{
          data: {
            policyVersion: string;
            personVersions: {
              historicalMember: MemoryRef;
              currentMember: MemoryRef;
            }[];
          };
        }>(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows[0].data;
      expect(meta.policyVersion).toBe("portable-material-role-bindings-4");
      expect(meta.personVersions.length).toBeGreaterThan(0);
      expect(
        meta.personVersions.every(
          (p) =>
            p.historicalMember.revision === 1 &&
            p.currentMember.revision === 2 &&
            p.historicalMember.objectId === p.currentMember.objectId,
        ),
      ).toBe(true);
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("APP_URL", "https://target.example.test");
      for (const [k, v] of Object.entries(p.env)) vi.stubEnv(k, v);
      const cookie = sessionCookie(
          await createSession(p.destination, p.recipient.ownerId),
        ),
        path = `/v2/portability/restores/${p.restored.runId}`;
      const response = await handleApi(
        new Request(`https://target.example.test/api${path}`, {
          headers: { cookie },
        }),
        path,
        p.destination,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        active: false,
        status: "lifecycle_pending",
        partyAssociation: {
          materialBindingsCurrent: true,
          activationAvailable: false,
        },
      });
    } finally {
      await p.destination.close?.();
    }
  },
);
it.each(["missing mapping", "empty mapping", "other source"])(
  "portable person version association: %s cannot register a partial set or leave final qualification rows",
  async (fault) => {
    const p = await portableMaterialAssociationFixture("amended", true);
    try {
      if (fault === "missing mapping")
        Reflect.deleteProperty(
          p.env,
          "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
        );
      if (fault === "empty mapping")
        Reflect.set(
          p.env,
          "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
          "[]",
        );
      if (fault === "other source")
        Reflect.set(
          p.env,
          "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
          JSON.stringify(
            JSON.parse(
              String(
                Reflect.get(
                  p.env,
                  "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
                ),
              ),
            ).map((m: Record<string, unknown>) => ({
              ...m,
              sourceOwnerId: randomUUID(),
            })),
          ),
        );
      await expect(
        p.service().register(p.recipient, p.command),
      ).rejects.toBeDefined();
      expect(
        (
          await p.destination.query(
            "SELECT 1 FROM pcl_portability_material_bindings WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT 1 FROM pcl_portability_party_controls WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(await p.service().history(p.recipient, p.command)).toMatchObject({
        status: "history_reserved",
      });
    } finally {
      await p.destination.close?.();
    }
  },
);
it.each(["configuration", "history chain", "session"])(
  "portable person version association: v4 INSERT then %s failure atomically rolls back association and control",
  async (fault) => {
    const p = await portableMaterialAssociationFixture("amendment", true);
    let reached = false;
    try {
      const intercepted = interceptPortableMaterial(
        p.destination,
        async (tx) => {
          reached = true;
          if (fault === "configuration")
            Reflect.set(
              p.env,
              "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
              "[]",
            );
          if (fault === "session")
            throw new DomainError(
              401,
              "合成会话退出",
              "synthetic_session_invalid",
            );
          if (fault === "history chain")
            expect(
              (
                await tx.query(
                  "UPDATE pcl_object_versions SET commit_sequence=commit_sequence+1 WHERE owner_id=$1 AND revision=2 RETURNING object_id",
                  [p.recipient.ownerId],
                )
              ).rows.length,
            ).toBeGreaterThan(0);
        },
      );
      await expect(
        p.service(intercepted).register(p.recipient, p.command),
      ).rejects.toBeDefined();
      expect(reached).toBe(true);
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_portability_material_bindings WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_portability_party_controls WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(await p.service().history(p.recipient, p.command)).toMatchObject({
        status: "history_reserved",
      });
    } finally {
      await p.destination.close?.();
    }
  },
);
it("portable person version association: cached mapping substitution cannot report current association", async () => {
  const p = await portableMaterialAssociationFixture("amendment", true);
  try {
    await p.service().register(p.recipient, p.command);
    expect(await p.status()).toMatchObject({ materialBindingsCurrent: true });
    expect(
      (
        await p.destination.query(
          "UPDATE pcl_portability_material_bindings SET data=jsonb_set(data,'{personVersions,0,chainHash}',to_jsonb(repeat('f',64))) WHERE owner_id=$1 RETURNING owner_id",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toHaveLength(1);
    expect(await p.status()).toMatchObject({
      materialBindingsCurrent: false,
      activationAvailable: false,
    });
  } finally {
    await p.destination.close?.();
  }
});
it("portable person version association: mapping withdrawal retires current status and old command remains history only", async () => {
  const p = await portableMaterialAssociationFixture("amended", true);
  try {
    await p.service().register(p.recipient, p.command);
    expect(await p.status()).toMatchObject({ materialBindingsCurrent: true });
    const before = (
      await p.destination.query(
        "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
        [p.recipient.ownerId],
      )
    ).rows;
    Reflect.set(
      p.env,
      "CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS",
      "[]",
    );
    expect(await p.status()).toMatchObject({
      materialBindingsCurrent: false,
      activationAvailable: false,
    });
    const calls = p.transport.mock.calls.length;
    expect(await p.service().register(p.recipient, p.command)).toMatchObject({
      status: "history_found",
    });
    expect(p.transport).toHaveBeenCalledTimes(calls);
    expect(
      (
        await p.destination.query(
          "SELECT data FROM pcl_portability_material_bindings WHERE owner_id=$1",
          [p.recipient.ownerId],
        )
      ).rows,
    ).toEqual(before);
  } finally {
    await p.destination.close?.();
  }
});
it("portable person version association: actual verified owner HTTP session expiry after final reads is 401", async () =>
  portableNaturalMaterialExpiry("final reference read", "amendment", true));
import { NativeRestoreActivationService } from "../src/server/context-layer/native-restore-activation";
for (const profile of [
  undefined,
  "standard",
  "declared",
  "released",
  "amendment",
  "amended",
] as const)
  it(`native ordinary activation: real ${profile ?? "business"} material remains pending even with a falsified verified flag`, async () => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      await db.query(
        "UPDATE pcl_owner_routes SET backend='pcl' WHERE owner_id=$1",
        [owner.ownerId],
      );
      const portable = new PortabilityService(db, { now: p.f.now });
      const bundle = await portable.export(owner),
        restored = await portable.restore(
          owner,
          decodePortableZip(encodePortableZip(bundle)),
        );
      expect(restored.status).toBe("lifecycle_pending");
      const changed = await db.query(
        "UPDATE pcl_restore_runs SET status='verified_isolated' WHERE owner_id=$1 AND id=$2 RETURNING *",
        [owner.ownerId, restored.runId],
      );
      expect(changed.rows).toHaveLength(1);
      const epoch = Number(
        (
          await db.query<{ write_epoch: number }>(
            "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows[0].write_epoch,
      );
      await expect(
        new NativeRestoreActivationService(db, {
          now: p.f.now,
          reauthorize: async () => {},
        }).activate(owner, {
          restoreRunId: restored.runId,
          writeEpoch: epoch,
          idempotencyKey: randomUUID(),
          acknowledgement: "unique_truth_forward_repair_only",
        }),
      ).rejects.toMatchObject({ code: "native_restore_controlled_material" });
      expect(
        (
          await db.query(
            "SELECT 1 FROM pcl_native_restore_admissions WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      await p.destination.close?.();
    }
  });
import { NativeTransferFreezeService } from "../src/server/context-layer/native-transfer-freeze";
for (const profile of [
  undefined,
  "standard",
  "declared",
  "released",
  "amendment",
  "amended",
] as const)
  it(`native source freeze: actual ${profile ?? "business"} material cannot be frozen for plain transfer`, async () => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      await db.query(
        "UPDATE pcl_owner_routes SET backend='pcl' WHERE owner_id=$1",
        [owner.ownerId],
      );
      const portable = new PortabilityService(db, { now: p.f.now });
      const parsed = parseBundle(await portable.export(owner), limits);
      const receipt = (
        await db.query<{ id: string; digest: string }>(
          "SELECT id,digest FROM pcl_export_receipts WHERE owner_id=$1 AND id=$2 AND digest=$3 AND status='valid' AND preparation_run_id IS NULL",
          [owner.ownerId, parsed.manifest.packageId, parsed.digest],
        )
      ).rows;
      expect(receipt).toHaveLength(1);
      const epoch = Number(
        (
          await db.query<{ write_epoch: number }>(
            "SELECT write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows[0].write_epoch,
      );
      const env = {
        NODE_ENV: "test" as const,
        CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE: "owner-v1",
        CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS: JSON.stringify([
          {
            id: "target",
            ownerId: owner.ownerId,
            targetInstance: randomUUID(),
            targetPortabilityId: randomUUID(),
            targetOwnerId: randomUUID(),
          },
        ]),
      };
      await expect(
        new NativeTransferFreezeService(db, {
          env,
          now: p.f.now,
          reauthorize: async () => {},
        }).freeze(owner, {
          packageId: receipt[0].id,
          digest: receipt[0].digest,
          writeEpoch: epoch,
          targetId: "target",
          idempotencyKey: randomUUID(),
          acknowledgement: "source_stops_until_forward_repair",
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: "native_restore_controlled_material",
      });
      expect(
        (
          await db.query(
            "SELECT mode,write_epoch FROM pcl_owner_routes WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ).toEqual([{ mode: "active", write_epoch: epoch }]);
      expect(
        (
          await db.query(
            "SELECT * FROM pcl_native_transfer_freezes WHERE owner_id=$1",
            [owner.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      await p.destination.close?.();
    }
  });
import { NativeTransferActivationService } from "../src/server/context-layer/native-transfer-activation";
for (const profile of [
  undefined,
  "standard",
  "declared",
  "released",
  "amendment",
  "amended",
] as const)
  it(`native transfer target: actual ${profile ?? "business"} package cannot use ordinary source transfer`, async () => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      const connectionId = p.command.connectionId,
        env = {
          ...p.env,
          NODE_ENV: "test" as const,
          CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION: "owner-v1",
          CONTEXT_LAYER_NATIVE_TRANSFER_SOURCES: JSON.stringify([
            {
              connectionId,
              url: "https://synthetic-transfer.example.test/api/portability/native-transfer-proof",
              tokenEnv: "PCL_NATIVE_TRANSFER_TOKEN_TEST",
            },
          ]),
          PCL_NATIVE_TRANSFER_TOKEN_TEST: "X".repeat(43),
        },
        transport = vi.fn<typeof fetch>();
      await expect(
        new NativeTransferActivationService(p.destination, {
          env,
          fetch: transport,
          now: p.f.now,
          reauthorize: async () => {},
        }).activate(p.recipient, {
          writeEpoch: p.command.writeEpoch,
          restoreRunId: p.restored.runId,
          connectionId,
          freezeId: randomUUID(),
          idempotencyKey: randomUUID(),
          acknowledgement: "unique_truth_forward_repair_only",
        }),
      ).rejects.toMatchObject({ code: "native_restore_controlled_material" });
      expect(transport).not.toHaveBeenCalled();
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_transfer_commands WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      await p.destination.close?.();
    }
  });

for (const profile of [
  undefined,
  "standard",
  "declared",
  "released",
  "amendment",
  "amended",
] as const)
  it(`native person transfer target: actual ${profile ?? "business"} package cannot use person source transfer`, async () => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      const connectionId = p.command.connectionId,
        env = {
          ...p.env,
          NODE_ENV: "test" as const,
          CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION: "owner-v1",
          CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES: JSON.stringify([
            {
              connectionId,
              authorityId: "synthetic-person-root",
              accountSubjectId: "synthetic-subject",
              publicKey: generateKeyPairSync("ed25519")
                .publicKey.export({ type: "spki", format: "pem" })
                .toString(),
              url: "https://synthetic-transfer.example.test/api/portability/native-person-transfer-proof",
              tokenEnv: "PCL_PERSON_TRANSFER_TOKEN_TEST",
            },
          ]),
          PCL_PERSON_TRANSFER_TOKEN_TEST: "X".repeat(43),
        },
        transport = vi.fn<typeof fetch>();
      await expect(
        new NativeTransferActivationService(p.destination, {
          env,
          ordinaryPeople: true,
          fetch: transport,
          now: p.f.now,
          reauthorize: async () => {},
        }).activate(p.recipient, {
          mode: "trusted_person_transfer",
          writeEpoch: p.command.writeEpoch,
          restoreRunId: p.restored.runId,
          connectionId,
          freezeId: randomUUID(),
          idempotencyKey: randomUUID(),
          acknowledgement: "unique_truth_forward_repair_only",
        }),
      ).rejects.toMatchObject({ code: "native_restore_controlled_material" });
      expect(transport).not.toHaveBeenCalled();
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_transfer_commands WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      await p.destination.close?.();
    }
  });

import { NativeTransferClosureService } from "../src/server/context-layer/native-transfer-closure";
for (const profile of [
  undefined,
  "standard",
  "declared",
  "released",
  "amendment",
  "amended",
] as const)
  it(`native forward transfer target: actual ${profile ?? "business"} package remains refused after a denial-only predecessor closure`, async () => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      const connectionId = p.command.connectionId,
        env = {
          ...p.env,
          NODE_ENV: "test" as const,
          CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE: "owner-v1",
          CONTEXT_LAYER_NATIVE_TRANSFER_FORWARD_ACTIVATION: "owner-v1",
          CONTEXT_LAYER_NATIVE_TRANSFER_SOURCES: JSON.stringify([
            {
              connectionId,
              url: "https://synthetic-transfer.example.test/api/portability/native-transfer-proof",
              tokenEnv: "PCL_NATIVE_TRANSFER_TOKEN_TEST",
            },
          ]),
          PCL_NATIVE_TRANSFER_TOKEN_TEST: "X".repeat(43),
        },
        transport = vi.fn<typeof fetch>();
      const original = {
        writeEpoch: p.command.writeEpoch,
        restoreRunId: p.restored.runId,
        connectionId,
        freezeId: randomUUID(),
        idempotencyKey: randomUUID(),
        acknowledgement: "unique_truth_forward_repair_only",
      };
      // This is only a denial locator, deliberately not a real source freeze or activation proof.
      await p.destination.query(
        "INSERT INTO pcl_native_transfer_commands(owner_id,idempotency_key,freeze_id,command,input_hash,status) VALUES($1,$2,$3,$4::jsonb,$5,'reserved')",
        [
          p.recipient.ownerId,
          original.idempotencyKey,
          original.freezeId,
          JSON.stringify(original),
          hash(original),
        ],
      );
      const originalClosure = {
        originalCommand: original,
        idempotencyKey: randomUUID(),
        acknowledgement: "stop_original_activation_keep_source_frozen",
      };
      await new NativeTransferClosureService(p.destination, {
        env,
        now: p.f.now,
        reauthorize: async () => {},
      }).close(p.recipient, originalClosure);
      await expect(
        new NativeTransferActivationService(p.destination, {
          env,
          forward: true,
          fetch: transport,
          now: p.f.now,
          reauthorize: async () => {},
        }).activate(p.recipient, {
          ...original,
          mode: "closed_transfer_forward",
          acknowledgement: "closed_transfer_fresh_forward_only",
          idempotencyKey: randomUUID(),
          originalClosure,
        }),
      ).rejects.toMatchObject({ code: "native_restore_controlled_material" });
      expect(transport).not.toHaveBeenCalled();
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      await p.destination.close?.();
    }
  });

for (const profile of [
  undefined,
  "standard",
  "declared",
  "released",
  "amendment",
  "amended",
] as const)
  it(`native person forward transfer target: actual ${profile ?? "business"} package remains refused after a denial-only predecessor closure`, async () => {
    const p = await portableMaterialAssociationFixture(profile);
    try {
      const connectionId = p.command.connectionId,
        env = {
          ...p.env,
          NODE_ENV: "test" as const,
          CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE: "owner-v1",
          CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION: "owner-v1",
          CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES: JSON.stringify([
            {
              connectionId,
              authorityId: "synthetic-forward-directory",
              accountSubjectId: "synthetic-forward-subject",
              publicKey: generateKeyPairSync("ed25519")
                .publicKey.export({ type: "spki", format: "pem" })
                .toString(),
              url: "https://synthetic-transfer.example.test/api/portability/native-person-transfer-proof",
              tokenEnv: "PCL_PERSON_TRANSFER_TOKEN_TEST",
            },
          ]),
          PCL_PERSON_TRANSFER_TOKEN_TEST: "X".repeat(43),
        },
        transport = vi.fn<typeof fetch>();
      const original = {
        mode: "trusted_person_transfer" as const,
        writeEpoch: p.command.writeEpoch,
        restoreRunId: p.restored.runId,
        connectionId,
        freezeId: randomUUID(),
        idempotencyKey: randomUUID(),
        acknowledgement: "unique_truth_forward_repair_only",
      };
      // This is only a denial locator, deliberately not a real source freeze or activation proof.
      await p.destination.query(
        "INSERT INTO pcl_native_transfer_commands(owner_id,idempotency_key,freeze_id,command,input_hash,status) VALUES($1,$2,$3,$4::jsonb,$5,'reserved')",
        [
          p.recipient.ownerId,
          original.idempotencyKey,
          original.freezeId,
          JSON.stringify(original),
          hash(original),
        ],
      );
      const originalClosure = {
        originalCommand: original,
        idempotencyKey: randomUUID(),
        acknowledgement: "stop_original_activation_keep_source_frozen",
      };
      await new NativeTransferClosureService(p.destination, {
        env,
        now: p.f.now,
        reauthorize: async () => {},
      }).close(p.recipient, originalClosure);
      await expect(
        new NativeTransferActivationService(p.destination, {
          env,
          forward: true,
          ordinaryPeople: true,
          fetch: transport,
          now: p.f.now,
          reauthorize: async () => {},
        }).activate(p.recipient, {
          ...original,
          mode: "closed_person_transfer_forward",
          acknowledgement: "closed_person_transfer_fresh_forward_only",
          idempotencyKey: randomUUID(),
          originalClosure,
        }),
      ).rejects.toMatchObject({ code: "native_restore_controlled_material" });
      expect(transport).not.toHaveBeenCalled();
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_transfer_forward_commands WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await p.destination.query(
            "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1",
            [p.recipient.ownerId],
          )
        ).rows,
      ).toHaveLength(0);
    } finally {
      await p.destination.close?.();
    }
  });
