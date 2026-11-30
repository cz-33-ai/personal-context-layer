import { personVersionConfiguration } from "./portable-person-versions";
import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import { lockOwner, hash } from "./common";
import {
  activationAuthorization,
  activationState,
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import { PortabilityService } from "./portability";
import { MemoryService } from "./memory";
import {
  materialKeys,
  materialRoles,
  materialAmendmentMode,
  collectMaterialBindings,
} from "./portable-material-bindings";
import { materialBindingSetSchema } from "../../shared/portable-material-bindings";
import { PortableOriginSealsService } from "./portable-origin-seals";
import { originConnections, originSigner } from "./portable-origin-revocations";
import {
  directoryCommandSchema,
  directoryStatusSchema,
  directoryQuerySchema,
  directoryPayloadSchema,
  directoryEnvelopeSchema,
  directoryPartySchema,
  directoryStoredSchema,
  type DirectoryQuery,
  type DirectoryPayload,
  type DirectoryParty,
} from "../../shared/portable-party-directory";

type Env = Readonly<Record<string, string | undefined>>;
const id = directoryCommandSchema.shape.connectionId;
const time = z.iso.datetime({ offset: true });
const rev = z.number().int().min(1).max(2147483646);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const fail = (code = "party_directory_changed", status = 409): never => {
  throw new DomainError(
    status,
    "账户与人物角色关联无法完整核对，请保留原命令。",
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
export const directorySigningBytes = (p: DirectoryPayload) =>
  Buffer.from(`pcl-portable-party-directory-1\n${hash(p)}`, "utf8");
function publicKey(value: string) {
  if (!value.startsWith("-----BEGIN PUBLIC KEY-----\n"))
    return fail("party_directory_configuration", 503);
  const k = createPublicKey(value);
  if (k.asymmetricKeyType !== "ed25519")
    return fail("party_directory_configuration", 503);
  return k.export({ type: "spki", format: "pem" }).toString();
}
function config(env: Env, name: string) {
  const raw = env[name];
  if (!raw || Buffer.byteLength(raw) > 262144)
    return fail("party_directory_configuration", 503);
  return JSON.parse(raw) as unknown;
}
const sourceEntry = z.strictObject({
  authorityId: id,
  sourceOwnerId: id,
  targetOwnerId: id,
  sourceInstance: z.uuid(),
  sourcePortabilityId: z.uuid(),
  sourceDatasetId: id,
  accountSubjectId: id,
  revision: rev,
  status: z.enum(["active", "revoked"]),
  validFrom: time,
  expiresAt: time,
  keyEnv: z.string().regex(/^PCL_PARTY_DIRECTORY_KEY_[A-Z0-9_]+$/),
  parties: z
    .array(directoryPartySchema.omit({ recordHash: true }))
    .min(1)
    .max(128),
});
const targetEntry = z.strictObject({
  ownerId: id,
  connectionId: id,
  authorityId: id,
  accountSubjectId: id,
  sourceOwnerId: id,
  sourceInstance: z.uuid(),
  sourcePortabilityId: z.uuid(),
  publicKey: z.string().max(2048),
  url: z.string().max(2048),
  tokenEnv: z.string().regex(/^PCL_PARTY_DIRECTORY_TOKEN_[A-Z0-9_]+$/),
});
export function sourceConfiguration(env: Env, query: DirectoryQuery) {
  try {
    const list = z
      .array(sourceEntry)
      .max(16)
      .parse(config(env, "CONTEXT_LAYER_PORTABILITY_PARTY_DIRECTORIES"));
    if (
      new Set(
        list.map((c) =>
          hash([
            c.sourceOwnerId,
            c.targetOwnerId,
            c.sourceInstance,
            c.sourcePortabilityId,
          ]),
        ),
      ).size !== list.length
    )
      throw Error();
    for (const c of list) {
      validateParties(c.parties);
      if (Date.parse(c.expiresAt) <= Date.parse(c.validFrom)) throw Error();
    }
    const c = list.find(
      (x) =>
        x.sourceOwnerId === query.sourceOwnerId &&
        x.targetOwnerId === query.targetOwnerId &&
        x.authorityId === query.authorityId &&
        x.sourceInstance === query.sourceInstance &&
        x.sourcePortabilityId === query.sourcePortabilityId,
    );
    if (!c) throw Error();
    const raw = env[c.keyEnv];
    if (!raw || !raw.startsWith("-----BEGIN PRIVATE KEY-----\n")) throw Error();
    const key = createPrivateKey(raw);
    if (key.asymmetricKeyType !== "ed25519") throw Error();
    if (
      publicKey(
        createPublicKey(key).export({ type: "spki", format: "pem" }).toString(),
      ) ===
      publicKey(
        createPublicKey(originSigner(env, c.sourceOwnerId))
          .export({ type: "spki", format: "pem" })
          .toString(),
      )
    )
      throw Error();
    return { entry: c, key, fingerprint: hash({ c, raw }) };
  } catch {
    return fail("party_directory_configuration", 503);
  }
}
function targetConfiguration(env: Env, ownerId: string, connectionId: string) {
  try {
    const list = z
      .array(targetEntry)
      .max(128)
      .parse(config(env, "CONTEXT_LAYER_PORTABILITY_PARTY_AUTHORITIES"));
    if (
      new Set(list.map((c) => hash([c.ownerId, c.connectionId]))).size !==
        list.length ||
      new Set(list.map((c) => c.connectionId)).size > 16 ||
      new Set(
        list.map((c) =>
          hash([c.ownerId, c.sourceInstance, c.sourcePortabilityId]),
        ),
      ).size !== list.length
    )
      throw Error();
    for (const c of list) {
      publicKey(c.publicKey);
      const u = new URL(c.url);
      if (
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        u.pathname !== "/api/portability/origin-party-directory"
      )
        throw Error();
      if (!/^[A-Za-z0-9_-]{32,1024}$/.test(env[c.tokenEnv] ?? ""))
        throw Error();
    }
    const c = list.find(
      (x) => x.ownerId === ownerId && x.connectionId === connectionId,
    );
    const origin = originConnections(env).find(
      (x) => x.ownerId === ownerId && x.connectionId === connectionId,
    );
    if (
      !c ||
      !origin ||
      c.sourceOwnerId !== origin.sourceOwnerId ||
      c.sourceInstance !== origin.sourceInstance ||
      c.sourcePortabilityId !== origin.sourcePortabilityId ||
      publicKey(c.publicKey) === publicKey(origin.publicKey)
    )
      throw Error();
    return {
      ...c,
      publicKey: publicKey(c.publicKey),
      token: env[c.tokenEnv]!,
      originHash: hash(origin),
      ...(materialKeys(env, ownerId, connectionId) !== null
        ? {
            materialConfigurationHash: hash(
              materialKeys(env, ownerId, connectionId),
            ),
          }
        : {}),
      ...(materialRoles(env, ownerId, connectionId) !== null
        ? {
            materialRoleConfigurationHash: hash(
              materialRoles(env, ownerId, connectionId),
            ),
          }
        : {}),
      ...(materialAmendmentMode(env)
        ? { materialAmendmentPolicy: "two-roles-v1" }
        : {}),
      ...(personVersionConfiguration(
        env,
        ownerId,
        connectionId,
        c.sourceOwnerId,
      ) !== null
        ? {
            personVersionConfigurationHash: hash(
              personVersionConfiguration(
                env,
                ownerId,
                connectionId,
                c.sourceOwnerId,
              ),
            ),
          }
        : {}),
      sourceConfigurationHash: hash({
        sources: env.CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES,
        tokens: Object.fromEntries(
          Object.entries(env)
            .filter(([name]) => name.startsWith("PCL_PORTABILITY_SEAL_TOKEN_"))
            .sort(([a], [b]) => a.localeCompare(b)),
        ),
      }),
    };
  } catch {
    return fail("party_directory_configuration", 503);
  }
}
export function validateParties(
  parties: Array<Omit<DirectoryParty, "recordHash">>,
) {
  const principals = new Map<string, string>(),
    keys = new Map<string, string>(),
    memberPrincipals = new Map<string, string>(),
    members = new Set<string>();
  for (const p of parties) {
    if (publicKey(p.publicKey) !== p.publicKey)
      fail("party_directory_party", 400);
    const member = hash([p.scope, p.member]);
    const principal = hash([p.issuerId, p.principalId]),
      key = hash([p.issuerId, p.keyId]);
    const memberIssuer = hash([member, p.issuerId]);
    if (
      (principals.has(principal) && principals.get(principal) !== member) ||
      (memberPrincipals.has(memberIssuer) &&
        memberPrincipals.get(memberIssuer) !== principal) ||
      (keys.has(key) &&
        keys.get(key) !== hash([principal, member, p.publicKey])) ||
      members.has(hash([member, p.issuerId, p.principalId, p.keyId]))
    )
      fail("party_directory_party", 400);
    principals.set(principal, member);
    memberPrincipals.set(memberIssuer, principal);
    keys.set(key, hash([principal, member, p.publicKey]));
    members.add(hash([member, p.issuerId, p.principalId, p.keyId]));
  }
}
export function readPartyDirectory(raw: string) {
  try {
    const b = Buffer.from(raw, "base64");
    if (!b.length || b.length > 262144 || b.toString("base64") !== raw)
      throw Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(b),
      value: unknown = JSON.parse(text),
      stack: [unknown, number][] = [[value, 0]];
    while (stack.length) {
      const [v, depth] = stack.pop()!;
      if (depth > 32) throw Error();
      if (v && typeof v === "object")
        for (const child of Object.values(v)) stack.push([child, depth + 1]);
    }
    if (encode(value).toString("utf8") !== text) throw Error();
    const p = directoryEnvelopeSchema.parse(value);
    if (
      Buffer.from(p.signature, "base64url").toString("base64url") !==
      p.signature
    )
      throw Error();
    validateParties(p.payload.parties);
    return p;
  } catch {
    return fail("party_directory_invalid", 400);
  }
}
/** SQL JSON preserves microseconds. Only relocation metadata is omitted. No names leave this helper. */
export async function directoryMembers(
  tx: Database,
  ownerId: string,
  datasetId: string,
) {
  const rows = (
    await tx.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(o)-'owner_id'-'dataset_id' AS row FROM pcl_objects o WHERE owner_id=$1 AND dataset_id=$2 AND NOT superseded AND payload->>'kind'='entity' AND payload->>'entityType'='person' ORDER BY id LIMIT 129",
      [ownerId, datasetId],
    )
  ).rows;
  if (!rows.length || rows.length > 128)
    fail("party_directory_members", rows.length > 128 ? 413 : 409);
  return rows.map(({ row }) => {
    if (Array.isArray(row.source_evidence) && !row.source_evidence.length)
      delete row.source_evidence;
    return {
      scope: String(row.scope),
      member: { objectId: String(row.id), revision: Number(row.revision) },
      recordHash: hash(row),
    };
  });
}
export function checkMembers(
  parties: DirectoryParty[],
  members: Awaited<ReturnType<typeof directoryMembers>>,
) {
  const actual = new Set(members.map((m) => hash(m))),
    described = new Set(
      parties.map((p) =>
        hash({ scope: p.scope, member: p.member, recordHash: p.recordHash }),
      ),
    );
  if (
    actual.size !== described.size ||
    [...actual].some((m) => !described.has(m))
  )
    fail("party_directory_members");
}
/** Freeze every unrelated row across the deliberate control/command writes as well. */
async function partyFrame(
  tx: Database,
  ownerId: string,
  key: string,
  sourceInstance: string,
  sourcePortabilityId: string,
) {
  const names = (
    await tx.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='owner_id' ORDER BY table_name",
    )
  ).rows;
  const state: Record<string, unknown> = {};
  let bytes = 0;
  for (const { table_name: table } of names) {
    if (!/^[a-z][a-z0-9_]*$/.test(table)) fail();
    const rows = (
      await tx.query<{ row: Record<string, unknown> }>(
        `SELECT to_jsonb(t) AS row FROM ${table} t WHERE owner_id=$1 LIMIT 4097`,
        [ownerId],
      )
    ).rows.map((r) => r.row);
    bytes += Buffer.byteLength(JSON.stringify(rows));
    if (rows.length > 4096 || bytes > 8388608)
      fail("party_directory_capacity", 413);
    state[table] = rows
      .filter(
        (r) =>
          !(
            table === "pcl_portability_party_commands" && r.command_key === key
          ) &&
          !(
            table === "pcl_portability_material_bindings" &&
            r.command_key === key
          ) &&
          !(
            table === "pcl_portability_party_controls" &&
            r.source_instance === sourceInstance &&
            r.source_portability_id === sourcePortabilityId
          ),
      )
      .map((r) => hash(r))
      .sort();
  }
  for (const [table, sql] of [
    ["users", "SELECT to_jsonb(t) AS row FROM users t WHERE id=$1 LIMIT 4097"],
    [
      "sessions",
      "SELECT to_jsonb(t) AS row FROM sessions t WHERE user_id=$1 LIMIT 4097",
    ],
    [
      "tokens",
      "SELECT to_jsonb(t) AS row FROM oauth_tokens t JOIN oauth_grants g ON t.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
    ],
    [
      "codes",
      "SELECT to_jsonb(t) AS row FROM oauth_codes t JOIN oauth_grants g ON t.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
    ],
  ]) {
    const rows = (await tx.query<{ row: unknown }>(sql, [ownerId])).rows.map(
      (r) => r.row,
    );
    bytes += Buffer.byteLength(JSON.stringify(rows));
    if (rows.length > 4096 || bytes > 8388608)
      fail("party_directory_capacity", 413);
    state[table] = rows.map((r) => hash(r)).sort();
  }
  return hash(state);
}
export const partyControlSchema = z.strictObject({
  policyVersion: z.literal("portable-party-control-1"),
  authorityId: id,
  accountSubjectId: id,
  root: digest,
  revision: rev,
  contentHash: digest,
  status: z.enum(["observed", "revoked", "quarantined"]),
  checkedAt: time,
});
const reservedSchema = z.strictObject({
  policyVersion: z.literal("portable-party-reserved-1"),
  ownerId: id,
  datasetId: id,
  command: directoryCommandSchema,
  commandHash: digest,
  startedAt: time,
});
const semantic = (p: DirectoryPayload) =>
  hash({
    authorityId: p.query.authorityId,
    accountSubjectId: p.accountSubjectId,
    sourceOwnerId: p.query.sourceOwnerId,
    sourceDatasetId: p.sourceDatasetId,
    parties: p.parties,
    status: p.status,
  });
interface Options extends ActivationAuthorizationOptions {
  env?: Env;
  fetch?: typeof fetch;
}
export class PortablePartyDirectoryService {
  constructor(
    private db: Database,
    private options: Options = {},
  ) {}
  private env() {
    return this.options.env ?? process.env;
  }
  private now() {
    return this.options.now?.() ?? new Date();
  }
  private key(c: unknown) {
    return hash({ policy: "portable-party-command-1", command: c });
  }
  private seals(db: Database, auth: (tx: Database, a: Actor) => Promise<void>) {
    return new PortableOriginSealsService(db, {
      ...this.options,
      reauthorize: auth,
    });
  }
  async issue(actor: Actor, value: unknown, signal?: AbortSignal) {
    const q = directoryQuerySchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    if (actor.ownerId !== q.sourceOwnerId) fail("party_directory_query", 400);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId),
        c = sourceConfiguration(this.env(), q),
        s = await new PortabilityService(tx, {
          now: () => this.now(),
        }).sourceSealPackage(actor, q.packageId, q.digest);
      const head = (
        await tx.query<{ revision: number }>(
          "SELECT revision FROM pcl_portability_seal_heads WHERE owner_id=$1",
          [actor.ownerId],
        )
      ).rows[0];
      if (
        !head ||
        c.entry.sourceDatasetId !== s.sourceDatasetId ||
        s.sourceInstance !== q.sourceInstance ||
        s.sourcePortabilityId !== q.sourcePortabilityId
      )
        fail("party_directory_query", 400);
      const members = await directoryMembers(
        tx,
        actor.ownerId,
        s.sourceDatasetId,
      );
      const current = await new MemoryService(tx, {
        now: () => this.now(),
      }).listMemory(actor);
      if (
        members.some(
          (m) =>
            !current.some(
              (r) =>
                r.id === m.member.objectId &&
                r.revision === m.member.revision &&
                r.scope === m.scope &&
                !r.superseded &&
                r.dependenciesValid,
            ),
        )
      )
        fail("party_directory_members");
      const parties = c.entry.parties
        .map((p) => {
          const m = members.find(
            (x) => x.scope === p.scope && hash(x.member) === hash(p.member),
          );
          if (!m) return fail("party_directory_members");
          return { ...p, recordHash: m.recordHash };
        })
        .sort((a, b) => hash(a).localeCompare(hash(b)));
      checkMembers(parties, members);
      const at = this.now().getTime();
      if (
        at < Date.parse(c.entry.validFrom) ||
        at >= Date.parse(c.entry.expiresAt)
      )
        fail("party_directory_expired");
      const p = directoryPayloadSchema.parse({
        policyVersion: "portable-party-directory-1",
        query: q,
        accountSubjectId: c.entry.accountSubjectId,
        sourceDatasetId: s.sourceDatasetId,
        sourceWriteEpoch: s.sourceWriteEpoch,
        contentBasis: s.contentBasis,
        sourceRevision: Number(head.revision),
        revision: c.entry.revision,
        status: c.entry.status,
        parties,
        issuedAt: new Date(at).toISOString(),
        expiresAt: new Date(
          Math.min(
            at + 30000,
            Date.parse(c.entry.expiresAt),
            Date.parse(s.receiptExpiresAt),
          ),
        ).toISOString(),
      });
      const raw = encode({
        payload: p,
        signature: sign(null, directorySigningBytes(p), c.key).toString(
          "base64url",
        ),
      });
      if (raw.length > 262144) fail("party_directory_capacity", 413);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        s.sourceWriteEpoch,
        s.sourceDatasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      if (sourceConfiguration(this.env(), q).fingerprint !== c.fingerprint)
        fail("party_directory_configuration", 503);
      gate.check();
      if (this.now().getTime() >= Date.parse(p.expiresAt)) fail();
      return { originalBase64: raw.toString("base64") };
    });
  }
  private checked(
    raw: string,
    q: DirectoryQuery,
    c: ReturnType<typeof targetConfiguration>,
    at: number,
  ) {
    const proof = readPartyDirectory(raw),
      p = proof.payload;
    if (
      hash(p.query) !== hash(q) ||
      p.accountSubjectId !== c.accountSubjectId ||
      Date.parse(p.issuedAt) > at ||
      Date.parse(p.expiresAt) <= at ||
      Date.parse(p.expiresAt) <= Date.parse(p.issuedAt) ||
      Date.parse(p.expiresAt) - Date.parse(p.issuedAt) > 30000 ||
      !verify(
        null,
        directorySigningBytes(p),
        createPublicKey(c.publicKey),
        Buffer.from(proof.signature, "base64url"),
      )
    )
      fail("party_directory_signature", 400);
    return proof;
  }
  private async remote(
    c: ReturnType<typeof targetConfiguration>,
    q: DirectoryQuery,
    signal: AbortSignal,
  ) {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
      abort: (() => void) | undefined;
    const operation = async () => {
      const r = await (this.options.fetch ?? fetch)(c.url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Origin: new URL(c.url).origin,
          Authorization: `Bearer ${c.token}`,
        },
        body: JSON.stringify(q),
        signal,
      });
      if (r.status !== 200 || r.redirected || !r.body)
        return fail("party_directory_unavailable", 503);
      reader = r.body.getReader();
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        while (true) {
          signal.throwIfAborted();
          const v = await reader.read();
          if (v.done) break;
          size += v.value.length;
          if (size > 393216) fail("party_directory_capacity", 413);
          chunks.push(v.value);
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      return z
        .strictObject({ originalBase64: z.string().min(4).max(349528) })
        .parse(
          JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
              Buffer.concat(chunks),
            ),
          ),
        ).originalBase64;
    };
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          abort = () => {
            void reader?.cancel().catch(() => {});
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          };
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        }),
      ]);
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  }
  private async rows(tx: Database, owner: string) {
    const rows = (
      await tx.query<{
        owner_id: string;
        command_key: string;
        input_hash: string;
        restore_run_id: string;
        data: unknown;
      }>(
        "SELECT * FROM pcl_portability_party_commands WHERE owner_id=$1 ORDER BY command_key LIMIT 129",
        [owner],
      )
    ).rows;
    if (rows.length > 128) fail("party_directory_capacity", 413);
    for (const row of rows) {
      const d = z
        .union([reservedSchema, directoryStoredSchema])
        .parse(row.data);
      if (
        row.owner_id !== owner ||
        d.ownerId !== owner ||
        row.command_key !== this.key(d.command) ||
        row.input_hash !== hash(d.command) ||
        row.restore_run_id !== d.command.restoreRunId ||
        d.commandHash !== row.input_hash
      )
        fail();
    }
    return rows;
  }
  private async control(
    tx: Database,
    owner: string,
    c: Pick<
      ReturnType<typeof targetConfiguration>,
      "sourceInstance" | "sourcePortabilityId"
    >,
  ) {
    const rows = (
      await tx.query<{ data: unknown }>(
        "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
        [owner, c.sourceInstance, c.sourcePortabilityId],
      )
    ).rows;
    return rows[0] ? partyControlSchema.parse(rows[0].data) : undefined;
  }
  private historyResult(
    actor: Actor,
    c: z.infer<typeof directoryCommandSchema>,
    row?: Awaited<ReturnType<PortablePartyDirectoryService["rows"]>>[number],
  ) {
    if (row) {
      if (
        row.input_hash !== hash(c) ||
        row.restore_run_id !== c.restoreRunId ||
        row.owner_id !== actor.ownerId ||
        row.command_key !== this.key(c)
      )
        fail("party_directory_command_conflict");
      const data = z
        .union([reservedSchema, directoryStoredSchema])
        .parse(row.data);
      if (
        data.ownerId !== actor.ownerId ||
        data.commandHash !== hash(c) ||
        hash(data.command) !== hash(c)
      )
        fail();
    }
    return {
      purpose: "history_locator_only",
      permission: "none",
      canApply: false,
      activationAvailable: false,
      currentTrust: "pending",
      ownerId: actor.ownerId,
      commandHash: hash(c),
      restoreRunId: c.restoreRunId,
      status: !row
        ? "history_not_found"
        : (row.data as { policyVersion: string }).policyVersion ===
            "portable-party-reserved-1"
          ? "history_reserved"
          : "history_found",
      requestStillMayBeInFlight:
        !row ||
        (row.data as { policyVersion: string }).policyVersion ===
          "portable-party-reserved-1",
    };
  }
  async history(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = directoryCommandSchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId),
        r = this.historyResult(
          actor,
          c,
          (await this.rows(tx, actor.ownerId)).find(
            (x) => x.command_key === this.key(c),
          ),
        );
      await gate.auth(tx);
      await lockOwner(tx, actor.ownerId);
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      return r;
    });
  }
  async register(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = directoryCommandSchema.parse(value),
      gate = activationAuthorization(actor, this.options, outer),
      signal = AbortSignal.any([
        ...(outer ? [outer] : []),
        AbortSignal.timeout(10000),
      ]),
      key = this.key(c);
    await gate.auth(this.db);
    const initial = await this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          c.writeEpoch,
        ),
        rows = await this.rows(tx, actor.ownerId),
        prior = rows.find((r) => r.command_key === key);
      if (prior) {
        const before = await activationState(tx, actor.ownerId),
          history = this.historyResult(actor, c, prior);
        await gate.auth(tx);
        await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          c.writeEpoch,
          route.datasetId,
        );
        assertActivationState(before, await activationState(tx, actor.ownerId));
        gate.check();
        return { history };
      }
      if (rows.length >= 128) fail("party_directory_capacity", 413);
      const configuration = targetConfiguration(
          this.env(),
          actor.ownerId,
          c.connectionId,
        ),
        restored = await new PortabilityService(tx, {
          now: () => this.now(),
        }).restoredSealPackage(actor, c.restoreRunId);
      if (
        configuration.sourceInstance !== restored.run.source_instance ||
        configuration.sourcePortabilityId !== restored.run.source_portability_id
      )
        fail("party_directory_query", 400);
      const seal = await this.seals(tx, async (d) => gate.auth(d)).status(
        actor,
        { writeEpoch: c.writeEpoch, restoreRunId: c.restoreRunId },
        signal,
      );
      if (!seal.sourcePackageCurrent || !seal.validUntil)
        fail("party_directory_source_unavailable");
      await directoryMembers(
        tx,
        actor.ownerId,
        String(restored.run.dataset_id),
      );
      const controls = (
        await tx.query<{
          source_instance: string;
          source_portability_id: string;
        }>(
          "SELECT source_instance,source_portability_id FROM pcl_portability_party_controls WHERE owner_id=$1 LIMIT 129",
          [actor.ownerId],
        )
      ).rows;
      if (
        controls.length > 128 ||
        (controls.length === 128 &&
          !controls.some(
            (r) =>
              r.source_instance === configuration.sourceInstance &&
              r.source_portability_id === configuration.sourcePortabilityId,
          ))
      )
        fail("party_directory_capacity", 413);
      const immutable = await partyFrame(
        tx,
        actor.ownerId,
        key,
        configuration.sourceInstance,
        configuration.sourcePortabilityId,
      );
      const reserved = reservedSchema.parse({
        policyVersion: "portable-party-reserved-1",
        ownerId: actor.ownerId,
        datasetId: route.datasetId,
        command: c,
        commandHash: hash(c),
        startedAt: this.now().toISOString(),
      });
      const written = (
        await tx.query<{ row: unknown }>(
          "INSERT INTO pcl_portability_party_commands(owner_id,command_key,input_hash,restore_run_id,data) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING to_jsonb(pcl_portability_party_commands) AS row",
          [
            actor.ownerId,
            key,
            hash(c),
            c.restoreRunId,
            JSON.stringify(reserved),
          ],
        )
      ).rows[0]?.row;
      if (
        hash(written) !==
        hash({
          owner_id: actor.ownerId,
          command_key: key,
          input_hash: hash(c),
          restore_run_id: c.restoreRunId,
          data: reserved,
        })
      )
        fail();
      const before = await activationState(tx, actor.ownerId);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      assertActivationState(
        immutable,
        await partyFrame(
          tx,
          actor.ownerId,
          key,
          configuration.sourceInstance,
          configuration.sourcePortabilityId,
        ),
      );
      gate.check();
      return {
        configuration,
        restored,
        datasetId: route.datasetId,
        before,
        sealUntil: seal.validUntil,
        reserved,
        immutable,
      };
    });
    if ("history" in initial) {
      if (!initial.history) return fail();
      return initial.history;
    }
    const raws: string[] = [],
      proofs: ReturnType<typeof readPartyDirectory>[] = [];
    for (let i = 0; i < 2; i++) {
      gate.check();
      const cfg = initial.configuration;
      const q = directoryQuerySchema.parse({
        authorityId: cfg.authorityId,
        challenge: randomBytes(32).toString("base64url"),
        targetOwnerId: actor.ownerId,
        targetDatasetId: initial.datasetId,
        targetWriteEpoch: c.writeEpoch,
        restoreRunId: c.restoreRunId,
        sourceOwnerId: cfg.sourceOwnerId,
        sourceInstance: cfg.sourceInstance,
        sourcePortabilityId: cfg.sourcePortabilityId,
        packageId: initial.restored.run.source_package_id,
        digest: initial.restored.run.digest,
      });
      const raw = await this.remote(cfg, q, signal);
      gate.check();
      proofs.push(this.checked(raw, q, cfg, this.now().getTime()));
      raws.push(raw);
    }
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        initial.datasetId,
      );
      assertActivationState(
        initial.before,
        await activationState(tx, actor.ownerId),
      );
      const cfg = initial.configuration,
        a = proofs[0].payload,
        b = proofs[1].payload;
      let control = await this.control(tx, actor.ownerId, cfg);
      for (const p of [a, b]) {
        const root = hash(cfg.publicKey),
          contentHash = semantic(p);
        const quarantined =
          control &&
          (control.status === "quarantined" ||
            control.authorityId !== cfg.authorityId ||
            control.accountSubjectId !== p.accountSubjectId ||
            control.root !== root ||
            (control.revision === p.revision &&
              control.contentHash !== contentHash));
        const status = quarantined
          ? "quarantined"
          : control?.status === "revoked" || p.status === "revoked"
            ? "revoked"
            : "observed";
        if (
          control &&
          status === "observed" &&
          Date.parse(p.issuedAt) < Date.parse(control.checkedAt)
        )
          fail("party_directory_stale");
        if (!control || p.revision >= control.revision || status !== "observed")
          control = partyControlSchema.parse({
            policyVersion: "portable-party-control-1",
            authorityId: control?.authorityId ?? cfg.authorityId,
            accountSubjectId: control?.accountSubjectId ?? p.accountSubjectId,
            root: control?.root ?? root,
            revision: Math.max(control?.revision ?? 0, p.revision),
            contentHash:
              control && p.revision < control.revision
                ? control.contentHash
                : contentHash,
            status,
            checkedAt: new Date(
              Math.max(
                Date.parse(control?.checkedAt ?? p.issuedAt),
                Date.parse(p.issuedAt),
              ),
            ).toISOString(),
          });
      }
      if (!control) return fail();
      const writtenControl = (
        await tx.query<{ data: unknown }>(
          "INSERT INTO pcl_portability_party_controls(owner_id,source_instance,source_portability_id,data) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(owner_id,source_instance,source_portability_id) DO UPDATE SET data=EXCLUDED.data RETURNING data",
          [
            actor.ownerId,
            cfg.sourceInstance,
            cfg.sourcePortabilityId,
            JSON.stringify(control),
          ],
        )
      ).rows[0]?.data;
      if (hash(writtenControl) !== hash(control)) fail();
      const positive =
        control.status === "observed" &&
        a.status === "active" &&
        b.status === "active" &&
        a.revision === b.revision &&
        b.revision === control.revision &&
        semantic(a) === semantic(b) &&
        a.sourceRevision === b.sourceRevision &&
        a.contentBasis === b.contentBasis &&
        a.sourceWriteEpoch === b.sourceWriteEpoch &&
        a.query.challenge !== b.query.challenge &&
        Date.parse(b.issuedAt) >= Date.parse(a.issuedAt) &&
        Date.parse(b.expiresAt) >= Date.parse(a.expiresAt);
      const restored = await new PortabilityService(tx, {
          now: () => this.now(),
        }).restoredSealPackage(actor, c.restoreRunId),
        members = await directoryMembers(
          tx,
          actor.ownerId,
          String(restored.run.dataset_id),
        );
      if (
        restored.runHash !== initial.restored.runHash ||
        restored.contentBasis !== initial.restored.contentBasis ||
        a.contentBasis !== restored.contentBasis ||
        b.contentBasis !== restored.contentBasis
      )
        fail();
      checkMembers(a.parties, members);
      checkMembers(b.parties, members);
      const seal = await this.seals(tx, async (d) => gate.auth(d)).status(
        actor,
        { writeEpoch: c.writeEpoch, restoreRunId: c.restoreRunId },
        signal,
      );
      if (!seal.sourcePackageCurrent || !seal.validUntil)
        fail("party_directory_source_unavailable");
      const originHead = (
        await tx.query<{ revision: number }>(
          "SELECT revision FROM pcl_portability_origin_controls WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
          [actor.ownerId, cfg.sourceInstance, cfg.sourcePortabilityId],
        )
      ).rows[0];
      if (
        !originHead ||
        Number(originHead.revision) !== a.sourceRevision ||
        Number(originHead.revision) !== b.sourceRevision
      )
        fail("party_directory_source_changed");
      if (
        positive &&
        (await this.rows(tx, actor.ownerId)).some((r) => {
          if (
            r.command_key === key ||
            (r.data as { policyVersion: string }).policyVersion !==
              "portable-party-association-1"
          )
            return false;
          const old = directoryStoredSchema.parse(r.data);
          return (
            old.command.restoreRunId === c.restoreRunId &&
            old.datasetId === initial.datasetId &&
            old.command.writeEpoch === c.writeEpoch &&
            old.controlHash === hash(control) &&
            this.now().getTime() < Date.parse(old.validUntil)
          );
        })
      )
        fail("party_directory_ambiguous");
      const validUntil = new Date(
        Math.min(
          Date.parse(a.expiresAt),
          Date.parse(b.expiresAt),
          Date.parse(initial.sealUntil),
          Date.parse(seal.validUntil),
          Date.parse(String(restored.run.expires_at)),
        ),
      ).toISOString();
      if (this.now().getTime() >= Date.parse(validUntil)) fail();
      let expectedMaterials: unknown;
      if (positive) {
        const stored = directoryStoredSchema.parse({
          policyVersion: "portable-party-association-1",
          ownerId: actor.ownerId,
          datasetId: initial.datasetId,
          command: c,
          commandHash: hash(c),
          runHash: restored.runHash,
          contentBasis: restored.contentBasis,
          configurationHash: hash(cfg),
          controlHash: hash(control),
          registeredAt: this.now().toISOString(),
          validUntil,
          proofs: raws,
        });
        const written = (
          await tx.query<{ row: unknown }>(
            "UPDATE pcl_portability_party_commands SET data=$3::jsonb WHERE owner_id=$1 AND command_key=$2 RETURNING to_jsonb(pcl_portability_party_commands) AS row",
            [actor.ownerId, key, JSON.stringify(stored)],
          )
        ).rows[0]?.row;
        if (
          hash(written) !==
          hash({
            owner_id: actor.ownerId,
            command_key: key,
            input_hash: hash(c),
            restore_run_id: c.restoreRunId,
            data: stored,
          })
        )
          fail();
        const materialSet = await collectMaterialBindings(tx, {
          ownerId: actor.ownerId,
          datasetId: String(restored.run.dataset_id),
          sourceOwnerId: cfg.sourceOwnerId,
          connectionId: c.connectionId,
          parties: b.parties,
          env: this.env(),
        });
        if (materialSet) {
          const data = materialBindingSetSchema.parse({
            ownerId: actor.ownerId,
            commandHash: hash(c),
            restoreRunId: c.restoreRunId,
            runHash: restored.runHash,
            contentBasis: restored.contentBasis,
            directoryHash: hash(stored),
            ...materialSet,
          });
          expectedMaterials = {
            owner_id: actor.ownerId,
            command_key: key,
            restore_run_id: c.restoreRunId,
            data,
          };
          const writtenMaterials = (
            await tx.query<{ row: unknown }>(
              "INSERT INTO pcl_portability_material_bindings(owner_id,command_key,restore_run_id,data) VALUES($1,$2,$3,$4::jsonb) RETURNING to_jsonb(pcl_portability_material_bindings) AS row",
              [actor.ownerId, key, c.restoreRunId, JSON.stringify(data)],
            )
          ).rows[0]?.row;
          if (hash(writtenMaterials) !== hash(expectedMaterials)) fail();
        }
      }
      const expectedCommand = (await this.rows(tx, actor.ownerId)).find(
        (r) => r.command_key === key,
      );
      if (!expectedCommand) fail();
      const before = await activationState(tx, actor.ownerId);
      await gate.auth(tx);
      assertActivationState(
        initial.immutable,
        await partyFrame(
          tx,
          actor.ownerId,
          key,
          cfg.sourceInstance,
          cfg.sourcePortabilityId,
        ),
      );
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        initial.datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      if (
        hash(targetConfiguration(this.env(), actor.ownerId, c.connectionId)) !==
          hash(cfg) ||
        hash(await this.control(tx, actor.ownerId, cfg)) !== hash(control)
      )
        fail("party_directory_configuration", 503);
      const final = await new PortabilityService(tx, {
        now: () => this.now(),
      }).restoredSealPackage(actor, c.restoreRunId);
      if (
        final.runHash !== restored.runHash ||
        final.contentBasis !== restored.contentBasis
      )
        fail();
      checkMembers(
        b.parties,
        await directoryMembers(tx, actor.ownerId, String(final.run.dataset_id)),
      );
      const finalSeal = await this.seals(tx, async (d) => gate.auth(d)).status(
        actor,
        { writeEpoch: c.writeEpoch, restoreRunId: c.restoreRunId },
        signal,
      );
      if (
        !finalSeal.sourcePackageCurrent ||
        finalSeal.validUntil !== seal.validUntil
      )
        fail();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        initial.datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      assertActivationState(
        initial.immutable,
        await partyFrame(
          tx,
          actor.ownerId,
          key,
          cfg.sourceInstance,
          cfg.sourcePortabilityId,
        ),
      );
      if (
        hash(
          (await this.rows(tx, actor.ownerId)).find(
            (r) => r.command_key === key,
          ),
        ) !== hash(expectedCommand)
      )
        fail();
      const finalMaterials = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(m) AS row FROM pcl_portability_material_bindings m WHERE owner_id=$1 AND command_key=$2",
          [actor.ownerId, key],
        )
      ).rows;
      if (
        finalMaterials.length !== (expectedMaterials ? 1 : 0) ||
        (expectedMaterials &&
          hash(finalMaterials[0].row) !== hash(expectedMaterials))
      )
        fail();
      if (expectedMaterials) {
        const storedMaterials = materialBindingSetSchema.parse(
          (expectedMaterials as { data: unknown }).data,
        );
        const rebuilt = await collectMaterialBindings(tx, {
          ownerId: actor.ownerId,
          datasetId: String(final.run.dataset_id),
          sourceOwnerId: cfg.sourceOwnerId,
          connectionId: c.connectionId,
          parties: b.parties,
          env: this.env(),
        });
        if (
          !rebuilt ||
          rebuilt.policyVersion !== storedMaterials.policyVersion ||
          rebuilt.sourceSetHash !== storedMaterials.sourceSetHash ||
          rebuilt.configurationHash !== storedMaterials.configurationHash ||
          hash(rebuilt.bindings) !== hash(storedMaterials.bindings) ||
          hash(rebuilt.personVersions ?? null) !==
            hash(
              "personVersions" in storedMaterials
                ? storedMaterials.personVersions
                : null,
            )
        )
          fail();
      }
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        initial.datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      if (
        this.now().getTime() >= Date.parse(validUntil) ||
        hash(targetConfiguration(this.env(), actor.ownerId, c.connectionId)) !==
          hash(cfg)
      )
        fail();
      return {
        purpose: "trusted_party_association_only",
        permission: "none",
        canApply: false,
        activationAvailable: false,
        currentTrust: "pending",
        status: positive ? "registered" : "association_blocked",
        associationRegistered: positive,
        materialBindingsRegistered: !!expectedMaterials,
        ownerId: actor.ownerId,
        restoreRunId: c.restoreRunId,
        commandHash: hash(c),
        validUntil: positive ? validUntil : null,
      };
    });
  }
  async status(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = directoryStatusSchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      const route = await requireOwnerRoute(
          tx,
          actor.ownerId,
          "pcl",
          c.writeEpoch,
        ),
        before = await activationState(tx, actor.ownerId),
        rows = await this.rows(tx, actor.ownerId);
      const restored = await new PortabilityService(tx, {
        now: () => this.now(),
      }).restoredSealPackage(actor, c.restoreRunId);
      const seal = await this.seals(tx, async (d) => gate.auth(d)).status(
        actor,
        c,
        signal,
      );
      const matches: z.infer<typeof directoryStoredSchema>[] = [];
      for (const row of rows.filter(
        (x) => x.restore_run_id === c.restoreRunId,
      )) {
        if (
          (row.data as { policyVersion?: string }).policyVersion ===
          "portable-party-reserved-1"
        ) {
          reservedSchema.parse(row.data);
          continue;
        }
        const s = directoryStoredSchema.parse(row.data);
        this.historyResult(actor, s.command, row);
        if (
          s.datasetId !== route.datasetId ||
          s.command.writeEpoch !== c.writeEpoch ||
          this.now().getTime() >= Date.parse(s.validUntil)
        )
          continue;
        const cfg = targetConfiguration(
            this.env(),
            actor.ownerId,
            s.command.connectionId,
          ),
          control = await this.control(tx, actor.ownerId, cfg);
        if (
          !control ||
          control.status !== "observed" ||
          control.root !== hash(cfg.publicKey) ||
          control.authorityId !== cfg.authorityId ||
          control.accountSubjectId !== cfg.accountSubjectId ||
          hash(control) !== s.controlHash ||
          hash(cfg) !== s.configurationHash ||
          s.runHash !== restored.runHash ||
          s.contentBasis !== restored.contentBasis ||
          !seal.sourcePackageCurrent ||
          !seal.validUntil ||
          Date.parse(s.validUntil) > Date.parse(seal.validUntil)
        )
          continue;
        const members = await directoryMembers(
          tx,
          actor.ownerId,
          String(restored.run.dataset_id),
        );
        const ps = s.proofs.map((raw) => {
          const q = readPartyDirectory(raw).payload.query;
          const expected = directoryQuerySchema.parse({
            ...q,
            authorityId: cfg.authorityId,
            targetOwnerId: actor.ownerId,
            targetDatasetId: route.datasetId,
            targetWriteEpoch: c.writeEpoch,
            restoreRunId: c.restoreRunId,
            sourceOwnerId: cfg.sourceOwnerId,
            sourceInstance: cfg.sourceInstance,
            sourcePortabilityId: cfg.sourcePortabilityId,
            packageId: restored.run.source_package_id,
            digest: restored.run.digest,
          });
          const p = this.checked(
            raw,
            expected,
            cfg,
            this.now().getTime(),
          ).payload;
          checkMembers(p.parties, members);
          if (
            p.status !== "active" ||
            p.revision !== control.revision ||
            semantic(p) !== control.contentHash ||
            p.contentBasis !== restored.contentBasis ||
            s.validUntil !==
              new Date(
                Math.min(
                  Date.parse(
                    s.proofs[0] === raw
                      ? p.expiresAt
                      : readPartyDirectory(s.proofs[0]).payload.expiresAt,
                  ),
                  Date.parse(seal.validUntil),
                  Date.parse(String(restored.run.expires_at)),
                ),
              ).toISOString()
          )
            fail();
          return p;
        });
        const originHead = (
          await tx.query<{ revision: number }>(
            "SELECT revision FROM pcl_portability_origin_controls WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
            [actor.ownerId, cfg.sourceInstance, cfg.sourcePortabilityId],
          )
        ).rows[0];
        if (
          !originHead ||
          ps.some((p) => p.sourceRevision !== Number(originHead.revision))
        )
          continue;
        if (
          Date.parse(s.registeredAt) < Date.parse(ps[1].issuedAt) ||
          Date.parse(s.registeredAt) >= Date.parse(s.validUntil) ||
          Date.parse(s.registeredAt) >= Date.parse(ps[0].issuedAt) + 10000 ||
          ps[0].sourceDatasetId !== ps[1].sourceDatasetId ||
          ps[0].query.challenge === ps[1].query.challenge ||
          ps[0].sourceRevision !== ps[1].sourceRevision ||
          ps[0].sourceWriteEpoch !== ps[1].sourceWriteEpoch ||
          Date.parse(ps[1].issuedAt) < Date.parse(ps[0].issuedAt) ||
          Date.parse(ps[1].expiresAt) < Date.parse(ps[0].expiresAt)
        )
          fail();
        matches.push(s);
      }
      if (matches.length > 1) fail("party_directory_ambiguous");
      let materialBindingsCurrent = false,
        materialBindingCount = 0;
      if (matches.length === 1) {
        const s = matches[0],
          key = this.key(s.command),
          cfg = targetConfiguration(
            this.env(),
            actor.ownerId,
            s.command.connectionId,
          );
        const materialRows = (
          await tx.query<{
            row: {
              owner_id: string;
              command_key: string;
              restore_run_id: string;
              data: unknown;
            };
          }>(
            "SELECT to_jsonb(m) AS row FROM pcl_portability_material_bindings m WHERE owner_id=$1 AND command_key=$2",
            [actor.ownerId, key],
          )
        ).rows;
        if (materialRows.length === 1) {
          const row = materialRows[0].row,
            d = materialBindingSetSchema.parse(row.data),
            parties = readPartyDirectory(s.proofs[1]).payload.parties;
          if (
            row.owner_id !== actor.ownerId ||
            row.command_key !== key ||
            row.restore_run_id !== c.restoreRunId ||
            d.ownerId !== actor.ownerId ||
            d.commandHash !== s.commandHash ||
            d.restoreRunId !== c.restoreRunId ||
            d.runHash !== restored.runHash ||
            d.contentBasis !== restored.contentBasis ||
            d.directoryHash !== hash(s)
          )
            fail();
          const rebuilt = await collectMaterialBindings(tx, {
            ownerId: actor.ownerId,
            datasetId: String(restored.run.dataset_id),
            sourceOwnerId: cfg.sourceOwnerId,
            connectionId: s.command.connectionId,
            parties,
            env: this.env(),
          });
          if (
            rebuilt &&
            rebuilt.policyVersion === d.policyVersion &&
            rebuilt.configurationHash === d.configurationHash &&
            rebuilt.sourceSetHash === d.sourceSetHash &&
            hash(rebuilt.bindings) === hash(d.bindings) &&
            hash(rebuilt.personVersions ?? null) ===
              hash("personVersions" in d ? d.personVersions : null)
          ) {
            materialBindingsCurrent = true;
            materialBindingCount = d.bindings.length;
          }
        }
      }
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      if (
        matches.some(
          (s) =>
            hash(
              targetConfiguration(
                this.env(),
                actor.ownerId,
                s.command.connectionId,
              ),
            ) !== s.configurationHash ||
            this.now().getTime() >= Date.parse(s.validUntil),
        )
      )
        fail();
      return {
        purpose: "trusted_party_association_only",
        permission: "none",
        canApply: false,
        activationAvailable: false,
        currentTrust: "pending",
        ownerId: actor.ownerId,
        restoreRunId: c.restoreRunId,
        partyAssociationCurrent: matches.length === 1,
        materialBindingsCurrent,
        materialBindingCount,
        validUntil: matches[0]?.validUntil ?? null,
      };
    });
  }
}
