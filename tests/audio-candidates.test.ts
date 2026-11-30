import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { AudioService } from "../src/server/context-layer/audio";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import {
  OpenAIAudioProvider,
  validateUnderstanding,
} from "../src/server/context-layer/audio-provider";
import type {
  AudioFutureCandidate,
  AudioInput,
  AudioTranscript,
  AudioUnderstanding,
} from "../src/shared/audio";
import type { Actor } from "../src/shared/types";

// Synthetic sources and model outputs only; no credentials, external requests or real recording.
const scope = "project:synthetic-candidates";
const original =
  "合成星桥原型由合成人物甲负责，计划2026-10-16 18:00提交，可打开并走通一条流程。";
function transcript(text = original): AudioTranscript {
  return {
    model: "synthetic",
    segments: [{ text, startMs: 0, endMs: 1000, speakerLabel: "A" }],
  };
}
function candidate(
  text = original,
  changes: Partial<AudioFutureCandidate> = {},
): AudioFutureCandidate {
  const evidence = { segmentIndex: 0, quote: text };
  const field = (value: string) => ({ text: value, evidence: { ...evidence } });
  return {
    intent: "arrangement",
    evidence,
    project: field("合成星桥"),
    responsible: field(
      text.includes("合成人物乙") ? "合成人物乙" : "合成人物甲",
    ),
    recipient: null,
    deliverable: field("原型"),
    completionCriterion: field("可打开并走通一条流程"),
    deadline: field(
      text.includes("2026-10-19") ? "2026-10-19 18:00" : "2026-10-16 18:00",
    ),
    strength: { kind: "plan", evidence: { ...evidence } },
    ...changes,
  };
}
function understanding(
  t = transcript(),
  fields = candidate(t.segments[0].text),
): AudioUnderstanding {
  return {
    events: [
      {
        title: "合成项目讨论",
        summary: t.segments.map((s) => s.text).join(" "),
        evidence: t.segments.map((s, segmentIndex) => ({
          segmentIndex,
          quote: s.text,
        })),
        observations: [
          {
            kind: "open_loop",
            subject: "合成星桥",
            value: "原型交付安排",
            future: fields,
          },
        ],
      },
    ],
  };
}
let db: Database;
let owner: Actor;
let memory: MemoryService;
let state: StateService;
let audio: AudioService;
let provider: {
  transcribe: ReturnType<typeof vi.fn<() => Promise<AudioTranscript>>>;
  understand: ReturnType<
    typeof vi.fn<(t: AudioTranscript) => Promise<AudioUnderstanding>>
  >;
};
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  const id = randomUUID();
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'fixture','Synthetic')",
    [id, `${id}@example.test`],
  );
  owner = { ownerId: id, scopes: ["all"], operations: ["read", "manage"] };
  memory = new MemoryService(db);
  state = new StateService(db);
  provider = {
    transcribe: vi.fn(async () => transcript()),
    understand: vi.fn(async (t) => understanding(t)),
  };
  audio = new AudioService(db, provider);
});
function input(changes: Partial<AudioInput> = {}): AudioInput {
  return {
    bytes: new Uint8Array([1, 2, 3]),
    filename: "synthetic.wav",
    scope,
    occurredAt: "2026-10-10T23:30:00+08:00",
    sourceTimezone: "+08:00",
    idempotencyKey: randomUUID(),
    ...changes,
  };
}
async function run(changes: Partial<AudioInput> = {}) {
  const job = await audio.ingest(owner, input(changes));
  return audio.process(owner, job.id);
}
async function open() {
  return (await memory.listMemory(owner, scope)).find(
    (r) => r.payload.kind === "future_item",
  )!;
}
function reader(): Actor {
  return {
    ...owner,
    scopes: [scope],
    operations: ["read"],
    clientId: "synthetic-agent-b",
  };
}

