import { createPublicKey, sign, verify } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
import {
  sourceConfiguration,
  directoryMembers,
  checkMembers,
  validateParties,
  partyControlSchema,
} from "./portable-party-directory";
import {
  directoryPayloadSchema,
  type DirectoryPayload,
} from "../../shared/portable-party-directory";
import {
  personTransferQuerySchema,
  personTransferDirectorySchema,
  personTransferDirectoryEnvelopeSchema,
} from "../../shared/native-person-transfer";
import type { NativeTransferFreezeReceipt } from "../../shared/native-transfer-freeze";
import { PortabilityService } from "./portability";
import {
  activationState,
  assertActivationState,
} from "./activation-authorization";
import { lockOwnerRoute, requireOwnerRoute } from "../owner-routing";
const fail = (code = "native_person_transfer_changed", status = 409): never => {
  throw new DomainError(
    status,
    "人物交接当前依据无法完整核对，请保留原命令。",
    code,
  );
};
type Query = z.infer<typeof personTransferQuerySchema>;
type Directory = z.infer<typeof personTransferDirectorySchema>;
export const personDirectorySigningBytes = (p: Directory) =>
  Buffer.from(`pcl-native-person-transfer-directory-1\n${hash(p)}`);
export function personDirectoryQuery(q: Query) {
  return {
    challenge: q.challenge,
    targetOwnerId: q.targetOwnerId,
    targetDatasetId: `restore:${q.restoreRunId}`,
    targetWriteEpoch: q.targetWriteEpoch,
    restoreRunId: q.restoreRunId,
    sourceOwnerId: q.sourceOwnerId,
    sourceInstance: q.sourceInstance,
    sourcePortabilityId: q.sourcePortabilityId,
    packageId: q.packageId,
    digest: q.digest,
    authorityId: q.authorityId,
  };
}
export function personDirectoryConfiguration(env: NodeJS.ProcessEnv, q: Query) {
  return sourceConfiguration(env, personDirectoryQuery(q));
}
export async function issuePersonDirectory(
  db: Database,
  actor: Actor,
  q: Query,
  receipt: NativeTransferFreezeReceipt,
  revision: number,
  issuedAt: string,
  expiresAt: string,
  env: NodeJS.ProcessEnv,
) {
  const cfg = personDirectoryConfiguration(env, q),
    e = cfg.entry;
  if (
    e.sourceDatasetId !== receipt.sourceDatasetId ||
    Date.parse(e.validFrom) > Date.parse(issuedAt) ||
    Date.parse(e.expiresAt) < Date.parse(expiresAt)
  )
    fail();
  const members = await directoryMembers(
    db,
    actor.ownerId,
    receipt.sourceDatasetId,
  );
  const parties = e.parties.map((p) => {
    const m = members.find(
      (m) => m.scope === p.scope && hash(m.member) === hash(p.member),
    );
    if (!m || !p.roles.includes("person_identity")) return fail();
    return { ...p, recordHash: m.recordHash };
  });
  checkMembers(parties, members);
  const historyHash = await new PortabilityService(db).ordinaryTransferPeople(
    actor,
    receipt.sourceDatasetId,
  );
  const payload = personTransferDirectorySchema.parse({
    policyVersion: "native-person-transfer-directory-1",
    query: personDirectoryQuery(q),
    transferQuery: q,
    accountSubjectId: e.accountSubjectId,
    sourceDatasetId: receipt.sourceDatasetId,
    sourceWriteEpoch: receipt.frozenWriteEpoch,
    contentBasis: receipt.contentBasis,
    sourceRevision: revision,
    revision: e.revision,
    status: e.status,
    parties,
    issuedAt,
    expiresAt,
    historyHash,
  });
  return {
    payload,
    signature: sign(
      null,
      personDirectorySigningBytes(payload),
      cfg.key,
    ).toString("base64url"),
  };
}
const id = z.string().min(1).max(160);
export const personTransferSourceSchema = z.strictObject({
  connectionId: id,
  authorityId: id,
  accountSubjectId: id,
  publicKey: z.string().max(2048),
  url: z.string().max(2048),
  tokenEnv: z.string().regex(/^PCL_PERSON_TRANSFER_TOKEN_[A-Z0-9_]+$/),
});
export function personTransferConnection(
  env: NodeJS.ProcessEnv,
  origin: { connection: { publicKey: string }; fingerprint: string },
  id: string,
) {
  try {
    if (env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_ACTIVATION !== "owner-v1")
      throw Error();
    const raw = env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_SOURCES;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const list = z
      .array(personTransferSourceSchema)
      .min(1)
      .max(16)
      .parse(JSON.parse(raw));
    if (new Set(list.map((e) => e.connectionId)).size !== list.length)
      throw Error();
    for (const e of list) {
      const u = new URL(e.url),
        k = createPublicKey(e.publicKey);
      if (
        !e.publicKey.startsWith("-----BEGIN PUBLIC KEY-----\n") ||
        k.asymmetricKeyType !== "ed25519" ||
        k.export({ type: "spki", format: "pem" }).toString() !== e.publicKey ||
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        u.pathname !== "/api/portability/native-person-transfer-proof"
      )
        throw Error();
    }
    const source = list.find((e) => e.connectionId === id);
    if (!source || source.publicKey === origin.connection.publicKey)
      throw Error();
    const token = env[source.tokenEnv];
    if (!token || !/^[A-Za-z0-9_-]{32,1024}$/.test(token)) throw Error();
    return {
      source,
      token,
      fingerprint: hash({
        origin: origin.fingerprint,
        list,
        token: hash(token),
      }),
    };
  } catch {
    return fail("native_person_transfer_configuration", 503);
  }
}
export function checkedPersonDirectory(
  value: unknown,
  q: Query,
  publicKey: string,
  subject: string,
  at: Date,
) {
  const e = personTransferDirectoryEnvelopeSchema.parse(value),
    p = e.payload;
  validateParties(p.parties);
  if (
    hash(p.transferQuery) !== hash(q) ||
    hash(p.query) !== hash(personDirectoryQuery(q)) ||
    p.accountSubjectId !== subject ||
    !verify(
      null,
      personDirectorySigningBytes(p),
      publicKey,
      Buffer.from(e.signature, "base64url"),
    ) ||
    Date.parse(p.issuedAt) > at.getTime() ||
    Date.parse(p.expiresAt) <= at.getTime() ||
    Date.parse(p.expiresAt) - Date.parse(p.issuedAt) > 30000 ||
    Date.parse(p.expiresAt) <= Date.parse(p.issuedAt) ||
    p.parties.some((p) => !p.roles.includes("person_identity"))
  )
    fail();
  return p;
}
// Same semantic domain and durable floor as the earlier isolated directory consumer.
export function personDirectorySemantic(
  p: Pick<
    DirectoryPayload,
    "query" | "accountSubjectId" | "sourceDatasetId" | "parties" | "status"
  >,
) {
  return hash({
    authorityId: p.query.authorityId,
    accountSubjectId: p.accountSubjectId,
    sourceOwnerId: p.query.sourceOwnerId,
    sourceDatasetId: p.sourceDatasetId,
    parties: p.parties,
    status: p.status,
  });
}
export function mergePersonDirectoryControl(
  old: z.infer<typeof partyControlSchema> | null,
  p: DirectoryPayload,
  publicKey: string,
) {
  const root = hash(publicKey),
    contentHash = personDirectorySemantic(p);
  const quarantine =
    old &&
    (old.status === "quarantined" ||
      old.authorityId !== p.query.authorityId ||
      old.accountSubjectId !== p.accountSubjectId ||
      old.root !== root ||
      (old.revision === p.revision && old.contentHash !== contentHash));
  const status = quarantine
    ? "quarantined"
    : old?.status === "revoked" || p.status === "revoked"
      ? "revoked"
      : "observed";
  if (
    old &&
    status === "observed" &&
    Date.parse(p.issuedAt) < Date.parse(old.checkedAt)
  )
    fail("party_directory_stale");
  if (old && p.revision < old.revision && status === "observed") return old;
  return partyControlSchema.parse({
    policyVersion: "portable-party-control-1",
    authorityId: old?.authorityId ?? p.query.authorityId,
    accountSubjectId: old?.accountSubjectId ?? p.accountSubjectId,
    root: old?.root ?? root,
    revision: Math.max(old?.revision ?? 0, p.revision),
    contentHash:
      old && p.revision < old.revision ? old.contentHash : contentHash,
    status,
    checkedAt: new Date(
      Math.max(
        Date.parse(old?.checkedAt ?? p.issuedAt),
        Date.parse(p.issuedAt),
      ),
    ).toISOString(),
  });
}
export async function observePersonDirectory(
  db: Database,
  actor: Actor,
  p: Directory,
  publicKey: string,
  auth: (tx: Database) => Promise<void>,
) {
  return db.transaction(async (tx) => {
    await lockOwnerRoute(tx, actor.ownerId);
    await auth(tx);
    await requireOwnerRoute(
      tx,
      actor.ownerId,
      "pcl",
      p.transferQuery.targetWriteEpoch,
    );
    const before = await activationState(tx, actor.ownerId, false, undefined, [
      "pcl_portability_party_controls",
    ]);
    const all = (
      await tx.query<{ row: Record<string, unknown> }>(
        "SELECT to_jsonb(c) AS row FROM pcl_portability_party_controls c WHERE owner_id=$1 LIMIT 129",
        [actor.ownerId],
      )
    ).rows.map((r) => r.row);
    if (all.length > 128) fail("party_directory_capacity", 413);
    const own = all.find(
      (r) =>
        r.source_instance === p.query.sourceInstance &&
        r.source_portability_id === p.query.sourcePortabilityId,
    );
    if (!own && all.length >= 128) fail("party_directory_capacity", 413);
    const previous = own ? partyControlSchema.parse(own.data) : null;
    const legacy = directoryPayloadSchema.parse(
      Object.fromEntries(
        Object.entries({
          ...p,
          policyVersion: "portable-party-directory-1",
        }).filter(([k]) => !["transferQuery", "historyHash"].includes(k)),
      ),
    );
    const control = mergePersonDirectoryControl(previous, legacy, publicKey);
    const expected = {
      owner_id: actor.ownerId,
      source_instance: p.query.sourceInstance,
      source_portability_id: p.query.sourcePortabilityId,
      data: control,
    };
    const written = (
      await tx.query<{ row: unknown }>(
        "WITH w AS (INSERT INTO pcl_portability_party_controls(owner_id,source_instance,source_portability_id,data) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(owner_id,source_instance,source_portability_id) DO UPDATE SET data=EXCLUDED.data RETURNING *) SELECT to_jsonb(w) AS row FROM w",
        [
          actor.ownerId,
          p.query.sourceInstance,
          p.query.sourcePortabilityId,
          JSON.stringify(control),
        ],
      )
    ).rows;
    assertActivationState(hash([{ row: expected }]), hash(written));
    await auth(tx);
    const final = (
      await tx.query<{ row: unknown }>(
        "SELECT to_jsonb(c) AS row FROM pcl_portability_party_controls c WHERE owner_id=$1 LIMIT 129",
        [actor.ownerId],
      )
    ).rows.map((r) => r.row);
    assertActivationState(
      hash([...all.filter((r) => r !== own), expected].map(hash).sort()),
      hash(final.map(hash).sort()),
    );
    assertActivationState(
      before,
      await activationState(tx, actor.ownerId, false, undefined, [
        "pcl_portability_party_controls",
      ]),
    );
    return expected;
  });
}
