import { readPortableArchive } from "./portable-http";
import { encodePortableZip } from "./context-layer/portable-zip";
import { consumeRateLimit } from "./auth";
import { PortabilityService } from "./context-layer/portability";
import { z } from "zod";
import type { Actor } from "../shared/types";
import type { MigrationWorkspaceStatus } from "../shared/legacy-migration";
import type { Database } from "./database";
import { DomainError } from "./core";
import { lockOwnerRoute } from "./owner-routing";
import {
  authorizeLegacyControl,
  LegacyLifecycleService,
} from "./context-layer/legacy-lifecycle";
import {
  MaintenanceService,
  type MaintenanceTicket,
} from "./context-layer/maintenance";
import { LegacyMigrationService } from "./context-layer/legacy-migration";
const maintenanceSchema = z.strictObject({
  token: z.uuid(),
  epoch: z.number().int().min(1).max(2147483646),
});
const runSchema = z.strictObject({ runId: z.uuid() });

export async function migrationWorkspaceStatus(
  db: Database,
  actor: Actor,
): Promise<MigrationWorkspaceStatus> {
  authorizeLegacyControl(actor);
  return db.transaction(async (tx) => {
    const route = await lockOwnerRoute(tx, actor.ownerId);
    if (!route) throw new DomainError(404, "账户不可用。", "not_found");
    const status: MigrationWorkspaceStatus = {
      mode: route.mode,
      backend: route.backend,
      writeEpoch: route.writeEpoch,
      maintenance:
        route.mode === "maintenance" && route.maintenanceToken
          ? { token: route.maintenanceToken, epoch: route.writeEpoch }
          : null,
      preparation: null,
      sources: [],
      items: [],
      moreSources: false,
      moreItems: false,
      activationAvailable: false,
    };
    if (
      route.mode !== "maintenance" ||
      route.backend !== "legacy" ||
      route.datasetId !== "default"
    )
      return status;
    const run = (
      await tx.query<{ id: string }>(
        "SELECT id FROM pcl_legacy_migration_runs WHERE owner_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
        [actor.ownerId],
      )
    ).rows[0];
    if (run)
      status.preparation = await new LegacyMigrationService(tx).inspect(
        actor,
        run.id,
      );
    for (const [table, label, key, more] of [
      ["context_sources", "title", "sources", "moreSources"],
      ["context_items", "subject", "items", "moreItems"],
    ] as const) {
      const rows = (
        await tx.query<{ id: string; label: string; scope: string }>(
          `SELECT id,${label} AS label,scope FROM ${table} WHERE owner_id=$1 ORDER BY id LIMIT 101`,
          [actor.ownerId],
        )
      ).rows;
      status[key] = rows.slice(0, 100);
      status[more] = rows.length > 100;
    }
    return status;
  });
}
/** Verified owner session is supplied by HTTP; no bearer grant or activation adapter. */
export async function handleMigrationControl(
  request: Request,
  path: string,
  db: Database,
  actor: Actor,
  readBody: () => Promise<Record<string, unknown>>,
): Promise<Response> {
  authorizeLegacyControl(actor);
  const json = (value: unknown) =>
    Response.json(value, { headers: { "Cache-Control": "no-store" } });
  if (path === "/migration/status" && request.method === "GET") {
    if (new URL(request.url).search)
      throw new DomainError(
        400,
        "状态查询不接受其它参数。",
        "invalid_migration",
      );
    return json(await migrationWorkspaceStatus(db, actor));
  }
  if (request.method !== "POST")
    throw new DomainError(404, "找不到此迁移操作。", "not_found");
  if (["/migration/archive", "/migration/restore-archive"].includes(path)) {
    if (new URL(request.url).search)
      throw new DomainError(
        400,
        "备份操作不接受额外参数。",
        "invalid_migration",
      );
    await consumeRateLimit(db, `migration-archive:${actor.ownerId}`, 5, 60);
    const portable = new PortabilityService(db);
    if (path === "/migration/archive") {
      const input = z
        .strictObject({ runId: z.uuid(), maintenance: maintenanceSchema })
        .parse(await readBody());
      const bundle = await portable.exportPrepared(actor, input);
      const bytes = encodePortableZip(bundle);
      return new Response(new Uint8Array(bytes), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="context-backup-${input.runId}.zip"`,
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Archive-Capability": "preparation-isolated-restore",
        },
      });
    }
    const input = z
      .strictObject({ runId: z.uuid(), maintenance: maintenanceSchema })
      .parse({
        runId: request.headers.get("x-preparation-run"),
        maintenance: {
          token: request.headers.get("x-maintenance-token"),
          epoch: Number(request.headers.get("x-maintenance-epoch")),
        },
      });
    // Verify ownership and current preparation before consuming a potentially large upload.
    await new LegacyMigrationService(db).resolvePrepared(actor, input);
    const bundle = await readPortableArchive(request);
    return json(await portable.restorePrepared(actor, bundle, input));
  }
  const data = await readBody();
  const maintenance = new MaintenanceService(db),
    migration = new LegacyMigrationService(db);
  if (path === "/migration/maintenance") {
    const input = maintenanceSchema.parse(data);
    return json(
      await db.transaction(async (tx) => {
        const route = await lockOwnerRoute(tx, actor.ownerId);
        if (route?.backend !== "legacy" || route.datasetId !== "default")
          throw new DomainError(
            409,
            "此账户不能使用旧资料核对流程。",
            "migration_route_unavailable",
          );
        return new MaintenanceService(tx).enter(actor, input);
      }),
    );
  }
  if (path === "/migration/resume")
    return json(await maintenance.resume(actor, maintenanceSchema.parse(data)));
  if (path === "/migration/preview")
    return json(
      await migration.preview(
        actor,
        z.strictObject({ maintenance: maintenanceSchema }).parse(data)
          .maintenance,
      ),
    );
  if (path === "/migration/prepare")
    return json(
      await migration.prepare(
        actor,
        data as unknown as Parameters<LegacyMigrationService["prepare"]>[1],
      ),
    );
  if (path === "/migration/delete")
    return json(
      await new LegacyLifecycleService(db).delete(
        actor,
        data as unknown as Parameters<LegacyLifecycleService["delete"]>[1],
      ),
    );
  if (path === "/migration/cancel")
    return json(await migration.cancel(actor, runSchema.parse(data).runId));
  if (path === "/migration/readiness") {
    const input = z
      .strictObject({ runId: z.uuid(), maintenance: maintenanceSchema })
      .parse(data);
    return json(
      await db.transaction(async (tx) => {
        const result = await new LegacyMigrationService(tx).readiness(
          actor,
          input,
        );
        if (
          result.status === "review_ready" &&
          (await new PortabilityService(tx).verifyPreparedRestoration(
            actor,
            input,
          ))
        ) {
          const check = result.checks.find((c) => c.key === "restore")!;
          check.status = "passed";
          check.detail =
            "本次正式完整包已恢复到独立副本，资料、删除限制与恢复内容重新核验一致。";
        }
        return result;
      }),
    );
  }
  if (path === "/migration/download") {
    const parsed = z
      .strictObject({ runId: z.uuid(), maintenance: maintenanceSchema })
      .parse(data);
    const result = await migration.exportPrepared(
      actor,
      parsed as { runId: string; maintenance: MaintenanceTicket },
    );
    if (result.status !== "exported")
      throw new DomainError(
        409,
        "这份准备已经失效，请重新检查资料。",
        "migration_export_unavailable",
      );
    return new Response(new Uint8Array(result.file.bytes), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${result.file.path}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Archive-Capability": "isolated-inspection-only",
      },
    });
  }
  throw new DomainError(404, "找不到此迁移操作。", "not_found");
}
