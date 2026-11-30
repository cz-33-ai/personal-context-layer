import { createPublicKey } from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
import { partyControlSchema } from "./portable-party-directory";
import { personDirectorySemantic } from "./native-person-transfer-directory";
import {
  readPersonTransferProof,
  checkedPersonTransferProof,
} from "./native-person-transfer-proof";
import { readOriginRevocations } from "./portable-origin-revocations";
import { expectedOriginControl } from "./portable-origin-seals";
import { originConnectionSchema } from "../../shared/portable-origin-revocations";
const fail = (status = 409): never => {
  throw new DomainError(
    status,
    "人物接管原始依据与当前控制无法完整核对。",
    "native_person_confirmation_changed",
  );
};
export function personConfirmationRoots(
  env: NodeJS.ProcessEnv,
  ownerId: string,
  connection: z.infer<typeof originConnectionSchema>,
) {
  try {
    const raw = env.CONTEXT_LAYER_NATIVE_PERSON_TRANSFER_CONFIRMATION_ROOTS;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const id = z.string().min(1).max(160),
      entries = z
        .array(
          z.strictObject({
            ownerId: z.uuid(),
            connectionId: id,
            authorityId: id,
            accountSubjectId: id,
            publicKey: z.string().max(2048),
          }),
        )
        .min(1)
        .max(128)
        .parse(JSON.parse(raw));
    if (
      new Set(entries.map((e) => hash([e.ownerId, e.connectionId]))).size !==
        entries.length ||
      new Set(entries.map((e) => e.connectionId)).size > 16
    )
      throw Error();
    for (const e of entries) {
      const k = createPublicKey(e.publicKey);
      if (
        !e.publicKey.startsWith("-----BEGIN PUBLIC KEY-----\n") ||
        k.asymmetricKeyType !== "ed25519" ||
        k.export({ type: "spki", format: "pem" }).toString() !== e.publicKey
      )
        throw Error();
    }
    const root = entries.find(
      (e) =>
        e.ownerId === ownerId && e.connectionId === connection.connectionId,
    );
    if (!root || root.publicKey === connection.publicKey) throw Error();
    return { ...root, fingerprint: hash(entries) };
  } catch {
    return fail(503);
  }
}
export async function historicalPersonConfirmationProof(
  tx: Database,
  env: NodeJS.ProcessEnv,
  ownerId: string,
  connection: z.infer<typeof originConnectionSchema>,
  raw: string,
) {
  const root = personConfirmationRoots(env, ownerId, connection),
    old = readPersonTransferProof(raw);
  const proof = checkedPersonTransferProof(
    raw,
    old.payload.query,
    connection.publicKey,
    root.publicKey,
    root.accountSubjectId,
    new Date(old.payload.issuedAt),
  );
  if (proof.payload.query.authorityId !== root.authorityId) fail();
  const q = proof.payload.query,
    p = proof.payload.directory.payload;
  const controls = (
    await tx.query<{ data: unknown }>(
      "SELECT data FROM pcl_portability_party_controls WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
      [ownerId, q.sourceInstance, q.sourcePortabilityId],
    )
  ).rows;
  if (controls.length !== 1) fail();
  const c = partyControlSchema.parse(controls[0].data);
  if (
    c.status !== "observed" ||
    c.authorityId !== root.authorityId ||
    c.accountSubjectId !== root.accountSubjectId ||
    c.root !== hash(root.publicKey) ||
    c.revision !== p.revision ||
    c.contentHash !== personDirectorySemantic({ ...p, query: p.query }) ||
    Date.parse(c.checkedAt) < Date.parse(p.issuedAt)
  )
    fail();
  const actual = (
    await tx.query<{ row: unknown }>(
      "SELECT to_jsonb(c) AS row FROM pcl_portability_origin_controls c WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
      [ownerId, q.sourceInstance, q.sourcePortabilityId],
    )
  ).rows;
  // The last source observation is authoritative; the first round can precede it.
  const negative = readOriginRevocations(
    proof.payload.revocationsBase64,
  ).payload;
  const expected = expectedOriginControl(ownerId, connection, negative);
  return {
    payload: proof.payload,
    root,
    expectedOrigin: expected,
    actualParty: c,
    expectedParty: partyControlSchema.parse({
      policyVersion: "portable-party-control-1",
      authorityId: root.authorityId,
      accountSubjectId: root.accountSubjectId,
      root: hash(root.publicKey),
      revision: p.revision,
      contentHash: personDirectorySemantic(p),
      status: "observed",
      checkedAt: p.issuedAt,
    }),
    actualOrigin: actual,
  };
}
