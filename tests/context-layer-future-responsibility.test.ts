import { randomUUID } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import {
  ensureAuthSchema,
  createSession,
  sessionCookie,
} from "../src/server/auth";
import { ensureOAuthSchema } from "../src/server/oauth";
import { handleApi } from "../src/server/http";
import { MemoryService } from "../src/server/context-layer/memory";
import { ContextService } from "../src/server/context-layer/context";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  parseBundle,
  encode,
  splitRecords,
  sha,
  type Manifest,
  type PortableRecord,
} from "../src/server/context-layer/portable-format";
import type { PortableBundle } from "../src/shared/portability";
import type { Actor } from "../src/shared/types";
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
const confidence = { band: "medium" as const, reasons: ["合成责任字段测试"] };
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
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
    [id, `${id}@example.test`],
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
async function counts() {
  return (
    await db.query(
      "SELECT (SELECT count(*) FROM pcl_objects) AS objects,(SELECT count(*) FROM pcl_captures) AS captures,(SELECT count(*) FROM pcl_commits) AS commits,(SELECT count(*) FROM pcl_text_work) AS jobs",
    )
  ).rows[0];
}
const inspection = (input: ReviewFutureResponsibility) => ({
  scope: input.scope,
  writeEpoch: input.writeEpoch,
  context: input.context,
  target: input.target,
  mention: input.mention,
  ...(input.groupUse ? { groupUse: input.groupUse } : {}),
});
function mutate(
  bundle: PortableBundle,
  change: (manifest: Manifest, records: PortableRecord[]) => void,
): PortableBundle {
  const parsed = parseBundle(bundle, limits),
    manifest = structuredClone(parsed.manifest),
    records = structuredClone(parsed.records);
  change(manifest, records);
  const files = splitRecords(records);
  manifest.files = files.map((f) => ({
    path: f.path,
    bytes: f.bytes.length,
    sha256: sha(f.bytes),
    records: (new TextDecoder().decode(f.bytes).match(/\n/g) ?? []).length,
  }));
  return {
    files: [{ path: "manifest.json", bytes: encode(manifest) }, ...files],
  };
}
describe("explicit owner responsibility field", () => {
  it("previews exact second occurrence without writing or choosing a representative", async () => {
    const f = await fixture(true),
      before = await counts();
    const result = await memory.inspectFutureResponsibility(
      owner,
      inspection(f.input),
    );
    expect(result.mention.textRange.start).toBe(f.text.lastIndexOf("小林"));
    expect(result.member.id).toBe(f.b.entityId);
    expect(result.memberSources.length).toBeGreaterThan(0);
    expect(result.memberSources[0].captureId).toBe(f.capture.entityId);
    expect(result.group?.members).toHaveLength(2);
    expect(result.group?.decisions).toHaveLength(1);
    expect(await counts()).toEqual(before);
  });
  it("corrects source person, retires old interpretation/read, keeps raw members and no completion", async () => {
    const f = await fixture(),
      before = await counts();
    const result = await memory.reviewFutureResponsibility(owner, f.input);
    const record = await memory.getMemory(owner, result.result.objectId);
    if (record.payload.kind !== "future_item") throw Error();
    expect(record.payload.terms?.responsible.entity?.objectId).toBe(
      f.b.entityId,
    );
    expect(record.payload.terms?.responsible.attribution).toBe("other");
    expect(record.payload.terms?.responsible.basis?.mention).toEqual(
      f.mention.result,
    );
    expect(record.payload.terms?.occurrenceStatus).toBe("unresolved");
    expect(record.payload.terms?.changeAuthority).toBe("unresolved");
    expect(record.payload.status).toBe("open");
    expect((await memory.getMemory(owner, f.future.entityId)).superseded).toBe(
      true,
    );
    expect(
      (await new ContextService(db).validate(owner, f.input.context)).status,
    ).toBe("stale");
    expect((await memory.getMemory(owner, f.a.entityId)).revision).toBe(1);
    expect((await memory.getMemory(owner, f.b.entityId)).revision).toBe(1);
    expect((await counts()).jobs).toEqual(before.jobs);
    const replay = await memory.reviewFutureResponsibility(owner, f.input);
    expect(replay.result).toEqual(result.result);
    expect(replay.decision.duplicate).toBe(true);
  });
  it("keeps group responsibility unresolved and exits on exact use withdrawal without copying to members", async () => {
    const f = await fixture(true);
    const result = await memory.reviewFutureResponsibility(owner, f.input);
    const record = await memory.getMemory(owner, result.result.objectId);
    if (record.payload.kind !== "future_item") throw Error();
    expect(record.payload.terms?.responsible.entity).toBeNull();
    expect(record.payload.terms?.responsible.attribution).toBe("unresolved");
    expect(record.payload.terms?.responsible.basis?.group?.use).toEqual(
      f.groupUse,
    );
    await memory.recordGroupUse(owner, {
      action: "withdraw",
      use: f.groupUse!,
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】撤销准确组使用",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, result.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, f.b.entityId)).dependenciesValid,
    ).toBe(true);
    const read = await prepared();
    expect(
      read.selectedRefs.some((r) => r.objectId === result.result.objectId),
    ).toBe(false);
    const newUse = await memory.recordGroupUse(owner, {
      action: "register",
      reference: (await memory.getIdentityView(owner, "work")).groups[0].ref,
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】重核新使用",
      idempotencyKey: randomUUID(),
    });
    expect(newUse.result.objectId).not.toBe(f.groupUse!.objectId);
    expect(
      (await memory.getMemory(owner, result.result.objectId)).dependenciesValid,
    ).toBe(false);
  });
  it.each(["correct", "revoke"] as const)(
    "exits after mention %s, preserving independent members",
    async (action) => {
      const f = await fixture();
      const result = await memory.reviewFutureResponsibility(owner, f.input);
      await memory.recordMentionBinding(owner, {
        binding: f.mention.result,
        ...(action === "correct"
          ? { action, target: { type: "member_ref" as const, ...ref(f.a) } }
          : { action }),
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        statement: "【合成】更正或撤销此处指代",
        idempotencyKey: randomUUID(),
      });
      expect(
        (await memory.getMemory(owner, result.result.objectId))
          .dependenciesValid,
      ).toBe(false);
      expect(
        (await memory.getMemory(owner, f.b.entityId)).dependenciesValid,
      ).toBe(true);
    },
  );
  it("preserves field basis on date interpretation correction", async () => {
    const f = await fixture(true, true),
      result = await memory.reviewFutureResponsibility(owner, f.input);
    const changed = await memory.changeFutureDate(owner, {
      scope: "work",
      writeEpoch: 1,
      target: result.result,
      context: readRef(await prepared()),
      mode: "source_correction",
      deadline: { expression: "2026-10-25", timezone: "+08:00" },
      statement: "【合成】仅更正日期理解",
      idempotencyKey: randomUUID(),
    });
    const a = await memory.getMemory(owner, result.result.objectId),
      b = await memory.getMemory(owner, changed.result.objectId);
    if (a.payload.kind !== "future_item" || b.payload.kind !== "future_item")
      throw Error();
    expect(b.payload.terms?.responsible.basis).toEqual(
      a.payload.terms?.responsible.basis,
    );
  });
  it.each([
    { clientId: "agent" },
    { grantId: "grant" },
    { operations: ["read"] },
    { scopes: ["work"] },
  ])("rejects limited/Agent owner channel %j", async (update) => {
    const f = await fixture(),
      before = await counts();
    await expect(
      memory.reviewFutureResponsibility({ ...owner, ...update }, f.input),
    ).rejects.toMatchObject({ status: 403 });
    expect(await counts()).toEqual(before);
  });
  it.each([
    "epoch",
    "mention_revision",
    "target_revision",
    "scope",
    "extra",
    "missing_position",
    "budget",
  ])("rejects %s without partial writes", async (kind) => {
    const f = await fixture(),
      before = await counts();
    let input: unknown = f.input;
    if (kind === "epoch") input = { ...f.input, writeEpoch: 2 };
    if (kind === "mention_revision")
      input = { ...f.input, mention: { ...f.input.mention, revision: 2 } };
    if (kind === "target_revision")
      input = { ...f.input, target: { ...f.input.target, revision: 2 } };
    if (kind === "scope") input = { ...f.input, scope: "personal" };
    if (kind === "extra") input = { ...f.input, confirmThirdParty: true };
    if (kind === "missing_position") input = { ...f.input, mention: ref(f.b) };
    if (kind === "budget")
      input = { ...f.input, context: readRef(await prepared(100)) };
    await expect(
      memory.reviewFutureResponsibility(
        owner,
        input as ReviewFutureResponsibility,
      ),
    ).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
  });
  it("rolls back expiry at the final fence", async () => {
    const f = await fixture(),
      before = await counts();
    let evidenceWritten = false;
    const originalCommit = MemoryService.prototype.commitMemory;
    vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
      async function (this: MemoryService, actor, input) {
        const receipt = await originalCommit.call(this, actor, input);
        if (
          input.payload.kind === "event" &&
          input.payload.title === "本人核对责任字段"
        )
          evidenceWritten = true;
        return receipt;
      },
    );
    await expect(
      memory.reviewFutureResponsibility(owner, f.input, {
        now: () =>
          evidenceWritten ? new Date(Date.now() + 600000) : new Date(),
      }),
    ).rejects.toMatchObject({ code: "responsibility_conflict" });
    expect(evidenceWritten).toBe(true);
    expect(await counts()).toEqual(before);
    expect((await memory.getMemory(owner, f.future.entityId)).superseded).toBe(
      false,
    );
  });
  it("rejects unrelated current mention from another source", async () => {
    const f = await fixture();
    const unrelated = await memory.ingestCapture(owner, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】小林与别的事项有关",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    const binding = await memory.recordMentionBinding(owner, {
      action: "bind",
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      mention: {
        captureId: unrelated.entityId,
        revision: 1,
        quote: "小林",
        textRange: { unit: "utf16", start: 4, end: 6 },
      },
      entityType: "person",
      target: { type: "member_ref", ...ref(f.b) },
      statement: "【合成】其他位置",
      idempotencyKey: randomUUID(),
    });
    await expect(
      memory.reviewFutureResponsibility(owner, {
        ...f.input,
        mention: binding.result,
        context: readRef(await prepared()),
      }),
    ).rejects.toMatchObject({ code: "unrelated_responsibility_mention" });
  });
  it("rejects ordinary writes that forge or remove controlled basis", async () => {
    const f = await fixture(),
      result = await memory.reviewFutureResponsibility(owner, f.input);
    const record = await memory.getMemory(owner, result.result.objectId);
    if (record.payload.kind !== "future_item" || !record.payload.terms)
      throw Error();
    const payload = { ...record.payload };
    delete payload.lineage;
    const terms = structuredClone(record.payload.terms);
    delete terms.responsible.basis;
    await expect(
      memory.commitMemory(owner, {
        scope: "work",
        payload: { ...payload, terms },
        transition: { kind: "source_correction", prior: result.result },
        sourceRefs: [],
        derivedFrom: record.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "responsibility_channel_required" });
    await expect(
      memory.commitMemory(owner, {
        scope: "work",
        payload,
        sourceRefs: [],
        derivedFrom: record.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "responsibility_channel_required" });
  });
  it("round trips schema23 complete historical group exit, rejects downgrade and missing basis dependency", async () => {
    const f = await fixture(true),
      result = await memory.reviewFutureResponsibility(owner, f.input);
    await memory.recordGroupUse(owner, {
      action: "withdraw",
      use: f.groupUse!,
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】退出",
      idempotencyKey: randomUUID(),
    });
    const service = new PortabilityService(db),
      bundle = await service.export(owner);
    expect(parseBundle(bundle, limits).manifest.schema_version).toBe(25);
    const restored = await service.restore(owner, bundle);
    expect(restored.active).toBe(false);
    expect(
      (await memory.getMemory(owner, result.result.objectId)).dependenciesValid,
    ).toBe(false);
    await expect(
      service.restore(
        owner,
        mutate(bundle, (m) => {
          m.schema_version = 22;
          m.policies.projector = "stage-e2-5";
        }),
      ),
    ).rejects.toBeDefined();
    const forged = mutate(bundle, (_m, records) => {
      for (const r of records) {
        if (r.type === "pcl_objects" && r.data.id === result.result.objectId)
          r.data.derived_from = (r.data.derived_from as MemoryRef[]).filter(
            (d) => d.objectId !== f.groupUse!.objectId,
          );
        if (
          r.type === "pcl_object_versions" &&
          r.data.object_id === result.result.objectId
        ) {
          const snap = r.data.snapshot as { derivedFrom: MemoryRef[] };
          snap.derivedFrom = snap.derivedFrom.filter(
            (d) => d.objectId !== f.groupUse!.objectId,
          );
        }
      }
    });
    await expect(service.restore(owner, forged)).rejects.toBeDefined();
  });
  it("a later member correction removes only old field basis, not original evidence", async () => {
    const f = await fixture(true),
      first = await memory.reviewFutureResponsibility(owner, f.input);
    const start = f.text.indexOf("小林");
    const nextMention = await memory.recordMentionBinding(owner, {
      action: "bind",
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      mention: {
        captureId: f.capture.entityId,
        revision: 1,
        quote: "小林",
        textRange: { unit: "utf16", start, end: start + 2 },
      },
      entityType: "person",
      target: { type: "member_ref", ...ref(f.a) },
      statement: "【合成】第一处明确指甲",
      idempotencyKey: randomUUID(),
    });
    const next = await memory.reviewFutureResponsibility(owner, {
      ...f.input,
      target: first.result,
      mention: nextMention.result,
      groupUse: undefined,
      context: readRef(await prepared()),
      idempotencyKey: randomUUID(),
    });
    const record = await memory.getMemory(owner, next.result.objectId);
    expect(
      record.derivedFrom.some(
        (r) =>
          r.objectId === f.groupUse!.objectId ||
          r.objectId === f.mention.result.objectId,
      ),
    ).toBe(false);
    expect(
      record.derivedFrom.some((r) => r.objectId === f.event.entityId),
    ).toBe(true);
    await memory.recordGroupUse(owner, {
      action: "withdraw",
      use: f.groupUse!,
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】退出原组使用",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, next.result.objectId)).dependenciesValid,
    ).toBe(true);
    expect(
      (await memory.getMemory(owner, first.result.objectId)).superseded,
    ).toBe(true);
    const bundle = await new PortabilityService(db).export(owner);
    expect(
      (await new PortabilityService(db).restore(owner, bundle)).active,
    ).toBe(false);
  });
  it("group expansion and contraction never resurrect an earlier group responsibility", async () => {
    const f = await fixture(true),
      result = await memory.reviewFutureResponsibility(owner, f.input);
    const c = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "entity",
        entityType: "person",
        label: "合成第三位",
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [ref(f.event)],
      idempotencyKey: randomUUID(),
    });
    const relation = await memory.recordIdentityDecision(owner, {
      action: "relate",
      relation: "same_as",
      members: [ref(f.b), ref(c)],
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】组扩展",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, result.result.objectId)).dependenciesValid,
    ).toBe(false);
    await memory.recordIdentityDecision(owner, {
      action: "revoke",
      decision: relation.result,
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      statement: "【合成】拆回",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getIdentityView(owner, "work")).groups[0].ref.members,
    ).toHaveLength(2);
    expect(
      (await memory.getMemory(owner, result.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, f.b.entityId)).dependenciesValid,
    ).toBe(true);
  });
  it("rejects a foreign account using an owner's exact Context", async () => {
    const f = await fixture(),
      id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic foreign')",
      [id, `${id}@example.test`],
    );
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
      [id],
    );
    const before = await counts();
    await expect(
      memory.reviewFutureResponsibility({ ...owner, ownerId: id }, f.input),
    ).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
  });
  it.each(["self", "report", "member"])(
    "rejects forged archive %s authority even with matching container hashes",
    async (kind) => {
      const f = await fixture(true),
        result = await memory.reviewFutureResponsibility(owner, f.input),
        service = new PortabilityService(db),
        bundle = await service.export(owner);
      const forged = mutate(bundle, (_m, records) => {
        for (const r of records) {
          const payload = (
            r.type === "pcl_objects" && r.data.id === result.result.objectId
              ? r.data.payload
              : r.type === "pcl_object_versions" &&
                  r.data.object_id === result.result.objectId
                ? (r.data.snapshot as { payload: unknown }).payload
                : null
          ) as { terms?: FutureTerms } | null;
          if (payload?.terms) {
            if (kind === "self") payload.terms.responsible.attribution = "self";
            if (kind === "member")
              payload.terms.responsible.entity = {
                type: "member_ref",
                ...ref(f.b),
              };
            if (kind === "report")
              payload.terms.responsible.basis!.decisionEvent = ref(f.event);
          }
        }
      });
      await expect(service.restore(owner, forged)).rejects.toBeDefined();
    },
  );
  it("owner session HTTP previews/saves and rejects anonymous requests", async () => {
    const f = await fixture();
    vi.stubEnv("APP_URL", "http://localhost");
    const token = await createSession(db, owner.ownerId);
    const cookie = sessionCookie(token).split(";")[0];
    const send = (path: string, data: unknown, authenticated = true) =>
      handleApi(
        new Request(`http://localhost/api/v2/workspace/${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost",
            ...(authenticated ? { cookie } : {}),
          },
          body: JSON.stringify(data),
        }),
        `/v2/workspace/${path}`,
        db,
      );
    expect(
      (await send("future-responsibility/inspect", inspection(f.input), false))
        .status,
    ).toBe(401);
    const preview = await send(
      "future-responsibility/inspect",
      inspection(f.input),
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get("cache-control")).toContain("no-store");
    const saved = await send("future-responsibility", f.input);
    expect(saved.status).toBe(200);
  });
});

describe("reviewed F field clarification", () => {
  async function fields(group = false) {
    const f = await fixture(group);
    const reviewed = await memory.reviewFutureResponsibility(owner, f.input);
    const context = await prepared();
    const inspection = {
      scope: "work",
      writeEpoch: 1,
      context: readRef(context),
      target: reviewed.result,
    };
    const preview = await memory.inspectFutureFields(owner, inspection);
    const input: import("../src/shared/future-fields").ReviewFutureFields = {
      ...inspection,
      reviewToken: preview.token,
      assessment: "clarify_interpretation",
      occurrence: "this_item",
      strength: "commitment",
      changeAuthority: "unresolved",
      completionCriterion: "【合成】本轮原型按明确检查表核对",
      completionEvidence: "unresolved",
      statement: "【合成】这是当前这一轮的原承诺理解",
      idempotencyKey: randomUUID(),
    };
    return { f, reviewed, context, inspection, preview, input };
  }
  it.each([false, true])(
    "preserves precise responsibility and source trace for group=%s; retires prior reads and stays open",
    async (group) => {
      const p = await fields(group);
      const result = await memory.reviewFutureFields(owner, p.input);
      const current = await memory.getMemory(owner, result.result.objectId);
      const prior = p.preview.target;
      if (
        current.payload.kind !== "future_item" ||
        prior.payload.kind !== "future_item"
      )
        throw Error();
      expect(current.payload.terms!.responsible).toEqual(
        prior.payload.terms!.responsible,
      );
      expect(current.payload.terms!.occurrence).toBe(
        prior.payload.terms!.occurrence,
      );
      expect(current.payload.terms!.occurrenceStatus).toBeUndefined();
      expect(current.payload.status).toBe("open");
      expect(current.payload.terms!.strength).toBe("commitment");
      expect(current.payload.dueAt).toBe(prior.payload.dueAt);
      expect(current.derivedFrom).toEqual(
        expect.arrayContaining(prior.derivedFrom),
      );
      expect(
        (await new ContextService(db).validate(owner, readRef(p.context)))
          .status,
      ).toBe("stale");
      expect((await memory.getMemory(owner, prior.id)).superseded).toBe(true);
      const resumed = await new ContextService(db).continue(owner, {
        ...readRef(p.context),
        budget: 40000,
      });
      expect(resumed.status).toBe("prepared");
      if (resumed.status === "prepared")
        expect(resumed.context.selectedRefs).toContainEqual(result.result);
      expect((await memory.reviewFutureFields(owner, p.input)).result).toEqual(
        result.result,
      );
      const reports = (
        await db.query<{ text: string }>(
          "SELECT data->>'text' AS text FROM pcl_captures WHERE owner_id=$1 AND data->>'text' LIKE '本人核对现有事项的记录理解%'",
          [owner.ownerId],
        )
      ).rows;
      expect(reports).toHaveLength(1);
      expect(reports[0].text).not.toContain(p.f.text);
      expect(reports[0].text).not.toContain(p.f.b.entityId);
    },
  );
  it("can explicitly restore unresolved round without changing the technical key or responsibility", async () => {
    const p = await fields();
    const r = await memory.reviewFutureFields(owner, {
      ...p.input,
      occurrence: "unresolved",
    });
    const m = await memory.getMemory(owner, r.result.objectId);
    if (m.payload.kind !== "future_item") throw Error();
    expect(m.payload.terms!.occurrenceStatus).toBe("unresolved");
    expect(m.payload.terms!.occurrence).toBe(p.f.terms.occurrence);
  });
  it("trusted self plan can clarify authority but stronger or unresolved obligations cannot keep unilateral completion", async () => {
    const f = await fixture();
    const preview = await memory.inspectFutureCandidate(owner, {
      scope: "work",
      target: ref(f.future),
    });
    const first = await memory.reviewFutureCandidate(owner, {
      assessment: "clarify_interpretation",
      scope: "work",
      writeEpoch: 1,
      target: ref(f.future),
      reviewToken: preview.token,
      context: readRef(await prepared()),
      responsibility: "self",
      occurrence: "this_item",
      strength: "plan",
      changeAuthority: "self",
      completionCriterion: "合成本人标准",
      completionEvidence: "user_report",
      deadline: null,
      statement: "【合成】本人明确报告本轮个人计划",
      idempotencyKey: randomUUID(),
    });
    const inspection = {
      scope: "work",
      writeEpoch: 1,
      target: first.result,
      context: readRef(await prepared()),
    };
    const p = await memory.inspectFutureFields(owner, inspection);
    const input: import("../src/shared/future-fields").ReviewFutureFields = {
      ...inspection,
      reviewToken: p.token,
      assessment: "clarify_interpretation",
      occurrence: "this_item",
      strength: "plan",
      changeAuthority: "self",
      completionCriterion: "合成原标准理解更正",
      completionEvidence: "user_report",
      statement: "【合成】标准理解更正，不完成",
      idempotencyKey: randomUUID(),
    };
    for (const extra of [
      { strength: "commitment" },
      { occurrence: "unresolved" },
      { completionCriterion: null },
    ])
      await expect(
        memory.reviewFutureFields(owner, {
          ...input,
          ...extra,
        } as typeof input),
      ).rejects.toMatchObject({ code: "invalid_review_authority" });
    const result = await memory.reviewFutureFields(owner, input);
    const current = await memory.getMemory(owner, result.result.objectId);
    if (
      current.payload.kind !== "future_item" ||
      p.target.payload.kind !== "future_item"
    )
      throw Error();
    expect(current.payload.status).toBe("open");
    expect(current.payload.terms!.responsible).toEqual(
      p.target.payload.terms!.responsible,
    );
    const next = {
      ...input,
      target: result.result,
      context: readRef(await prepared()),
      changeAuthority: "agreement_required" as const,
      completionEvidence: "verified_receipt" as const,
      idempotencyKey: randomUUID(),
    };
    next.reviewToken = (
      await memory.inspectFutureFields(owner, {
        scope: next.scope,
        writeEpoch: next.writeEpoch,
        target: next.target,
        context: next.context,
      })
    ).token;
    const updated = await memory.reviewFutureFields(owner, next),
      record = await memory.getMemory(owner, updated.result.objectId);
    if (record.payload.kind !== "future_item") throw Error();
    expect(record.payload.status).toBe("open");
    expect(record.payload.terms!.completionEvidence).toBe("verified_receipt");
  });
  it("initial unresolved candidate stays in the existing first-review channel", async () => {
    const f = await fixture();
    await expect(
      memory.inspectFutureFields(owner, {
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        target: ref(f.future),
      }),
    ).rejects.toMatchObject({ code: "future_review_ineligible" });
  });
  it.each([
    { changeAuthority: "self" },
    { completionEvidence: "user_report" },
    { changeAuthority: "agreement_required" },
    { completionEvidence: "verified_receipt" },
  ])("refuses basis authority promotion %j and rolls back", async (change) => {
    const p = await fields(true),
      before = await counts();
    await expect(
      memory.reviewFutureFields(owner, {
        ...p.input,
        ...change,
      } as typeof p.input),
    ).rejects.toMatchObject({ code: "invalid_review_authority" });
    expect(await counts()).toEqual(before);
  });
  it("refuses Agent and limited owner channels", async () => {
    const p = await fields();
    for (const actor of [
      { ...owner, clientId: "synthetic-agent" },
      { ...owner, scopes: ["work"] },
    ])
      await expect(
        memory.reviewFutureFields(actor, p.input),
      ).rejects.toMatchObject({ code: "operation_denied" });
  });
  it("rejects mismatched token and unexpected responsibility, date or round keys without writing", async () => {
    const p = await fields(),
      before = await counts();
    for (const extra of [
      { responsibility: "self" },
      { deadline: null },
      { occurrenceKey: randomUUID() },
      { reviewToken: "a".repeat(64) },
    ])
      await expect(
        memory.reviewFutureFields(owner, { ...p.input, ...extra }),
      ).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
  });
  it("requires exact current scope, Context coverage and epoch", async () => {
    const p = await fields();
    for (const extra of [
      { scope: "other" },
      { writeEpoch: 2 },
      { context: readRef(await prepared(200)) },
    ])
      await expect(
        memory.inspectFutureFields(owner, { ...p.inspection, ...extra }),
      ).rejects.toBeDefined();
  });
  it("group withdrawal exits the newly clarified F and isolated schema23 preserves that history", async () => {
    const p = await fields(true),
      saved = await memory.reviewFutureFields(owner, p.input);
    await memory.recordGroupUse(owner, {
      action: "withdraw",
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      use: p.f.groupUse!,
      statement: "【合成】指定撤销",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, saved.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, p.f.b.entityId)).dependenciesValid,
    ).toBe(true);
    const service = new PortabilityService(db),
      bundle = await service.export(owner);
    expect(parseBundle(bundle, limits).manifest.schema_version).toBe(25);
    expect((await service.restore(owner, bundle)).active).toBe(false);
  });
  it("group responsibility cannot satisfy declared member or unilateral task requirements", async () => {
    const p = await fields(true);
    const r = await new ContextService(db).prepare(owner, {
      scope: "work",
      task: "合成组任务条件",
      budget: 40000,
      requiredFuture: [
        {
          target: p.reviewed.result,
          fields: [
            "responsibility",
            "change_authority",
            "self_change",
            "self_completion",
          ],
        },
      ],
    });
    if (r.status !== "prepared") throw Error();
    expect(r.context.taskAssessment?.status).toBe("blocked");
    expect(
      r.context.taskAssessment?.checks[0].missing.map((m) => m.field),
    ).toEqual([
      "responsibility",
      "change_authority",
      "self_change",
      "self_completion",
    ]);
  });
  it("deadline expiry after owner Event creation atomically rolls back every write", async () => {
    const p = await fields(),
      before = await counts();
    let written = false;
    const original = MemoryService.prototype.commitMemory;
    vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
      async function (
        this: MemoryService,
        ...args: Parameters<typeof original>
      ) {
        const r = await original.apply(this, args);
        if (
          args[1].payload.kind === "event" &&
          args[1].payload.title === "本人核对现有事项字段"
        )
          written = true;
        return r;
      },
    );
    await expect(
      memory.reviewFutureFields(owner, p.input, {
        now: () => (written ? new Date(Date.now() + 86400000) : new Date()),
      }),
    ).rejects.toMatchObject({ code: "future_field_conflict" });
    expect(await counts()).toEqual(before);
  });
});

describe("external requirements declarations", () => {
  async function requirements(group = false, knownRound = false) {
    const f = await fixture(group, knownRound),
      original = await memory.reviewFutureResponsibility(owner, f.input),
      context = await prepared();
    const inspection = {
      scope: "work",
      writeEpoch: 1,
      context: readRef(context),
      target: original.result,
    };
    const preview = await memory.inspectFutureRequirements(owner, inspection);
    const input: import("../src/shared/future-requirements").ReviewFutureRequirements =
      {
        ...inspection,
        assessment: "clarify_requirements",
        reviewToken: preview.token,
        changeAuthority: "agreement_required",
        completionEvidence: "verified_receipt",
        statement: "【合成】原安排变更须同意，完成须核验回执；并未取得。",
        idempotencyKey: randomUUID(),
      };
    return { f, original, context, inspection, preview, input };
  }
  it.each([false, true])(
    "declares only requirements, preserves exact responsibility and never confirms takeover for group=%s",
    async (group) => {
      const p = await requirements(group),
        result = await memory.reviewFutureRequirements(owner, p.input),
        record = await memory.getMemory(owner, result.result.objectId);
      if (
        record.payload.kind !== "future_item" ||
        p.preview.target.payload.kind !== "future_item"
      )
        throw Error();
      expect(record.payload.terms!.responsible).toEqual(
        p.preview.target.payload.terms!.responsible,
      );
      expect(record.payload.terms!.occurrence).toBe(
        p.preview.target.payload.terms!.occurrence,
      );
      expect(record.payload.terms!.time).toEqual(
        p.preview.target.payload.terms!.time,
      );
      expect(record.payload.status).toBe("open");
      expect(record.payload.terms!.changeAuthority).toBe("agreement_required");
      expect(record.payload.terms!.requirementsBasis).toMatchObject({
        policyVersion: "future-requirements-1",
        evidenceKind: "user_report",
        independentVerification: false,
      });
      expect(
        (await new ContextService(db).validate(owner, readRef(p.context)))
          .status,
      ).toBe("stale");
      expect(
        (await memory.reviewFutureRequirements(owner, p.input)).result,
      ).toEqual(result.result);
      const checked = await new ContextService(db).prepare(owner, {
        scope: "work",
        task: "合成外部要求核验",
        budget: 40000,
        requiredFuture: [
          {
            target: result.result,
            fields: [
              "change_authority",
              "completion_evidence",
              "self_change",
              "self_completion",
            ],
          },
        ],
      });
      if (checked.status !== "prepared") throw Error();
      expect(
        checked.context.taskAssessment?.checks[0].missing.map((m) => m.field),
      ).toEqual(["self_change", "self_completion"]);
      expect(
        checked.context.unknowns.some((s) =>
          s.includes("接手、同意和回执仍待核实"),
        ),
      ).toBe(true);
      const reports = (
        await db.query<{ text: string }>(
          "SELECT data->>'text' AS text FROM pcl_captures WHERE owner_id=$1 AND data->>'text' LIKE '本人声明外部事项证据要求%'",
          [owner.ownerId],
        )
      ).rows;
      expect(reports).toHaveLength(1);
      expect(reports[0].text).not.toContain(p.f.text);
      expect(reports[0].text).not.toContain(p.f.capture.entityId);
    },
  );
  it("ordinary field correction preserves the declaration but cannot rewrite its fields", async () => {
    const p = await requirements(true),
      saved = await memory.reviewFutureRequirements(owner, p.input),
      ctx = await prepared(),
      inspection = {
        ...p.inspection,
        context: readRef(ctx),
        target: saved.result,
      },
      preview = await memory.inspectFutureFields(owner, inspection);
    const fields: import("../src/shared/future-fields").ReviewFutureFields = {
      ...inspection,
      reviewToken: preview.token,
      assessment: "clarify_interpretation",
      occurrence: "this_item",
      strength: "expectation",
      changeAuthority: "agreement_required",
      completionCriterion: "合成原标准",
      completionEvidence: "verified_receipt",
      statement: "【合成】只澄清原轮次标准",
      idempotencyKey: randomUUID(),
    };
    await expect(
      memory.reviewFutureFields(owner, {
        ...fields,
        changeAuthority: "unresolved",
      }),
    ).rejects.toMatchObject({ code: "invalid_review_authority" });
    const updated = await memory.reviewFutureFields(owner, fields),
      record = await memory.getMemory(owner, updated.result.objectId);
    if (record.payload.kind !== "future_item") throw Error();
    const savedRecord = await memory.getMemory(owner, saved.result.objectId);
    if (savedRecord.payload.kind !== "future_item") throw Error();
    expect(record.payload.terms!.requirementsBasis).toEqual(
      savedRecord.payload.terms!.requirementsBasis,
    );
  });
  it("redeclaring unknown retires old requirements and preserves history without revival", async () => {
    const p = await requirements(),
      first = await memory.reviewFutureRequirements(owner, p.input),
      inspection = {
        ...p.inspection,
        target: first.result,
        context: readRef(await prepared()),
      },
      preview = await memory.inspectFutureRequirements(owner, inspection),
      next = await memory.reviewFutureRequirements(owner, {
        ...p.input,
        ...inspection,
        reviewToken: preview.token,
        changeAuthority: "unresolved",
        completionEvidence: "unresolved",
        statement: "【合成】要求也仍需核对",
        idempotencyKey: randomUUID(),
      });
    const record = await memory.getMemory(owner, next.result.objectId);
    if (record.payload.kind !== "future_item") throw Error();
    expect(record.payload.terms!.changeAuthority).toBe("unresolved");
    expect(
      (await memory.getMemory(owner, first.result.objectId)).superseded,
    ).toBe(true);
  });
  it("a new responsibility interpretation clears prior requirements, retaining source members", async () => {
    const p = await requirements(true),
      saved = await memory.reviewFutureRequirements(owner, p.input),
      changed = await memory.reviewFutureResponsibility(owner, {
        ...p.f.input,
        target: saved.result,
        groupUse: undefined,
        context: readRef(await prepared()),
        statement: "【合成】只指该处来源人物，要求需重核",
        idempotencyKey: randomUUID(),
      }),
      record = await memory.getMemory(owner, changed.result.objectId);
    if (record.payload.kind !== "future_item") throw Error();
    expect(record.payload.terms!.requirementsBasis).toBeUndefined();
    expect(record.payload.terms!.changeAuthority).toBe("unresolved");
    expect(record.payload.terms!.completionEvidence).toBe("unresolved");
    expect(
      (await memory.getMemory(owner, p.f.b.entityId)).dependenciesValid,
    ).toBe(true);
  });
  it("only requirements tokens work; first candidates and self plans remain in their original channels", async () => {
    const p = await requirements(),
      fields = await memory.inspectFutureFields(owner, p.inspection);
    await expect(
      memory.reviewFutureRequirements(owner, {
        ...p.input,
        reviewToken: fields.token,
      }),
    ).rejects.toMatchObject({ code: "requirements_conflict" });
    const f = await fixture();
    await expect(
      memory.inspectFutureRequirements(owner, {
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        target: ref(f.future),
      }),
    ).rejects.toMatchObject({ code: "future_review_ineligible" });
    const first = await memory.inspectFutureCandidate(owner, {
        scope: "work",
        target: ref(f.future),
      }),
      self = await memory.reviewFutureCandidate(owner, {
        assessment: "clarify_interpretation",
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        target: ref(f.future),
        reviewToken: first.token,
        responsibility: "self",
        occurrence: "this_item",
        strength: "plan",
        changeAuthority: "self",
        completionCriterion: "合成标准",
        completionEvidence: "user_report",
        deadline: null,
        statement: "【合成】本人个人计划",
        idempotencyKey: randomUUID(),
      });
    await expect(
      memory.inspectFutureRequirements(owner, {
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        target: self.result,
      }),
    ).rejects.toMatchObject({ code: "requirements_ineligible" });
  });
  it.each([
    { changeAuthority: "self" },
    { completionEvidence: "user_report" },
    { independentVerification: true },
    { consent: true },
  ])("rejects authority and proof promotion %j", async (change) => {
    const p = await requirements(),
      before = await counts();
    await expect(
      memory.reviewFutureRequirements(owner, {
        ...p.input,
        ...change,
      } as typeof p.input),
    ).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
  });
  it("rejects Agent, limited owner, wrong scope/epoch and stale read without saving a report", async () => {
    const p = await requirements(),
      before = await counts();
    for (const actor of [
      { ...owner, clientId: "synthetic-agent" },
      { ...owner, scopes: ["work"] },
    ])
      await expect(
        memory.reviewFutureRequirements(actor, p.input),
      ).rejects.toMatchObject({ code: "operation_denied" });
    for (const extra of [
      { scope: "other" },
      { writeEpoch: 2 },
      { context: readRef(await prepared(200)) },
    ])
      await expect(
        memory.reviewFutureRequirements(owner, { ...p.input, ...extra }),
      ).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
  });
  it("generic writes cannot add/remove/forge declaration basis even with exact report dependencies", async () => {
    const p = await requirements(),
      saved = await memory.reviewFutureRequirements(owner, p.input),
      record = await memory.getMemory(owner, saved.result.objectId);
    if (record.payload.kind !== "future_item") throw Error();
    const payload = structuredClone(record.payload);
    delete payload.lineage;
    await expect(
      memory.commitMemory(owner, {
        scope: "work",
        payload,
        transition: { kind: "source_correction", prior: p.original.result },
        sourceRefs: record.sourceRefs,
        derivedFrom: record.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "requirements_channel_required" });
    delete payload.terms!.requirementsBasis;
    await expect(
      memory.commitMemory(owner, {
        scope: "work",
        payload,
        transition: { kind: "source_correction", prior: saved.result },
        sourceRefs: record.sourceRefs,
        derivedFrom: record.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "requirements_channel_required" });
  });
  it("pending date proposals preserve requirements and never install agreement", async () => {
    const p = await requirements(true, true),
      saved = await memory.reviewFutureRequirements(owner, p.input),
      date = await memory.changeFutureDate(owner, {
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        target: saved.result,
        mode: "pending_agreement",
        deadline: { expression: "2026-11-05", timezone: "+08:00" },
        statement: "【合成】仅提议新日期",
        idempotencyKey: randomUUID(),
      }),
      record = await memory.getMemory(owner, date.result.objectId);
    expect(record.payload.kind).toBe("future_change");
    if (record.payload.kind !== "future_change") throw Error();
    expect(record.payload.proposedTerms.requirementsBasis).toBeDefined();
    expect(
      (await memory.getMemory(owner, saved.result.objectId)).superseded,
    ).toBe(false);
    const service = new PortabilityService(db);
    expect(
      (await service.restore(owner, await service.export(owner))).active,
    ).toBe(false);
  });
  it("schema24 preserves declaration/group exit and refuses old format or mismatched report bodies", async () => {
    const p = await requirements(true),
      saved = await memory.reviewFutureRequirements(owner, p.input);
    await memory.recordGroupUse(owner, {
      action: "withdraw",
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      use: p.f.groupUse!,
      statement: "【合成】退出准确组使用",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, saved.result.objectId)).dependenciesValid,
    ).toBe(false);
    const service = new PortabilityService(db),
      bundle = await service.export(owner);
    expect(parseBundle(bundle, limits).manifest.schema_version).toBe(25);
    expect((await service.restore(owner, bundle)).active).toBe(false);
    await expect(
      service.restore(
        owner,
        mutate(bundle, (m) => {
          m.schema_version = 23;
          m.policies.projector = "stage-e2-6";
        }),
      ),
    ).rejects.toBeDefined();
    const forged = mutate(bundle, (_m, records) => {
      for (const r of records) {
        const payload = (
          r.type === "pcl_objects" && r.data.id === saved.result.objectId
            ? r.data.payload
            : r.type === "pcl_object_versions" &&
                r.data.object_id === saved.result.objectId
              ? (r.data.snapshot as { payload: unknown }).payload
              : null
        ) as { terms?: FutureTerms } | null;
        if (payload?.terms?.requirementsBasis) {
          payload.terms.completionEvidence = "unresolved";
          payload.terms.requirementsBasis.completionEvidence = "unresolved";
        }
      }
    });
    await expect(service.restore(owner, forged)).rejects.toBeDefined();
  });
  it("old schema23 without new declarations remains accepted but foreign lifecycle stays pending", async () => {
    const f = await fixture(true);
    await memory.reviewFutureResponsibility(owner, f.input);
    const service = new PortabilityService(db),
      bundle = await service.export(owner),
      legacy = mutate(bundle, (m) => {
        m.packageId = randomUUID();
        m.originInstance = randomUUID();
        m.schema_version = 23;
        m.policies.projector = "stage-e2-6";
      });
    const run = await service.restore(owner, legacy);
    expect(run.active).toBe(false);
    expect(run.status).toBe("lifecycle_pending");
  });
  it("expiry after the owner report atomically rolls back the declaration and F", async () => {
    const p = await requirements(),
      before = await counts();
    let written = false;
    const original = MemoryService.prototype.commitMemory;
    vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
      async function (
        this: MemoryService,
        ...args: Parameters<typeof original>
      ) {
        const r = await original.apply(this, args);
        if (
          args[1].payload.kind === "event" &&
          args[1].payload.title === "本人声明外部事项证据要求"
        )
          written = true;
        return r;
      },
    );
    await expect(
      memory.reviewFutureRequirements(owner, p.input, {
        now: () => (written ? new Date(Date.now() + 86400000) : new Date()),
      }),
    ).rejects.toMatchObject({ code: "requirements_conflict" });
    expect(await counts()).toEqual(before);
  });
});

async function handover(group = false) {
  const f = await fixture(group, true),
    review = await memory.reviewFutureResponsibility(owner, f.input),
    context = await prepared(),
    inspect = {
      scope: "work",
      writeEpoch: 1,
      context: readRef(context),
      target: review.result,
      member: ref(f.a),
    },
    preview = await memory.inspectFutureHandover(owner, inspect);
  const input: import("../src/shared/future-handover").ReviewFutureHandover = {
    ...inspect,
    assessment: "report_handover",
    reviewToken: preview.token,
    effectiveAt: "2026-11-05T09:30:00+08:00",
    acceptance: "reported_accepted",
    originalRelease: "unresolved",
    releaseCondition: null,
    statement: "【合成】仅报告当前这一轮所选人物拟接手，原责任继续保留。",
    idempotencyKey: randomUUID(),
  };
  return { f, review, context, inspect, preview, input };
}
describe("explicit real handover reports", () => {
  it.each([false, true])(
    "records individual handover without replacing existing responsibility, group=%s",
    async (group) => {
      const p = await handover(group),
        old = await memory.getMemory(owner, p.review.result.objectId),
        saved = await memory.reportFutureHandover(owner, p.input),
        r = await memory.getMemory(owner, saved.result.objectId);
      expect(r.payload.kind).toBe("future_item");
      if (
        r.payload.kind !== "future_item" ||
        old.payload.kind !== "future_item"
      )
        throw Error();
      expect(r.payload.terms!.responsible).toEqual(
        old.payload.terms!.responsible,
      );
      expect(r.payload.terms!.time).toEqual(old.payload.terms!.time);
      expect(r.payload.terms!.occurrence).toBe(old.payload.terms!.occurrence);
      expect(r.payload.terms!.handoverBasis).toMatchObject({
        member: ref(p.f.a),
        independentVerification: false,
        acceptance: "reported_accepted",
        originalRelease: "unresolved",
      });
      expect(r.payload.status).toBe("open");
      expect((await memory.getMemory(owner, old.id)).superseded).toBe(true);
      expect(
        (await new ContextService(db).validate(owner, readRef(p.context)))
          .status,
      ).toBe("stale");
      expect((await prepared()).unknowns.join(" ")).toContain("原责任保留");
      const beforeReplay = await counts();
      const replay = await memory.reportFutureHandover(owner, p.input);
      expect(replay.result).toEqual(saved.result);
      expect(replay.decision.duplicate).toBe(true);
      expect(await counts()).toEqual(beforeReplay);
      expect((await memory.getMemory(owner, p.f.a.entityId)).revision).toBe(1);
    },
  );
  it("all acceptance/release reported and past valid time still do not transfer responsibility", async () => {
    const p = await handover(true),
      saved = await memory.reportFutureHandover(owner, {
        ...p.input,
        effectiveAt: "2020-01-01T00:00:00Z",
        originalRelease: "reported_released",
        releaseCondition: "【合成】接收方明确解除原责任",
      }),
      r = await memory.getMemory(owner, saved.result.objectId);
    if (r.payload.kind !== "future_item") throw Error();
    expect(r.payload.status).toBe("open");
    expect(r.payload.terms!.responsible.attribution).toBe("unresolved");
    expect(r.payload.terms!.responsible.entity).toBeNull();
    expect(r.payload.terms!.handoverBasis!.independentVerification).toBe(false);
  });
  it.each([
    { effectiveAt: "2026-11-05T09:30:00" },
    { effectiveAt: "2026-02-30T09:30:00+08:00" },
    { originalRelease: "reported_released", releaseCondition: null },
    { independentVerification: true },
    { acceptance: "verified" },
    { groupUse: { objectId: "mem_group", revision: 1 } },
  ])(
    "rejects invalid time, missing release condition, proof upgrades and group shortcuts %j",
    async (extra) => {
      const p = await handover(),
        before = await counts();
      await expect(
        memory.reportFutureHandover(owner, {
          ...p.input,
          ...extra,
        } as unknown as import("../src/shared/future-handover").ReviewFutureHandover),
      ).rejects.toBeDefined();
      expect(await counts()).toEqual(before);
    },
  );
  it("requires covered concrete person and correct preview purpose", async () => {
    const p = await handover(),
      before = await counts();
    await expect(
      memory.inspectFutureHandover(owner, {
        ...p.inspect,
        member: p.review.result,
      }),
    ).rejects.toMatchObject({ code: "handover_member_invalid" });
    const fields = await memory.inspectFutureFields(owner, {
      scope: "work",
      writeEpoch: 1,
      target: p.review.result,
      context: readRef(p.context),
    });
    await expect(
      memory.reportFutureHandover(owner, {
        ...p.input,
        reviewToken: fields.token,
      }),
    ).rejects.toMatchObject({ code: "handover_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("denies Agent, scoped owner, wrong scope and wrong epoch without writes", async () => {
    const p = await handover(),
      before = await counts();
    for (const actor of [
      { ...owner, clientId: "client" },
      { ...owner, scopes: ["work"] },
    ])
      await expect(
        memory.reportFutureHandover(actor, p.input),
      ).rejects.toBeDefined();
    for (const extra of [{ scope: "personal" }, { writeEpoch: 2 }])
      await expect(
        memory.reportFutureHandover(owner, { ...p.input, ...extra }),
      ).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
  });
  it("refuses unknown real occurrence even with technical key", async () => {
    const f = await fixture(),
      review = await memory.reviewFutureResponsibility(owner, f.input);
    await expect(
      memory.inspectFutureHandover(owner, {
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        target: review.result,
        member: ref(f.a),
      }),
    ).rejects.toMatchObject({ code: "handover_ineligible" });
  });
  it("generic writes cannot add or strip handover basis", async () => {
    const p = await handover(),
      saved = await memory.reportFutureHandover(owner, p.input),
      r = await memory.getMemory(owner, saved.result.objectId);
    if (r.payload.kind !== "future_item") throw Error();
    const payload = structuredClone(r.payload);
    delete payload.lineage;
    delete payload.terms!.handoverBasis;
    await expect(
      memory.commitMemory(owner, {
        scope: "work",
        payload,
        transition: { kind: "source_correction", prior: saved.result },
        sourceRefs: r.sourceRefs,
        derivedFrom: r.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "handover_channel_required" });
  });
  it("responsibility re-review clears handover effect while preserving original member", async () => {
    const p = await handover(true),
      saved = await memory.reportFutureHandover(owner, p.input),
      fresh = await memory.reviewFutureResponsibility(owner, {
        ...p.f.input,
        target: saved.result,
        context: readRef(await prepared()),
        idempotencyKey: randomUUID(),
      }),
      r = await memory.getMemory(owner, fresh.result.objectId);
    if (r.payload.kind !== "future_item") throw Error();
    expect(r.payload.terms!.handoverBasis).toBeUndefined();
    expect(r.payload.terms!.responsible.basis!.group).toBeDefined();
    expect((await memory.getMemory(owner, p.f.a.entityId)).revision).toBe(1);
  });
  it("group use exit invalidates handover, preserves person and exports exact history", async () => {
    const p = await handover(true),
      saved = await memory.reportFutureHandover(owner, p.input);
    await memory.recordGroupUse(owner, {
      action: "withdraw",
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      use: p.f.groupUse!,
      statement: "【合成】撤销组使用",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, saved.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, p.f.a.entityId)).dependenciesValid,
    ).toBe(true);
    const service = new PortabilityService(db),
      pack = await service.export(owner);
    expect(parseBundle(pack, limits).manifest.schema_version).toBe(25);
    expect((await service.restore(owner, pack)).active).toBe(false);
    await expect(
      service.restore(
        owner,
        mutate(pack, (m) => {
          m.schema_version = 24;
          m.policies.projector = "stage-e2-7";
        }),
      ),
    ).rejects.toBeDefined();
  });
  it("forged report metadata cannot rewrite a portable handover", async () => {
    const p = await handover(),
      saved = await memory.reportFutureHandover(owner, p.input),
      service = new PortabilityService(db),
      pack = await service.export(owner);
    const forged = mutate(pack, (_m, records) => {
      for (const r of records) {
        const payload = (
          r.type === "pcl_objects" && r.data.id === saved.result.objectId
            ? r.data.payload
            : r.type === "pcl_object_versions" &&
                r.data.object_id === saved.result.objectId
              ? (r.data.snapshot as { payload: unknown }).payload
              : null
        ) as { terms?: FutureTerms } | null;
        if (payload?.terms?.handoverBasis)
          payload.terms.handoverBasis.effectiveAt = "2026-11-06T09:30:00+08:00";
      }
    });
    await expect(service.restore(owner, forged)).rejects.toBeDefined();
  });
  it("late expiry rolls back controlled report and new F", async () => {
    const p = await handover(),
      before = await counts();
    let written = false;
    const commit = MemoryService.prototype.commitMemory;
    vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
      async function (this: MemoryService, actor, input) {
        const result = await commit.call(this, actor, input);
        if (
          input.payload.kind === "event" &&
          input.payload.title === "本人报告现实接手"
        )
          written = true;
        return result;
      },
    );
    await expect(
      memory.reportFutureHandover(owner, p.input, {
        now: () => (written ? new Date(Date.now() + 600000) : new Date()),
      }),
    ).rejects.toMatchObject({ code: "handover_conflict" });
    expect(written).toBe(true);
    expect(await counts()).toEqual(before);
  });
});
describe("handover preservation and source lifecycle", () => {
  it("proposed person correction invalidates report while original person stays valid", async () => {
    const p = await handover(),
      saved = await memory.reportFutureHandover(owner, p.input);
    const member = await memory.getMemory(owner, p.f.a.entityId);
    if (member.payload.kind !== "entity") throw Error();
    await memory.commitMemory(owner, {
      scope: "work",
      objectId: member.id,
      baseRevision: member.revision,
      payload: {
        ...member.payload,
        confidence: { band: "low", reasons: ["【合成】来源人物解释版本更正"] },
      },
      sourceRefs: member.sourceRefs,
      derivedFrom: member.derivedFrom,
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, saved.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, p.f.b.entityId)).dependenciesValid,
    ).toBe(true);
  });
  it("ordinary field review preserves handover and refuses unknown occurrence", async () => {
    const p = await handover(),
      saved = await memory.reportFutureHandover(owner, p.input),
      context = readRef(await prepared()),
      inspect = { scope: "work", writeEpoch: 1, target: saved.result, context },
      preview = await memory.inspectFutureFields(owner, inspect),
      input = {
        ...inspect,
        assessment: "clarify_interpretation" as const,
        reviewToken: preview.token,
        occurrence: "this_item" as const,
        strength: "expectation" as const,
        completionCriterion: "【合成】原完成标准澄清",
        changeAuthority: "unresolved" as const,
        completionEvidence: "unresolved" as const,
        statement: "【合成】保留接手报告和原责任",
        idempotencyKey: randomUUID(),
      };
    await expect(
      memory.reviewFutureFields(owner, { ...input, occurrence: "unresolved" }),
    ).rejects.toMatchObject({ code: "handover_occurrence_conflict" });
    const result = await memory.reviewFutureFields(owner, input),
      r = await memory.getMemory(owner, result.result.objectId);
    if (r.payload.kind !== "future_item") throw Error();
    expect(r.payload.terms!.handoverBasis!.member).toEqual(ref(p.f.a));
  });
  it("date proposal preserves exact handover and cannot close original F", async () => {
    const p = await handover(),
      saved = await memory.reportFutureHandover(owner, p.input),
      date = await memory.changeFutureDate(owner, {
        scope: "work",
        writeEpoch: 1,
        target: saved.result,
        context: readRef(await prepared()),
        mode: "pending_agreement",
        deadline: { expression: "2026-11-08", timezone: "+08:00" },
        statement: "【合成】只提议日期，不证明接手",
        idempotencyKey: randomUUID(),
      }),
      r = await memory.getMemory(owner, date.result.objectId);
    if (r.payload.kind !== "future_change") throw Error();
    expect(r.payload.proposedTerms.handoverBasis!.member).toEqual(ref(p.f.a));
    const service = new PortabilityService(db);
    expect(
      (await service.restore(owner, await service.export(owner))).active,
    ).toBe(false);
  });
});
describe("handover reader continuation", () => {
  it("another authorized internal reader drops its old read and continues the new unverified constraints", async () => {
    const p = await handover(true),
      reader: Actor = {
        ownerId: owner.ownerId,
        scopes: ["work"],
        operations: ["read"],
      },
      service = new ContextService(db),
      before = await service.prepare(reader, {
        scope: "work",
        task: "合成另一读取方接力",
        budget: 40000,
      });
    if (before.status !== "prepared") throw Error();
    const saved = await memory.reportFutureHandover(owner, p.input);
    expect(
      (await service.validate(reader, readRef(before.context))).status,
    ).toBe("stale");
    const next = await service.continue(reader, readRef(before.context));
    if (next.status !== "prepared") throw Error();
    expect(next.context.selectedRefs).toContainEqual(saved.result);
    expect(next.context.unknowns.join(" ")).toContain("原责任保留");
    expect(next.context.content).toContain("future-handover-report-1");
    await expect(
      memory.reportFutureHandover(reader, p.input),
    ).rejects.toBeDefined();
  });
});

async function sourceEvidence() {
  const { generateKeyPairSync, sign } = await import("node:crypto"),
    { handoverTermsHash, handoverSigningBytes } =
      await import("../src/server/context-layer/handover-evidence"),
    p = await handover(true),
    save = await memory.reportFutureHandover(owner, {
      ...p.input,
      releaseCondition: "【合成】接收方明确解除原责任",
    }),
    r = await memory.getMemory(owner, save.result.objectId);
  if (r.payload.kind !== "future_item") throw Error();
  const keys = generateKeyPairSync("ed25519"),
    now = new Date(),
    iso = (delta: number) => new Date(now.getTime() + delta).toISOString();
  const payload: import("../src/shared/handover-evidence").HandoverSourceReceipt =
    {
      policyVersion: "handover-source-receipt-1",
      receiptId: "synthetic-receipt",
      issuerId: "synthetic-provider",
      keyId: "synthetic-key",
      ownerId: owner.ownerId,
      scope: "work",
      target: save.result,
      termsHash: handoverTermsHash(r.payload.terms),
      effectiveAt: p.input.effectiveAt,
      issuedAt: iso(-1000),
      expiresAt: iso(60000),
      acceptance: {
        principalId: "synthetic-person-account",
        member: ref(p.f.a),
      },
      originalRelease: {
        principalId: "synthetic-release-account",
        condition: "【合成】接收方明确解除原责任",
      },
    };
  const authority = {
    policyVersion: "handover-source-authority-1",
    ownerId: owner.ownerId,
    scope: "work",
    target: save.result,
    issuerId: payload.issuerId,
    keyId: payload.keyId,
    publicKey: keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    revision: 1,
    validFrom: iso(-1000),
    expiresAt: iso(60000),
    revoked: false,
    bindings: [
      {
        role: "accept_handover",
        principalId: payload.acceptance!.principalId,
        member: ref(p.f.a),
      },
      {
        role: "release_original",
        principalId: payload.originalRelease!.principalId,
        condition: payload.originalRelease!.condition,
      },
    ],
  };
  const lifecycle = {
    ownerId: owner.ownerId,
    issuerId: payload.issuerId,
    receiptId: payload.receiptId,
    digest: (await import("../src/server/context-layer/common")).hash(payload),
    sequence: 1,
    checkedAt: iso(0),
    validUntil: iso(30000),
    revoked: false,
  };
  const input: import("../src/shared/handover-evidence").CheckHandoverEvidence =
    {
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      target: save.result,
      member: ref(p.f.a),
      receipt: {
        payload,
        signature: sign(
          null,
          handoverSigningBytes(payload),
          keys.privateKey,
        ).toString("base64url"),
      },
    };
  const provider: import("../src/server/context-layer/handover-evidence").HandoverEvidenceProvider =
    { authority: async () => authority, lifecycle: async () => lifecycle };
  return {
    p,
    save,
    record: r,
    input,
    payload,
    provider,
    authority,
    lifecycle,
    now,
    iso,
    keys,
    sign,
    signing: handoverSigningBytes,
  };
}
describe("trusted handover source checks (synthetic Ed25519 only)", () => {
  it("matches separately authorized acceptance/release without applying or writing", async () => {
    const p = await sourceEvidence(),
      before = await counts(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence"),
      service = new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
      });
    const result = await service.check(owner, p.input);
    expect(result).toMatchObject({
      status: "matched_source_claims",
      permission: "none",
      canApply: false,
      checks: {
        acceptance: "matched",
        originalRelease: "matched",
        effectiveTime: "pending",
      },
    });
    expect(new Date(result.validUntil!).getTime()).toBe(
      p.now.getTime() + 30000,
    );
    expect(await service.check(owner, p.input)).toEqual(result);
    expect(await counts()).toEqual(before);
    expect(
      (await memory.getMemory(owner, p.save.result.objectId)).payload,
    ).toEqual(p.record.payload);
  });
  it("requires configured source; unavailable is not success or authority", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    expect(
      await new HandoverEvidenceService(db).check(owner, p.input),
    ).toMatchObject({
      status: "unavailable",
      reason: "provider_unavailable",
      canApply: false,
    });
  });
  it.each(["ownerId", "termsHash", "effectiveAt", "scope"] as const)(
    "rejects signed receipt %s mismatch before external lookup",
    async (field) => {
      const p = await sourceEvidence(),
        { HandoverEvidenceService } =
          await import("../src/server/context-layer/handover-evidence");
      const values = {
        ownerId: randomUUID(),
        termsHash: "0".repeat(64),
        effectiveAt: "2026-11-06T09:30:00+08:00",
        scope: "personal",
      };
      p.input.receipt.payload = { ...p.payload, [field]: values[field] };
      expect(
        await new HandoverEvidenceService(db, p.provider).check(owner, p.input),
      ).toMatchObject({ status: "blocked", reason: "binding_mismatch" });
    },
  );
  it("does not accept uploaded trust data or proof of a different key", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence"),
      service = new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
      });
    await expect(
      service.check(owner, {
        ...p.input,
        publicKey: p.authority.publicKey,
      } as unknown as typeof p.input),
    ).rejects.toMatchObject({ code: "invalid_handover_evidence" });
    p.input.receipt.signature = "A".repeat(86);
    expect(await service.check(owner, p.input)).toMatchObject({
      reason: "invalid_signature",
    });
  });
  it.each(["acceptance", "originalRelease"] as const)(
    "checks %s principal independently",
    async (field) => {
      const p = await sourceEvidence(),
        { HandoverEvidenceService } =
          await import("../src/server/context-layer/handover-evidence");
      p.authority.bindings = p.authority.bindings.filter((b) =>
        field === "acceptance"
          ? b.role !== "accept_handover"
          : b.role !== "release_original",
      );
      expect(
        await new HandoverEvidenceService(db, p.provider, {
          now: () => p.now,
        }).check(owner, p.input),
      ).toMatchObject({ reason: "principal_not_authorized" });
    },
  );
  it("shows missing release rather than inferring it from acceptance", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence"),
      { hash } = await import("../src/server/context-layer/common");
    delete p.payload.originalRelease;
    p.input.receipt.signature = p
      .sign(null, p.signing(p.payload), p.keys.privateKey)
      .toString("base64url");
    p.lifecycle.digest = hash(p.payload);
    expect(
      await new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
      }).check(owner, p.input),
    ).toMatchObject({
      status: "matched_source_claims",
      checks: { acceptance: "matched", originalRelease: "missing" },
    });
  });
  it.each([
    { revoked: true },
    { checkedAt: "2020-01-01T00:00:00Z" },
    { validUntil: "2020-01-01T00:00:00Z" },
    { digest: "0".repeat(64) },
  ])("old signatures cannot bypass current lifecycle %j", async (change) => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    Object.assign(p.lifecycle, change);
    expect(
      await new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
      }).check(owner, p.input),
    ).toMatchObject({ status: "blocked", reason: "lifecycle_unavailable" });
  });
  it("detects revocation after the first check", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    let reads = 0;
    p.provider.lifecycle = async () =>
      ++reads === 1
        ? p.lifecycle
        : { ...p.lifecycle, revoked: true, sequence: 2 };
    expect(
      await new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
      }).check(owner, p.input),
    ).toMatchObject({ reason: "control_changed" });
  });
  it("accepts newer checkedAt for identical lifecycle while retaining conservative deadline", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    let reads = 0;
    p.provider.lifecycle = async () =>
      ++reads === 1
        ? p.lifecycle
        : { ...p.lifecycle, checkedAt: p.iso(1000), validUntil: p.iso(31000) };
    let clocks = 0;
    const result = await new HandoverEvidenceService(db, p.provider, {
      now: () => new Date(p.now.getTime() + (++clocks > 1 ? 1000 : 0)),
    }).check(owner, p.input);
    expect(result.status).toBe("matched_source_claims");
    expect(result.validUntil).toBe(p.iso(30000));
  });
  it("masks provider errors and bounds a provider that ignores cancellation", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    p.provider.authority = async () => {
      throw new Error("synthetic secret should not be exposed");
    };
    const result = await new HandoverEvidenceService(db, p.provider).check(
      owner,
      p.input,
    );
    expect(result).toMatchObject({ reason: "lifecycle_unavailable" });
    expect(JSON.stringify(result)).not.toContain("secret");
    let signal: AbortSignal | undefined;
    p.provider.authority = async (_q, s) => {
      signal = s;
      return new Promise(() => {});
    };
    expect(
      await new HandoverEvidenceService(db, p.provider, { timeoutMs: 5 }).check(
        owner,
        p.input,
      ),
    ).toMatchObject({ reason: "lifecycle_unavailable" });
    expect(signal!.aborted).toBe(true);
  });
  it("rechecks native session authorization after source lookup", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence"),
      { AuthError } = await import("../src/server/auth");
    let checks = 0;
    await expect(
      new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
        reauthorize: async () => {
          if (++checks > 1)
            throw new AuthError("Synthetic session revoked", 401);
        },
      }).check(owner, p.input),
    ).rejects.toMatchObject({ status: 401 });
  });
  it("denies Agent, scoped owner, stale Context and epoch before contacting a source", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence"),
      lookup = vi.spyOn(p.provider, "authority"),
      service = new HandoverEvidenceService(db, p.provider);
    for (const actor of [
      { ...owner, clientId: "agent" },
      { ...owner, scopes: ["work"] },
    ])
      await expect(service.check(actor, p.input)).rejects.toBeDefined();
    await expect(
      service.check(owner, { ...p.input, writeEpoch: 2 }),
    ).rejects.toBeDefined();
    expect(lookup).not.toHaveBeenCalled();
  });
  it("rejects a changed Memory target during provider lookup and writes no check record", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    let reads = 0;
    p.provider.lifecycle = async () => {
      if (++reads === 1)
        await memory.ingestCapture(owner, {
          scope: "work",
          streamId: randomUUID(),
          sequence: 0,
          text: "【合成】并发来源写入",
          speaker: "user",
          occurredAt: null,
          idempotencyKey: randomUUID(),
        });
      return p.lifecycle;
    };
    await expect(
      new HandoverEvidenceService(db, p.provider, { now: () => p.now }).check(
        owner,
        p.input,
      ),
    ).rejects.toMatchObject({ code: "future_field_conflict" });
  });
});
describe("handover source trust limits", () => {
  it("rejects private key material from trust configuration", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    p.authority.publicKey = p.keys.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString();
    expect(
      await new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
      }).check(owner, p.input),
    ).toMatchObject({ status: "blocked", reason: "lifecycle_unavailable" });
  });
  it("rejects signed future-issued and more-than-one-day receipts", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence"),
      { hash } = await import("../src/server/context-layer/common");
    for (const times of [
      { issuedAt: p.iso(1000), expiresAt: p.iso(2000) },
      { issuedAt: p.iso(-86400001), expiresAt: p.iso(2000) },
    ]) {
      Object.assign(p.payload, times);
      p.lifecycle.digest = hash(p.payload);
      p.input.receipt.signature = p
        .sign(null, p.signing(p.payload), p.keys.privateKey)
        .toString("base64url");
      expect(
        await new HandoverEvidenceService(db, p.provider, {
          now: () => p.now,
        }).check(owner, p.input),
      ).toMatchObject({ status: "blocked", reason: "invalid_source" });
    }
  });
  it("fails closed when authority version changes on the final lookup", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    let reads = 0;
    p.provider.authority = async () =>
      ++reads === 1 ? p.authority : { ...p.authority, revision: 2 };
    expect(
      await new HandoverEvidenceService(db, p.provider, {
        now: () => p.now,
      }).check(owner, p.input),
    ).toMatchObject({ reason: "control_changed" });
  });
  it("requires still-fresh proof at final publication", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    let reads = 0,
      late = false;
    p.provider.lifecycle = async () => {
      if (++reads > 1) late = true;
      return p.lifecycle;
    };
    expect(
      await new HandoverEvidenceService(db, p.provider, {
        now: () => new Date(p.now.getTime() + (late ? 31000 : 0)),
      }).check(owner, p.input),
    ).toMatchObject({ status: "blocked", reason: "lifecycle_unavailable" });
  });
});
describe("configured native handover check protocol (mock external transport)", () => {
  it("authenticates pinned source controls and persists them through the native HTTP adapter without changing Memory", async () => {
    const p = await sourceEvidence(),
      { generateKeyPairSync, sign } = await import("node:crypto"),
      { sourceControlSigningBytes } =
        await import("../src/server/context-layer/handover-source"),
      root = generateKeyPairSync("ed25519"),
      connectionId = "synthetic-native-source";
    vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
    vi.stubEnv(
      "CONTEXT_LAYER_HANDOVER_SOURCES",
      JSON.stringify([
        {
          connectionId,
          issuerId: p.payload.issuerId,
          baseUrl: "https://synthetic-source.example.test/control/",
          controlPublicKey: root.publicKey
            .export({ type: "spki", format: "pem" })
            .toString(),
          tokenEnv: "PCL_HANDOVER_TOKEN_NATIVE_TEST",
          ownerIds: [owner.ownerId],
        },
      ]),
    );
    vi.stubEnv(
      "PCL_HANDOVER_TOKEN_NATIVE_TEST",
      "synthetic-native-credential-0123456789",
    );
    const mocked = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, options) => {
        const input = JSON.parse(String(options?.body)),
          now = Date.now(),
          payload = {
            policyVersion: "handover-source-control-1",
            ...input,
            issuedAt: new Date(now).toISOString(),
            expiresAt: new Date(now + 30000).toISOString(),
            data: input.plane === "authority" ? p.authority : p.lifecycle,
          };
        return Response.json({
          payload,
          signature: sign(
            null,
            sourceControlSigningBytes(payload),
            root.privateKey,
          ).toString("base64url"),
        });
      });
    const session = await createSession(db, owner.ownerId),
      cookie = sessionCookie(session).split(";")[0],
      before = await counts(),
      response = await handleApi(
        new Request(
          "https://synthetic-native.example.test/api/v2/workspace/handover-evidence/check",
          {
            method: "POST",
            headers: {
              Cookie: cookie,
              Origin: "https://synthetic-native.example.test",
              "Content-Type": "application/json",
            },
            body: JSON.stringify(p.input),
          },
        ),
        "/v2/workspace/handover-evidence/check",
        db,
      );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "matched_source_claims",
      permission: "none",
      canApply: false,
    });
    expect(mocked).toHaveBeenCalledTimes(4);
    expect(
      (
        await db.query(
          "SELECT plane FROM pcl_handover_source_controls WHERE owner_id=$1 ORDER BY plane",
          [owner.ownerId],
        )
      ).rows,
    ).toEqual([{ plane: "authority" }, { plane: "lifecycle" }]);
    expect(await counts()).toEqual(before);
    expect(
      (await memory.getMemory(owner, p.save.result.objectId)).payload,
    ).toEqual(p.record.payload);
  });
});

async function durableEvidence() {
  const p = await sourceEvidence();
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const { HttpHandoverEvidenceProvider, sourceControlSigningBytes } =
    await import("../src/server/context-layer/handover-source");
  const { HandoverEvidenceService } =
    await import("../src/server/context-layer/handover-evidence");
  const root = generateKeyPairSync("ed25519");
  let now = p.now.getTime();
  const connection = {
    connectionId: "synthetic-durable-source",
    issuerId: p.payload.issuerId,
    baseUrl: "https://synthetic-source.example.test/control/",
    controlPublicKey: root.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    tokenEnv: "PCL_HANDOVER_TOKEN_DURABLE",
    ownerIds: [owner.ownerId],
  };
  const env = {
    CONTEXT_LAYER_HANDOVER_SOURCES: JSON.stringify([connection]),
    PCL_HANDOVER_TOKEN_DURABLE: "synthetic-durable-credential-0123456789",
  };
  const fetcher = vi.fn<typeof fetch>(async (_url, options) => {
    const input = JSON.parse(String(options?.body));
    const payload = {
      policyVersion: "handover-source-control-1",
      ...input,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 30000).toISOString(),
      data: input.plane === "authority" ? p.authority : p.lifecycle,
    };
    return Response.json({
      payload,
      signature: sign(
        null,
        sourceControlSigningBytes(payload),
        root.privateKey,
      ).toString("base64url"),
    });
  });
  const provider = new HttpHandoverEvidenceProvider(
    db,
    [connection],
    { ownerId: owner.ownerId, writeEpoch: 1 },
    { env, fetch: fetcher, now: () => new Date(now) },
  );
  const service = new HandoverEvidenceService(db, provider, {
    now: () => new Date(now),
  });
  const resign = async () => {
    p.input.receipt.signature = sign(
      null,
      p.signing(p.input.receipt.payload),
      p.keys.privateKey,
    ).toString("base64url");
    p.lifecycle.digest = (
      await import("../src/server/context-layer/common")
    ).hash(p.input.receipt.payload);
  };
  const advance = (delta: number) => {
    now += delta;
    p.lifecycle.checkedAt = new Date(now).toISOString();
    p.lifecycle.validUntil = new Date(now + 30000).toISOString();
  };
  return {
    ...p,
    provider,
    service,
    fetcher,
    env,
    resign,
    advance,
    now: () => new Date(now),
  };
}
async function observationRows() {
  return (
    await db.query<{
      status: string;
      retirement_reason: string | null;
      proof: Record<string, unknown>;
      controls: Record<string, unknown>;
      observed_at: Date;
      expires_at: Date;
    }>(
      "SELECT status,retirement_reason,proof,controls,observed_at,expires_at FROM pcl_handover_receipt_observations WHERE owner_id=$1",
      [owner.ownerId],
    )
  ).rows;
}
describe("atomic signed handover receipt observations (synthetic trusted transport)", () => {
  it("keeps check read-only, records a verifiable digest once and leaves original responsibility and reads unchanged", async () => {
    const p = await durableEvidence(),
      before = await counts();
    expect(await p.service.check(owner, p.input)).toMatchObject({
      status: "matched_source_claims",
    });
    expect(await observationRows()).toEqual([]);
    expect(await p.service.record(owner, p.input)).toMatchObject({
      permission: "none",
      canApply: false,
      record: { status: "recorded" },
    });
    const [row] = await observationRows(),
      proof = row.proof;
    expect(row.status).toBe("recorded");
    const { verify } = await import("node:crypto");
    expect(
      verify(
        null,
        Buffer.from(`pcl-handover-receipt-1\n${proof.digest}`),
        String(proof.publicKey),
        Buffer.from(String(proof.signature), "base64url"),
      ),
    ).toBe(true);
    expect(JSON.stringify(row)).not.toContain(
      p.payload.originalRelease!.condition,
    );
    expect(JSON.stringify(row)).not.toContain("synthetic-durable-credential");
    expect(await counts()).toEqual(before);
    expect(
      (await memory.getMemory(owner, p.save.result.objectId)).payload,
    ).toEqual(p.record.payload);
    expect(
      await new ContextService(db).validate(owner, p.input.context),
    ).toMatchObject({ status: "current" });
  });
  it("requires durable server-attested controls even when an injected read-only Provider matches", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    expect(
      await new HandoverEvidenceService(db, p.provider).record(owner, p.input),
    ).toMatchObject({ status: "blocked", reason: "control_unregistered" });
    expect(await observationRows()).toEqual([]);
  });
  it("stays unavailable with no configured Provider and rejects uploaded trust fields", async () => {
    const p = await sourceEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence"),
      s = new HandoverEvidenceService(db);
    expect(await s.record(owner, p.input)).toMatchObject({
      status: "unavailable",
      permission: "none",
    });
    await expect(
      s.record(owner, { ...p.input, force: true } as never),
    ).rejects.toMatchObject({ status: 400 });
    expect(await observationRows()).toEqual([]);
  });
  it("serializes concurrent identical receipts and preserves the first observation and deadline on refresh", async () => {
    const p = await durableEvidence();
    const results = await Promise.all([
      p.service.record(owner, p.input),
      p.service.record(owner, p.input),
    ]);
    expect(results.map((r) => r.record?.status).sort()).toEqual([
      "already_recorded",
      "recorded",
    ]);
    const first = (await observationRows())[0];
    p.advance(1000);
    const retry = await p.service.record(owner, p.input);
    expect(retry.record).toMatchObject({
      status: "already_recorded",
      observedAt: new Date(first.observed_at).toISOString(),
      expiresAt: new Date(first.expires_at).toISOString(),
    });
    expect(await observationRows()).toHaveLength(1);
  });
  it.each(["authority", "lifecycle"] as const)(
    "retires the business observation in the same transaction as %s revocation",
    async (plane) => {
      const p = await durableEvidence();
      await p.service.record(owner, p.input);
      if (plane === "authority") {
        p.authority.revoked = true;
        p.authority.revision = 2;
      } else {
        p.lifecycle.revoked = true;
        p.lifecycle.sequence = 2;
      }
      await expect(
        plane === "authority"
          ? p.provider.authority(
              {
                ownerId: owner.ownerId,
                issuerId: p.payload.issuerId,
                keyId: p.payload.keyId,
                scope: "work",
                target: p.input.target,
              },
              new AbortController().signal,
            )
          : p.provider.lifecycle(
              {
                ownerId: owner.ownerId,
                issuerId: p.payload.issuerId,
                receiptId: p.payload.receiptId,
              },
              new AbortController().signal,
            ),
      ).rejects.toBeDefined();
      expect((await observationRows())[0]).toMatchObject({
        status: "retired",
        retirement_reason: "source_control_changed",
      });
      if (plane === "authority") {
        p.authority.revoked = false;
        p.authority.revision = 3;
      } else {
        p.lifecycle.revoked = false;
        p.lifecycle.sequence = 3;
      }
      expect(await p.service.record(owner, p.input)).toMatchObject({
        status: "blocked",
      });
      expect((await observationRows())[0].status).toBe("retired");
    },
  );
  it.each(["authority", "lifecycle"] as const)(
    "retires rather than rebinding to a newer %s version",
    async (plane) => {
      const p = await durableEvidence();
      await p.service.record(owner, p.input);
      if (plane === "authority") p.authority.revision = 2;
      else p.lifecycle.sequence = 2;
      expect(await p.service.record(owner, p.input)).toMatchObject({
        status: "blocked",
        record: { status: "retired" },
      });
      expect((await observationRows())[0].status).toBe("retired");
    },
  );
  it("retires on equivocation without publishing a contradictory source registration", async () => {
    const p = await durableEvidence();
    await p.service.record(owner, p.input);
    p.authority.bindings[0].principalId = "synthetic-contrary-account";
    expect(await p.service.record(owner, p.input)).toMatchObject({
      status: "blocked",
    });
    expect((await observationRows())[0].status).toBe("retired");
    expect(
      (
        await db.query<{ quarantined: boolean }>(
          "SELECT quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND plane='authority'",
          [owner.ownerId],
        )
      ).rows[0].quarantined,
    ).toBe(true);
  });
  it("rejects reusing an authenticated receipt ID with different signed content and retains the original proof", async () => {
    const p = await durableEvidence();
    await p.service.record(owner, p.input);
    const first = (await observationRows())[0].proof;
    p.input.receipt.payload.expiresAt = p.iso(59000);
    p.lifecycle.sequence = 2;
    await p.resign();
    expect(await p.service.record(owner, p.input)).toMatchObject({
      status: "blocked",
      reason: "receipt_conflict",
    });
    expect((await observationRows())[0]).toMatchObject({
      status: "retired",
      proof: first,
    });
  });
  it("retires an expired observation despite a fresh current source response", async () => {
    const p = await durableEvidence();
    await p.service.record(owner, p.input);
    p.advance(31000);
    expect(await p.service.record(owner, p.input)).toMatchObject({
      status: "blocked",
      reason: "receipt_retired",
      record: { status: "retired" },
    });
    expect((await observationRows())[0].status).toBe("retired");
  });
  it("retires on same-scope Memory commits, never resurrects on a newly prepared read, and allows a separately signed new receipt", async () => {
    const p = await durableEvidence();
    await p.service.record(owner, p.input);
    await memory.ingestCapture(owner, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】同范围新材料",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    expect((await observationRows())[0]).toMatchObject({
      status: "retired",
      retirement_reason: "memory_scope_changed",
    });
    p.input.context = readRef(await prepared());
    expect(await p.service.record(owner, p.input)).toMatchObject({
      status: "blocked",
      reason: "receipt_retired",
    });
    p.input.receipt.payload.receiptId = "synthetic-explicit-new-receipt";
    p.lifecycle.receiptId = "synthetic-explicit-new-receipt";
    await p.resign();
    expect(await p.service.record(owner, p.input)).toMatchObject({
      record: { status: "recorded" },
      canApply: false,
    });
    expect(await observationRows()).toHaveLength(2);
  });
  it("preserves observations in another scope and rejects actors without owner management", async () => {
    const p = await durableEvidence();
    await p.service.record(owner, p.input);
    await memory.ingestCapture(owner, {
      scope: "personal",
      streamId: randomUUID(),
      sequence: 0,
      text: "【合成】其他范围",
      speaker: "user",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    expect((await observationRows())[0].status).toBe("recorded");
    await expect(
      p.service.record({ ...owner, operations: ["read"] }, p.input),
    ).rejects.toBeDefined();
    await expect(
      p.service.record({ ...owner, scopes: ["personal"] }, p.input),
    ).rejects.toBeDefined();
    expect(await observationRows()).toHaveLength(1);
  });
  it("retires on source deletion without preserving raw source or release text", async () => {
    const p = await durableEvidence();
    await p.service.record(owner, p.input);
    await memory.deleteCapture(owner, p.p.f.capture.entityId, randomUUID());
    expect((await observationRows())[0]).toMatchObject({
      status: "retired",
      retirement_reason: "memory_scope_changed",
    });
    expect(JSON.stringify(await observationRows())).not.toContain(
      p.payload.originalRelease!.condition,
    );
    await expect(p.service.record(owner, p.input)).rejects.toBeDefined();
  });
  it("does not fabricate release claims from an acceptance-only receipt", async () => {
    const p = await durableEvidence();
    delete p.input.receipt.payload.originalRelease;
    await p.resign();
    expect(await p.service.record(owner, p.input)).toMatchObject({
      checks: { acceptance: "matched", originalRelease: "missing" },
      record: { status: "recorded" },
      canApply: false,
    });
    expect((await observationRows())[0].proof.checks).toMatchObject({
      originalRelease: "missing",
    });
  });
  it("rolls back a receipt inserted after the overall source deadline, including a late provider completion", async () => {
    const p = await durableEvidence();
    const { HandoverEvidenceService } =
      await import("../src/server/context-layer/handover-evidence");
    const ledger =
      await import("../src/server/context-layer/handover-receipts");
    const insert = ledger.recordVerifiedHandoverReceipt;
    const delayed = vi
      .spyOn(ledger, "recordVerifiedHandoverReceipt")
      .mockImplementation(async (...args) => {
        const result = await insert(...args);
        await new Promise((resolve) => setTimeout(resolve, 300));
        return result;
      });
    const result = await new HandoverEvidenceService(db, p.provider, {
      timeoutMs: 200,
      now: p.now,
    }).record(owner, p.input);
    expect(result).toMatchObject({ status: "blocked" });
    expect(delayed).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 330));
    expect(await observationRows()).toEqual([]);
  });
  it("rolls back an inserted observation if its original deadline passes before commit", async () => {
    const p = await durableEvidence();
    const ledger =
        await import("../src/server/context-layer/handover-receipts"),
      insert = ledger.recordVerifiedHandoverReceipt;
    vi.spyOn(ledger, "recordVerifiedHandoverReceipt").mockImplementation(
      async (...args) => {
        const result = await insert(...args);
        p.advance(31000);
        return result;
      },
    );
    await expect(p.service.record(owner, p.input)).rejects.toMatchObject({
      status: 409,
      code: "handover_receipt_expired",
    });
    expect(await observationRows()).toEqual([]);
  });
  it("reauthorizes the owner session again after ledger insertion and rolls back if it ended", async () => {
    const p = await durableEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    let calls = 0;
    await expect(
      new HandoverEvidenceService(db, p.provider, {
        now: p.now,
        reauthorize: async () => {
          if (++calls === 3)
            throw new (await import("../src/server/auth")).AuthError(
              "Synthetic ended session",
              401,
            );
        },
      }).record(owner, p.input),
    ).rejects.toMatchObject({ status: 401 });
    expect(calls).toBe(3);
    expect(await observationRows()).toEqual([]);
  });
  it("rejects a session ending after source checks without leaving a business receipt", async () => {
    const p = await durableEvidence(),
      { HandoverEvidenceService } =
        await import("../src/server/context-layer/handover-evidence");
    let calls = 0;
    await expect(
      new HandoverEvidenceService(db, p.provider, {
        now: p.now,
        reauthorize: async () => {
          if (++calls === 2)
            throw new (await import("../src/server/auth")).AuthError(
              "Synthetic ended session",
              401,
            );
        },
      }).record(owner, p.input),
    ).rejects.toMatchObject({ status: 401 });
    expect(await observationRows()).toEqual([]);
  });
  it("keeps the bounded ledger without trimming records and isolates account deletion", async () => {
    const p = await durableEvidence();
    await db.query(
      `INSERT INTO pcl_handover_receipt_observations(owner_id,issuer_id,receipt_id,digest,binding_hash,dataset_id,scope,target_id,member_id,controls,proof,observed_at,expires_at,status)
      SELECT $1,'synthetic-filled',n::text,'synthetic','synthetic','default','work','synthetic','synthetic','{}'::jsonb,'{}'::jsonb,now(),now()+interval '1 minute','retired' FROM generate_series(1,4096) n`,
      [owner.ownerId],
    );
    expect(await p.service.record(owner, p.input)).toMatchObject({
      status: "blocked",
      reason: "receipt_limit",
    });
    expect(await observationRows()).toHaveLength(4096);
    const other = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Other')",
      [other, other + "@example.test"],
    );
    await db.query(
      `INSERT INTO pcl_handover_receipt_observations SELECT $1,issuer_id,receipt_id,digest,binding_hash,dataset_id,scope,target_id,member_id,controls,proof,observed_at,expires_at,status,retirement_reason FROM pcl_handover_receipt_observations WHERE owner_id=$2 LIMIT 1`,
      [other, owner.ownerId],
    );
    await db.query("DELETE FROM users WHERE id=$1", [owner.ownerId]);
    expect(
      (await db.query("SELECT owner_id FROM pcl_handover_receipt_observations"))
        .rows,
    ).toEqual([{ owner_id: other }]);
  });
  it("records only through an authenticated explicit native HTTP request; no public trust or apply field is accepted", async () => {
    const p = await durableEvidence();
    vi.stubEnv("APP_URL", "https://synthetic-native.example.test");
    for (const [key, value] of Object.entries(p.env)) vi.stubEnv(key, value);
    vi.spyOn(globalThis, "fetch").mockImplementation(p.fetcher);
    const session = await createSession(db, owner.ownerId),
      cookie = sessionCookie(session).split(";")[0],
      path = "/v2/workspace/handover-evidence/record";
    const send = (input: unknown, authenticated = true) =>
      handleApi(
        new Request("https://synthetic-native.example.test/api" + path, {
          method: "POST",
          headers: {
            ...(authenticated ? { Cookie: cookie } : {}),
            Origin: "https://synthetic-native.example.test",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(input),
        }),
        path,
        db,
      );
    expect((await send(p.input, false)).status).toBe(401);
    expect((await send({ ...p.input, canApply: true })).status).toBe(400);
    const response = await send(p.input);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      permission: "none",
      canApply: false,
      record: { status: "recorded" },
    });
    expect(await observationRows()).toHaveLength(1);
  });
});
