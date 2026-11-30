import { z } from "zod";
import { registerAcceptanceSupportSchema } from "./acceptance-support-command";
import type { AcceptanceSupportCommand } from "./acceptance-support";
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
export type SupportRecoveryBinding = z.infer<typeof bindingSchema>;
const envelopeSchema = z
  .strictObject({
    policyVersion: z.literal("acceptance-support-recovery-1"),
    purpose: z.literal("history_query_only"),
    binding: bindingSchema,
    command: registerAcceptanceSupportSchema,
  })
  .refine((v) => v.command.input.writeEpoch === v.binding.writeEpoch);
export type RecoveryStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;
const prefix = "pcl.acceptance-support-recovery.1:",
  maxBytes = 8192;
const bytes = (s: string) => new TextEncoder().encode(s).length;
export const sameSupportRecoveryCommand = (
  a: AcceptanceSupportCommand,
  b: AcceptanceSupportCommand,
) =>
  JSON.stringify(registerAcceptanceSupportSchema.parse(a)) ===
  JSON.stringify(registerAcceptanceSupportSchema.parse(b));
export function supportRecoveryKey(binding: SupportRecoveryBinding): string {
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
    throw Error("无法读取本页待核对记录，请恢复会话存储后重试。新登记已暂停。");
  }
}
export function readSupportRecovery(
  storage: RecoveryStorage,
  binding: SupportRecoveryBinding,
): AcceptanceSupportCommand | null {
  const key = supportRecoveryKey(binding),
    raw = get(storage, key);
  if (raw === null) return null;
  try {
    if (bytes(raw) > maxBytes) throw Error();
    const value = envelopeSchema.parse(JSON.parse(raw));
    if (supportRecoveryKey(value.binding) !== key) throw Error();
    return value.command;
  } catch {
    throw Error(
      "本页待核对记录不完整或不属于当前入口。记录已保留，新登记已暂停。",
    );
  }
}
export function rememberSupportRecovery(
  storage: RecoveryStorage,
  binding: SupportRecoveryBinding,
  command: AcceptanceSupportCommand,
): AcceptanceSupportCommand {
  const value = envelopeSchema.parse({
      policyVersion: "acceptance-support-recovery-1",
      purpose: "history_query_only",
      binding,
      command,
    }),
    key = supportRecoveryKey(binding),
    raw = JSON.stringify(value);
  if (bytes(raw) > maxBytes)
    throw Error("本次待核对命令超过本页保存容量，未发送登记。");
  const prior = readSupportRecovery(storage, binding);
  if (prior) {
    if (!sameSupportRecoveryCommand(prior, value.command))
      throw Error("本页还有另一待核对命令，不能覆盖或再次登记。");
    return prior;
  }
  let count = 0;
  try {
    if (storage.length > 4096) throw Error();
    for (let i = 0; i < storage.length; i++)
      if (storage.key(i)?.startsWith(prefix)) count++;
  } catch {
    throw Error("无法完整检查本页待核对记录，未发送登记。");
  }
  if (count >= 32)
    throw Error("本页待核对记录已满，未覆盖旧记录，也未发送登记。");
  try {
    storage.setItem(key, raw);
  } catch {
    throw Error(
      "无法保存本次待核对命令，未发送登记。请允许本页会话存储后重试。",
    );
  }
  if (get(storage, key) !== raw)
    throw Error("本次待核对命令未能准确读回，未发送登记。");
  return value.command;
}
export function forgetSupportRecovery(
  storage: RecoveryStorage,
  binding: SupportRecoveryBinding,
  command: AcceptanceSupportCommand,
): void {
  const key = supportRecoveryKey(binding),
    prior = readSupportRecovery(storage, binding);
  if (prior === null) return;
  if (!sameSupportRecoveryCommand(prior, command))
    throw Error("本页待核对命令已变化，旧结果不能清除新定位。");
  try {
    storage.removeItem(key);
  } catch {
    throw Error(
      "已知结果尚不能从本页清除，请恢复会话存储后再核对。新登记已暂停。",
    );
  }
  if (get(storage, key) !== null)
    throw Error("本页待核对定位尚未清除，新登记已暂停。");
}
