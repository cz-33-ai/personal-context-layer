import { z } from "zod";
import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
import { validPortableMemoryRecord } from "./memory";
import {
  personVersionSchema,
  type PersonVersion,
} from "../../shared/portable-material-bindings";
import type { MemoryRecord, MemoryRef } from "../../shared/context-layer";
type Env = Readonly<Record<string, string | undefined>>;
const fail = (status = 409): never => {
  throw new DomainError(
    status,
    "历史人物与当前版本无法准确关联。",
    status === 503
      ? "portable_person_version_configuration"
      : "portable_person_version_unbound",
  );
};
export function personVersionConfiguration(
  env: Env,
  ownerId: string,
  connectionId: string,
  sourceOwnerId: string,
) {
  const raw = env.CONTEXT_LAYER_PORTABILITY_MATERIAL_PERSON_VERSIONS;
  if (raw === undefined) return null;
  try {
    if (
      !raw ||
      Buffer.byteLength(raw) > 262144 ||
      env.CONTEXT_LAYER_PORTABILITY_MATERIAL_AMENDMENTS !== "two-roles-v1" ||
      env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS === undefined ||
      env.CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES === undefined
    )
      throw Error();
    const entries = z
      .array(personVersionSchema)
      .max(128)
      .parse(JSON.parse(raw));
    const unique = new Set<string>(),
      principals = new Map<string, string>();
    for (const e of entries) {
      const principal = hash([
        e.ownerId,
        e.connectionId,
        e.sourceOwnerId,
        e.issuerId,
        e.principalId,
      ]);
      const k = hash([principal, e.scope, e.historicalMember]),
        current = hash([e.scope, e.currentMember, e.currentRecordHash]);
      if (
        unique.has(k) ||
        (principals.has(principal) && principals.get(principal) !== current)
      )
        throw Error();
      unique.add(k);
      principals.set(principal, current);
    }
    return entries
      .filter(
        (e) =>
          e.ownerId === ownerId &&
          e.connectionId === connectionId &&
          e.sourceOwnerId === sourceOwnerId,
      )
      .sort((a, b) => hash(a).localeCompare(hash(b)));
  } catch {
    return fail(503);
  }
}
export function personSnapshotRow(r: MemoryRecord) {
  return {
    id: r.id,
    scope: r.scope,
    revision: r.revision,
    payload: r.payload,
    source_refs: r.sourceRefs,
    ...(r.sourceEvidence?.length ? { source_evidence: r.sourceEvidence } : {}),
    derived_from: r.derivedFrom,
    commit_sequence: r.commitSequence,
    superseded: r.superseded,
  };
}
export type PersonVersionContext = {
  entries: PersonVersion[];
  used: Map<string, PersonVersion>;
  rows: Map<string, string>;
  bytes: number;
};
export function personVersionRef(
  context: PersonVersionContext | undefined,
  issuer: string,
  principal: string,
  scope: string,
  member: MemoryRef,
) {
  return (
    context?.entries.find(
      (e) =>
        e.issuerId === issuer &&
        e.principalId === principal &&
        e.scope === scope &&
        hash(e.historicalMember) === hash(member),
    )?.currentMember ?? member
  );
}
export async function verifyPersonVersion(
  tx: Database,
  input: {
    ownerId: string;
    datasetId: string;
    personVersions?: PersonVersionContext;
  },
  issuer: string,
  principal: string,
  scope: string,
  old: MemoryRecord,
) {
  const ctx = input.personVersions;
  const e = ctx?.entries.find(
    (e) =>
      e.issuerId === issuer &&
      e.principalId === principal &&
      e.scope === scope &&
      e.historicalMember.objectId === old.id &&
      e.historicalMember.revision === old.revision,
  );
  if (!ctx || !e) return null;
  const rows = (
    await tx.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(v)-'owner_id'-'dataset_id' AS row FROM pcl_object_versions v WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 AND revision >= $4 AND revision <= $5 ORDER BY revision LIMIT 34",
      [
        input.ownerId,
        input.datasetId,
        old.id,
        old.revision,
        e.currentMember.revision,
      ],
    )
  ).rows.map((r) => r.row);
  if (
    rows.length !== e.currentMember.revision - old.revision + 1 ||
    rows.length > 33 ||
    hash(rows) !== e.chainHash ||
    hash(personSnapshotRow(old)) !== e.historicalRecordHash
  )
    fail();
  const deleted = (
    await tx.query(
      "SELECT entity_id FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=$2 AND entity_kind='memory' AND entity_id=$3",
      [input.ownerId, input.datasetId, old.id],
    )
  ).rows;
  if (deleted.length) fail();
  let sequence = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i],
      r = row.snapshot as MemoryRecord;
    if (
      !validPortableMemoryRecord(r) ||
      r.id !== old.id ||
      r.scope !== scope ||
      r.revision !== old.revision + i ||
      r.revision !== Number(row.revision) ||
      row.object_id !== old.id ||
      r.commitSequence !== Number(row.commit_sequence) ||
      r.commitSequence <= sequence ||
      r.payload.kind !== "entity" ||
      r.payload.entityType !== "person"
    )
      fail();
    sequence = r.commitSequence;
    const key = `${old.id}@${r.revision}`,
      raw = JSON.stringify(row),
      previous = ctx.rows.get(key);
    if (previous !== undefined && previous !== raw) fail();
    if (previous === undefined) {
      ctx.rows.set(key, raw);
      ctx.bytes += Buffer.byteLength(raw);
    }
    if (ctx.bytes > 8388608)
      throw new DomainError(
        413,
        "人物完整历史超出核对容量。",
        "portable_person_version_capacity",
      );
  }
  if (hash(rows[0].snapshot) !== hash(old)) fail();
  const latest = rows.at(-1)!.snapshot as MemoryRecord;
  if (hash(personSnapshotRow(latest)) !== e.currentRecordHash) fail();
  ctx.used.set(hash(e), e);
  return { entry: e, latest };
}
