import type {
  SourceFutureCandidate,
  SourceTextCandidate,
} from "./source-candidates";
/** Versioned bounded-audio contracts. Speaker labels never establish user identity. */
export interface AudioInput {
  bytes: Uint8Array;
  filename: string;
  scope: string;
  occurredAt: string | null;
  idempotencyKey: string;
  sourceTimezone?: string | null;
}

export interface AudioTranscript {
  model: string;
  segments: Array<{
    text: string;
    startMs: number;
    endMs: number;
    speakerLabel: string | null;
  }>;
}

export interface AudioEvidence {
  segmentIndex: number;
  quote: string;
}
export type AudioTextCandidate = SourceTextCandidate<AudioEvidence>;
/** Untrusted literal fields, never database references. */
export type AudioFutureCandidate = SourceFutureCandidate<AudioEvidence>;
export interface AudioUnderstanding {
  events: Array<{
    title: string;
    summary: string;
    evidence: Array<{ segmentIndex: number; quote: string }>;
    observations: Array<{
      kind: "fact" | "project_phase" | "constraint" | "open_loop";
      subject: string;
      value: string;
      future?: AudioFutureCandidate | null;
    }>;
  }>;
}

export interface AudioProvider {
  /** Configured model identity for provenance; custom providers may leave it unknown. */
  readonly understandingModel?: string;
  transcribe(
    input: Pick<AudioInput, "bytes" | "filename">,
  ): Promise<AudioTranscript>;
  understand(transcript: AudioTranscript): Promise<AudioUnderstanding>;
}

export interface AudioJob {
  id: string;
  revision: number;
  transcriptOrigin: "provider" | "user";
  scope: string;
  filename: string;
  occurredAt: string | null;
  sourceTimezone: string | null;
  status: "queued" | "processing" | "failed" | "completed" | "withdrawn";
  attempts: number;
  processorVersion: string;
  understandingModel: string | null;
  errorCode: string | null;
  transcript: AudioTranscript | null;
  understanding: AudioUnderstanding | null;
  captureIds: string[];
  memoryIds: string[];
  processingResult: "memory_created" | "no_memory" | "no_usable_audio" | null;
}

export interface TranscriptRevisionInput {
  baseRevision: number;
  segments: AudioTranscript["segments"];
  idempotencyKey: string;
}

export interface AudioRevisionReceipt {
  audioId: string;
  revision: number;
  memorySequence: number;
  changed: boolean;
  duplicate: boolean;
}

export interface AudioVersion extends Omit<
  AudioJob,
  "scope" | "filename" | "occurredAt"
> {
  recordedAt: string;
}

/** Current-source progress, not an immutable input-wait receipt or a completion claim. */
export interface AudioProgress {
  audioId: string;
  revision: number;
  status:
    | "saved"
    | "processing"
    | "deferred"
    | "retry_scheduled"
    | "processed"
    | "no_memory"
    | "no_usable_audio"
    | "failed"
    | "withdrawn";
  reason: string | null;
  resumeAt: string | null;
}
