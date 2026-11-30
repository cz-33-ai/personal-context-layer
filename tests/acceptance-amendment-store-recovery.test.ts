import { describe, it, expect } from "vitest";
import {
  readStoreLocatorRecovery,
  rememberStoreLocatorRecovery,
  forgetStoreLocatorRecovery,
  storeLocatorRecoveryKey,
  type StoreLocatorStorage,
} from "../src/shared/acceptance-amendment-store-recovery";
import {
  sameStoreLocator,
  type AmendmentStoreBinding,
} from "../src/shared/acceptance-amendment-store-client";
import type { AmendmentStoreLocator } from "../src/shared/acceptance-amendment-store-locator";
const binding = {
  ownerId: "synthetic-owner",
  datasetId: "default",
  writeEpoch: 1,
};
const locator = (): AmendmentStoreLocator => ({
  scope: "work",
  writeEpoch: 1,
  future: { objectId: "synthetic-F1", revision: 1 },
  idempotencyKey: "synthetic-store-command",
  originalCommandHash: "a".repeat(64),
  originalDigest: "b".repeat(64),
});
class Store implements StoreLocatorStorage {
  constructor(readonly data = new Map<string, string>()) {}
  get length() {
    return this.data.size;
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}
describe("bodyless store locator recovery", () => {
  it("restores only the exact locator in a new instance without body, Context or HTTP", () => {
    const s = new Store(),
      c = locator();
    expect(readStoreLocatorRecovery(s, binding)).toBeNull();
    expect(rememberStoreLocatorRecovery(s, binding, c)).toEqual(c);
    expect(readStoreLocatorRecovery(new Store(s.data), binding)).toEqual(c);
    const saved = JSON.parse(s.getItem(storeLocatorRecoveryKey(binding))!);
    expect(Object.keys(saved).sort()).toEqual([
      "binding",
      "locator",
      "policyVersion",
      "purpose",
    ]);
    expect(saved.policyVersion).toBe(
      "acceptance-amendment-store-locator-recovery-1",
    );
    expect(saved.purpose).toBe("history_query_only");
    expect(JSON.stringify(saved)).not.toMatch(
      /originalBase64|rounds|sourceId|supportId|preview|freshnessToken|contextId|registeredAt|principalId/,
    );
    c.future.objectId = "mutated-caller";
    expect(readStoreLocatorRecovery(s, binding)).toEqual(locator());
  });
  it.each(["ownerId", "datasetId", "writeEpoch"] as const)(
    "isolates %s and retains old slots",
    (field) => {
      const s = new Store();
      rememberStoreLocatorRecovery(s, binding, locator());
      const b = {
        ...binding,
        ...(field === "writeEpoch" ? { writeEpoch: 2 } : { [field]: "other" }),
      };
      expect(readStoreLocatorRecovery(s, b)).toBeNull();
      expect(readStoreLocatorRecovery(s, binding)).toEqual(locator());
      expect(s.length).toBe(1);
    },
  );
  it.each(["scope", "future", "key", "hash", "digest"])(
    "a changed %s cannot overwrite or clear the complete old locator",
    (field) => {
      const s = new Store(),
        c = locator(),
        other = locator();
      rememberStoreLocatorRecovery(s, binding, c);
      if (field === "scope") other.scope = "personal";
      if (field === "future") other.future.objectId = "other";
      if (field === "key") other.idempotencyKey = "other";
      if (field === "hash") other.originalCommandHash = "c".repeat(64);
      if (field === "digest") other.originalDigest = "d".repeat(64);
      expect(sameStoreLocator(c, other)).toBe(false);
      expect(() => rememberStoreLocatorRecovery(s, binding, other)).toThrow();
      expect(() => forgetStoreLocatorRecovery(s, binding, other)).toThrow();
      expect(readStoreLocatorRecovery(s, binding)).toEqual(c);
    },
  );
  it.each([
    "originalBase64",
    "input",
    "context",
    "freshnessToken",
    "preview",
    "proof",
    "supportId",
    "permission",
    "sourceId",
    "rounds",
  ])("rejects forbidden %s without writing any bytes", (field) => {
    const s = new Store();
    expect(() =>
      rememberStoreLocatorRecovery(s, binding, {
        ...locator(),
        [field]: "never-cache-this",
      } as AmendmentStoreLocator),
    ).toThrow();
    expect(s.length).toBe(0);
  });
  it.each(["binding", "epoch", "policy", "purpose", "raw", "json"])(
    "retains malformed %s slots and pauses all new writes",
    (fault) => {
      const s = new Store();
      rememberStoreLocatorRecovery(s, binding, locator());
      const key = storeLocatorRecoveryKey(binding),
        r = JSON.parse(s.getItem(key)!);
      if (fault === "binding") r.binding.ownerId = "wrong";
      if (fault === "epoch") r.locator.writeEpoch = 2;
      if (fault === "policy") r.policyVersion = "old-policy";
      if (fault === "purpose") r.purpose = "current_permission";
      if (fault === "raw") r.originalBase64 = "body";
      const raw = fault === "json" ? "{broken" : JSON.stringify(r);
      s.setItem(key, raw);
      expect(() => readStoreLocatorRecovery(s, binding)).toThrow();
      expect(() =>
        rememberStoreLocatorRecovery(s, binding, locator()),
      ).toThrow();
      expect(s.data.get(key)).toBe(raw);
    },
  );
  it("uses UTF8 bytes at the 8192 boundary and preserves an oversized record", () => {
    const s = new Store();
    rememberStoreLocatorRecovery(s, binding, locator());
    const key = storeLocatorRecoveryKey(binding),
      raw = s.getItem(key)!;
    const full = raw + " ".repeat(8192 - new TextEncoder().encode(raw).length);
    s.setItem(key, full);
    expect(readStoreLocatorRecovery(s, binding)).toEqual(locator());
    s.setItem(key, full + "界");
    expect(() => readStoreLocatorRecovery(s, binding)).toThrow();
    expect(s.getItem(key)).toBe(full + "界");
  });
  it("checks other own-policy bindings and never clips or cleans malformed records", () => {
    const s = new Store(),
      b = { ...binding, datasetId: "other" };
    rememberStoreLocatorRecovery(s, b, locator());
    s.setItem(storeLocatorRecoveryKey(b), "{broken");
    const before = new Map(s.data);
    expect(() => readStoreLocatorRecovery(s, binding)).toThrow();
    expect(() => rememberStoreLocatorRecovery(s, binding, locator())).toThrow();
    expect(s.data).toEqual(before);
  });
  it("refuses the 33rd policy slot and 4097th inventory key without trimming", () => {
    const s = new Store();
    for (let i = 0; i < 32; i++)
      rememberStoreLocatorRecovery(
        s,
        { ...binding, datasetId: "data-" + i },
        locator(),
      );
    const before = new Map(s.data);
    expect(() => rememberStoreLocatorRecovery(s, binding, locator())).toThrow();
    expect(s.data).toEqual(before);
    expect(
      rememberStoreLocatorRecovery(
        s,
        { ...binding, datasetId: "data-0" },
        locator(),
      ),
    ).toEqual(locator());
    const huge = new Store();
    for (let i = 0; i < 4097; i++) huge.setItem("other-" + i, "preserve");
    expect(() => readStoreLocatorRecovery(huge, binding)).toThrow();
    expect(huge.length).toBe(4097);
  });
  it.each([
    "read",
    "write",
    "key",
    "nullKey",
    "duplicateKey",
    "unstableLength",
    "readback",
    "invalidLength",
  ])("pauses on %s failure without discarding surviving data", (kind) => {
    const s = new Store();
    if (kind === "read")
      s.getItem = () => {
        throw Error("blocked");
      };
    if (kind === "write")
      s.setItem = () => {
        throw Error("quota");
      };
    if (["key", "nullKey", "duplicateKey", "unstableLength"].includes(kind)) {
      s.setItem("unrelated-1", "one");
      s.setItem("unrelated-2", "two");
    }
    if (kind === "key")
      s.key = () => {
        throw Error("blocked");
      };
    if (kind === "nullKey") s.key = () => null;
    if (kind === "duplicateKey") s.key = () => "unrelated-1";
    if (kind === "unstableLength") {
      let n = 0;
      Object.defineProperty(s, "length", { get: () => (++n === 1 ? 2 : 3) });
    }
    if (kind === "invalidLength")
      Object.defineProperty(s, "length", { get: () => NaN });
    if (kind === "readback") {
      const set = s.setItem.bind(s);
      s.setItem = (k, v) => set(k, v + " ");
    }
    expect(() =>
      kind === "read"
        ? readStoreLocatorRecovery(s, binding)
        : rememberStoreLocatorRecovery(s, binding, locator()),
    ).toThrow();
    if (kind === "readback") expect(s.data.size).toBe(1);
    if (kind === "write") expect(s.data.size).toBe(0);
  });
  it("refuses a hidden current slot before writing and preserves its exact bytes", () => {
    const s = new Store();
    rememberStoreLocatorRecovery(s, binding, locator());
    const raw = s.getItem(storeLocatorRecoveryKey(binding));
    Object.defineProperty(s, "length", { get: () => 0 });
    expect(() => readStoreLocatorRecovery(s, binding)).toThrow();
    expect(() => rememberStoreLocatorRecovery(s, binding, locator())).toThrow();
    expect(() => forgetStoreLocatorRecovery(s, binding, locator())).toThrow();
    expect(s.data.get(storeLocatorRecoveryKey(binding))).toBe(raw);
  });
  it("rejects an equivalent byte replacement during inventory without overwriting it", () => {
    const s = new Store();
    rememberStoreLocatorRecovery(s, binding, locator());
    const key = storeLocatorRecoveryKey(binding),
      raw = s.getItem(key)!;
    let reads = 0;
    s.getItem = () => (++reads === 1 ? raw : raw + " ");
    expect(() => rememberStoreLocatorRecovery(s, binding, locator())).toThrow();
    expect(s.data.get(key)).toBe(raw);
  });
  it.each(["remove", "notRemoved", "readAfter"])(
    "keeps pending identity when %s clearing fails",
    (kind) => {
      const s = new Store();
      rememberStoreLocatorRecovery(s, binding, locator());
      const key = storeLocatorRecoveryKey(binding),
        raw = s.getItem(key);
      if (kind === "remove")
        s.removeItem = () => {
          throw Error("blocked");
        };
      if (kind === "notRemoved") s.removeItem = () => {};
      if (kind === "readAfter") {
        const get = s.getItem.bind(s);
        let removing = false;
        s.removeItem = () => {
          removing = true;
        };
        s.getItem = (k) => {
          if (removing) throw Error("blocked");
          return get(k);
        };
      }
      expect(() => forgetStoreLocatorRecovery(s, binding, locator())).toThrow();
      expect(s.data.get(key)).toBe(raw);
    },
  );
  it("clears only the exact locator, ignores unrelated policies and rejects wrong binding epochs", () => {
    const s = new Store();
    s.setItem("pcl.acceptance-amendment-support-recovery.1:old", "{unrelated");
    s.setItem("pcl.acceptance-support-recovery.1:old", "{unrelated");
    expect(() =>
      rememberStoreLocatorRecovery(s, { ...binding, writeEpoch: 2 }, locator()),
    ).toThrow();
    rememberStoreLocatorRecovery(s, binding, locator());
    forgetStoreLocatorRecovery(s, binding, locator());
    forgetStoreLocatorRecovery(s, binding, locator());
    expect(s.length).toBe(2);
    expect(
      storeLocatorRecoveryKey({
        ownerId: "a:b",
        datasetId: "c",
        writeEpoch: 1,
      }),
    ).not.toBe(
      storeLocatorRecoveryKey({
        ownerId: "a",
        datasetId: "b:c",
        writeEpoch: 1,
      }),
    );
    expect(() =>
      storeLocatorRecoveryKey({
        ...binding,
        extra: "forbidden",
      } as AmendmentStoreBinding),
    ).toThrow();
  });
});
