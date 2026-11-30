import { AudioService } from "../src/server/context-layer/audio";
import type { GroupUseRequest } from "../src/shared/group-use";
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
import { StateService } from "../src/server/context-layer/state";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  parseBundle,
  splitRecords,
  encode,
  sha,
  type Manifest,
  type PortableRecord,
} from "../src/server/context-layer/portable-format";
import type { PortableBundle } from "../src/shared/portability";
import type { IdentityDecisionRequest } from "../src/shared/identity";
import type {
  CommitReceipt,
  MemoryRef,
  PublishedContext,
} from "../src/shared/context-layer";
import type { Actor } from "../src/shared/types";
let db: Database, owner: Actor, memory: MemoryService;
const confidence = {
  band: "medium" as const,
  reasons: ["明确合成身份检查，非真实资料"],
};
const ref = (r: CommitReceipt): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
const readRef = (c: PublishedContext) => ({
  contextId: c.contextId,
  freshnessToken: c.freshnessToken,
});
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
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic identity')",
    [id, `${id}@example.test`],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["manage", "read"] };
  memory = new MemoryService(db);
});
async function entity(
  label = "合成小林",
  scope = "work",
  entityType: "person" | "project" = "person",
) {
  const text = `【合成来源 ${randomUUID()}】${label}参与这段讨论。`;
  const capture = await memory.ingestCapture(owner, {
    scope,
    streamId: randomUUID(),
    sequence: 0,
    text,
    speaker: "unknown",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const event = await memory.commitMemory(owner, {
    scope,
    payload: {
      kind: "event",
      title: "合成独立表达",
      text,
      attribution: "unknown",
      occurredAt: null,
    },
    sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  const item = await memory.commitMemory(owner, {
    scope,
    payload: {
      kind: "entity",
      entityType,
      label,
      identityStatus: "source_local",
      mention: { captureId: capture.entityId, revision: 1, quote: label },
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [ref(event)],
    idempotencyKey: randomUUID(),
  });
  return { capture, event, item, reference: ref(item) };
}
async function prepared(scope = "work", actor = owner, budget = 40000) {
  const c = await new ContextService(db).prepare(actor, {
    scope,
    task: "核对合成人物来源",
    budget,
  });
  if (c.status !== "prepared") throw Error();
  return c.context;
}
async function input(
  a: MemoryRef,
  b: MemoryRef,
  relation: "same_as" | "different_from" = "same_as",
  scope = "work",
  budget = 40000,
): Promise<Extract<IdentityDecisionRequest, { action: "relate" }>> {
  return {
    action: "relate",
    scope,
    writeEpoch: 1,
    context: readRef(await prepared(scope, owner, budget)),
    members: [a, b],
    relation,
    statement:
      "【合成】本人仅核对此范围内两个来源对象的身份关系，不确认其他属性。",
    idempotencyKey: randomUUID(),
  };
}
async function relate(
  a: MemoryRef,
  b: MemoryRef,
  relation: "same_as" | "different_from" = "same_as",
) {
  return memory.recordIdentityDecision(owner, await input(a, b, relation));
}
async function revoke(decision: MemoryRef) {
  return memory.recordIdentityDecision(owner, {
    action: "revoke",
    decision,
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    statement: "【合成】撤销这项身份决定，独立事实保留。",
    idempotencyKey: randomUUID(),
  });
}
async function counts() {
  return (
    await db.query(
      "SELECT (SELECT count(*) FROM pcl_captures) AS captures,(SELECT count(*) FROM pcl_objects) AS objects,(SELECT count(*) FROM pcl_commits) AS commits,(SELECT count(*) FROM pcl_jobs) AS jobs",
    )
  ).rows[0];
}
function edit(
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
async function groupFixture() {
  const a = await entity(),
    b = await entity();
  const decision = await relate(a.reference, b.reference);
  const group = (await memory.getIdentityView(owner, "work")).groups[0].ref;
  return { a, b, decision, group };
}
async function registerInput(
  reference: Extract<GroupUseRequest, { action: "register" }>["reference"],
): Promise<Extract<GroupUseRequest, { action: "register" }>> {
  return {
    action: "register",
    reference,
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    statement: "【合成】明确使用这个完整当前组引用，不确认其他事项条件。",
    idempotencyKey: randomUUID(),
  };
}
async function register(
  reference: Extract<GroupUseRequest, { action: "register" }>["reference"],
) {
  return memory.recordGroupUse(owner, await registerInput(reference));
}
async function withdraw(use: MemoryRef) {
  return memory.recordGroupUse(owner, {
    action: "withdraw",
    use,
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    statement: "【合成】退出这个指定组引用使用。",
    idempotencyKey: randomUUID(),
  });
}
async function judgment(use: MemoryRef) {
  return memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "assertion",
      subject: "合成组级解释",
      facet: "fact",
      value: "仅本次组解释，不确认责任或本人身份",
      validFrom: null,
      validUntil: null,
      epistemicKind: "inferred",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [use],
    idempotencyKey: randomUUID(),
  });
}
describe("exact scoped group reference eligibility, synthetic only", () => {
  it("registers complete exact members and decisions without a representative alias or model work", async () => {
    const f = await groupFixture();
    const before = (await db.query("SELECT count(*) AS n FROM pcl_text_work"))
      .rows[0].n;
    const r = await register(f.group),
      row = await memory.getMemory(owner, r.result.objectId);
    expect(row).toMatchObject({
      revision: 1,
      dependenciesValid: true,
      payload: {
        kind: "group_use",
        status: "active",
        usePolicy: "reference_eligibility_only",
        reference: f.group,
      },
    });
    expect(row.derivedFrom).toEqual(
      expect.arrayContaining([...f.group.members, ...f.group.decisions]),
    );
    expect(row.derivedFrom).toHaveLength(4);
    expect(
      (await db.query("SELECT count(*) AS n FROM pcl_text_work")).rows[0].n,
    ).toBe(before);
    const c = await prepared();
    expect(c.selectedRefs).toContainEqual(r.result);
    expect(c.content).toContain("不确认本人身份、责任转移");
    expect(
      (await memory.getMemory(owner, f.a.reference.objectId)).payload,
    ).toMatchObject({ identityStatus: "source_local" });
  });
  it("is idempotent and rejects a second active registration of the same group", async () => {
    const f = await groupFixture(),
      request = await registerInput(f.group);
    const r = await memory.recordGroupUse(owner, request),
      before = await counts();
    expect(await memory.recordGroupUse(owner, request)).toMatchObject({
      decision: { duplicate: true },
      result: r.result,
    });
    expect(await counts()).toEqual(before);
    await expect(register(f.group)).rejects.toMatchObject({
      code: "group_use_duplicate",
    });
  });
  it("keeps an explicit withdrawal permanent and stops its dependent interpretation", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      j = await judgment(use.result);
    const old = await prepared();
    const result = await withdraw(use.result);
    expect(result.result).toEqual({ ...use.result, revision: 2 });
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({
      status: "retired",
      exitReason: "owner_withdrawal",
      reference: f.group,
    });
    expect((await memory.getMemory(owner, j.entityId)).dependenciesValid).toBe(
      false,
    );
    expect(
      (await new ContextService(db).validate(owner, readRef(old))).status,
    ).toBe("stale");
    expect((await prepared()).unknowns.join(" ")).toContain("不复活旧使用");
    expect((await memory.getIdentityView(owner, "work")).groups[0].ref).toEqual(
      f.group,
    );
    await expect(withdraw(result.result)).rejects.toMatchObject({
      code: "group_use_conflict",
    });
  });
  it("retires on expansion and does not revive after the added edge is revoked", async () => {
    const f = await groupFixture(),
      c = await entity(),
      use = await register(f.group),
      j = await judgment(use.result),
      old = await prepared();
    const added = await relate(f.b.reference, c.reference);
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired", exitReason: "group_changed" });
    expect((await memory.getMemory(owner, j.entityId)).dependenciesValid).toBe(
      false,
    );
    expect(
      (await new ContextService(db).validate(owner, readRef(old))).status,
    ).toBe("stale");
    await revoke(added.result);
    expect((await memory.getIdentityView(owner, "work")).groups[0].ref).toEqual(
      f.group,
    );
    expect((await memory.getMemory(owner, j.entityId)).dependenciesValid).toBe(
      false,
    );
    expect((await memory.getMemory(owner, use.result.objectId)).revision).toBe(
      2,
    );
    const fresh = await register(f.group);
    expect(fresh.result.objectId).not.toBe(use.result.objectId);
    expect(
      (await memory.getMemory(owner, fresh.result.objectId)).dependenciesValid,
    ).toBe(true);
  });
  it("retires on a different-from contradiction and does not revive when the counterclaim exits", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      j = await judgment(use.result);
    const contrary = await relate(
      f.a.reference,
      f.b.reference,
      "different_from",
    );
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired" });
    await revoke(contrary.result);
    expect((await memory.getMemory(owner, j.entityId)).dependenciesValid).toBe(
      false,
    );
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
  });
  it("preserves an unrelated group, its usage, original members and independent facts", async () => {
    const f = await groupFixture(),
      c = await entity(),
      d = await entity();
    await relate(c.reference, d.reference);
    const other = (await memory.getIdentityView(owner, "work")).groups.find(
      (g) => g.ref.members.some((m) => m.objectId === c.reference.objectId),
    )!.ref;
    const use = await register(f.group),
      independent = await register(other),
      j = await judgment(independent.result),
      extra = await entity();
    await relate(f.b.reference, extra.reference);
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired" });
    expect(
      (await memory.getMemory(owner, independent.result.objectId))
        .dependenciesValid,
    ).toBe(true);
    expect((await memory.getMemory(owner, j.entityId)).dependenciesValid).toBe(
      true,
    );
    for (const e of [f.a, f.b, c, d])
      expect(
        (await memory.getMemory(owner, e.reference.objectId)).dependenciesValid,
      ).toBe(true);
  });
  it("retires when a supporting member is corrected", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      old = await memory.getMemory(owner, f.a.reference.objectId);
    const replacement = await entity("明确更正后的局部人物");
    const updated = await memory.getMemory(
      owner,
      replacement.reference.objectId,
    );
    await memory.commitMemory(owner, {
      scope: "work",
      objectId: old.id,
      baseRevision: old.revision,
      payload: updated.payload,
      sourceRefs: updated.sourceRefs,
      derivedFrom: updated.derivedFrom,
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired" });
  });
  it("retires on capture correction while retaining original source history", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      original = await memory.getCapture(owner, f.a.capture.entityId);
    await memory.ingestCapture(owner, {
      ...original.data,
      captureId: original.id,
      baseRevision: original.revision,
      text: "【合成修订】原来姓名听错了。",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired" });
    expect(await memory.getHistory(owner, use.result.objectId)).toHaveLength(2);
  });
  it("preserves existing management permissions when a correction retires group usage", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      row = await memory.getMemory(owner, f.a.reference.objectId);
    if (row.payload.kind !== "entity") throw Error();
    const writer: Actor = { ...owner, operations: ["manage"] };
    await memory.commitMemory(writer, {
      scope: "work",
      objectId: row.id,
      baseRevision: row.revision,
      payload: {
        ...row.payload,
        confidence: {
          band: "low",
          reasons: ["合成版本更正，人物身份仍有待核对"],
        },
      },
      sourceRefs: [],
      derivedFrom: row.derivedFrom,
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired" });
    expect(
      (await memory.getMemory(writer, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired" });
  });
  it("retires an audio-supported group in the same transcript correction transaction", async () => {
    const raw = "【合成录音】小林参与讨论。";
    const audio = new AudioService(db, {
      transcribe: async () => ({
        model: "synthetic-asr",
        segments: [{ text: raw, startMs: 0, endMs: 1000, speakerLabel: "A" }],
      }),
      understand: async () => ({
        events: [
          {
            title: "合成录音表达",
            summary: raw,
            evidence: [{ segmentIndex: 0, quote: raw }],
            observations: [],
          },
        ],
      }),
    });
    const job = await audio.ingest(owner, {
      scope: "work",
      filename: "synthetic.wav",
      bytes: new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]),
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    await audio.process(owner, job.id);
    const event = (await memory.listMemory(owner, "work")).find(
      (r) => r.payload.kind === "event",
    )!;
    const capture = event.sourceRefs[0];
    const member = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "entity",
        entityType: "person",
        label: "小林",
        identityStatus: "source_local",
        mention: { ...capture, quote: "小林" },
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [{ objectId: event.id, revision: event.revision }],
      idempotencyKey: randomUUID(),
    });
    const other = await entity();
    await relate(ref(member), other.reference);
    const group = (await memory.getIdentityView(owner, "work")).groups[0].ref,
      use = await register(group),
      j = await judgment(use.result);
    const service = new PortabilityService(db);
    expect(
      await service.restore(owner, await service.export(owner)),
    ).toMatchObject({ status: "verified_isolated", active: false });
    await audio.reviseTranscript(owner, job.id, {
      baseRevision: 1,
      segments: [
        {
          text: "【合成更正】姓名原先听错了。",
          startMs: 0,
          endMs: 1000,
          speakerLabel: "A",
        },
      ],
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired", exitReason: "group_changed" });
    expect((await memory.getMemory(owner, j.entityId)).dependenciesValid).toBe(
      false,
    );
    expect(
      await service.restore(owner, await service.export(owner)),
    ).toMatchObject({ status: "verified_isolated", active: false });
  });
  it("does not resurrect usage when an added identity report is deleted", async () => {
    const f = await groupFixture(),
      c = await entity(),
      use = await register(f.group);
    const added = await relate(f.b.reference, c.reference);
    const edge = await memory.getMemory(owner, added.result.objectId);
    if (edge.payload.kind !== "identity_decision") throw Error();
    const report = await memory.getMemory(
      owner,
      edge.payload.decisionEvent.objectId,
    );
    await memory.deleteCapture(
      owner,
      report.sourceRefs[0].captureId,
      randomUUID(),
    );
    expect((await memory.getIdentityView(owner, "work")).groups[0].ref).toEqual(
      f.group,
    );
    expect(
      (await memory.getMemory(owner, use.result.objectId)).payload,
    ).toMatchObject({ status: "retired" });
    expect(
      (await memory.getMemory(owner, f.a.reference.objectId)).dependenciesValid,
    ).toBe(true);
  });
  it.each([
    "partial",
    "missing_edge",
    "wrong_scope",
    "stale_member",
    "wrong_policy",
  ])("rejects %s reference before creating a report", async (mode) => {
    const f = await groupFixture(),
      c = await entity();
    await relate(f.b.reference, c.reference);
    const full = (await memory.getIdentityView(owner, "work")).groups[0].ref;
    const bad = structuredClone(full) as typeof full;
    if (mode === "partial") bad.members.pop();
    if (mode === "missing_edge") bad.decisions.pop();
    if (mode === "wrong_scope") bad.scope = "personal";
    if (mode === "stale_member") bad.members[0].revision++;
    if (mode === "wrong_policy")
      (bad as { policyVersion: string }).policyVersion = "pretend-identity";
    const request = await registerInput(bad),
      before = await counts();
    await expect(memory.recordGroupUse(owner, request)).rejects.toBeDefined();
    expect(await counts()).toEqual(before);
  });
  it.each(["agent", "grant", "reader", "limited"])(
    "rejects %s registration",
    async (mode) => {
      const f = await groupFixture(),
        request = await registerInput(f.group);
      const actor: Actor =
        mode === "agent"
          ? { ...owner, clientId: "synthetic-client" }
          : mode === "grant"
            ? { ...owner, grantId: randomUUID() }
            : mode === "reader"
              ? { ...owner, operations: ["read"] }
              : { ...owner, scopes: ["work"] };
      await expect(memory.recordGroupUse(actor, request)).rejects.toMatchObject(
        { code: "operation_denied" },
      );
    },
  );
  it("rejects a wrong epoch, stale read or unselected exact group", async () => {
    const f = await groupFixture(),
      request = await registerInput(f.group);
    await expect(
      memory.recordGroupUse(owner, { ...request, writeEpoch: 2 }),
    ).rejects.toBeDefined();
    const small = await prepared("work", owner, 50);
    await expect(
      memory.recordGroupUse(owner, { ...request, context: readRef(small) }),
    ).rejects.toMatchObject({ code: "group_use_conflict" });
    await entity();
    await expect(memory.recordGroupUse(owner, request)).rejects.toMatchObject({
      code: "group_use_conflict",
    });
  });
  it("does not accept general writes or revival of a retired usage", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      row = await memory.getMemory(owner, use.result.objectId);
    await expect(
      memory.commitMemory(owner, {
        scope: row.scope,
        payload: row.payload,
        sourceRefs: [],
        derivedFrom: row.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "group_use_channel_required" });
    const exit = await withdraw(use.result),
      retired = await memory.getMemory(owner, exit.result.objectId);
    await expect(
      memory.commitMemory(owner, {
        scope: retired.scope,
        objectId: retired.id,
        baseRevision: retired.revision,
        payload: {
          ...retired.payload,
          status: "active",
        } as typeof retired.payload,
        sourceRefs: [],
        derivedFrom: retired.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "group_use_channel_required" });
  });
  it("serializes competing registrations and creates one report", async () => {
    const f = await groupFixture(),
      one = await registerInput(f.group),
      two = { ...one, idempotencyKey: randomUUID() };
    const results = await Promise.allSettled([
      memory.recordGroupUse(owner, one),
      memory.recordGroupUse(owner, two),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      (await memory.listMemory(owner, "work")).filter(
        (r) => r.payload.kind === "group_use",
      ),
    ).toHaveLength(1);
  });
  it("rolls back reports and registration when the read expires during saving", async () => {
    const f = await groupFixture(),
      request = await registerInput(f.group),
      before = await counts();
    const read = (
      await db.query<{ expires_at: string | Date }>(
        "SELECT expires_at FROM pcl_context_reads WHERE id=$1",
        [request.context.contextId],
      )
    ).rows[0];
    let calls = 0;
    await expect(
      memory.recordGroupUse(owner, request, {
        now: () => (++calls < 3 ? new Date() : new Date(read.expires_at)),
      }),
    ).rejects.toMatchObject({ code: "group_use_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("rolls back synchronous retirement if a later identity write fails its final deadline", async () => {
    const f = await groupFixture(),
      c = await entity(),
      use = await register(f.group),
      j = await judgment(use.result);
    const request = await input(f.b.reference, c.reference);
    const expires = (
      await db.query<{ expires_at: string | Date }>(
        "SELECT expires_at FROM pcl_context_reads WHERE id=$1",
        [request.context.contextId],
      )
    ).rows[0].expires_at;
    const before = await counts();
    let calls = 0;
    await expect(
      memory.recordIdentityDecision(owner, request, {
        now: () => (++calls < 3 ? new Date() : new Date(expires)),
      }),
    ).rejects.toMatchObject({ code: "identity_conflict" });
    expect(await counts()).toEqual(before);
    expect(await memory.getMemory(owner, use.result.objectId)).toMatchObject({
      revision: 1,
      dependenciesValid: true,
      payload: { status: "active" },
    });
    expect((await memory.getMemory(owner, j.entityId)).dependenciesValid).toBe(
      true,
    );
  });
  it("serves the owner-session endpoint with no-store and refuses anonymous writes", async () => {
    const f = await groupFixture(),
      request = await registerInput(f.group),
      origin = "https://groups.example.test";
    vi.stubEnv("APP_URL", origin);
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const call = (session: string) =>
      handleApi(
        new Request(`${origin}/api/v2/workspace/group-uses`, {
          method: "POST",
          headers: {
            Cookie: session,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(request),
        }),
        "/v2/workspace/group-uses",
        db,
      );
    expect((await call("")).status).toBe(401);
    const response = await call(cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json()).result.revision).toBe(1);
  });
  it("another read-only Agent continues after the old group judgment exits", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      j = await judgment(use.result);
    const reader: Actor = {
      ...owner,
      scopes: ["work"],
      operations: ["read"],
      clientId: "synthetic-group-reader",
    };
    const service = new ContextService(db),
      old = await prepared("work", reader);
    expect(old.selectedRefs).toContainEqual(ref(j));
    const c = await entity();
    await relate(f.b.reference, c.reference);
    expect(await service.validate(reader, readRef(old))).toEqual({
      status: "stale",
    });
    const next = await service.continue(reader, readRef(old));
    if (next.status !== "prepared") throw Error();
    expect(next.context.selectedRefs).not.toContainEqual(ref(j));
    expect(next.context.selectedRefs).not.toContainEqual(use.result);
    expect(next.context.identity?.groups[0].ref.members).toHaveLength(3);
    expect(
      (await new StateService(db).getState(reader, "work")).unknowns.join(" "),
    ).toContain("组引用使用已退出");
  });
  it("rejects an oversized complete group without truncating its support", async () => {
    const members = [];
    for (let i = 0; i < 16; i++) members.push(await entity(`合成人物${i}`));
    for (let i = 1; i < members.length; i++)
      await relate(members[0].reference, members[i].reference);
    const group = (await memory.getIdentityView(owner, "work")).groups[0].ref;
    expect(group.members.length + group.decisions.length).toBe(31);
    const request = await registerInput(group),
      before = await counts();
    await expect(memory.recordGroupUse(owner, request)).rejects.toMatchObject({
      code: "group_use_limit",
    });
    expect(await counts()).toEqual(before);
  });
  it("exports and restores active and retired history in an isolated dataset", async () => {
    const f = await groupFixture(),
      c = await entity(),
      use = await register(f.group);
    const added = await relate(f.b.reference, c.reference);
    await revoke(added.result);
    const fresh = await register(f.group),
      service = new PortabilityService(db),
      bundle = await service.export(owner);
    expect(parseBundle(bundle, limits).manifest.schema_version).toBe(25);
    const run = await service.restore(owner, bundle);
    expect(run).toMatchObject({ status: "verified_isolated", active: false });
    const dataset = (
      await db.query("SELECT dataset_id FROM pcl_restore_runs WHERE id=$1", [
        run.runId,
      ])
    ).rows[0].dataset_id;
    const versions = (
      await db.query<{ snapshot: { payload: { status: string } } }>(
        "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 ORDER BY revision",
        [owner.ownerId, dataset, use.result.objectId],
      )
    ).rows;
    expect(versions.map((r) => r.snapshot.payload.status)).toEqual([
      "active",
      "retired",
    ]);
    expect(
      (await memory.getMemory(owner, fresh.result.objectId)).dependenciesValid,
    ).toBe(true);
  });
  it("accepts earlier schema 21 as untrusted isolated history without adding group usage", async () => {
    await groupFixture();
    const service = new PortabilityService(db),
      bundle = await service.export(owner);
    const prior = edit(bundle, (m) => {
      m.schema_version = 21;
      m.policies.projector = "stage-e2-4";
      m.originInstance = randomUUID();
    });
    expect(await service.restore(owner, prior)).toMatchObject({
      status: "lifecycle_pending",
      active: false,
    });
  });
  it.each([
    "old_schema",
    "omitted_support",
    "fake_report",
    "partial_group",
    "revive",
    "fake_speaker",
    "fake_report_text",
  ])("rejects %s archive despite recomputed checksums", async (mode) => {
    const f = await groupFixture(),
      use = await register(f.group);
    const useRecord = await memory.getMemory(owner, use.result.objectId);
    if (useRecord.payload.kind !== "group_use") throw Error();
    const report = await memory.getMemory(
      owner,
      useRecord.payload.decisionEvent.objectId,
    );
    if (mode === "revive") await withdraw(use.result);
    const service = new PortabilityService(db),
      bundle = await service.export(owner);
    const broken = edit(bundle, (m, records) => {
      if (mode === "old_schema") {
        m.schema_version = 21;
        m.policies.projector = "stage-e2-4";
        return;
      }
      for (const r of records) {
        if (
          mode === "fake_speaker" &&
          ((r.type === "pcl_captures" &&
            r.data.id === report.sourceRefs[0].captureId) ||
            (r.type === "pcl_capture_versions" &&
              r.data.capture_id === report.sourceRefs[0].captureId))
        )
          (r.data.data as { speaker: string }).speaker = "other";
        if (
          mode === "fake_report_text" &&
          ((r.type === "pcl_objects" && r.data.id === report.id) ||
            (r.type === "pcl_object_versions" &&
              r.data.object_id === report.id))
        ) {
          const e = (
            r.type === "pcl_objects"
              ? r.data.payload
              : (r.data.snapshot as { payload: unknown }).payload
          ) as { text: string };
          e.text += "伪造与引用不一致的报告正文";
        }
        const payload = (
          r.type === "pcl_objects"
            ? r.data.payload
            : r.type === "pcl_object_versions"
              ? (r.data.snapshot as { payload: unknown }).payload
              : undefined
        ) as
          | {
              kind?: string;
              reference: typeof f.group;
              decisionEvent: MemoryRef;
              status: string;
              exitReason?: string;
            }
          | undefined;
        if (payload?.kind !== "group_use") continue;
        if (mode === "omitted_support") payload.reference.decisions = [];
        if (mode === "partial_group") payload.reference.members.pop();
        if (mode === "fake_report")
          payload.decisionEvent = f.a.event ? ref(f.a.event) : f.a.reference;
        if (mode === "revive") {
          payload.status = "active";
          delete payload.exitReason;
        }
      }
    });
    await expect(service.restore(owner, broken)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
});

async function groupInspection(
  reference: Extract<GroupUseRequest, { action: "register" }>["reference"],
) {
  const request = await registerInput(reference);
  return {
    action: "register" as const,
    reference,
    scope: request.scope,
    writeEpoch: request.writeEpoch,
    context: request.context,
  };
}
describe("complete owner group evidence preview", () => {
  it("returns every exact member and support with separate current sources without writes or model jobs", async () => {
    const f = await groupFixture(),
      request = await groupInspection(f.group),
      before = await counts();
    const preview = await memory.inspectGroupUse(owner, request);
    expect(preview).toMatchObject({
      policyVersion: "group-owner-review-1",
      action: "register",
      reference: f.group,
      contextId: request.context.contextId,
    });
    expect(
      preview.members.map((m) => ({ objectId: m.id, revision: m.revision })),
    ).toEqual(f.group.members);
    expect(
      preview.decisions.map((m) => ({ objectId: m.id, revision: m.revision })),
    ).toEqual(f.group.decisions);
    expect(preview.sources).toHaveLength(3);
    expect(
      preview.sources.find((s) => s.target.objectId === f.a.reference.objectId)
        ?.quotes,
    ).toEqual((await memory.getMemory(owner, f.a.event.entityId)).sourceRefs);
    expect(await counts()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_future_completions")).rows,
    ).toHaveLength(0);
  });
  it("loads all three members and both supporting decisions rather than a representative or page subset", async () => {
    const f = await groupFixture(),
      c = await entity();
    await relate(f.b.reference, c.reference);
    const full = (await memory.getIdentityView(owner, "work")).groups[0].ref;
    const preview = await memory.inspectGroupUse(
      owner,
      await groupInspection(full),
    );
    expect(preview.members).toHaveLength(3);
    expect(preview.decisions).toHaveLength(2);
    expect(preview.sources).toHaveLength(5);
    expect(preview.members.some((m) => m.id === c.reference.objectId)).toBe(
      true,
    );
  });
  it("returns a specified existing use for explicit withdrawal without switching the requested operation", async () => {
    const f = await groupFixture(),
      use = await register(f.group),
      request = await groupInspection(f.group),
      before = await counts();
    const preview = await memory.inspectGroupUse(owner, request);
    expect(preview.action).toBe("register");
    expect(preview.use).toMatchObject({ id: use.result.objectId, revision: 1 });
    expect(
      await memory.inspectGroupUse(owner, {
        scope: "work",
        writeEpoch: 1,
        context: request.context,
        action: "withdraw",
        use: use.result,
      }),
    ).toMatchObject({
      action: "withdraw",
      reference: f.group,
      use: { id: use.result.objectId, revision: 1 },
    });
    expect(await counts()).toEqual(before);
  });
  it.each(["agent", "grant", "reader", "limited"])(
    "rejects %s preview before disclosing source text",
    async (mode) => {
      const f = await groupFixture(),
        request = await groupInspection(f.group);
      const actor: Actor =
        mode === "agent"
          ? { ...owner, clientId: "synthetic-client" }
          : mode === "grant"
            ? { ...owner, grantId: randomUUID() }
            : mode === "reader"
              ? { ...owner, operations: ["read"] }
              : { ...owner, scopes: ["work"] };
      await expect(
        memory.inspectGroupUse(actor, request),
      ).rejects.toMatchObject({ code: "operation_denied" });
    },
  );
  it("rejects wrong epoch, insufficient coverage and changed group versions", async () => {
    const f = await groupFixture(),
      request = await groupInspection(f.group);
    await expect(
      memory.inspectGroupUse(owner, { ...request, writeEpoch: 2 }),
    ).rejects.toBeDefined();
    await expect(
      memory.inspectGroupUse(owner, {
        ...request,
        context: readRef(await prepared("work", owner, 50)),
      }),
    ).rejects.toMatchObject({ code: "group_review_conflict" });
    const c = await entity();
    await relate(f.b.reference, c.reference);
    await expect(memory.inspectGroupUse(owner, request)).rejects.toMatchObject({
      code: "group_review_conflict",
    });
    await expect(
      memory.inspectGroupUse(owner, {
        ...request,
        context: readRef(await prepared()),
      }),
    ).rejects.toMatchObject({ code: "group_review_conflict" });
  });
  it("rejects retired usage and contradictory groups rather than showing a stale confirmation", async () => {
    const f = await groupFixture(),
      use = await register(f.group);
    await withdraw(use.result);
    await expect(
      memory.inspectGroupUse(owner, {
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        action: "withdraw",
        use: { ...use.result, revision: 2 },
      }),
    ).rejects.toMatchObject({ code: "group_review_conflict" });
    await relate(f.a.reference, f.b.reference, "different_from");
    await expect(
      memory.inspectGroupUse(owner, await groupInspection(f.group)),
    ).rejects.toMatchObject({ code: "group_review_conflict" });
  });
  it("rejects a deadline expiring during collection without mutations", async () => {
    const f = await groupFixture(),
      request = await groupInspection(f.group),
      before = await counts();
    const expires = (
      await db.query<{ expires_at: Date | string }>(
        "SELECT expires_at FROM pcl_context_reads WHERE id=$1",
        [request.context.contextId],
      )
    ).rows[0].expires_at;
    let calls = 0;
    await expect(
      memory.inspectGroupUse(owner, request, {
        now: () => (++calls === 1 ? new Date() : new Date(expires)),
      }),
    ).rejects.toMatchObject({ code: "group_review_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("rejects mutation fields and partial groups in a read-only inspection request", async () => {
    const f = await groupFixture(),
      request = await groupInspection(f.group),
      before = await counts();
    await expect(
      memory.inspectGroupUse(owner, {
        ...request,
        statement: "不允许附加",
      } as typeof request),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      memory.inspectGroupUse(owner, {
        ...request,
        reference: { ...f.group, members: f.group.members.slice(0, 1) },
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(await counts()).toEqual(before);
  });
  it("refuses more than96 dependency nodes even when they share one quote", async () => {
    const a = await entity(),
      b = await entity(),
      old = await memory.getMemory(owner, a.reference.objectId),
      roots: MemoryRef[] = [];
    const fact = async (deps: MemoryRef[]) =>
      ref(
        await memory.commitMemory(owner, {
          scope: "work",
          payload: {
            kind: "assertion",
            subject: "合成来源依赖",
            facet: "fact",
            value: "明确合成依赖，不确认其他身份或责任",
            validFrom: null,
            validUntil: null,
            epistemicKind: "inferred",
            confidence,
          },
          sourceRefs: [],
          derivedFrom: deps,
          idempotencyKey: randomUUID(),
        }),
      );
    for (let i = 0; i < 32; i++)
      roots.push(
        await fact([await fact([ref(a.event)]), await fact([ref(a.event)])]),
      );
    const updated = await memory.commitMemory(owner, {
      scope: "work",
      objectId: old.id,
      baseRevision: 1,
      payload: old.payload,
      sourceRefs: [],
      derivedFrom: roots,
      idempotencyKey: randomUUID(),
    });
    // Isolate the preview traversal ceiling; optional UUID ordering must not starve setup targets.
    await memory.recordIdentityDecision(
      owner,
      await input(ref(updated), b.reference, "same_as", "work", 100000),
    );
    const group = (await memory.getIdentityView(owner, "work")).groups[0].ref;
    await expect(
      memory.inspectGroupUse(owner, await groupInspection(group)),
    ).rejects.toMatchObject({ code: "group_review_limit" });
  });
  it("bounds total original text separately from quote count", async () => {
    const a = await entity(),
      b = await entity(),
      old = await memory.getMemory(owner, a.reference.objectId),
      deps = [ref(a.event)];
    for (let i = 0; i < 4; i++) {
      const text = `【合成原文${i}】`.padEnd(12000, "甲"),
        c = await memory.ingestCapture(owner, {
          scope: "work",
          streamId: randomUUID(),
          sequence: 0,
          text,
          speaker: "unknown",
          occurredAt: null,
          idempotencyKey: randomUUID(),
        });
      deps.push(
        ref(
          await memory.commitMemory(owner, {
            scope: "work",
            payload: {
              kind: "event",
              title: "合成长来源",
              text,
              attribution: "unknown",
              occurredAt: null,
            },
            sourceRefs: [{ captureId: c.entityId, revision: 1, quote: text }],
            derivedFrom: [],
            idempotencyKey: randomUUID(),
          }),
        ),
      );
    }
    const updated = await memory.commitMemory(owner, {
      scope: "work",
      objectId: old.id,
      baseRevision: 1,
      payload: old.payload,
      sourceRefs: [],
      derivedFrom: deps,
      idempotencyKey: randomUUID(),
    });
    await relate(ref(updated), b.reference);
    const group = (await memory.getIdentityView(owner, "work")).groups[0].ref,
      base = await groupInspection(group);
    await expect(
      memory.inspectGroupUse(owner, {
        ...base,
        context: readRef(await prepared("work", owner, 100000)),
      }),
    ).rejects.toMatchObject({ code: "group_review_limit" });
  });
  it("serves complete preview through the actual owner HTTP session with no-store and anonymous refusal", async () => {
    const f = await groupFixture(),
      request = await groupInspection(f.group),
      origin = "https://group-preview.example.test";
    vi.stubEnv("APP_URL", origin);
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const call = (session: string) =>
      handleApi(
        new Request(origin + "/api/v2/workspace/group-uses/inspect", {
          method: "POST",
          headers: {
            Cookie: session,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(request),
        }),
        "/v2/workspace/group-uses/inspect",
        db,
      );
    expect((await call("")).status).toBe(401);
    const r = await call(cookie);
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect((await r.json()).members).toHaveLength(2);
  });
  it("refuses more than32 independent quotes rather than truncating the complete preview", async () => {
    const a = await entity(),
      b = await entity(),
      old = await memory.getMemory(owner, a.reference.objectId),
      deps = [ref(a.event)];
    for (let i = 0; i < 30; i++) {
      const text = `【合成来源${i}】小林参加本次记录。`,
        c = await memory.ingestCapture(owner, {
          scope: "work",
          streamId: randomUUID(),
          sequence: 0,
          text,
          speaker: "unknown",
          occurredAt: null,
          idempotencyKey: randomUUID(),
        });
      const e = await memory.commitMemory(owner, {
        scope: "work",
        payload: {
          kind: "event",
          title: "独立合成来源",
          text,
          attribution: "unknown",
          occurredAt: null,
        },
        sourceRefs: [{ captureId: c.entityId, revision: 1, quote: text }],
        derivedFrom: [],
        idempotencyKey: randomUUID(),
      });
      deps.push(ref(e));
    }
    const updated = await memory.commitMemory(owner, {
      scope: "work",
      objectId: old.id,
      baseRevision: 1,
      payload: old.payload,
      sourceRefs: [],
      derivedFrom: deps,
      idempotencyKey: randomUUID(),
    });
    await relate(ref(updated), b.reference);
    const group = (await memory.getIdentityView(owner, "work")).groups[0].ref;
    await expect(
      memory.inspectGroupUse(owner, await groupInspection(group)),
    ).rejects.toMatchObject({ code: "group_review_limit" });
  });
});
