import { z } from "zod";
import { recordAcceptanceCorrectionSchema } from "./acceptance-interpretation-correction";
import type { RecordAcceptanceCorrection } from "./acceptance-interpretation-correction";
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const bindingSchema = z.strictObject({
  ownerId: identifier,
  datasetId: identifier,
  writeEpoch: z.number().int().min(1).max(2147483646),
});
export type CorrectionRecoveryBinding = z.infer<typeof bindingSchema>;
const envelopeSchema = z
  .strictObject({
    policyVersion: z.literal("acceptance-correction-recovery-1"),
    purpose: z.literal("history_query_only"),
    binding: bindingSchema,
    command: recordAcceptanceCorrectionSchema,
  })
  .refine((v) => v.command.input.writeEpoch === v.binding.writeEpoch);
export type RecoveryStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;
const prefix = "pcl.acceptance-correction-recovery.1:",
  maxBytes = 65536;
const bytes = (s: string) => new TextEncoder().encode(s).length;
export const sameCorrectionRecoveryCommand = (
  a: RecordAcceptanceCorrection,
  b: RecordAcceptanceCorrection,
) =>
  JSON.stringify(recordAcceptanceCorrectionSchema.parse(a)) ===
  JSON.stringify(recordAcceptanceCorrectionSchema.parse(b));
export function correctionRecoveryKey(
  binding: CorrectionRecoveryBinding,
): string {
  const b = bindingSchema.parse(binding);
  return (
    prefix +
    encodeURIComponent(JSON.stringify([b.ownerId, b.datasetId, b.writeEpoch]))
  );
}
function get(storage: RecoveryStorage, key: string) {
  try {
    return storage.getItem(key);
  } catch {
    throw Error(
      "无法读取本页待核对记录，请恢复会话存储后重试。新保存更正报告已暂停。",
    );
  }
}
export function readCorrectionRecovery(
  storage: RecoveryStorage,
  binding: CorrectionRecoveryBinding,
): RecordAcceptanceCorrection | null {
  const key = correctionRecoveryKey(binding),
    raw = get(storage, key);
  if (raw === null) return null;
  try {
    if (bytes(raw) > maxBytes) throw Error();
    const value = envelopeSchema.parse(JSON.parse(raw));
    if (correctionRecoveryKey(value.binding) !== key) throw Error();
    return value.command;
  } catch {
    throw Error(
      "本页待核对记录不完整或不属于当前入口。记录已保留，新保存更正报告已暂停。",
    );
  }
}
export function rememberCorrectionRecovery(
  storage: RecoveryStorage,
  binding: CorrectionRecoveryBinding,
  command: RecordAcceptanceCorrection,
): RecordAcceptanceCorrection {
  const value = envelopeSchema.parse({
      policyVersion: "acceptance-correction-recovery-1",
      purpose: "history_query_only",
      binding,
      command,
    }),
    key = correctionRecoveryKey(binding),
    raw = JSON.stringify(value);
  if (bytes(raw) > maxBytes)
    throw Error("本次待核对命令超过本页保存容量，未发送保存更正报告。");
  const prior = readCorrectionRecovery(storage, binding);
  if (prior) {
    if (!sameCorrectionRecoveryCommand(prior, value.command))
      throw Error("本页还有另一待核对命令，不能覆盖或再次保存更正报告。");
    return prior;
  }
  let count = 0;
  try {
    if (storage.length > 4096) throw Error();
    for (let i = 0; i < storage.length; i++)
      if (storage.key(i)?.startsWith(prefix)) count++;
  } catch {
    throw Error("无法完整检查本页待核对记录，未发送保存更正报告。");
  }
  if (count >= 32)
    throw Error("本页待核对记录已满，未覆盖旧记录，也未发送保存更正报告。");
  try {
    storage.setItem(key, raw);
  } catch {
    throw Error(
      "无法保存本次待核对命令，未发送保存更正报告。请允许本页会话存储后重试。",
    );
  }
  if (get(storage, key) !== raw)
    throw Error("本次待核对命令未能准确读回，未发送保存更正报告。");
  return value.command;
}
export function forgetCorrectionRecovery(
  storage: RecoveryStorage,
  binding: CorrectionRecoveryBinding,
  command: RecordAcceptanceCorrection,
): void {
  const key = correctionRecoveryKey(binding),
    prior = readCorrectionRecovery(storage, binding);
  if (prior === null) return;
  if (!sameCorrectionRecoveryCommand(prior, command))
    throw Error("本页待核对命令已变化，旧结果不能清除新定位。");
  try {
    storage.removeItem(key);
  } catch {
    throw Error(
      "已知结果尚不能从本页清除，请恢复会话存储后再核对。新保存更正报告已暂停。",
    );
  }
  if (get(storage, key) !== null)
    throw Error("本页待核对定位尚未清除，新保存更正报告已暂停。");
}
