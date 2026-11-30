import type { SourceFutureCandidate } from "./source-candidates";
import type { MemoryRef } from "./context-layer";
export interface TextEvidence {
  quote: string;
}
export interface TextUnderstanding {
  events: Array<{
    title: string;
    summary: string;
    evidence: TextEvidence[];
    observations: Array<{
      kind: "fact" | "project_phase" | "constraint" | "open_loop";
      subject: string;
      value: string;
      evidence: TextEvidence;
      future: SourceFutureCandidate<TextEvidence> | null;
    }>;
  }>;
}
export interface TextInterpretationInput {
  captureId: string;
  baseRevision: number;
  writeEpoch: number;
  model: string;
  understanding: TextUnderstanding;
}
export interface TextInterpretationReceipt {
  captureId: string;
  revision: number;
  policyVersion: "text-candidates-1";
  model: string;
  result: "memory_created" | "no_memory";
  memories: MemoryRef[];
  memorySequence: number;
  duplicate: boolean;
}

/** Untrusted text-only adapter. No source identifiers or account authority. */
export interface TextProvider {
  understandingModel: string;
  understand(input: {
    text: string;
    occurredAt: string | null;
  }): Promise<TextUnderstanding>;
}
export interface TextProgress {
  captureId: string;
  revision: number;
  status:
    | "saved"
    | "processing"
    | "processed"
    | "no_memory"
    | "deferred"
    | "retry_scheduled"
    | "failed";
  reason: string | null;
  resumeAt: string | null;
}
