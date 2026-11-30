import { z } from "zod";
import type { Actor } from "../../shared/types";
import type {
  EvidenceRef,
  MemoryRef,
  Confidence,
} from "../../shared/context-layer";
import type {
  TextInterpretationInput,
  TextInterpretationReceipt,
  TextEvidence,
} from "../../shared/text-understanding";
import type { SourceTextCandidate } from "../../shared/source-candidates";
import type { Database } from "../database";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  lockOwner,
  requireOperation,
} from "./common";
import { MemoryService } from "./memory";
import { commitSourceFuture } from "./source-candidates";
import { validateTextUnderstanding } from "./text-candidates";
import { invalidatePortableCopies } from "./portability-control";
const inputSchema = z.strictObject({
  captureId: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  baseRevision: z.number().int().min(1).max(2147483646),
  writeEpoch: z.number().int().min(1).max(2147483646),
  model: z.string().trim().min(1).max(100),
  understanding: z.unknown(),
});
interface Batch {
  capture_revision: number;
  source_hash: string;
  input_hash: string;
  model: string;
  result_kind: TextInterpretationReceipt["result"];
  memory_refs: MemoryRef[];
  memory_sequence: number;
}
/** Internal atomic submission of untrusted results. No Provider or public endpoint. */
export class TextUnderstandingService {
  constructor(private readonly db: Database) {}
  async apply(
    actor: Actor,
    input: TextInterpretationInput,
  ): Promise<TextInterpretationReceipt> {
    requireOperation(actor, "manage");
    if (actor.clientId || actor.grantId)
      throw new DomainError(
        403,
        "文字解释须由本人受控处理渠道提交。",
        "operation_denied",
      );
    const parsed = inputSchema.parse(input);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "internal_pcl",
        parsed.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      const memory = new MemoryService(tx),
        source = await memory.getCapture(actor, parsed.captureId);
      await authorizeScope(tx, actor, source.scope, "manage");
      if (source.ownerDecision)
        throw new DomainError(
          409,
          "本人核对记录已经结构化登记，不重复模型理解。",
          "owner_decision_managed",
        );
      if (source.audioOrigin || source.data.sourceLocator)
        throw new DomainError(
          409,
          "带音频或时间片段定位的来源须通过整份来源处理。",
          "audio_capture_managed",
        );
      if (source.revision !== parsed.baseRevision)
        throw new DomainError(
          409,
          "原文已有新版本，旧理解未提交。",
          "revision_conflict",
        );
      const result = validateTextUnderstanding(
        parsed.understanding,
        source.data.text,
      );
      const sourceHash = hash(source.data),
        inputHash = hash({
          model: parsed.model,
          policy: "text-candidates-1",
          sourceHash,
          understanding: result,
        });
      const prior = (
        await tx.query<Batch>(
          `SELECT capture_revision,source_hash,input_hash,model,result_kind,memory_refs,memory_sequence FROM pcl_text_interpretations WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND capture_id=$2 AND capture_revision=$3`,
          [actor.ownerId, source.id, source.revision],
        )
      ).rows[0];
      const receipt = (
        r: Batch,
        duplicate: boolean,
      ): TextInterpretationReceipt => ({
        captureId: source.id,
        revision: r.capture_revision,
        policyVersion: "text-candidates-1",
        model: r.model,
        result: r.result_kind,
        memories: r.memory_refs,
        memorySequence: r.memory_sequence,
        duplicate,
      });
      if (prior) {
        if (prior.input_hash !== inputHash || prior.source_hash !== sourceHash)
          throw new DomainError(
            409,
            "此原文版本已有不同解释；新结果未覆盖原批次。",
            "text_interpretation_conflict",
          );
        return receipt(prior, true);
      }
      const refs: MemoryRef[] = [];
      const bind = (e: TextEvidence): EvidenceRef => ({
        captureId: source.id,
        revision: source.revision,
        quote: e.quote,
      });
      const confidence: Confidence = {
        band: "low",
        reasons: [
          "原文与语义候选未经事实核验",
          "来源内提及不代表跨来源身份或账户本人",
          "轮次与变更权威未确定；来源时区缺失不补猜",
        ],
      };
      for (const [index, event] of result.events.entries()) {
        const prefix = `text:${hash([source.id, source.revision])}:event:${index}`;
        const committed = await memory.commitMemory(actor, {
          scope: source.scope,
          payload: {
            kind: "event",
            title: `文字表达：${event.title}`,
            text: `原文中的表达（未经事实核验）：${event.summary}`,
            occurredAt: source.data.occurredAt,
            attribution: "unknown",
          },
          sourceRefs: event.evidence.map(bind),
          derivedFrom: [],
          idempotencyKey: prefix,
        });
        const eventRef = {
          objectId: committed.entityId,
          revision: committed.revision,
        };
        refs.push(eventRef);
        for (const [oi, o] of event.observations.entries()) {
          const op = `${prefix}:observation:${oi}`;
          if (o.kind === "open_loop") {
            const f = o.future ?? {
              intent: "unclear" as const,
              evidence: o.evidence,
              project: null,
              responsible: null,
              recipient: null,
              deliverable: null,
              completionCriterion: null,
              deadline: null,
              strength: null,
            };
            const field = (v: SourceTextCandidate<TextEvidence> | null) =>
              v ? { ...v, evidence: bind(v.evidence) } : null;
            const ids = await commitSourceFuture(memory, actor, {
              prefix: op,
              occurrence: `unresolved:text:${hash([source.id, source.revision])}:e${index}:o${oi}`,
              scope: source.scope,
              eventRef,
              sourceTimezone: null,
              subject: o.subject,
              value: o.value,
              sourceLabel: "文字",
              confidence,
              future: {
                ...f,
                evidence: bind(f.evidence),
                project: field(f.project),
                responsible: field(f.responsible),
                recipient: field(f.recipient),
                deliverable: field(f.deliverable),
                completionCriterion: field(f.completionCriterion),
                deadline: field(f.deadline),
                strength: f.strength
                  ? { ...f.strength, evidence: bind(f.strength.evidence) }
                  : null,
              },
            });
            for (const id of ids) {
              const m = await memory.getMemory(actor, id);
              refs.push({ objectId: m.id, revision: m.revision });
            }
          } else {
            const c = await memory.commitMemory(actor, {
              scope: source.scope,
              payload: {
                kind: "assertion",
                subject: o.subject,
                value: `文字推断（归属未定）：${o.value}`,
                facet: o.kind,
                validFrom: null,
                validUntil: null,
                epistemicKind: "inferred",
                confidence,
              },
              sourceRefs: [],
              derivedFrom: [eventRef],
              idempotencyKey: op,
            });
            refs.push({ objectId: c.entityId, revision: c.revision });
          }
        }
      }
      const head = await lockOwner(tx, actor.ownerId);
      const batch: Batch = {
        capture_revision: source.revision,
        source_hash: sourceHash,
        input_hash: inputHash,
        model: parsed.model,
        result_kind: refs.length ? "memory_created" : "no_memory",
        memory_refs: refs,
        memory_sequence: head.sequence,
      };
      await tx.query(
        `INSERT INTO pcl_text_interpretations(owner_id,dataset_id,capture_id,capture_revision,scope,source_hash,input_hash,model,policy_version,result_kind,understanding,memory_refs,memory_sequence) VALUES($1,${activeDatasetSql},$2,$3,$4,$5,$6,$7,'text-candidates-1',$8,$9::jsonb,$10::jsonb,$11)`,
        [
          actor.ownerId,
          source.id,
          source.revision,
          source.scope,
          sourceHash,
          inputHash,
          parsed.model,
          batch.result_kind,
          JSON.stringify(result),
          JSON.stringify(refs),
          head.sequence,
        ],
      );
      await invalidatePortableCopies(tx, actor.ownerId);
      return receipt(batch, false);
    });
  }
}
