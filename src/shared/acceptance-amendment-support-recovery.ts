import { z } from "zod";
import {
  registerAmendedAcceptanceSupportSchema,
  type RegisterAmendedAcceptanceSupport,
} from "./acceptance-amendment-support";
import {
  amendedSupportClientBindingSchema,
  type AmendedSupportClientBinding,
  sameAmendedValue,
} from "./acceptance-amendment-support-client";
export type AmendedRecoveryStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;
const prefix = "pcl.acceptance-amendment-support-recovery.1:";
const envelope = z
  .strictObject({
    policyVersion: z.literal("acceptance-amendment-support-recovery-1"),
    purpose: z.literal("history_query_only"),
    binding: amendedSupportClientBindingSchema,
    command: registerAmendedAcceptanceSupportSchema,
  })
  .refine((x) => x.binding.writeEpoch === x.command.input.writeEpoch);
const bytes = (s: string) => new TextEncoder().encode(s).length;
const fail = (): never => {
  throw Error(
    "本页待核对记录无法完整核验，记录已保留，新登记已暂停。请恢复会话存储后重新检查。",
  );
};
export function amendedRecoveryKey(binding: AmendedSupportClientBinding) {
  const b = amendedSupportClientBindingSchema.parse(binding);
  return (
    prefix +
    encodeURIComponent(JSON.stringify([b.ownerId, b.datasetId, b.writeEpoch]))
  );
}
export const sameAmendedRecoveryCommand = (
  a: RegisterAmendedAcceptanceSupport,
  b: RegisterAmendedAcceptanceSupport,
) =>
  sameAmendedValue(
    registerAmendedAcceptanceSupportSchema.parse(a),
    registerAmendedAcceptanceSupportSchema.parse(b),
  );
function inventory(storage: AmendedRecoveryStorage) {
  try {
    const length = storage.length,
      keys = new Set<string>(),
      slots = new Map<string, z.infer<typeof envelope>>();
    if (length > 4096) return fail();
    for (let i = 0; i < length; i++) {
      const key = storage.key(i);
      if (key === null || keys.has(key)) return fail();
      keys.add(key);
      if (!key.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (raw === null || bytes(raw) > 8192) return fail();
      const value = envelope.parse(JSON.parse(raw));
      if (amendedRecoveryKey(value.binding) !== key) return fail();
      slots.set(key, value);
      if (slots.size > 32) return fail();
    }
    if (storage.length !== length) return fail();
    return slots;
  } catch {
    return fail();
  }
}
export function readAmendedRecovery(
  storage: AmendedRecoveryStorage,
  binding: AmendedSupportClientBinding,
) {
  const key = amendedRecoveryKey(binding),
    all = inventory(storage);
  try {
    const raw = storage.getItem(key),
      entry = all.get(key);
    if ((raw === null) !== !entry) return fail();
    if (
      raw !== null &&
      (!entry || !sameAmendedValue(envelope.parse(JSON.parse(raw)), entry))
    )
      return fail();
    return entry?.command ?? null;
  } catch {
    return fail();
  }
}
export function rememberAmendedRecovery(
  storage: AmendedRecoveryStorage,
  binding: AmendedSupportClientBinding,
  command: RegisterAmendedAcceptanceSupport,
) {
  const value = envelope.parse({
    policyVersion: "acceptance-amendment-support-recovery-1",
    purpose: "history_query_only",
    binding,
    command,
  });
  const key = amendedRecoveryKey(binding),
    raw = JSON.stringify(value),
    all = inventory(storage),
    prior = all.get(key);
  if (bytes(raw) > 8192) throw Error("本次命令超过本页保存容量，未发送登记。");
  if (prior) {
    if (!sameAmendedRecoveryCommand(prior.command, value.command))
      throw Error("本页还有另一待核对命令，不能覆盖或再次登记。");
    // A prior record is reusable only after this invocation's exact readback.
    if (storage.getItem(key) !== raw) return fail();
    return prior.command;
  }
  if (all.size >= 32) return fail();
  try {
    storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) return fail();
    const confirmed = inventory(storage).get(key);
    if (
      !confirmed ||
      !sameAmendedRecoveryCommand(confirmed.command, value.command)
    )
      return fail();
    return confirmed.command;
  } catch {
    return fail();
  }
}
export function forgetAmendedRecovery(
  storage: AmendedRecoveryStorage,
  binding: AmendedSupportClientBinding,
  command: RegisterAmendedAcceptanceSupport,
) {
  const key = amendedRecoveryKey(binding),
    prior = inventory(storage).get(key);
  if (!prior) return;
  if (!sameAmendedRecoveryCommand(prior.command, command))
    throw Error("本页命令已变化，旧结果不能清除新的待核对记录。");
  try {
    storage.removeItem(key);
    if (storage.getItem(key) !== null) return fail();
    inventory(storage);
  } catch {
    return fail();
  }
}
