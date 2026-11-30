import {
  personVersionConfiguration,
  personVersionRef,
  verifyPersonVersion,
  type PersonVersionContext,
} from "./portable-person-versions";
import { createPublicKey } from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
import {
  validateBusinessSourceData,
  businessReceiptKey,
} from "./business-source-record";
import {
  readHandoverBusinessReceipt,
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
} from "./handover-business-evidence";
import { handoverTermsHash } from "./handover-evidence";
import { validPortableMemoryRecord } from "./memory";
import {
  readStandardOriginal,
  validateStandardSourceData,
  standardReplayKey,
} from "./standard-source-record";
import { collectPortableAmendmentBindings } from "./portable-amendment-material-bindings";
import { compareReleaseStandard } from "./handover-release-standard";
import { sourceEvidenceSchema } from "./source-evidence-schema";
import {
  materialKeySchema,
  historicalMaterialRoleSchema,
  releaseMaterialBindingSchema,
  type ReleaseMaterialBinding,
  type AmendmentMaterialBinding,
  materialBindingSchema,
  type MaterialBinding,
} from "../../shared/portable-material-bindings";
import type { DirectoryParty } from "../../shared/portable-party-directory";
import type { MemoryRecord, MemoryRef } from "../../shared/context-layer";
type Env = Readonly<Record<string, string | undefined>>;
const fail = (
  code = "portable_material_binding_changed",
  status = 409,
): never => {
  throw new DomainError(status, "原签名材料与准确人物角色无法完整核对。", code);
};
function publicKey(raw: string) {
  if (!raw.startsWith("-----BEGIN PUBLIC KEY-----\n"))
    return fail("portable_material_key_configuration", 503);
  const key = createPublicKey(raw);
  if (key.asymmetricKeyType !== "ed25519")
    return fail("portable_material_key_configuration", 503);
  return key.export({ type: "spki", format: "pem" }).toString();
}
export function materialKeys(env: Env, ownerId: string, connectionId: string) {
  const raw = env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS;
  if (raw === undefined) return null;
  try {
    if (!raw || Buffer.byteLength(raw) > 262144) throw Error();
    const all = z.array(materialKeySchema).max(128).parse(JSON.parse(raw));
    if (
      new Set(
        all.map((k) =>
          hash([
            k.ownerId,
            k.connectionId,
            k.issuerId,
            k.keyId,
            k.signingDomain ?? "business_receipt",
          ]),
        ),
      ).size !== all.length
    )
      throw Error();
    for (const k of all) {
      k.publicKey = publicKey(k.publicKey);
      if (Date.parse(k.acceptedThrough) <= Date.parse(k.acceptedFrom))
        throw Error();
    }
    return all
      .filter((k) => k.ownerId === ownerId && k.connectionId === connectionId)
      .sort((a, b) => hash(a).localeCompare(hash(b)));
  } catch {
    return fail("portable_material_key_configuration", 503);
  }
}
export function materialAmendmentMode(env: Env) {
  const raw = env.CONTEXT_LAYER_PORTABILITY_MATERIAL_AMENDMENTS;
  if (raw === undefined) return false;
  if (
    raw !== "two-roles-v1" ||
    env.CONTEXT_LAYER_PORTABILITY_MATERIAL_KEYS === undefined ||
    env.CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES === undefined
  )
    return fail("portable_material_amendment_configuration", 503);
  return true;
}
export function materialRoles(env: Env, ownerId: string, connectionId: string) {
  const raw = env.CONTEXT_LAYER_PORTABILITY_MATERIAL_ROLES;
  if (raw === undefined) return null;
  try {
    if (!raw || Buffer.byteLength(raw) > 262144) throw Error();
    const all = z
      .array(historicalMaterialRoleSchema)
      .max(128)
      .parse(JSON.parse(raw));
    const unique = new Set<string>(),
      people = new Map<string, string>();
    for (const r of all) {
      const key = hash([
        r.ownerId,
        r.connectionId,
        r.issuerId,
        r.scope,
        r.principalId,
        r.role,
      ]);
      const principal = hash([
        r.ownerId,
        r.connectionId,
        r.issuerId,
        r.principalId,
      ]);
      const person = hash([r.scope, r.member, r.recordHash]);
      if (
        unique.has(key) ||
        (people.has(principal) && people.get(principal) !== person) ||
        Date.parse(r.validFrom) >= Date.parse(r.validUntil)
      )
        throw Error();
      unique.add(key);
      people.set(principal, person);
    }
    return all
      .filter((r) => r.ownerId === ownerId && r.connectionId === connectionId)
      .sort((a, b) => hash(a).localeCompare(hash(b)));
  } catch {
    return fail("portable_material_role_configuration", 503);
  }
}
async function history(
  tx: Database,
  ownerId: string,
  datasetId: string,
  scope: string,
  ref: MemoryRef,
) {
  const rows = (
    await tx.query<{
      row: { snapshot: MemoryRecord; commit_sequence: number };
    }>(
      "SELECT to_jsonb(v) AS row FROM pcl_object_versions v WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 AND revision=$4",
      [ownerId, datasetId, ref.objectId, ref.revision],
    )
  ).rows;
  const tombstones = (
    await tx.query(
      "SELECT entity_id FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=$2 AND entity_kind='memory' AND entity_id=$3",
      [ownerId, datasetId, ref.objectId],
    )
  ).rows;
  if (rows.length !== 1 || tombstones.length) return fail();
  const record = rows[0].row.snapshot;
  if (
    !validPortableMemoryRecord(record) ||
    record.id !== ref.objectId ||
    record.revision !== ref.revision ||
    record.scope !== scope ||
    Number(rows[0].row.commit_sequence) !== record.commitSequence
  )
    return fail();
  return { record, hash: hash(rows[0].row) };
}
async function materialParty(
  tx: Database,
  input: {
    ownerId: string;
    datasetId: string;
    parties: DirectoryParty[];
    personVersions?: PersonVersionContext;
  },
  issuerId: string,
  principalId: string,
  scope: string,
  personRef: MemoryRef,
  role:
    | "person_identity"
    | "accept_obligation"
    | "declare_standard"
    | "release_original_obligation"
    | "obligation_holder_consent"
    | "authorize_terms_change",
  personHistory: Awaited<ReturnType<typeof history>>,
) {
  const version = await verifyPersonVersion(
    tx,
    input,
    issuerId,
    principalId,
    scope,
    personHistory.record,
  );
  const directoryRef = version?.entry.currentMember ?? personRef;
  const expectedPerson = version?.latest ?? personHistory.record;
  const parties = input.parties.filter(
    (d) =>
      d.issuerId === issuerId &&
      d.principalId === principalId &&
      d.scope === scope &&
      hash(d.member) === hash(directoryRef) &&
      d.roles.includes(role),
  );
  // More than one signing key may identify the same principal; this receipt is signed by the issuer, not those personal keys.
  if (
    !parties.length ||
    new Set(parties.map((d) => hash([d.scope, d.member, d.principalId])))
      .size !== 1
  )
    fail("portable_material_party_unbound");
  const currentPeople = (
    await tx.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(o)-'owner_id'-'dataset_id' AS row FROM pcl_objects o WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND revision=$4",
      [
        input.ownerId,
        input.datasetId,
        directoryRef.objectId,
        directoryRef.revision,
      ],
    )
  ).rows;
  if (currentPeople.length !== 1) fail("portable_material_party_unbound");
  const current = currentPeople[0].row;
  if (Array.isArray(current.source_evidence) && !current.source_evidence.length)
    delete current.source_evidence;
  const stablePerson = {
    id: current.id,
    scope: current.scope,
    revision: current.revision,
    payload: current.payload,
    sourceRefs: current.source_refs,
    ...(current.source_evidence
      ? { sourceEvidence: current.source_evidence }
      : {}),
    derivedFrom: current.derived_from,
    commitSequence: current.commit_sequence,
    superseded: current.superseded,
  };
  const historicalPerson = Object.fromEntries(
    Object.entries(expectedPerson).filter(([k]) => k !== "dependenciesValid"),
  );
  if (
    hash(stablePerson) !== hash(historicalPerson) ||
    current.superseded ||
    parties.some((d) => d.recordHash !== hash(current))
  )
    fail("portable_material_party_unbound");
  return {
    partyHash: hash(parties.map((d) => hash(d)).sort()),
    recordHash: version?.entry.historicalRecordHash ?? hash(current),
  };
}
/** Complete actual material set. Historical signature identity only, never business consent or action authority. */
export async function collectMaterialBindings(
  tx: Database,
  input: {
    ownerId: string;
    datasetId: string;
    sourceOwnerId: string;
    connectionId: string;
    parties: DirectoryParty[];
    env: Env;
  },
) {
  const amendmentMode = materialAmendmentMode(input.env);
  const versionEntries = personVersionConfiguration(
    input.env,
    input.ownerId,
    input.connectionId,
    input.sourceOwnerId,
  );
  const personVersions: PersonVersionContext | undefined =
    versionEntries === null
      ? undefined
      : { entries: versionEntries, used: new Map(), rows: new Map(), bytes: 0 };
  const partyInput = { ...input, personVersions };
  const directoryMember = (
    issuer: string,
    principal: string,
    scope: string,
    ref: MemoryRef,
  ) => personVersionRef(personVersions, issuer, principal, scope, ref);
  const keys = materialKeys(input.env, input.ownerId, input.connectionId);
  if (!keys) return null;
  const roleConfiguration = materialRoles(
    input.env,
    input.ownerId,
    input.connectionId,
  );
  const rows: Record<string, unknown> = {};
  for (const [table, limit] of [
    ["pcl_handover_business_sources", 256],
    ["pcl_handover_standard_sources", 128],
    ["pcl_acceptance_amendment_sources", 128],
    ["pcl_acceptance_amendment_effects", 128],
  ] as const) {
    const list = (
      await tx.query<{ row: Record<string, unknown> }>(
        `SELECT to_jsonb(s) AS row FROM ${table} s WHERE owner_id=$1 AND dataset_id=$2 ORDER BY id LIMIT $3`,
        [input.ownerId, input.datasetId, limit + 1],
      )
    ).rows.map((r) => r.row);
    if (list.length > limit) fail("portable_material_capacity", 413);
    if (
      table !== "pcl_handover_business_sources" &&
      (table === "pcl_handover_standard_sources"
        ? !roleConfiguration
        : !amendmentMode) &&
      list.length
    )
      fail("portable_material_domain_pending");
    rows[table] = list;
  }
  const bindings: (
      MaterialBinding | ReleaseMaterialBinding | AmendmentMaterialBinding
    )[] = [],
    histories: string[] = [],
    seen = new Set<string>(),
    signedReferences = new Map<string, Record<string, unknown>>();
  const standardMaterials = [] as {
    row: Record<string, unknown>;
    data: ReturnType<typeof validateStandardSourceData>;
    read: ReturnType<typeof readStandardOriginal>;
  }[];
  const issuerKey = (
    issuerId: string,
    keyId: string,
    publicPem: string,
    issuedAt: string,
    acceptedAt: string,
    domain?: "release_standard" | "amendment_control" | "amendment_issuer",
  ) => {
    const key = keys.find(
      (k) =>
        k.issuerId === issuerId &&
        k.keyId === keyId &&
        k.signingDomain === domain,
    );
    if (
      !key ||
      key.publicKey !== publicKey(publicPem) ||
      [issuedAt, acceptedAt].some(
        (t) =>
          Date.parse(t) < Date.parse(key.acceptedFrom) ||
          Date.parse(t) >= Date.parse(key.acceptedThrough),
      )
    )
      return fail("portable_material_issuer_untrusted");
    return key;
  };
  const historicalRole = async <
    R extends
      | "declare_standard"
      | "release_original_obligation"
      | "obligation_holder_consent"
      | "authorize_terms_change",
  >(
    issuerId: string,
    principalId: string,
    scope: string,
    role: R,
    times: string[],
  ) => {
    const mapped = roleConfiguration?.find(
      (r) =>
        r.issuerId === issuerId &&
        r.principalId === principalId &&
        r.scope === scope &&
        r.role === role,
    );
    if (
      !mapped ||
      times.some(
        (t) =>
          Date.parse(t) < Date.parse(mapped.validFrom) ||
          Date.parse(t) >= Date.parse(mapped.validUntil),
      )
    )
      return fail("portable_material_historical_role_unbound");
    const person = await history(
      tx,
      input.ownerId,
      input.datasetId,
      scope,
      mapped.member,
    );
    if (
      person.record.payload.kind !== "entity" ||
      person.record.payload.entityType !== "person"
    )
      return fail("portable_material_party_unbound");
    const linked = await materialParty(
      tx,
      partyInput,
      issuerId,
      principalId,
      scope,
      mapped.member,
      role,
      person,
    );
    if (linked.recordHash !== mapped.recordHash)
      return fail("portable_material_historical_role_unbound");
    histories.push(person.hash);
    return {
      role,
      principalId,
      member: mapped.member,
      personHistoryHash: person.hash,
      directoryPartyHash: linked.partyHash,
      historicalRoleHash: hash(mapped),
    };
  };
  for (const row of rows.pcl_handover_standard_sources as Record<
    string,
    unknown
  >[]) {
    const data = validateStandardSourceData(row.data),
      read = readStandardOriginal(data, new Date(data.acceptedAt)),
      p = read.standard;
    if (
      read.query.ownerId !== input.sourceOwnerId ||
      row.scope !== p.scope ||
      row.issuer_id !== p.issuerId ||
      !["stored", "retired"].includes(String(row.status)) ||
      row.standard_key !==
        standardReplayKey(p.issuerId, data.control.key, p.revision)
    )
      fail();
    const key = issuerKey(
      p.issuerId,
      p.keyId,
      data.source.controlPublicKey,
      read.envelope.payload.issuedAt,
      data.acceptedAt,
      "release_standard",
    );
    const target = await history(
        tx,
        input.ownerId,
        input.datasetId,
        p.scope,
        p.target,
      ),
      member = await history(
        tx,
        input.ownerId,
        input.datasetId,
        p.scope,
        p.member,
      );
    const terms =
      target.record.payload.kind === "future_item"
        ? target.record.payload.terms
        : undefined;
    if (
      !terms ||
      member.record.payload.kind !== "entity" ||
      member.record.payload.entityType !== "person" ||
      handoverTermsHash(terms) !== p.termsHash ||
      handoverOriginalResponsibleHash(terms.responsible) !==
        p.originalResponsibleHash ||
      !terms.handoverBasis ||
      hash(terms.handoverBasis.member) !== hash(p.member) ||
      terms.handoverBasis.effectiveAt !== p.effectiveAt ||
      terms.handoverBasis.releaseCondition !== p.criterion ||
      !terms.completionCriterion ||
      handoverReleaseCriterionHash(terms.completionCriterion) !==
        p.completionCriterionHash
    )
      fail();
    const identities = input.parties.filter(
      (d) =>
        d.issuerId === p.issuerId &&
        d.scope === p.scope &&
        hash(d.member) ===
          hash(directoryMember(p.issuerId, d.principalId, p.scope, p.member)) &&
        d.roles.includes("person_identity"),
    );
    if (
      !identities.length ||
      new Set(identities.map((d) => d.principalId)).size !== 1
    )
      fail("portable_material_party_unbound");
    await materialParty(
      tx,
      partyInput,
      p.issuerId,
      identities[0].principalId,
      p.scope,
      p.member,
      "person_identity",
      member,
    );
    const roles = [
      await historicalRole(
        p.issuerId,
        p.declarerPrincipalId,
        p.scope,
        "declare_standard",
        [read.envelope.payload.issuedAt, data.acceptedAt, p.checkedAt],
      ),
      await historicalRole(
        p.issuerId,
        p.releasePrincipalId,
        p.scope,
        "release_original_obligation",
        [read.envelope.payload.issuedAt, data.acceptedAt, p.checkedAt],
      ),
    ];
    histories.push(target.hash, member.hash);
    standardMaterials.push({ row, data, read });
    bindings.push(
      releaseMaterialBindingSchema.parse({
        purpose: "historical_issuer_material_roles_only",
        signatureKind: "issuer_attestation",
        sourceKind: "standard",
        sourceId: row.id,
        sourceOwnerId: input.sourceOwnerId,
        scope: p.scope,
        issuerId: p.issuerId,
        keyId: p.keyId,
        target: p.target,
        member: p.member,
        originalDigest: data.originalDigest,
        payloadDigest: data.payloadDigest,
        issuerKeyHash: hash(key.publicKey),
        targetHistoryHash: target.hash,
        memberHistoryHash: member.hash,
        roles,
      }),
    );
    signedReferences.set(`standard_source:${row.id}`, {
      sourceId: row.id,
      originalDigest: data.originalDigest,
      payloadDigest: data.payloadDigest,
      issuerId: p.issuerId,
      keyId: p.keyId,
      claim: "declare_original_release_standard",
      target: p.target,
      member: p.member,
      termsHash: p.termsHash,
      originalResponsibleHash: p.originalResponsibleHash,
      effectiveAt: p.effectiveAt,
      standardRevision: p.revision,
      declarerPrincipalId: p.declarerPrincipalId,
      releasePrincipalId: p.releasePrincipalId,
      releaseCriterionHash: p.releaseCriterionHash,
      completionCriterionHash: p.completionCriterionHash,
      control: data.control,
      declaredAt: p.checkedAt,
    });
  }
  for (const row of rows.pcl_handover_business_sources as Record<
    string,
    unknown
  >[]) {
    const data = validateBusinessSourceData(row.data),
      raw = readHandoverBusinessReceipt(
        Buffer.from(data.originalBase64, "base64"),
      ),
      p = raw.receipt.payload;
    if ((!p.acceptance || p.originalRelease) && !roleConfiguration)
      fail("portable_material_domain_pending");
    if (
      data.binding.ownerId !== input.sourceOwnerId ||
      p.ownerId !== input.sourceOwnerId ||
      row.scope !== p.scope ||
      row.issuer_id !== p.issuerId ||
      row.receipt_key !== businessReceiptKey(p.issuerId, p.receiptId) ||
      !["stored", "retired"].includes(String(row.status))
    )
      fail();
    const key = issuerKey(
      p.issuerId,
      p.keyId,
      data.authority.publicKey,
      p.issuedAt,
      data.acceptedAt,
    );
    const target = await history(
        tx,
        input.ownerId,
        input.datasetId,
        p.scope,
        p.target,
      ),
      member = await history(
        tx,
        input.ownerId,
        input.datasetId,
        p.scope,
        p.member,
      );
    if (
      target.record.payload.kind !== "future_item" ||
      member.record.payload.kind !== "entity" ||
      member.record.payload.entityType !== "person"
    )
      fail();
    const terms =
      target.record.payload.kind === "future_item"
        ? target.record.payload.terms
        : undefined;
    if (
      !terms ||
      handoverTermsHash(terms) !== p.termsHash ||
      handoverOriginalResponsibleHash(terms.responsible) !==
        p.originalResponsibleHash ||
      !terms.handoverBasis ||
      hash(terms.handoverBasis.member) !== hash(p.member) ||
      terms.handoverBasis.effectiveAt !== p.effectiveAt ||
      (terms.handoverBasis.releaseCondition ?? null) !==
        data.binding.releaseCriterion
    )
      fail();
    const acceptanceParty = p.acceptance
      ? await materialParty(
          tx,
          partyInput,
          p.issuerId,
          p.acceptance.principalId,
          p.scope,
          p.member,
          "accept_obligation",
          member,
        )
      : null;
    const partyHash = acceptanceParty?.partyHash;
    if (
      seen.has(String(row.receipt_key)) ||
      bindings.some((b) => b.sourceId === row.id)
    )
      fail();
    seen.add(String(row.receipt_key));
    if (p.acceptance)
      signedReferences.set(`business_source:${row.id}`, {
        sourceId: row.id,
        originalDigest: data.originalDigest,
        payloadDigest: data.payloadDigest,
        issuerId: p.issuerId,
        claim: "accept_new_obligation",
        principalId: p.acceptance!.principalId,
        acceptedAt: p.acceptance!.acceptedAt,
        effectiveAt: p.effectiveAt,
        target: p.target,
        member: p.member,
        termsHash: p.termsHash,
        originalResponsibleHash: p.originalResponsibleHash,
      });
    histories.push(target.hash, member.hash);
    if (!roleConfiguration) {
      bindings.push(
        materialBindingSchema.parse({
          purpose: "historical_issuer_acceptance_binding_only",
          signatureKind: "issuer_attestation",
          sourceId: row.id,
          sourceOwnerId: input.sourceOwnerId,
          scope: p.scope,
          issuerId: p.issuerId,
          keyId: p.keyId,
          principalId: p.acceptance!.principalId,
          member: p.member,
          target: p.target,
          originalDigest: data.originalDigest,
          payloadDigest: data.payloadDigest,
          issuerKeyHash: hash(key.publicKey),
          targetHistoryHash: target.hash,
          memberHistoryHash: member.hash,
          directoryPartyHash: partyHash,
        }),
      );
    } else {
      const roles: ReleaseMaterialBinding["roles"] = p.acceptance
        ? [
            {
              role: "accept_obligation",
              principalId: p.acceptance.principalId,
              member: p.member,
              personHistoryHash: member.hash,
              directoryPartyHash: acceptanceParty!.partyHash,
              historicalRoleHash: null,
            },
          ]
        : [];
      let standard: ReleaseMaterialBinding["standard"];
      if (p.originalRelease) {
        const release = p.originalRelease;
        roles.push(
          await historicalRole(
            p.issuerId,
            release.principalId,
            p.scope,
            "release_original_obligation",
            [p.issuedAt, data.acceptedAt, release.satisfiedAt],
          ),
        );
        const candidates = standardMaterials.filter(
          (s) =>
            compareReleaseStandard(
              p,
              terms?.completionCriterion,
              s.read.standard,
              new Date(s.data.acceptedAt),
            ).length === 0,
        );
        if (candidates.length !== 1)
          fail("portable_material_standard_ambiguous");
        const s = candidates[0];
        standard = {
          sourceId: String(s.row.id),
          originalDigest: s.data.originalDigest,
          payloadDigest: s.data.payloadDigest,
          controlHash: hash(s.data.control),
        };
        signedReferences.set(`business_release_source:${row.id}`, {
          sourceId: row.id,
          originalDigest: data.originalDigest,
          payloadDigest: data.payloadDigest,
          issuerId: p.issuerId,
          keyId: p.keyId,
          claim: "release_original_obligation",
          target: p.target,
          member: p.member,
          termsHash: p.termsHash,
          originalResponsibleHash: p.originalResponsibleHash,
          effectiveAt: p.effectiveAt,
          principalId: release.principalId,
          criterionHash: release.criterionHash,
          satisfiedAt: release.satisfiedAt,
          conditionAnchors: release.evidence.map(
            ({ sourceId, revision, digest }) => ({
              sourceId,
              revision,
              digest,
            }),
          ),
          controls: data.controls,
          standard: {
            sourceId: s.row.id,
            originalDigest: s.data.originalDigest,
            payloadDigest: s.data.payloadDigest,
            control: s.data.control,
          },
        });
      }
      bindings.push(
        releaseMaterialBindingSchema.parse({
          purpose: "historical_issuer_material_roles_only",
          signatureKind: "issuer_attestation",
          sourceKind: "business",
          sourceId: row.id,
          sourceOwnerId: input.sourceOwnerId,
          scope: p.scope,
          issuerId: p.issuerId,
          keyId: p.keyId,
          member: p.member,
          target: p.target,
          originalDigest: data.originalDigest,
          payloadDigest: data.payloadDigest,
          issuerKeyHash: hash(key.publicKey),
          targetHistoryHash: target.hash,
          memberHistoryHash: member.hash,
          roles,
          ...(standard ? { standard } : {}),
        }),
      );
    }
  }
  let amendmentHistorySetHash: string | undefined;
  if (
    amendmentMode &&
    ((rows.pcl_acceptance_amendment_sources as unknown[]).length ||
      (rows.pcl_acceptance_amendment_effects as unknown[]).length)
  ) {
    const collected = await collectPortableAmendmentBindings(tx, {
      ...input,
      sources: rows.pcl_acceptance_amendment_sources as Record<
        string,
        unknown
      >[],
      effects: rows.pcl_acceptance_amendment_effects as Record<
        string,
        unknown
      >[],
      business: rows.pcl_handover_business_sources as Record<string, unknown>[],
      trustKey: issuerKey,
      bindRole: historicalRole,
      directoryMember,
    });
    bindings.push(...collected.bindings);
    for (const [k, v] of collected.references) signedReferences.set(k, v);
    amendmentHistorySetHash = collected.historySetHash;
  }
  // Original bodies and retained Memory references must close over each other.
  // Observation windows and controls are not promoted to current authority here.
  const references: unknown[] = [];
  for (const [table, expression, order] of [
    ["pcl_objects", "source_evidence", "id"],
    ["pcl_object_versions", "snapshot->'sourceEvidence'", "object_id,revision"],
  ] as const) {
    const list = (
      await tx.query<{ evidence: unknown }>(
        `SELECT ${expression} AS evidence FROM ${table} WHERE owner_id=$1 AND dataset_id=$2 ORDER BY ${order} LIMIT 4097`,
        [input.ownerId, input.datasetId],
      )
    ).rows;
    if (list.length > 4096) fail("portable_material_capacity", 413);
    references.push(list);
    if (Buffer.byteLength(JSON.stringify(references)) > 8 * 1024 * 1024)
      fail("portable_material_capacity", 413);
    for (const { evidence } of list) {
      if (evidence === null || evidence === undefined) continue;
      if (!Array.isArray(evidence)) fail("portable_material_reference_unbound");
      for (const value of evidence as unknown[]) {
        const result = sourceEvidenceSchema.safeParse(value);
        if (!result.success) fail("portable_material_reference_unbound");
        const ref = result.data!;
        if (
          ref.kind !== "business_source" &&
          (!roleConfiguration ||
            (ref.kind !== "standard_source" &&
              ref.kind !== "business_release_source" &&
              !(amendmentMode && ref.kind === "acceptance_amendment_source")))
        )
          fail("portable_material_domain_pending");
        const expected = signedReferences.get(`${ref.kind}:${ref.sourceId}`);
        if (
          !expected ||
          hash(expected) !==
            hash(
              Object.fromEntries(
                Object.keys(expected).map((k) => [
                  k,
                  (ref as unknown as Record<string, unknown>)[k],
                ]),
              ),
            )
        )
          fail("portable_material_reference_unbound");
      }
    }
  }
  return {
    policyVersion: personVersions
      ? ("portable-material-role-bindings-4" as const)
      : amendmentMode
        ? ("portable-material-role-bindings-3" as const)
        : roleConfiguration
          ? ("portable-material-role-bindings-2" as const)
          : ("portable-material-role-bindings-1" as const),
    bindings: bindings.sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
    ...(personVersions
      ? {
          personVersions: [...personVersions.used.values()].sort((a, b) =>
            hash(a).localeCompare(hash(b)),
          ),
        }
      : {}),
    sourceSetHash: hash({
      rows,
      histories: histories.sort(),
      references,
      ...(amendmentHistorySetHash ? { amendmentHistorySetHash } : {}),
      ...(personVersions
        ? { personVersions: [...personVersions.used.keys()].sort() }
        : {}),
    }),
    configurationHash: personVersions
      ? hash({
          keys,
          roleConfiguration,
          amendmentMode: "two-roles-v1",
          personVersions: versionEntries,
        })
      : amendmentMode
        ? hash({ keys, roleConfiguration, amendmentMode: "two-roles-v1" })
        : roleConfiguration
          ? hash({ keys, roleConfiguration })
          : hash(keys),
  };
}
