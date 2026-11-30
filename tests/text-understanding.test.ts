import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { TextUnderstandingService } from "../src/server/context-layer/text";
import { validateTextUnderstanding } from "../src/server/context-layer/text-candidates";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import { AudioService } from "../src/server/context-layer/audio";
import { PortabilityService } from "../src/server/context-layer/portability";
import {
  descriptorsForManifest,
  encode,
  parseBundle,
  sha,
  splitRecords,
  type Manifest,
  type PortableRecord,
} from "../src/server/context-layer/portable-format";
import type { Actor } from "../src/shared/types";
import type { SourceFutureCandidate } from "../src/shared/source-candidates";
import type {
  TextUnderstanding,
  TextEvidence,
  TextInterpretationInput,
} from "../src/shared/text-understanding";
import type { PortableBundle } from "../src/shared/portability";
let db: Database,
  owner: Actor,
  other: Actor,
  memory: MemoryService,
  service: TextUnderstandingService;
const scope = "project:synthetic-text",
  original =
    "【合成】星桥原型由合成人物甲负责，计划2026-10-16 18:00提交，可打开并走通一条流程。";
function understanding(
  text = original,
  change: Partial<SourceFutureCandidate<TextEvidence>> = {},
): TextUnderstanding {
  const evidence = { quote: text };
  const field = (value: string) => ({ text: value, evidence });
  return {
    events: [
      {
        title: "合成项目讨论",
        summary: text,
        evidence: [evidence],
        observations: [
          {
            kind: "open_loop",
            subject: "合成星桥",
            value: text,
            evidence,
            future: {
              intent: "arrangement",
              evidence,
              project: field("星桥"),
              responsible: field(
                text.includes("合成人物乙") ? "合成人物乙" : "合成人物甲",
              ),
              recipient: null,
              deliverable: field("原型"),
              completionCriterion: field("可打开并走通一条流程"),
              deadline: field(
                text.includes("2026-10-19")
                  ? "2026-10-19 18:00"
                  : "2026-10-16 18:00",
              ),
              strength: { kind: "plan", evidence },
              ...change,
            },
          },
        ],
      },
    ],
  };
}
const limits = {
  maxRecords: 10000,
  metadataBytes: 16777216,
  mediaBytes: 67108864,
};
function edit(
  bundle: PortableBundle,
  change: (manifest: Manifest, records: PortableRecord[]) => void,
): PortableBundle {
  const parsed = parseBundle(bundle, limits),
    manifest = structuredClone(parsed.manifest),
    records = structuredClone(parsed.records);
  change(manifest, records);
  const files = [
    ...bundle.files.filter((f) => f.path.startsWith("media/")),
    ...splitRecords(records),
  ];
  manifest.files = files.map((f) => ({
    path: f.path,
    bytes: f.bytes.length,
    sha256: sha(f.bytes),
    records: f.path.startsWith("records/")
      ? (new TextDecoder().decode(f.bytes).match(/\n/g) ?? []).length
      : 0,
  }));
  manifest.counts = Object.fromEntries(
    descriptorsForManifest(manifest).map(([type]) => [
      type,
      records.filter((r) => r.type === type).length,
    ]),
  );
  return {
    files: [{ path: "manifest.json", bytes: encode(manifest) }, ...files],
  };
}
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  await db.query("DELETE FROM users");
  async function actor(): Promise<Actor> {
    const id = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [id, `${id}@example.test`],
    );
    return { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  }
  owner = await actor();
  other = await actor();
  memory = new MemoryService(db);
  service = new TextUnderstandingService(db);
});
async function capture(text = original, id?: string) {
  const c = await memory.ingestCapture(owner, {
    streamId: randomUUID(),
    sequence: 0,
    scope,
    text,
    occurredAt: null,
    speaker: "unknown",
    idempotencyKey: randomUUID(),
  });
  if (id) {
    const row = await memory.getCapture(owner, c.entityId);
    return memory.ingestCapture(owner, {
      ...row.data,
      captureId: c.entityId,
      baseRevision: 1,
      text: id,
      idempotencyKey: randomUUID(),
    });
  }
  return c;
}
const input = (
  id: string,
  revision = 1,
  text = original,
): TextInterpretationInput => ({
  captureId: id,
  baseRevision: revision,
  writeEpoch: 1,
  model: "synthetic-text-model",
  understanding: understanding(text),
});
async function batches(actor = owner) {
  return (
    await db.query("SELECT * FROM pcl_text_interpretations WHERE owner_id=$1", [
      actor.ownerId,
    ])
  ).rows;
}
const reader = (id: string): Actor => ({
  ownerId: owner.ownerId,
  clientId: id,
  scopes: [scope],
  operations: ["read"],
});

