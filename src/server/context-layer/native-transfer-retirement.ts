import {
  nativePersonTransferForwardRetirementSchema,
  nativePersonTransferForwardRetirementReceiptSchema,
  personForwardTransferConfirmationQuerySchema,
} from "../../shared/native-transfer-retirement";
import {
  nativeTransferForwardRetirementSchema,
  nativeTransferForwardRetirementReceiptSchema,
  forwardTransferConfirmationQuerySchema,
} from "../../shared/native-transfer-retirement";
import {
  nativePersonTransferRetirementSchema,
  nativePersonTransferRetirementReceiptSchema,
  personTransferConfirmationQuerySchema,
} from "../../shared/native-transfer-retirement";
import { createPublicKey } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { lockOwnerRoute } from "../owner-routing";
import { hash } from "./common";
import { PortabilityService } from "./portability";
import {
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import {
  NativeTransferFreezeService,
  nativeTransferAuthorization,
} from "./native-transfer-freeze";
import {
  nativeTransferFreezeSchema,
  nativeTransferFreezeReceiptSchema,
} from "../../shared/native-transfer-freeze";
import {
  nativeTransferRetirementSchema,
  nativeTransferRetirementReceiptSchema,
  transferConfirmationQuerySchema,
} from "../../shared/native-transfer-retirement";
import {
  newTransferChallenge,
  requestTransferProof,
  transferFail,
} from "./native-transfer-proof";
import { checkedTransferConfirmation } from "./native-transfer-confirmation";
import {
  retirementFrame,
  retirementFrameHash,
  type RetirementFrame,
} from "./native-transfer-retirement-state";
const table = "pcl_native_transfer_retirements";
type Command =
  | z.infer<typeof nativeTransferRetirementSchema>
  | z.infer<typeof nativePersonTransferRetirementSchema>
  | z.infer<typeof nativeTransferForwardRetirementSchema>;
type Row = {
  owner_id: string;
  freeze_id: string;
  idempotency_key: string;
  command: unknown;
  input_hash: string;
  status: string;
  receipt: unknown;
};
function connection(
  env: NodeJS.ProcessEnv,
  actor: Actor,
  target: z.infer<typeof nativeTransferFreezeReceiptSchema>["target"],
  ordinaryPeople = false,
  forward = false,
) {
  try {
    if (
      (forward
        ? ordinaryPeople
          ? env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_RETIREMENT
          : env.CONTEXT_LAYER_NATIVE_TRANSFER_FORWARD_RETIREMENT
        : ordinaryPeople
          ? env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_RETIREMENT
          : env.CONTEXT_LAYER_NATIVE_TRANSFER_RETIREMENT) !== "owner-v1"
    )
      throw Error();
    const raw = forward
      ? ordinaryPeople
        ? env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_CONFIRMATION_SOURCES
        : env.CONTEXT_LAYER_NATIVE_TRANSFER_FORWARD_CONFIRMATION_SOURCES
      : ordinaryPeople
        ? env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_SOURCES
        : env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_SOURCES;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const list = z
      .array(
        z.strictObject({
          ownerId: z.string().min(1).max(256),
          targetId: z.string().min(1).max(160),
          targetOwnerId: z.uuid(),
          targetInstance: z.uuid(),
          targetPortabilityId: z.uuid(),
          publicKey: z.string().max(4096),
          url: z.string().max(2048),
          tokenEnv: z
            .string()
            .regex(
              forward
                ? ordinaryPeople
                  ? /^PCL_PERSON_FORWARD_CONFIRMATION_TOKEN_[A-Z0-9_]+$/
                  : /^PCL_FORWARD_CONFIRMATION_TOKEN_[A-Z0-9_]+$/
                : ordinaryPeople
                  ? /^PCL_PERSON_CONFIRMATION_TOKEN_[A-Z0-9_]+$/
                  : /^PCL_TRANSFER_CONFIRMATION_TOKEN_[A-Z0-9_]+$/,
            ),
        }),
      )
      .min(1)
      .max(16)
      .parse(JSON.parse(raw));
    if (
      new Set(list.map((x) => hash([x.ownerId, x.targetId]))).size !==
      list.length
    )
      throw Error();
    for (const x of list) {
      const u = new URL(x.url),
        k = createPublicKey(x.publicKey);
      if (
        !x.publicKey.startsWith("-----BEGIN PUBLIC KEY-----\n") ||
        k.asymmetricKeyType !== "ed25519" ||
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        u.pathname !==
          (forward
            ? ordinaryPeople
              ? "/api/portability/native-person-transfer-forward-confirmation"
              : "/api/portability/native-transfer-forward-confirmation"
            : ordinaryPeople
              ? "/api/portability/native-person-transfer-confirmation"
              : "/api/portability/native-transfer-confirmation")
      )
        throw Error();
    }
    const c = list.find(
      (x) => x.ownerId === actor.ownerId && x.targetId === target.id,
    );
    if (
      !c ||
      c.targetOwnerId !== target.targetOwnerId ||
      c.targetInstance !== target.targetInstance ||
      c.targetPortabilityId !== target.targetPortabilityId
    )
      throw Error();
    const token = env[c.tokenEnv];
    if (!token || !/^[A-Za-z0-9_-]{32,1024}$/.test(token)) throw Error();
    return { ...c, token, fingerprint: hash([list, hash(token)]) };
  } catch {
    return transferFail("native_transfer_retirement_configuration", 503);
  }
}
export class NativeTransferRetirementService {
  constructor(
    private db: Database,
    private options: ActivationAuthorizationOptions & {
      env?: NodeJS.ProcessEnv;
      fetch?: typeof fetch;
      ordinaryPeople?: boolean;
      forward?: boolean;
    } = {},
  ) {}
  private get commandSchema() {
    if (this.options.forward)
      return this.options.ordinaryPeople
        ? nativePersonTransferForwardRetirementSchema
        : nativeTransferForwardRetirementSchema;
    return this.options.ordinaryPeople
      ? nativePersonTransferRetirementSchema
      : nativeTransferRetirementSchema;
  }
  private get receiptSchema() {
    if (this.options.forward)
      return this.options.ordinaryPeople
        ? nativePersonTransferForwardRetirementReceiptSchema
        : nativeTransferForwardRetirementReceiptSchema;
    return this.options.ordinaryPeople
      ? nativePersonTransferRetirementReceiptSchema
      : nativeTransferRetirementReceiptSchema;
  }
  private connection(
    env: NodeJS.ProcessEnv,
    actor: Actor,
    target: z.infer<typeof nativeTransferFreezeReceiptSchema>["target"],
  ) {
    return connection(
      env,
      actor,
      target,
      !!this.options.ordinaryPeople,
      !!this.options.forward,
    );
  }
  private async row(tx: Database, owner: string) {
    return (
      await tx.query<Row>(`SELECT * FROM ${table} WHERE owner_id=$1`, [owner])
    ).rows[0];
  }
  private async result(tx: Database, actor: Actor, c: Command, row?: Row) {
    let receipt = null;
    if (row) {
      if (
        row.owner_id !== actor.ownerId ||
        row.freeze_id !== c.freezeId ||
        row.idempotency_key !== c.idempotencyKey ||
        row.input_hash !== hash(c) ||
        hash(this.commandSchema.parse(row.command)) !== hash(c) ||
        !["reserved", "retired"].includes(row.status)
      )
        transferFail();
      if (row.status === "retired") {
        receipt = this.receiptSchema.parse(row.receipt);
        if (
          receipt.commandHash !== hash(c) ||
          receipt.freezeId !== c.freezeId ||
          receipt.retiredWriteEpoch !== c.writeEpoch + 1
        )
          transferFail();
        const originals = (
          await tx.query<{ command: unknown }>(
            "SELECT command FROM pcl_native_transfer_freezes WHERE owner_id=$1",
            [actor.ownerId],
          )
        ).rows;
        if (originals.length !== 1) transferFail();
        const original = nativeTransferFreezeSchema.parse(originals[0].command);
        const located = await new NativeTransferFreezeService(
          tx,
          this.options,
        ).history(actor, original);
        const frozen = located.receipt,
          route = await lockOwnerRoute(tx, actor.ownerId);
        if (
          !frozen ||
          frozen.freezeId !== c.freezeId ||
          frozen.frozenWriteEpoch !== c.writeEpoch ||
          Date.parse(receipt.retiredAt) < Date.parse(frozen.frozenAt) ||
          !route ||
          route.writeEpoch < receipt.retiredWriteEpoch
        )
          transferFail();
      } else if (row.receipt !== null) transferFail();
    }
    return {
      purpose: "history_locator_only" as const,
      permission: "none" as const,
      canApply: false as const,
      ownerId: actor.ownerId,
      commandHash: hash(c),
      status: receipt
        ? "source_retirement_history_found"
        : row
          ? "source_retirement_reserved"
          : "source_retirement_history_not_found",
      requestStillMayBeInFlight: !receipt,
      receipt,
    };
  }
  private async historyFrame(tx: Database, actor: Actor) {
    const rows: unknown[] = [];
    let bytes = 0;
    for (const sql of [
      `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1 LIMIT 4097`,
      "SELECT to_jsonb(a) AS row FROM pcl_native_transfer_freezes a WHERE owner_id=$1 LIMIT 4097",
      "SELECT to_jsonb(a) AS row FROM pcl_owner_routes a WHERE owner_id=$1 LIMIT 4097",
      "SELECT to_jsonb(a) AS row FROM sessions a WHERE user_id=$1 LIMIT 4097",
      "SELECT to_jsonb(a) AS row FROM users a WHERE id=$1 LIMIT 4097",
    ]) {
      const r = (
        await tx.query<{ row: unknown }>(sql, [actor.ownerId])
      ).rows.map((x) => x.row);
      bytes += Buffer.byteLength(JSON.stringify(r));
      if (r.length > 4096 || bytes > 8388608)
        transferFail("native_transfer_capacity", 413);
      rows.push(r.map((x) => hash(x)).sort());
    }
    return hash(rows);
  }
  async history(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = this.commandSchema.parse(value),
      gate = nativeTransferAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await this.historyFrame(tx, actor),
        r = await this.result(tx, actor, c, await this.row(tx, actor.ownerId));
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      assertActivationState(before, await this.historyFrame(tx, actor));
      gate.check();
      return r;
    });
  }
  private async frozen(
    tx: Database,
    actor: Actor,
    c: Command,
    signal?: AbortSignal,
  ) {
    const rows = (
      await tx.query<{ command: unknown }>(
        "SELECT command FROM pcl_native_transfer_freezes WHERE owner_id=$1 AND receipt->>'freezeId'=$2",
        [actor.ownerId, c.freezeId],
      )
    ).rows;
    if (rows.length !== 1) transferFail();
    const original = nativeTransferFreezeSchema.parse(rows[0].command);
    const result = await new NativeTransferFreezeService(
      tx,
      this.options,
    ).status(actor, original, signal);
    const f = result.receipt;
    if (f.freezeId !== c.freezeId || f.frozenWriteEpoch !== c.writeEpoch)
      transferFail();
    try {
      await new PortabilityService(tx, {
        now: this.options.now,
      }).verifyFrozenNativeTransfer(actor, f, !this.options.ordinaryPeople);
      if (this.options.ordinaryPeople)
        await new PortabilityService(tx, {
          now: this.options.now,
        }).ordinaryTransferPeople(actor, f.sourceDatasetId);
    } catch (error) {
      if (error instanceof DomainError && error.status === 400)
        transferFail(error.code, 409);
      throw error;
    }
    return f;
  }
  async retire(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = this.commandSchema.parse(value),
      gate = nativeTransferAuthorization(actor, this.options, outer),
      env = this.options.env ?? process.env,
      clock = this.options.now ?? (() => new Date());
    const signal = AbortSignal.any([
      ...(outer ? [outer] : []),
      AbortSignal.timeout(10000),
    ]);
    await gate.auth(this.db);
    const reserved = await this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const prior = await this.row(tx, actor.ownerId);
      if (prior) {
        const before = await this.historyFrame(tx, actor),
          result = await this.result(tx, actor, c, prior);
        await gate.auth(tx);
        assertActivationState(before, await this.historyFrame(tx, actor));
        gate.check();
        return { result };
      }
      const f = await this.frozen(tx, actor, c, signal),
        config = this.connection(env, actor, f.target),
        before = await retirementFrame(tx, actor.ownerId);
      const written = (
        await tx.query<{ row: Row }>(
          `INSERT INTO ${table}(owner_id,freeze_id,idempotency_key,command,input_hash,status) VALUES($1,$2,$3,$4::jsonb,$5,'reserved') RETURNING to_jsonb(${table}) AS row`,
          [
            actor.ownerId,
            c.freezeId,
            c.idempotencyKey,
            JSON.stringify(c),
            hash(c),
          ],
        )
      ).rows;
      if (written.length !== 1) transferFail();
      await this.result(tx, actor, c, written[0].row);
      const expected = structuredClone(before);
      expected[table] = [written[0].row];
      await gate.auth(tx);
      assertActivationState(
        hash(f),
        hash(await this.frozen(tx, actor, c, signal)),
      );
      await gate.auth(tx);
      assertActivationState(
        retirementFrameHash(expected),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      assertActivationState(
        hash(config),
        hash(this.connection(env, actor, f.target)),
      );
      gate.check();
      return { f, config, frame: expected, row: written[0].row };
    });
    if ("result" in reserved) {
      if (!reserved.result) return transferFail();
      return reserved.result;
    }
    const { f, config } = reserved;
    const freezeConfig = hash([
      env.CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE,
      env.CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS,
    ]);
    const proofs: Array<{
      raw: string;
      query:
        | z.infer<typeof transferConfirmationQuerySchema>
        | z.infer<typeof personTransferConfirmationQuerySchema>
        | z.infer<typeof forwardTransferConfirmationQuerySchema>
        | z.infer<typeof personForwardTransferConfirmationQuerySchema>;
      checked: ReturnType<typeof checkedTransferConfirmation>;
    }> = [];
    for (let i = 0; i < 2; i++) {
      gate.check();
      const query = (
        this.options.forward
          ? this.options.ordinaryPeople
            ? personForwardTransferConfirmationQuerySchema
            : forwardTransferConfirmationQuerySchema
          : this.options.ordinaryPeople
            ? personTransferConfirmationQuerySchema
            : transferConfirmationQuerySchema
      ).parse({
        challenge: newTransferChallenge(),
        commandHash: hash(c),
        freeze: f,
        ...(this.options.forward
          ? {
              mode: this.options.ordinaryPeople
                ? "closed_person_transfer_forward"
                : "closed_transfer_forward",
            }
          : this.options.ordinaryPeople
            ? { mode: "trusted_person_transfer" }
            : {}),
      });
      const raw = await requestTransferProof(
        config.url,
        config.token,
        query,
        signal,
        this.options.fetch,
      );
      const checked = checkedTransferConfirmation(
        raw,
        query,
        config.publicKey,
        clock(),
        !!this.options.ordinaryPeople,
        !!this.options.forward,
      );
      if (
        i &&
        (proofs[0].checked.payload.query.challenge === query.challenge ||
          proofs[0].checked.payload.targetCommandHash !==
            checked.payload.targetCommandHash ||
          hash(proofs[0].checked.payload.activation) !==
            hash(checked.payload.activation) ||
          Date.parse(checked.payload.issuedAt) <
            Date.parse(proofs[0].checked.payload.issuedAt))
      )
        transferFail();
      proofs.push({ raw, query, checked });
    }
    const check = () => {
      gate.check();
      assertActivationState(
        freezeConfig,
        hash([
          env.CONTEXT_LAYER_NATIVE_TRANSFER_FREEZE,
          env.CONTEXT_LAYER_NATIVE_TRANSFER_TARGETS,
        ]),
      );
      assertActivationState(
        hash(config),
        hash(this.connection(env, actor, f.target)),
      );
      for (const p of proofs)
        checkedTransferConfirmation(
          p.raw,
          p.query,
          config.publicKey,
          clock(),
          !!this.options.ordinaryPeople,
          !!this.options.forward,
        );
    };
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      check();
      assertActivationState(
        retirementFrameHash(reserved.frame),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      assertActivationState(
        hash(f),
        hash(await this.frozen(tx, actor, c, signal)),
      );
      await gate.auth(tx);
      check();
      const before = await retirementFrame(tx, actor.ownerId),
        expected = structuredClone(before),
        route = before.pcl_owner_routes[0];
      if (
        before.pcl_owner_routes.length !== 1 ||
        route.mode !== "migrating" ||
        route.write_epoch !== c.writeEpoch ||
        route.active_dataset_id !== f.sourceDatasetId ||
        route.maintenance_token !== null ||
        route.resumed_token !== null
      )
        transferFail();
      const removing = [
        f.sourceDatasetId,
        ...before.pcl_restore_runs
          .filter((r) =>
            ["verified_isolated", "lifecycle_pending"].includes(
              r.status as string,
            ),
          )
          .map((r) => r.dataset_id as string),
      ];
      const receipt = this.receiptSchema.parse({
        protocol: this.options.forward
          ? this.options.ordinaryPeople
            ? "native-person-transfer-forward-source-retired-1"
            : "native-transfer-forward-source-retired-1"
          : this.options.ordinaryPeople
            ? "native-person-transfer-source-retired-1"
            : "native-transfer-source-retired-1",
        freezeId: c.freezeId,
        commandHash: hash(c),
        retiredWriteEpoch: c.writeEpoch + 1,
        retiredAt: clock().toISOString(),
        activation: proofs[0].checked.payload.activation,
        targetCommandHash: proofs[0].checked.payload.targetCommandHash,
        status: "source_body_retired",
        repairPolicy: "forward_only",
      });
      // No body can change unnoticed immediately before its deliberate removal.
      await gate.auth(tx);
      assertActivationState(
        retirementFrameHash(before),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      check();
      const switched = (
        await tx.query<{ row: Record<string, unknown> }>(
          "UPDATE pcl_owner_routes r SET write_epoch=$2,updated_at=now() WHERE owner_id=$1 AND to_jsonb(r)=$3::jsonb RETURNING to_jsonb(r) AS row",
          [actor.ownerId, c.writeEpoch + 1, JSON.stringify(route)],
        )
      ).rows;
      if (
        switched.length !== 1 ||
        typeof switched[0].row.updated_at !== "string"
      )
        transferFail();
      expected.pcl_owner_routes = [
        {
          ...route,
          write_epoch: c.writeEpoch + 1,
          updated_at: switched[0].row.updated_at,
        },
      ];
      const frameAfterRoute = structuredClone(before);
      frameAfterRoute.pcl_owner_routes = expected.pcl_owner_routes;
      await gate.auth(tx);
      assertActivationState(
        retirementFrameHash(frameAfterRoute),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      check();
      await tx.query(
        "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1 AND status='valid'",
        [actor.ownerId],
      );
      await tx.query(
        "UPDATE pcl_restore_runs SET status='rejected' WHERE owner_id=$1 AND status IN ('verified_isolated','lifecycle_pending')",
        [actor.ownerId],
      );
      for (const name of [
        "pcl_native_restore_admissions",
        "pcl_dataset_admissions",
      ])
        await tx.query(
          `UPDATE ${name} SET status='revoked' WHERE owner_id=$1 AND dataset_id=ANY($2::text[]) AND status='active'`,
          [actor.ownerId, removing],
        );
      await tx.query(
        "DELETE FROM pcl_datasets WHERE owner_id=$1 AND id=ANY($2::text[])",
        [actor.ownerId, removing],
      );
      const changed = (
        await tx.query<{ row: Row }>(
          `UPDATE ${table} SET status='retired',receipt=$2::jsonb WHERE owner_id=$1 AND to_jsonb(${table})=$3::jsonb RETURNING to_jsonb(${table}) AS row`,
          [
            actor.ownerId,
            JSON.stringify(receipt),
            JSON.stringify(reserved.row),
          ],
        )
      ).rows;
      if (changed.length !== 1) transferFail();
      await this.result(tx, actor, c, changed[0].row);
      expected[table] = [{ ...reserved.row, status: "retired", receipt }];
      this.expectedRemoval(expected, before, removing);
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      check();
      assertActivationState(
        retirementFrameHash(expected),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      await gate.auth(tx);
      assertActivationState(
        retirementFrameHash(expected),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      check();
      await gate.auth(tx);
      assertActivationState(
        retirementFrameHash(expected),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      check();
      return {
        purpose: "native_transfer_source_retired" as const,
        permission: "none" as const,
        canApply: false as const,
        ownerId: actor.ownerId,
        commandHash: hash(c),
        receipt,
      };
    });
  }
  private expectedRemoval(
    expected: RetirementFrame,
    before: RetirementFrame,
    removing: string[],
  ) {
    for (const [name, rows] of Object.entries(before)) {
      if (
        [table, "pcl_owner_routes", "pcl_portability_seal_heads"].includes(name)
      )
        continue;
      expected[name] = rows.flatMap((r) => {
        if (name === "pcl_export_receipts")
          return [
            { ...r, status: r.status === "valid" ? "revoked" : r.status },
          ];
        if (name === "pcl_restore_runs")
          return [
            {
              ...r,
              status: ["verified_isolated", "lifecycle_pending"].includes(
                r.status as string,
              )
                ? "rejected"
                : r.status,
            },
          ];
        if (
          ["pcl_native_restore_admissions", "pcl_dataset_admissions"].includes(
            name,
          )
        )
          return [
            {
              ...r,
              status:
                removing.includes(r.dataset_id as string) &&
                r.status === "active"
                  ? "revoked"
                  : r.status,
            },
          ];
        if (
          (name === "pcl_datasets" && removing.includes(r.id as string)) ||
          removing.includes(r.dataset_id as string)
        )
          return [];
        return [r];
      });
    }
    const heads = before.pcl_portability_seal_heads,
      valid = before.pcl_export_receipts.filter((r) => r.status === "valid");
    if (heads.length !== 1) transferFail();
    const head = heads[0],
      old = z
        .array(z.strictObject({ packageId: z.string(), digest: z.string() }))
        .parse(head.revoked_packages);
    const negatives = [
      ...old,
      ...valid.map((r) => ({
        packageId: r.id as string,
        digest: r.digest as string,
      })),
    ];
    const unique = [
      ...new Map(negatives.map((x) => [hash(x), x])).values(),
    ].sort(
      (a, b) =>
        a.packageId.localeCompare(b.packageId) ||
        a.digest.localeCompare(b.digest),
    );
    expected.pcl_portability_seal_heads = [
      {
        ...head,
        revision: Number(head.revision) + valid.length,
        revoked_packages: unique,
      },
    ];
  }
}
