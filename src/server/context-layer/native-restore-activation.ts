import { anyNativeTransferReceiptSchema } from "../../shared/native-transfer-activation";
import { randomUUID } from "node:crypto";
import type { Actor } from "../../shared/types";
import {
  nativeRestoreActivationSchema,
  nativeRestoreReceiptSchema,
} from "../../shared/native-restore-activation";
import type { Database } from "../database";
import { DomainError } from "../core";
import { lockOwnerRoute, requireOwnerRoute } from "../owner-routing";
import { mcpResource } from "../oauth";
import { hash, lockOwner } from "./common";
import {
  activationAuthorization,
  activationState,
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import { PortabilityService } from "./portability";
import { invalidatePortableCopies } from "./portability-control";

const table = "pcl_native_restore_admissions";
type Row = {
  idempotency_key: string;
  input_hash: string;
  restore_run_id: string;
  dataset_id: string;
  activation_id: string;
  activation_epoch: number;
  receipt: unknown;
  status: string;
  transfer_authority: unknown;
};
const fail = (): never => {
  throw new DomainError(
    409,
    "恢复启用条件已变化，请保留原命令核对。",
    "native_restore_activation_changed",
  );
};
export class NativeRestoreActivationService {
  constructor(
    private readonly db: Database,
    private readonly options: ActivationAuthorizationOptions & {
      deploymentCheck?: () => void;
      transfer?: {
        commandHash: string;
        evidence: unknown;
        receipt: unknown;
        resolve: (
          tx: Database,
        ) => ReturnType<PortabilityService["resolveNativeActivation"]>;
      };
    } = {},
  ) {}
  private async rows(tx: Database, owner: string) {
    const rows = (
      await tx.query<Row>(
        `SELECT * FROM ${table} WHERE owner_id=$1 LIMIT 129`,
        [owner],
      )
    ).rows;
    if (rows.length > 128)
      throw new DomainError(
        413,
        "恢复启用历史超过本次容量。",
        "native_restore_activation_capacity",
      );
    return rows;
  }
  private result(
    actor: Actor,
    c: ReturnType<typeof nativeRestoreActivationSchema.parse>,
    row?: Row,
  ) {
    let receipt = null;
    if (row) {
      const r = (
        row.transfer_authority
          ? anyNativeTransferReceiptSchema
          : nativeRestoreReceiptSchema
      ).parse(row.receipt);
      if (
        row.idempotency_key !== c.idempotencyKey ||
        row.input_hash !== hash(c) ||
        row.restore_run_id !== c.restoreRunId ||
        row.dataset_id !== `restore:${c.restoreRunId}` ||
        row.activation_id !== r.activationId ||
        r.restoreRunId !== c.restoreRunId ||
        r.writeEpoch !== c.writeEpoch + 1 ||
        Number(row.activation_epoch) !== r.writeEpoch ||
        !["active", "revoked"].includes(row.status)
      )
        fail();
      receipt = r;
    }
    return {
      purpose: "history_locator_only" as const,
      permission: "none" as const,
      canApply: false as const,
      ownerId: actor.ownerId,
      commandHash: hash(c),
      restoreRunId: c.restoreRunId,
      status: receipt
        ? ("activation_history_found" as const)
        : ("activation_history_not_found" as const),
      requestStillMayBeInFlight: !receipt,
      receipt,
    };
  }
  async history(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = nativeRestoreActivationSchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId),
        result = this.result(
          actor,
          c,
          (await this.rows(tx, actor.ownerId)).find(
            (r) => r.idempotency_key === c.idempotencyKey,
          ),
        );
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      return result;
    });
  }
  async activate(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = nativeRestoreActivationSchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal),
      now = this.options.now ?? (() => new Date());
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const rows = await this.rows(tx, actor.ownerId),
        prior = rows.find((r) => r.idempotency_key === c.idempotencyKey);
      if (prior) {
        const before = await activationState(tx, actor.ownerId),
          result = this.result(actor, c, prior);
        await gate.auth(tx);
        await lockOwnerRoute(tx, actor.ownerId);
        assertActivationState(before, await activationState(tx, actor.ownerId));
        gate.check();
        return result;
      }
      if (rows.length >= 128)
        throw new DomainError(
          413,
          "恢复启用历史超过本次容量。",
          "native_restore_activation_capacity",
        );
      if (rows.some((r) => r.restore_run_id === c.restoreRunId)) fail();
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      const portable = new PortabilityService(tx, { now }),
        candidate = this.options.transfer
          ? await this.options.transfer.resolve(tx)
          : await portable.resolveNativeActivation(actor, c.restoreRunId);
      if (route.datasetId !== candidate.sourceDatasetId) fail();
      const oldAdmissions = (
        await tx.query<{ row: Record<string, unknown> }>(
          `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1 LIMIT 129`,
          [actor.ownerId],
        )
      ).rows.map((r) => r.row);
      if (oldAdmissions.length !== rows.length) fail();
      const oldPreparedAdmissions = (
        await tx.query<{ row: Record<string, unknown> }>(
          "SELECT to_jsonb(a) AS row FROM pcl_dataset_admissions a WHERE owner_id=$1 LIMIT 4097",
          [actor.ownerId],
        )
      ).rows.map((r) => r.row);
      const routeRow = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(r) AS row FROM pcl_owner_routes r WHERE owner_id=$1",
          [actor.ownerId],
        )
      ).rows[0]?.row;
      if (!routeRow) fail();
      const truthBeforeRetirement = await activationState(
        tx,
        actor.ownerId,
        false,
        undefined,
        [table, "pcl_owner_routes", "pcl_restore_runs"],
      );
      const retiringDatasets = [
        candidate.sourceDatasetId,
        ...(
          await tx.query<{ dataset_id: string }>(
            "SELECT dataset_id FROM pcl_restore_runs WHERE owner_id=$1 AND status IN ('verified_isolated','lifecycle_pending') AND dataset_id<>$2 LIMIT 4097",
            [actor.ownerId, candidate.datasetId],
          )
        ).rows.map((r) => r.dataset_id),
      ];
      const protectedBefore = await activationState(
          tx,
          actor.ownerId,
          true,
          retiringDatasets,
        ),
        beforeAdmission = await activationState(
          tx,
          actor.ownerId,
          false,
          undefined,
          [table],
        );
      const receipt = (
        this.options.transfer
          ? anyNativeTransferReceiptSchema
          : nativeRestoreReceiptSchema
      ).parse(
        this.options.transfer?.receipt ?? {
          activationId: randomUUID(),
          restoreRunId: c.restoreRunId,
          writeEpoch: c.writeEpoch + 1,
          status: "activated",
          trust: this.options.transfer
            ? "cross_instance_personless_frozen_source"
            : "same_instance_native_current_control",
          repairPolicy: "forward_only",
        },
      );
      if (
        receipt.restoreRunId !== c.restoreRunId ||
        receipt.writeEpoch !== c.writeEpoch + 1
      )
        fail();
      const written = (
        await tx.query<{ row: unknown }>(
          `INSERT INTO ${table}(owner_id,dataset_id,restore_run_id,activation_id,source_instance,source_portability_id,package_id,package_digest,source_basis,content_basis,activation_epoch,idempotency_key,input_hash,status,receipt,transfer_authority)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14::jsonb,$15::jsonb) RETURNING to_jsonb(${table}) AS row`,
          [
            actor.ownerId,
            candidate.datasetId,
            c.restoreRunId,
            receipt.activationId,
            candidate.sourceInstance,
            candidate.sourcePortabilityId,
            candidate.packageId,
            candidate.digest,
            candidate.sourceBasis,
            candidate.contentBasis,
            receipt.writeEpoch,
            c.idempotencyKey,
            this.options.transfer?.commandHash ?? hash(c),
            JSON.stringify(receipt),
            this.options.transfer
              ? JSON.stringify(this.options.transfer.evidence)
              : null,
          ],
        )
      ).rows;
      if (written.length !== 1) fail();
      const persisted = written[0].row as Record<string, unknown>;
      const { created_at: createdAt, ...admission } = persisted;
      if (typeof createdAt !== "string") fail();
      assertActivationState(
        hash(admission),
        hash({
          owner_id: actor.ownerId,
          dataset_id: candidate.datasetId,
          restore_run_id: c.restoreRunId,
          activation_id: receipt.activationId,
          source_instance: candidate.sourceInstance,
          source_portability_id: candidate.sourcePortabilityId,
          package_id: candidate.packageId,
          package_digest: candidate.digest,
          source_basis: candidate.sourceBasis,
          content_basis: candidate.contentBasis,
          activation_epoch: receipt.writeEpoch,
          idempotency_key: c.idempotencyKey,
          input_hash: this.options.transfer?.commandHash ?? hash(c),
          status: "active",
          receipt,
          transfer_authority: this.options.transfer?.evidence ?? null,
        }),
      );
      await gate.auth(tx);
      assertActivationState(
        hash(candidate),
        hash(
          this.options.transfer
            ? await this.options.transfer.resolve(tx)
            : await portable.resolveNativeActivation(actor, c.restoreRunId),
        ),
      );
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      assertActivationState(
        beforeAdmission,
        await activationState(tx, actor.ownerId, false, undefined, [table]),
      );
      gate.check();
      if (now().getTime() >= Date.parse(candidate.expiresAt)) fail();
      if (this.options.transfer) {
        const activated = await tx.query(
          "UPDATE pcl_restore_runs SET status='activated',basis_hash=$3 WHERE owner_id=$1 AND id=$2 AND (basis_hash IS NULL OR basis_hash=$3) RETURNING id",
          [actor.ownerId, c.restoreRunId, candidate.sourceBasis],
        );
        if (activated.rows.length !== 1) fail();
      } else {
        await tx.query(
          "UPDATE pcl_restore_runs SET status='activated' WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, c.restoreRunId],
        );
      }
      const switched = await tx.query(
        "UPDATE pcl_owner_routes r SET active_dataset_id=$2,write_epoch=$3,updated_at=now() WHERE owner_id=$1 AND to_jsonb(r)=$4::jsonb RETURNING *",
        [
          actor.ownerId,
          candidate.datasetId,
          receipt.writeEpoch,
          JSON.stringify(routeRow),
        ],
      );
      if (switched.rows.length !== 1) fail();
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        receipt.writeEpoch,
        candidate.datasetId,
      );
      assertActivationState(
        truthBeforeRetirement,
        await activationState(tx, actor.ownerId, false, undefined, [
          table,
          "pcl_owner_routes",
          "pcl_restore_runs",
        ]),
      );
      await tx.query(
        `UPDATE ${table} SET status='revoked' WHERE owner_id=$1 AND dataset_id<>$2 AND status='active'`,
        [actor.ownerId, candidate.datasetId],
      );
      // Old material and pending calls are removed with the retired dataset; account controls remain.
      await tx.query(
        "UPDATE pcl_dataset_admissions SET status='revoked' WHERE owner_id=$1 AND dataset_id=$2 AND status='active'",
        [actor.ownerId, candidate.sourceDatasetId],
      );
      await tx.query("DELETE FROM pcl_datasets WHERE owner_id=$1 AND id=$2", [
        actor.ownerId,
        candidate.sourceDatasetId,
      ]);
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
      await tx.query(
        `INSERT INTO pcl_jobs(owner_id,dataset_id,sequence,scope)
        SELECT $1,$2,max(c.sequence),COALESCE(s.scope,o.scope) FROM pcl_commits c
        LEFT JOIN pcl_captures s ON s.owner_id=c.owner_id AND s.dataset_id=c.dataset_id AND s.id=c.target_id
        LEFT JOIN pcl_objects o ON o.owner_id=c.owner_id AND o.dataset_id=c.dataset_id AND o.id=c.target_id
        WHERE c.owner_id=$1 AND c.dataset_id=$2 AND COALESCE(s.scope,o.scope) IS NOT NULL
        GROUP BY COALESCE(s.scope,o.scope) ON CONFLICT DO NOTHING`,
        [actor.ownerId, candidate.datasetId],
      );
      await invalidatePortableCopies(tx, actor.ownerId);
      const after = await activationState(tx, actor.ownerId);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        receipt.writeEpoch,
        candidate.datasetId,
      );
      assertActivationState(
        protectedBefore,
        await activationState(tx, actor.ownerId, true, retiringDatasets),
      );
      assertActivationState(after, await activationState(tx, actor.ownerId));
      const final = (
        await tx.query<{ row: unknown }>(
          `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1 AND dataset_id=$2`,
          [actor.ownerId, candidate.datasetId],
        )
      ).rows;
      if (final.length !== 1) fail();
      assertActivationState(hash(written[0].row), hash(final[0].row));
      const finalAdmissions = (
        await tx.query<{ row: unknown }>(
          `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1 LIMIT 129`,
          [actor.ownerId],
        )
      ).rows
        .map((r) => hash(r.row))
        .sort();
      assertActivationState(
        hash(
          [
            ...oldAdmissions.map((r) =>
              hash({
                ...r,
                status: r.status === "active" ? "revoked" : r.status,
              }),
            ),
            hash(written[0].row),
          ].sort(),
        ),
        hash(finalAdmissions),
      );
      const finalPreparedAdmissions = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(a) AS row FROM pcl_dataset_admissions a WHERE owner_id=$1 LIMIT 4097",
          [actor.ownerId],
        )
      ).rows
        .map((r) => hash(r.row))
        .sort();
      assertActivationState(
        hash(
          oldPreparedAdmissions
            .map((r) =>
              hash({
                ...r,
                status:
                  r.dataset_id === candidate.sourceDatasetId &&
                  r.status === "active"
                    ? "revoked"
                    : r.status,
              }),
            )
            .sort(),
        ),
        hash(finalPreparedAdmissions),
      );
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        receipt.writeEpoch,
        candidate.datasetId,
      );
      assertActivationState(after, await activationState(tx, actor.ownerId));
      gate.check();
      if (now().getTime() >= Date.parse(candidate.expiresAt)) fail();
      this.options.deploymentCheck?.();
      return {
        purpose: "native_restore_activated" as const,
        ownerId: actor.ownerId,
        commandHash: this.options.transfer?.commandHash ?? hash(c),
        receipt,
      };
    });
  }
}