describe("audio semantic candidates to domain submission", () => {
  it("creates source-local mentions and structured conditions without inventing account identity or authority", async () => {
    const job = await run();
    expect(job.status).toBe("completed");
    expect(job.processorVersion).toBe("audio-v3");
    const future = await open();
    expect(future.payload).toMatchObject({
      kind: "future_item",
      dueAt: "2026-10-16T10:00:00.000Z",
      terms: {
        responsible: { attribution: "unresolved" },
        deliverable: "原型",
        completionCriterion: "可打开并走通一条流程",
        changeAuthority: "unresolved",
        occurrenceStatus: "unresolved",
      },
    });
    const entities = (await memory.listMemory(owner, scope)).filter(
      (r) => r.payload.kind === "entity",
    );
    expect(entities).toHaveLength(2);
    expect(
      entities.every(
        (r) =>
          r.payload.kind === "entity" &&
          r.payload.identityStatus === "source_local" &&
          r.payload.mention,
      ),
    ).toBe(true);
    expect(future.dependenciesValid).toBe(true);
    expect(await memory.getSupportRoots(owner, future.id)).toEqual([
      `audio:${job.id}`,
    ]);
    const context = await state.getContext(reader(), {
      scope,
      task: "准备交付",
      budget: 14000,
    });
    expect(context.content).toContain("source_local");
    expect(context.content).toContain("unresolved");
    expect(context.coverage).toBe("partial");
    const count = (await memory.listMemory(owner, scope)).length;
    await audio.process(owner, job.id);
    expect(await memory.listMemory(owner, scope)).toHaveLength(count);
    expect(provider.understand).toHaveBeenCalledTimes(1);
  });

  it("runs the actual provider protocol decoder through atomic submission with simulated Responses", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          segments: [{ text: original, start: 0, end: 1, speaker: "A" }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "completed",
          output: [
            {
              type: "message",
              content: [
                { type: "output_text", text: JSON.stringify(understanding()) },
              ],
            },
          ],
        }),
      );
    const service = new AudioService(
      db,
      new OpenAIAudioProvider({ apiKey: "synthetic-key", fetch: fetcher }),
    );
    const job = await service.ingest(owner, input());
    expect((await service.process(owner, job.id)).status).toBe("completed");
    expect((await open()).payload).toMatchObject({
      terms: { time: { localDate: "2026-10-16" } },
    });
    const body = JSON.parse(fetcher.mock.calls[1][1]!.body as string);
    expect(body.prompt_cache_key).toBe(
      "personal-context-audio-understanding-v2",
    );
    function requiredProperties(node: Record<string, unknown>) {
      if (node.type === "object" && node.properties)
        expect(node.required).toEqual(Object.keys(node.properties as object));
      for (const value of Object.values(node))
        if (value && typeof value === "object") {
          if (Array.isArray(value))
            value.forEach((v) => {
              if (v && typeof v === "object") requiredProperties(v);
            });
          else requiredProperties(value as Record<string, unknown>);
        }
    }
    requiredProperties(body.text.format.schema);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects a network response that omits required candidate fields, while finite internal observations remain valid", async () => {
    const u = understanding();
    delete u.events[0].observations[0].future;
    expect(() => validateUnderstanding(u, transcript())).not.toThrow();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(u) }],
          },
        ],
      }),
    );
    await expect(
      new OpenAIAudioProvider({
        apiKey: "synthetic-key",
        fetch: fetcher,
      }).understand(transcript()),
    ).rejects.toMatchObject({ code: "invalid_understanding" });
  });

  it("carries a date/person source correction through retirement and a second reader", async () => {
    const job = await run();
    const first = await open();
    const corrected = original
      .replaceAll("合成人物甲", "合成人物乙")
      .replaceAll("2026-10-16", "2026-10-19");
    await audio.reviseTranscript(owner, job.id, {
      baseRevision: 1,
      segments: transcript(corrected).segments,
      idempotencyKey: "correction",
    });
    const waiting = await state.getContext(reader(), {
      scope,
      task: "继续交付准备",
      budget: 14000,
    });
    expect(waiting.content).not.toContain("合成人物甲");
    expect(
      waiting.content
        .split("\n")
        .filter((line) => !line.startsWith("评估时间："))
        .join("\n"),
    ).not.toContain("2026-10-16");
    expect(waiting.unknowns.join(" ")).toContain("重算");
    const next = await audio.process(owner, job.id);
    expect(next.status).toBe("completed");
    expect((await memory.getMemory(owner, first.id)).superseded).toBe(true);
    const latest = await state.getContext(reader(), {
      scope,
      task: "继续交付准备",
      budget: 14000,
    });
    expect(latest.content).toContain("合成人物乙");
    expect(latest.content).toContain("2026-10-19");
    expect(latest.content).not.toContain("合成人物甲");
    expect(
      latest.content
        .split("\n")
        .filter((line) => !line.startsWith("评估时间："))
        .join("\n"),
    ).not.toContain("2026-10-16");
    expect(latest.unknowns.join(" ")).not.toMatch(/重算|来源已修订/);
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
    expect(provider.understand).toHaveBeenCalledTimes(2);
    expect(
      (await audio.history(owner, job.id)).map((v) => v.sourceTimezone),
    ).toEqual(["+08:00", "+08:00"]);
  });

  it("rejects old late semantic output after revision without resurrecting generated entities", async () => {
    const job = await audio.ingest(owner, input());
    let resolve!: (result: AudioUnderstanding) => void;
    const pending = new Promise<AudioUnderstanding>((done) => {
      resolve = done;
    });
    provider.understand.mockImplementationOnce(() => pending);
    const processing = audio.process(owner, job.id);
    await vi.waitFor(() =>
      expect(provider.understand).toHaveBeenCalledTimes(1),
    );
    const corrected = original
      .replaceAll("合成人物甲", "合成人物乙")
      .replaceAll("2026-10-16", "2026-10-19");
    await audio.reviseTranscript(owner, job.id, {
      baseRevision: 1,
      segments: transcript(corrected).segments,
      idempotencyKey: "correction",
    });
    resolve(understanding());
    await expect(processing).rejects.toMatchObject({
      code: "audio_lease_lost",
    });
    expect(await memory.listMemory(owner, scope)).toHaveLength(0);
    await audio.process(owner, job.id);
    expect(
      (await state.getContext(reader(), { scope, task: "继续", budget: 14000 }))
        .content,
    ).not.toContain("合成人物甲");
  });

  it("keeps first-person pronouns unresolved even when speaker labels look familiar", async () => {
    const text = original.replaceAll("合成人物甲", "我");
    provider.transcribe.mockResolvedValue(transcript(text));
    provider.understand.mockResolvedValue(
      understanding(
        transcript(text),
        candidate(text, {
          responsible: {
            text: "我",
            evidence: { segmentIndex: 0, quote: text },
          },
        }),
      ),
    );
    await run();
    expect((await open()).payload).toMatchObject({
      terms: { responsible: { entity: null, attribution: "unresolved" } },
    });
    expect(
      (await memory.listMemory(owner, scope)).filter(
        (r) => r.payload.kind === "entity" && r.payload.entityType === "person",
      ),
    ).toHaveLength(0);
  });

  it("does not bind identical names across distinct recordings", async () => {
    await run();
    await run();
    const people = (await memory.listMemory(owner, scope)).filter(
      (r) => r.payload.kind === "entity" && r.payload.entityType === "person",
    );
    expect(people).toHaveLength(2);
    expect(people[0].id).not.toBe(people[1].id);
  });

  it("keeps a change without a verified target as a required proposal and preserves the old arrangement", async () => {
    await run();
    const first = await open();
    const changed = original.replaceAll("2026-10-16", "2026-10-19");
    provider.transcribe.mockResolvedValue(transcript(changed));
    provider.understand.mockResolvedValue(
      understanding(
        transcript(changed),
        candidate(changed, { intent: "change" }),
      ),
    );
    await run();
    const records = await memory.listMemory(owner, scope);
    expect(
      records.filter((r) => r.payload.kind === "future_item"),
    ).toHaveLength(1);
    const proposal = records.find(
      (r) => r.payload.kind === "assertion" && r.payload.futureProposal,
    )!;
    expect(proposal.payload).toMatchObject({
      futureProposal: {
        status: "needs_target",
        terms: { time: { localDate: "2026-10-19" } },
      },
    });
    expect((await memory.getMemory(owner, first.id)).revision).toBe(1);
    const context = await state.getContext(reader(), {
      scope,
      task: "继续",
      budget: 20000,
    });
    expect(context.selectedRefs).toContainEqual({
      objectId: proposal.id,
      revision: 1,
    });
    expect(context.content).toContain("2026-10-16");
    expect(context.content).toContain("needs_target");
    expect(context.unknowns.join(" ")).toContain("原约定未被修改");
  });

  it.each([{ intent: "unclear" as const }, { strength: null }])(
    "does not make an obligation from unclear intent or missing strength: %j",
    async (changes) => {
      provider.understand.mockResolvedValue(
        understanding(transcript(), candidate(original, changes)),
      );
      await run();
      const records = await memory.listMemory(owner, scope);
      expect(
        records.filter((r) => r.payload.kind === "future_item"),
      ).toHaveLength(0);
      expect(
        records.find((r) => r.payload.kind === "assertion")?.payload,
      ).toMatchObject({ futureProposal: { status: "needs_classification" } });
    },
  );

  it("retains an explicit null candidate as a proposal rather than an unstructured obligation", async () => {
    const u = understanding();
    u.events[0].observations[0].future = null;
    provider.understand.mockResolvedValue(u);
    await run();
    const records = await memory.listMemory(owner, scope);
    expect(
      records.filter((r) => r.payload.kind === "future_item"),
    ).toHaveLength(0);
    expect(
      records.find((r) => r.payload.kind === "assertion")?.payload,
    ).toMatchObject({ futureProposal: { status: "needs_classification" } });
  });

  it("does not let a Provider mutate the transcript used as evidence", async () => {
    provider.understand.mockImplementation(async (t) => {
      t.segments[0].text = original.replaceAll("2026-10-16", "2026-10-19");
      return understanding(t);
    });
    const job = await run();
    expect(job.errorCode).toBe("invalid_understanding");
    expect(job.transcript?.segments[0].text).toBe(original);
    expect(await memory.listMemory(owner, scope)).toHaveLength(0);
  });

  it("resolves a relative date against the source clock and explicit timezone", async () => {
    const text = original.replace("2026-10-16 18:00", "明天 18:00");
    provider.transcribe.mockResolvedValue(transcript(text));
    provider.understand.mockResolvedValue(
      understanding(
        transcript(text),
        candidate(text, {
          deadline: {
            text: "明天 18:00",
            evidence: { segmentIndex: 0, quote: text },
          },
        }),
      ),
    );
    await run();
    expect((await open()).payload).toMatchObject({
      terms: {
        time: {
          localDate: "2026-10-11",
          instant: "2026-10-11T10:00:00.000Z",
          anchor: expect.any(Object),
        },
      },
    });
  });

  it.each([
    { sourceTimezone: null },
    { occurredAt: null },
    { sourceTimezone: "America/New_York" },
  ])(
    "leaves missing timezone/clock or unsupported DST unresolved: %j",
    async (changes) => {
      const text = original.replace("2026-10-16 18:00", "明天 18:00");
      provider.transcribe.mockResolvedValue(transcript(text));
      provider.understand.mockResolvedValue(
        understanding(
          transcript(text),
          candidate(text, {
            deadline: {
              text: "明天 18:00",
              evidence: { segmentIndex: 0, quote: text },
            },
          }),
        ),
      );
      await run(changes);
      expect((await open()).payload).toMatchObject({
        dueAt: null,
        terms: { time: { status: "unresolved" } },
      });
    },
  );

  it("does not synthesize a clock for a multi-time Event or manufacture a time from date precision", async () => {
    const text = original.replace("2026-10-16 18:00", "明天");
    const t = transcript(text);
    t.segments.push({
      text: "补充来源",
      startMs: 1000,
      endMs: 2000,
      speakerLabel: "B",
    });
    provider.transcribe.mockResolvedValue(t);
    provider.understand.mockResolvedValue(
      understanding(
        t,
        candidate(text, {
          deadline: {
            text: "明天",
            evidence: { segmentIndex: 0, quote: text },
          },
        }),
      ),
    );
    await run();
    expect((await open()).payload).toMatchObject({
      dueAt: null,
      terms: { time: { status: "unresolved", anchor: null } },
    });
  });

  it("fails an invalid calendar interpretation atomically and reuses ASR on retry", async () => {
    const text = original.replace("2026-10-16 18:00", "2026-02-30 18:00");
    provider.transcribe.mockResolvedValue(transcript(text));
    provider.understand.mockResolvedValue(
      understanding(
        transcript(text),
        candidate(text, {
          deadline: {
            text: "2026-02-30 18:00",
            evidence: { segmentIndex: 0, quote: text },
          },
        }),
      ),
    );
    const job = await run();
    expect(job.status).toBe("failed");
    expect(job.errorCode).toBe("audio_commit_failed");
    expect(await memory.listMemory(owner, scope)).toHaveLength(0);
    expect(
      (
        await db.query(
          "SELECT 1 FROM pcl_captures WHERE owner_id=$1 AND dataset_id='default'",
          [owner.ownerId],
        )
      ).rows,
    ).toHaveLength(0);
    expect((await state.getState(owner, scope)).memorySequence).toBe(0);
    // A repaired candidate with unresolved grammar is still tied to the retained source, not a forged date.
    provider.understand.mockResolvedValue(
      understanding(transcript(text), candidate(text, { deadline: null })),
    );
    expect((await audio.process(owner, job.id)).status).toBe("completed");
    expect(provider.transcribe).toHaveBeenCalledTimes(1);
  });

  it("keeps timezone metadata immutable and binds it to idempotency", async () => {
    const originalInput = input();
    const job = await audio.ingest(owner, originalInput);
    expect((await audio.ingest(owner, originalInput)).id).toBe(job.id);
    await expect(
      audio.ingest(owner, { ...originalInput, sourceTimezone: "+09:00" }),
    ).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect((await audio.history(owner, job.id))[0].sourceTimezone).toBe(
      "+08:00",
    );
    const unzonedInput = input({ sourceTimezone: undefined });
    const unzoned = await audio.ingest(owner, unzonedInput);
    expect(unzoned.sourceTimezone).toBeNull();
    expect(
      (await audio.ingest(owner, { ...unzonedInput, sourceTimezone: null })).id,
    ).toBe(unzoned.id);
  });

  it("deletes every generated entity, proposal and version and respects the read-only scope boundary", async () => {
    provider.understand.mockResolvedValue(
      understanding(transcript(), candidate(original, { intent: "change" })),
    );
    const job = await run();
    const records = await memory.listMemory(owner, scope);
    const denied = { ...reader(), scopes: ["personal"] };
    await expect(
      state.getContext(denied, { scope, task: "继续" }),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(audio.process(reader(), job.id)).rejects.toMatchObject({
      code: "operation_denied",
    });
    await audio.remove(owner, job.id);
    expect(await memory.listMemory(owner, scope)).toHaveLength(0);
    for (const row of records)
      await expect(memory.getHistory(owner, row.id)).rejects.toMatchObject({
        code: "not_found",
      });
  });
});

