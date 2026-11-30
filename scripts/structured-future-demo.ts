import assert from "node:assert/strict";
import { createTestDatabase } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { interpretTime } from "../src/server/context-layer/temporal";
import type { Actor } from "../src/shared/types";
import type {
  EntityRef,
  FutureTerms,
  MemoryPayload,
  MemoryRef,
  MemoryWrite,
} from "../src/shared/context-layer";

// Explicit synthetic candidates, no real transcript, model or external Agent execution.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-structured-demo",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const scope = "project:synthetic-starbridge";
    const confidence = {
      band: "high" as const,
      reasons: ["固定合成候选；不代表真实识别质量"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'structured@example.test','unused','合成用户')",
      [owner.ownerId],
    );
    const memory = new MemoryService(db);
    const state = new StateService(db, {
      now: () => new Date("2026-10-10T03:00:00Z"),
    });
    const ref = (receipt: {
      entityId: string;
      revision: number;
    }): MemoryRef => ({
      objectId: receipt.entityId,
      revision: receipt.revision,
    });
    const at = "2026-10-10T09:00:00+08:00";
    async function capture(streamId: string, text: string, key: string) {
      return memory.ingestCapture(owner, {
        streamId,
        sequence: 0,
        scope,
        text,
        occurredAt: at,
        speaker: "user",
        idempotencyKey: key,
      });
    }
    async function event(
      source: { entityId: string; revision: number },
      text: string,
      key: string,
    ) {
      return memory.commitMemory(owner, {
        scope,
        payload: {
          kind: "event",
          title: "合成来源表达",
          text,
          occurredAt: at,
          attribution: "user",
        },
        sourceRefs: [
          {
            captureId: source.entityId,
            revision: source.revision,
            quote: text,
          },
        ],
        derivedFrom: [],
        idempotencyKey: key,
      });
    }
    const identityText = "合成项目、合成人物甲、合成人物乙的独立身份资料。";
    const identitySource = await capture(
      "identity",
      identityText,
      "identity-source",
    );
    const identityEvent = await event(
      identitySource,
      identityText,
      "identity-event",
    );
    async function entity(
      entityType: "person" | "project",
      label: string,
      key: string,
    ): Promise<EntityRef> {
      const receipt = await memory.commitMemory(owner, {
        scope,
        payload: {
          kind: "entity",
          entityType,
          label,
          epistemicKind: "reported",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: [ref(identityEvent)],
        idempotencyKey: key,
      });
      return { ...ref(receipt), type: "member_ref" };
    }
    const project = await entity("project", "合成星桥", "project");
    const personA = await entity("person", "合成人物甲", "person-a");
    const personB = await entity("person", "合成人物乙", "person-b");
    const original = "合成星桥原型由合成人物甲负责，2026-10-16 18:00 提交。";
    const source = await capture("discussion", original, "discussion-source");
    const discussion = await event(source, original, "discussion-event");
    function candidate(
      person: EntityRef,
      date: string,
      evidence: { entityId: string; revision: number },
      text: string,
      dependency: MemoryRef,
      key: string,
    ): MemoryWrite {
      const fields: FutureTerms = {
        project,
        responsible: { entity: person, attribution: "other" },
        recipient: null,
        deliverable: "可打开的原型",
        completionCriterion: "可打开并走完一条合成流程",
        occurrence: "prototype-round-1",
        strength: "expectation",
        changeAuthority: "agreement_required",
        time: interpretTime({
          expression: date,
          source: {
            captureId: evidence.entityId,
            revision: evidence.revision,
            quote: text,
          },
          timezone: "+08:00",
          anchor: null,
        }),
      };
      return {
        scope,
        payload: {
          kind: "future_item",
          subject: "合成星桥",
          value: "准备原型交付",
          dueAt: fields.time!.instant,
          status: "open",
          epistemicKind: "reported",
          confidence,
          terms: fields,
        },
        sourceRefs: [],
        derivedFrom: [
          dependency,
          { objectId: person.objectId, revision: person.revision },
          { objectId: project.objectId, revision: project.revision },
        ],
        idempotencyKey: key,
      };
    }
    const first = await memory.commitMemory(
      owner,
      candidate(
        personA,
        "2026-10-16 18:00",
        source,
        original,
        ref(discussion),
        "original-future",
      ),
    );
    const agentA: Actor = {
      ...owner,
      scopes: [scope],
      operations: ["read"],
      clientId: "synthetic-agent-a",
    };
    const agentB: Actor = { ...agentA, clientId: "synthetic-agent-b" };
    const request = { scope, task: "准备原型交付检查单", budget: 16000 };
    const before = await state.getContext(agentA, request);
    const correctedText =
      "更正原记录：合成星桥原型由合成人物乙负责，2026-10-19 18:00 提交。";
    const revised = await memory.ingestCapture(owner, {
      captureId: source.entityId,
      baseRevision: 1,
      streamId: "discussion",
      sequence: 0,
      scope,
      text: correctedText,
      occurredAt: at,
      speaker: "user",
      idempotencyKey: "correct-source",
    });
    const rebuilding = await state.getContext(agentB, request);
    assert(!rebuilding.content.includes("2026-10-16"));
    assert(
      rebuilding.unknowns.some((message) => message.includes("来源已修订")),
    );
    const correctionEvent = await event(
      revised,
      correctedText,
      "correction-event",
    );
    const correction = candidate(
      personB,
      "2026-10-19 18:00",
      revised,
      correctedText,
      ref(correctionEvent),
      "corrected-future",
    );
    correction.transition = { kind: "source_correction", prior: ref(first) };
    const latest = await memory.commitMemory(owner, correction);
    const after = await state.getContext(agentB, request);
    assert.equal(after.coverage, "ready");
    assert(!after.content.includes("2026-10-16"));
    assert(
      after.selectedRefs.some(
        (reference) => reference.objectId === latest.entityId,
      ),
    );
    // A deterministic consumer actually reads the new Context, then completes a local preparation artifact.
    const lines = after.content
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as MemoryPayload);
    const arrangement = lines.find((payload) => payload.kind === "future_item");
    assert(arrangement?.kind === "future_item" && arrangement.terms);
    const responsibleId = arrangement.terms.responsible.entity!.objectId;
    assert.equal(responsibleId, personB.objectId);
    const recipient = await memory.getMemory(agentB, responsibleId);
    assert(recipient.payload.kind === "entity");
    const preparation = {
      mode: "deterministic_synthetic_consumer",
      basedOn: ref(latest),
      responsible: recipient.payload.label,
      responsibility: arrangement.terms.responsible.attribution,
      deadline: arrangement.terms.time,
      checklist: ["原型可打开", "完成一条合成流程", "按最新日期准备检查"],
      businessCompletion: "open; preparation does not close the FutureItem",
    };
    assert.equal(preparation.responsible, "合成人物乙");
    assert.equal(preparation.deadline?.instant, "2026-10-19T10:00:00.000Z");
    console.log(
      JSON.stringify(
        {
          mode: "synthetic_structured_correction_acceptance",
          database: "in_memory",
          externalCalls: 0,
          stages: { before, rebuilding, after },
          completedLocalPreparation: preparation,
          correction: (await memory.getMemory(owner, latest.entityId)).payload,
          limitations: [
            "显式固定候选，不证明真实模型能识别人、日期或事项。",
            "Agent A/B 是两个只读客户端；接力结果由确定性消费逻辑生成，未配对外部 Agent。",
            "只完成本机交付准备产物；现实原型交付与结果回流仍未验收。",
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
    error instanceof Error ? error.message : "Synthetic structured demo failed",
  );
  process.exitCode = 1;
});
