import assert from "node:assert/strict";
import { createTestDatabase } from "../src/server/database";
import { AudioService } from "../src/server/context-layer/audio";
import { AudioWorker } from "../src/server/context-layer/audio-worker";
import { StateService } from "../src/server/context-layer/state";
import { InputWaitService } from "../src/server/context-layer/input-wait";
import { ContextService } from "../src/server/context-layer/context";
import type { AudioProvider, AudioTranscript } from "../src/shared/audio";
import type { Actor } from "../src/shared/types";

// Synthetic acceptance only: no file input, credentials, network or persisted personal data.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-correction-demo",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const scope = "project:synthetic-starbridge";
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'correction@example.test','unused','合成演示用户')",
      [owner.ownerId],
    );
    const original: AudioTranscript = {
      model: "synthetic-asr",
      segments: [
        {
          text: "原型由合成人物甲负责，2026-10-16十八点前交付。",
          startMs: 0,
          endMs: 3000,
          speakerLabel: "A",
        },
        {
          text: "演示前不能公开客户名称。",
          startMs: 3000,
          endMs: 5000,
          speakerLabel: "B",
        },
        {
          text: "本轮只做可打开的原型。",
          startMs: 5000,
          endMs: 7000,
          speakerLabel: "A",
        },
      ],
    };
    const calls = { transcribe: 0, understand: 0 };
    const provider: AudioProvider = {
      understandingModel: "synthetic-fixture",
      async transcribe() {
        calls.transcribe++;
        return structuredClone(original);
      },
      async understand(transcript) {
        calls.understand++;
        return {
          events: [
            {
              title: "合成项目讨论",
              summary: transcript.segments.map((s) => s.text).join(" "),
              evidence: transcript.segments.map((s, segmentIndex) => ({
                segmentIndex,
                quote: s.text,
              })),
              observations: transcript.segments.map((s) => ({
                kind: s.text.includes("不能") ? "constraint" : "open_loop",
                subject: "合成星桥项目",
                value: s.text,
              })),
            },
          ],
        };
      },
    };
    const audio = new AudioService(db, provider);
    const worker = new AudioWorker(db, provider);
    const state = new StateService(db);
    const waits = new InputWaitService(db);
    const context = new ContextService(db);
    const agentA: Actor = {
      ownerId: owner.ownerId,
      scopes: [scope],
      operations: ["read"],
      clientId: "synthetic-agent-a",
    };
    const agentB: Actor = { ...agentA, clientId: "synthetic-agent-b" };
    const source = await audio.ingest(owner, {
      bytes: new Uint8Array([1, 2, 3]),
      filename: "synthetic.wav",
      scope,
      occurredAt: "2026-10-10T09:00:00+08:00",
      idempotencyKey: "discussion",
    });
    const initialWait = await waits.create(agentA, {
      scope,
      inputs: [{ audioId: source.id, revision: source.revision }],
    });
    const task = { task: "准备原型交付", scope, budget: 18000 };
    const pending = await context.prepare(agentA, {
      ...task,
      requiredInputs: initialWait.reference,
    });
    assert.equal(pending.status, "processing");
    assert(await worker.processNext());
    const published = await context.prepare(agentA, {
      ...task,
      requiredInputs: initialWait.reference,
    });
    assert(published.status === "prepared");
    const publishedRef = {
      contextId: published.context.contextId,
      freshnessToken: published.context.freshnessToken,
    };
    const before = await state.getContext(agentA, {
      task: "准备原型交付",
      scope,
      budget: 18000,
    });
    const edit = await audio.reviseTranscript(owner, source.id, {
      baseRevision: 1,
      segments: [
        original.segments[1],
        {
          ...original.segments[0],
          text: "更正原记录：原型由合成人物乙负责，2026-10-19十八点前交付。",
        },
      ],
      idempotencyKey: "correct-date-responsibility",
    });
    const rebuilding = await state.getContext(agentB, {
      task: "继续准备原型交付",
      scope,
      budget: 18000,
    });
    assert(!rebuilding.content.includes("合成人物甲"));
    assert(!rebuilding.content.includes("2026-10-16"));
    assert(rebuilding.unknowns.some((message) => message.includes("重算")));
    assert.equal(
      (await context.validate(agentB, publishedRef)).status,
      "stale",
    );
    const superseded = await context.continue(agentB, publishedRef);
    assert.equal(superseded.status, "superseded");
    const correctedWait = await waits.create(agentB, {
      scope,
      inputs: [{ audioId: source.id, revision: edit.revision }],
    });
    assert.equal(
      (
        await context.continue(agentB, {
          ...publishedRef,
          requiredInputs: correctedWait.reference,
        })
      ).status,
      "processing",
    );
    assert(await worker.processNext());
    assert(!(await worker.processNext()));
    await state.processPending(owner.ownerId);
    const after = await state.getContext(agentB, {
      task: "继续准备原型交付",
      scope,
      budget: 18000,
    });
    assert(after.content.includes("合成人物乙"));
    assert(after.content.includes("2026-10-19"));
    assert(after.content.includes("不能公开客户名称"));
    assert(!after.content.includes("合成人物甲"));
    assert(!after.unknowns.some((message) => /重算|来源已修订/.test(message)));
    assert.equal(calls.transcribe, 1);
    assert.equal(calls.understand, 2);
    const invocations = await db.query(
      "SELECT id FROM pcl_audio_invocations WHERE owner_id=$1",
      [owner.ownerId],
    );
    assert.equal(invocations.rows.length, 3);
    const continued = await context.continue(agentB, {
      ...publishedRef,
      requiredInputs: correctedWait.reference,
    });
    assert(continued.status === "prepared");
    assert(continued.context.content.includes("合成人物乙"));
    assert(continued.context.content.includes("2026-10-19"));
    assert(!continued.context.content.includes("合成人物甲"));
    assert.equal(
      (
        await context.validate(agentB, {
          contextId: continued.context.contextId,
          freshnessToken: continued.context.freshnessToken,
        })
      ).status,
      "current",
    );
    const snapshot = await state.getState(agentB, scope);
    console.log(
      JSON.stringify(
        {
          mode: "synthetic_transcript_revision_acceptance",
          database: "in_memory",
          externalProviderCalls: 0,
          fixtureProviderCalls: calls,
          backgroundProcessing: await worker.getProgress(agentB, source.id),
          callUnits: invocations.rows.length,
          budgetBasis: "potentially_sent_requests",
          edit,
          specifiedInputHandoff: {
            beforeProcessing: pending.status,
            oldContextAfterCorrection: "stale",
            oldGeneration: superseded.status,
            correctedGeneration: await waits.inspect(
              agentB,
              correctedWait.reference,
            ),
            agentBPublication: continued.context.inputBoundary,
            agentBContent: continued.context.content,
          },
          stages: {
            before: before.content,
            rebuilding: rebuilding.content,
            after: after.content,
          },
          agentBContinuationInputs: snapshot.entries.map((entry) => ({
            subject: entry.subject,
            value: entry.value,
            confirmation: entry.confirmation,
          })),
          history: (await audio.history(owner, source.id)).map((version) => ({
            revision: version.revision,
            origin: version.transcriptOrigin,
            status: version.status,
            segments: version.transcript?.segments.length,
          })),
          limitations: [
            "Agent A/B 是两个只读客户端身份的合成验收视角，未配对外部客户端。",
            "Provider 由固定合成响应替代，未证明真实语音理解或实际任务执行质量。",
            "日期和责任保留在有来源的文本中；身份确认、日期归一化和按任务语义检索另行验收。",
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
    error instanceof Error ? error.message : "Synthetic correction demo failed",
  );
  process.exitCode = 1;
});
