import { nativePersonTransferForwardSchema } from "../shared/native-transfer-forward";
import { nativePersonTransferForwardRetirementSchema } from "../shared/native-transfer-retirement";
import { nativeTransferForwardSchema } from "../shared/native-transfer-forward";
import { nativeTransferForwardRetirementSchema } from "../shared/native-transfer-retirement";
import { NativeTransferClosureService } from "./context-layer/native-transfer-closure";
import { nativeTransferClosureSchema } from "../shared/native-transfer-closure";
import { nativePersonTransferRetirementSchema } from "../shared/native-transfer-retirement";
import { nativePersonTransferActivationSchema } from "../shared/native-transfer-activation";
import { NativeTransferRetirementService } from "./context-layer/native-transfer-retirement";
import { nativeTransferRetirementSchema } from "../shared/native-transfer-retirement";
import { NativeTransferActivationService } from "./context-layer/native-transfer-activation";
import { nativeTransferActivationSchema } from "../shared/native-transfer-activation";
import { NativeTransferFreezeService } from "./context-layer/native-transfer-freeze";
import { nativeTransferFreezeSchema } from "../shared/native-transfer-freeze";
import { PortableOriginSealsService } from "./context-layer/portable-origin-seals";
import { NativeRestoreActivationService } from "./context-layer/native-restore-activation";
import { nativeRestoreActivationSchema } from "../shared/native-restore-activation";
import { PortablePartyDirectoryService } from "./context-layer/portable-party-directory";
import {
  originSealCommandSchema,
  originSealStatusInput,
} from "../shared/portable-origin-seals";
import { ActivationWorkbenchService } from "./context-layer/activation-workbench";
import {
  activationCandidatesInput,
  activationLocatorSchema,
} from "../shared/activation-workbench";
import {
  PreparedActivationService,
  preparedActivationSchema,
} from "./context-layer/activation";
import { PortableOriginRevocationsService } from "./context-layer/portable-origin-revocations";
import {
  issueOriginRevocationsSchema,
  receiveOriginRevocationsSchema,
} from "../shared/portable-origin-revocations";
import { z } from "zod";
import type { Actor } from "../shared/types";
import type { Database } from "./database";
import { DomainError } from "./core";
import { consumeRateLimit, getSessionActor, assertVerifiedActor } from "./auth";
import { requireOwnerRoute } from "./owner-routing";
import { requireWorkspaceOwner } from "./context-layer/workspace";
import { PortabilityService } from "./context-layer/portability";
import { encodePortableZip } from "./context-layer/portable-zip";
import { json as readJson, sha } from "./context-layer/portable-format";
import { readPortableArchive } from "./portable-http";
const epoch = z.number().int().min(1).max(2147483646);
const exportInput = z.strictObject({ writeEpoch: epoch });
const cancelInput = exportInput.extend({ runId: z.uuid() });
const json = (value: unknown) =>
  Response.json(value, { headers: { "Cache-Control": "no-store" } });
