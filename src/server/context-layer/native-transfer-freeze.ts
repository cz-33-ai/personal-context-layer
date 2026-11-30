import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import {
  nativeTransferFreezeSchema,
  nativeTransferFreezeReceiptSchema,
  nativeTransferTargetSchema,
} from "../../shared/native-transfer-freeze";
import type { Database } from "../database";
import { DomainError } from "../core";
import { lockOwnerRoute, requireOwnerRoute } from "../owner-routing";
import { hash } from "./common";
import {
  activationAuthorization,
  activationState,
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import { PortabilityService } from "./portability";

type Command = z.infer<typeof nativeTransferFreezeSchema>;
type Receipt = z.infer<typeof nativeTransferFreezeReceiptSchema>;
type Row = {
  owner_id: string;
  idempotency_key: string;
  input_hash: string;
  command: unknown;
  receipt: unknown;
  created_at: string;
};
const table = "pcl_native_transfer_freezes";
const changed = (): never => {
  throw new DomainError(
    409,
    "交接冻结依据已变化，请保留原命令核对。",
    "native_transfer_freeze_changed",
  );
};
const unavailable = (): never => {
  throw new DomainError(
    503,
    "来源交接冻结尚未配置。",
    "native_transfer_freeze_unavailable",
  );
};
export function nativeTransferAuthorization(
  actor: Actor,
  options: ActivationAuthorizationOptions,
  signal?: AbortSignal,
) {
  if (signal?.aborted)
    throw new DomainError(
      409,
      "交接核对已取消，请保留原命令。",
      "native_transfer_freeze_cancelled",
    );
  const gate = activationAuthorization(actor, options, signal);
  const rejected = (error: unknown): never => {
    if (
      error instanceof Error &&
      ["AbortError", "TimeoutError"].includes(error.name)
    )
      throw new DomainError(
        409,
        "交接核对已取消，请保留原命令。",
        "native_transfer_freeze_cancelled",
      );
    throw error;
  };
  return {
    check: () => {
      try {
        gate.check();
      } catch (error) {
        rejected(error);
      }
    },
    auth: async (tx: Database) => {
      try {
        await gate.auth(tx);
      } catch (error) {
        rejected(error);
      }
    },
  };
}
async function sourceRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof DomainError && error.status === 400)
      throw new DomainError(409, error.message, error.code);
    throw error;
  }
}
export class NativeTransferFreezeService {
  constructor(
    private readonly db: Database,
    private readonly options: ActivationAuthorizationOptions & {
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {}
  private configuration(actor: Actor, c: Command) {
    const env = this.options.env ?? process.env;
    if (env.CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE !== "owner-v1") unavailable();
    const raw = env.CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS;
    if (!raw || Buffer.byteLength(raw, "utf8") > 32768) return unavailable();
    let targets: Array<z.infer<typeof nativeTransferTargetSchema>>;
    try {
      targets = z
        .array(nativeTransferTargetSchema)
        .min(1)
        .max(16)
        .parse(JSON.parse(raw));
    } catch {
      return unavailable();
    }
    if (
      new Set(targets.map((t) => t.id)).size !== targets.length ||
      new Set(
        targets.map((t) =>
          hash([
            t.ownerId,
            t.targetInstance,
            t.targetPortabilityId,
            t.targetOwnerId,
          ]),
        ),
      ).size !== targets.length
    )
      unavailable();
    const target = targets.find(
      (t) => t.id === c.targetId && t.ownerId === actor.ownerId,
    );
    if (!target) return unavailable();
    return { target, fingerprint: hash(targets) };
  }
  private async state(
    tx: Database,
    actor: Actor,
    omitted: readonly string[] = [],
  ) {
    const owner = await activationState(
      tx,
      actor.ownerId,
      false,
      undefined,
      omitted,
    );
    // The instance identity is global and is not included by owner_id SQL frames.
    const instance = (
      await tx.query<{ row: unknown }>(
        "SELECT to_jsonb(i) AS row FROM pcl_portability_instance i WHERE id='instance'",
      )
    ).rows;
    return hash({ owner, instance });
  }
  /** History is a credential-free locator, never an excuse to read source bodies. */
  private async historyState(tx: Database, actor: Actor) {
    const state: unknown[] = [];
    let bytes = 0;
    for (const sql of [
      "SELECT to_jsonb(r) AS row FROM pcl_owner_routes r WHERE owner_id=$1 LIMIT 4097",
      `SELECT to_jsonb(r) AS row FROM ${table} r WHERE owner_id=$1 LIMIT 4097`,
      "SELECT to_jsonb(r) AS row FROM sessions r WHERE user_id=$1 LIMIT 4097",
      "SELECT to_jsonb(r) AS row FROM users r WHERE id=$1 LIMIT 4097",
    ]) {
      const rows = (
        await tx.query<{ row: unknown }>(sql, [actor.ownerId])
      ).rows.map((r) => r.row);
      bytes += Buffer.byteLength(JSON.stringify(rows), "utf8");
      if (rows.length > 4096 || bytes > 8388608)
        throw new DomainError(
          413,
          "交接历史核对超过本次容量。",
          "native_transfer_history_capacity",
        );
      state.push(rows.map((r) => hash(r)).sort());
    }
    return hash(state);
  }
  private async row(tx: Database, actor: Actor) {
    return (
      await tx.query<{ row: Row }>(
        `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1`,
        [actor.ownerId],
      )
    ).rows[0]?.row;
  }
  private receipt(actor: Actor, c: Command, row: Row): Receipt {
    const receipt = nativeTransferFreezeReceiptSchema.parse(row.receipt);
    if (
      row.owner_id !== actor.ownerId ||
      row.idempotency_key !== c.idempotencyKey ||
      row.input_hash !== hash(c) ||
      hash(nativeTransferFreezeSchema.parse(row.command)) !== hash(c) ||
      receipt.packageId !== c.packageId ||
      receipt.digest !== c.digest ||
      receipt.originalWriteEpoch !== c.writeEpoch ||
      receipt.frozenWriteEpoch !== c.writeEpoch + 1 ||
      receipt.target.id !== c.targetId ||
      receipt.target.ownerId !== actor.ownerId ||
      receipt.target.targetInstance === receipt.sourceInstance ||
      typeof row.created_at !== "string"
    )
      changed();
    return receipt;
  }
  private historyResult(actor: Actor, c: Command, row?: Row) {
    // Another command never receives or overwrites the outstanding transfer.
    if (row && row.idempotency_key !== c.idempotencyKey) changed();
    return {
      purpose: "history_locator_only" as const,
      permission: "none" as const,
      canApply: false as const,
      ownerId: actor.ownerId,
      commandHash: hash(c),
      status: row
        ? ("source_freeze_history_found" as const)
        : ("source_freeze_history_not_found" as const),
      requestStillMayBeInFlight: !row,
      receipt: row ? this.receipt(actor, c, row) : null,
    };
  }
  async history(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = nativeTransferFreezeSchema.parse(value),
      gate = nativeTransferAuthorization(actor, this.options, outer);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await this.historyState(tx, actor);
      const result = this.historyResult(actor, c, await this.row(tx, actor));
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      assertActivationState(before, await this.historyState(tx, actor));
      gate.check();
      return result;
    });
  }
  private async frozen(tx: Database, actor: Actor, receipt: Receipt) {
    const route = await lockOwnerRoute(tx, actor.ownerId);
    if (
      !route ||
      route.backend !== "pcl" ||
      route.mode !== "migrating" ||
      route.datasetId !== receipt.sourceDatasetId ||
      route.writeEpoch !== receipt.frozenWriteEpoch ||
      route.maintenanceToken !== null ||
      route.resumedToken !== null
    )
      changed();
    await sourceRead(() =>
      new PortabilityService(tx, {
        now: this.options.now,
      }).verifyFrozenNativeTransfer(actor, receipt),
    );
  }
  async status(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = nativeTransferFreezeSchema.parse(value),
      gate = nativeTransferAuthorization(actor, this.options, outer);
    const config = this.configuration(actor, c);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await this.state(tx, actor),
        row = await this.row(tx, actor);
      if (!row) changed();
      const receipt = this.receipt(actor, c, row);
      if (hash(receipt.target) !== hash(config.target)) changed();
      await this.frozen(tx, actor, receipt);
      await gate.auth(tx);
      await this.frozen(tx, actor, receipt);
      // The final body/media read can span a live session expiry.
      await gate.auth(tx);
      assertActivationState(before, await this.state(tx, actor));
      gate.check();
      assertActivationState(hash(config), hash(this.configuration(actor, c)));
      return {
        purpose: "source_freeze_current_check_only" as const,
        permission: "none" as const,
        canApply: false as const,
        ownerId: actor.ownerId,
        commandHash: hash(c),
        status: "source_frozen_current" as const,
        targetAdmissionImplemented: false as const,
        receipt,
      };
    });
  }
  async freeze(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = nativeTransferFreezeSchema.parse(value),
      gate = nativeTransferAuthorization(actor, this.options, outer);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const prior = await this.row(tx, actor);
      if (prior) {
        const before = await this.historyState(tx, actor),
          result = this.historyResult(actor, c, prior);
        await gate.auth(tx);
        await lockOwnerRoute(tx, actor.ownerId);
        assertActivationState(before, await this.historyState(tx, actor));
        gate.check();
        return result;
      }
      const config = this.configuration(actor, c),
        route = await requireOwnerRoute(tx, actor.ownerId, "pcl", c.writeEpoch);
      const portable = new PortabilityService(tx, { now: this.options.now });
      const source = await sourceRead(() =>
        portable.nativeTransferSource(actor, c.packageId, c.digest),
      );
      if (
        source.sourceDatasetId !== route.datasetId ||
        source.sourceWriteEpoch !== c.writeEpoch ||
        config.target.targetInstance === source.sourceInstance
      )
        changed();
      const clock = this.options.now ?? (() => new Date());
      const check = () => {
        gate.check();
        if (clock().getTime() >= Date.parse(source.receiptExpiresAt)) changed();
        assertActivationState(hash(config), hash(this.configuration(actor, c)));
      };
      const routeBefore = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(r) AS row FROM pcl_owner_routes r WHERE owner_id=$1",
          [actor.ownerId],
        )
      ).rows[0]?.row;
      if (!routeBefore) changed();
      const before = await this.state(tx, actor, [table]);
      const withoutRoute = await this.state(tx, actor, [
        table,
        "pcl_owner_routes",
      ]);
      const receipt = nativeTransferFreezeReceiptSchema.parse({
        protocol: "native-transfer-source-freeze-1",
        freezeId: randomUUID(),
        packageId: c.packageId,
        digest: c.digest,
        sourceInstance: source.sourceInstance,
        sourcePortabilityId: source.sourcePortabilityId,
        sourceDatasetId: source.sourceDatasetId,
        sourceBasis: source.basisHash,
        contentBasis: source.contentBasis,
        originalWriteEpoch: c.writeEpoch,
        frozenWriteEpoch: c.writeEpoch + 1,
        target: config.target,
        frozenAt: clock().toISOString(),
        status: "source_frozen",
        repairPolicy: "forward_only",
      });
      const written = (
        await tx.query<{ row: Row }>(
          `INSERT INTO ${table}(owner_id,idempotency_key,input_hash,command,receipt)
         VALUES($1,$2,$3,$4::jsonb,$5::jsonb) RETURNING to_jsonb(${table}) AS row`,
          [
            actor.ownerId,
            c.idempotencyKey,
            hash(c),
            JSON.stringify(c),
            JSON.stringify(receipt),
          ],
        )
      ).rows;
      if (written.length !== 1) changed();
      assertActivationState(
        hash(receipt),
        hash(this.receipt(actor, c, written[0].row)),
      );
      const { created_at: createdAt, ...inserted } = written[0].row;
      if (typeof createdAt !== "string") changed();
      assertActivationState(
        hash(inserted),
        hash({
          owner_id: actor.ownerId,
          idempotency_key: c.idempotencyKey,
          input_hash: hash(c),
          command: c,
          receipt,
        }),
      );
      await gate.auth(tx);
      assertActivationState(
        hash(source),
        hash(
          await sourceRead(() =>
            portable.nativeTransferSource(actor, c.packageId, c.digest),
          ),
        ),
      );
      assertActivationState(before, await this.state(tx, actor, [table]));
      check();
      const switched = (
        await tx.query<{ row: Record<string, unknown> }>(
          "UPDATE pcl_owner_routes r SET mode='migrating',write_epoch=$2,maintenance_token=NULL,resumed_token=NULL,updated_at=now() WHERE owner_id=$1 AND to_jsonb(r)=$3::jsonb RETURNING to_jsonb(r) AS row",
          [
            actor.ownerId,
            receipt.frozenWriteEpoch,
            JSON.stringify(routeBefore),
          ],
        )
      ).rows;
      if (switched.length !== 1) changed();
      // Only the route and this exact new command are allowed to change.
      const after = await this.state(tx, actor);
      await this.frozen(tx, actor, receipt);
      await gate.auth(tx);
      await this.frozen(tx, actor, receipt);
      await gate.auth(tx);
      assertActivationState(
        withoutRoute,
        await this.state(tx, actor, [table, "pcl_owner_routes"]),
      );
      assertActivationState(
        hash(written[0].row),
        hash(await this.row(tx, actor)),
      );
      const finalRoute = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(r) AS row FROM pcl_owner_routes r WHERE owner_id=$1",
          [actor.ownerId],
        )
      ).rows;
      if (finalRoute.length !== 1) changed();
      assertActivationState(hash(switched[0].row), hash(finalRoute[0].row));
      await gate.auth(tx);
      assertActivationState(after, await this.state(tx, actor));
      check();
      return {
        purpose: "native_transfer_source_frozen" as const,
        permission: "none" as const,
        canApply: false as const,
        ownerId: actor.ownerId,
        commandHash: hash(c),
        targetAdmissionImplemented: false as const,
        receipt,
      };
    });
  }
}
