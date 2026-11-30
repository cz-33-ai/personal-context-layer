import { z } from "zod";
import {
  amendmentStoreLocatorSchema,
  type AmendmentStoreLocator,
} from "./acceptance-amendment-store-locator";
import {
  amendmentStoreBindingSchema,
  sameStoreLocator,
  type AmendmentStoreBinding,
} from "./acceptance-amendment-store-client";
export type StoreLocatorStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;
const prefix = "pcl.acceptance-amendment-store-locator-recovery.1:";
const record = z
  .strictObject({
    policyVersion: z.literal("acceptance-amendment-store-locator-recovery-1"),
    purpose: z.literal("history_query_only"),
    binding: amendmentStoreBindingSchema,
    locator: amendmentStoreLocatorSchema,
  })
  .refine((x) => x.binding.writeEpoch === x.locator.writeEpoch);
const bytes = (s: string) => new TextEncoder().encode(s).length;
const fail = (): never => {
  throw Error(
    "本页材料保存定位无法完整核验，记录已保留，新保存已暂停。请恢复会话存储后重新检查。",
  );
};
export const storeLocatorRecoveryKey = (binding: AmendmentStoreBinding) => {
  const b = amendmentStoreBindingSchema.parse(binding);
  return (
    prefix +
    encodeURIComponent(JSON.stringify([b.ownerId, b.datasetId, b.writeEpoch]))
  );
};
function inventory(storage: StoreLocatorStorage) {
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
    if (storeLocatorRecoveryKey(value.binding) !== key) fail();
    slots.set(key, { raw, value });
    if (slots.size > 32) fail();
  }
  if (storage.length !== length) fail();
  return slots;
}
function inspect(storage: StoreLocatorStorage, binding: AmendmentStoreBinding) {
  const key = storeLocatorRecoveryKey(binding),
    all = inventory(storage),
    prior = all.get(key),
    raw = storage.getItem(key);
  if (raw !== (prior?.raw ?? null)) fail();
  return { key, all, prior };
}
export function readStoreLocatorRecovery(
  storage: StoreLocatorStorage,
  binding: AmendmentStoreBinding,
) {
  try {
    return inspect(storage, binding).prior?.value.locator ?? null;
  } catch {
    return fail();
  }
}
export function rememberStoreLocatorRecovery(
  storage: StoreLocatorStorage,
  binding: AmendmentStoreBinding,
  locator: AmendmentStoreLocator,
) {
  try {
    const value = record.parse({
      policyVersion: "acceptance-amendment-store-locator-recovery-1",
      purpose: "history_query_only",
      binding,
      locator,
    });
    const raw = JSON.stringify(value),
      { key, all, prior } = inspect(storage, binding);
    if (
      bytes(raw) > 8192 ||
      (prior
        ? !sameStoreLocator(prior.value.locator, value.locator) ||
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
export function forgetStoreLocatorRecovery(
  storage: StoreLocatorStorage,
  binding: AmendmentStoreBinding,
  locator: AmendmentStoreLocator,
) {
  try {
    const { key, prior } = inspect(storage, binding);
    if (!prior) return;
    if (!sameStoreLocator(prior.value.locator, locator)) fail();
    storage.removeItem(key);
    if (inspect(storage, binding).prior) fail();
  } catch {
    return fail();
  }
}
