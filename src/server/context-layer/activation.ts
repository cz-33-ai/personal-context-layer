import {
  activationAuthorization,
  activationState,
  activationLegacyState,
  assertActivationState,
  type ActivationAuthorizationOptions,
  type ActivationAuthorization,
} from "./activation-authorization";
import { activationLocatorSchema } from "../../shared/activation-workbench";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type {
  PreparedActivationInput,
  ActivationReceipt,
} from "../../shared/activation";
import type { Database } from "../database";
import { DomainError } from "../core";
import { lockOwnerRoute, requireOwnerRoute } from "../owner-routing";
import { authorizeLegacyControl } from "./legacy-lifecycle";
import { authorizeScope, hash } from "./common";
import { LegacyMigrationService } from "./legacy-migration";
import { PortabilityService } from "./portability";
import { invalidateLegacyPreparations } from "./legacy-migration-control";
import { invalidatePortableCopies } from "./portability-control";
import { mcpResource } from "../oauth";
export const preparedActivationSchema = z.strictObject({
  preparationRunId: z.uuid(),
  restoreRunId: z.uuid(),
  maintenance: z.strictObject({
    token: z.uuid(),
    epoch: z.number().int().min(1).max(2147483645),
  }),
  acknowledgement: z.literal("unique_truth_forward_repair_only"),
  idempotencyKey: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
});
function conflict(code: string): never {
  throw new DomainError(409, "切换条件已变化，请重新核对。", code);
}
interface AdmissionRow {
  input_hash: string;
  dataset_id: string;
  receipt: unknown;
  activation_id: string;
  preparation_run_id: string;
  restore_run_id: string;
  activation_epoch: number;
  status: string;
}
const receiptSchema = z.strictObject({
  activationId: z.uuid(),
  preparationRunId: z.uuid(),
  restoreRunId: z.uuid(),
  status: z.literal("activated"),
  writeEpoch: z.number().int().min(1),
  repairPolicy: z.literal("forward_only"),
  trust: z.literal("same_instance_current_control"),
  duplicate: z.literal(false),
});
function matchedReceipt(
  row: AdmissionRow,
  request: Pick<PreparedActivationInput, "preparationRunId" | "restoreRunId">,
  commandHash: string,
  historyOnly = false,
): ActivationReceipt {
  if (row.input_hash !== commandHash)
    conflict("activation_idempotency_conflict");
  const p = receiptSchema.safeParse(row.receipt);
  if (!p.success) conflict("activation_history_changed");
  const r = p.data;
  if (
    r.activationId !== row.activation_id ||
    r.preparationRunId !== request.preparationRunId ||
    r.restoreRunId !== request.restoreRunId ||
    r.preparationRunId !== row.preparation_run_id ||
    r.restoreRunId !== row.restore_run_id ||
    r.writeEpoch !== Number(row.activation_epoch) ||
    row.dataset_id !== `restore:${r.restoreRunId}` ||
    (row.status !== "active" && !(historyOnly && row.status === "revoked"))
  )
    conflict("activation_history_changed");
  return r;
}
/** Trusted internal kernel plus independent owner consumer; public adapter requires explicit rollout configuration. */
export class PreparedActivationService {
  constructor(
    private readonly db: Database,
    private readonly options: ActivationAuthorizationOptions = {},
  ) {}
  async activate(
    actor: Actor,
    input: PreparedActivationInput,
  ): Promise<ActivationReceipt> {
    return this.execute(actor, input);
  }
  async activateForOwner(
    actor: Actor,
    input: PreparedActivationInput,
    signal?: AbortSignal,
  ): Promise<ActivationReceipt> {
    const gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.execute(actor, input, gate);
  }
  async historyForOwner(actor: Actor, value: unknown, signal?: AbortSignal) {
    const parsed = preparedActivationSchema.safeParse(value);
    if (!parsed.success)
      throw new DomainError(
        400,
        "切换原命令格式不正确。",
        "invalid_activation",
      );
    const request = parsed.data,
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      const route = await lockOwnerRoute(tx, actor.ownerId);
      if (!route) conflict("activation_route_unavailable");
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId);
      const rows = (
        await tx.query<AdmissionRow>(
          "SELECT * FROM pcl_dataset_admissions WHERE owner_id=$1 AND idempotency_key=$2",
          [actor.ownerId, request.idempotencyKey],
        )
      ).rows;
      if (rows.length > 1) conflict("activation_history_changed");
      const receipt = rows[0]
        ? matchedReceipt(rows[0], request, hash(request), true)
        : null;
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      return {
        purpose: "history_locator_only" as const,
        permission: "none" as const,
        canApply: false as const,
        ownerId: actor.ownerId,
        commandHash: hash(request),
        status: receipt
          ? "activation_history_found"
          : "activation_history_not_found",
        requestStillMayBeInFlight: !receipt,
        receipt,
      };
    });
  }
  async locateForOwner(actor: Actor, value: unknown, signal?: AbortSignal) {
    const locator = activationLocatorSchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      if (!(await lockOwnerRoute(tx, actor.ownerId)))
        conflict("activation_route_unavailable");
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId);
      const rows = (
        await tx.query<AdmissionRow>(
          "SELECT * FROM pcl_dataset_admissions WHERE owner_id=$1 AND idempotency_key=$2",
          [actor.ownerId, locator.idempotencyKey],
        )
      ).rows;
      if (rows.length > 1) conflict("activation_history_changed");
      const receipt = rows[0]
        ? matchedReceipt(rows[0], locator, locator.originalCommandHash, true)
        : null;
      if (receipt && receipt.writeEpoch !== locator.writeEpoch + 1)
        conflict("activation_history_changed");
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      return {
        purpose: "history_locator_only" as const,
        permission: "none" as const,
        canApply: false as const,
        ownerId: actor.ownerId,
        locator,
        status: receipt
          ? ("activation_history_found" as const)
          : ("activation_history_not_found" as const),
        requestStillMayBeInFlight: !receipt,
        receipt,
      };
    });
  }
  private async execute(
    actor: Actor,
    input: PreparedActivationInput,
    gate?: ActivationAuthorization,
  ): Promise<ActivationReceipt> {
    authorizeLegacyControl(actor);
    const parsed = preparedActivationSchema.safeParse(input);
    if (!parsed.success)
      throw new DomainError(400, "切换请求格式不正确。", "invalid_activation");
    const request = parsed.data,
      inputHash = hash(request),
      now = this.options.now ?? (() => new Date());
    return this.db.transaction(async (tx) => {
      const route = await lockOwnerRoute(tx, actor.ownerId);
      if (!route) conflict("activation_route_unavailable");
      const routeBefore = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(r) AS row FROM pcl_owner_routes r WHERE owner_id=$1",
          [actor.ownerId],
        )
      ).rows[0]?.row;
      await gate?.auth(tx);
      gate?.check();
      await authorizeScope(tx, actor, "work", "manage");
      await authorizeScope(tx, actor, "personal", "manage");
      const prior = (
        await tx.query<AdmissionRow>(
          "SELECT * FROM pcl_dataset_admissions WHERE owner_id=$1 AND idempotency_key=$2 FOR UPDATE",
          [actor.ownerId, request.idempotencyKey],
        )
      ).rows[0];
      if (prior) {
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          route.writeEpoch,
          prior.dataset_id,
        );
        const originalReceipt = matchedReceipt(prior, request, hash(request));
        if (route.backend !== "pcl" || route.datasetId !== prior.dataset_id)
          conflict("activation_route_changed");
        const before = gate ? await activationState(tx, actor.ownerId) : null;
        await gate?.auth(tx);
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          originalReceipt.writeEpoch,
          prior.dataset_id,
        );
        if (before)
          assertActivationState(
            before,
            await activationState(tx, actor.ownerId),
          );
        gate?.check();
        return { ...originalReceipt, duplicate: true };
      }
      if (
        (
          await tx.query(
            "SELECT 1 FROM pcl_dataset_admissions WHERE owner_id=$1 AND (preparation_run_id=$2 OR restore_run_id=$3)",
            [actor.ownerId, request.preparationRunId, request.restoreRunId],
          )
        ).rows.length
      )
        conflict("activation_already_consumed");
      const preparation = {
        runId: request.preparationRunId,
        maintenance: request.maintenance,
      };
      const source = await new LegacyMigrationService(tx, {
        now,
      }).resolvePrepared(actor, preparation);
      const candidate = await new PortabilityService(tx, {
        now,
      }).resolvePreparedActivation(actor, preparation, request.restoreRunId);
      const expiry = Math.min(
        new Date(source.expiresAt).getTime(),
        new Date(candidate.expiresAt).getTime(),
      );
      if (now().getTime() >= expiry) conflict("activation_expired");
      const protectedBefore = gate
        ? await activationState(tx, actor.ownerId, true, source.datasetId)
        : null;
      const legacyBefore = gate
        ? await activationLegacyState(tx, actor.ownerId)
        : null;
      gate?.check();
      const receipt: ActivationReceipt = {
        activationId: randomUUID(),
        preparationRunId: request.preparationRunId,
        restoreRunId: request.restoreRunId,
        status: "activated",
        writeEpoch: route.writeEpoch + 1,
        repairPolicy: "forward_only",
        trust: "same_instance_current_control",
        duplicate: false,
      };
      const insertedAdmission = await tx.query<{ row: unknown }>(
        `INSERT INTO pcl_dataset_admissions(owner_id,dataset_id,activation_id,preparation_run_id,restore_run_id,source_instance,package_digest,source_basis,content_basis,lifecycle_revision,activation_epoch,idempotency_key,input_hash,status,receipt)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14::jsonb) RETURNING to_jsonb(pcl_dataset_admissions) AS row`,
        [
          actor.ownerId,
          candidate.datasetId,
          receipt.activationId,
          request.preparationRunId,
          request.restoreRunId,
          candidate.sourceInstance,
          candidate.digest,
          candidate.sourceBasis,
          candidate.contentBasis,
          candidate.lifecycleRevision,
          receipt.writeEpoch,
          request.idempotencyKey,
          inputHash,
          JSON.stringify(receipt),
        ],
      );
      await tx.query(
        "UPDATE pcl_restore_runs SET status='activated' WHERE owner_id=$1 AND id=$2",
        [actor.ownerId, request.restoreRunId],
      );
      await tx.query(
        "UPDATE pcl_legacy_migration_runs SET status='activated' WHERE owner_id=$1 AND id=$2",
        [actor.ownerId, request.preparationRunId],
      );
      assertActivationState(
        hash(routeBefore),
        hash(
          (
            await tx.query<{ row: unknown }>(
              "SELECT to_jsonb(r) AS row FROM pcl_owner_routes r WHERE owner_id=$1",
              [actor.ownerId],
            )
          ).rows[0]?.row,
        ),
      );
      await tx.query(
        "UPDATE pcl_owner_routes SET backend='pcl',active_dataset_id=$2,mode='active',write_epoch=$3,maintenance_token=NULL,resumed_token=NULL,updated_at=now() WHERE owner_id=$1",
        [actor.ownerId, candidate.datasetId, receipt.writeEpoch],
      );
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        receipt.writeEpoch,
        candidate.datasetId,
      );
      // Full old rows are already preserved in the admitted archive, under deletion controls.
      // Billing usage, tombstones, aliases and the old numeric head remain independent controls.
      if (legacyBefore)
        assertActivationState(
          legacyBefore,
          await activationLegacyState(tx, actor.ownerId),
        );
      for (const table of [
        "context_proposals",
        "context_revisions",
        "context_items",
        "context_jobs",
        "context_sources",
        "context_audit",
        "context_idempotency",
      ])
        await tx.query(`DELETE FROM ${table} WHERE owner_id=$1`, [
          actor.ownerId,
        ]);
      // OAuth schema is initialized by the product; missing deployment prerequisites fail atomically.
      await tx.query(
        "UPDATE oauth_grants g SET revoked_at=COALESCE(g.revoked_at,now()) WHERE g.owner_id=$1 AND NOT EXISTS(SELECT 1 FROM pcl_oauth_contracts c WHERE c.owner_id=g.owner_id AND c.grant_id=g.id AND c.client_id=g.client_id AND c.contract='pcl-v2' AND c.resource=$2)",
        [actor.ownerId, mcpResource(undefined, "pcl-v2")],
      );
      await tx.query(
        "UPDATE oauth_tokens SET revoked_at=COALESCE(revoked_at,now()) WHERE grant_id IN (SELECT id FROM oauth_grants WHERE owner_id=$1 AND revoked_at IS NOT NULL)",
        [actor.ownerId],
      );
      await tx.query(
        "UPDATE oauth_codes SET consumed_at=COALESCE(consumed_at,now()) WHERE grant_id IN (SELECT id FROM oauth_grants WHERE owner_id=$1 AND revoked_at IS NOT NULL)",
        [actor.ownerId],
      );
      await tx.query(
        "UPDATE oauth_requests SET consumed_at=COALESCE(consumed_at,now()) WHERE owner_id=$1 AND resource<>$2",
        [actor.ownerId, mcpResource(undefined, "pcl-v2")],
      );
      await tx.query(
        "DELETE FROM pcl_state WHERE owner_id=$1 AND dataset_id=$2",
        [actor.ownerId, candidate.datasetId],
      );
      // Rebuild State from truth. Processing descriptions stay inert; no old job or call is replayed.
      await tx.query(
        `INSERT INTO pcl_jobs(owner_id,dataset_id,sequence,scope)
      SELECT $1,$2,max(c.sequence),COALESCE(s.scope,o.scope) FROM pcl_commits c
      LEFT JOIN pcl_captures s ON s.owner_id=c.owner_id AND s.dataset_id=c.dataset_id AND s.id=c.target_id
      LEFT JOIN pcl_objects o ON o.owner_id=c.owner_id AND o.dataset_id=c.dataset_id AND o.id=c.target_id
      WHERE c.owner_id=$1 AND c.dataset_id=$2 AND COALESCE(s.scope,o.scope) IS NOT NULL
      GROUP BY COALESCE(s.scope,o.scope) ON CONFLICT DO NOTHING`,
        [actor.ownerId, candidate.datasetId],
      );
      await invalidateLegacyPreparations(tx, actor.ownerId);
      await invalidatePortableCopies(tx, actor.ownerId);
      await tx.query(
        "DELETE FROM pcl_datasets WHERE owner_id=$1 AND id=$2 AND id<>$3",
        [actor.ownerId, source.datasetId, candidate.datasetId],
      );
      if (now().getTime() >= expiry) conflict("activation_expired");
      if (gate) {
        const admission = (
          await tx.query<{ row: unknown }>(
            "SELECT to_jsonb(a) AS row FROM pcl_dataset_admissions a WHERE owner_id=$1 AND dataset_id=$2",
            [actor.ownerId, candidate.datasetId],
          )
        ).rows;
        if (insertedAdmission.rows.length !== 1 || admission.length !== 1)
          conflict("activation_history_changed");
        assertActivationState(
          hash(insertedAdmission.rows[0].row),
          hash(admission[0].row),
        );
        const before = await activationState(tx, actor.ownerId);
        await gate.auth(tx);
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          receipt.writeEpoch,
          candidate.datasetId,
        );
        if (protectedBefore)
          assertActivationState(
            protectedBefore,
            await activationState(tx, actor.ownerId, true, source.datasetId),
          );
        assertActivationState(before, await activationState(tx, actor.ownerId));
        gate.check();
        if (now().getTime() >= expiry) conflict("activation_expired");
      }
      return receipt;
    });
  }
}
