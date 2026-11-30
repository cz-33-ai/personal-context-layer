import { verify } from "node:crypto";
import { z } from "zod";
import {
  personTransferEnvelopeSchema,
  personTransferQuerySchema,
} from "../../shared/native-person-transfer";
import { nativeTransferQuerySchema } from "../../shared/native-transfer-activation";
import {
  transferEncode,
  transferFail,
  validateTransferProof,
} from "./native-transfer-proof";
import { checkedPersonDirectory } from "./native-person-transfer-directory";
export function personTransferSigningBytes(
  p: z.infer<typeof personTransferEnvelopeSchema>["payload"],
) {
  // Hash is identical to the source helper, with an independent domain.
  return Buffer.from(`pcl-native-person-transfer-proof-1\n${hash(p)}`);
}
import { hash } from "./common";
export function readPersonTransferProof(raw: string) {
  try {
    const bytes = Buffer.from(raw, "base64");
    if (
      !bytes.length ||
      bytes.length > 262144 ||
      bytes.toString("base64") !== raw
    )
      throw Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      v: unknown = JSON.parse(text);
    if (transferEncode(v).toString("utf8") !== text) throw Error();
    const e = personTransferEnvelopeSchema.parse(v);
    for (const signature of [e.signature, e.payload.directory.signature])
      if (
        Buffer.from(signature, "base64url").toString("base64url") !== signature
      )
        throw Error();
    return e;
  } catch {
    return transferFail("native_person_transfer_proof_invalid", 400);
  }
}
export function checkedPersonTransferProof(
  raw: string,
  value: unknown,
  sourceKey: string,
  directoryKey: string,
  subject: string,
  at: Date,
) {
  const e = readPersonTransferProof(raw),
    q = personTransferQuerySchema.parse(value),
    p = e.payload;
  if (
    !verify(
      null,
      personTransferSigningBytes(p),
      sourceKey,
      Buffer.from(e.signature, "base64url"),
    )
  )
    transferFail();
  const { authorityId, ...baseQuery } = q;
  // Verify all source/target, freeze, negative-head, clock and old negative signature invariants.
  validateTransferProof(
    {
      ...p,
      policyVersion: "native-transfer-current-proof-1",
      query: nativeTransferQuerySchema.parse(baseQuery),
    },
    nativeTransferQuerySchema.parse(baseQuery),
    sourceKey,
    at,
  );
  const d = checkedPersonDirectory(p.directory, q, directoryKey, subject, at);
  if (
    hash(p.query) !== hash(q) ||
    d.transferQuery.authorityId !== authorityId ||
    d.contentBasis !== p.receipt.contentBasis ||
    d.sourceDatasetId !== p.receipt.sourceDatasetId ||
    d.sourceWriteEpoch !== p.receipt.frozenWriteEpoch ||
    d.sourceRevision !== p.revision ||
    d.issuedAt !== p.issuedAt ||
    d.expiresAt !== p.expiresAt
  )
    transferFail();
  return e;
}
