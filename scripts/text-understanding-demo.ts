import assert from "node:assert/strict";
import { createTestDatabase } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { TextUnderstandingService } from "../src/server/context-layer/text";
import { ContextService } from "../src/server/context-layer/context";
import { StateService } from "../src/server/context-layer/state";
import { PortabilityService } from "../src/server/context-layer/portability";
import { parseBundle } from "../src/server/context-layer/portable-format";
import type { Actor } from "../src/shared/types";
import type { TextUnderstanding } from "../src/shared/text-understanding";
// Explicitly synthetic raw text and semantic candidates. No Provider, credentials or external call.
async function main() {
  const db = await createTestDatabase();
  try {
    const owner: Actor = {
      ownerId: "synthetic-text-discussion",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,'synthetic-text@example.test','unused','Synthetic')",
      [owner.ownerId],
    );
    const scope = "project:synthetic-text-demo",
      memory = new MemoryService(db),
      text = new TextUnderstandingService(db),
      context = new ContextService(db);
    const original =
      "【合成演示】星桥原型由合成人物甲负责，计划2026-10-16 18:00提交，可打开并走通一条流程。";
    function candidate(value: string): TextUnderstanding {
      const evidence = { quote: value },
        field = (s: string) => ({ text: s, evidence });
      return {
        events: [
          {
            title: "合成项目讨论",
            summary: value,
            evidence: [evidence],
            observations: [
              {
                kind: "open_loop",
                subject: "合成星桥",
                value,
                evidence,
                future: {
                  intent: "arrangement",
                  evidence,
                  project: field("星桥"),
                  responsible: field(
                    value.includes("合成人物乙") ? "合成人物乙" : "合成人物甲",
                  ),
                  recipient: null,
                  deliverable: field("原型"),
                  completionCriterion: field("可打开并走通一条流程"),
                  deadline: field(
                    value.includes("2026-10-19")
                      ? "2026-10-19 18:00"
                      : "2026-10-16 18:00",
                  ),
                  strength: { kind: "plan", evidence },
                },
              },
            ],
          },
        ],
      };
    }
    const captured = await memory.ingestCapture(owner, {
      scope,
      streamId: "synthetic-text",
      sequence: 0,
      text: original,
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: "original",
    });
    const first = await text.apply(owner, {
      captureId: captured.entityId,
      baseRevision: 1,
      writeEpoch: 1,
      model: "synthetic-fixture",
      understanding: candidate(original),
    });
    assert.equal(first.memories.length, 4);
    const agentA: Actor = {
        ownerId: owner.ownerId,
        scopes: [scope],
        operations: ["read"],
        clientId: "synthetic-agent-a",
      },
      agentB = { ...agentA, clientId: "synthetic-agent-b" };
    const published = await context.prepare(agentA, {
      scope,
      task: "准备合成原型",
      budget: 18000,
    });
    assert.equal(published.status, "prepared");
    if (published.status !== "prepared") throw Error("Missing context");
    const ref = {
      contextId: published.context.contextId,
      freshnessToken: published.context.freshnessToken,
    };
    const source = await memory.getCapture(owner, captured.entityId),
      corrected = original
        .replace("合成人物甲", "合成人物乙")
        .replace("2026-10-16", "2026-10-19");
    await memory.ingestCapture(owner, {
      ...source.data,
      captureId: source.id,
      baseRevision: 1,
      text: corrected,
      idempotencyKey: "correct",
    });
    assert.equal((await context.validate(agentB, ref)).status, "stale");
    const rebuilding = await new StateService(db).getContext(agentB, {
      scope,
      task: "继续",
      budget: 18000,
    });
    assert(!rebuilding.content.includes("合成人物甲"));
    assert(!rebuilding.content.includes("2026-10-16"));
    await text.apply(owner, {
      captureId: source.id,
      baseRevision: 2,
      writeEpoch: 1,
      model: "synthetic-fixture",
      understanding: candidate(corrected),
    });
    const continued = await context.continue(agentB, ref);
    assert.equal(continued.status, "prepared");
    if (continued.status !== "prepared") throw Error("Missing updated context");
    assert(continued.context.content.includes("合成人物乙"));
    assert(continued.context.content.includes("2026-10-19"));
    assert(!continued.context.content.includes("合成人物甲"));
    const portable = new PortabilityService(db),
      bundle = await portable.export(owner),
      parsed = parseBundle(bundle, {
        maxRecords: 10000,
        metadataBytes: 16777216,
        mediaBytes: 67108864,
      });
    assert.equal(parsed.manifest.schema_version, 19);
    assert.equal(
      parsed.records.filter((r) => r.type === "pcl_text_interpretations")
        .length,
      2,
    );
    const restore = await portable.restore(owner, bundle);
    assert.equal(restore.status, "verified_isolated");
    assert.equal(restore.active, false);
    await memory.deleteCapture(owner, source.id, "delete");
    assert.equal(
      (await portable.inspect(owner, restore.runId)).status,
      "rejected",
    );
    assert.equal(
      (
        await db.query(
          "SELECT capture_id FROM pcl_text_interpretations WHERE owner_id=$1",
          [owner.ownerId],
        )
      ).rows.length,
      0,
    );
    console.log(
      JSON.stringify({
        status: "passed",
        syntheticOnly: true,
        sourceRevisions: 2,
        oldContext: "stale",
        oldJudgmentExcludedImmediately: true,
        secondReaderContinued: true,
        unresolvedIdentityAndTime: true,
        archiveSchema: parsed.manifest.schema_version,
        restoration: "isolated_only",
        deletionPropagated: true,
        modelCalls: 0,
        publicTextProcessing: false,
        cloudAcceptance: false,
      }),
    );
  } finally {
    await db.close?.();
  }
}
main().catch(() => {
  console.error("Synthetic text interpretation acceptance failed.");
  process.exitCode = 1;
});
