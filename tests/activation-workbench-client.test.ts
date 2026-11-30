import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { ActivationRecoveryProvider } from "../src/components/activation-recovery";
import PreparedActivation from "../src/components/prepared-activation";
import {
  activationCandidatesSchema,
  activationCandidatesInput,
  activationLocatorFromCommand,
} from "../src/shared/activation-workbench";
import type { MigrationWorkspaceStatus } from "../src/shared/legacy-migration";
const ownerId = randomUUID(),
  runId = randomUUID(),
  ticket = { token: randomUUID(), epoch: 2 };
const status: MigrationWorkspaceStatus = {
  mode: "maintenance",
  backend: "legacy",
  writeEpoch: 2,
  maintenance: ticket,
  activationAvailable: false,
  preparation: {
    runId,
    status: "prepared_isolated",
    active: false,
    expiresAt: "2026-10-30T00:00:00.000Z",
    report: {
      snapshotToken: "synthetic",
      checkedAt: "2026-10-29T00:00:00.000Z",
      status: "reviewable",
      counts: {},
      dispositions: {
        mapped: 0,
        preserved_pending: 0,
        excluded: 0,
        conflict: 0,
      },
      domainRecords: 0,
      reviewRecords: 0,
      captures: 0,
      objects: 0,
      blockers: [],
      notes: [],
      details: [],
      detailsComplete: true,
    },
  },
  sources: [],
  items: [],
  moreSources: false,
  moreItems: false,
};
afterEach(() => vi.unstubAllGlobals());
it("initial owner UI renders an explicit disabled read action without HTTP, Storage or credential output", () => {
  const fetch = vi.fn(),
    storage = {
      getItem: vi.fn(() => {
        throw Error("no read during render");
      }),
    };
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("sessionStorage", storage);
  const html = renderToStaticMarkup(
    createElement(
      ActivationRecoveryProvider,
      {
        ownerId,
        route: {
          backend: "legacy",
          mode: "maintenance",
          datasetId: "default",
          writeEpoch: 2,
        },
        onRefresh: vi.fn(),
      },
      createElement(PreparedActivation, { status }),
    ),
  );
  expect(html).toContain("读取本次完整恢复清单");
  expect(html).toContain("disabled");
  expect(html).not.toContain(ticket.token);
  expect(html).not.toContain('type="checkbox"');
  expect(fetch).not.toHaveBeenCalled();
  expect(storage.getItem).not.toHaveBeenCalled();
});
it.each(["owner-route", "epoch", "active"])(
  "route %s changes remove stale prepared action",
  (fault) => {
    const route = {
      backend: "legacy" as "legacy" | "pcl",
      mode: "maintenance" as "maintenance" | "active",
      datasetId: "default",
      writeEpoch: 2,
    };
    if (fault === "owner-route") {
      route.backend = "pcl";
      route.datasetId = "restore:synthetic";
    }
    if (fault === "epoch") route.writeEpoch = 3;
    if (fault === "active") route.mode = "active";
    const html = renderToStaticMarkup(
      createElement(
        ActivationRecoveryProvider,
        { ownerId, route, onRefresh: vi.fn() },
        createElement(PreparedActivation, { status }),
      ),
    );
    expect(html).not.toContain("读取本次完整恢复清单");
    expect(html).not.toContain(ticket.token);
  },
);
it("initial recovery provider also mounts on new route with no history HTTP or restored authorization", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const html = renderToStaticMarkup(
    createElement(
      ActivationRecoveryProvider,
      {
        ownerId,
        route: {
          backend: "pcl",
          mode: "active",
          datasetId: "restore:synthetic",
          writeEpoch: 3,
        },
        onRefresh: vi.fn(),
      },
      createElement("p", null, "新工作台"),
    ),
  );
  expect(html).toContain("新工作台");
  expect(fetch).not.toHaveBeenCalled();
});
const response = () => ({
  ownerId,
  datasetId: "default",
  writeEpoch: 2,
  preparationRunId: runId,
  checkedAt: "2026-10-29T00:00:00.000Z",
  expiresAt: "2026-10-30T00:00:00.000Z",
  deploymentAvailable: false,
  permission: "none",
  canApply: false,
  records: [
    {
      runId: randomUUID(),
      status: "verified_isolated",
      createdAt: "2026-10-29T00:00:00.000Z",
      expiresAt: "2026-10-30T00:00:00.000Z",
      counts: { captures: 2 },
    },
  ],
});
it.each([
  "extra",
  "duplicate",
  "overflow",
  "permission",
  "credential",
  "status",
])("strict complete candidate schema rejects %s", (fault) => {
  const r = response() as Record<string, unknown>;
  const rows = r.records as ReturnType<typeof response>["records"];
  if (fault === "extra") r.selected = rows[0].runId;
  if (fault === "duplicate") rows.push(rows[0]);
  if (fault === "overflow")
    r.records = Array.from({ length: 33 }, () => ({
      ...rows[0],
      runId: randomUUID(),
    }));
  if (fault === "permission") r.canApply = true;
  if (fault === "credential") r.maintenance = ticket;
  if (fault === "status") Object.assign(rows[0], { status: "active" });
  expect(activationCandidatesSchema.safeParse(r).success).toBe(false);
});
it("candidate request has exact preparation and maintenance fields and never accepts activation authority", () => {
  expect(
    activationCandidatesInput.parse({ runId, maintenance: ticket }),
  ).toEqual({ runId, maintenance: ticket });
  expect(
    activationCandidatesInput.safeParse({
      runId,
      maintenance: ticket,
      restoreRunId: randomUUID(),
    }).success,
  ).toBe(false);
});
it("locator generation refuses hidden credential or changed acknowledgement command shapes", async () => {
  const c = {
    preparationRunId: runId,
    restoreRunId: randomUUID(),
    maintenance: ticket,
    acknowledgement: "unique_truth_forward_repair_only" as const,
    idempotencyKey: randomUUID(),
  };
  await expect(
    activationLocatorFromCommand({
      ...c,
      maintenance: { ...ticket, permission: true },
    } as typeof c),
  ).rejects.toBeDefined();
  await expect(
    activationLocatorFromCommand({ ...c, extra: true } as typeof c),
  ).rejects.toBeDefined();
});
