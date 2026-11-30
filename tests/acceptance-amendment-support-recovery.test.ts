import { describe, it, expect } from "vitest";
import {
  readAmendedRecovery,
  rememberAmendedRecovery,
  forgetAmendedRecovery,
  amendedRecoveryKey,
  sameAmendedRecoveryCommand,
  type AmendedRecoveryStorage,
} from "../src/shared/acceptance-amendment-support-recovery";
import type { RegisterAmendedAcceptanceSupport } from "../src/shared/acceptance-amendment-support";
const binding = {
  ownerId: "synthetic-owner",
  datasetId: "default",
  writeEpoch: 1,
};
const command = (): RegisterAmendedAcceptanceSupport => ({
  input: {
    scope: "work",
    writeEpoch: 1,
    target: { objectId: "original-future", revision: 1 },
    member: { objectId: "source-local-member", revision: 1 },
    context: {
      contextId: "c75168b2-7014-4d7c-bf78-d95fa8a1539c",
      freshnessToken: "a".repeat(43),
    },
  },
  future: { objectId: "amended-future", revision: 2 },
  effect: "register_amended_acceptance_support",
  idempotencyKey: "synthetic-command",
});
class Store implements AmendedRecoveryStorage {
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
describe("amended support recovery", () => {
  it("restores the exact history-only command through a new instance without raw material or current capability", () => {
    const s = new Store(),
      c = command();
    expect(readAmendedRecovery(s, binding)).toBeNull();
    rememberAmendedRecovery(s, binding, c);
    expect(readAmendedRecovery(new Store(s.data), binding)).toEqual(c);
    const saved = JSON.parse(s.getItem(amendedRecoveryKey(binding))!);
    expect(Object.keys(saved).sort()).toEqual([
      "binding",
      "command",
      "policyVersion",
      "purpose",
    ]);
    expect(saved.policyVersion).toBe("acceptance-amendment-support-recovery-1");
    expect(saved.purpose).toBe("history_query_only");
    expect(JSON.stringify(saved)).not.toMatch(
      /originalBase64|sourceEvidence|supportId|preview|registeredAt|validUntil|principalId/,
    );
    c.future.objectId = "caller-mutated";
    expect(readAmendedRecovery(s, binding)).toEqual(command());
  });
  it.each(["ownerId", "datasetId", "writeEpoch"] as const)(
    "isolates %s without rebinding or deleting old records",
    (field) => {
      const s = new Store();
      rememberAmendedRecovery(s, binding, command());
      const other = {
        ...binding,
        ...(field === "writeEpoch" ? { writeEpoch: 2 } : { [field]: "other" }),
      };
      expect(readAmendedRecovery(s, other)).toBeNull();
      expect(readAmendedRecovery(s, binding)).toEqual(command());
      expect(s.length).toBe(1);
    },
  );
  it("retains original scope and uses unambiguous binding tuples", () => {
    const s = new Store(),
      c = command();
    rememberAmendedRecovery(s, binding, c);
    expect(() =>
      rememberAmendedRecovery(s, binding, {
        ...c,
        input: { ...c.input, scope: "personal" },
      }),
    ).toThrow();
    expect(readAmendedRecovery(s, binding)?.input.scope).toBe("work");
    expect(
      amendedRecoveryKey({ ownerId: "a:b", datasetId: "c", writeEpoch: 1 }),
    ).not.toBe(
      amendedRecoveryKey({ ownerId: "a", datasetId: "b:c", writeEpoch: 1 }),
    );
  });
  it.each(["idempotencyKey", "future", "context", "member"])(
    "refuses a stale %s command without overwriting or clearing the original",
    (field) => {
      const s = new Store(),
        c = command(),
        altered = structuredClone(c);
      rememberAmendedRecovery(s, binding, c);
      if (field === "idempotencyKey") altered.idempotencyKey = "other";
      if (field === "future") altered.future.objectId = "other";
      if (field === "context")
        altered.input.context.freshnessToken = "b".repeat(43);
      if (field === "member") altered.input.member.revision++;
      expect(sameAmendedRecoveryCommand(c, altered)).toBe(false);
      expect(() => rememberAmendedRecovery(s, binding, altered)).toThrow();
      expect(() => forgetAmendedRecovery(s, binding, altered)).toThrow();
      expect(readAmendedRecovery(s, binding)).toEqual(c);
      expect(rememberAmendedRecovery(s, binding, structuredClone(c))).toEqual(
        c,
      );
    },
  );
  it.each([
    "originalBase64",
    "preview",
    "proof",
    "supportId",
    "permission",
    "sourceId",
  ])("rejects %s and F1/store commands before storing them", (field) => {
    const s = new Store(),
      c = {
        ...command(),
        [field]: "not-allowed",
      } as RegisterAmendedAcceptanceSupport;
    expect(() => rememberAmendedRecovery(s, binding, c)).toThrow();
    expect(s.length).toBe(0);
    expect(() =>
      rememberAmendedRecovery(s, binding, {
        ...command(),
        effect: "store_same_holder_terms_amendment",
      } as unknown as RegisterAmendedAcceptanceSupport),
    ).toThrow();
    expect(() =>
      rememberAmendedRecovery(s, binding, {
        ...command(),
        future: { ...command().future, revision: 1 },
      } as unknown as RegisterAmendedAcceptanceSupport),
    ).toThrow();
  });
  it.each(["binding", "epoch", "policy", "purpose", "raw", "json", "bytes"])(
    "preserves corrupt %s slots and pauses reads and new registrations",
    (fault) => {
      const s = new Store();
      rememberAmendedRecovery(s, binding, command());
      const key = amendedRecoveryKey(binding),
        value = JSON.parse(s.getItem(key)!);
      if (fault === "binding") value.binding.ownerId = "wrong";
      if (fault === "epoch") value.command.input.writeEpoch = 2;
      if (fault === "policy") value.policyVersion = "other";
      if (fault === "purpose") value.purpose = "current_permission";
      if (fault === "raw") value.originalBase64 = "secret";
      const raw =
        fault === "json"
          ? "{bad"
          : fault === "bytes"
            ? '"' + "界".repeat(3000) + '"'
            : JSON.stringify(value);
      s.setItem(key, raw);
      expect(() => readAmendedRecovery(s, binding)).toThrow();
      expect(() => rememberAmendedRecovery(s, binding, command())).toThrow();
      expect(s.getItem(key)).toBe(raw);
    },
  );
  it("checks all policy slots, including a malformed other binding, without trimming them", () => {
    const s = new Store();
    rememberAmendedRecovery(s, { ...binding, datasetId: "other" }, command());
    s.setItem(
      amendedRecoveryKey({ ...binding, datasetId: "other" }),
      "{broken",
    );
    const before = new Map(s.data);
    expect(() => readAmendedRecovery(s, binding)).toThrow();
    expect(() => rememberAmendedRecovery(s, binding, command())).toThrow();
    expect(s.data).toEqual(before);
  });
  it("refuses a 33rd policy slot and a 4097th inventory key without trimming existing records", () => {
    const s = new Store();
    for (let i = 0; i < 32; i++)
      rememberAmendedRecovery(
        s,
        { ...binding, datasetId: "data-" + i },
        command(),
      );
    s.setItem("unrelated", "preserve");
    const before = new Map(s.data);
    expect(() => rememberAmendedRecovery(s, binding, command())).toThrow();
    expect(s.data).toEqual(before);
    expect(
      rememberAmendedRecovery(
        s,
        { ...binding, datasetId: "data-0" },
        command(),
      ),
    ).toEqual(command());
    const keys = new Store();
    for (let i = 0; i < 4097; i++) keys.setItem("unrelated-" + i, "value");
    expect(() => readAmendedRecovery(keys, binding)).toThrow();
    expect(keys.length).toBe(4097);
  });
  it.each([
    "read",
    "write",
    "inventory",
    "nullKey",
    "duplicateKey",
    "unstableLength",
    "readback",
  ])(
    "pauses on %s storage failure and never discards surviving data",
    (kind) => {
      const s = new Store();
      if (kind === "read")
        s.getItem = () => {
          throw Error("blocked");
        };
      if (kind === "write")
        s.setItem = () => {
          throw Error("quota");
        };
      if (
        ["inventory", "nullKey", "duplicateKey", "unstableLength"].includes(
          kind,
        )
      ) {
        s.setItem("unrelated-1", "one");
        s.setItem("unrelated-2", "two");
      }
      if (kind === "inventory")
        s.key = () => {
          throw Error("blocked");
        };
      if (kind === "nullKey") s.key = () => null;
      if (kind === "duplicateKey") s.key = () => "unrelated-1";
      if (kind === "unstableLength") {
        let n = 0;
        Object.defineProperty(s, "length", { get: () => (++n === 1 ? 2 : 3) });
      }
      if (kind === "readback") {
        const set = s.setItem.bind(s);
        s.setItem = (k, v) => set(k, v + " ");
      }
      expect(() =>
        kind === "read"
          ? readAmendedRecovery(s, binding)
          : rememberAmendedRecovery(s, binding, command()),
      ).toThrow();
      if (kind === "readback") expect(s.data.size).toBe(1);
      if (kind === "write") expect(s.data.size).toBe(0);
    },
  );
  it.each(["remove", "notRemoved", "readAfter"])(
    "retains pending identity when %s clearing fails",
    (kind) => {
      const s = new Store(),
        c = command();
      rememberAmendedRecovery(s, binding, c);
      const raw = s.getItem(amendedRecoveryKey(binding));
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
      expect(() => forgetAmendedRecovery(s, binding, c)).toThrow();
      expect(s.data.get(amendedRecoveryKey(binding))).toBe(raw);
    },
  );
  it("clears only its complete original command and never touches the F1 policy", () => {
    const s = new Store();
    s.setItem(
      "pcl.acceptance-support-recovery.1:legacy",
      "{unrelated-malformed",
    );
    rememberAmendedRecovery(s, binding, command());
    forgetAmendedRecovery(s, binding, command());
    forgetAmendedRecovery(s, binding, command());
    expect(s.data).toEqual(
      new Map([
        ["pcl.acceptance-support-recovery.1:legacy", "{unrelated-malformed"],
      ]),
    );
  });
});
