import { z } from "zod";
import {
  activationLocatorSchema,
  sameActivationLocator,
  type ActivationLocator,
} from "./activation-workbench";
const activationBindingSchema = z.strictObject({ ownerId: z.uuid() });
type ActivationBinding = z.infer<typeof activationBindingSchema>;
export type ActivationStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;
const prefix = "pcl.prepared-activation-recovery.1:";
const record = z.strictObject({
  policyVersion: z.literal("prepared-activation-recovery-1"),
  purpose: z.literal("history_query_only"),
  binding: activationBindingSchema,
  locator: activationLocatorSchema,
});
const bytes = (s: string) => new TextEncoder().encode(s).length;
const fail = (): never => {
  throw Error(
    "本页正式切换定位无法完整核验，记录已保留，新切换已暂停。请恢复会话存储后重新检查。",
  );
};
export const activationRecoveryKey = (binding: ActivationBinding) => {
  const b = activationBindingSchema.parse(binding);
  return prefix + encodeURIComponent(JSON.stringify([b.ownerId]));
};
function inventory(storage: ActivationStorage) {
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
    if (activationRecoveryKey(value.binding) !== key) fail();
    slots.set(key, { raw, value });
    if (slots.size > 32) fail();
  }
  if (storage.length !== length) fail();
  return slots;
}
function inspect(storage: ActivationStorage, binding: ActivationBinding) {
  const key = activationRecoveryKey(binding),
    all = inventory(storage),
    prior = all.get(key),
    raw = storage.getItem(key);
  if (raw !== (prior?.raw ?? null)) fail();
  return { key, all, prior };
}
export function readActivationRecovery(
  storage: ActivationStorage,
  binding: ActivationBinding,
) {
  try {
    return inspect(storage, binding).prior?.value.locator ?? null;
  } catch {
    return fail();
  }
}
export function rememberActivationRecovery(
  storage: ActivationStorage,
  binding: ActivationBinding,
  locator: ActivationLocator,
) {
  try {
    const value = record.parse({
      policyVersion: "prepared-activation-recovery-1",
      purpose: "history_query_only",
      binding,
      locator,
    });
    const raw = JSON.stringify(value),
      { key, all, prior } = inspect(storage, binding);
    if (
      bytes(raw) > 8192 ||
      (prior
        ? !sameActivationLocator(prior.value.locator, value.locator) ||
          prior.raw !== raw
        : all.size >= 32)
    )
      fail();
    if (!prior) storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) fail();
    const confirmed = inspect(storage, binding).prior;
    if (!confirmed || confirmed.raw !== raw) return fail();
    return confirmed.value.locator;
  } catch {
    return fail();
  }
}
export function forgetActivationRecovery(
  storage: ActivationStorage,
  binding: ActivationBinding,
  locator: ActivationLocator,
) {
  try {
    const { key, prior } = inspect(storage, binding);
    if (!prior) return;
    if (!sameActivationLocator(prior.value.locator, locator)) fail();
    storage.removeItem(key);
    if (inspect(storage, binding).prior) fail();
  } catch {
    return fail();
  }
}