describe("version-bound text interpretations without audio impersonation", () => {
  it("commits structured candidates with exact source provenance and unresolved identity time authority", async () => {
    const c = await capture(),
      receipt = await service.apply(owner, input(c.entityId));
    expect(receipt.duplicate).toBe(false);
    expect(receipt.result).toBe("memory_created");
    expect(receipt.memories).toHaveLength(4);
    const records = await memory.listMemory(owner, scope),
      future = records.find((r) => r.payload.kind === "future_item")!;
    expect(future.payload).toMatchObject({
      kind: "future_item",
      epistemicKind: "inferred",
      status: "open",
      dueAt: null,
      terms: {
        responsible: { attribution: "unresolved" },
        changeAuthority: "unresolved",
        occurrenceStatus: "unresolved",
        time: {
          status: "unresolved",
          expression: "2026-10-16 18:00",
          timezone: null,
        },
      },
    });
    const entities = records.filter((r) => r.payload.kind === "entity");
    expect(entities).toHaveLength(2);
    expect(
      entities.every(
        (r) =>
          r.payload.kind === "entity" &&
          r.payload.identityStatus === "source_local",
      ),
    ).toBe(true);
    expect(await memory.getSupportRoots(owner, future.id)).toEqual([
      `capture:${c.entityId}`,
    ]);
    const event = records.find((r) => r.payload.kind === "event")!;
    expect(event.sourceRefs).toEqual([
      { captureId: c.entityId, revision: 1, quote: original },
    ]);
    expect(event.payload).toMatchObject({
      attribution: "unknown",
      occurredAt: null,
    });
    expect((await db.query("SELECT id FROM pcl_audio")).rows).toHaveLength(0);
    expect((await batches())[0]).toHaveProperty("understanding");
  });
  it("is idempotent for the entire batch and rejects changed model or partial interpretation", async () => {
    const c = await capture(),
      request = input(c.entityId),
      a = await service.apply(owner, request),
      b = await service.apply(owner, request);
    expect(b.memories).toEqual(a.memories);
    expect(b.duplicate).toBe(true);
    expect(await batches()).toHaveLength(1);
    await expect(
      service.apply(owner, { ...request, model: "other-model" }),
    ).rejects.toMatchObject({ code: "text_interpretation_conflict" });
    const changed = structuredClone(request);
    changed.understanding.events[0].observations = [];
    await expect(service.apply(owner, changed)).rejects.toMatchObject({
      code: "text_interpretation_conflict",
    });
    expect(await memory.listMemory(owner, scope)).toHaveLength(4);
  });
  it("rejects simultaneous different results rather than publishing two competing sets", async () => {
    const c = await capture(),
      a = input(c.entityId),
      b = structuredClone(a);
    b.understanding.events[0].summary = "未经核对的另一摘要";
    const results = await Promise.allSettled([
      service.apply(owner, a),
      service.apply(owner, b),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await batches()).toHaveLength(1);
    expect(await memory.listMemory(owner, scope)).toHaveLength(4);
  });
  it("correcting person and date invalidates the old publication before re-interpretation and lets another reader continue", async () => {
    const c = await capture();
    await service.apply(owner, input(c.entityId));
    const contexts = new ContextService(db);
    const published = await contexts.prepare(reader("agent-a"), {
      scope,
      task: "准备合成原型",
      budget: 18000,
    });
    expect(published.status).toBe("prepared");
    if (published.status !== "prepared") throw Error("missing context");
    const ref = {
      contextId: published.context.contextId,
      freshnessToken: published.context.freshnessToken,
    };
    const current = await memory.getCapture(owner, c.entityId),
      corrected = original
        .replace("合成人物甲", "合成人物乙")
        .replace("2026-10-16", "2026-10-19");
    await memory.ingestCapture(owner, {
      ...current.data,
      captureId: current.id,
      baseRevision: 1,
      text: corrected,
      idempotencyKey: "correct",
    });
    expect((await contexts.validate(reader("agent-b"), ref)).status).toBe(
      "stale",
    );
    const before = await new StateService(db).getContext(reader("agent-b"), {
      scope,
      task: "继续",
      budget: 18000,
    });
    expect(before.content).not.toContain("合成人物甲");
    expect(
      before.content
        .split("\n")
        .filter((line) => !line.startsWith("评估时间："))
        .join("\n"),
    ).not.toContain("2026-10-16");
    await expect(service.apply(owner, input(c.entityId))).rejects.toMatchObject(
      { code: "revision_conflict" },
    );
    await service.apply(owner, input(c.entityId, 2, corrected));
    const next = await contexts.continue(reader("agent-b"), ref);
    expect(next.status).toBe("prepared");
    if (next.status === "prepared") {
      expect(next.context.content).toContain("合成人物乙");
      expect(next.context.content).toContain("2026-10-19");
      expect(next.context.content).not.toContain("合成人物甲");
    }
    expect(await batches()).toHaveLength(2);
  });
  it("does not create identity members from pronouns or unknown project mentions", async () => {
    const text = "【合成】我计划明天提交原型，可打开并走通一条流程。",
      c = await capture(text);
    const e = { quote: text };
    const result = understanding(text, {
      project: { text: "原型", evidence: e },
      responsible: { text: "我", evidence: e },
      deadline: { text: "明天", evidence: e },
    });
    await service.apply(owner, { ...input(c.entityId), understanding: result });
    const f = (await memory.listMemory(owner, scope)).find(
      (r) => r.payload.kind === "future_item",
    )!;
    expect(f.payload).toMatchObject({
      terms: {
        responsible: { entity: null, attribution: "unresolved" },
        time: { status: "unresolved", instant: null },
      },
    });
  });
  it("keeps change and unclassified candidates outside open obligations", async () => {
    const c = await capture();
    await service.apply(owner, {
      ...input(c.entityId),
      understanding: understanding(original, { intent: "change" }),
    });
    const records = await memory.listMemory(owner, scope);
    expect(records.some((r) => r.payload.kind === "future_item")).toBe(false);
    expect(
      records.find((r) => r.payload.kind === "assertion")!.payload,
    ).toMatchObject({ futureProposal: { status: "needs_target" } });
    const d = await capture();
    await service.apply(owner, {
      ...input(d.entityId),
      understanding: understanding(original, { strength: null }),
    });
    expect(
      (await memory.listMemory(owner, scope))
        .filter((r) => r.payload.kind === "assertion")
        .some(
          (r) =>
            r.payload.kind === "assertion" &&
            r.payload.futureProposal?.status === "needs_classification",
        ),
    ).toBe(true);
  });
  it("does not turn a missing future candidate into an open obligation", async () => {
    const c = await capture(),
      request = input(c.entityId);
    request.understanding.events[0].observations[0].future = null;
    await service.apply(owner, request);
    const records = await memory.listMemory(owner, scope);
    expect(records.some((r) => r.payload.kind === "future_item")).toBe(false);
    expect(
      records.find((r) => r.payload.kind === "assertion")!.payload,
    ).toMatchObject({ futureProposal: { status: "needs_classification" } });
  });
  it("accepts zero events as a durable no-memory result and does not silently reinterpret it", async () => {
    const c = await capture(),
      request = { ...input(c.entityId), understanding: { events: [] } };
    expect((await service.apply(owner, request)).result).toBe("no_memory");
    expect((await service.apply(owner, request)).duplicate).toBe(true);
    expect(await memory.listMemory(owner, scope)).toHaveLength(0);
    await expect(service.apply(owner, input(c.entityId))).rejects.toMatchObject(
      { code: "text_interpretation_conflict" },
    );
  });
  it("rejects fabricated fields, source IDs, confirmed status and evidence outside parent quotes", async () => {
    const c = await capture();
    const candidates: unknown[] = [];
    const f = understanding();
    f.events[0].observations[0].future!.deadline!.text = "2027-01-01";
    candidates.push(f);
    const alien = structuredClone(understanding()) as unknown as Record<
      string,
      unknown
    >;
    alien.owner = "foreign";
    candidates.push(alien);
    const evidence = understanding();
    (
      evidence.events[0].observations[0].evidence as unknown as Record<
        string,
        unknown
      >
    ).captureId = "foreign";
    candidates.push(evidence);
    const status = understanding();
    (
      status.events[0].observations[0].future as unknown as Record<
        string,
        unknown
      >
    ).confirmed = true;
    candidates.push(status);
    const missing = understanding();
    missing.events[0].evidence = [{ quote: "星桥" }];
    candidates.push(missing);
    for (const result of candidates)
      await expect(
        service.apply(owner, {
          ...input(c.entityId),
          understanding: result as TextUnderstanding,
        }),
      ).rejects.toMatchObject({ code: "invalid_text_understanding" });
    expect(await memory.listMemory(owner, scope)).toHaveLength(0);
    expect(await batches()).toHaveLength(0);
  });
  it("bounds events, fields and duplicate evidence; requires explicit observation provenance", () => {
    const duplicate = understanding();
    duplicate.events[0].evidence.push({ ...duplicate.events[0].evidence[0] });
    expect(() => validateTextUnderstanding(duplicate, original)).toThrow();
    const oversized = understanding();
    oversized.events = Array(17).fill(oversized.events[0]);
    expect(() => validateTextUnderstanding(oversized, original)).toThrow();
    const missing = understanding() as unknown as {
      events: Array<{ observations: Array<Record<string, unknown>> }>;
    };
    delete missing.events[0].observations[0].evidence;
    expect(() => validateTextUnderstanding(missing, original)).toThrow();
  });
  it("refuses another account, out-of-scope owner and delegated clients", async () => {
    const c = await capture();
    await expect(service.apply(other, input(c.entityId))).rejects.toMatchObject(
      { status: 404 },
    );
    await expect(
      service.apply({ ...owner, scopes: ["personal"] }, input(c.entityId)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.apply({ ...owner, clientId: "agent" }, input(c.entityId)),
    ).rejects.toMatchObject({ status: 403 });
    expect(await batches()).toHaveLength(0);
  });
  it("blocks maintenance and stale epochs", async () => {
    const c = await capture();
    await expect(
      service.apply(owner, { ...input(c.entityId), writeEpoch: 2 }),
    ).rejects.toMatchObject({ code: "write_epoch_changed" });
    const m = await new MaintenanceService(db).enter(owner, {
      epoch: 1,
      token: randomUUID(),
    });
    await expect(
      service.apply(owner, { ...input(c.entityId), writeEpoch: m.epoch }),
    ).rejects.toMatchObject({ code: "owner_maintenance" });
    expect(await batches()).toHaveLength(0);
  });
  it("rejects an actual linked audio fragment rather than re-labeling it as text", async () => {
    const provider = {
      async transcribe() {
        return {
          model: "synthetic",
          segments: [
            { text: original, startMs: 0, endMs: 1, speakerLabel: null },
          ],
        };
      },
      async understand() {
        return {
          events: [
            {
              title: "合成",
              summary: original,
              evidence: [{ segmentIndex: 0, quote: original }],
              observations: [],
            },
          ],
        };
      },
    };
    const audio = new AudioService(db, provider),
      a = await audio.ingest(owner, {
        bytes: new Uint8Array([1]),
        filename: "synthetic.wav",
        scope,
        occurredAt: null,
        idempotencyKey: "audio",
      });
    const done = await audio.process(owner, a.id);
    await expect(
      service.apply(owner, input(done.captureIds[0])),
    ).rejects.toMatchObject({ code: "audio_capture_managed" });
  });
  it("refuses timed media-like captures even without an audio link", async () => {
    const c = await memory.ingestCapture(owner, {
      streamId: "synthetic-timed",
      sequence: 0,
      scope,
      text: original,
      occurredAt: null,
      speaker: "unknown",
      sourceLocator: { startMs: 0, endMs: 1000 },
      idempotencyKey: "timed-source",
    });
    await expect(service.apply(owner, input(c.entityId))).rejects.toMatchObject(
      { code: "audio_capture_managed" },
    );
    expect(await batches()).toHaveLength(0);
  });
  it("rolls back all tentative Memory and jobs when batch publication fails", async () => {
    const c = await capture(),
      before = (
        await db.query("SELECT sequence FROM pcl_heads WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows;
    const broken: Database = {
      query: db.query.bind(db),
      transaction: (fn) =>
        db.transaction(async (tx) => {
          const wrapped: Database = {
            query: async (sql, p) => {
              if (sql.includes("INSERT INTO pcl_text_interpretations"))
                throw Error("synthetic publication failure");
              return tx.query(sql, p);
            },
            transaction: (nested) => nested(wrapped),
          };
          return fn(wrapped);
        }),
    };
    await expect(
      new TextUnderstandingService(broken).apply(owner, input(c.entityId)),
    ).rejects.toThrow("synthetic publication failure");
    expect(await memory.listMemory(owner, scope)).toHaveLength(0);
    expect(await batches()).toHaveLength(0);
    expect(
      (
        await db.query("SELECT sequence FROM pcl_heads WHERE owner_id=$1", [
          owner.ownerId,
        ])
      ).rows,
    ).toEqual(before);
  });
  it("does not merge same names across independent raw sources", async () => {
    const a = await capture(),
      b = await capture();
    await service.apply(owner, input(a.entityId));
    await service.apply(owner, input(b.entityId));
    const entities = (await memory.listMemory(owner, scope)).filter(
      (r) => r.payload.kind === "entity",
    );
    expect(entities).toHaveLength(4);
    expect(new Set(entities.map((r) => r.id)).size).toBe(4);
  });
  it("round trips complete text provenance without re-running a Provider or admitting the isolated dataset", async () => {
    const c = await capture();
    const receipt = await service.apply(owner, input(c.entityId)),
      portable = new PortabilityService(db),
      bundle = await portable.export(owner),
      parsed = parseBundle(bundle, limits);
    expect(parsed.manifest.schema_version).toBe(25);
    expect(
      parsed.records.filter((r) => r.type === "pcl_text_interpretations"),
    ).toHaveLength(1);
    const restored = await portable.restore(owner, bundle);
    expect(restored.status).toBe("verified_isolated");
    expect(restored.active).toBe(false);
    const rows = await db.query<{ dataset_id: string }>(
      "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
      [owner.ownerId, restored.runId],
    );
    const copy = await db.query<{ memory_refs: unknown[] }>(
      "SELECT memory_refs FROM pcl_text_interpretations WHERE owner_id=$1 AND dataset_id=$2",
      [owner.ownerId, rows.rows[0].dataset_id],
    );
    expect(copy.rows[0].memory_refs).toEqual(receipt.memories);
    await expect(
      db.transaction(async (tx) => {
        await tx.query(
          "UPDATE pcl_owner_routes SET active_dataset_id=$2 WHERE owner_id=$1",
          [owner.ownerId, rows.rows[0].dataset_id],
        );
        return new TextUnderstandingService(tx).apply(owner, input(c.entityId));
      }),
    ).rejects.toMatchObject({ code: "dataset_route_unavailable" });
  });
  it("keeps old source versions and batch provenance in the complete history snapshot", async () => {
    const c = await capture();
    await service.apply(owner, input(c.entityId));
    const old = await memory.getCapture(owner, c.entityId),
      text = original
        .replace("合成人物甲", "合成人物乙")
        .replace("2026-10-16", "2026-10-19");
    await memory.ingestCapture(owner, {
      ...old.data,
      captureId: old.id,
      baseRevision: 1,
      text,
      idempotencyKey: "revision",
    });
    await service.apply(owner, input(c.entityId, 2, text));
    const p = new PortabilityService(db),
      bundle = await p.export(owner);
    expect(
      parseBundle(bundle, limits).records.filter(
        (r) => r.type === "pcl_text_interpretations",
      ),
    ).toHaveLength(2);
    expect((await p.restore(owner, bundle)).status).toBe("verified_isolated");
  });
  it("rejects forged batch source or product references even with recomputed package checksums", async () => {
    const c = await capture();
    await service.apply(owner, input(c.entityId));
    const p = new PortabilityService(db),
      bundle = await p.export(owner);
    for (const field of [
      "source_hash",
      "memory_refs",
      "understanding",
      "memory_sequence",
      "input_hash",
    ]) {
      const broken = edit(bundle, (m, records) => {
        m.originInstance = randomUUID();
        const row = records.find(
          (r) => r.type === "pcl_text_interpretations",
        )!.data;
        if (field === "source_hash" || field === "input_hash")
          row[field] = "0".repeat(64);
        if (field === "memory_refs")
          row[field] = [{ objectId: "missing", revision: 1 }];
        if (field === "understanding") row[field] = { events: [] };
        if (field === "memory_sequence") row[field] = 0;
      });
      await expect(p.restore(owner, broken)).rejects.toMatchObject({
        code: "portable_package_invalid",
      });
    }
  });
  it("rejects omission of the batch ledger while retaining generated Memory", async () => {
    const c = await capture();
    await service.apply(owner, input(c.entityId));
    const p = new PortabilityService(db),
      bundle = await p.export(owner);
    const omitted = edit(bundle, (m, records) => {
      m.originInstance = randomUUID();
      records.splice(
        0,
        records.length,
        ...records.filter((r) => r.type !== "pcl_text_interpretations"),
      );
    });
    await expect(p.restore(owner, omitted)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
  it("deletion clears original and controlled-copy batch bodies and cannot resurrect old packages", async () => {
    const c = await capture();
    await service.apply(owner, input(c.entityId));
    const p = new PortabilityService(db),
      bundle = await p.export(owner),
      restore = await p.restore(owner, bundle);
    await memory.deleteCapture(owner, c.entityId, "delete");
    expect(await batches()).toHaveLength(0);
    expect((await p.inspect(owner, restore.runId)).status).toBe("rejected");
    await expect(service.apply(owner, input(c.entityId))).rejects.toMatchObject(
      { status: 404 },
    );
    const old = await p.restore(owner, bundle);
    expect(old.status).toBe("rejected");
    const next = await p.export(owner);
    expect(
      new TextDecoder().decode(
        next.files.find((f) => f.path.startsWith("records/evidence"))!.bytes,
      ),
    ).not.toContain(original);
  });
  it("accepts historical schema13/17/18/19 envelopes without text batches and refuses smuggled text tables", async () => {
    const c = await capture();
    const p = new PortabilityService(db),
      base = await p.export(owner);
    for (const version of [13, 17, 18, 19]) {
      const old = edit(base, (m, records) => {
        for (let i = records.length - 1; i >= 0; i--)
          if (
            ["pcl_text_work", "pcl_text_invocations"].includes(records[i].type)
          )
            records.splice(i, 1);
        if (m.format_version !== 2) throw Error("expected v2");
        m.policies.projector = "stage-e2-2";
        if (version === 13) {
          Object.assign(m, {
            format_version: 1,
            schema_version: 13,
            exporter: "pcl-bounded-export-1",
          });
          delete (m as unknown as { legacyLifecycle?: unknown })
            .legacyLifecycle;
        } else m.schema_version = version as 17 | 18 | 19;
        m.originInstance = randomUUID();
      });
      const restored = await p.restore(owner, old);
      expect(restored.status).toBe("lifecycle_pending");
      await p.cancel(owner, restored.runId);
    }
    await service.apply(owner, input(c.entityId));
    const bundle = await p.export(owner),
      smuggled = edit(bundle, (m) => {
        if (m.format_version === 2) m.schema_version = 17;
      });
    await expect(p.restore(owner, smuggled)).rejects.toMatchObject({
      code: "portable_package_invalid",
    });
  });
});
