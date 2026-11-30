import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi, afterEach } from "vitest";
import {
  amendmentFileBytes,
  matchedConsumption,
  sendAmendmentStore,
  sendAmendmentConsumption,
} from "../src/shared/acceptance-amendment-material-client";
import { hash } from "../src/server/context-layer/common";
import type { ConsumeAcceptanceAmendment } from "../src/shared/acceptance-amendment-consumption";
import NativeAcceptanceAmendment, {
  NativeAmendmentConsumptionHistory,
} from "../src/components/native-acceptance-amendment";
import type {
  MemoryRecord,
  PublishedContext,
} from "../src/shared/context-layer";
const binding = {
  ownerId: "synthetic-owner",
  datasetId: "default",
  writeEpoch: 1,
};
const command = (): ConsumeAcceptanceAmendment => ({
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
  future: { objectId: "F1", revision: 1 },
  sourceId: "amsource_c75168b2-7014-4d7c-bf78-d95fa8a1539c",
  effect: "consume_same_holder_terms_amendment",
  idempotencyKey: "exact-consume",
});
const response = (
  status:
    | "consumed"
    | "history_found"
    | "deleted"
    | "history_not_found" = "history_found",
) => ({
  ...binding,
  commandHash: hash(command()),
  commandFuture: command().future,
  commandSourceId: command().sourceId,
  permission: "none",
  canApply: false,
  effectWriteImplemented: true,
  qualificationRegistered: false,
  currentTermsInstalled: status === "consumed",
  purpose:
    status === "consumed"
      ? "acceptance_amendment_consumed"
      : "history_locator_only",
  status,
  ...(status === "history_not_found"
    ? { requestStillMayBeInFlight: true }
    : {
        sourceId: command().sourceId,
        evidence: { objectId: "event", revision: 1 },
        future: { objectId: "F1", revision: 2 },
        ...(status === "consumed"
          ? { validUntil: "2026-10-28T00:00:10.000Z" }
          : {}),
      }),
});
afterEach(() => vi.unstubAllGlobals());
it.each(["consumed", "history_found", "deleted", "history_not_found"] as const)(
  "accurately correlates %s without turning historical results into current permission",
  async (status) => {
    expect(
      await matchedConsumption(response(status), binding, command()),
    ).toEqual(response(status));
  },
);
it.each([
  "owner",
  "dataset",
  "epoch",
  "hash",
  "future",
  "source",
  "event",
  "permission",
  "terms",
  "unknown",
  "extra",
])(
  "rejects wrong %s consumption metadata and preserves unknown outcome",
  async (kind) => {
    const r = structuredClone(response()) as Record<string, unknown>;
    if (kind === "owner") r.ownerId = "other";
    if (kind === "dataset") r.datasetId = "other";
    if (kind === "epoch") r.writeEpoch = 2;
    if (kind === "hash") r.commandHash = "0".repeat(64);
    if (kind === "future") r.future = { objectId: "F1", revision: 3 };
    if (kind === "source")
      r.commandSourceId = "amsource_c75168b2-7014-4d7c-bf78-d95fa8a1539d";
    if (kind === "event") r.evidence = { objectId: "event", revision: 2 };
    if (kind === "permission") r.permission = "manage";
    if (kind === "terms") r.currentTermsInstalled = true;
    if (kind === "unknown") r.status = "success";
    if (kind === "extra") r.preview = {};
    expect(await matchedConsumption(r, binding, command())).toBeNull();
  },
);
it("a changed original Context cannot borrow the old command's result", async () => {
  const c = command();
  c.input.context.freshnessToken = "b".repeat(43);
  expect(await matchedConsumption(response(), binding, c)).toBeNull();
});
it.each(["store", "consume"])(
  "%s cannot send before exact durable readback",
  async (kind) => {
    const send = vi.fn(async () => ({})),
      remember = vi.fn(() => {
        throw Error("readback failure");
      });
    const c = command();
    if (kind === "store")
      await expect(
        sendAmendmentStore(
          {
            input: c.input,
            future: c.future,
            effect: "store_same_holder_terms_amendment",
            originalBase64: btoa('{"synthetic":"body"}'),
            idempotencyKey: "store",
          },
          remember,
          () => {},
          send,
        ),
      ).rejects.toThrow();
    else
      await expect(
        sendAmendmentConsumption(c, remember, () => {}, send),
      ).rejects.toThrow();
    expect(remember).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  },
);
it.each(["store", "consume"])(
  "%s checks cancellation/expiry again after saving the locator",
  async (kind) => {
    const send = vi.fn(async () => ({})),
      remember = vi.fn();
    let calls = 0;
    const guard = () => {
        if (++calls === 2) throw Error("expired");
      },
      c = command();
    if (kind === "store")
      await expect(
        sendAmendmentStore(
          {
            input: c.input,
            future: c.future,
            effect: "store_same_holder_terms_amendment",
            originalBase64: btoa('{"synthetic":"body"}'),
            idempotencyKey: "store",
          },
          remember,
          guard,
          send,
        ),
      ).rejects.toThrow();
    else
      await expect(
        sendAmendmentConsumption(c, remember, guard, send),
      ).rejects.toThrow();
    expect(remember).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  },
);
it("store dispatch preserves the exact raw body in memory and persists only its locator", async () => {
  const c = command(),
    body = btoa('{"synthetic":"body"}'),
    events: string[] = [],
    saved: unknown[] = [];
  await sendAmendmentStore(
    {
      input: c.input,
      future: c.future,
      effect: "store_same_holder_terms_amendment",
      originalBase64: body,
      idempotencyKey: "store",
    },
    (locator) => {
      events.push("remember");
      saved.push(locator);
      expect(locator.originalDigest).toBe(
        createHash("sha256").update(atob(body)).digest("hex"),
      );
    },
    () => {},
    async (sent) => {
      events.push("send");
      expect(sent.originalBase64).toBe(body);
      return {};
    },
  );
  expect(events).toEqual(["remember", "send"]);
  expect(JSON.stringify(saved)).not.toMatch(
    /originalBase64|freshnessToken|contextId/,
  );
});
it.each([
  "empty",
  "utf8",
  "BOM",
  "oversized",
  "notCanonical",
  "duplicate",
  "depth",
])(
  "file parser rejects %s without normalizing or authenticating it",
  (kind) => {
    let bytes = new TextEncoder().encode('{"payload":{}}');
    if (kind === "empty") bytes = new Uint8Array();
    if (kind === "utf8") bytes = new Uint8Array([255]);
    if (kind === "BOM") bytes = new Uint8Array([239, 187, 191, 123, 125]);
    if (kind === "oversized") bytes = new Uint8Array(262145);
    if (kind === "notCanonical")
      bytes = new TextEncoder().encode(' {"payload":{}}');
    if (kind === "duplicate")
      bytes = new TextEncoder().encode('{"payload":{},"payload":{}}');
    if (kind === "depth")
      bytes = new TextEncoder().encode("[".repeat(34) + "0" + "]".repeat(34));
    expect(() => amendmentFileBytes(bytes)).toThrow();
  },
);
it("initial material and recovery rendering do not read files, restore confirmation or issue HTTP", () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const target = {
      id: "original-F",
      revision: 1,
      payload: {
        kind: "future_item",
        subject: "合成事项",
        terms: {
          handoverBasis: { member: { objectId: "member", revision: 1 } },
        },
      },
    } as unknown as MemoryRecord,
    context = {
      contextId: command().input.context.contextId,
      freshnessToken: command().input.context.freshnessToken,
      expiresAt: "2026-10-28T00:00:10.000Z",
    } as PublishedContext;
  const html = renderToStaticMarkup(
    createElement(NativeAcceptanceAmendment, {
      target,
      context,
      binding,
      scope: "work",
      busy: false,
      onCancel: () => {},
      onStorePending: () => {},
      onStoreSent: () => {},
      onStoreRejected: () => {},
      onConsumptionRejected: () => {},
      onConsumptionPending: () => {},
      onConsumptionLocated: async () => {},
      onUncertain: () => {},
    }),
  );
  expect(html).toContain("请选择，不会自动选定");
  expect(html).not.toContain('type="file"');
  expect(html).not.toContain('checked=""');
  const history = renderToStaticMarkup(
    createElement(NativeAmendmentConsumptionHistory, {
      binding,
      command: command(),
      onLocated: async () => {},
    }),
  );
  expect(history).toContain("只查询本次修订应用历史");
  expect(fetcher).not.toHaveBeenCalled();
});
