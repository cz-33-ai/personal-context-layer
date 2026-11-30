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
import { exactQuote } from "../src/server/context-layer/mentions";
import {
  descriptorsForManifest,
  parseBundle,
  splitRecords,
  encode,
  sha,
  type Manifest,
  type PortableRecord,
} from "../src/server/context-layer/portable-format";
import type { Actor } from "../src/shared/types";
import type {
  ExactMention,
  MentionBindingRequest,
} from "../src/shared/mentions";
import type {
  CommitReceipt,
  MemoryRef,
  PublishedContext,
  MemoryRecord,
} from "../src/shared/context-layer";
import type { PortableBundle } from "../src/shared/portability";
let db: Database, owner: Actor, memory: MemoryService;
const confidence = {
  band: "medium" as const,
  reasons: ["合成提及检查，非真实资料"],
};
const text = "【合成】😀 小林说准备方案；另一个小林说校对。";
const ref = (r: CommitReceipt): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
const readRef = (r: PublishedContext) => ({
  contextId: r.contextId,
  freshnessToken: r.freshnessToken,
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
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic mention')",
    [id, `${id}@example.test`],
  );
  await db.query(
    "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES($1,'pcl')",
    [id],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["manage", "read"] };
  memory = new MemoryService(db);
});
async function fixture() {
  const capture = await memory.ingestCapture(owner, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text,
    speaker: "unknown",
    occurredAt: null,
    idempotencyKey: randomUUID(),
  });
  const event = await memory.commitMemory(owner, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成重复名字",
      text,
      occurredAt: null,
      attribution: "unknown",
    },
    sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  const entities = await Promise.all(
    [0, 1].map(async () =>
      ref(
        await memory.commitMemory(owner, {
          scope: "work",
          payload: {
            kind: "entity",
            entityType: "person",
            label: "小林",
            identityStatus: "source_local",
            mention: {
              captureId: capture.entityId,
              revision: 1,
              quote: "小林",
            },
            epistemicKind: "inferred",
            confidence,
          },
          sourceRefs: [],
          derivedFrom: [ref(event)],
          idempotencyKey: randomUUID(),
        }),
      ),
    ),
  );
  const makeMention = (start: number): ExactMention => ({
    captureId: capture.entityId,
    revision: 1,
    quote: "小林",
    textRange: { unit: "utf16", start, end: start + 2 },
  });
  return {
    capture,
    event,
    a: { ...entities[0], type: "member_ref" as const },
    b: { ...entities[1], type: "member_ref" as const },
    first: makeMention(text.indexOf("小林")),
    second: makeMention(text.lastIndexOf("小林")),
  };
}
async function prepared(actor = owner, budget = 40000) {
  const r = await new ContextService(db).prepare(actor, {
    scope: "work",
    task: "合成精确指代核对",
    budget,
  });
  if (r.status !== "prepared") throw Error();
  return r.context;
}
async function bindRequest(
  f: Awaited<ReturnType<typeof fixture>>,
  mention = f.second,
): Promise<MentionBindingRequest> {
  return {
    action: "bind",
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    mention,
    entityType: "person",
    target: f.a,
    statement: "【合成本人报告】这一处明确指向选定原成员。",
    idempotencyKey: randomUUID(),
  };
}
async function correct(
  binding: MemoryRef,
  target: Awaited<ReturnType<typeof fixture>>["b"],
) {
  return memory.recordMentionBinding(owner, {
    action: "correct",
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    binding,
    target,
    statement: "【合成】纠正这一处对象。",
    idempotencyKey: randomUUID(),
  });
}
async function revoke(binding: MemoryRef) {
  return memory.recordMentionBinding(owner, {
    action: "revoke",
    scope: "work",
    writeEpoch: 1,
    context: readRef(await prepared()),
    binding,
    statement: "【合成】撤销这一处。",
    idempotencyKey: randomUUID(),
  });
}
async function counts() {
  return (
    await db.query(
      "SELECT (SELECT count(*) FROM pcl_captures) AS captures,(SELECT count(*) FROM pcl_objects) AS objects,(SELECT count(*) FROM pcl_commits) AS commits,(SELECT count(*) FROM pcl_text_work) AS work,(SELECT count(*) FROM pcl_text_invocations) AS calls",
    )
  ).rows[0];
}
function edit(
  bundle: PortableBundle,
  change: (m: Manifest, rs: PortableRecord[]) => void,
) {
  const p = parseBundle(bundle, limits),
    m = structuredClone(p.manifest),
    rs = structuredClone(p.records);
  change(m, rs);
  m.counts = Object.fromEntries(
    descriptorsForManifest(m).map(([type]) => [
      type,
      rs.filter((r) => r.type === type).length,
    ]),
  );
  const files = splitRecords(rs);
  m.files = files.map((f) => ({
    path: f.path,
    bytes: f.bytes.length,
    sha256: sha(f.bytes),
    records: (new TextDecoder().decode(f.bytes).match(/\n/g) ?? []).length,
  }));
  return { files: [{ path: "manifest.json", bytes: encode(m) }, ...files] };
}
describe("exact owner-reported refers_to, synthetic only", () => {
  it("binds the second occurrence without upgrading an unlocated first-match candidate", async () => {
    const f = await fixture(),
      request = await bindRequest(f),
      before = await counts(),
      r = await memory.recordMentionBinding(owner, request);
    const d = await memory.getMemory(owner, r.result.objectId);
    expect(d.payload).toMatchObject({
      kind: "mention_binding",
      mention: f.second,
      target: f.a,
      status: "active",
      usePolicy: "exact_mention_only",
    });
    const a = await memory.getMemory(owner, f.a.objectId);
    expect(a.payload).toMatchObject({
      identityStatus: "source_local",
      mention: { quote: "小林" },
    });
    expect(
      a.payload.kind === "entity" && a.payload.mention?.textRange,
    ).toBeUndefined();
    expect(a.revision).toBe(1);
    if (d.payload.kind !== "mention_binding") throw Error();
    const e = await memory.getMemory(owner, d.payload.sourceEvent.objectId);
    expect(e.sourceRefs).toEqual([f.second]);
    expect(e.payload).toMatchObject({ attribution: "unknown" });
    const report = await memory.getMemory(
        owner,
        d.payload.decisionEvent.objectId,
      ),
      c = await memory.getCapture(owner, report.sourceRefs[0].captureId);
    expect(c.ownerDecision).toBe(true);
    expect(c.data.text).not.toContain(f.second.quote);
    expect(c.data.text).not.toContain(f.capture.entityId);
    const after = await counts();
    expect(after.work).toBe(before.work);
    expect(after.calls).toBe(before.calls);
    expect((await memory.getIdentityView(owner, "work")).groups).toEqual([]);
    expect(await memory.recordMentionBinding(owner, request)).toEqual({
      ...r,
      decision: { ...r.decision, duplicate: true },
    });
    expect(await counts()).toEqual(after);
  });
  it("corrects only one position, invalidates its dependent judgments and old context, and preserves independent evidence", async () => {
    const f = await fixture(),
      first = await memory.recordMentionBinding(
        owner,
        await bindRequest(f, f.first),
      ),
      second = await memory.recordMentionBinding(owner, await bindRequest(f));
    const dependent = await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "assertion",
        subject: "合成指代判断",
        facet: "fact",
        value: "依赖这一处旧指代",
        validFrom: null,
        validUntil: null,
        epistemicKind: "inferred",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [second.result],
      idempotencyKey: randomUUID(),
    });
    const old = await prepared(),
      r = await correct(second.result, f.b);
    expect(r.result).toEqual({ objectId: second.result.objectId, revision: 2 });
    expect(
      (await memory.getMemory(owner, dependent.entityId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await memory.getMemory(owner, first.result.objectId)).dependenciesValid,
    ).toBe(true);
    expect((await memory.getMemory(owner, f.a.objectId)).revision).toBe(1);
    expect((await memory.getMemory(owner, f.b.objectId)).revision).toBe(1);
    expect(
      (await new ContextService(db).validate(owner, readRef(old))).status,
    ).toBe("stale");
    const history = await memory.getHistory(owner, r.result.objectId);
    expect(
      history.map(
        (x) =>
          x.payload.kind === "mention_binding" && x.payload.target.objectId,
      ),
    ).toEqual([f.a.objectId, f.b.objectId]);
    const current = await memory.getMemory(owner, r.result.objectId);
    expect(current.derivedFrom).not.toContainEqual({
      objectId: f.a.objectId,
      revision: 1,
    });
    const agent: Actor = {
      ownerId: owner.ownerId,
      scopes: ["work"],
      operations: ["read"],
    };
    const next = await new ContextService(db).continue(agent, readRef(old));
    expect(next.status).toBe("prepared");
    if (next.status !== "prepared") throw Error();
    expect(next.context.selectedRefs).toContainEqual(r.result);
    expect(next.context.selectedRefs).not.toContainEqual(second.result);
  });
  it("withdraws a binding without reviving its old target, then requires a fresh report to bind again", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f)),
      c = await correct(r.result, f.b),
      old = await prepared();
    const gone = await revoke(c.result);
    const d = await memory.getMemory(owner, gone.result.objectId);
    expect(d.payload).toMatchObject({ status: "revoked", target: f.b });
    expect(
      (await new ContextService(db).validate(owner, readRef(old))).status,
    ).toBe("stale");
    await expect(correct(gone.result, f.a)).rejects.toMatchObject({
      code: "mention_conflict",
    });
    const fresh = await memory.recordMentionBinding(
      owner,
      await bindRequest(f),
    );
    expect(fresh.result.objectId).not.toBe(r.result.objectId);
  });
  it("rejects a duplicate current location but permits another explicit location", async () => {
    const f = await fixture();
    await memory.recordMentionBinding(owner, await bindRequest(f));
    await expect(
      memory.recordMentionBinding(owner, await bindRequest(f)),
    ).rejects.toMatchObject({ code: "mention_duplicate" });
    await expect(
      memory.recordMentionBinding(owner, await bindRequest(f, f.first)),
    ).resolves.toMatchObject({ evidenceKind: "user_report" });
  });
  it.each([
    "range",
    "quote",
    "revision",
    "scope",
    "target",
    "type",
    "epoch",
    "context",
    "extra",
    "unit",
  ])("rejects %s mismatch without domain writes", async (kind) => {
    const f = await fixture(),
      req = await bindRequest(f);
    if (req.action !== "bind") throw Error();
    const r = structuredClone(req) as typeof req & { authority?: string };
    if (kind === "range") r.mention.textRange.start++;
    if (kind === "quote") r.mention.quote = "另一个小林";
    if (kind === "revision") r.mention.revision++;
    if (kind === "scope") r.scope = "other";
    if (kind === "target") r.target.revision++;
    if (kind === "type") r.entityType = "project";
    if (kind === "epoch") r.writeEpoch++;
    if (kind === "context") r.context.freshnessToken = "x".repeat(43);
    if (kind === "extra") r.authority = "owner";
    if (kind === "unit")
      (r.mention.textRange as { unit: string }).unit = "bytes";
    const before = await counts();
    await expect(memory.recordMentionBinding(owner, r)).rejects.toBeTruthy();
    expect(await counts()).toEqual(before);
  });
  it.each(["read", "limited", "client", "grant", "other_owner"])(
    "rejects %s channel",
    async (kind) => {
      const f = await fixture(),
        req = await bindRequest(f),
        actor = { ...owner };
      if (kind === "read") actor.operations = ["read"];
      if (kind === "limited") actor.scopes = ["work"];
      if (kind === "client") actor.clientId = randomUUID();
      if (kind === "grant") actor.grantId = randomUUID();
      if (kind === "other_owner") actor.ownerId = randomUUID();
      const before = await counts();
      await expect(
        memory.recordMentionBinding(actor, req),
      ).rejects.toBeTruthy();
      expect(await counts()).toEqual(before);
    },
  );
  it("rejects no-op correction and changed idempotency request without extending authority", async () => {
    const f = await fixture(),
      req = await bindRequest(f),
      r = await memory.recordMentionBinding(owner, req),
      before = await counts();
    await expect(correct(r.result, f.a)).rejects.toMatchObject({
      code: "mention_unchanged",
    });
    if (req.action !== "bind") throw Error();
    await expect(
      memory.recordMentionBinding(owner, { ...req, target: f.b }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(await counts()).toEqual(before);
  });
  it.each(["wrong_slice", "beyond_source", "split_surrogate"])(
    "rejects a %s positioned source Event before any Memory write",
    async (kind) => {
      const f = await fixture(),
        mention = structuredClone(f.second);
      if (kind === "wrong_slice") mention.textRange.start++;
      if (kind === "beyond_source") mention.textRange.end = 64000;
      if (kind === "split_surrogate") {
        mention.textRange.start = text.indexOf("😀") + 1;
        mention.textRange.end = mention.textRange.start + 1;
        mention.quote = "\uDE00";
      }
      const before = await counts();
      await expect(
        memory.commitMemory(owner, {
          scope: "work",
          payload: {
            kind: "event",
            title: "合成错误位置",
            text: mention.quote,
            occurredAt: null,
            attribution: "unknown",
          },
          sourceRefs: [mention],
          derivedFrom: [],
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: "quote_mismatch" });
      expect(await counts()).toEqual(before);
    },
  );
  it("rejects generic Memory forgery of this protected owner channel", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f)),
      d = await memory.getMemory(owner, r.result.objectId);
    await expect(
      memory.commitMemory(owner, {
        scope: "work",
        payload: d.payload,
        sourceRefs: [],
        derivedFrom: d.derivedFrom,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "mention_channel_required" });
  });
  it("invalidates bindings synchronously after source revision without moving them to a matching new quote", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f)),
      old = await prepared();
    await memory.ingestCapture(owner, {
      captureId: f.capture.entityId,
      baseRevision: 1,
      scope: "work",
      streamId: (await memory.getCapture(owner, f.capture.entityId)).data
        .streamId,
      sequence: 0,
      text: text + "【修订】",
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    expect(
      (await memory.getMemory(owner, r.result.objectId)).dependenciesValid,
    ).toBe(false);
    expect(
      (await new ContextService(db).validate(owner, readRef(old))).status,
    ).toBe("stale");
    expect((await prepared()).selectedRefs).not.toContainEqual(r.result);
  });
  it("deletes the selected source and binding echoes from the full package", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f));
    await memory.deleteCapture(owner, f.capture.entityId, randomUUID());
    await expect(
      memory.getMemory(owner, r.result.objectId),
    ).rejects.toBeTruthy();
    const p = new PortabilityService(db),
      bundle = await p.export(owner);
    expect(
      new TextDecoder().decode(
        bundle.files.find((x) => x.path.startsWith("records/memory"))?.bytes,
      ),
    ).not.toContain(r.result.objectId);
    expect(await p.restore(owner, bundle)).toMatchObject({
      active: false,
      status: "verified_isolated",
    });
  });
  it("retains required precise binding and target/source/report closure, or returns no usable binding when budget is insufficient", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f)),
      d = await memory.getMemory(owner, r.result.objectId),
      large = await prepared();
    for (const dep of d.derivedFrom)
      expect(large.selectedRefs).toContainEqual({
        objectId: dep.objectId,
        revision: dep.revision,
      });
    const small = await new StateService(db).getContext(owner, {
      scope: "work",
      task: "指代检查",
      budget: 10,
    });
    expect(small.coverage).toBe("insufficient_budget");
    expect(small.selectedRefs).toEqual([]);
    expect(small.content).not.toContain("exact_mention_only");
  });
  it("rolls back all reports and journals if expiry occurs during saving", async () => {
    const f = await fixture(),
      req = await bindRequest(f),
      before = await counts();
    let now = new Date();
    const commit = MemoryService.prototype.commitMemory;
    vi.spyOn(MemoryService.prototype, "commitMemory").mockImplementation(
      async function (this: MemoryService, actor, input) {
        const r = await commit.call(this, actor, input);
        if (
          input.payload.kind === "event" &&
          input.payload.title === "本人核对原文指代"
        )
          now = new Date(Date.now() + 3600001);
        return r;
      },
    );
    await expect(
      memory.recordMentionBinding(owner, req, { now: () => now }),
    ).rejects.toMatchObject({ code: "mention_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("serializes competing different targets for the same location", async () => {
    const f = await fixture(),
      a = await bindRequest(f),
      b = { ...a, target: f.b, idempotencyKey: randomUUID() },
      results = await Promise.allSettled([
        memory.recordMentionBinding(owner, a),
        memory.recordMentionBinding(owner, b),
      ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      (await memory.listMemory(owner, "work")).filter(
        (r) => r.payload.kind === "mention_binding",
      ),
    ).toHaveLength(1);
  });
  it("rejects incomplete bounded active binding counts before choosing a duplicate", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f));
    const d = await memory.getMemory(owner, r.result.objectId);
    await db.query(
      `INSERT INTO pcl_objects(dataset_id,owner_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence) SELECT 'default',$1,'synthetic:mention-limit:'||n,'work',1,$2::jsonb,'[]'::jsonb,$3::jsonb,1 FROM generate_series(1,128) AS n`,
      [owner.ownerId, JSON.stringify(d.payload), JSON.stringify([])],
    );
    await expect(
      memory.recordMentionBinding(owner, {
        ...(await bindRequest(f, f.first)),
        context: readRef(await prepared(owner, 100000)),
      }),
    ).rejects.toMatchObject({ code: "mention_limit" });
  });
  it("restores exact located source and corrected/revoked history only into an inactive dataset", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f)),
      c = await correct(r.result, f.b);
    await revoke(c.result);
    const p = new PortabilityService(db),
      bundle = await p.export(owner),
      parsed = parseBundle(bundle, limits);
    expect(parsed.manifest.schema_version).toBe(25);
    const run = await p.restore(owner, bundle);
    expect(run).toMatchObject({ active: false, status: "verified_isolated" });
    const dataset = (
      await db.query("SELECT dataset_id FROM pcl_restore_runs WHERE id=$1", [
        run.runId,
      ])
    ).rows[0].dataset_id;
    const copies = (
      await db.query<{ snapshot: MemoryRecord }>(
        "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 ORDER BY revision",
        [owner.ownerId, dataset, r.result.objectId],
      )
    ).rows;
    expect(
      copies.map(
        (x) =>
          x.snapshot.payload.kind === "mention_binding" &&
          x.snapshot.payload.target.objectId,
      ),
    ).toEqual([f.a.objectId, f.b.objectId, f.b.objectId]);
    for (const x of copies) {
      if (x.snapshot.payload.kind !== "mention_binding") throw Error();
      expect(x.snapshot.payload.mention).toEqual(f.second);
    }
  });
  it.each([
    "downgrade",
    "locator",
    "target_type",
    "source_event",
    "history_position",
  ])("rejects recomputed package %s forgery", async (kind) => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f));
    await correct(r.result, f.b);
    const p = new PortabilityService(db),
      bundle = await p.export(owner),
      changed = edit(bundle, (m, rs) => {
        if (kind === "downgrade") {
          if (m.format_version !== 2) throw Error();
          m.schema_version = 20;
          m.policies.projector = "stage-e2-3";
          return;
        }
        const versions = rs.filter(
            (x) =>
              x.type === "pcl_object_versions" &&
              x.data.object_id === r.result.objectId,
          ),
          latest = versions.find((x) => x.data.revision === 2)!;
        const snapshot = latest.data.snapshot as MemoryRecord;
        if (snapshot.payload.kind !== "mention_binding") throw Error();
        if (kind === "locator") snapshot.payload.mention.textRange.start++;
        if (kind === "target_type") snapshot.payload.entityType = "project";
        if (kind === "source_event")
          snapshot.payload.sourceEvent = snapshot.payload.decisionEvent;
        if (kind === "history_position") {
          const old = versions.find((x) => x.data.revision === 1)!.data
            .snapshot as MemoryRecord;
          if (old.payload.kind !== "mention_binding") throw Error();
          old.payload.mention = f.first;
          return;
        }
        rs.find(
          (x) => x.type === "pcl_objects" && x.data.id === r.result.objectId,
        )!.data.payload = snapshot.payload;
      });
    await expect(p.restore(owner, changed)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
  it.each([13, 17, 18, 19, 20])(
    "accepts historical schema %s without pretending old quote evidence has an exact position",
    async (schema) => {
      await fixture();
      const p = new PortabilityService(db),
        bundle = await p.export(owner),
        changed = edit(bundle, (m, rs) => {
          m.originInstance = randomUUID();
          if (schema < 19) {
            for (let i = rs.length - 1; i >= 0; i--)
              if (
                ["pcl_text_work", "pcl_text_invocations"].includes(rs[i].type)
              )
                rs.splice(i, 1);
            for (const key of ["pcl_text_work", "pcl_text_invocations"])
              delete m.counts[key];
          }
          if (schema === 13) {
            Object.assign(m, {
              format_version: 1,
              schema_version: 13,
              exporter: "pcl-bounded-export-1",
            });
            delete (m as unknown as Record<string, unknown>).legacyLifecycle;
          } else (m as { schema_version: number }).schema_version = schema;
          m.policies.projector = schema === 20 ? "stage-e2-3" : "stage-e2-2";
        });
      expect(await p.restore(owner, changed)).toMatchObject({
        status: "lifecycle_pending",
        active: false,
      });
    },
  );
  it("uses the authenticated HTTP owner endpoint and never accepts unauthenticated requests", async () => {
    const f = await fixture(),
      req = await bindRequest(f),
      origin = "https://mentions.example.test";
    vi.stubEnv("APP_URL", origin);
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
      ";",
    )[0];
    const call = (session: string) =>
      handleApi(
        new Request(`${origin}/api/v2/workspace/mentions`, {
          method: "POST",
          headers: {
            Cookie: session,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(req),
        }),
        "/v2/workspace/mentions",
        db,
      );
    expect((await call("")).status).toBe(401);
    const res = await call(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      evidenceKind: "user_report",
      independentVerification: false,
    });
  });
});
describe("original UTF-16 positions", () => {
  it("preserves a second quote and rejects normalized coordinates and split surrogate pairs", () => {
    const q = (start: number, end: number, quote: string): ExactMention => ({
      captureId: "synthetic",
      revision: 1,
      quote,
      textRange: { unit: "utf16", start, end },
    });
    expect(exactQuote("😀甲甲", q(3, 4, "甲"))).toBe(true);
    expect(exactQuote("😀甲甲", q(1, 2, "\uDE00"))).toBe(false);
    expect(exactQuote("😀甲甲", q(0, 1, "\uD83D"))).toBe(false);
    expect(exactQuote(" a\r\na", q(3, 4, "a"))).toBe(false);
    expect(exactQuote(" a\r\na", q(4, 5, "a"))).toBe(true);
  });
});

