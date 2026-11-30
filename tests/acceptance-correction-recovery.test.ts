import { describe, it, expect } from "vitest";
import {
  readCorrectionRecovery,
  sameCorrectionRecoveryCommand,
  rememberCorrectionRecovery,
  forgetCorrectionRecovery,
  correctionRecoveryKey,
  type CorrectionRecoveryBinding,
  type RecoveryStorage,
} from "../src/shared/acceptance-correction-recovery";
import { recordAcceptanceCorrectionSchema } from "../src/shared/acceptance-interpretation-correction";
import { inspectHandoverSchema } from "../src/server/context-layer/future-handover";
import type { RecordAcceptanceCorrection } from "../src/shared/acceptance-interpretation-correction";
const binding: CorrectionRecoveryBinding = {
  ownerId: "synthetic-owner",
  datasetId: "default",
  writeEpoch: 1,
};
function command(): RecordAcceptanceCorrection {
  return {
    input: {
      scope: "work",
      writeEpoch: 1,
      target: { objectId: "original-future", revision: 2 },
      member: { objectId: "source-local-member", revision: 1 },
      context: {
        contextId: "c75168b2-7014-4d7c-bf78-d95fa8a1539c",
        freshnessToken: "a".repeat(43),
      },
    },
    future: { objectId: "accepted-future", revision: 1 },
    intent: "record_interpretation",
    changes: [
      {
        field: "deliverable",
        expected: "原交付物",
        proposed: "本人认为的交付物",
      },
    ],
    statement: "本人更正说明",
    idempotencyKey: "synthetic-command",
  };
}
class Store implements RecoveryStorage {
  constructor(readonly data = new Map<string, string>()) {}
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}
describe("acceptance support recovery", () => {
  it("restores only the exact command through a new storage instance, with own statement and fields but no signed material, qualification or current verdict", () => {
    const s = new Store(),
      c = command();
    expect(readCorrectionRecovery(s, binding)).toBeNull();
    rememberCorrectionRecovery(s, binding, c);
    const next = new Store(s.data);
    expect(readCorrectionRecovery(next, binding)).toEqual(c);
    const saved = JSON.parse(next.getItem(correctionRecoveryKey(binding))!);
    expect(Object.keys(saved).sort()).toEqual([
      "binding",
      "command",
      "policyVersion",
      "purpose",
    ]);
    expect(saved.purpose).toBe("history_query_only");
    expect(saved.command).toEqual(c);
    expect(JSON.stringify(saved)).not.toMatch(
      /originalBase64|sourceEvidence|qualificationId|supportId|preview|registeredAt|validUntil/,
    );
  });
  it.each(["ownerId", "datasetId", "writeEpoch"] as const)(
    "isolates %s without scanning, returning or deleting another namespace",
    (field) => {
      const s = new Store();
      rememberCorrectionRecovery(s, binding, command());
      const other = {
        ...binding,
        ...(field === "writeEpoch"
          ? { writeEpoch: 2 }
          : { [field]: "other-synthetic" }),
      };
      expect(readCorrectionRecovery(s, other)).toBeNull();
      expect(s.length).toBe(1);
      expect(readCorrectionRecovery(s, binding)).toEqual(command());
    },
  );
  it("preserves the original scope and complete request after a page's currently viewed scope changes", () => {
    const s = new Store(),
      c = command();
    rememberCorrectionRecovery(s, binding, c);
    const next = readCorrectionRecovery(new Store(s.data), binding)!;
    expect(next.input.scope).toBe("work");
    expect(() =>
      rememberCorrectionRecovery(s, binding, {
        ...c,
        input: { ...c.input, scope: "personal" },
      }),
    ).toThrow();
    expect(readCorrectionRecovery(s, binding)).toEqual(c);
  });
  it("uses unambiguous tuple keys for names containing colon separators", () => {
    expect(
      correctionRecoveryKey({ ownerId: "a:b", datasetId: "c", writeEpoch: 1 }),
    ).not.toBe(
      correctionRecoveryKey({ ownerId: "a", datasetId: "b:c", writeEpoch: 1 }),
    );
  });
  it("is idempotent only for a complete identical command and never overwrites another key or changed target", () => {
    const s = new Store(),
      c = command();
    rememberCorrectionRecovery(s, binding, c);
    const raw = s.getItem(correctionRecoveryKey(binding));
    expect(rememberCorrectionRecovery(s, binding, structuredClone(c))).toEqual(
      c,
    );
    expect(() =>
      rememberCorrectionRecovery(s, binding, {
        ...c,
        idempotencyKey: "another-command",
      }),
    ).toThrow();
    expect(() =>
      rememberCorrectionRecovery(s, binding, {
        ...c,
        future: { ...c.future, revision: 2 },
      }),
    ).toThrow();
    expect(
      sameCorrectionRecoveryCommand(c, {
        ...c,
        input: {
          ...c.input,
          context: { ...c.input.context, freshnessToken: "b".repeat(43) },
        },
      }),
    ).toBe(false);
    expect(sameCorrectionRecoveryCommand(c, structuredClone(c))).toBe(true);
    expect(s.getItem(correctionRecoveryKey(binding))).toBe(raw);
  });
  it("keeps the serialized original when the caller later mutates its in-memory object", () => {
    const s = new Store(),
      c = command();
    rememberCorrectionRecovery(s, binding, c);
    c.future.objectId = "changed-after-saving";
    expect(readCorrectionRecovery(s, binding)).toEqual(command());
  });
  it.each([
    "originalBase64",
    "preview",
    "qualificationId",
    "reference",
    "permission",
  ])(
    "rejects extra %s data instead of preserving it as a client permit",
    (field) => {
      const s = new Store();
      expect(() =>
        rememberCorrectionRecovery(s, binding, {
          ...command(),
          [field]: "not-allowed",
        } as RecordAcceptanceCorrection),
      ).toThrow();
      expect(s.length).toBe(0);
    },
  );
  it.each([
    "ownerId",
    "datasetId",
    "writeEpoch",
    "policyVersion",
    "purpose",
    "raw",
  ])(
    "rejects a malformed %s envelope in the current slot while retaining it",
    (fault) => {
      const s = new Store();
      rememberCorrectionRecovery(s, binding, command());
      const key = correctionRecoveryKey(binding),
        v = JSON.parse(s.getItem(key)!);
      if (fault === "ownerId" || fault === "datasetId")
        v.binding[fault] = "other";
      if (fault === "writeEpoch") v.command.input.writeEpoch = 2;
      if (fault === "policyVersion") v.policyVersion = "newer-untrusted";
      if (fault === "purpose") v.purpose = "register_automatically";
      if (fault === "raw") v.originalBase64 = "secret-material";
      const raw = JSON.stringify(v);
      s.setItem(key, raw);
      expect(() => readCorrectionRecovery(s, binding)).toThrow();
      expect(s.getItem(key)).toBe(raw);
    },
  );
  it("bounds UTF-8 bytes before parsing, rejects corrupt JSON and leaves both slots intact", () => {
    const s = new Store(),
      key = correctionRecoveryKey(binding);
    for (const raw of ["{broken", '"' + "文".repeat(23000) + '"']) {
      s.setItem(key, raw);
      expect(() => readCorrectionRecovery(s, binding)).toThrow();
      expect(s.getItem(key)).toBe(raw);
    }
  });
  it("refuses a 33rd policy slot without trimming the first 32 and ignores unrelated page keys", () => {
    const s = new Store();
    for (let i = 0; i < 32; i++)
      rememberCorrectionRecovery(
        s,
        { ...binding, datasetId: "dataset-" + i },
        command(),
      );
    s.setItem("unrelated-page-key", "leave unchanged");
    const before = new Map(s.data);
    expect(() => rememberCorrectionRecovery(s, binding, command())).toThrow(
      "已满",
    );
    expect(s.data).toEqual(before);
    expect(
      rememberCorrectionRecovery(
        s,
        { ...binding, datasetId: "dataset-0" },
        command(),
      ),
    ).toEqual(command());
  });
  it("stops on inaccessible storage, failed writes, unavailable key inventory and read-back mismatch", () => {
    const c = command();
    const unreadable = new Store();
    unreadable.getItem = () => {
      throw Error("blocked");
    };
    expect(() => readCorrectionRecovery(unreadable, binding)).toThrow();
    const unwritable = new Store();
    unwritable.setItem = () => {
      throw Error("quota");
    };
    expect(() => rememberCorrectionRecovery(unwritable, binding, c)).toThrow(
      "未发送",
    );
    expect(unwritable.length).toBe(0);
    const keys = new Store();
    keys.setItem("unrelated", "value");
    keys.key = () => {
      throw Error("blocked");
    };
    expect(() => rememberCorrectionRecovery(keys, binding, c)).toThrow(
      "未发送",
    );
    expect(keys.length).toBe(1);
    const mismatch = new Store();
    const baseSet = mismatch.setItem.bind(mismatch);
    mismatch.setItem = (k, v) => baseSet(k, v + " ");
    expect(() => rememberCorrectionRecovery(mismatch, binding, c)).toThrow(
      "准确读回",
    );
    expect(mismatch.length).toBe(1);
  });
  it("clears only an identical known-result command; stale results cannot remove a new command", () => {
    const s = new Store(),
      c = command();
    rememberCorrectionRecovery(s, binding, c);
    expect(() =>
      forgetCorrectionRecovery(s, binding, {
        ...c,
        idempotencyKey: "late-other",
      }),
    ).toThrow();
    expect(readCorrectionRecovery(s, binding)).toEqual(c);
    expect(() =>
      forgetCorrectionRecovery(s, binding, {
        ...c,
        input: {
          ...c.input,
          context: { ...c.input.context, freshnessToken: "b".repeat(43) },
        },
      }),
    ).toThrow();
    expect(s.length).toBe(1);
    forgetCorrectionRecovery(s, binding, c);
    expect(readCorrectionRecovery(s, binding)).toBeNull();
  });
  it("preserves a pending command when removal throws or removal cannot be read back as absent", () => {
    const s = new Store(),
      c = command();
    rememberCorrectionRecovery(s, binding, c);
    s.removeItem = () => {
      throw Error("blocked");
    };
    expect(() => forgetCorrectionRecovery(s, binding, c)).toThrow();
    expect(readCorrectionRecovery(s, binding)).toEqual(c);
    s.removeItem = () => {};
    expect(() => forgetCorrectionRecovery(s, binding, c)).toThrow("尚未清除");
    expect(s.length).toBe(1);
  });
  it("shares the exact current handover frame contract and rejects historical client proof fields", () => {
    const c = command();
    expect(recordAcceptanceCorrectionSchema.parse(c).input).toEqual(
      inspectHandoverSchema.parse(c.input),
    );
    for (const input of [
      { ...c.input, sourceId: "chosen-client-source" },
      { ...c.input, writeEpoch: 0 },
      { ...c.input, context: { ...c.input.context, qualificationId: "old" } },
      { ...c.input, target: { ...c.input.target, revision: 2147483648 } },
    ]) {
      expect(inspectHandoverSchema.safeParse(input).success).toBe(false);
      expect(
        recordAcceptanceCorrectionSchema.safeParse({ ...c, input }).success,
      ).toBe(false);
    }
  });
});
it("keeps owner statement and fields exact, separate from support commands, and refuses a late same-key different correction", () => {
  const s = new Store(),
    c = command();
  rememberCorrectionRecovery(s, binding, c);
  expect(readCorrectionRecovery(new Store(s.data), binding)).toEqual(c);
  const changed = { ...c, statement: "another owner statement" };
  expect(sameCorrectionRecoveryCommand(c, changed)).toBe(false);
  expect(() => forgetCorrectionRecovery(s, binding, changed)).toThrow();
  expect(readCorrectionRecovery(s, binding)?.statement).toBe("本人更正说明");
  expect([...s.data.keys()][0]).toContain("acceptance-correction-recovery");
});
