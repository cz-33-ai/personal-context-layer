import assert from "node:assert/strict";
import { createTestDatabase } from "../src/server/database";
import { AudioService } from "../src/server/context-layer/audio";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { ContextService } from "../src/server/context-layer/context";
import { CompletionService } from "../src/server/context-layer/completion";
import { OutcomeService } from "../src/server/context-layer/outcomes";
import { interpretTime } from "../src/server/context-layer/temporal";
import type { AudioProvider } from "../src/shared/audio";
import type { Actor } from "../src/shared/types";
import type {
  EntityRef,
  FutureTerms,
  MemoryPayload,
  MemoryRef,
} from "../src/shared/context-layer";

// Explicit synthetic owner inputs and fixed provider; no live model or external Agent.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-target-review",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const scope = "project:synthetic-starbridge";
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'target-demo@example.test','unused','合成用户')",
      [owner.ownerId],
    );
    const memory = new MemoryService(db);
    const state = new StateService(db);
    const publication = new ContextService(db);
    const confidence = { band: "high" as const, reasons: ["显式合成输入"] };
    const ref = (r: { entityId: string; revision: number }): MemoryRef => ({
      objectId: r.entityId,
      revision: r.revision,
    });
    let sequence = 0;
    async function event(text: string) {
      const key = `synthetic-${++sequence}`;
      const cap = await memory.ingestCapture(owner, {
        scope,
        text,
        streamId: key,
        sequence: 0,
        occurredAt: "2026-10-10T09:00:00+08:00",
        speaker: "user",
        idempotencyKey: `${key}-capture`,
      });
      const source = {
        captureId: cap.entityId,
        revision: cap.revision,
        quote: text,
      };
      const receipt = await memory.commitMemory(owner, {
        scope,
        payload: {
          kind: "event",
          title: "合成表达",
          text,
          attribution: "user",
          occurredAt: "2026-10-10T09:00:00+08:00",
        },
        sourceRefs: [source],
        derivedFrom: [],
        idempotencyKey: `${key}-event`,
      });
      return { ref: ref(receipt), source };
    }
    const identity = await event("合成星桥和合成人物甲的独立身份资料。");
    async function entity(
      entityType: "person" | "project",
      label: string,
    ): Promise<EntityRef> {
      return {
        ...ref(
          await memory.commitMemory(owner, {
            scope,
            payload: {
              kind: "entity",
              entityType,
              label,
              epistemicKind: "reported",
              confidence,
            },
            sourceRefs: [],
            derivedFrom: [identity.ref],
            idempotencyKey: `entity-${entityType}`,
          }),
        ),
        type: "member_ref",
      };
    }
    const person = await entity("person", "合成人物甲");
    const project = await entity("project", "合成星桥");
    async function future(occurrence: string) {
      const source = await event(
        `我计划在 2026-10-16 18:00 交付 ${occurrence} 的原型，完成证据采用本人报告。`,
      );
      const terms: FutureTerms = {
        project,
        responsible: { entity: person, attribution: "self" },
        recipient: null,
        deliverable: "可打开的原型",
        completionCriterion: "完成一条合成流程",
        completionEvidence: "user_report",
        occurrence,
        strength: "plan",
        changeAuthority: "self",
        time: interpretTime({
          expression: "2026-10-16 18:00",
          source: source.source,
          timezone: "+08:00",
          anchor: null,
        }),
      };
      return ref(
        await memory.commitMemory(owner, {
          scope,
          payload: {
            kind: "future_item",
            subject: "合成星桥",
            value: source.source.quote,
            dueAt: terms.time!.instant,
            status: "open",
            epistemicKind: "reported",
            confidence,
            terms,
          },
          sourceRefs: [],
          derivedFrom: [
            source.ref,
            { objectId: person.objectId, revision: person.revision },
            { objectId: project.objectId, revision: project.revision },
          ],
          idempotencyKey: `future-${occurrence}`,
        }),
      );
    }
    const selected = await future("prototype-round-1");
    const other = await future("prototype-round-2");
    const text = "改到周三。";
    const evidence = { segmentIndex: 0, quote: text };
    const provider: AudioProvider = {
      understandingModel: "synthetic-target-provider",
      async transcribe() {
        return {
          model: "synthetic-asr",
          segments: [{ text, startMs: 0, endMs: 1000, speakerLabel: "A" }],
        };
      },
      async understand() {
        return {
          events: [
            {
              title: "日期变化待定位",
              summary: text,
              evidence: [evidence],
              observations: [
                {
                  kind: "open_loop",
                  subject: "日期变化待定位",
                  value: text,
                  future: {
                    intent: "change",
                    evidence,
                    project: null,
                    responsible: null,
                    recipient: null,
                    deliverable: null,
                    completionCriterion: null,
                    strength: null,
                    deadline: { text: "周三", evidence },
                  },
                },
              ],
            },
          ],
        };
      },
    };
    const audio = new AudioService(db, provider);
    const job = await audio.ingest(owner, {
      scope,
      bytes: new Uint8Array([1, 2, 3]),
      filename: "synthetic.wav",
      occurredAt: "2026-10-10T09:00:00+08:00",
      sourceTimezone: "+08:00",
      idempotencyKey: "ambiguous-change",
    });
    const completed = await audio.process(owner, job.id);
    const generated = await Promise.all(
      completed.memoryIds.map((id) => memory.getMemory(owner, id)),
    );
    const proposal = generated.find(
      (row) =>
        row.payload.kind === "assertion" &&
        row.payload.futureProposal?.status === "needs_target",
    );
    assert(proposal);
    const user = await event(
      "选择 prototype-round-1 这一事项，改到 2026-10-19 18:00。",
    );
    const agentB: Actor = {
      ...owner,
      scopes: [scope],
      operations: ["read", "propose"],
      clientId: "synthetic-agent-b",
    };
    const request = { scope, task: "继续完成原型准备检查单", budget: 16000 };
    const before = await state.getContext(agentB, request);
    const publishedBefore = await publication.prepare(agentB, request);
    assert(publishedBefore.status === "prepared");
    const oldReference = {
      contextId: publishedBefore.context.contextId,
      freshnessToken: publishedBefore.context.freshnessToken,
    };
    assert.equal(
      (await publication.validate(agentB, oldReference)).status,
      "current",
    );
    const review = await memory.reviewFutureTargets(agentB, {
      scope,
      proposal: { objectId: proposal.id, revision: proposal.revision },
    });
    assert.equal(review.candidates.length, 2);
    assert.equal(review.selection, "explicit_target_required");
    const receipt = await memory.resolveFutureDeadline(owner, {
      scope,
      proposal: review.proposal,
      reviewToken: review.token,
      target: selected,
      mode: "real_change",
      userEvent: user.ref,
      time: {
        expression: "2026-10-19 18:00",
        source: user.source,
        timezone: "+08:00",
        anchor: null,
      },
      idempotencyKey: "explicit-date-resolution",
    });
    const after = await state.getContext(agentB, request);
    const oldValidation = await publication.validate(agentB, oldReference);
    assert.equal(oldValidation.status, "stale");
    const continued = await publication.continue(agentB, oldReference);
    assert(continued.status === "prepared");
    assert(!after.selectedRefs.some((r) => r.objectId === proposal.id));
    assert.equal((await memory.getMemory(owner, other.objectId)).revision, 1);
    const payloads = continued.context.content
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as MemoryPayload);
    const current = payloads.find(
      (p) =>
        p.kind === "future_item" && p.terms?.occurrence === "prototype-round-1",
    );
    assert(current?.kind === "future_item" && current.terms);
    const preparation = {
      mode: "deterministic_synthetic_consumer",
      basedOn: ref(receipt.result),
      deadline: current.terms.time?.instant,
      checklist: [current.terms.deliverable, current.terms.completionCriterion],
    };
    assert.equal(preparation.deadline, "2026-10-19T10:00:00.000Z");
    assert.equal(after.coverage, "partial");
    assert(after.unknowns.some((message) => message.includes("说话人")));
    assert(
      !after.unknowns.some((message) => message.includes("目标或意图未定")),
    );
    const outcomes = new OutcomeService(db);
    const preparationRef = {
      contextId: continued.context.contextId,
      freshnessToken: continued.context.freshnessToken,
    };
    const outcome = await outcomes.record(agentB, {
      scope,
      context: preparationRef,
      target: preparation.basedOn,
      operationId: "synthetic-preparation-1",
      kind: "generated_artifact",
      artifact: {
        title: "合成原型准备检查单",
        text: JSON.stringify(preparation),
      },
      idempotencyKey: "synthetic-preparation-result",
    });
    const resultContext = await publication.continue(agentB, preparationRef);
    assert(resultContext.status === "prepared");
    assert.equal(resultContext.context.outcomes[0].validity, "current");
    const resultRef = {
      contextId: resultContext.context.contextId,
      freshnessToken: resultContext.context.freshnessToken,
    };
    const artifactReview = await outcomes.review(owner, {
      scope,
      outcomeId: outcome.outcomeId,
      baseRevision: 1,
      context: resultRef,
      decision: "accept_artifact",
      note: "检查单通过合成核对；现实原型交付尚未完成。",
      idempotencyKey: "synthetic-artifact-review",
    });
    const reviewedContext = await publication.continue(agentB, resultRef);
    assert(reviewedContext.status === "prepared");
    assert.equal(
      reviewedContext.context.outcomes[0].reviewDecision,
      "accept_artifact",
    );
    assert.equal(reviewedContext.context.outcomes[0].completionEffect, "none");
    assert.equal(
      (await memory.getMemory(owner, selected.objectId)).payload.kind,
      "future_item",
    );
    const reviewedRef = {
      contextId: reviewedContext.context.contextId,
      freshnessToken: reviewedContext.context.freshnessToken,
    };
    const completion = await new CompletionService(db).report(owner, {
      assessment: "criterion_fulfilled",
      scope,
      context: reviewedRef,
      target: ref(receipt.result),
      criterion: current.terms.completionCriterion!,
      statement: "本人报告已打开并走通本次合成流程。",
      operationId: "synthetic-operation-completed",
      idempotencyKey: "synthetic-completion",
    });
    const closedContext = await publication.continue(agentB, reviewedRef);
    assert(closedContext.status === "prepared");
    assert.equal(
      closedContext.context.closedItems[0].evidenceKind,
      "user_report",
    );
    assert.equal(
      closedContext.context.closedItems[0].independentVerification,
      false,
    );
    assert.equal(
      closedContext.context.outcomes[0].validity,
      "target_completed",
    );
    // Withdrawing the original proposal's audio also invalidates the resolved result.
    await audio.reviseTranscript(owner, job.id, {
      baseRevision: 1,
      segments: [],
      idempotencyKey: "withdraw-change-source",
    });
    const withdrawn = await state.getContext(agentB, request);
    const newReference = {
      contextId: closedContext.context.contextId,
      freshnessToken: closedContext.context.freshnessToken,
    };
    const withdrawalValidation = await publication.validate(
      agentB,
      newReference,
    );
    assert.equal(withdrawalValidation.status, "stale");
    const afterWithdrawal = await publication.continue(agentB, newReference);
    assert(afterWithdrawal.status === "prepared");
    assert.equal(afterWithdrawal.context.outcomes[0].validity, "needs_recheck");
    assert.equal(afterWithdrawal.context.outcomes[0].artifact, undefined);
    assert.equal(afterWithdrawal.context.closedItems.length, 0);
    assert(
      !afterWithdrawal.context.selectedRefs.some(
        (r) => r.objectId === selected.objectId,
      ),
    );
    assert(
      !withdrawn.selectedRefs.some((r) => r.objectId === selected.objectId),
    );
    assert(withdrawn.selectedRefs.some((r) => r.objectId === other.objectId));
    console.log(
      JSON.stringify(
        {
          mode: "synthetic_target_resolution_acceptance",
          database: "in_memory",
          externalCalls: 0,
          stages: { before, after, withdrawn },
          publication: {
            before: publishedBefore.context,
            oldValidation,
            continued: continued.context,
            withdrawalValidation,
            afterWithdrawal: afterWithdrawal.context,
          },
          review: {
            complete: review.complete,
            candidates: review.candidates.map((r) => ({
              objectId: r.id,
              revision: r.revision,
            })),
            selection: review.selection,
          },
          completedLocalPreparation: preparation,
          completionFeedback: {
            receipt: completion,
            beforeWithdrawal: closedContext.context.closedItems,
            afterWithdrawal: afterWithdrawal.context.closedItems,
          },
          artifactFeedback: {
            outcome,
            artifactReview,
            result: resultContext.context.outcomes,
            reviewed: reviewedContext.context.outcomes,
            withdrawn: afterWithdrawal.context.outcomes,
          },
          limitations: [
            "身份与原事项由显式合成输入建立；没有自动同名匹配。",
            "Agent B 为 read/propose 客户端和确定性消费程序，未连接外部 Agent。",
            "真实识别、混合条件分类、协议同意与现实交付仍待验收。",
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
    error instanceof Error ? error.stack : "Synthetic target demo failed",
  );
  process.exitCode = 1;
});
