import type { AudioJob, AudioProgress, AudioVersion } from "./audio";
export const nativeAudioLimits = {
  fileBytes: 24_999_999,
  mediaBytes: 64 * 1024 * 1024,
  files: 100,
} as const;
export type NativeAudioSummary = Pick<
  AudioJob,
  | "id"
  | "revision"
  | "scope"
  | "filename"
  | "occurredAt"
  | "sourceTimezone"
  | "status"
  | "processingResult"
> & { progress: AudioProgress };
export interface NativeAudioList {
  records: NativeAudioSummary[];
  nextAfter: string | null;
  usedBytes: number;
  count: number;
  processingConfigured: boolean;
}
export interface NativeAudioDetail {
  audio: AudioJob;
  progress: AudioProgress;
}
export type NativeAudioHistory = Pick<
  AudioVersion,
  "revision" | "transcriptOrigin" | "status" | "recordedAt" | "processingResult"
>;
