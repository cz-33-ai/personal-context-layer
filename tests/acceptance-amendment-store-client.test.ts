import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi, afterEach } from "vitest";
import NativeAmendmentStoreHistory from "../src/components/native-acceptance-amendment-store-history";
import NativeWorkspace from "../src/components/native-workspace";
import {
  storeLocatorFromCommand,
  matchedStoreLocator,
} from "../src/shared/acceptance-amendment-store-client";
import { amendmentCommandHash } from "../src/server/context-layer/acceptance-amendment-storage";
import { acceptanceAmendmentDigest } from "../src/server/context-layer/acceptance-amendment-material";
import { workspaceApi } from "../src/components/workspace-api";
import type { StoreAcceptanceAmendment } from "../src/shared/acceptance-amendment-store";
const binding = {
  ownerId: "synthetic-owner",
  datasetId: "default",
  writeEpoch: 1,
};
const command = (): StoreAcceptanceAmendment => ({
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
  future: { objectId: "accepted-F1", revision: 1 },
  effect: "store_same_holder_terms_amendment",
  idempotencyKey: "synthetic-material-command",
  originalBase64: Buffer.from('{"synthetic":"完整修订原文"}').toString(
    "base64",
  ),
});
const response = async () => {
  const locator = await storeLocatorFromCommand(command());
  return {
    policyVersion: "acceptance-amendment-store-locator-1",
    purpose: "history_locator_only",
    permission: "none",
    canApply: false,
    materialStored: false,
    qualificationRegistered: false,
    currentTermsInstalled: false,
    currentTrust: "pending",
    ...binding,
    locator,
    checkedAt: "2026-10-28T00:00:00.000Z",
    validUntil: "2026-10-28T00:00:10.000Z",
    status: "history_found",
    sourceId: "amsource_c75168b2-7014-4d7c-bf78-d95fa8a1539c",
    historyKey: acceptanceAmendmentDigest({
      policyVersion: "acceptance-amendment-material-history-1",
      scope: locator.scope,
      futureId: locator.future.objectId,
      successorRevision: 2,
    }),
    requestStillMayBeInFlight: false,
    storedVerifiedAt: "2026-10-27T00:00:00.000Z",
    storedValidUntil: "2026-10-27T00:00:09.000Z",
  };
};
afterEach(() => {
  vi.unstubAllGlobals();
});
it("browser ephemeral hashes match exact server command semantics and raw bytes without returning the body", async () => {
  const c = command(),
    result = await storeLocatorFromCommand(c);
  expect(result.originalCommandHash).toBe(amendmentCommandHash(c));
  expect(result.originalDigest).toBe(
    createHash("sha256")
      .update(Buffer.from(c.originalBase64, "base64"))
      .digest("hex"),
  );
  expect(Object.keys(result).sort()).toEqual([
    "future",
    "idempotencyKey",
    "originalCommandHash",
    "originalDigest",
    "scope",
    "writeEpoch",
  ]);
  expect(JSON.stringify(result)).not.toMatch(
    /originalBase64|context|freshnessToken|完整修订原文/,
  );
  const reordered = {
    ...c,
    input: {
      ...c.input,
      context: {
        freshnessToken: c.input.context.freshnessToken,
        contextId: c.input.context.contextId,
      },
    },
  };
  expect(await storeLocatorFromCommand(reordered)).toEqual(result);
  const changed = command();
  changed.input.context.freshnessToken = "b".repeat(43);
  expect((await storeLocatorFromCommand(changed)).originalCommandHash).not.toBe(
    result.originalCommandHash,
  );
  const copied = command(),
    pending = storeLocatorFromCommand(copied);
  copied.originalBase64 = Buffer.from("mutated caller").toString("base64");
  expect(await pending).toEqual(result);
});
it.each(["base64", "UTF8", "oversized", "revision", "extra"])(
  "ephemeral hash refuses malformed %s without echoing any body",
  async (kind) => {
    const c = command();
    if (kind === "base64") c.originalBase64 = "***";
    if (kind === "UTF8")
      c.originalBase64 = Buffer.from([255, 254, 253]).toString("base64");
    if (kind === "oversized")
      c.originalBase64 = Buffer.alloc(262145, 65).toString("base64");
    if (kind === "revision") c.future.revision = 2;
    if (kind === "extra")
      (c as unknown as Record<string, unknown>).preview = "not-permit";
    await expect(storeLocatorFromCommand(c)).rejects.toThrow(
      "完整材料或原保存命令无法准确定位",
    );
  },
);
it("historical responses stay distinct from current trust even after old stored/read windows expire", async () => {
  const r = await response();
  expect(await matchedStoreLocator(r, binding, r.locator)).toEqual(r);
  const rest: Record<string, unknown> = { ...r };
  delete rest.storedVerifiedAt;
  delete rest.storedValidUntil;
  expect(
    await matchedStoreLocator(
      { ...rest, status: "deleted" },
      binding,
      r.locator,
    ),
  ).toMatchObject({ status: "deleted", currentTrust: "pending" });
  const missing = { ...rest };
  delete missing.sourceId;
  delete missing.historyKey;
  expect(
    await matchedStoreLocator(
      {
        ...missing,
        status: "history_not_found",
        requestStillMayBeInFlight: true,
      },
      binding,
      r.locator,
    ),
  ).toMatchObject({
    status: "history_not_found",
    requestStillMayBeInFlight: true,
  });
});
it.each([
  "owner",
  "dataset",
  "epoch",
  "scope",
  "future",
  "key",
  "hash",
  "digest",
  "historyKey",
  "sourceId",
  "policy",
  "purpose",
  "permission",
  "canApply",
  "materialStored",
  "qualified",
  "currentTerms",
  "trust",
  "inFlight",
  "readWindow",
  "storedWindow",
  "missing",
  "body",
])(
  "client refuses mismatched %s instead of clearing a locator",
  async (kind) => {
    const r = await response(),
      locator = structuredClone(r.locator),
      bad: Record<string, unknown> = structuredClone(r);
    if (kind === "owner") bad.ownerId = "other";
    if (kind === "dataset") bad.datasetId = "other";
    if (kind === "epoch") bad.writeEpoch = 2;
    if (kind === "scope") (bad.locator as typeof locator).scope = "personal";
    if (kind === "future")
      (bad.locator as typeof locator).future.objectId = "other";
    if (kind === "key")
      (bad.locator as typeof locator).idempotencyKey = "other";
    if (kind === "hash")
      (bad.locator as typeof locator).originalCommandHash = "c".repeat(64);
    if (kind === "digest")
      (bad.locator as typeof locator).originalDigest = "d".repeat(64);
    if (kind === "historyKey") bad.historyKey = "c".repeat(64);
    if (kind === "sourceId") bad.sourceId = "amsource_" + "-".repeat(36);
    if (kind === "policy") bad.policyVersion = "other";
    if (kind === "purpose") bad.purpose = "current_permission";
    if (kind === "permission") bad.permission = "write";
    if (kind === "canApply") bad.canApply = true;
    if (kind === "materialStored") bad.materialStored = true;
    if (kind === "qualified") bad.qualificationRegistered = true;
    if (kind === "currentTerms") bad.currentTermsInstalled = true;
    if (kind === "trust") bad.currentTrust = "current";
    if (kind === "inFlight") bad.requestStillMayBeInFlight = true;
    if (kind === "readWindow") bad.validUntil = "2026-10-28T00:00:11.000Z";
    if (kind === "storedWindow")
      bad.storedValidUntil = "2026-10-27T00:00:11.000Z";
    if (kind === "missing") delete bad.storedVerifiedAt;
    if (kind === "body") bad.originalBase64 = command().originalBase64;
    expect(await matchedStoreLocator(bad, binding, locator)).toBeNull();
  },
);
it("malformed, oversized and mismatched active bindings remain unknown without fallback", async () => {
  const r = await response();
  expect(await matchedStoreLocator(null, binding, r.locator)).toBeNull();
  expect(
    await matchedStoreLocator(
      { ...r, padding: "界".repeat(3000) },
      binding,
      r.locator,
    ),
  ).toBeNull();
  expect(
    await matchedStoreLocator(r, { ...binding, writeEpoch: 2 }, r.locator),
  ).toBeNull();
  expect(
    await matchedStoreLocator(r, binding, { ...r.locator, writeEpoch: 2 }),
  ).toBeNull();
});
it.each([401, 409, 503])(
  "a %s history failure never proves original saving failed",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { message: "synthetic rejection" } }),
            { status },
          ),
      ),
    );
    const locator = await storeLocatorFromCommand(command());
    await expect(
      workspaceApi(
        "/v2/workspace/business-sources/acceptance-amendment-store-locator",
        "POST",
        locator,
      ),
    ).rejects.toBeDefined();
  },
);
it("the recovery panel renders only a manual history action and never starts HTTP or reconstruction", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const locator = await storeLocatorFromCommand(command());
  const html = renderToStaticMarkup(
    createElement(NativeAmendmentStoreHistory, {
      binding,
      locator,
      onLocated: vi.fn(),
    }),
  );
  expect(html).toContain("只查询本次材料保存历史");
  expect(html).not.toContain('type="checkbox"');
  expect(html).not.toContain('type="file"');
  expect(html).not.toContain(command().originalBase64);
  expect(html).not.toContain(command().input.context.freshnessToken);
  expect(fetcher).not.toHaveBeenCalled();
});
it("the parent starts with storage unready and no resumed save or confirmation", () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const html = renderToStaticMarkup(
    createElement(NativeWorkspace, {
      user: {
        id: binding.ownerId,
        email: "synthetic@example.test",
        name: "Synthetic",
      },
      route: {
        backend: "pcl",
        mode: "active",
        datasetId: "default",
        writeEpoch: 1,
      },
      onRouteChange: async () => {},
    }),
  );
  expect(html).not.toContain("只查询本次材料保存历史");
  expect(html).not.toContain('type="file"');
  expect(fetcher).not.toHaveBeenCalled();
});