describe("semantic candidate evidence validation", () => {
  it.each(["ownerId", "objectId", "confirmed", "dueAt", "speakerIdentity"])(
    "rejects model-controlled authority field %s",
    (field) => {
      const u = understanding();
      Object.assign(u.events[0].observations[0].future!, { [field]: "forged" });
      expect(() => validateUnderstanding(u, transcript())).toThrow(
        expect.objectContaining({ code: "invalid_understanding" }),
      );
    },
  );
  it.each([
    "project",
    "responsible",
    "deliverable",
    "completionCriterion",
    "deadline",
  ] as const)("rejects invented %s text or quote", (field) => {
    const u = understanding();
    u.events[0].observations[0].future![field]!.text = "转录没有出现的内容";
    expect(() => validateUnderstanding(u, transcript())).toThrow();
    u.events[0].observations[0].future![field]!.text = "原型";
    u.events[0].observations[0].future![field]!.evidence.quote = "伪造引文";
    expect(() => validateUnderstanding(u, transcript())).toThrow();
  });
  it("rejects indexes or field quotes outside the parent Event's evidence and non-loop misuse", () => {
    const u = understanding();
    u.events[0].observations[0].future!.evidence.segmentIndex = 100;
    expect(() => validateUnderstanding(u, transcript())).toThrow();
    const v = understanding();
    v.events[0].evidence = [{ segmentIndex: 0, quote: "原型" }];
    expect(() => validateUnderstanding(v, transcript())).toThrow();
    const w = understanding();
    w.events[0].observations[0].kind = "fact";
    expect(() => validateUnderstanding(w, transcript())).toThrow();
  });
});
