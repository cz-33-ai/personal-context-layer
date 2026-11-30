import { readPersonTransferProof } from "./native-person-transfer-proof";
import { readTransferProof } from "./native-transfer-proof";
import { anyNativeTransferForwardSchema } from "../../shared/native-transfer-forward";
import {
  nativeTransferForwardReceiptSchema,
  nativePersonTransferForwardReceiptSchema,
} from "../../shared/native-transfer-activation";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import {
  nativeTransferClosureSchema,
  nativeTransferClosureReceiptSchema,
  originalTransferCommandSchema,
} from "../../shared/native-transfer-closure";
import type { Database } from "../database";
import { lockOwnerRoute, requireOwnerRoute } from "../owner-routing";
import { hash } from "./common";
import { nativeTransferAuthorization } from "./native-transfer-freeze";
import { transferFail } from "./native-transfer-proof";
import {
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import {
  retirementFrame,
  retirementFrameHash,
} from "./native-transfer-retirement-state";

type Command = z.infer<typeof nativeTransferClosureSchema>;
type Original = z.infer<typeof originalTransferCommandSchema>;
const table = "pcl_native_transfer_closures";
type Row = {
  owner_id: string;
  idempotency_key: string;
  input_hash: string;
  original_key: string;
  original_hash: string;
  command: unknown;
  receipt: unknown;
};
async function rows(tx: Database, owner: string) {
  const r = (
    await tx.query<Row>(`SELECT * FROM ${table} WHERE owner_id=$1 LIMIT 129`, [
      owner,
    ])
  ).rows;
  if (r.length > 128) transferFail("native_transfer_capacity", 413);
  // Validate complete bounded ledger, including retired locators, rather than selecting a recent row.
  for (const row of r) checked(row, owner);
  return r;
}
function checked(row: Row, owner: string) {
  const c = nativeTransferClosureSchema.parse(row.command),
    p = nativeTransferClosureReceiptSchema.parse(row.receipt),
    o = c.originalCommand;
  if (
    row.owner_id !== owner ||
    row.idempotency_key !== c.idempotencyKey ||
    row.input_hash !== hash(c) ||
    row.original_hash !== hash(o) ||
    row.original_key !== o.idempotencyKey ||
    p.ownerId !== owner ||
    p.commandHash !== hash(c) ||
    p.originalCommandHash !== hash(o) ||
    p.freezeId !== o.freezeId ||
    p.restoreRunId !== o.restoreRunId ||
    p.writeEpoch !== o.writeEpoch
  )
    transferFail("native_transfer_closure_changed");
  return { command: c, receipt: p };
}
/** A durable denial, never an activation permission. Used by both original command domains. */
export async function transferClosureForOriginal(
  tx: Database,
  owner: string,
  o: Original,
) {
  const found = (await rows(tx, owner)).filter(
    (r) => r.original_key === o.idempotencyKey || r.original_hash === hash(o),
  );
  if (found.length > 1) transferFail("native_transfer_closure_changed");
  if (!found.length) return null;
  const result = checked(found[0], owner);
  if (hash(result.command.originalCommand) !== hash(o))
    transferFail("native_transfer_closure_changed");
  await reserved(tx, owner, o);
  return result.receipt;
}
export async function assertTransferNotClosed(
  tx: Database,
  owner: string,
  o: Original,
) {
  if (await transferClosureForOriginal(tx, owner, o))
    transferFail("native_transfer_command_closed");
}
async function originals(tx: Database, owner: string) {
  const commands = (
    await tx.query<{
      owner_id: string;
      idempotency_key: string;
      freeze_id: string;
      input_hash: string;
      command: unknown;
      status: string;
      receipt: unknown;
    }>(
      "SELECT * FROM pcl_native_transfer_commands WHERE owner_id=$1 LIMIT 129",
      [owner],
    )
  ).rows;
  const admissions = (
    await tx.query<{
      input_hash: string;
      idempotency_key: string;
      restore_run_id: string;
      transfer_authority: Record<string, unknown> | null;
    }>(
      "SELECT input_hash,idempotency_key,restore_run_id,transfer_authority FROM pcl_native_restore_admissions WHERE owner_id=$1 LIMIT 129",
      [owner],
    )
  ).rows;
  if (commands.length > 128 || admissions.length > 128)
    transferFail("native_transfer_capacity", 413);
  return { commands, admissions };
}
async function reserved(tx: Database, owner: string, o: Original) {
  const { commands, admissions } = await originals(tx, owner),
    matches = commands.filter(
      (r) =>
        r.idempotency_key === o.idempotencyKey ||
        r.freeze_id === o.freezeId ||
        r.input_hash === hash(o),
    );
  if (matches.length !== 1) transferFail("native_transfer_not_reserved");
  const r = matches[0];
  if (
    r.owner_id !== owner ||
    r.idempotency_key !== o.idempotencyKey ||
    r.freeze_id !== o.freezeId ||
    r.input_hash !== hash(o) ||
    hash(originalTransferCommandSchema.parse(r.command)) !== hash(o) ||
    r.status !== "reserved" ||
    r.receipt !== null
  )
    transferFail("native_transfer_not_reserved");
  for (const a of admissions) {
    if (
      a.input_hash === hash(o) ||
      a.idempotency_key === o.idempotencyKey ||
      a.restore_run_id === o.restoreRunId ||
      a.transfer_authority?.freezeId === o.freezeId
    )
      if (!(await validForwardAdmission(tx, owner, o, a)))
        transferFail("native_transfer_not_reserved");
  }
}
async function validForwardAdmission(
  tx: Database,
  owner: string,
  o: Original,
  a: {
    input_hash: string;
    idempotency_key: string;
    restore_run_id: string;
    transfer_authority: Record<string, unknown> | null;
  },
) {
  const f = (
    await tx.query<{
      command: unknown;
      receipt: unknown;
      input_hash: string;
      freeze_id: string;
      status: string;
    }>(
      "SELECT command,receipt,input_hash,freeze_id,status FROM pcl_native_transfer_forward_commands WHERE owner_id=$1 AND idempotency_key=$2",
      [owner, a.idempotency_key],
    )
  ).rows;
  if (f.length !== 1 || f[0].status !== "activated") return false;
  const parsed = anyNativeTransferForwardSchema.safeParse(f[0].command),
    receipt = (
      "mode" in o
        ? nativePersonTransferForwardReceiptSchema
        : nativeTransferForwardReceiptSchema
    ).safeParse(f[0].receipt);
  if (!parsed.success || !receipt.success) return false;
  const c = parsed.data,
    p = receipt.data;
  const closure = (await rows(tx, owner)).find(
    (r) => r.idempotency_key === c.originalClosure.idempotencyKey,
  );
  if (!closure) return false;
  const predecessor = checked(closure, owner);
  const actual = (
    await tx.query<{
      receipt: unknown;
      activation_epoch: number;
      dataset_id: string;
      activation_id: string;
      status: string;
      [key: string]: unknown;
    }>(
      "SELECT * FROM pcl_native_restore_admissions WHERE owner_id=$1 AND idempotency_key=$2",
      [owner, a.idempotency_key],
    )
  ).rows;
  const evidence = z
    .strictObject({
      protocol: z.literal(
        "mode" in o
          ? "native-person-transfer-forward-admission-1"
          : "native-transfer-forward-admission-1",
      ),
      commandHash: z.string(),
      freezeId: z.uuid(),
      targetOwnerId: z.uuid(),
      targetInstance: z.uuid(),
      targetPortabilityId: z.uuid(),
      connectionHash: z.string(),
      proofs: z.tuple([z.string(), z.string()]),
      predecessor: nativeTransferClosureReceiptSchema,
    })
    .safeParse(a.transfer_authority);
  if (!evidence.success || actual.length !== 1) return false;
  const e = evidence.data,
    proofs = e.proofs.map(
      (raw) =>
        ("mode" in o ? readPersonTransferProof(raw) : readTransferProof(raw))
          .payload,
    ),
    frozen = proofs[1].receipt;
  if (
    proofs[0].query.challenge === proofs[1].query.challenge ||
    hash(proofs[0].receipt) !== hash(frozen) ||
    frozen.freezeId !== c.freezeId ||
    frozen.target.targetOwnerId !== owner ||
    frozen.target.targetInstance !== e.targetInstance ||
    frozen.target.targetPortabilityId !== e.targetPortabilityId ||
    proofs.some(
      (proof) =>
        proof.query.commandHash !== hash(c) ||
        proof.query.restoreRunId !== c.restoreRunId ||
        proof.query.targetWriteEpoch !== c.writeEpoch ||
        proof.query.targetOwnerId !== owner,
    )
  )
    return false;
  const { created_at: createdAt, ...body } = actual[0];
  if (
    !createdAt ||
    hash(body) !==
      hash({
        owner_id: owner,
        dataset_id: `restore:${c.restoreRunId}`,
        restore_run_id: c.restoreRunId,
        activation_id: p.activationId,
        source_instance: frozen.sourceInstance,
        source_portability_id: frozen.sourcePortabilityId,
        package_id: frozen.packageId,
        package_digest: frozen.digest,
        source_basis: frozen.sourceBasis,
        content_basis: frozen.contentBasis,
        activation_epoch: p.writeEpoch,
        idempotency_key: c.idempotencyKey,
        input_hash: hash(c),
        status: actual[0].status,
        receipt: p,
        transfer_authority: e,
      })
  )
    return false;
  return (
    hash(c.originalClosure) === hash(predecessor.command) &&
    hash(c.originalClosure.originalCommand) === hash(o) &&
    c.freezeId === f[0].freeze_id &&
    f[0].input_hash === hash(c) &&
    a.input_hash === hash(c) &&
    a.restore_run_id === c.restoreRunId &&
    p.restoreRunId === c.restoreRunId &&
    p.writeEpoch === c.writeEpoch + 1 &&
    p.predecessorHash === hash(c.originalClosure) &&
    p.closureId === predecessor.receipt.closureId &&
    a.transfer_authority?.protocol ===
      ("mode" in o
        ? "native-person-transfer-forward-admission-1"
        : "native-transfer-forward-admission-1") &&
    a.transfer_authority.commandHash === hash(c) &&
    hash(a.transfer_authority.predecessor) === hash(predecessor.receipt) &&
    actual.length === 1 &&
    hash(actual[0].receipt) === hash(p) &&
    actual[0].activation_epoch === p.writeEpoch &&
    actual[0].activation_id === p.activationId &&
    actual[0].dataset_id === `restore:${c.restoreRunId}` &&
    ["active", "revoked"].includes(actual[0].status)
  );
}
export async function forwardPredecessor(
  tx: Database,
  owner: string,
  value: unknown,
) {
  const c = anyNativeTransferForwardSchema.parse(value),
    found = (await rows(tx, owner)).find(
      (r) => r.idempotency_key === c.originalClosure.idempotencyKey,
    );
  if (!found) return transferFail("native_transfer_predecessor_changed");
  if (hash(checked(found, owner).command) !== hash(c.originalClosure))
    transferFail("native_transfer_predecessor_changed");
  await reserved(tx, owner, c.originalClosure.originalCommand);
  return checked(found, owner).receipt;
}
async function historyFrame(tx: Database, owner: string) {
  const state: Record<string, unknown[]> = {};
  let bytes = 0;
  for (const [name, sql] of [
    [
      table,
      `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1 LIMIT 129`,
    ],
    [
      "commands",
      "SELECT to_jsonb(a) AS row FROM pcl_native_transfer_commands a WHERE owner_id=$1 LIMIT 129",
    ],
    [
      "forward",
      "SELECT to_jsonb(a) AS row FROM pcl_native_transfer_forward_commands a WHERE owner_id=$1 LIMIT 129",
    ],
    [
      "admissions",
      "SELECT to_jsonb(a) AS row FROM pcl_native_restore_admissions a WHERE owner_id=$1 LIMIT 129",
    ],
    [
      "route",
      "SELECT to_jsonb(a) AS row FROM pcl_owner_routes a WHERE owner_id=$1 LIMIT 2",
    ],
    [
      "sessions",
      "SELECT to_jsonb(a) AS row FROM sessions a WHERE user_id=$1 LIMIT 4097",
    ],
    ["users", "SELECT to_jsonb(a) AS row FROM users a WHERE id=$1 LIMIT 2"],
  ]) {
    const r = (await tx.query<{ row: unknown }>(sql, [owner])).rows.map(
      (x) => x.row,
    );
    bytes += Buffer.byteLength(JSON.stringify(r));
    if (
      r.length >
        (name === "sessions"
          ? 4096
          : name === "route" || name === "users"
            ? 1
            : 128) ||
      bytes > 8388608
    )
      transferFail("native_transfer_capacity", 413);
    state[name] = r.map(hash).sort();
  }
  return hash(state);
}
export class NativeTransferClosureService {
  constructor(
    private db: Database,
    private options: ActivationAuthorizationOptions & {
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {}
  private enabled() {
    if (
      (this.options.env ?? process.env)
        .CONTEXT_LAYER_NATIVE_TRANSFER_CLOSURE !== "owner-v1"
    )
      transferFail("native_transfer_closure_unavailable", 503);
  }
  private async result(tx: Database, actor: Actor, c: Command, row?: Row) {
    let receipt = null;
    if (row) {
      const r = checked(row, actor.ownerId);
      assertActivationState(hash(c), hash(r.command));
      await reserved(tx, actor.ownerId, c.originalCommand);
      receipt = r.receipt;
    }
    return {
      purpose: "history_locator_only" as const,
      permission: "none" as const,
      canApply: false as const,
      ownerId: actor.ownerId,
      commandHash: hash(c),
      originalCommandHash: hash(c.originalCommand),
      status: receipt
        ? ("original_activation_closed" as const)
        : ("closure_history_not_found" as const),
      requestStillMayBeInFlight: true as const,
      originalActivationCanComplete: receipt ? false : null,
      receipt,
    };
  }
  async history(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = nativeTransferClosureSchema.parse(value),
      gate = nativeTransferAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await historyFrame(tx, actor.ownerId),
        r = await this.result(
          tx,
          actor,
          c,
          (await rows(tx, actor.ownerId)).find(
            (r) => r.idempotency_key === c.idempotencyKey,
          ),
        );
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      assertActivationState(before, await historyFrame(tx, actor.ownerId));
      gate.check();
      return r;
    });
  }
  async close(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = nativeTransferClosureSchema.parse(value),
      o = c.originalCommand,
      gate = nativeTransferAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const existing = await rows(tx, actor.ownerId),
        prior = existing.find((r) => r.idempotency_key === c.idempotencyKey);
      if (prior) {
        const before = await historyFrame(tx, actor.ownerId),
          r = await this.result(tx, actor, c, prior);
        await gate.auth(tx);
        await lockOwnerRoute(tx, actor.ownerId);
        await gate.auth(tx);
        assertActivationState(before, await historyFrame(tx, actor.ownerId));
        gate.check();
        return r;
      }
      this.enabled();
      if (existing.length >= 128) transferFail("native_transfer_capacity", 413);
      if (
        existing.some(
          (r) =>
            r.original_key === o.idempotencyKey || r.original_hash === hash(o),
        )
      )
        transferFail("native_transfer_closure_conflict");
      await requireOwnerRoute(tx, actor.ownerId, "pcl", o.writeEpoch);
      await reserved(tx, actor.ownerId, o);
      const before = await retirementFrame(tx, actor.ownerId),
        receipt = nativeTransferClosureReceiptSchema.parse({
          protocol: "native-transfer-command-closed-1",
          closureId: randomUUID(),
          ownerId: actor.ownerId,
          commandHash: hash(c),
          originalCommandHash: hash(o),
          freezeId: o.freezeId,
          restoreRunId: o.restoreRunId,
          writeEpoch: o.writeEpoch,
          closedAt: (this.options.now ?? (() => new Date()))().toISOString(),
          status: "original_activation_closed",
          originalActivationCanComplete: false,
          sourcePolicy: "remains_frozen",
        }),
        expected: Row = {
          owner_id: actor.ownerId,
          idempotency_key: c.idempotencyKey,
          input_hash: hash(c),
          original_key: o.idempotencyKey,
          original_hash: hash(o),
          command: c,
          receipt,
        };
      const written = (
        await tx.query<{ row: Row }>(
          `INSERT INTO ${table}(owner_id,idempotency_key,input_hash,original_key,original_hash,command,receipt) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING to_jsonb(${table}) AS row`,
          [
            actor.ownerId,
            c.idempotencyKey,
            hash(c),
            o.idempotencyKey,
            hash(o),
            JSON.stringify(c),
            JSON.stringify(receipt),
          ],
        )
      ).rows;
      assertActivationState(hash([expected]), hash(written.map((r) => r.row)));
      before[table].push(expected);
      await gate.auth(tx);
      await requireOwnerRoute(tx, actor.ownerId, "pcl", o.writeEpoch);
      await gate.auth(tx);
      const result = await this.result(
        tx,
        actor,
        c,
        (await rows(tx, actor.ownerId)).find(
          (r) => r.idempotency_key === c.idempotencyKey,
        ),
      );
      if (!result.receipt) transferFail("native_transfer_closure_changed");
      assertActivationState(
        retirementFrameHash(before),
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      gate.check();
      this.enabled();
      return result;
    });
  }
}
