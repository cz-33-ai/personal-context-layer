import type {
  SourceFutureCandidate,
  SourceTextCandidate,
} from "../../shared/source-candidates";
import type {
  Confidence,
  EntityRef,
  EvidenceRef,
  FutureTerms,
  MemoryRef,
} from "../../shared/context-layer";
import type { Actor } from "../../shared/types";
import { MemoryService } from "./memory";
import { interpretTime } from "./temporal";

interface CandidateContext {
  prefix: string;
  occurrence: string;
  scope: string;
  eventRef: MemoryRef;
  sourceTimezone: string | null;
  subject: string;
  value: string;
  sourceLabel: "文字" | "录音";
  confidence: Confidence;
  future: SourceFutureCandidate<EvidenceRef>;
}

/** No name is a cross-source identity decision or evidence of the account user's role. */
function namedMention(text: string): boolean {
  return !/^(我|我们|本人|用户|你|您|你们|他|她|它|他们|她们|这个项目|该项目|那个项目|本项目|项目|i|me|we|us|you|he|she|they|user|this project|the project|[A-Z])$/i.test(
    text.trim(),
  );
}

/** Call only in the source-version-locked transaction after source-specific validation. */
export async function commitSourceFuture(
  memory: MemoryService,
  actor: Actor,
  context: CandidateContext,
): Promise<string[]> {
  const { future } = context;
  const prefix = context.prefix;
  const ids: string[] = [];
  const confidence = context.confidence;
  async function localEntity(
    field: SourceTextCandidate<EvidenceRef> | null,
    entityType: "person" | "project",
    role: string,
  ): Promise<EntityRef | null> {
    if (!field || !namedMention(field.text)) return null;
    const receipt = await memory.commitMemory(actor, {
      scope: context.scope,
      payload: {
        kind: "entity",
        entityType,
        label: field.text,
        identityStatus: "source_local",
        mention: field.evidence,
        epistemicKind: "inferred",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [context.eventRef],
      idempotencyKey: `${prefix}:${role}`,
    });
    ids.push(receipt.entityId);
    return {
      type: "member_ref",
      objectId: receipt.entityId,
      revision: receipt.revision,
    };
  }
  const project = await localEntity(future.project, "project", "project");
  const responsible = await localEntity(
    future.responsible,
    "person",
    "responsible",
  );
  const recipient = await localEntity(future.recipient, "person", "recipient");
  let time: FutureTerms["time"] = null;
  if (future.deadline) {
    const source = future.deadline.evidence;
    const event = await memory.getMemory(actor, context.eventRef.objectId);
    let anchor: MemoryRef | null = null;
    let anchorTime: string | null = null;
    if (event.payload.kind === "event" && event.payload.occurredAt) {
      const times = await Promise.all(
        event.sourceRefs.map(
          async (ref) =>
            (await memory.getCapture(actor, ref.captureId)).data.occurredAt,
        ),
      );
      const eventTime = event.payload.occurredAt;
      if (
        times.every(
          (value) => value && Date.parse(value) === Date.parse(eventTime),
        )
      ) {
        anchor = context.eventRef;
        anchorTime = eventTime;
      }
    }
    time = interpretTime(
      {
        expression: future.deadline.text,
        source,
        timezone: context.sourceTimezone,
        anchor,
      },
      anchorTime,
    );
  }
  const terms: FutureTerms = {
    project,
    responsible: { entity: responsible, attribution: "unresolved" },
    recipient,
    deliverable: future.deliverable?.text ?? null,
    completionCriterion: future.completionCriterion?.text ?? null,
    occurrence: context.occurrence,
    occurrenceStatus: "unresolved",
    strength: future.strength?.kind ?? "unresolved",
    changeAuthority: "unresolved",
    time,
  };
  const derivedFrom: MemoryRef[] = [
    context.eventRef,
    ...[project, responsible, recipient]
      .filter((ref): ref is EntityRef => ref !== null)
      .map(({ objectId, revision }) => ({ objectId, revision })),
  ];
  const isArrangement =
    future.intent === "arrangement" && future.strength !== null;
  const receipt = await memory.commitMemory(actor, {
    scope: context.scope,
    payload: isArrangement
      ? {
          kind: "future_item",
          subject: context.subject,
          value: `${context.sourceLabel}推断（归属与轮次未定）：${context.value}`,
          status: "open",
          dueAt: time?.instant ?? null,
          terms,
          epistemicKind: "inferred",
          confidence,
        }
      : {
          kind: "assertion",
          subject: context.subject,
          facet: "fact",
          value: `未成立的事项提议：${context.value}`,
          futureProposal: {
            intent: future.intent === "change" ? "change" : "unclear",
            status:
              future.intent === "change"
                ? "needs_target"
                : "needs_classification",
            terms,
            reasons: [
              future.intent === "change"
                ? "未提供可核验的同轮事项目标；原约定未修改"
                : "事项意图或约束强度尚未确定，不作为开放义务",
            ],
          },
          validFrom: null,
          validUntil: null,
          epistemicKind: "inferred",
          confidence,
        },
    sourceRefs: [],
    derivedFrom,
    idempotencyKey: prefix,
  });
  ids.push(receipt.entityId);
  return ids;
}
