import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import NativeWorkspace from "../src/components/native-workspace";
import { it, expect, vi } from "vitest";
import {
  WorkspaceApiError,
  workspaceApi,
} from "../src/components/workspace-api";
import { amendedRegistrationRejected } from "../src/components/native-acceptance-amendment-support";
import { amendedSupportCommandHash } from "../src/shared/acceptance-amendment-support-client";
import { hash } from "../src/server/context-layer/common";
import type { RegisterAmendedAcceptanceSupport } from "../src/shared/acceptance-amendment-support";
it.each([400, 401, 403, 409, 413, 422, 429, 500, 503])(
  "amended UI classifies actual HTTP %s independently of an unknown network or malformed response",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "synthetic" }), { status }),
      ),
    );
    try {
      let error: unknown;
      try {
        await workspaceApi(
          "/v2/workspace/business-sources/register-amended-acceptance-support",
          "POST",
          {},
        );
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(WorkspaceApiError);
      expect(amendedRegistrationRejected(error)).toBe(
        [400, 401, 403, 409, 413, 422].includes(status),
      );
      expect(amendedRegistrationRejected(new Error("network uncertain"))).toBe(
        false,
      );
      expect(
        amendedRegistrationRejected(new SyntaxError("malformed JSON")),
      ).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
it("amended UI command digests equal server digests while preserving the original full context locator", async () => {
  const command: RegisterAmendedAcceptanceSupport = {
    input: {
      scope: "work",
      writeEpoch: 1,
      target: { objectId: "mem_original", revision: 3 },
      member: { objectId: "mem_person", revision: 2 },
      context: {
        contextId: "c75168b2-7014-4d7c-bf78-d95fa8a1539c",
        freshnessToken: "a".repeat(43),
      },
    },
    future: { objectId: "mem_future", revision: 2 },
    effect: "register_amended_acceptance_support",
    idempotencyKey: "synthetic",
  };
  expect(await amendedSupportCommandHash(command)).toBe(hash(command));
  const changed = structuredClone(command);
  changed.input.context.freshnessToken = "b".repeat(43);
  expect(await amendedSupportCommandHash(changed)).not.toBe(
    await amendedSupportCommandHash(command),
  );
  const reordered = {
    idempotencyKey: command.idempotencyKey,
    effect: command.effect,
    future: command.future,
    input: command.input,
  };
  expect(await amendedSupportCommandHash(reordered)).toBe(hash(command));
});

it("amended UI parent initially keeps recovery unready without restoring Context or sending a registration", () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  try {
    const html = renderToStaticMarkup(
      createElement(NativeWorkspace, {
        user: {
          id: "synthetic-owner",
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
    expect(html).toContain("正在检查本页修订事项的待核对记录");
    expect(html).not.toContain("独立核验并登记当前依据");
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
