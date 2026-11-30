import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
import { validPortableCapture, validPortableMemoryRecord } from "./memory";
import { rebuildAmendmentHistory } from "./acceptance-amendment-history";
import {
  readAcceptanceAmendmentMaterial,
  type AcceptanceAmendmentPayload,
} from "./acceptance-amendment-material";
import type { AcceptanceAmendmentRecord } from "./acceptance-amendment-record";
import {
  amendmentAuthoritySchema,
  readAmendmentControlEnvelope,
} from "./acceptance-amendment-controls";
import {
  amendedPairShape,
  type AmendmentEffectRow,
} from "./acceptance-amendment-current";
import { compareAcceptanceAmendmentEffect } from "./acceptance-amendment-effect";
import { amendmentEffectSourceSchema } from "./acceptance-amendment-evidence-schema";
import {
  amendmentMaterialBindingSchema,
  type AmendmentMaterialBinding,
} from "../../shared/portable-material-bindings";
import type { DirectoryParty } from "../../shared/portable-party-directory";
import type { MemoryRecord, MemoryRef } from "../../shared/context-layer";
type Row = Record<string, unknown>;
type Role = "obligation_holder_consent" | "authorize_terms_change";
const fail = (
  code = "portable_amendment_material_unbound",
  status = 409,
): never => {
  throw new DomainError(status, "修订原签名与准确人物历史无法完整核对。", code);
};
const descriptor = (r: MemoryRecord) => ({
  objectId: r.id,
  revision: r.revision,
  scope: r.scope,
  payload: r.payload,
  sourceRefs: r.sourceRefs,
  sourceEvidence: r.sourceEvidence ?? [],
  derivedFrom: r.derivedFrom,
});
/** Historical original bytes and actual SQL closure only. Never installs current roots or effects. */
export async function collectPortableAmendmentBindings(
  tx: Database,
  input: {
    ownerId: string;
    datasetId: string;
    sourceOwnerId: string;
    parties: DirectoryParty[];
    sources: Row[];
    effects: Row[];
    business: Row[];
    directoryMember?: (
      issuer: string,
      principal: string,
      scope: string,
      ref: MemoryRef,
    ) => MemoryRef;
    trustKey: (
      issuer: string,
      key: string,
      pem: string,
      issued: string,
      verified: string,
      domain: "amendment_control" | "amendment_issuer",
    ) => { publicKey: string };
    bindRole: (
      issuer: string,
      principal: string,
      scope: string,
      role: Role,
      times: string[],
    ) => Promise<{
      role: Role;
      principalId: string;
      member: MemoryRef;
      personHistoryHash: string;
      directoryPartyHash: string;
      historicalRoleHash: string;
    }>;
  },
) {
  const state: Record<string, Row[]> = {};
  let bytes = 0;
  for (const [table, order] of [
    ["pcl_object_versions", "object_id,revision"],
    ["pcl_capture_versions", "capture_id,revision"],
    ["pcl_captures", "id"],
    ["pcl_tombstones", "entity_kind,entity_id"],
  ] as const) {
    const rows = (
      await tx.query<{ row: Row }>(
        `SELECT to_jsonb(v) AS row FROM ${table} v WHERE owner_id=$1 AND dataset_id=$2 ORDER BY ${order} LIMIT 4097`,
        [input.ownerId, input.datasetId],
      )
    ).rows.map((r) => r.row);
    bytes += Buffer.byteLength(JSON.stringify(rows));
    if (rows.length > 4096 || bytes > 8388608)
      fail("portable_material_capacity", 413);
    state[table] = rows;
  }
  const deleted = new Set(
      state.pcl_tombstones.map((r) => `${r.entity_kind}:${r.entity_id}`),
    ),
    memories = new Map<string, MemoryRecord>(),
    captures = new Map<string, { scope: string; text: string }>();
  for (const row of state.pcl_object_versions) {
    const r = row.snapshot as MemoryRecord;
    if (
      !validPortableMemoryRecord(r) ||
      r.id !== row.object_id ||
      r.revision !== Number(row.revision) ||
      r.commitSequence !== Number(row.commit_sequence)
    )
      fail();
    const k = `${row.object_id}@${row.revision}`;
    if (memories.has(k)) fail();
    if (!deleted.has(`memory:${row.object_id}`)) memories.set(k, r);
  }
  const current = new Map(state.pcl_captures.map((r) => [String(r.id), r]));
  for (const row of state.pcl_capture_versions) {
    const c = current.get(String(row.capture_id)),
      data = row.data as { scope: string; text: string };
    if (
      !validPortableCapture(data) ||
      !c ||
      c.scope !== data.scope ||
      !Number.isSafeInteger(Number(row.revision)) ||
      Number(row.revision) < 1 ||
      Number(row.revision) > Number(c.revision) ||
      (Number(row.revision) === Number(c.revision) &&
        hash(c.data) !== hash(data))
    )
      fail();
    const k = `${row.capture_id}@${row.revision}`;
    if (captures.has(k)) fail();
    if (!deleted.has(`capture:${row.capture_id}`)) captures.set(k, data);
  }
  const reader = {
    memory: (r: MemoryRef) => memories.get(`${r.objectId}@${r.revision}`),
    capture: (r: { captureId: string; revision: number }) =>
      captures.get(`${r.captureId}@${r.revision}`),
  };
  const historySetHash = hash(state),
    bindings: AmendmentMaterialBinding[] = [],
    references = new Map<string, Record<string, unknown>>(),
    seen = new Set<string>();
  const rebuilt = new Map<
    string,
    {
      row: Row;
      data: AcceptanceAmendmentRecord;
      payload: AcceptanceAmendmentPayload;
      parent: Parameters<typeof rebuildAmendmentHistory>[1];
      proof: ReturnType<typeof rebuildAmendmentHistory>;
    }
  >();
  for (const row of input.sources) {
    const data = row.data as AcceptanceAmendmentRecord,
      p = readAcceptanceAmendmentMaterial(
        Buffer.from(data.originalBase64, "base64"),
      ).payload;
    const parent = input.business.find((b) => b.id === row.parent_source_id);
    if (
      !parent ||
      p.ownerId !== input.sourceOwnerId ||
      p.scope !== row.scope ||
      p.issuerId !== row.issuer_id ||
      !/^[a-f0-9]{64}$/.test(String(row.history_key)) ||
      !/^amsource_[0-9a-f-]{36}$/.test(String(row.id)) ||
      seen.has(String(row.history_key)) ||
      deleted.has(`amendment_source:${row.id}`)
    )
      fail();
    seen.add(String(row.history_key));
    const originalParent = {
      id: String(parent!.id),
      scope: String(parent!.scope),
      issuer_id: String(parent!.issuer_id),
      receipt_key: String(parent!.receipt_key),
      data: parent!.data,
    };
    const proof = rebuildAmendmentHistory(data, originalParent, reader);
    if (
      proof.historyKey !== row.history_key ||
      hash(proof.refs) !== hash(row.history_refs)
    )
      fail();
    const root = input.trustKey(
      p.issuerId,
      p.keyId,
      data.connection.controlPublicKey,
      p.issuedAt,
      data.verifiedAt,
      "amendment_control",
    );
    const authority = amendmentAuthoritySchema.parse(
      readAmendmentControlEnvelope(
        Buffer.from(data.rounds[0].authority, "base64"),
      ).payload.data,
    );
    const issuer = input.trustKey(
      p.issuerId,
      p.keyId,
      authority.publicKey,
      p.issuedAt,
      data.verifiedAt,
      "amendment_issuer",
    );
    const roles: AmendmentMaterialBinding["roles"] = [];
    for (const party of p.parties) {
      const role = await input.bindRole(
        p.issuerId,
        party.principalId,
        p.scope,
        party.role,
        [p.issuedAt, data.verifiedAt, party.consentedAt],
      );
      const declared = authority.bindings.filter(
        (b) =>
          b.role === party.role &&
          b.principalId === party.principalId &&
          b.keyId === party.keyId &&
          hash(b.member) === hash(party.member),
      );
      const mapped = input.parties.filter(
        (d) =>
          d.issuerId === p.issuerId &&
          d.scope === p.scope &&
          d.principalId === party.principalId &&
          d.keyId === party.keyId &&
          hash(d.member) ===
            hash(
              input.directoryMember?.(
                p.issuerId,
                party.principalId,
                p.scope,
                party.member,
              ) ?? party.member,
            ) &&
          d.roles.includes(party.role),
      );
      if (
        hash(role.member) !== hash(party.member) ||
        declared.length !== 1 ||
        mapped.length !== 1 ||
        declared[0].publicKey !== mapped[0].publicKey
      )
        fail("portable_amendment_personal_key_unbound");
      roles.push({
        ...role,
        keyId: party.keyId,
        directoryKeyHash: hash(mapped[0].publicKey),
      });
    }
    bindings.push(
      amendmentMaterialBindingSchema.parse({
        purpose: "historical_amendment_role_signatures_only",
        signatureKind: "source_and_two_role_signatures",
        sourceKind: "amendment",
        sourceId: row.id,
        sourceOwnerId: input.sourceOwnerId,
        sourceDatasetId: p.datasetId,
        scope: p.scope,
        issuerId: p.issuerId,
        keyId: p.keyId,
        originalDigest: data.originalDigest,
        payloadDigest: data.payloadDigest,
        historyKey: row.history_key,
        parentSourceId: row.parent_source_id,
        recordDigest: hash(data),
        issuerKeyHash: hash(issuer.publicKey),
        controlRootHash: hash(root.publicKey),
        historySetHash,
        historicalRefs: proof.refs,
        roles,
        effects: [],
      }),
    );
    rebuilt.set(String(row.id), {
      row,
      data,
      payload: p,
      parent: originalParent,
      proof,
    });
  }
  const effects = new Set<string>();
  for (const raw of input.effects) {
    const e = raw as unknown as AmendmentEffectRow,
      source = rebuilt.get(e.source_id);
    if (!source) return fail();
    if (
      effects.has(e.history_key) ||
      !["active", "retired"].includes(e.status) ||
      e.scope !== source.row.scope ||
      e.history_key !== source.row.history_key ||
      deleted.has(`amendment_effect:${e.id}`) ||
      Object.keys(e.data).sort().join() !==
        "storedRecordDigest,verification,writeEpoch" ||
      !Number.isSafeInteger(e.data.writeEpoch) ||
      e.data.writeEpoch < 1 ||
      "originalBase64" in e.data.verification ||
      hash(source.data) !== e.data.storedRecordDigest
    )
      fail();
    effects.add(e.history_key);
    const record = {
      ...e.data.verification,
      originalBase64: source!.data.originalBase64,
    };
    // Consumption carries another complete verification frame. Pin it independently too.
    input.trustKey(
      source.payload.issuerId,
      source.payload.keyId,
      record.connection.controlPublicKey,
      source.payload.issuedAt,
      record.verifiedAt,
      "amendment_control",
    );
    const effectAuthority = amendmentAuthoritySchema.parse(
      readAmendmentControlEnvelope(
        Buffer.from(record.rounds[0].authority, "base64"),
      ).payload.data,
    );
    input.trustKey(
      source.payload.issuerId,
      source.payload.keyId,
      effectAuthority.publicKey,
      source.payload.issuedAt,
      record.verifiedAt,
      "amendment_issuer",
    );
    for (const party of source.payload.parties) {
      const mapped = await input.bindRole(
        source.payload.issuerId,
        party.principalId,
        source.payload.scope,
        party.role,
        [source.payload.issuedAt, party.consentedAt, record.verifiedAt],
      );
      const declared = effectAuthority.bindings.filter(
        (b) =>
          b.role === party.role &&
          b.principalId === party.principalId &&
          b.keyId === party.keyId &&
          hash(b.member) === hash(party.member),
      );
      const originalRole = bindings
        .find((b) => b.sourceId === e.source_id)!
        .roles.find((r) => r.role === party.role)!;
      if (
        hash(mapped.member) !== hash(party.member) ||
        declared.length !== 1 ||
        hash(declared[0].publicKey) !== originalRole.directoryKeyHash
      )
        fail("portable_amendment_personal_key_unbound");
    }
    const proof = rebuildAmendmentHistory(record, source!.parent, reader),
      event = reader.memory({ objectId: e.id, revision: 1 }),
      future = reader.memory({ objectId: e.future_id, revision: 2 });
    if (
      !event ||
      !future ||
      proof.historyKey !== e.history_key ||
      !amendedPairShape(
        future,
        event,
        proof.binding.original.comparison.future,
      ) ||
      !compareAcceptanceAmendmentEffect(
        { event: descriptor(event), successor: descriptor(future) },
        e.source_id,
        e.id,
        record,
        proof.binding,
      ).matches
    )
      fail();
    const reference = amendmentEffectSourceSchema.parse(
      event!.sourceEvidence?.[0],
    );
    const k = `acceptance_amendment_source:${e.source_id}`;
    if (references.has(k)) fail();
    references.set(k, reference);
    const binding = bindings.find((b) => b.sourceId === e.source_id)!;
    binding.effects.push({
      effectId: e.id,
      futureId: e.future_id,
      recordDigest: hash(record),
      effectHash: hash(raw),
    });
  }
  return { bindings, references, historySetHash };
}
