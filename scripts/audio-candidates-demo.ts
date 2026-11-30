import assert from "node:assert/strict";
import { createTestDatabase } from "../src/server/database";
import { AudioService } from "../src/server/context-layer/audio";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import type {
  AudioFutureCandidate,
  AudioProvider,
  AudioTranscript,
} from "../src/shared/audio";
import type { Actor } from "../src/shared/types";
import type { MemoryPayload } from "../src/shared/context-layer";

// Synthetic provider candidates through the actual submission pipeline; not a live model run.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-audio-candidates",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const scope = "project:synthetic-starbridge";
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'candidate-demo@example.test','unused','合成用户')",
      [owner.ownerId],
    );
    const firstText =
      "合成星桥原型由合成人物甲负责，计划2026-10-16 18:00提交，可打开并走通一条流程。";
    const source: AudioTranscript = {
      model: "synthetic-asr",
      segments: [
        { text: firstText, startMs: 0, endMs: 3000, speakerLabel: "A" },
        {
          text: "演示前不能公开客户名称。",
          startMs: 3000,
          endMs: 5000,
          speakerLabel: "B",
        },
      ],
    };
    const calls = { transcribe: 0, understand: 0 };
    const provider: AudioProvider = {
      understandingModel: "synthetic-candidate-fixture",
      async transcribe() {
        calls.transcribe++;
        return structuredClone(source);
      },
      async understand(t) {
        calls.understand++;
        const text = t.segments[0].text;
        const evidence = { segmentIndex: 0, quote: text };
        const field = (text: string) => ({ text, evidence: { ...evidence } });
        const future: AudioFutureCandidate = {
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
            text.includes("2026-10-19")
              ? "2026-10-19 18:00"
              : "2026-10-16 18:00",
          ),
          strength: { kind: "plan", evidence },
        };
        return {
          events: [
            {
              title: "合成原型安排",
              summary: text,
              evidence: [evidence],
              observations: [
                {
                  kind: "open_loop",
                  subject: "合成星桥",
                  value: "原型交付安排",
                  future,
                },
              ],
            },
            {
              title: "合成保密约束",
              summary: t.segments[1].text,
              evidence: [{ segmentIndex: 1, quote: t.segments[1].text }],
              observations: [
                {
                  kind: "constraint",
                  subject: "演示",
                  value: t.segments[1].text,
                  future: null,
                },
              ],
            },
          ],
        };
      },
    };
    const audio = new AudioService(db, provider);
    const memory = new MemoryService(db);
    const state = new StateService(db);
    const agentA: Actor = {
      ...owner,
      scopes: [scope],
      operations: ["read"],
      clientId: "synthetic-agent-a",
    };
    const agentB: Actor = { ...agentA, clientId: "synthetic-agent-b" };
    const request = { scope, task: "继续准备原型交付检查单", budget: 20000 };
    const job = await audio.ingest(owner, {
      bytes: new Uint8Array([1, 2, 3]),
      filename: "synthetic.wav",
      scope,
      occurredAt: "2026-10-10T09:00:00+08:00",
      sourceTimezone: "+08:00",
      idempotencyKey: "discussion",
    });
    await audio.process(owner, job.id);
    const before = await state.getContext(agentA, request);
    assert(before.content.includes("合成人物甲"));
    const corrected = firstText
      .replaceAll("合成人物甲", "合成人物乙")
      .replaceAll("2026-10-16", "2026-10-19");
    await audio.reviseTranscript(owner, job.id, {
      baseRevision: 1,
      segments: [
        { ...source.segments[0], text: corrected },
        source.segments[1],
      ],
      idempotencyKey: "correct-responsibility-date",
    });
    const rebuilding = await state.getContext(agentB, request);
    assert(!rebuilding.content.includes("合成人物甲"));
    assert(!rebuilding.content.includes("2026-10-16"));
    assert(rebuilding.unknowns.some((message) => message.includes("重算")));
    const result = await audio.process(owner, job.id);
    assert.equal(result.status, "completed");
    const after = await state.getContext(agentB, request);
    assert(after.content.includes("合成人物乙"));
    assert(!after.content.includes("合成人物甲"));
    assert(!after.content.includes("2026-10-16"));
    assert(after.content.includes("不能公开客户名称"));
    assert(!after.unknowns.some((message) => /重算|来源已修订/.test(message)));
    // Consume the returned Context, not a hard-coded latest Memory ID.
    const materials = after.content
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as MemoryPayload);
    const arrangement = materials.find(
      (payload) => payload.kind === "future_item",
    );
    assert(arrangement?.kind === "future_item" && arrangement.terms);
    const reference = arrangement.terms.responsible.entity;
    assert(reference);
    const mention = await memory.getMemory(agentB, reference.objectId);
    assert(mention.payload.kind === "entity");
    assert.equal(mention.payload.label, "合成人物乙");
    assert.equal(mention.payload.identityStatus, "source_local");
    assert.equal(arrangement.terms.time?.instant, "2026-10-19T10:00:00.000Z");
    const preparation = {
      mode: "deterministic_context_consumer",
      recordedResponsibleMention: mention.payload.label,
      responsibilityStatus: arrangement.terms.responsible.attribution,
      date: arrangement.terms.time,
      checklist: [
        arrangement.terms.deliverable,
        arrangement.terms.completionCriterion,
        "演示前不公开客户名称",
      ],
      caveats: after.unknowns,
      businessStatus:
        "open; no delivery or cancellation is inferred from preparation",
    };
    assert.equal(calls.transcribe, 1);
    assert.equal(calls.understand, 2);
    console.log(
      JSON.stringify(
        {
          mode: "synthetic_audio_semantic_candidate_acceptance",
          database: "in_memory",
          externalCalls: 0,
          fixtureProviderCalls: calls,
          stages: { before, rebuilding, after },
          completedLocalPreparation: preparation,
          history: (await audio.history(owner, job.id)).map((version) => ({
            revision: version.revision,
            sourceTimezone: version.sourceTimezone,
            status: version.status,
            processorVersion: version.processorVersion,
          })),
          limitations: [
            "固定合成候选，不证明真实模型识别质量。",
            "人物是来源内提及；归属、现实轮次和变更权威仍未决，Context 保持 partial。",
            "Agent A/B 是只读客户端，检查单由确定性逻辑生成；未配对外部 Agent 或完成真实交付。",
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    await db.close?.();
  }
}
main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : "Synthetic candidate demo failed",
  );
  process.exitCode = 1;
});
