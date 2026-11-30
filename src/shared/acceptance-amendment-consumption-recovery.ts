import { z } from "zod";
import {
  consumeAcceptanceAmendmentSchema,
  type ConsumeAcceptanceAmendment,
} from "./acceptance-amendment-consumption";
import {
  amendmentStoreBindingSchema,
  type AmendmentStoreBinding,
} from "./acceptance-amendment-store-client";
import { sameConsumptionCommand } from "./acceptance-amendment-material-client";
export type ConsumptionStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;
const prefix = "pcl.acceptance-amendment-consumption-recovery.1:";
const record = z
  .strictObject({
    policyVersion: z.literal("acceptance-amendment-consumption-recovery-1"),
    purpose: z.literal("history_query_only"),
    binding: amendmentStoreBindingSchema,
    command: consumeAcceptanceAmendmentSchema,
  })
  .refine(
    (x) =>
      x.binding.writeEpoch === x.command.input.writeEpoch &&
      x.command.future.revision === 1,
  );
const bytes = (s: string) => new TextEncoder().encode(s).length;
const fail = (): never => {
  throw Error(
    "本页修订应用定位无法完整核验，记录已保留，新应用已暂停。请恢复会话存储后重新检查。",
  );
};
export const consumptionRecoveryKey = (binding: AmendmentStoreBinding) => {
  const b = amendmentStoreBindingSchema.parse(binding);
  return (
    prefix +
    encodeURIComponent(JSON.stringify([b.ownerId, b.datasetId, b.writeEpoch]))
  );
};
function inventory(storage: ConsumptionStorage) {
  const length = storage.length,
    keys = new Set<string>(),
    slots = new Map<string, { raw: string; value: z.infer<typeof record> }>();
  if (!Number.isSafeInteger(length) || length < 0 || length > 4096) fail();
  for (let i = 0; i < length; i++) {
    const key = storage.key(i);
    if (key === null || keys.has(key)) return fail();
    keys.add(key);
    if (!key.startsWith(prefix)) continue;
    const raw = storage.getItem(key);
    if (raw === null || bytes(raw) > 8192) return fail();
    const value = record.parse(JSON.parse(raw));
    if (consumptionRecoveryKey(value.binding) !== key) fail();
    slots.set(key, { raw, value });
    if (slots.size > 32) fail();
  }
  if (storage.length !== length) fail();
  return slots;
}
function inspect(storage: ConsumptionStorage, binding: AmendmentStoreBinding) {
  const key = consumptionRecoveryKey(binding),
    all = inventory(storage),
    prior = all.get(key),
    raw = storage.getItem(key);
  if (raw !== (prior?.raw ?? null)) fail();
  return { key, all, prior };
}
export function readConsumptionRecovery(
  storage: ConsumptionStorage,
  binding: AmendmentStoreBinding,
) {
  try {
    return inspect(storage, binding).prior?.value.command ?? null;
  } catch {
    return fail();
  }
}
export function rememberConsumptionRecovery(
  storage: ConsumptionStorage,
  binding: AmendmentStoreBinding,
  command: ConsumeAcceptanceAmendment,
) {
  try {
    const value = record.parse({
      policyVersion: "acceptance-amendment-consumption-recovery-1",
      purpose: "history_query_only",
      binding,
      command,
    });
    const raw = JSON.stringify(value),
      { key, all, prior } = inspect(storage, binding);
    if (
      bytes(raw) > 8192 ||
      (prior
        ? !sameConsumptionCommand(prior.value.command, value.command) ||
          prior.raw !== raw
        : all.size >= 32)
    )
      fail();
    if (!prior) storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) fail();
    const confirmed = inspect(storage, binding).prior;
    if (!confirmed || confirmed.raw !== raw) return fail();
    return confirmed.value.command;
  } catch {
    return fail();
  }
}
export function forgetConsumptionRecovery(
  storage: ConsumptionStorage,
  binding: AmendmentStoreBinding,
  command: ConsumeAcceptanceAmendment,
) {
  try {
    const { key, prior } = inspect(storage, binding);
    if (!prior) return;
    if (!sameConsumptionCommand(prior.value.command, command)) fail();
    storage.removeItem(key);
    if (inspect(storage, binding).prior) fail();
  } catch {
    return fail();
  }
}
