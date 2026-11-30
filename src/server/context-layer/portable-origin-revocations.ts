import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import { hash, lockOwner, requireOperation } from "./common";
import {
  issueOriginRevocationsSchema,
  receiveOriginRevocationsSchema,
  originConnectionSchema,
  originRevocationsEnvelopeSchema,
  originRevocationResultSchema,
  type OriginRevocationsPayload,
  type ReceiveOriginRevocations,
} from "../../shared/portable-origin-revocations";
type Row = Record<string, unknown>;
const fail = (
  code = "portable_origin_control_changed",
  status = 409,
): never => {
  throw new DomainError(
    status,
    "来源撤销凭据或当前账户状态无法核对，请保留原命令。",
    code,
  );
};
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
const encode = (v: unknown) =>
  Buffer.from(JSON.stringify(canonical(v)), "utf8");
export const originRevocationSigningBytes = (
  payload: OriginRevocationsPayload,
) => Buffer.from(`pcl-portable-origin-revocations-1\n${hash(payload)}`, "utf8");
function publicPem(value: string) {
  if (!/^-----BEGIN PUBLIC KEY-----\n/.test(value))
    return fail("portable_origin_configuration", 503);
  const key = createPublicKey(value);
  if (key.asymmetricKeyType !== "ed25519")
    return fail("portable_origin_configuration", 503);
  return key.export({ type: "spki", format: "pem" }).toString();
}
function configured(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
) {
  const raw = env[name];
  if (!raw || Buffer.byteLength(raw, "utf8") > 131072)
    return fail("portable_origin_configuration", 503);
  return JSON.parse(raw);
}
export function originConnections(
  env: Readonly<Record<string, string | undefined>>,
) {
  try {
    const list = z
      .array(originConnectionSchema)
      .max(128)
      .parse(configured(env, "CONTEXT_LAYER_PORTABILITY_ORIGINS"));
    if (
      new Set(list.map((x) => x.connectionId)).size > 16 ||
      new Set(list.map((x) => hash([x.ownerId, x.connectionId]))).size !==
        list.length ||
      new Set(
        list.map((x) =>
          hash([x.ownerId, x.sourceInstance, x.sourcePortabilityId]),
        ),
      ).size !== list.length
    )
      throw Error();
    return list.map((x) => ({ ...x, publicKey: publicPem(x.publicKey) }));
  } catch {
    return fail("portable_origin_configuration", 503);
  }
}
export function originSigner(
  env: Readonly<Record<string, string | undefined>>,
  ownerId: string,
) {
  try {
    const entries = z
      .array(
        z.strictObject({
          ownerId: originConnectionSchema.shape.ownerId,
          keyEnv: z.string().regex(/^PCL_PORTABILITY_SIGNING_KEY_[A-Z0-9_]+$/),
        }),
      )
      .max(128)
      .parse(configured(env, "CONTEXT_LAYER_PORTABILITY_SIGNERS"));
    if (new Set(entries.map((x) => x.ownerId)).size !== entries.length)
      throw Error();
    const entry = entries.find((x) => x.ownerId === ownerId);
    if (!entry || !env[entry.keyEnv] || env[entry.keyEnv]!.length > 4096)
      throw Error();
    const key = createPrivateKey(env[entry.keyEnv]!);
    if (key.asymmetricKeyType !== "ed25519") throw Error();
    return key;
  } catch {
    return fail("portable_origin_configuration", 503);
  }
}
export function readOriginRevocations(originalBase64: string) {
  try {
    const bytes = Buffer.from(originalBase64, "base64");
    if (
      !bytes.length ||
      bytes.length > 262144 ||
      bytes.toString("base64") !== originalBase64 ||
      (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
    )
      throw Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      value: unknown = JSON.parse(text),
      stack: [unknown, number][] = [[value, 0]];
    while (stack.length) {
      const [v, n] = stack.pop()!;
      if (n > 32) throw Error();
      if (v && typeof v === "object")
        for (const c of Object.values(v)) stack.push([c, n + 1]);
    }
    if (encode(value).toString("utf8") !== text) throw Error();
    const parsed = originRevocationsEnvelopeSchema.parse(value);
    if (
      Buffer.from(parsed.signature, "base64url").toString("base64url") !==
      parsed.signature
    )
      throw Error();
    const p = parsed.payload;
    if (
      new Set(p.revokedPackages.map((r) => r.packageId)).size !==
        p.revokedPackages.length ||
      p.revokedPackages.some(
        (r, i) => i > 0 && p.revokedPackages[i - 1].packageId >= r.packageId,
      )
    )
      throw Error();
    return parsed;
  } catch {
    return fail("portable_origin_envelope_invalid", 400);
  }
}
export async function originRevocationDenied(
  tx: Database,
  ownerId: string,
  sourceInstance: string,
  sourcePortabilityId: string,
  packageId: string,
  digest: string,
) {
  const rows = (
    await tx.query<{
      status: string;
      data: { revokedPackages: { packageId: string; digest: string }[] };
    }>(
      "SELECT status,data FROM pcl_portability_origin_controls WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
      [ownerId, sourceInstance, sourcePortabilityId],
    )
  ).rows;
  if (rows.length > 1) return true;
  const row = rows[0];
  if (!row) return false;
  const parsed = z
    .strictObject({
      sourceOwnerId: originConnectionSchema.shape.sourceOwnerId,
      revokedPackages:
        originRevocationsEnvelopeSchema.shape.payload.shape.revokedPackages,
      observedAt: z.iso.datetime({ offset: true }),
    })
    .safeParse(row.data);
  return (
    row.status !== "observed" ||
    !parsed.success ||
    parsed.data.revokedPackages.some(
      (r) => r.packageId === packageId || r.digest === digest,
    )
  );
}
interface Options {
  now?: () => Date;
  env?: Readonly<Record<string, string | undefined>>;
  reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
}
export class PortableOriginRevocationsService {
  constructor(
    private db: Database,
    private options: Options = {},
  ) {}
  private owner(actor: Actor, outer?: AbortSignal) {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      return fail("operation_denied", 403);
    const auth = this.options.reauthorize;
    if (!auth) return fail("portable_origin_session_unavailable", 503);
    const now = () => this.options.now?.() ?? new Date(),
      start = now().getTime();
    let last = start;
    const signal = AbortSignal.any([
      ...(outer ? [outer] : []),
      AbortSignal.timeout(10000),
    ]);
    const check = () => {
      signal.throwIfAborted();
      const n = now().getTime();
      if (!Number.isFinite(n) || n < last || n >= start + 10000) return fail();
      last = n;
    };
    check();
    return { auth, check, now, start };
  }
  private async rows(tx: Database, table: string, owner: string) {
    return (
      await tx.query<{ row: Row }>(
        `SELECT to_jsonb(origin_row) AS row FROM (SELECT * FROM ${table} WHERE owner_id=$1 ORDER BY 1 LIMIT 1025) origin_row`,
        [owner],
      )
    ).rows
      .map((r) => r.row)
      .sort((a, b) => hash(a).localeCompare(hash(b)));
  }
  private async sourceState(tx: Database, owner: string) {
    const receipts = await this.rows(tx, "pcl_export_receipts", owner);
    if (receipts.length > 1024) fail("portable_origin_capacity", 413);
    return {
      receipts,
      heads: await this.rows(tx, "pcl_portability_seal_heads", owner),
      owners: await this.rows(tx, "pcl_portability_owners", owner),
      instance: (
        await tx.query<{ row: Row }>(
          "SELECT to_jsonb(i) AS row FROM pcl_portability_instance i WHERE id='instance'",
        )
      ).rows.map((r) => r.row),
    };
  }
  private async state(tx: Database, owner: string) {
    const tables = [
        "pcl_portability_origin_controls",
        "pcl_portability_origin_commands",
        "pcl_restore_runs",
        "pcl_datasets",
        "pcl_owner_routes",
        "pcl_portability_owners",
        "pcl_export_receipts",
        "pcl_portability_seal_heads",
      ],
      state: Record<string, Row[]> = {};
    for (const table of tables) {
      state[table] = await this.rows(tx, table, owner);
      if (
        state[table].length >
        (["pcl_export_receipts"].includes(table) ? 1024 : 128)
      )
        fail("portable_origin_capacity", 413);
    }
    return state;
  }
  async issue(actor: Actor, value: unknown, outer?: AbortSignal) {
    const request = issueOriginRevocationsSchema.parse(value),
      g = this.owner(actor, outer),
      key = originSigner(this.options.env ?? process.env, actor.ownerId);
    await g.auth(this.db, actor);
    g.check();
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.writeEpoch,
      );
      await g.auth(tx, actor);
      g.check();
      await tx.query(
        "INSERT INTO pcl_portability_seal_heads(owner_id,revision) VALUES($1,1) ON CONFLICT DO NOTHING",
        [actor.ownerId],
      );
      const before = await this.sourceState(tx, actor.ownerId);
      if (
        before.instance.length !== 1 ||
        before.owners.length !== 1 ||
        before.heads.length !== 1
      )
        fail();
      const issuedAt = g.now();
      const payload: OriginRevocationsPayload = {
        policyVersion: "portable-origin-revocations-1",
        sourceInstance: String(before.instance[0].instance_id),
        sourcePortabilityId: String(before.owners[0].portability_id),
        sourceOwnerId: actor.ownerId,
        revision: Number(before.heads[0].revision),
        issuedAt: issuedAt.toISOString(),
        expiresAt: new Date(issuedAt.getTime() + 30000).toISOString(),
        revokedPackages:
          originRevocationsEnvelopeSchema.shape.payload.shape.revokedPackages
            .parse(before.heads[0].revoked_packages)
            .sort((a, b) =>
              a.packageId < b.packageId
                ? -1
                : a.packageId > b.packageId
                  ? 1
                  : 0,
            ),
      };
      const envelope = originRevocationsEnvelopeSchema.parse({
          payload,
          signature: sign(
            null,
            originRevocationSigningBytes(payload),
            key,
          ).toString("base64url"),
        }),
        raw = encode(envelope);
      if (raw.length > 262144) fail("portable_origin_capacity", 413);
      readOriginRevocations(raw.toString("base64"));
      await g.auth(tx, actor);
      g.check();
      if (
        hash(
          createPublicKey(
            originSigner(this.options.env ?? process.env, actor.ownerId),
          )
            .export({ type: "spki", format: "pem" })
            .toString(),
        ) !==
        hash(
          createPublicKey(key)
            .export({ type: "spki", format: "pem" })
            .toString(),
        )
      )
        fail("portable_origin_configuration", 503);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.writeEpoch,
        route.datasetId,
      );
      g.check();
      if (hash(before) !== hash(await this.sourceState(tx, actor.ownerId)))
        fail();
      g.check();
      return {
        purpose: "portable_origin_revocations_only",
        permission: "none",
        canApply: false,
        currentTrust: "pending",
        activationAvailable: false,
        originalBase64: raw.toString("base64"),
      };
    });
  }
  private boundary(
    actor: Actor,
    command: ReceiveOriginRevocations,
    datasetId: string,
  ) {
    return {
      policyVersion: "portable-origin-revocation-receipt-1",
      purpose: "portable_origin_revocations_only",
      permission: "none",
      canApply: false,
      currentTrust: "pending",
      activationAvailable: false,
      ownerId: actor.ownerId,
      datasetId,
      writeEpoch: command.writeEpoch,
      commandHash: hash(command),
    };
  }
  async history(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = receiveOriginRevocationsSchema.parse(value),
      g = this.owner(actor, outer);
    await g.auth(this.db, actor);
    g.check();
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
      );
      const before = await this.state(tx, actor.ownerId),
        key = hash({
          policy: "portable-origin-command-1",
          key: c.idempotencyKey,
        }),
        row = before.pcl_portability_origin_commands.find(
          (r) => r.command_key === key,
        );
      if (row && row.command_hash !== hash(c))
        fail("portable_origin_command_conflict");
      const receipt = originRevocationResultSchema.parse(
        row
          ? { ...(row.receipt as Row), status: "history_found" }
          : {
              ...this.boundary(actor, c, route.datasetId),
              status: "history_not_found",
              requestStillMayBeInFlight: true,
            },
      );
      if (
        receipt.ownerId !== actor.ownerId ||
        receipt.datasetId !== route.datasetId ||
        receipt.writeEpoch !== c.writeEpoch ||
        receipt.commandHash !== hash(c)
      )
        fail();
      await g.auth(tx, actor);
      g.check();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      g.check();
      if (hash(before) !== hash(await this.state(tx, actor.ownerId))) fail();
      g.check();
      return receipt;
    });
  }
  async receive(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = receiveOriginRevocationsSchema.parse(value),
      g = this.owner(actor, outer);
    await g.auth(this.db, actor);
    g.check();
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
      );
      await g.auth(tx, actor);
      g.check();
      const before = await this.state(tx, actor.ownerId),
        commandKey = hash({
          policy: "portable-origin-command-1",
          key: c.idempotencyKey,
        }),
        priorCommand = before.pcl_portability_origin_commands.find(
          (r) => r.command_key === commandKey,
        );
      if (priorCommand) {
        if (priorCommand.command_hash !== hash(c))
          fail("portable_origin_command_conflict");
        const r = originRevocationResultSchema.parse({
          ...(priorCommand.receipt as Row),
          status: "history_found",
        });
        if (
          r.ownerId !== actor.ownerId ||
          r.datasetId !== route.datasetId ||
          r.writeEpoch !== c.writeEpoch ||
          r.commandHash !== hash(c)
        )
          fail();
        await g.auth(tx, actor);
        g.check();
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          c.writeEpoch,
          route.datasetId,
        );
        if (hash(before) !== hash(await this.state(tx, actor.ownerId))) fail();
        g.check();
        return r;
      }
      if (before.pcl_portability_origin_commands.length >= 128)
        fail("portable_origin_capacity", 413);
      const connection = originConnections(
        this.options.env ?? process.env,
      ).find(
        (x) => x.connectionId === c.connectionId && x.ownerId === actor.ownerId,
      );
      if (!connection) return fail("portable_origin_configuration", 503);
      const proof = readOriginRevocations(c.originalBase64),
        p = proof.payload,
        now = g.now().getTime(),
        issued = Date.parse(p.issuedAt),
        expires = Date.parse(p.expiresAt);
      if (
        p.sourceOwnerId !== connection.sourceOwnerId ||
        p.sourceInstance !== connection.sourceInstance ||
        p.sourcePortabilityId !== connection.sourcePortabilityId ||
        issued > now ||
        expires <= now ||
        expires <= issued ||
        expires - issued > 30000 ||
        !verify(
          null,
          originRevocationSigningBytes(p),
          createPublicKey(connection.publicKey),
          Buffer.from(proof.signature, "base64url"),
        )
      )
        fail("portable_origin_signature_invalid", 400);
      const old = before.pcl_portability_origin_controls.find(
          (r) =>
            r.source_instance === p.sourceInstance &&
            r.source_portability_id === p.sourcePortabilityId,
        ),
        anchor = hash({
          policy: "portable-origin-anchor-1",
          sourceInstance: p.sourceInstance,
          sourcePortabilityId: p.sourcePortabilityId,
          sourceOwnerId: p.sourceOwnerId,
          publicKey: connection.publicKey,
        }),
        content = hash({
          sourceInstance: p.sourceInstance,
          sourcePortabilityId: p.sourcePortabilityId,
          sourceOwnerId: p.sourceOwnerId,
          revokedPackages: p.revokedPackages,
        });
      if (!old && before.pcl_portability_origin_controls.length >= 128)
        fail("portable_origin_capacity", 413);
      if (
        old &&
        (Number(old.revision) > p.revision ||
          Date.parse(String((old.data as Row)?.observedAt)) > issued)
      )
        fail("portable_origin_stale");
      const quarantined =
        old?.status === "quarantined" ||
        (!!old &&
          (old.anchor_hash !== anchor ||
            (Number(old.revision) === p.revision &&
              old.content_hash !== content)));
      const previous =
          (
            old?.data as
              | { revokedPackages?: { packageId: string; digest: string }[] }
              | undefined
          )?.revokedPackages ?? [],
        revoked = new Map(previous.map((r) => [r.packageId, r]));
      for (const r of p.revokedPackages) {
        const prior = revoked.get(r.packageId);
        if (prior && prior.digest !== r.digest)
          fail("portable_origin_package_conflict");
        revoked.set(r.packageId, r);
      }
      if (revoked.size > 1024) fail("portable_origin_capacity", 413);
      const data = {
          sourceOwnerId: p.sourceOwnerId,
          revokedPackages: [...revoked.values()].sort((a, b) =>
            a.packageId < b.packageId ? -1 : a.packageId > b.packageId ? 1 : 0,
          ),
          observedAt: p.issuedAt,
        },
        newControl = (
          await tx.query<{ row: Row }>(
            "INSERT INTO pcl_portability_origin_controls(owner_id,source_instance,source_portability_id,anchor_hash,revision,content_hash,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT(owner_id,source_instance,source_portability_id) DO UPDATE SET revision=EXCLUDED.revision,content_hash=EXCLUDED.content_hash,status=EXCLUDED.status,data=EXCLUDED.data RETURNING to_jsonb(pcl_portability_origin_controls) AS row",
            [
              actor.ownerId,
              p.sourceInstance,
              p.sourcePortabilityId,
              old?.anchor_hash ?? anchor,
              p.revision,
              content,
              quarantined ? "quarantined" : "observed",
              JSON.stringify(data),
            ],
          )
        ).rows[0]?.row;
      if (!newControl) fail();
      const expected = structuredClone(before);
      expected.pcl_portability_origin_controls =
        expected.pcl_portability_origin_controls.filter(
          (r) =>
            r.source_instance !== p.sourceInstance ||
            r.source_portability_id !== p.sourcePortabilityId,
        );
      expected.pcl_portability_origin_controls.push(newControl);
      let rejected = 0;
      for (const run of before.pcl_restore_runs) {
        if (
          !["verified_isolated", "lifecycle_pending"].includes(
            String(run.status),
          ) ||
          run.source_instance !== p.sourceInstance ||
          run.source_portability_id !== p.sourcePortabilityId ||
          !(
            quarantined ||
            data.revokedPackages.some(
              (r) =>
                r.packageId === run.source_package_id ||
                r.digest === run.digest,
            )
          )
        )
          continue;
        if (run.dataset_id === route.datasetId || run.dataset_id === "default")
          fail();
        await tx.query("DELETE FROM pcl_datasets WHERE owner_id=$1 AND id=$2", [
          actor.ownerId,
          run.dataset_id,
        ]);
        await tx.query(
          "UPDATE pcl_restore_runs SET status='rejected' WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, run.id],
        );
        expected.pcl_datasets = expected.pcl_datasets.filter(
          (d) => d.id !== run.dataset_id,
        );
        expected.pcl_restore_runs = expected.pcl_restore_runs.map((r) =>
          r.id === run.id ? { ...r, status: "rejected" } : r,
        );
        rejected++;
      }
      const receipt = originRevocationResultSchema.parse({
          ...this.boundary(actor, c, route.datasetId),
          status: quarantined ? "quarantined" : "received",
          requestStillMayBeInFlight: false,
          sourceInstance: p.sourceInstance,
          sourcePortabilityId: p.sourcePortabilityId,
          rejectedRestorations: rejected,
        }),
        newCommand = (
          await tx.query<{ row: Row }>(
            "INSERT INTO pcl_portability_origin_commands(owner_id,command_key,command_hash,receipt) VALUES($1,$2,$3,$4::jsonb) RETURNING to_jsonb(pcl_portability_origin_commands) AS row",
            [actor.ownerId, commandKey, hash(c), JSON.stringify(receipt)],
          )
        ).rows[0]?.row;
      if (!newCommand) fail();
      expected.pcl_portability_origin_commands.push(newCommand);
      await g.auth(tx, actor);
      g.check();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      g.check();
      const currentConnection = originConnections(
        this.options.env ?? process.env,
      ).find(
        (x) => x.connectionId === c.connectionId && x.ownerId === actor.ownerId,
      );
      if (hash(currentConnection ?? null) !== hash(connection))
        fail("portable_origin_configuration", 503);
      const final = await this.state(tx, actor.ownerId);
      const digestState = (state: Record<string, Row[]>) =>
        hash(
          Object.fromEntries(
            Object.entries(state).map(([k, rows]) => [
              k,
              rows.map((r) => hash(r)).sort(),
            ]),
          ),
        );
      if (
        digestState(expected) !== digestState(final) ||
        g.now().getTime() >= expires
      )
        fail();
      g.check();
      return receipt;
    });
  }
}
