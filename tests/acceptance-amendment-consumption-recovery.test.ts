import { describe, it, expect } from "vitest";
import {
  readConsumptionRecovery,
  rememberConsumptionRecovery,
  forgetConsumptionRecovery,
  consumptionRecoveryKey,
  type ConsumptionStorage,
} from "../src/shared/acceptance-amendment-consumption-recovery";
import { type AmendmentStoreBinding } from "../src/shared/acceptance-amendment-store-client";
import { sameConsumptionCommand } from "../src/shared/acceptance-amendment-material-client";
import type { ConsumeAcceptanceAmendment } from "../src/shared/acceptance-amendment-consumption";
const binding = {
  ownerId: "synthetic-owner",
  datasetId: "default",
  writeEpoch: 1,
};
const locator = (): ConsumeAcceptanceAmendment => ({
  input: {
    scope: "work",
    writeEpoch: 1,
    target: { objectId: "original-F", revision: 1 },
    member: { objectId: "member", revision: 1 },
    context: {
      contextId: "c75168b2-7014-4d7c-bf78-d95fa8a1539c",
      freshnessToken: "a".repeat(43),
    },
  },
  future: { objectId: "synthetic-F1", revision: 1 },
  sourceId: "amsource_c75168b2-7014-4d7c-bf78-d95fa8a1539c",
  effect: "consume_same_holder_terms_amendment",
  idempotencyKey: "synthetic-consume-command",
});
class Store implements ConsumptionStorage {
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
describe("independent amendment consumption recovery", () => {
  it("restores only the exact locator in a new instance without body or HTTP; Context stays original history-only hash input", () => {
    const s = new Store(),
      c = locator();
    expect(readConsumptionRecovery(s, binding)).toBeNull();
    expect(rememberConsumptionRecovery(s, binding, c)).toEqual(c);
    expect(readConsumptionRecovery(new Store(s.data), binding)).toEqual(c);
    const saved = JSON.parse(s.getItem(consumptionRecoveryKey(binding))!);
    expect(Object.keys(saved).sort()).toEqual([
      "binding",
      "command",
      "policyVersion",
      "purpose",
    ]);
    expect(saved.policyVersion).toBe(
      "acceptance-amendment-consumption-recovery-1",
    );
    expect(saved.purpose).toBe("history_query_only");
    expect(JSON.stringify(saved)).not.toMatch(
      /originalBase64|rounds|supportId|preview|registeredAt|principalId/,
    );
    c.future.objectId = "mutated-caller";
    expect(readConsumptionRecovery(s, binding)).toEqual(locator());
  });
  it.each(["ownerId", "datasetId", "writeEpoch"] as const)(
    "isolates %s and retains old slots",
    (field) => {
      const s = new Store();
      rememberConsumptionRecovery(s, binding, locator());
      const b = {
        ...binding,
        ...(field === "writeEpoch" ? { writeEpoch: 2 } : { [field]: "other" }),
      };
      expect(readConsumptionRecovery(s, b)).toBeNull();
      expect(readConsumptionRecovery(s, binding)).toEqual(locator());
      expect(s.length).toBe(1);
    },
  );
  it.each(["scope", "future", "key", "context", "source"])(
    "a changed %s cannot overwrite or clear the complete old locator",
    (field) => {
      const s = new Store(),
        c = locator(),
        other = locator();
      rememberConsumptionRecovery(s, binding, c);
      if (field === "scope") other.input.scope = "personal";
      if (field === "future") other.future.objectId = "other";
      if (field === "key") other.idempotencyKey = "other";
      if (field === "context")
        other.input.context.freshnessToken = "c".repeat(43);
      if (field === "source")
        other.sourceId = "amsource_c75168b2-7014-4d7c-bf78-d95fa8a1539d";
      expect(sameConsumptionCommand(c, other)).toBe(false);
      expect(() => rememberConsumptionRecovery(s, binding, other)).toThrow();
      expect(() => forgetConsumptionRecovery(s, binding, other)).toThrow();
      expect(readConsumptionRecovery(s, binding)).toEqual(c);
    },
  );
  it.each([
    "originalBase64",
    "context",
    "freshnessToken",
    "preview",
    "proof",
    "supportId",
    "permission",
    "rounds",
  ])("rejects forbidden %s without writing any bytes", (field) => {
    const s = new Store();
    expect(() =>
      rememberConsumptionRecovery(s, binding, {
        ...locator(),
        [field]: "never-cache-this",
      } as ConsumeAcceptanceAmendment),
    ).toThrow();
    expect(s.length).toBe(0);
  });
  it.each(["binding", "epoch", "policy", "purpose", "raw", "json"])(
    "retains malformed %s slots and pauses all new writes",
    (fault) => {
      const s = new Store();
      rememberConsumptionRecovery(s, binding, locator());
      const key = consumptionRecoveryKey(binding),
        r = JSON.parse(s.getItem(key)!);
      if (fault === "binding") r.binding.ownerId = "wrong";
      if (fault === "epoch") r.command.input.writeEpoch = 2;
      if (fault === "policy") r.policyVersion = "old-policy";
      if (fault === "purpose") r.purpose = "current_permission";
      if (fault === "raw") r.originalBase64 = "body";
      const raw = fault === "json" ? "{broken" : JSON.stringify(r);
      s.setItem(key, raw);
      expect(() => readConsumptionRecovery(s, binding)).toThrow();
      expect(() =>
        rememberConsumptionRecovery(s, binding, locator()),
      ).toThrow();
      expect(s.data.get(key)).toBe(raw);
    },
  );
  it("uses UTF8 bytes at the 8192 boundary and preserves an oversized record", () => {
    const s = new Store();
    rememberConsumptionRecovery(s, binding, locator());
    const key = consumptionRecoveryKey(binding),
      raw = s.getItem(key)!;
    const full = raw + " ".repeat(8192 - new TextEncoder().encode(raw).length);
    s.setItem(key, full);
    expect(readConsumptionRecovery(s, binding)).toEqual(locator());
    s.setItem(key, full + "界");
    expect(() => readConsumptionRecovery(s, binding)).toThrow();
    expect(s.getItem(key)).toBe(full + "界");
  });
  it("checks other own-policy bindings and never clips or cleans malformed records", () => {
    const s = new Store(),
      b = { ...binding, datasetId: "other" };
    rememberConsumptionRecovery(s, b, locator());
    s.setItem(consumptionRecoveryKey(b), "{broken");
    const before = new Map(s.data);
    expect(() => readConsumptionRecovery(s, binding)).toThrow();
    expect(() => rememberConsumptionRecovery(s, binding, locator())).toThrow();
    expect(s.data).toEqual(before);
  });
  it("refuses the 33rd policy slot and 4097th inventory key without trimming", () => {
    const s = new Store();
    for (let i = 0; i < 32; i++)
      rememberConsumptionRecovery(
        s,
        { ...binding, datasetId: "data-" + i },
        locator(),
      );
    const before = new Map(s.data);
    expect(() => rememberConsumptionRecovery(s, binding, locator())).toThrow();
    expect(s.data).toEqual(before);
    expect(
      rememberConsumptionRecovery(
        s,
        { ...binding, datasetId: "data-0" },
        locator(),
      ),
    ).toEqual(locator());
    const huge = new Store();
    for (let i = 0; i < 4097; i++) huge.setItem("other-" + i, "preserve");
    expect(() => readConsumptionRecovery(huge, binding)).toThrow();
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
        ? readConsumptionRecovery(s, binding)
        : rememberConsumptionRecovery(s, binding, locator()),
    ).toThrow();
    if (kind === "readback") expect(s.data.size).toBe(1);
    if (kind === "write") expect(s.data.size).toBe(0);
  });
  it("refuses a hidden current slot before writing and preserves its exact bytes", () => {
    const s = new Store();
    rememberConsumptionRecovery(s, binding, locator());
    const raw = s.getItem(consumptionRecoveryKey(binding));
    Object.defineProperty(s, "length", { get: () => 0 });
    expect(() => readConsumptionRecovery(s, binding)).toThrow();
    expect(() => rememberConsumptionRecovery(s, binding, locator())).toThrow();
    expect(() => forgetConsumptionRecovery(s, binding, locator())).toThrow();
    expect(s.data.get(consumptionRecoveryKey(binding))).toBe(raw);
  });
  it("rejects an equivalent byte replacement during inventory without overwriting it", () => {
    const s = new Store();
    rememberConsumptionRecovery(s, binding, locator());
    const key = consumptionRecoveryKey(binding),
      raw = s.getItem(key)!;
    let reads = 0;
    s.getItem = () => (++reads === 1 ? raw : raw + " ");
    expect(() => rememberConsumptionRecovery(s, binding, locator())).toThrow();
    expect(s.data.get(key)).toBe(raw);
  });
  it.each(["remove", "notRemoved", "readAfter"])(
    "keeps pending identity when %s clearing fails",
    (kind) => {
      const s = new Store();
      rememberConsumptionRecovery(s, binding, locator());
      const key = consumptionRecoveryKey(binding),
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
      expect(() => forgetConsumptionRecovery(s, binding, locator())).toThrow();
      expect(s.data.get(key)).toBe(raw);
    },
  );
  it("clears only the exact locator, ignores unrelated policies and rejects wrong binding epochs", () => {
    const s = new Store();
    s.setItem("pcl.acceptance-amendment-support-recovery.1:old", "{unrelated");
    s.setItem("pcl.acceptance-support-recovery.1:old", "{unrelated");
    expect(() =>
      rememberConsumptionRecovery(s, { ...binding, writeEpoch: 2 }, locator()),
    ).toThrow();
    rememberConsumptionRecovery(s, binding, locator());
    forgetConsumptionRecovery(s, binding, locator());
    forgetConsumptionRecovery(s, binding, locator());
    expect(s.length).toBe(2);
    expect(
      consumptionRecoveryKey({
        ownerId: "a:b",
        datasetId: "c",
        writeEpoch: 1,
      }),
    ).not.toBe(
      consumptionRecoveryKey({
        ownerId: "a",
        datasetId: "b:c",
        writeEpoch: 1,
      }),
    );
    expect(() =>
      consumptionRecoveryKey({
        ...binding,
        extra: "forbidden",
      } as AmendmentStoreBinding),
    ).toThrow();
  });
});

it("never caches an F2 command as an initial F1 consumption", () => {
  const s = new Store(),
    c = locator();
  c.future.revision = 2;
  expect(() => rememberConsumptionRecovery(s, binding, c)).toThrow();
  expect(s.length).toBe(0);
});