async function inspectionRequest(f: Awaited<ReturnType<typeof fixture>>) {
  const request = await bindRequest(f);
  const {
    statement: _statement,
    idempotencyKey: _key,
    ...inspection
  } = request;
  void _statement;
  void _key;
  return inspection;
}
describe("current owner mention inspection", () => {
  it("shows the exact second position and target source without creating reports or model work", async () => {
    const f = await fixture(),
      request = await inspectionRequest(f),
      before = await counts(),
      p = await memory.inspectMentionBinding(owner, request);
    expect(p).toMatchObject({
      policyVersion: "mention-owner-review-1",
      action: "bind",
      mention: f.second,
      target: { id: f.a.objectId, revision: 1 },
    });
    expect(
      p.source.text.slice(
        p.mention.textRange.start - p.source.start,
        p.mention.textRange.end - p.source.start,
      ),
    ).toBe("小林");
    expect(p.targetSources[0].quote).toBe(text);
    expect(await counts()).toEqual(before);
  });
  it("previews a specific correction and withdrawal without changing the old binding", async () => {
    const f = await fixture(),
      r = await memory.recordMentionBinding(owner, await bindRequest(f));
    const base = {
      scope: "work",
      writeEpoch: 1,
      context: readRef(await prepared()),
      binding: r.result,
    };
    const before = await counts(),
      c = await memory.inspectMentionBinding(owner, {
        ...base,
        action: "correct",
        target: f.b,
      });
    expect(c).toMatchObject({
      mention: f.second,
      binding: { id: r.result.objectId, revision: 1 },
      priorTarget: { id: f.a.objectId },
      target: { id: f.b.objectId },
    });
    const revoke = await memory.inspectMentionBinding(owner, {
      ...base,
      action: "revoke",
    });
    expect(revoke.target.id).toBe(f.a.objectId);
    expect(await counts()).toEqual(before);
  });
  it.each([
    "range",
    "source_version",
    "target_version",
    "scope",
    "epoch",
    "unknown_field",
    "read_token",
  ])("rejects %s without returning a preview", async (kind) => {
    const f = await fixture(),
      request = await inspectionRequest(f);
    if (request.action !== "bind") throw Error();
    const q = structuredClone(request);
    if (kind === "range") q.mention.textRange.start++;
    if (kind === "source_version") q.mention.revision++;
    if (kind === "target_version") q.target.revision++;
    if (kind === "scope") q.scope = "other";
    if (kind === "epoch") q.writeEpoch++;
    if (kind === "unknown_field")
      Object.assign(q, { statement: "cannot submit through preview" });
    if (kind === "read_token") q.context.freshnessToken = "x".repeat(43);
    const before = await counts();
    await expect(memory.inspectMentionBinding(owner, q)).rejects.toBeTruthy();
    expect(await counts()).toEqual(before);
  });
  it.each(["client", "grant", "limited", "read"])(
    "denies %s owner inspection",
    async (kind) => {
      const f = await fixture(),
        request = await inspectionRequest(f),
        actor = { ...owner };
      if (kind === "client") actor.clientId = randomUUID();
      if (kind === "grant") actor.grantId = randomUUID();
      if (kind === "limited") actor.scopes = ["work"];
      if (kind === "read") actor.operations = ["read"];
      await expect(
        memory.inspectMentionBinding(actor, request),
      ).rejects.toBeTruthy();
    },
  );
  it("withholds a preview if expiry occurs while resolving target sources", async () => {
    const f = await fixture(),
      request = await inspectionRequest(f),
      before = await counts();
    let now = new Date();
    const get = MemoryService.prototype.getCapture;
    vi.spyOn(MemoryService.prototype, "getCapture").mockImplementation(
      async function (this: MemoryService, actor, id) {
        const c = await get.call(this, actor, id);
        now = new Date(Date.now() + 3600001);
        return c;
      },
    );
    await expect(
      memory.inspectMentionBinding(owner, request, { now: () => now }),
    ).rejects.toMatchObject({ code: "mention_review_conflict" });
    expect(await counts()).toEqual(before);
  });
  it("does not preview a withdrawn binding or a source-corrected location", async () => {
    const f = await fixture(),
      request = await inspectionRequest(f),
      r = await memory.recordMentionBinding(owner, await bindRequest(f));
    await revoke(r.result);
    await expect(
      memory.inspectMentionBinding(owner, {
        action: "revoke",
        scope: "work",
        writeEpoch: 1,
        context: readRef(await prepared()),
        binding: { ...r.result, revision: 2 },
      }),
    ).rejects.toMatchObject({ code: "mention_review_conflict" });
    await expect(
      memory.inspectMentionBinding(owner, request),
    ).rejects.toMatchObject({ code: "mention_review_conflict" });
  });
  it.each(["quotes", "nodes"])(
    "refuses an oversized %s target basis without returning partial source evidence",
    async (kind) => {
      const f = await fixture(),
        parents: MemoryRef[] = [];
      for (let i = 0; i < (kind === "quotes" ? 9 : 32); i++) {
        if (kind === "quotes") {
          const text = `【合成多来源 ${i}】这是独立的原句依据。`;
          const c = await memory.ingestCapture(owner, {
            scope: "work",
            streamId: randomUUID(),
            sequence: 0,
            text,
            speaker: "unknown",
            occurredAt: null,
            idempotencyKey: randomUUID(),
          });
          parents.push(
            ref(
              await memory.commitMemory(owner, {
                scope: "work",
                payload: {
                  kind: "event",
                  title: "合成依据",
                  text,
                  attribution: "unknown",
                  occurredAt: null,
                },
                sourceRefs: [
                  { captureId: c.entityId, revision: 1, quote: text },
                ],
                derivedFrom: [],
                idempotencyKey: randomUUID(),
              }),
            ),
          );
        } else
          parents.push(
            ref(
              await memory.commitMemory(owner, {
                scope: "work",
                payload: {
                  kind: "assertion",
                  subject: "合成中间解释",
                  facet: "fact",
                  value: `合成解释 ${i}`,
                  validFrom: null,
                  validUntil: null,
                  epistemicKind: "inferred",
                  confidence,
                },
                sourceRefs: [],
                derivedFrom: [ref(f.event)],
                idempotencyKey: randomUUID(),
              }),
            ),
          );
      }
      const entity = await memory.commitMemory(owner, {
        scope: "work",
        payload: {
          kind: "entity",
          entityType: "person",
          label: "合成多依据对象",
          epistemicKind: "inferred",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: parents,
        idempotencyKey: randomUUID(),
      });
      const request = await inspectionRequest(f);
      if (request.action !== "bind") throw Error();
      const before = await counts();
      await expect(
        memory.inspectMentionBinding(owner, {
          ...request,
          target: { type: "member_ref", ...ref(entity) },
        }),
      ).rejects.toMatchObject({ code: "mention_review_limit" });
      expect(await counts()).toEqual(before);
    },
  );
  it("serves authenticated no-store HTTP inspection without creating new source reports", async () => {
    const f = await fixture(),
      req = await inspectionRequest(f),
      origin = "https://mention-inspect.example.test";
    vi.stubEnv("APP_URL", origin);
    const cookie = sessionCookie(await createSession(db, owner.ownerId)).split(
        ";",
      )[0],
      before = await counts();
    const call = (session: string) =>
      handleApi(
        new Request(origin + "/api/v2/workspace/mentions/inspect", {
          method: "POST",
          headers: {
            Cookie: session,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(req),
        }),
        "/v2/workspace/mentions/inspect",
        db,
      );
    expect((await call("")).status).toBe(401);
    const response = await call(cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ mention: f.second });
    expect(await counts()).toEqual(before);
  });
});
