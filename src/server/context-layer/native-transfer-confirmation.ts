import {
  personForwardTransferConfirmationQuerySchema,
  personForwardTransferConfirmationPayloadSchema,
  personForwardTransferConfirmationEnvelopeSchema,
} from "../../shared/native-transfer-retirement";
import { expectedOriginControl } from "./portable-origin-seals";
import { readOriginRevocations } from "./portable-origin-revocations";
import {
  nativeTransferForwardSchema,
  nativePersonTransferForwardSchema,
  anyNativeTransferForwardSchema,
} from "../../shared/native-transfer-forward";
import {
  nativeTransferForwardReceiptSchema,
  nativePersonTransferForwardReceiptSchema,
} from "../../shared/native-transfer-activation";
import { nativeTransferClosureReceiptSchema } from "../../shared/native-transfer-closure";
import { forwardPredecessor } from "./native-transfer-closure";
import {
  forwardTransferConfirmationQuerySchema,
  forwardTransferConfirmationPayloadSchema,
  forwardTransferConfirmationEnvelopeSchema,
} from "../../shared/native-transfer-retirement";
import { historicalPersonConfirmationProof } from "./native-person-transfer-confirmation-roots";
import {
  nativePersonTransferActivationSchema,
  nativePersonTransferReceiptSchema,
} from "../../shared/native-transfer-activation";
import {
  personTransferConfirmationQuerySchema,
  personTransferConfirmationPayloadSchema,
  personTransferConfirmationEnvelopeSchema,
} from "../../shared/native-transfer-retirement";
import { createPublicKey, sign, verify } from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import { DomainError } from "../core";
import type { Actor } from "../../shared/types";
import { requireOwnerRoute, lockOwnerRoute } from "../owner-routing";
import { hash } from "./common";
import { nativeTransferAuthorization } from "./native-transfer-freeze";
import type { ActivationAuthorizationOptions } from "./activation-authorization";
import { assertActivationState } from "./activation-authorization";
import {
  retirementFrame,
  retirementFrameHash,
} from "./native-transfer-retirement-state";
import { originSigner, originConnections } from "./portable-origin-revocations";
import {
  nativeTransferActivationSchema,
  nativeTransferActivationReceiptSchema,
} from "../../shared/native-transfer-activation";
import {
  transferConfirmationQuerySchema,
  transferConfirmationPayloadSchema,
  transferConfirmationEnvelopeSchema,
} from "../../shared/native-transfer-retirement";
import {
  transferFail,
  transferEncode,
  nativeTransferIssuer,
  checkedTransferProof,
  readTransferProof,
} from "./native-transfer-proof";
export const confirmationSigningBytes = (
  payload:
    | z.infer<typeof transferConfirmationPayloadSchema>
    | z.infer<typeof personTransferConfirmationPayloadSchema>
    | z.infer<typeof forwardTransferConfirmationPayloadSchema>
    | z.infer<typeof personForwardTransferConfirmationPayloadSchema>,
) => Buffer.from(`pcl-${payload.policyVersion}\n${hash(payload)}`, "utf8");
export function readTransferConfirmation(
  raw: string,
  ordinaryPeople = false,
  forward = false,
) {
  try {
    const bytes = Buffer.from(raw, "base64");
    if (
      !bytes.length ||
      bytes.length > 65536 ||
      bytes.toString("base64") !== raw
    )
      throw Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      value: unknown = JSON.parse(text);
    if (transferEncode(value).toString("utf8") !== text) throw Error();
    const result = (
      forward
        ? ordinaryPeople
          ? personForwardTransferConfirmationEnvelopeSchema
          : forwardTransferConfirmationEnvelopeSchema
        : ordinaryPeople
          ? personTransferConfirmationEnvelopeSchema
          : transferConfirmationEnvelopeSchema
    ).parse(value);
    if (
      Buffer.from(result.signature, "base64url").toString("base64url") !==
      result.signature
    )
      throw Error();
    return result;
  } catch {
    return transferFail("native_transfer_confirmation_invalid", 400);
  }
}
export function checkedTransferConfirmation(
  raw: string,
  query:
    | z.infer<typeof transferConfirmationQuerySchema>
    | z.infer<typeof personTransferConfirmationQuerySchema>
    | z.infer<typeof forwardTransferConfirmationQuerySchema>
    | z.infer<typeof personForwardTransferConfirmationQuerySchema>,
  publicKey: string,
  at: Date,
  ordinaryPeople = false,
  forward = false,
) {
  const e = readTransferConfirmation(raw, ordinaryPeople, forward),
    p = e.payload,
    n = at.getTime();
  if (
    !Number.isFinite(n) ||
    hash(query) !== hash(p.query) ||
    !verify(
      null,
      confirmationSigningBytes(p),
      publicKey,
      Buffer.from(e.signature, "base64url"),
    ) ||
    Date.parse(p.issuedAt) > n ||
    Date.parse(p.expiresAt) <= n ||
    Date.parse(p.issuedAt) < Date.parse(query.freeze.frozenAt) ||
    Date.parse(p.expiresAt) - Date.parse(p.issuedAt) !== 30000 ||
    p.targetDatasetId !== `restore:${p.activation.restoreRunId}`
  )
    transferFail("native_transfer_confirmation_mismatch");
  return e;
}
/** New machine credentials, deliberately isolated from source-proof issuer credentials. */
export function confirmationIssuer(
  request: Request,
  env: NodeJS.ProcessEnv = process.env,
  ordinaryPeople = false,
  forward = false,
) {
  try {
    const raw = forward
      ? ordinaryPeople
        ? env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_FORWARD_CONFIRMATION_ISSUERS
        : env.CONTEXT_LAYER_NATIVE_TRANSFER_FORWARD_CONFIRMATION_ISSUERS
      : ordinaryPeople
        ? env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ISSUERS
        : env.CONTEXT_LAYER_NATIVE_TRANSFER_CONFIRMATION_ISSUERS;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const entries = z
      .array(
        z.strictObject({
          ownerId: z.uuid(),
          tokenEnv: z
            .string()
            .regex(
              forward
                ? ordinaryPeople
                  ? /^PCL_PERSON_FORWARD_CONFIRMATION_ISSUER_[A-Z0-9_]+$/
                  : /^PCL_FORWARD_CONFIRMATION_ISSUER_[A-Z0-9_]+$/
                : ordinaryPeople
                  ? /^PCL_PERSON_CONFIRMATION_ISSUER_[A-Z0-9_]+$/
                  : /^PCL_TRANSFER_CONFIRMATION_ISSUER_[A-Z0-9_]+$/,
            ),
        }),
      )
      .min(1)
      .max(128)
      .parse(JSON.parse(raw));
    return nativeTransferIssuer(request, {
      NODE_ENV: env.NODE_ENV,
      CONTEXT_LAYER_NATIVE_TRANSFER_ISSUERS: JSON.stringify(
        entries.map((x, i) => ({
          ownerId: x.ownerId,
          tokenEnv: `PCL_NATIVE_TRANSFER_ISSUER_${i}`,
        })),
      ),
      ...Object.fromEntries(
        entries.map((x, i) => [
          `PCL_NATIVE_TRANSFER_ISSUER_${i}`,
          env[x.tokenEnv],
        ]),
      ),
    });
  } catch (error) {
    if (error instanceof DomainError) throw error;
    return transferFail("native_transfer_confirmation_configuration", 503);
  }
}
export class NativeTransferConfirmationService {
  constructor(
    private db: Database,
    private options: ActivationAuthorizationOptions & {
      env?: NodeJS.ProcessEnv;
      ordinaryPeople?: boolean;
      forward?: boolean;
    } = {},
  ) {}
  async issue(actor: Actor, value: unknown, signal?: AbortSignal) {
    const query = (
        this.options.forward
          ? this.options.ordinaryPeople
            ? personForwardTransferConfirmationQuerySchema
            : forwardTransferConfirmationQuerySchema
          : this.options.ordinaryPeople
            ? personTransferConfirmationQuerySchema
            : transferConfirmationQuerySchema
      ).parse(value),
      f = query.freeze,
      env = this.options.env ?? process.env,
      key = originSigner(env, actor.ownerId),
      clock = this.options.now ?? (() => new Date()),
      gate = nativeTransferAuthorization(actor, this.options, signal);
    if (f.target.targetOwnerId !== actor.ownerId)
      transferFail("native_transfer_confirmation_query", 400);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await gate.auth(tx);
      const roots = hash([
        originConnections(env),
        ...(this.options.ordinaryPeople
          ? [env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ROOTS]
          : []),
      ]);
      const before = retirementFrameHash(
        await retirementFrame(tx, actor.ownerId),
      );
      const load = async () => {
        const commands = (
          await tx.query<{
            command: unknown;
            input_hash: string;
            status: string;
            receipt: unknown;
          }>(
            `SELECT command,input_hash,status,receipt FROM ${this.options.forward ? "pcl_native_transfer_forward_commands" : "pcl_native_transfer_commands"} WHERE owner_id=$1 AND freeze_id=$2`,
            [actor.ownerId, f.freezeId],
          )
        ).rows;
        if (commands.length !== 1 || commands[0].status !== "activated")
          transferFail();
        const c = (
            this.options.forward
              ? this.options.ordinaryPeople
                ? nativePersonTransferForwardSchema
                : nativeTransferForwardSchema
              : this.options.ordinaryPeople
                ? nativePersonTransferActivationSchema
                : nativeTransferActivationSchema
          ).parse(commands[0].command),
          receipt = (
            this.options.forward
              ? this.options.ordinaryPeople
                ? nativePersonTransferForwardReceiptSchema
                : nativeTransferForwardReceiptSchema
              : this.options.ordinaryPeople
                ? nativePersonTransferReceiptSchema
                : nativeTransferActivationReceiptSchema
          ).parse(commands[0].receipt);
        if (
          c.freezeId !== f.freezeId ||
          commands[0].input_hash !== hash(c) ||
          receipt.restoreRunId !== c.restoreRunId ||
          receipt.writeEpoch !== c.writeEpoch + 1
        )
          transferFail();
        const predecessor = this.options.forward
          ? await forwardPredecessor(tx, actor.ownerId, c)
          : null;
        if (
          predecessor &&
          (!("predecessorHash" in receipt) ||
            receipt.predecessorHash !==
              hash(anyNativeTransferForwardSchema.parse(c).originalClosure) ||
            receipt.closureId !== predecessor.closureId)
        )
          transferFail();
        const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          receipt.writeEpoch,
          `restore:${c.restoreRunId}`,
        );
        const admissions = (
          await tx.query<{ row: Record<string, unknown> }>(
            "SELECT to_jsonb(a) AS row FROM pcl_native_restore_admissions a WHERE owner_id=$1 AND dataset_id=$2",
            [actor.ownerId, route.datasetId],
          )
        ).rows;
        if (admissions.length !== 1) transferFail();
        const a = admissions[0].row,
          evidence = z
            .strictObject({
              protocol: z.literal(
                this.options.forward
                  ? this.options.ordinaryPeople
                    ? "native-person-transfer-forward-admission-1"
                    : "native-transfer-forward-admission-1"
                  : this.options.ordinaryPeople
                    ? "native-person-transfer-admission-1"
                    : "native-transfer-admission-1",
              ),
              ...(this.options.forward
                ? { predecessor: nativeTransferClosureReceiptSchema }
                : {}),
              commandHash: z.string(),
              freezeId: z.uuid(),
              targetOwnerId: z.uuid(),
              targetInstance: z.uuid(),
              targetPortabilityId: z.uuid(),
              connectionHash: z.string(),
              proofs: z.tuple([z.string(), z.string()]),
            })
            .parse(a.transfer_authority);
        if (
          (predecessor && hash(evidence.predecessor) !== hash(predecessor)) ||
          a.status !== "active" ||
          a.input_hash !== hash(c) ||
          a.idempotency_key !== c.idempotencyKey ||
          a.restore_run_id !== c.restoreRunId ||
          a.activation_id !== receipt.activationId ||
          Number(a.activation_epoch) !== receipt.writeEpoch ||
          hash(a.receipt) !== hash(receipt) ||
          a.source_instance !== f.sourceInstance ||
          a.source_portability_id !== f.sourcePortabilityId ||
          a.package_id !== f.packageId ||
          a.package_digest !== f.digest ||
          a.source_basis !== f.sourceBasis ||
          a.content_basis !== f.contentBasis ||
          evidence.commandHash !== hash(c) ||
          evidence.freezeId !== f.freezeId ||
          evidence.targetOwnerId !== actor.ownerId ||
          evidence.targetInstance !== f.target.targetInstance ||
          evidence.targetPortabilityId !== f.target.targetPortabilityId
        )
          transferFail();
        const connection = originConnections(env).find(
          (x) =>
            x.ownerId === actor.ownerId && x.connectionId === c.connectionId,
        );
        if (!connection) return transferFail();
        if (
          connection.sourceOwnerId !== f.target.ownerId ||
          connection.sourceInstance !== f.sourceInstance ||
          connection.sourcePortabilityId !== f.sourcePortabilityId
        )
          transferFail();
        const personHistory = this.options.ordinaryPeople
          ? await Promise.all(
              evidence.proofs.map((raw) =>
                historicalPersonConfirmationProof(
                  tx,
                  env,
                  actor.ownerId,
                  connection,
                  raw,
                ),
              ),
            )
          : null;
        if (personHistory) {
          const last = personHistory[1];
          assertActivationState(
            hash([{ row: last.expectedOrigin }]),
            hash(last.actualOrigin),
          );
          assertActivationState(
            hash(last.expectedParty),
            hash(last.actualParty),
          );
          if (hash(personHistory[0].root) !== hash(last.root)) transferFail();
        }
        const proofs = evidence.proofs.map((raw, index) => {
          const old = this.options.ordinaryPeople
            ? null
            : readTransferProof(raw);
          const p = personHistory
            ? personHistory[index].payload
            : checkedTransferProof(
                raw,
                old!.payload.query,
                connection.publicKey,
                new Date(old!.payload.issuedAt),
              ).payload;
          if (
            hash(p.receipt) !== hash(f) ||
            p.query.commandHash !== hash(c) ||
            p.query.restoreRunId !== c.restoreRunId ||
            p.query.targetWriteEpoch !== c.writeEpoch ||
            p.query.targetOwnerId !== actor.ownerId ||
            p.query.targetInstance !== f.target.targetInstance ||
            p.query.targetPortabilityId !== f.target.targetPortabilityId
          )
            transferFail();
          return p;
        });
        if (
          proofs[0].query.challenge === proofs[1].query.challenge ||
          proofs[0].revision !== proofs[1].revision ||
          Date.parse(proofs[1].issuedAt) < Date.parse(proofs[0].issuedAt)
        )
          transferFail();
        if (this.options.forward) {
          const last = proofs[1],
            expected = expectedOriginControl(
              actor.ownerId,
              connection,
              readOriginRevocations(last.revocationsBase64).payload,
            );
          const actual = (
            await tx.query<{ row: unknown }>(
              "SELECT to_jsonb(a) AS row FROM pcl_portability_origin_controls a WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
              [
                actor.ownerId,
                connection.sourceInstance,
                connection.sourcePortabilityId,
              ],
            )
          ).rows;
          assertActivationState(hash([{ row: expected }]), hash(actual));
        }
        const local = (
          await tx.query<{ instance_id: string; portability_id: string }>(
            "SELECT i.instance_id,o.portability_id FROM pcl_portability_instance i CROSS JOIN pcl_portability_owners o WHERE i.id='instance' AND o.owner_id=$1",
            [actor.ownerId],
          )
        ).rows;
        if (
          local.length !== 1 ||
          local[0].instance_id !== f.target.targetInstance ||
          local[0].portability_id !== f.target.targetPortabilityId
        )
          transferFail();
        return { receipt, commandHash: hash(c), datasetId: route.datasetId };
      };
      const current = await load(),
        issued = clock().getTime();
      if (issued < Date.parse(f.frozenAt)) transferFail();
      const payload = (
        this.options.forward
          ? this.options.ordinaryPeople
            ? personForwardTransferConfirmationPayloadSchema
            : forwardTransferConfirmationPayloadSchema
          : this.options.ordinaryPeople
            ? personTransferConfirmationPayloadSchema
            : transferConfirmationPayloadSchema
      ).parse({
        policyVersion: this.options.forward
          ? this.options.ordinaryPeople
            ? "native-person-transfer-forward-confirmation-1"
            : "native-transfer-forward-confirmation-1"
          : this.options.ordinaryPeople
            ? "native-person-transfer-confirmation-1"
            : "native-transfer-confirmation-1",
        query,
        targetCommandHash: current.commandHash,
        activation: current.receipt,
        targetDatasetId: current.datasetId,
        issuedAt: new Date(issued).toISOString(),
        expiresAt: new Date(issued + 30000).toISOString(),
      });
      const originalBase64 = transferEncode({
        payload,
        signature: sign(null, confirmationSigningBytes(payload), key).toString(
          "base64url",
        ),
      }).toString("base64");
      readTransferConfirmation(
        originalBase64,
        !!this.options.ordinaryPeople,
        !!this.options.forward,
      );
      await gate.auth(tx);
      assertActivationState(hash(current), hash(await load()));
      await gate.auth(tx);
      assertActivationState(
        before,
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      await gate.auth(tx);
      assertActivationState(
        before,
        retirementFrameHash(await retirementFrame(tx, actor.ownerId)),
      );
      assertActivationState(
        roots,
        hash([
          originConnections(env),
          ...(this.options.ordinaryPeople
            ? [env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ROOTS]
            : []),
        ]),
      );
      gate.check();
      if (
        clock().getTime() >= Date.parse(payload.expiresAt) ||
        hash(createPublicKey(key).export({ type: "spki", format: "pem" })) !==
          hash(
            createPublicKey(originSigner(env, actor.ownerId)).export({
              type: "spki",
              format: "pem",
            }),
          )
      )
        transferFail();
      return { originalBase64 };
    });
  }
}
