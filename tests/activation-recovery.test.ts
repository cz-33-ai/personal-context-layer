import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import {
  readActivationRecovery as read,
  rememberActivationRecovery as remember,
  forgetActivationRecovery as forget,
  activationRecoveryKey as key,
  type ActivationStorage,
} from "../src/shared/activation-recovery";
import {
  activationLocatorFromCommand,
  matchedActivationHistory,
} from "../src/shared/activation-workbench";
import { hash } from "../src/server/context-layer/common";
const binding = { ownerId: "c75168b2-7014-4d7c-bf78-d95fa8a1539c" };
const command = () => ({
  preparationRunId: randomUUID(),
  restoreRunId: randomUUID(),
  maintenance: { token: randomUUID(), epoch: 2 },
  acknowledgement: "unique_truth_forward_repair_only" as const,
  idempotencyKey: randomUUID(),
});
class Store implements ActivationStorage {
  constructor(readonly data = new Map<string, string>()) {}
  get length() {
    return this.data.size;
  }
  key(i: number) {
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
it("ephemeral browser hash equals server hash, preserves reordered original command and never returns maintenance", async () => {
  const c = command(),
    l = await activationLocatorFromCommand(c);
  expect(l.originalCommandHash).toBe(hash(c));
  expect(
    await activationLocatorFromCommand({
      ...c,
      maintenance: { epoch: 2, token: c.maintenance.token },
    }),
  ).toEqual(l);
  expect(Object.keys(l).sort()).toEqual([
    "idempotencyKey",
    "originalCommandHash",
    "preparationRunId",
    "restoreRunId",
    "writeEpoch",
  ]);
  expect(JSON.stringify(l)).not.toContain(c.maintenance.token);
});
it("new Storage instance recovers original pre-switch epoch without recovering the active credential", async () => {
  const c = command(),
    l = await activationLocatorFromCommand(c),
    s = new Store();
  expect(read(s, binding)).toBeNull();
  remember(s, binding, l);
  expect(read(new Store(s.data), binding)).toEqual(l);
  const raw = s.getItem(key(binding))!;
  expect(raw).not.toMatch(
    /maintenance|token|Context|credential|currentTrust|permission|originalBase64/,
  );
  expect(JSON.parse(raw)).toEqual({
    policyVersion: "prepared-activation-recovery-1",
    purpose: "history_query_only",
    binding,
    locator: l,
  });
  expect(read(s, { ownerId: randomUUID() })).toBeNull();
  expect(s.length).toBe(1);
});
it("second command or epoch cannot overwrite unresolved original locator and late result cannot clear it", async () => {
  const l = await activationLocatorFromCommand(command()),
    s = new Store();
  remember(s, binding, l);
  const raw = s.getItem(key(binding));
  expect(() => remember(s, binding, { ...l, writeEpoch: 3 })).toThrow();
  expect(() =>
    remember(s, binding, { ...l, idempotencyKey: randomUUID() }),
  ).toThrow();
  expect(() =>
    forget(s, binding, { ...l, originalCommandHash: "a".repeat(64) }),
  ).toThrow();
  expect(s.getItem(key(binding))).toBe(raw);
  forget(s, binding, l);
  expect(read(s, binding)).toBeNull();
});
it.each(["policyVersion", "purpose", "binding", "locator", "extra"])(
  "malformed %s slot is preserved and pauses writes",
  async (field) => {
    const l = await activationLocatorFromCommand(command()),
      s = new Store();
    remember(s, binding, l);
    const saved = JSON.parse(s.getItem(key(binding))!);
    saved[field] = "wrong";
    s.setItem(key(binding), JSON.stringify(saved));
    const raw = s.getItem(key(binding));
    expect(() => read(s, binding)).toThrow();
    expect(() => remember(s, { ownerId: randomUUID() }, l)).toThrow();
    expect(s.getItem(key(binding))).toBe(raw);
  },
);
it.each(["bad-json", "oversize", "credential", "wrong-owner", "wrong-key"])(
  "rejects %s across complete policy inventory",
  async (fault) => {
    const l = await activationLocatorFromCommand(command()),
      s = new Store();
    remember(s, binding, l);
    let raw = s.getItem(key(binding))!;
    if (fault === "bad-json") raw = "{";
    if (fault === "oversize") raw = "汉".repeat(3000);
    if (fault === "credential") {
      const v = JSON.parse(raw);
      v.locator.maintenance = command().maintenance;
      raw = JSON.stringify(v);
    }
    if (fault === "wrong-owner") {
      const v = JSON.parse(raw);
      v.binding.ownerId = randomUUID();
      raw = JSON.stringify(v);
    }
    if (fault === "wrong-key") {
      s.data.delete(key(binding));
      s.setItem(key({ ownerId: randomUUID() }), raw);
    } else s.setItem(key(binding), raw);
    const before = [...s.data];
    expect(() => read(s, binding)).toThrow();
    expect([...s.data]).toEqual(before);
  },
);
it("32 owner slots and 4096 keys are full bounds and no slot is evicted", async () => {
  const l = await activationLocatorFromCommand(command()),
    s = new Store();
  for (let i = 0; i < 32; i++) remember(s, { ownerId: randomUUID() }, l);
  const before = [...s.data];
  expect(() => remember(s, binding, l)).toThrow();
  expect([...s.data]).toEqual(before);
  const t = new Store();
  remember(t, binding, l);
  for (let i = 0; i < 4095; i++) t.setItem(`unrelated-${i}`, "x");
  expect(read(t, binding)).toEqual(l);
  t.setItem("extra", "x");
  expect(() => read(t, binding)).toThrow();
  expect(t.length).toBe(4097);
});
it.each(["length", "key", "read", "write", "readback", "clear"])(
  "Storage %s failure pauses and preserves available locator",
  async (fault) => {
    const l = await activationLocatorFromCommand(command()),
      s = new Store();
    if (fault !== "write" && fault !== "readback") remember(s, binding, l);
    const proxy = new Proxy(s, {
      get(target, p) {
        if (fault === "length" && p === "length") throw Error("io");
        if (fault === "key" && p === "key") return () => null;
        if (fault === "read" && p === "getItem")
          return () => {
            throw Error("io");
          };
        if (fault === "write" && p === "setItem")
          return () => {
            throw Error("io");
          };
        if (fault === "readback" && p === "getItem")
          return (k: string) => (target.getItem(k) ? "replaced" : null);
        if (fault === "clear" && p === "removeItem")
          return () => {
            throw Error("io");
          };
        const v = Reflect.get(target, p);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    expect(() =>
      fault === "clear"
        ? forget(proxy, binding, l)
        : remember(proxy, binding, l),
    ).toThrow();
    if (fault !== "write") expect(s.getItem(key(binding))).not.toBeNull();
  },
);
it.each(["hidden", "replaced"])(
  "direct current-slot read rejects %s slot without clearing it",
  async (fault) => {
    const l = await activationLocatorFromCommand(command()),
      s = new Store();
    remember(s, binding, l);
    let n = 0;
    const proxy = new Proxy(s, {
      get(target, p) {
        if (fault === "hidden" && p === "key") return () => "unrelated";
        if (fault === "replaced" && p === "getItem")
          return (k: string) => (++n === 1 ? target.getItem(k) : "replacement");
        const v = Reflect.get(target, p);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    expect(() => read(proxy, binding)).toThrow();
    expect(s.getItem(key(binding))).not.toBeNull();
  },
);
async function found() {
  const l = await activationLocatorFromCommand(command());
  return {
    l,
    r: {
      purpose: "history_locator_only",
      permission: "none",
      canApply: false,
      ownerId: binding.ownerId,
      locator: l,
      status: "activation_history_found",
      requestStillMayBeInFlight: false,
      receipt: {
        activationId: randomUUID(),
        preparationRunId: l.preparationRunId,
        restoreRunId: l.restoreRunId,
        status: "activated",
        writeEpoch: l.writeEpoch + 1,
        repairPolicy: "forward_only",
        trust: "same_instance_current_control",
        duplicate: false,
      },
    },
  };
}
it("accurate history found correlates to original epoch while not-found still allows in-flight work", async () => {
  const { l, r } = await found();
  expect(matchedActivationHistory(r, binding.ownerId, l)).toEqual(r);
  const pending = {
    ...r,
    status: "activation_history_not_found",
    requestStillMayBeInFlight: true,
    receipt: null,
  };
  expect(matchedActivationHistory(pending, binding.ownerId, l)).toEqual(
    pending,
  );
  expect(
    matchedActivationHistory(
      { ...pending, requestStillMayBeInFlight: false },
      binding.ownerId,
      l,
    ),
  ).toBeNull();
});
it.each([
  "owner",
  "hash",
  "epoch",
  "preparation",
  "restore",
  "permission",
  "apply",
  "trust",
  "inflight",
  "duplicate",
  "extra",
  "oversize",
])(
  "rejects wrong-bound history %s while original recovery remains",
  async (fault) => {
    const { l, r } = await found(),
      s = new Store();
    remember(s, binding, l);
    const value = structuredClone(r) as Record<string, unknown>;
    const receipt = value.receipt as Record<string, unknown>;
    if (fault === "owner") value.ownerId = randomUUID();
    if (fault === "hash")
      value.locator = { ...l, originalCommandHash: "a".repeat(64) };
    if (fault === "epoch") receipt.writeEpoch = l.writeEpoch + 2;
    if (fault === "preparation") receipt.preparationRunId = randomUUID();
    if (fault === "restore") receipt.restoreRunId = randomUUID();
    if (fault === "permission") value.permission = "manage";
    if (fault === "apply") value.canApply = true;
    if (fault === "trust") receipt.trust = "current";
    if (fault === "inflight") value.requestStillMayBeInFlight = true;
    if (fault === "duplicate") receipt.duplicate = true;
    if (fault === "extra") value.extra = true;
    if (fault === "oversize") value.extra = "汉".repeat(3000);
    expect(matchedActivationHistory(value, binding.ownerId, l)).toBeNull();
    expect(read(s, binding)).toEqual(l);
  },
);
