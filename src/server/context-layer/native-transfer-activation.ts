import {
  nativeTransferForwardSchema,
  nativePersonTransferForwardSchema,
  anyNativeTransferForwardSchema,
} from "../../shared/native-transfer-forward";
import {
  nativeTransferForwardReceiptSchema,
  nativePersonTransferForwardReceiptSchema,
} from "../../shared/native-transfer-activation";
import { forwardPredecessor } from "./native-transfer-closure";
import {
  assertTransferNotClosed,
  transferClosureForOriginal,
} from "./native-transfer-closure";
import { personTransferQuerySchema } from "../../shared/native-person-transfer";
import {
  nativePersonTransferActivationSchema,
  nativePersonTransferReceiptSchema,
} from "../../shared/native-transfer-activation";
import {
  readPersonTransferProof,
  checkedPersonTransferProof,
} from "./native-person-transfer-proof";
import {
  observePersonDirectory,
  personTransferSourceSchema,
} from "./native-person-transfer-directory";
import { checkMembers, directoryMembers } from "./portable-party-directory";
import { expectedOriginControl } from "./portable-origin-seals";
import { readOriginRevocations } from "./portable-origin-revocations";
import { DomainError } from "../core";
import { nativeTransferAuthorization } from "./native-transfer-freeze";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { lockOwnerRoute, requireOwnerRoute } from "../owner-routing";
import { hash } from "./common";
import {
  activationState,
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import {
  nativeTransferActivationSchema,
  nativeTransferActivationReceiptSchema,
  nativeTransferQuerySchema,
} from "../../shared/native-transfer-activation";
import {
  checkedTransferProof,
  newTransferChallenge,
  readTransferProof,
  requestTransferProof,
  transferConnection,
  transferFail,
} from "./native-transfer-proof";
import { PortableOriginRevocationsService } from "./portable-origin-revocations";
import { PortabilityService } from "./portability";
import { NativeRestoreActivationService } from "./native-restore-activation";
type Command =
  | z.infer<typeof nativeTransferActivationSchema>
  | z.infer<typeof nativePersonTransferActivationSchema>
  | z.infer<typeof anyNativeTransferForwardSchema>;
type Row = {
  owner_id: string;
  idempotency_key: string;
  freeze_id: string;
  command: unknown;
  input_hash: string;
  status: string;
  receipt: unknown;
};
export class NativeTransferActivationService {
  constructor(
    private db: Database,
    private options: ActivationAuthorizationOptions & {
      env?: NodeJS.ProcessEnv;
      fetch?: typeof fetch;
      ordinaryPeople?: boolean;
      forward?: boolean;
    } = {},
  ) {}
  private get table() {
    return this.options.forward
      ? "pcl_native_transfer_forward_commands"
      : "pcl_native_transfer_commands";
  }
  private get commandSchema() {
    if (this.options.forward)
      return this.options.ordinaryPeople
        ? nativePersonTransferForwardSchema
        : nativeTransferForwardSchema;
    return this.options.ordinaryPeople
      ? nativePersonTransferActivationSchema
      : nativeTransferActivationSchema;
  }
  private get receiptSchema() {
    if (this.options.forward)
      return this.options.ordinaryPeople
        ? nativePersonTransferForwardReceiptSchema
        : nativeTransferForwardReceiptSchema;
    return this.options.ordinaryPeople
      ? nativePersonTransferReceiptSchema
      : nativeTransferActivationReceiptSchema;
  }
  private connection(env: NodeJS.ProcessEnv, actor: Actor, id: string) {
    if (this.options.forward) {
      if (
        (this.options.ordinaryPeople
          ? env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_ACTIVATION
          : env.CONTEXT_LAYER_NATIVE_TRANSFER_FORWARD_ACTIVATION) !== "owner-v1"
      )
        transferFail("native_transfer_forward_configuration", 503);
      return transferConnection(
        {
          ...env,
          CONTEXT_LAYER_NATIVE_TRANSFER_ACTIVATION: "owner-v1",
          CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION: "owner-v1",
        },
        actor,
        id,
        !!this.options.ordinaryPeople,
      );
    }
    return transferConnection(env, actor, id, !!this.options.ordinaryPeople);
  }
  private read(raw: string) {
    return this.options.ordinaryPeople
      ? readPersonTransferProof(raw)
      : readTransferProof(raw);
  }
  private checked(
    raw: string,
    q: unknown,
    config: ReturnType<typeof transferConnection>,
    at: Date,
  ) {
    if (this.options.ordinaryPeople) {
      if (
        !("publicKey" in config.source) ||
        !("accountSubjectId" in config.source)
      )
        transferFail();
      return checkedPersonTransferProof(
        raw,
        q,
        config.connection.publicKey,
        personTransferSourceSchema.parse(config.source).publicKey,
        personTransferSourceSchema.parse(config.source).accountSubjectId,
        at,
      );
    }
    return checkedTransferProof(
      raw,
      nativeTransferQuerySchema.parse(q),
      config.connection.publicKey,
      at,
    );
  }
  private async people(tx: Database, actor: Actor, runId: string, raw: string) {
    if (!this.options.ordinaryPeople) return;
    const p = readPersonTransferProof(raw).payload.directory.payload;
    const manifest = await new PortabilityService(tx).ordinaryTransferPeople(
      actor,
      `restore:${runId}`,
    );
    assertActivationState(p.historyHash, manifest);
    checkMembers(
      p.parties,
      await directoryMembers(tx, actor.ownerId, `restore:${runId}`),
    );
  }
  private async rows(tx: Database, actor: Actor) {
    const rows = (
      await tx.query<Row>(
        `SELECT * FROM ${this.table} WHERE owner_id=$1 LIMIT 129`,
        [actor.ownerId],
      )
    ).rows;
    if (rows.length > 128) transferFail("native_transfer_capacity", 413);
    return rows;
  }
  private async historyFrame(tx: Database, actor: Actor) {
    const rows: unknown[] = [];
    let bytes = 0;
    for (const sql of [
      `SELECT to_jsonb(a) AS row FROM ${this.table} a WHERE owner_id=$1 LIMIT 129`,
      "SELECT to_jsonb(a) AS row FROM pcl_native_transfer_closures a WHERE owner_id=$1 LIMIT 129",
      "SELECT to_jsonb(a) AS row FROM pcl_native_transfer_commands a WHERE owner_id=$1 LIMIT 129",
      "SELECT to_jsonb(a) AS row FROM pcl_native_transfer_forward_commands a WHERE owner_id=$1 LIMIT 129",
      "SELECT to_jsonb(a) AS row FROM pcl_native_restore_admissions a WHERE owner_id=$1 LIMIT 129",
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
  private async result(tx: Database, actor: Actor, c: Command, row?: Row) {
    let receipt = null;
    if (row) {
      if (
        row.owner_id !== actor.ownerId ||
        row.input_hash !== hash(c) ||
        hash(this.commandSchema.parse(row.command)) !== hash(c) ||
        row.idempotency_key !== c.idempotencyKey ||
        row.freeze_id !== c.freezeId ||
        !["reserved", "activated"].includes(row.status)
      )
        transferFail();
      if (row.status === "activated") {
        receipt = this.receiptSchema.parse(row.receipt);
        const admitted = (
          await tx.query<{
            receipt: unknown;
            input_hash: string;
            transfer_authority: Record<string, unknown>;
            status: string;
          }>(
            "SELECT receipt,input_hash,transfer_authority,status FROM pcl_native_restore_admissions WHERE owner_id=$1 AND idempotency_key=$2",
            [actor.ownerId, c.idempotencyKey],
          )
        ).rows;
        if (
          receipt.restoreRunId !== c.restoreRunId ||
          receipt.writeEpoch !== c.writeEpoch + 1 ||
          admitted.length !== 1 ||
          admitted[0].input_hash !== hash(c) ||
          hash(admitted[0].receipt) !== hash(receipt) ||
          admitted[0].transfer_authority?.freezeId !== c.freezeId ||
          admitted[0].transfer_authority?.commandHash !== hash(c) ||
          !["active", "revoked"].includes(admitted[0].status)
        )
          transferFail();
      } else if (row.receipt !== null) transferFail();
    }
    if (row && this.options.forward)
      await forwardPredecessor(tx, actor.ownerId, c);
    const closure =
      row && !this.options.forward
        ? await transferClosureForOriginal(
            tx,
            actor.ownerId,
            c as Exclude<
              Command,
              z.infer<typeof anyNativeTransferForwardSchema>
            >,
          )
        : null;
    if (closure && (receipt || row?.status !== "reserved"))
      transferFail("native_transfer_closure_changed");
    return {
      ...(closure
        ? {
            originalActivationCanComplete: false as const,
            closureReceipt: closure,
          }
        : {}),
      purpose: "history_locator_only" as const,
      permission: "none" as const,
      canApply: false as const,
      ownerId: actor.ownerId,
      commandHash: hash(c),
      status: closure
        ? ("activation_closed" as const)
        : receipt
          ? ("activation_history_found" as const)
          : row
            ? ("activation_reserved" as const)
            : ("activation_history_not_found" as const),
      requestStillMayBeInFlight: !receipt,
      receipt,
    };
  }
  async history(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = this.commandSchema.parse(value),
      gate = nativeTransferAuthorization(actor, this.options, outer);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await this.historyFrame(tx, actor),
        result = await this.result(
          tx,
          actor,
          c,
          (await this.rows(tx, actor)).find(
            (r) => r.idempotency_key === c.idempotencyKey,
          ),
        );
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      assertActivationState(before, await this.historyFrame(tx, actor));
      gate.check();
      return result;
    });
  }
  private async targetState(tx: Database, actor: Actor) {
    return hash([
      await activationState(tx, actor.ownerId),
      (
        await tx.query(
          "SELECT to_jsonb(i) AS row FROM pcl_portability_instance i WHERE id='instance'",
        )
      ).rows,
    ]);
  }
  private async frame(
    tx: Database,
    actor: Actor,
    c: Command,
    sourceInstance: string,
    sourcePortabilityId: string,
  ) {
    const excluded = [
        this.table,
        "pcl_portability_origin_commands",
        "pcl_portability_origin_controls",
        ...(this.options.ordinaryPeople
          ? ["pcl_portability_party_controls"]
          : []),
      ],
      base = await activationState(
        tx,
        actor.ownerId,
        false,
        undefined,
        excluded,
      ),
      state: unknown[] = [base];
    let bytes = 0;
    for (const name of excluded) {
      const rows = (
        await tx.query<{ row: Record<string, unknown> }>(
          `SELECT to_jsonb(a) AS row FROM ${name} a WHERE owner_id=$1 LIMIT 4097`,
          [actor.ownerId],
        )
      ).rows.map((x) => x.row);
      bytes += Buffer.byteLength(JSON.stringify(rows));
      if (rows.length > 4096 || bytes > 8388608)
        transferFail("native_transfer_capacity", 413);
      state.push(
        rows
          .filter((r) =>
            name === this.table
              ? r.idempotency_key !== c.idempotencyKey
              : [
                    "pcl_portability_origin_controls",
                    "pcl_portability_party_controls",
                  ].includes(name)
                ? r.source_instance !== sourceInstance ||
                  r.source_portability_id !== sourcePortabilityId
                : ![0, 1]
                    .map((i) =>
                      hash({
                        policy: "portable-origin-command-1",
                        key: `transfer:${hash(c)}:${i}`,
                      }),
                    )
                    .includes(String(r.command_key)),
          )
          .map((x) => hash(x))
          .sort(),
      );
    }
    state.push(
      (
        await tx.query(
          "SELECT to_jsonb(i) AS row FROM pcl_portability_instance i WHERE id='instance'",
        )
      ).rows,
    );
    return hash(state);
  }
  async activate(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = this.commandSchema.parse(value),
      env = this.options.env ?? process.env,
      clock = this.options.now ?? (() => new Date()),
      gate = nativeTransferAuthorization(actor, this.options, outer),
      signal = AbortSignal.any([
        ...(outer ? [outer] : []),
        AbortSignal.timeout(10000),
      ]);
    await gate.auth(this.db);
    const initial = await this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const rows = await this.rows(tx, actor),
        prior = rows.find((r) => r.idempotency_key === c.idempotencyKey);
      if (prior) {
        const before = await this.historyFrame(tx, actor),
          history = await this.result(tx, actor, c, prior);
        await gate.auth(tx);
        assertActivationState(before, await this.historyFrame(tx, actor));
        gate.check();
        return { history };
      }
      if (this.options.forward) await forwardPredecessor(tx, actor.ownerId, c);
      else
        await assertTransferNotClosed(
          tx,
          actor.ownerId,
          c as Exclude<Command, z.infer<typeof anyNativeTransferForwardSchema>>,
        );
      if (rows.length >= 128 || rows.some((r) => r.freeze_id === c.freezeId))
        transferFail("native_transfer_command_conflict");
      const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          c.writeEpoch,
        ),
        config = this.connection(env, actor, c.connectionId),
        portable = new PortabilityService(tx, { now: clock }),
        identity = await portable.transferTargetIdentity(actor),
        restored = await portable.restoredSealPackage(
          actor,
          c.restoreRunId,
          !this.options.ordinaryPeople,
        ),
        r = restored.run;
      if (this.options.ordinaryPeople)
        await portable.ordinaryTransferPeople(actor, String(r.dataset_id));
      if (
        !["verified_isolated", "lifecycle_pending"].includes(
          String(r.status),
        ) ||
        config.connection.sourceInstance !== r.source_instance ||
        config.connection.sourcePortabilityId !== r.source_portability_id ||
        config.connection.sourceInstance === identity.instance
      )
        transferFail("native_transfer_copy_changed");
      const negativeRows = (
        await tx.query(
          "SELECT command_key FROM pcl_portability_origin_commands WHERE owner_id=$1 LIMIT 129",
          [actor.ownerId],
        )
      ).rows;
      if (negativeRows.length > 126)
        transferFail("native_transfer_capacity", 413);
      const inserted = (
        await tx.query<Row>(
          `INSERT INTO ${this.table}(owner_id,idempotency_key,freeze_id,command,input_hash,status) VALUES($1,$2,$3,$4::jsonb,$5,'reserved') RETURNING *`,
          [
            actor.ownerId,
            c.idempotencyKey,
            c.freezeId,
            JSON.stringify(c),
            hash(c),
          ],
        )
      ).rows;
      if (inserted.length !== 1) transferFail();
      await this.result(tx, actor, c, inserted[0]);
      const query = {
        commandHash: hash(c),
        restoreRunId: c.restoreRunId,
        targetWriteEpoch: c.writeEpoch,
        targetOwnerId: actor.ownerId,
        targetInstance: identity.instance,
        targetPortabilityId: identity.owner,
        sourceOwnerId: config.connection.sourceOwnerId,
        sourceInstance: config.connection.sourceInstance,
        sourcePortabilityId: config.connection.sourcePortabilityId,
        freezeId: c.freezeId,
        packageId: String(r.source_package_id),
        digest: String(r.digest),
        ...(this.options.ordinaryPeople && "authorityId" in config.source
          ? { authorityId: config.source.authorityId }
          : {}),
      };
      const frame = await this.frame(
        tx,
        actor,
        c,
        query.sourceInstance,
        query.sourcePortabilityId,
      );
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      assertActivationState(
        frame,
        await this.frame(
          tx,
          actor,
          c,
          query.sourceInstance,
          query.sourcePortabilityId,
        ),
      );
      gate.check();
      assertActivationState(
        hash(config),
        hash(this.connection(env, actor, c.connectionId)),
      );
      const actual = (await this.rows(tx, actor)).find(
        (r) => r.idempotency_key === c.idempotencyKey,
      );
      assertActivationState(hash(inserted[0]), hash(actual));
      return { config, restored, query, frame };
    });
    if ("history" in initial) return initial.history;
    const { config, restored, query, frame } = initial;
    const negativeReceipts: unknown[] = [];
    let expectedPartyControl: unknown;
    const raws: string[] = [],
      queries: Array<
        | z.infer<typeof nativeTransferQuerySchema>
        | z.infer<typeof personTransferQuerySchema>
      > = [];
    for (let i = 0; i < 2; i++) {
      await gate.auth(this.db);
      assertActivationState(
        hash(config),
        hash(this.connection(env, actor, c.connectionId)),
      );
      const q = (
          this.options.ordinaryPeople
            ? personTransferQuerySchema
            : nativeTransferQuerySchema
        ).parse({
          ...query,
          challenge: newTransferChallenge(),
        }),
        raw = await requestTransferProof(
          config.source.url,
          config.token,
          q,
          signal,
          this.options.fetch ?? fetch,
        ),
        proof = this.checked(raw, q, config, clock());
      if (this.options.ordinaryPeople) {
        const person = readPersonTransferProof(raw).payload.directory.payload;
        if (!("publicKey" in config.source)) transferFail();
        expectedPartyControl = await observePersonDirectory(
          this.db,
          actor,
          person,
          personTransferSourceSchema.parse(config.source).publicKey,
          async (d) => {
            await gate.auth(d);
          },
        );
        if (
          (
            expectedPartyControl as {
              data: { status: string; revision: number };
            }
          ).data.status !== "observed" ||
          (expectedPartyControl as { data: { revision: number } }).data
            .revision !== person.revision ||
          person.status !== "active"
        )
          transferFail("native_person_transfer_quarantined");
        await this.people(this.db, actor, c.restoreRunId, raw);
      }
      const negative = await new PortableOriginRevocationsService(this.db, {
        env,
        now: clock,
        reauthorize: async (tx) => gate.auth(tx),
      }).receive(
        actor,
        {
          writeEpoch: c.writeEpoch,
          connectionId: c.connectionId,
          originalBase64: proof.payload.revocationsBase64,
          idempotencyKey: `transfer:${hash(c)}:${i}`,
        },
        signal,
      );
      negativeReceipts.push(negative);
      if (negative.status !== "received")
        transferFail("native_transfer_quarantined");
      if (
        (restored.run.basis_hash !== null &&
          proof.payload.receipt.sourceBasis !== restored.run.basis_hash) ||
        proof.payload.receipt.contentBasis !== restored.contentBasis
      )
        transferFail("native_transfer_content_mismatch");
      if (i) {
        const a = this.read(raws[0]).payload,
          b = proof.payload;
        if (
          a.query.challenge === b.query.challenge ||
          hash(a.receipt) !== hash(b.receipt) ||
          a.revision !== b.revision ||
          Date.parse(b.issuedAt) < Date.parse(a.issuedAt) ||
          Date.parse(b.expiresAt) < Date.parse(a.expiresAt) ||
          (this.options.ordinaryPeople &&
            hash(
              readPersonTransferProof(raws[0]).payload.directory.payload
                .parties,
            ) !==
              hash(
                readPersonTransferProof(raw).payload.directory.payload.parties,
              )) ||
          (this.options.ordinaryPeople &&
            readPersonTransferProof(raws[0]).payload.directory.payload
              .revision !==
              readPersonTransferProof(raw).payload.directory.payload.revision)
        )
          transferFail("native_transfer_round_changed");
      }
      raws.push(raw);
      queries.push(q);
    }
    const first = this.read(raws[0]).payload,
      check = () => {
        gate.check();
        assertActivationState(
          hash(config),
          hash(this.connection(env, actor, c.connectionId)),
        );
        for (let i = 0; i < 2; i++)
          this.checked(raws[i], queries[i], config, clock());
        if (clock().getTime() >= Date.parse(first.expiresAt)) transferFail();
      };
    const controlCheck = async (tx: Database) => {
      if (this.options.ordinaryPeople) {
        const rows = (
          await tx.query<{ row: unknown }>(
            "SELECT to_jsonb(c) AS row FROM pcl_portability_party_controls c WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
            [actor.ownerId, query.sourceInstance, query.sourcePortabilityId],
          )
        ).rows;
        assertActivationState(
          hash([{ row: expectedPartyControl }]),
          hash(rows),
        );
      }
      const control = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(a) AS row FROM pcl_portability_origin_controls a WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
          [actor.ownerId, query.sourceInstance, query.sourcePortabilityId],
        )
      ).rows;
      const expected = expectedOriginControl(
        actor.ownerId,
        config.connection,
        readOriginRevocations(this.read(raws[1]).payload.revocationsBase64)
          .payload,
      );
      assertActivationState(hash([{ row: expected }]), hash(control));
      const commands = raws.map((raw, i) => {
        const key = `transfer:${hash(c)}:${i}`,
          command = {
            writeEpoch: c.writeEpoch,
            connectionId: c.connectionId,
            originalBase64: this.read(raw).payload.revocationsBase64,
            idempotencyKey: key,
          };
        return {
          owner_id: actor.ownerId,
          command_key: hash({ policy: "portable-origin-command-1", key }),
          command_hash: hash(command),
          receipt: negativeReceipts[i],
        };
      });
      const rows = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(a) AS row FROM pcl_portability_origin_commands a WHERE owner_id=$1 AND command_key IN ($2,$3)",
          [actor.ownerId, commands[0].command_key, commands[1].command_key],
        )
      ).rows
        .map((x) => hash(x.row))
        .sort();
      assertActivationState(
        hash(commands.map((x) => hash(x)).sort()),
        hash(rows),
      );
    };
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      await requireOwnerRoute(tx, actor.ownerId, "pcl", c.writeEpoch);
      if (this.options.forward) await forwardPredecessor(tx, actor.ownerId, c);
      else
        await assertTransferNotClosed(
          tx,
          actor.ownerId,
          c as Exclude<Command, z.infer<typeof anyNativeTransferForwardSchema>>,
        );
      assertActivationState(
        frame,
        await this.frame(
          tx,
          actor,
          c,
          query.sourceInstance,
          query.sourcePortabilityId,
        ),
      );
      await controlCheck(tx);
      const row = (await this.rows(tx, actor)).find(
        (r) => r.idempotency_key === c.idempotencyKey,
      );
      if (!row || row.status !== "reserved") transferFail();
      await this.result(tx, actor, c, row);
      check();
      const resolve = async (d: Database) => {
        check();
        const candidate = await (async () => {
          try {
            const candidate = await new PortabilityService(d, {
              now: clock,
            }).resolveTransferActivation(
              actor,
              c.restoreRunId,
              first.receipt,
              !!this.options.ordinaryPeople,
            );
            await this.people(d, actor, c.restoreRunId, raws[0]);
            await this.people(d, actor, c.restoreRunId, raws[1]);
            return candidate;
          } catch (error) {
            if (
              this.options.ordinaryPeople &&
              error instanceof DomainError &&
              error.status === 400
            )
              transferFail("native_transfer_copy_changed");
            throw error;
          }
        })();
        if (candidate.runHash !== restored.runHash) transferFail();
        return {
          ...candidate,
          expiresAt: new Date(
            Math.min(
              Date.parse(candidate.expiresAt),
              Date.parse(first.expiresAt),
            ),
          ).toISOString(),
        };
      };
      await resolve(tx);
      const predecessor = this.options.forward
        ? await forwardPredecessor(tx, actor.ownerId, c)
        : null;
      const receipt = this.receiptSchema.parse({
        ...(predecessor
          ? {
              predecessorHash: hash(
                anyNativeTransferForwardSchema.parse(c).originalClosure,
              ),
              closureId: predecessor.closureId,
            }
          : {}),
        activationId: randomUUID(),
        restoreRunId: c.restoreRunId,
        writeEpoch: c.writeEpoch + 1,
        status: "activated",
        trust: this.options.forward
          ? this.options.ordinaryPeople
            ? "cross_instance_person_forward_source"
            : "cross_instance_personless_forward_source"
          : this.options.ordinaryPeople
            ? "cross_instance_person_frozen_source"
            : "cross_instance_personless_frozen_source",
        repairPolicy: "forward_only",
      });
      const written = (
        await tx.query<Row>(
          `UPDATE ${this.table} SET status='activated',receipt=$3::jsonb WHERE owner_id=$1 AND idempotency_key=$2 AND status='reserved' RETURNING *`,
          [actor.ownerId, c.idempotencyKey, JSON.stringify(receipt)],
        )
      ).rows;
      if (written.length !== 1) transferFail();
      assertActivationState(
        hash({ ...row, status: "activated", receipt }),
        hash(written[0]),
      );
      // Do not let the nested switch establish a new baseline after command publication.
      await gate.auth(tx);
      await requireOwnerRoute(tx, actor.ownerId, "pcl", c.writeEpoch);
      assertActivationState(
        frame,
        await this.frame(
          tx,
          actor,
          c,
          query.sourceInstance,
          query.sourcePortabilityId,
        ),
      );
      await controlCheck(tx);
      check();
      const evidence = {
        ...(predecessor ? { predecessor } : {}),
        protocol: this.options.forward
          ? this.options.ordinaryPeople
            ? "native-person-transfer-forward-admission-1"
            : "native-transfer-forward-admission-1"
          : this.options.ordinaryPeople
            ? "native-person-transfer-admission-1"
            : "native-transfer-admission-1",
        commandHash: hash(c),
        freezeId: c.freezeId,
        targetOwnerId: actor.ownerId,
        targetInstance: query.targetInstance,
        targetPortabilityId: query.targetPortabilityId,
        connectionHash: hash(config),
        proofs: raws,
      };
      const result = await (async () => {
        try {
          return await new NativeRestoreActivationService(tx, {
            now: clock,
            reauthorize: async (d) => {
              await gate.auth(d);
              check();
              await controlCheck(d);
            },
            deploymentCheck: check,
            transfer: { commandHash: hash(c), evidence, receipt, resolve },
          }).activate(
            actor,
            {
              restoreRunId: c.restoreRunId,
              writeEpoch: c.writeEpoch,
              idempotencyKey: c.idempotencyKey,
              acknowledgement: "unique_truth_forward_repair_only",
            },
            signal,
          );
        } catch (error) {
          if (
            error instanceof DomainError &&
            error.code === "dataset_route_unavailable"
          )
            transferFail();
          throw error;
        }
      })();
      const after = await this.targetState(tx, actor),
        identity = await new PortabilityService(tx, {
          now: clock,
        }).transferTargetIdentity(actor);
      if (
        identity.instance !== query.targetInstance ||
        identity.owner !== query.targetPortabilityId
      )
        transferFail();
      const final = (await this.rows(tx, actor)).find(
        (r) => r.idempotency_key === c.idempotencyKey,
      );
      assertActivationState(hash(written[0]), hash(final));
      await this.result(tx, actor, c, final);
      await gate.auth(tx);
      await controlCheck(tx);
      assertActivationState(after, await this.targetState(tx, actor));
      check();
      return result;
    });
  }
}