/** Verified owner session only; backup, isolated inspection and explicit guarded transitions. */
export async function handleNativePortability(
  request: Request,
  path: string,
  db: Database,
  actor: Actor,
  readBody: () => Promise<Record<string, unknown>>,
): Promise<Response> {
  requireWorkspaceOwner(actor);
  if (new URL(request.url).search)
    throw new DomainError(
      400,
      "备份操作不接受其它参数。",
      "invalid_portability_request",
    );
  const portable = new PortabilityService(db);
  async function session(tx: Database) {
    const current = await getSessionActor(tx, request);
    if (!current || current.ownerId !== actor.ownerId)
      throw new DomainError(401, "登录已失效，请重新登录。", "unauthenticated");
    requireWorkspaceOwner(current);
    await assertVerifiedActor(tx, current);
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/activate-native-person-transfer-forward",
      "/v2/portability/native-person-transfer-forward-history",
      "/v2/portability/retire-native-person-transfer-forward",
      "/v2/portability/native-person-transfer-forward-retirement-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-person-transfer-forward:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const retirement =
      path.includes("retire-native") || path.includes("retirement-history");
    const value = await readBody();
    if (retirement) {
      const c = nativePersonTransferForwardRetirementSchema.parse(value),
        service = new NativeTransferRetirementService(db, {
          forward: true,
          ordinaryPeople: true,
          reauthorize: session,
        });
      return json(
        path.endsWith("-history")
          ? await service.history(actor, c, request.signal)
          : await service.retire(actor, c, request.signal),
      );
    }
    const c = nativePersonTransferForwardSchema.parse(value),
      service = new NativeTransferActivationService(db, {
        forward: true,
        ordinaryPeople: true,
        reauthorize: session,
      });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, c, request.signal)
        : await service.activate(actor, c, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/activate-native-transfer-forward",
      "/v2/portability/native-transfer-forward-history",
      "/v2/portability/retire-native-transfer-forward",
      "/v2/portability/native-transfer-forward-retirement-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-transfer-forward:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const retirement =
      path.includes("retire-native") || path.includes("retirement-history");
    const value = await readBody();
    if (retirement) {
      const c = nativeTransferForwardRetirementSchema.parse(value),
        service = new NativeTransferRetirementService(db, {
          forward: true,
          reauthorize: session,
        });
      return json(
        path.endsWith("-history")
          ? await service.history(actor, c, request.signal)
          : await service.retire(actor, c, request.signal),
      );
    }
    const c = nativeTransferForwardSchema.parse(value),
      service = new NativeTransferActivationService(db, {
        forward: true,
        reauthorize: session,
      });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, c, request.signal)
        : await service.activate(actor, c, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/close-native-transfer",
      "/v2/portability/native-transfer-closure-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-transfer-closure:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const c = nativeTransferClosureSchema.parse(await readBody()),
      service = new NativeTransferClosureService(db, { reauthorize: session });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, c, request.signal)
        : await service.close(actor, c, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/retire-native-person-transfer",
      "/v2/portability/native-person-transfer-retirement-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-person-retirement:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const c = nativePersonTransferRetirementSchema.parse(await readBody()),
      service = new NativeTransferRetirementService(db, {
        reauthorize: session,
        ordinaryPeople: true,
      });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, c, request.signal)
        : await service.retire(actor, c, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/retire-native-transfer",
      "/v2/portability/native-transfer-retirement-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-transfer-retirement:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const input = nativeTransferRetirementSchema.parse(await readBody()),
      service = new NativeTransferRetirementService(db, {
        reauthorize: session,
      });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, input, request.signal)
        : await service.retire(actor, input, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/activate-native-person-transfer",
      "/v2/portability/native-person-transfer-activation-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-person-transfer:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const input = nativePersonTransferActivationSchema.parse(await readBody()),
      service = new NativeTransferActivationService(db, {
        ordinaryPeople: true,
        reauthorize: session,
      });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, input, request.signal)
        : await service.activate(actor, input, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/activate-native-transfer",
      "/v2/portability/native-transfer-activation-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-transfer-activation:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const input = nativeTransferActivationSchema.parse(await readBody()),
      service = new NativeTransferActivationService(db, {
        reauthorize: session,
      });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, input, request.signal)
        : await service.activate(actor, input, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/freeze-native-transfer",
      "/v2/portability/native-transfer-freeze-history",
      "/v2/portability/native-transfer-freeze-status",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-transfer-freeze:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const input = nativeTransferFreezeSchema.parse(await readBody());
    const service = new NativeTransferFreezeService(db, {
      reauthorize: session,
    });
    return json(
      path.endsWith("-history")
        ? await service.history(actor, input, request.signal)
        : path.endsWith("-status")
          ? await service.status(actor, input, request.signal)
          : await service.freeze(actor, input, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/activate-native-restore",
      "/v2/portability/native-restore-activation-history",
    ].includes(path)
  ) {
    const isHistory = path.endsWith("-history");
    const deployment = () => {
      if (
        !isHistory &&
        process.env.CONTEXT_LAYER_NATIVE_RESTORE_ACTIVATION !== "owner-v1"
      )
        throw new DomainError(
          503,
          "普通备份启用尚未开放，请保留恢复记录。",
          "native_restore_activation_unavailable",
        );
    };
    deployment();
    await session(db);
    await consumeRateLimit(
      db,
      `native-restore-activation:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const input = nativeRestoreActivationSchema.parse(await readBody());
    const service = new NativeRestoreActivationService(db, {
      deploymentCheck: deployment,
      reauthorize: async (tx) => {
        deployment();
        await session(tx);
      },
    });
    return json(
      isHistory
        ? await service.history(actor, input, request.signal)
        : await service.activate(actor, input, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/register-origin-party-directory",
      "/v2/portability/origin-party-directory-history",
      "/v2/portability/origin-party-directory-status",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-party-directory:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const service = new PortablePartyDirectoryService(db, {
        reauthorize: session,
      }),
      input = await readBody();
    return json(
      path.endsWith("-history")
        ? await service.history(actor, input, request.signal)
        : path.endsWith("-status")
          ? await service.status(actor, input, request.signal)
          : await service.register(actor, input, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/register-origin-package-seal",
      "/v2/portability/origin-package-seal-history",
      "/v2/portability/origin-package-seal-status",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-origin-seal:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const service = new PortableOriginSealsService(db, {
        reauthorize: session,
      }),
      input = await readBody();
    return json(
      path.endsWith("-status")
        ? await service.status(
            actor,
            originSealStatusInput.parse(input),
            request.signal,
          )
        : path.endsWith("-history")
          ? await service.history(
              actor,
              originSealCommandSchema.parse(input),
              request.signal,
            )
          : await service.register(
              actor,
              originSealCommandSchema.parse(input),
              request.signal,
            ),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/prepared-activation-candidates",
      "/v2/portability/prepared-activation-locator",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-activation-read:${actor.ownerId}:${path}`,
      5,
      60,
    );
    const options = { reauthorize: async (tx: Database) => session(tx) };
    return json(
      path.endsWith("-candidates")
        ? await new ActivationWorkbenchService(db, options).candidates(
            actor,
            activationCandidatesInput.parse(await readBody()),
            request.signal,
          )
        : await new PreparedActivationService(db, options).locateForOwner(
            actor,
            activationLocatorSchema.parse(await readBody()),
            request.signal,
          ),
    );
  }
  if (
    request.method === "POST" &&
    path === "/v2/portability/prepared-activation-history"
  ) {
    await session(db);
    await consumeRateLimit(
      db,
      `native-activation-history:${actor.ownerId}`,
      5,
      60,
    );
    return json(
      await new PreparedActivationService(db, {
        reauthorize: async (tx) => session(tx),
      }).historyForOwner(
        actor,
        preparedActivationSchema.parse(await readBody()),
        request.signal,
      ),
    );
  }
  if (
    request.method === "POST" &&
    path === "/v2/portability/activate-prepared"
  ) {
    const deployment = () => {
      if (process.env.CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION !== "owner-v1")
        throw new DomainError(
          503,
          "正式切换尚未开放，请保留准备记录。",
          "activation_deployment_unavailable",
        );
    };
    deployment();
    await session(db);
    await consumeRateLimit(db, `native-activation:${actor.ownerId}`, 5, 60);
    const input = preparedActivationSchema.parse(await readBody());
    return json(
      await new PreparedActivationService(db, {
        reauthorize: async (tx) => {
          deployment();
          await session(tx);
        },
      }).activateForOwner(actor, input, request.signal),
    );
  }
  if (
    request.method === "POST" &&
    [
      "/v2/portability/issue-origin-revocations",
      "/v2/portability/receive-origin-revocations",
      "/v2/portability/origin-revocation-history",
    ].includes(path)
  ) {
    await session(db);
    await consumeRateLimit(db, `native-origin:${actor.ownerId}:${path}`, 5, 60);
    const service = new PortableOriginRevocationsService(db, {
        reauthorize: async (tx) => session(tx),
      }),
      input = await readBody();
    if (path.endsWith("/issue-origin-revocations"))
      return json(
        await service.issue(
          actor,
          issueOriginRevocationsSchema.parse(input),
          request.signal,
        ),
      );
    if (path.endsWith("/origin-revocation-history"))
      return json(
        await service.history(
          actor,
          receiveOriginRevocationsSchema.parse(input),
          request.signal,
        ),
      );
    return json(
      await service.receive(
        actor,
        receiveOriginRevocationsSchema.parse(input),
        request.signal,
      ),
    );
  }
  const inspectId = path.match(
    /^\/v2\/portability\/restores\/([0-9a-f-]{36})$/,
  )?.[1];
  async function ordinaryRun(tx: Database, id: string) {
    z.uuid().parse(id);
    if (
      !(
        await tx.query(
          "SELECT 1 FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2 AND preparation_run_id IS NULL",
          [actor.ownerId, id],
        )
      ).rows.length
    )
      throw new DomainError(404, "找不到此隔离检查。", "restore_not_found");
  }
  if (
    request.method === "GET" &&
    (path === "/v2/portability/restores" || inspectId)
  )
    return db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl");
      await session(tx);
      if (inspectId) {
        await ordinaryRun(tx, inspectId);
        const result = await new PortabilityService(tx).inspect(
          actor,
          inspectId,
        );
        if (result.active) return json(result);
        const hasSeal =
          (
            await tx.query(
              "SELECT 1 FROM pcl_portability_origin_seals WHERE owner_id=$1 AND restore_run_id=$2 LIMIT 1",
              [actor.ownerId, inspectId],
            )
          ).rows.length > 0;
        if (!hasSeal) return json(result);
        const route = await requireOwnerRoute(tx, actor.ownerId, "pcl");
        const sourcePackageQualification = await new PortableOriginSealsService(
          tx,
          { reauthorize: session },
        ).status(
          actor,
          { writeEpoch: route.writeEpoch, restoreRunId: inspectId },
          request.signal,
        );
        const hasDirectory =
          (
            await tx.query(
              "SELECT 1 FROM pcl_portability_party_commands WHERE owner_id=$1 AND restore_run_id=$2 LIMIT 1",
              [actor.ownerId, inspectId],
            )
          ).rows.length > 0;
        const partyAssociation = hasDirectory
          ? await new PortablePartyDirectoryService(tx, {
              reauthorize: session,
            }).status(
              actor,
              { writeEpoch: route.writeEpoch, restoreRunId: inspectId },
              request.signal,
            )
          : undefined;
        return json({
          ...result,
          sourcePackageQualification,
          ...(partyAssociation ? { partyAssociation } : {}),
        });
      }
      return json(await new PortabilityService(tx).listRestorations(actor));
    });
  if (
    request.method !== "POST" ||
    ![
      "/v2/portability/export",
      "/v2/portability/restore",
      "/v2/portability/cancel",
    ].includes(path)
  )
    throw new DomainError(404, "找不到此备份操作。", "not_found");
  await consumeRateLimit(db, `native-archive:${actor.ownerId}`, 5, 60);
  if (path === "/v2/portability/restore") {
    const raw = request.headers.get("x-workspace-epoch");
    if (!raw || !/^[0-9]+$/.test(raw))
      throw new DomainError(
        400,
        "请重新读取工作台后上传。",
        "invalid_portability_request",
      );
    const writeEpoch = epoch.parse(Number(raw));
    await db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl", writeEpoch);
      await session(tx);
    });
    const bundle = await readPortableArchive(request);
    return db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl", writeEpoch);
      await session(tx);
      return json(await new PortabilityService(tx).restore(actor, bundle));
    });
  }
  const input = (
    path === "/v2/portability/export" ? exportInput : cancelInput
  ).parse(await readBody());
  if (path === "/v2/portability/cancel")
    return db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl", input.writeEpoch);
      await session(tx);
      const id = (input as z.infer<typeof cancelInput>).runId;
      await ordinaryRun(tx, id);
      return json(await new PortabilityService(tx).cancel(actor, id));
    });
  await db.transaction(async (tx) => {
    await requireOwnerRoute(tx, actor.ownerId, "pcl", input.writeEpoch);
    await session(tx);
  });
  const bundle = await portable.export(actor);
  const bytes = encodePortableZip(bundle);
  const manifest = z
    .object({ packageId: z.uuid() })
    .parse(readJson(bundle.files[0].bytes));
  return db.transaction(async (tx) => {
    await requireOwnerRoute(tx, actor.ownerId, "pcl", input.writeEpoch);
    await session(tx);
    await new PortabilityService(tx).verifyNativeExport(actor, {
      packageId: manifest.packageId,
      digest: sha(bundle.files[0].bytes),
    });
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `attachment; filename="context-backup-v2-${manifest.packageId}.zip"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Archive-Capability": "isolated-restore-only",
      },
    });
  });
}
