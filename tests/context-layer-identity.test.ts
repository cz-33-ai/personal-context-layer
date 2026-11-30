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
import { projectIdentity } from "../src/server/context-layer/identity";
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
): Promise<Extract<IdentityDecisionRequest, { action: "relate" }>> {
  return {
    action: "relate",
    scope,
    writeEpoch: 1,
    context: readRef(await prepared(scope)),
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
describe("scoped owner identity decisions, synthetic evidence only", () => {
  it("does not merge two same-name mentions or rewrite their source-local identity", async () => {
    const a = await entity(),
      b = await entity();
    expect(a.reference.objectId).not.toBe(b.reference.objectId);
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
    expect((await prepared()).identity).toBeUndefined();
  });
  it("records an explicit same-as group with exact member/decision versions and keeps all original objects", async () => {
    const a = await entity(),
      b = await entity();
    const original = await memory.getMemory(owner, a.item.entityId);
    const request = await input(a.reference, b.reference),
      r = await memory.recordIdentityDecision(owner, request),
      c = await prepared();
    expect(c.identity?.groups).toHaveLength(1);
    const group = c.identity!.groups[0];
    expect(group.ref.members).toEqual(
      [a.reference, b.reference].sort((x, y) =>
        x.objectId.localeCompare(y.objectId),
      ),
    );
    expect(group.ref.decisions).toEqual([r.result]);
    expect(group.ref).toMatchObject({
      type: "group_ref",
      scope: "work",
      policyVersion: "identity-scope-1",
    });
    expect((await memory.getMemory(owner, a.item.entityId)).payload).toEqual(
      original.payload,
    );
    expect(c.selectedRefs).toContainEqual(a.reference);
    expect(c.selectedRefs).toContainEqual(b.reference);
    expect(c.selectedRefs).toContainEqual(r.result);
    expect(
      await new ContextService(db).validate(owner, request.context),
    ).toEqual({ status: "stale" });
  });
  it("records different-from as an exclusion and prevents an immediate same-as rewrite", async () => {
    const a = await entity(),
      b = await entity();
    const r = await relate(a.reference, b.reference, "different_from");
    const view = await memory.getIdentityView(owner, "work");
    expect(view.groups).toEqual([]);
    expect(view.exclusions[0].decision).toEqual(r.result);
    await expect(relate(a.reference, b.reference)).rejects.toMatchObject({
      code: "identity_contradiction",
    });
  });
  it("checks all component paths when a new different-from contradicts an accepted triangle", async () => {
    const a = await entity(),
      b = await entity(),
      c = await entity();
    await relate(a.reference, b.reference);
    await relate(b.reference, c.reference);
    await relate(a.reference, c.reference);
    const before = await prepared();
    expect(before.identity?.groups[0].ref.members).toHaveLength(3);
    await relate(a.reference, c.reference, "different_from");
    const after = await prepared();
    expect(after.identity?.groups).toEqual([]);
    expect(after.identity?.conflicts[0].members).toHaveLength(3);
    expect(after.identity?.conflicts[0].decisions).toHaveLength(3);
    expect(after.unknowns.join("")).toContain("整个冲突组件");
    expect(
      await new ContextService(db).validate(owner, readRef(before)),
    ).toEqual({ status: "stale" });
    await expect(relate(b.reference, c.reference)).rejects.toMatchObject({
      code: "identity_duplicate",
    });
  });
  it("synchronously invalidates judgments tied to an old identity decision while preserving member-based independent evidence", async () => {
    const a = await entity(),
      b = await entity(),
      same = await relate(a.reference, b.reference);
    const claim = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "assertion",
        subject: "合成依赖判断",
        facet: "fact",
        value: "【合成】这份判断依赖当时的身份决定。",
        validFrom: null,
        validUntil: null,
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [same.result],
      idempotencyKey: randomUUID(),
    });
    await relate(a.reference, b.reference, "different_from");
    expect(
      (await memory.getMemory(owner, claim.entityId)).dependenciesValid,
    ).toBe(false);
    expect((await prepared()).selectedRefs).not.toContainEqual(ref(claim));
    expect(
      (await memory.getMemory(owner, a.item.entityId)).dependenciesValid,
    ).toBe(true);
  });
  it("rejects joining components through a transitive path around different-from", async () => {
    const a = await entity(),
      b = await entity(),
      c = await entity();
    await relate(a.reference, c.reference, "different_from");
    await relate(a.reference, b.reference);
    await expect(relate(b.reference, c.reference)).rejects.toMatchObject({
      code: "identity_contradiction",
    });
    expect(
      (await memory.getIdentityView(owner, "work")).groups[0].ref.members,
    ).toHaveLength(2);
  });
  it("withdraws only an exact edge and restores a safe partition without rolling back independent later facts", async () => {
    const a = await entity(),
      b = await entity(),
      c = await entity();
    await relate(a.reference, b.reference);
    const bc = await relate(b.reference, c.reference);
    await relate(a.reference, c.reference, "different_from");
    const fact = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "assertion",
        subject: "独立后续事项",
        facet: "fact",
        value: "【合成】后续独立表达仍有效。",
        validFrom: null,
        validUntil: null,
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [ref(a.event)],
      idempotencyKey: randomUUID(),
    });
    const retired = await revoke({ objectId: bc.result.objectId, revision: 2 });
    expect(retired.result).toEqual({
      objectId: bc.result.objectId,
      revision: 3,
    });
    const view = await memory.getIdentityView(owner, "work");
    expect(view.conflicts).toEqual([]);
    expect(view.groups[0].ref.members).toEqual(
      [a.reference, b.reference].sort((x, y) =>
        x.objectId.localeCompare(y.objectId),
      ),
    );
    expect(
      (await memory.getMemory(owner, fact.entityId)).dependenciesValid,
    ).toBe(true);
    expect(
      (await memory.getHistory(owner, bc.result.objectId)).map((r) =>
        r.payload.kind === "identity_decision" ? r.payload.status : null,
      ),
    ).toEqual(["active", "active", "revoked"]);
  });
  it("withdrawal of a conflicting exclusion never automatically revives the old group, but allows a fresh owner decision", async () => {
    const a = await entity(),
      b = await entity();
    await relate(a.reference, b.reference);
    const different = await relate(a.reference, b.reference, "different_from");
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
    await revoke(different.result);
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
    await relate(a.reference, b.reference);
    expect((await memory.getIdentityView(owner, "work")).groups).toHaveLength(
      1,
    );
  });
  it.each(["revise", "delete"] as const)(
    "%s of contrary evidence cannot resurrect a previously disputed same-as group",
    async (mode) => {
      const a = await entity(),
        b = await entity(),
        same = await relate(a.reference, b.reference),
        different = await relate(a.reference, b.reference, "different_from");
      const newer = await memory.getMemory(owner, same.result.objectId);
      expect(newer.revision).toBe(2);
      expect(newer.payload).toMatchObject({ contestedBy: [different.result] });
      const d = await memory.getMemory(owner, different.result.objectId);
      if (d.payload.kind !== "identity_decision") throw Error();
      const e = await memory.getMemory(owner, d.payload.decisionEvent.objectId),
        capture = await memory.getCapture(owner, e.sourceRefs[0].captureId);
      if (mode === "delete")
        await memory.deleteCapture(owner, capture.id, randomUUID());
      else
        await memory.ingestCapture(owner, {
          ...capture.data,
          captureId: capture.id,
          baseRevision: 1,
          text: "【合成修订】反证文字更正，尚未重新确认身份。",
          idempotencyKey: randomUUID(),
        });
      expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
      expect(
        (await memory.getMemory(owner, a.item.entityId)).dependenciesValid,
      ).toBe(true);
      expect(
        (await memory.getMemory(owner, b.item.entityId)).dependenciesValid,
      ).toBe(true);
    },
  );
  it("source correction invalidates a relation without changing original member identity", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference);
    const cap = await memory.getCapture(owner, a.capture.entityId);
    await memory.ingestCapture(owner, {
      ...cap.data,
      captureId: cap.id,
      baseRevision: cap.revision,
      text: "【合成修订】原提及失效。",
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, r.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
  });
  it("member revision changes invalidate exact membership instead of silently rebinding to the new name", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference);
    const original = await memory.getMemory(owner, a.item.entityId);
    if (original.payload.kind !== "entity") throw Error();
    await memory.commitMemory(owner, {
      objectId: original.id,
      baseRevision: original.revision,
      scope: "work",
      payload: { ...original.payload, label: "合成小林" },
      sourceRefs: [],
      derivedFrom: original.derivedFrom,
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, r.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect((await prepared()).identity?.groups).toEqual([]);
  });
  it("deleting the owner decision report removes the relation while preserving independently sourced members", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference);
    const d = await memory.getMemory(owner, r.result.objectId);
    if (d.payload.kind !== "identity_decision") throw Error();
    const event = await memory.getMemory(
      owner,
      d.payload.decisionEvent.objectId,
    );
    await memory.deleteCapture(
      owner,
      event.sourceRefs[0].captureId,
      randomUUID(),
    );
    await expect(
      memory.getMemory(owner, r.result.objectId),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(
      (await memory.getMemory(owner, a.item.entityId)).dependenciesValid,
    ).toBe(true);
    expect(
      (await memory.getMemory(owner, b.item.entityId)).dependenciesValid,
    ).toBe(true);
  });
  it("requires matching entity types and two distinct current members", async () => {
    const a = await entity(),
      b = await entity("合成项目", "work", "project");
    await expect(relate(a.reference, b.reference)).rejects.toMatchObject({
      code: "identity_type_conflict",
    });
    await expect(relate(a.reference, a.reference)).rejects.toMatchObject({
      code: "invalid_identity_members",
    });
  });
  it("does not use personal-scope relations or hidden members in a work-only view", async () => {
    const a = await entity(),
      b = await entity(),
      p = await entity("合成人物乙", "personal"),
      q = await entity("合成人物丙", "personal");
    const request = await input(
      p.reference,
      q.reference,
      "same_as",
      "personal",
    );
    await memory.recordIdentityDecision(owner, request);
    expect(
      (
        await memory.getIdentityView(
          { ...owner, scopes: ["work"], operations: ["read"] },
          "work",
        )
      ).groups,
    ).toEqual([]);
    await expect(relate(a.reference, p.reference)).rejects.toMatchObject({
      code: "identity_conflict",
    });
    expect(
      (await memory.getMemory(owner, b.item.entityId)).dependenciesValid,
    ).toBe(true);
  });
  it("rejects a foreign owner and private scope without returning identity data", async () => {
    const a = await entity(),
      b = await entity(),
      request = await input(a.reference, b.reference);
    await expect(
      memory.recordIdentityDecision(
        { ...owner, ownerId: randomUUID() },
        request,
      ),
    ).rejects.toThrow();
    await expect(
      memory.getIdentityView(
        { ...owner, scopes: ["work"], operations: ["read"] },
        "personal",
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("requires selected exact member versions and rejects an old Context or forged extra authority", async () => {
    const a = await entity(),
      b = await entity(),
      request = await input(a.reference, b.reference);
    await expect(
      memory.recordIdentityDecision(owner, {
        ...request,
        members: [{ ...a.reference, revision: 2 }, b.reference],
      } as unknown as IdentityDecisionRequest),
    ).rejects.toMatchObject({ code: "identity_conflict" });
    await expect(
      memory.recordIdentityDecision(owner, {
        ...request,
        authority: "confirmed",
      } as unknown as IdentityDecisionRequest),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await entity("合成后续");
    await expect(
      memory.recordIdentityDecision(owner, request),
    ).rejects.toMatchObject({ code: "identity_conflict" });
  });
  it("rejects stale epoch and maintenance without any partial writes", async () => {
    const a = await entity(),
      b = await entity(),
      request = await input(a.reference, b.reference),
      before = await counts();
    await expect(
      memory.recordIdentityDecision(owner, { ...request, writeEpoch: 2 }),
    ).rejects.toThrow();
    expect(await counts()).toEqual(before);
    await db.query(
      "UPDATE pcl_owner_routes SET mode='maintenance',write_epoch=2,maintenance_token=$2 WHERE owner_id=$1",
      [owner.ownerId, randomUUID()],
    );
    await expect(
      memory.recordIdentityDecision(owner, request),
    ).rejects.toThrow();
    expect(await counts()).toEqual(before);
  });
  it.each([
    { clientId: "synthetic-agent" },
    { grantId: "synthetic-grant" },
    { scopes: ["work"] },
    { operations: ["read"] },
  ])(
    "does not let an Agent or partial actor decide identity: %j",
    async (extra) => {
      const a = await entity(),
        b = await entity();
      await expect(
        memory.recordIdentityDecision(
          { ...owner, ...extra },
          await input(a.reference, b.reference),
        ),
      ).rejects.toMatchObject({ status: 403 });
    },
  );
  it("rejects identity payloads through generic Memory writes even from an owner", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference),
      saved = await memory.getMemory(owner, r.result.objectId);
    await expect(
      memory.commitMemory(owner, {
        scope: "work",
        payload: saved.payload,
        sourceRefs: [],
        derivedFrom: saved.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "identity_channel_required" });
  });
  it("replays only the receipt and rejects changed bodies, duplicate active relations and revoked-target retraction", async () => {
    const a = await entity(),
      b = await entity(),
      request = await input(a.reference, b.reference),
      r = await memory.recordIdentityDecision(owner, request),
      before = await counts();
    expect(await memory.recordIdentityDecision(owner, request)).toEqual({
      ...r,
      decision: { ...r.decision, duplicate: true },
    });
    expect(await counts()).toEqual(before);
    await expect(
      memory.recordIdentityDecision(owner, {
        ...request,
        statement: "【合成】改写说明",
      }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(relate(a.reference, b.reference)).rejects.toMatchObject({
      code: "identity_duplicate",
    });
    await revoke(r.result);
    await expect(
      revoke({ objectId: r.result.objectId, revision: 2 }),
    ).rejects.toMatchObject({ code: "identity_conflict" });
  });
  it("allows only one of two concurrent decisions from the same read", async () => {
    const a = await entity(),
      b = await entity(),
      request = await input(a.reference, b.reference);
    const all = await Promise.allSettled([
      memory.recordIdentityDecision(owner, request),
      memory.recordIdentityDecision(owner, {
        ...request,
        relation: "different_from",
        idempotencyKey: randomUUID(),
      }),
    ]);
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(all.filter((r) => r.status === "rejected")).toHaveLength(1);
  });
  it("rolls back the compound decision if the Context expires after the owner event", async () => {
    const a = await entity(),
      b = await entity(),
      request = await input(a.reference, b.reference),
      before = await counts();
    let now = new Date();
    const commit = MemoryService.prototype.commitMemory;
    vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
      async function (this: MemoryService, actor, input) {
        const r = await commit.call(this, actor, input);
        if (
          input.payload.kind === "event" &&
          input.payload.title === "本人核对身份"
        )
          now = new Date(Date.now() + 3600001);
        return r;
      },
    );
    await expect(
      memory.recordIdentityDecision(owner, request, { now: () => now }),
    ).rejects.toMatchObject({ code: "identity_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("does not enqueue controlled identity reports and marks every generated record as reported", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference);
    const d = await memory.getMemory(owner, r.result.objectId);
    if (d.payload.kind !== "identity_decision") throw Error();
    expect(d.payload).toMatchObject({
      epistemicKind: "reported",
      usePolicy: "current_scope_view_only",
    });
    const e = await memory.getMemory(owner, d.payload.decisionEvent.objectId),
      capture = await memory.getCapture(owner, e.sourceRefs[0].captureId);
    expect(capture.ownerDecision).toBe(true);
    expect(
      (
        await db.query("SELECT * FROM pcl_text_work WHERE capture_id=$1", [
          capture.id,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("never publishes an identity group without all required members and decisions in the budget", async () => {
    const a = await entity(),
      b = await entity();
    await relate(a.reference, b.reference);
    const pack = await new StateService(db).getContext(owner, {
      scope: "work",
      task: "身份检查",
      budget: 100,
    });
    expect(pack.coverage).toBe("insufficient_budget");
    expect(pack.identity).toBeUndefined();
    expect(pack.selectedRefs).toEqual([]);
    expect(pack.content).not.toContain("group_ref");
  });
  it("returns no certain group from an incomplete bounded identity query", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference);
    const records = await memory.listMemory(owner, "work"),
      d = await memory.getMemory(owner, r.result.objectId);
    const expanded = [
      ...records.filter((x) => x.id !== d.id),
      ...Array.from({ length: 129 }, (_, i) => ({
        ...d,
        id: `synthetic:limit:${i}`,
      })),
    ];
    const view = projectIdentity(expanded, "work");
    expect(view.complete).toBe(false);
    expect(view.groups).toEqual([]);
    expect(view.unknowns.join("")).toContain("截断");
  });
  it("continues current identity constraints through another read-only internal Agent", async () => {
    const a = await entity(),
      b = await entity();
    const reader = {
        ...owner,
        scopes: ["work"],
        operations: ["read"],
        clientId: "synthetic-identity-reader",
      },
      old = await prepared("work", reader);
    const r = await relate(a.reference, b.reference);
    expect(await new ContextService(db).validate(reader, readRef(old))).toEqual(
      { status: "stale" },
    );
    const next = await new ContextService(db).continue(reader, readRef(old));
    expect(next.status).toBe("prepared");
    if (next.status !== "prepared") throw Error();
    expect(next.context.identity?.groups[0].ref.decisions).toEqual([r.result]);
  });
  it("exports complete identity history and restores only an isolated copy", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference);
    await revoke(r.result);
    const p = new PortabilityService(db),
      bundle = await p.export(owner),
      parsed = parseBundle(bundle, limits);
    expect(parsed.manifest.schema_version).toBe(25);
    const run = await p.restore(owner, bundle);
    expect(run).toMatchObject({ status: "verified_isolated", active: false });
    const dataset = (
      await db.query("SELECT dataset_id FROM pcl_restore_runs WHERE id=$1", [
        run.runId,
      ])
    ).rows[0].dataset_id;
    const copies = (
      await db.query(
        "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 ORDER BY revision",
        [owner.ownerId, dataset, r.result.objectId],
      )
    ).rows;
    expect(
      copies.map(
        (r) => (r.snapshot as { payload: { status: string } }).payload.status,
      ),
    ).toEqual(["active", "revoked"]);
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
  });
  it("rejects identity smuggling in a historical schema and broken typed identity evidence despite recomputed checksums", async () => {
    const a = await entity(),
      b = await entity();
    await relate(a.reference, b.reference);
    const p = new PortabilityService(db),
      bundle = await p.export(owner);
    const old = edit(bundle, (m) => {
      if (m.format_version !== 2) throw Error();
      m.schema_version = 19;
      m.policies.projector = "stage-e2-2";
    });
    await expect(p.restore(owner, old)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
    const broken = edit(bundle, (_m, records) => {
      const row = records.find(
        (r) =>
          r.type === "pcl_object_versions" &&
          (r.data.snapshot as { payload: { kind: string } }).payload.kind ===
            "identity_decision",
      )!;
      const snapshot = row.data.snapshot as {
        payload: { decisionEvent: MemoryRef };
      };
      snapshot.payload.decisionEvent = a.reference;
      const current = records.find(
        (r) => r.type === "pcl_objects" && r.data.id === row.data.object_id,
      )!;
      current.data.payload = snapshot.payload;
    });
    await expect(p.restore(owner, broken)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
  it("uses the actual owner-session HTTP endpoint without accepting unauthenticated writes or completing any obligation", async () => {
    const a = await entity(),
      b = await entity(),
      request = await input(a.reference, b.reference);
    const origin = "https://identity.example.test";
    vi.stubEnv("APP_URL", origin);
    vi.stubEnv("OPENAI_API_KEY", "");
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const call = async (method: string, body?: unknown, session = cookie) =>
      handleApi(
        new Request(
          `${origin}/api/v2/workspace/identity${method === "GET" ? "?scope=work" : ""}`,
          {
            method,
            headers: {
              Cookie: session,
              Origin: origin,
              "Content-Type": "application/json",
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          },
        ),
        "/v2/workspace/identity",
        db,
      );
    expect((await call("POST", request, "")).status).toBe(401);
    const response = await call("POST", request);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const view = await (await call("GET")).json();
    expect(view.groups).toHaveLength(1);
    const r = await response.json();
    const withdraw = {
      action: "revoke",
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      decision: r.result,
      statement: "【合成HTTP】撤销身份决定。",
      idempotencyKey: randomUUID(),
    };
    expect((await call("POST", withdraw)).status).toBe(200);
    expect((await (await call("GET")).json()).groups).toEqual([]);
    expect(
      (await db.query("SELECT * FROM pcl_future_completions")).rows,
    ).toHaveLength(0);
  });
});

async function inspection(a: MemoryRef, b: MemoryRef) {
  const request = await input(a, b);
  return {
    scope: request.scope,
    writeEpoch: request.writeEpoch,
    context: request.context,
    action: "relate" as const,
    members: request.members,
  };
}
describe("owner current-version identity evidence previews", () => {
  it("returns separate exact member sources with the current read binding and no new model/queue/domain writes", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference),
      before = await counts();
    const preview = await memory.inspectIdentityDecision(owner, request);
    expect(preview).toMatchObject({
      policyVersion: "identity-owner-review-1",
      contextId: request.context.contextId,
      scope: "work",
      writeEpoch: 1,
      action: "relate",
    });
    expect(
      preview.members.map((m) => ({ objectId: m.id, revision: m.revision })),
    ).toEqual([a.reference, b.reference]);
    expect(preview.sources[0].quotes[0].captureId).toBe(a.capture.entityId);
    expect(preview.sources[1].quotes[0].captureId).toBe(b.capture.entityId);
    expect(await counts()).toEqual(before);
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
  });
  it("previews only the selected current active decision with original members and owner report", async () => {
    const a = await entity(),
      b = await entity(),
      r = await relate(a.reference, b.reference),
      c = await prepared();
    const preview = await memory.inspectIdentityDecision(owner, {
      action: "revoke",
      scope: "work",
      writeEpoch: 1,
      context: readRef(c),
      decision: r.result,
    });
    expect(preview.decision?.id).toBe(r.result.objectId);
    expect(preview.members.map((m) => m.id)).toEqual([
      a.item.entityId,
      b.item.entityId,
    ]);
    expect(preview.sources[2].quotes.map((q) => q.quote).join("")).toContain(
      "本人核对身份",
    );
    await revoke(r.result);
    await expect(
      memory.inspectIdentityDecision(owner, {
        action: "revoke",
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        decision: { objectId: r.result.objectId, revision: 2 },
      }),
    ).rejects.toMatchObject({ code: "identity_review_conflict" });
  });
  it("rejects Agent, grant, read-only and limited scope previews before exposing body text", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference),
      before = await counts();
    for (const extra of [
      { clientId: "synthetic-agent" },
      { grantId: "synthetic-grant" },
      { operations: ["read"] },
      { scopes: ["work"] },
    ])
      await expect(
        memory.inspectIdentityDecision({ ...owner, ...extra }, request),
      ).rejects.toMatchObject({ status: 403 });
    expect(await counts()).toEqual(before);
  });
  it("rejects wrong epoch and expired reads without returning source text", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference);
    await expect(
      memory.inspectIdentityDecision(owner, { ...request, writeEpoch: 2 }),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    await expect(
      memory.inspectIdentityDecision(owner, request, {
        now: () => new Date(Date.now() + 3600001),
      }),
    ).rejects.toMatchObject({ code: "identity_review_conflict" });
  });
  it("rejects unselected exact versions, another scope and same-member selections", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference);
    await expect(
      memory.inspectIdentityDecision(owner, {
        ...request,
        members: [{ ...a.reference, revision: 2 }, b.reference],
      }),
    ).rejects.toMatchObject({ code: "identity_review_conflict" });
    await expect(
      memory.inspectIdentityDecision(owner, { ...request, scope: "personal" }),
    ).rejects.toThrow();
    await expect(
      memory.inspectIdentityDecision(owner, {
        ...request,
        members: [a.reference, a.reference],
      }),
    ).rejects.toMatchObject({ code: "invalid_identity_members" });
  });
  it("does not return stale evidence after a source revision", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference),
      capture = await memory.getCapture(owner, a.capture.entityId);
    await memory.ingestCapture(owner, {
      ...capture.data,
      captureId: capture.id,
      baseRevision: 1,
      text: "【合成新版】旧人物提及已退出。",
      idempotencyKey: randomUUID(),
    });
    await expect(
      memory.inspectIdentityDecision(owner, request),
    ).rejects.toMatchObject({ code: "identity_review_conflict" });
  });
  it("rejects preview requests that smuggle authority or mutation fields", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference);
    for (const extra of [
      { authority: "confirmed" },
      { statement: "不准跳过预览合同" },
      { datasetId: "fake" },
    ])
      await expect(
        memory.inspectIdentityDecision(owner, {
          ...request,
          ...extra,
        } as never),
      ).rejects.toMatchObject({ code: "invalid_input" });
  });
  async function withEvents(n: number, quoteLength = 40) {
    const refs: MemoryRef[] = [];
    for (let i = 0; i < n; i++) {
      const text = `【合成来源 ${i}】` + "界".repeat(quoteLength);
      const c = await memory.ingestCapture(owner, {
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
          title: "合成有界原文",
          text,
          occurredAt: null,
          attribution: "unknown",
        },
        sourceRefs: [{ captureId: c.entityId, revision: 1, quote: text }],
        derivedFrom: [],
        idempotencyKey: randomUUID(),
      });
      refs.push(ref(e));
    }
    const a = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "entity",
        entityType: "person",
        label: "合成多依据对象",
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: refs,
      idempotencyKey: randomUUID(),
    });
    return ref(a);
  }
  it("refuses more than sixteen source quotes rather than treating truncated evidence as complete", async () => {
    const a = await withEvents(17),
      b = await entity(),
      c = await prepared("work", owner, 100000);
    await expect(
      memory.inspectIdentityDecision(owner, {
        action: "relate",
        scope: "work",
        writeEpoch: 1,
        context: readRef(c),
        members: [a, b.reference],
      }),
    ).rejects.toMatchObject({ code: "identity_review_limit" });
  });
  it("bounds total quote text independently of quote count", async () => {
    const a = await withEvents(3, 11000),
      b = await entity(),
      c = await prepared("work", owner, 100000);
    await expect(
      memory.inspectIdentityDecision(owner, {
        action: "relate",
        scope: "work",
        writeEpoch: 1,
        context: readRef(c),
        members: [a, b.reference],
      }),
    ).rejects.toMatchObject({ code: "identity_review_limit" });
  });
  it("bounds dependency traversal even when many records share one source", async () => {
    const base = await entity();
    const leaves: MemoryRef[] = [];
    for (let branch = 0; branch < 3; branch++) {
      let chain = base.reference;
      for (let i = 0; i < 22; i++) {
        const row = await memory.commitMemory(owner, {
          scope: "work",
          payload: {
            kind: "assertion",
            subject: `合成有界链${branch}`,
            facet: "fact",
            value: "仅为有界遍历检查",
            validFrom: null,
            validUntil: null,
            epistemicKind: "reported",
            confidence,
          },
          sourceRefs: [],
          derivedFrom: [chain],
          idempotencyKey: randomUUID(),
        });
        chain = ref(row);
      }
      leaves.push(chain);
    }
    const a = await memory.commitMemory(owner, {
        scope: "work",
        payload: {
          kind: "entity",
          entityType: "person",
          label: "合成末端对象",
          epistemicKind: "reported",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: leaves,
        idempotencyKey: randomUUID(),
      }),
      b = await entity(),
      c = await prepared("work", owner, 100000);
    await expect(
      memory.inspectIdentityDecision(owner, {
        action: "relate",
        scope: "work",
        writeEpoch: 1,
        context: readRef(c),
        members: [ref(a), b.reference],
      }),
    ).rejects.toMatchObject({ code: "identity_review_limit" });
  });
  it("rejects expiry during evidence collection rather than delivering a late preview", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference),
      before = await counts();
    let now = new Date();
    const get = MemoryService.prototype.getCapture;
    vi.spyOn(MemoryService.prototype, "getCapture").mockImplementation(
      async function (this: MemoryService, actor, id) {
        const r = await get.call(this, actor, id);
        now = new Date(Date.now() + 3600001);
        return r;
      },
    );
    await expect(
      memory.inspectIdentityDecision(owner, request, { now: () => now }),
    ).rejects.toMatchObject({ code: "identity_review_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("serves the bounded preview through an actual owner session, with no-store and unauthenticated refusal", async () => {
    const a = await entity(),
      b = await entity(),
      request = await inspection(a.reference, b.reference),
      origin = "https://identity-ui.example.test";
    vi.stubEnv("APP_URL", origin);
    vi.stubEnv("OPENAI_API_KEY", "");
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const call = async (session: string) =>
      handleApi(
        new Request(`${origin}/api/v2/workspace/identity/inspect`, {
          method: "POST",
          headers: {
            Cookie: session,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(request),
        }),
        "/v2/workspace/identity/inspect",
        db,
      );
    expect((await call("")).status).toBe(401);
    const response = await call(cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const preview = await response.json();
    expect(preview.members.map((m: { id: string }) => m.id)).toEqual([
      a.item.entityId,
      b.item.entityId,
    ]);
    expect(preview.sources).toHaveLength(2);
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
});
