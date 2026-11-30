import type { AudioEvidence, AudioTextCandidate } from "../../shared/audio";
import type { EvidenceRef } from "../../shared/context-layer";
import type { Actor } from "../../shared/types";
import type { MemoryService } from "./memory";
import type { AudioFutureCandidate } from "../../shared/audio";
import type { MemoryRef } from "../../shared/context-layer";
import { commitSourceFuture } from "./source-candidates";
interface CandidateContext {
  audioId: string;
  revision: number;
  eventIndex: number;
  observationIndex: number;
  scope: string;
  eventRef: MemoryRef;
  captureIds: string[];
  sourceTimezone: string | null;
  subject: string;
  value: string;
  future: AudioFutureCandidate;
}

/** Audio-specific binding; segment coordinates never stand in for text-source evidence. */
export async function commitAudioFuture(
  memory: MemoryService,
  actor: Actor,
  context: CandidateContext,
): Promise<string[]> {
  const bind = (e: AudioEvidence): EvidenceRef => ({
    captureId: context.captureIds[e.segmentIndex],
    revision: 1,
    quote: e.quote,
  });
  const field = (f: AudioTextCandidate | null) =>
    f ? { ...f, evidence: bind(f.evidence) } : null;
  const f = context.future;
  return commitSourceFuture(memory, actor, {
    prefix: `audio:${context.audioId}:v${context.revision}:event:${context.eventIndex}:observation:${context.observationIndex}`,
    occurrence: `unresolved:${context.audioId}:v${context.revision}:e${context.eventIndex}:o${context.observationIndex}`,
    scope: context.scope,
    eventRef: context.eventRef,
    sourceTimezone: context.sourceTimezone,
    subject: context.subject,
    value: context.value,
    sourceLabel: "录音",
    confidence: {
      band: "low",
      reasons: [
        "转录及语义候选未经事实核验",
        "来源内提及不代表跨来源身份或账户本人",
        "轮次与变更权威未确定；时间按有界规则解释",
      ],
    },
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
}
