import {
  amendedPairShape,
  type AmendmentEffectRow,
} from "./acceptance-amendment-current";
import { compareAcceptanceAmendmentEffect } from "./acceptance-amendment-effect";
import { rebuildAmendmentHistory } from "./acceptance-amendment-history";
import type { AcceptanceAmendmentRecord } from "./acceptance-amendment-record";
import { readAcceptanceAmendmentMaterial } from "./acceptance-amendment-material";
import {
  validInterpretationCorrection,
  validCorrectionOrigin,
} from "./interpretation-correction";
import { controlledCorrectionPrior } from "./controlled-correction";
import {
  acceptanceEventSource,
  acceptedObligationShape,
  acceptedTerms,
  exactAcceptedObligation,
} from "./acceptance-effect";
import { releaseEventPair, exactReleasedSuccessor } from "./release-effect";
import { validateReleaseEvidenceMaterial } from "./release-evidence";
import { validateStandardEvidenceMaterial } from "./standard-evidence";
import { validateSourceEvidenceMaterial } from "./source-evidence";
import { handoverTermsHash } from "./handover-evidence";
import {
  handoverOriginalResponsibleHash,
  handoverReleaseCriterionHash,
} from "./handover-business-evidence";
import {
  validateStandardSourceData,
  readStandardOriginal,
  standardReplayKey,
} from "./standard-source-record";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
import {
  businessReceiptKey,
  validateBusinessSourceData,
} from "./business-source-record";
import { matchesHandoverReport } from "../../shared/future-handover";
import { matchesRequirementsReport } from "../../shared/future-requirements";
import { validateGroupUseArchive } from "./group-use-archive";
import { hash as contentHash } from "./common";
import { exactQuote } from "./mentions";
import type { EvidenceRef, MemoryRef } from "../../shared/context-layer";
import { hash } from "./common";
import { validateTextUnderstanding } from "./text-candidates";
import {
  legacyArchiveSchema,
  legacyBindingSchema,
  isRedactedLegacyArchive,
} from "./legacy-archive";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { PortableBundle, PortableFile } from "../../shared/portability";
import type { Database } from "../database";
import { DomainError } from "../core";
import { validPortableMemoryRecord, validPortableCapture } from "./memory";
import { validateTranscript, validateUnderstanding } from "./audio-provider";

export const groups = [
  "sources",
  "evidence",
  "memory",
  "journal",
  "proposals",
  "lifecycle",
  "processing",
  "policies",
  "aliases",
] as const;
export const nativeDescriptors = [
  ["pcl_heads", "policies", ["projection_turn", "audio_turn"]],
  ["pcl_captures", "sources", []],
  ["pcl_capture_versions", "sources", []],
  ["pcl_objects", "memory", []],
  ["pcl_object_versions", "memory", []],
  ["pcl_commits", "journal", []],
  ["pcl_idempotency", "aliases", []],
  ["pcl_tombstones", "lifecycle", []],
  ["pcl_audio", "sources", ["bytes", "lease_token", "lease_expires_at"]],
  ["pcl_audio_versions", "sources", []],
  ["pcl_audio_capture_links", "evidence", []],
  ["pcl_audio_memory_links", "evidence", []],
  ["pcl_audio_edits", "aliases", []],
  ["pcl_outcomes", "proposals", []],
  ["pcl_outcome_journal", "proposals", []],
  ["pcl_future_completions", "proposals", []],
  ["pcl_jobs", "processing", []],
  [
    "pcl_audio_work",
    "processing",
    ["run_token", "lease_expires_at", "queued_turn"],
  ],
  ["pcl_audio_invocations", "processing", ["run_token"]],
] as const;
export const descriptors = [
  ["pcl_acceptance_amendment_effects", "sources", []],
  ["pcl_acceptance_amendment_sources", "sources", []],
  ["pcl_handover_standard_sources", "sources", []],
  ["pcl_handover_business_sources", "sources", []],
  ...nativeDescriptors,
  ["pcl_legacy_records", "evidence", []],
  ["pcl_legacy_origin_bindings", "aliases", []],
  ["pcl_text_interpretations", "evidence", []],
  [
    "pcl_text_work",
    "processing",
    ["run_token", "lease_expires_at", "queued_turn"],
  ],
  ["pcl_text_invocations", "processing", []],
] as const;
export type Row = Record<string, unknown>;
export interface PortableRecord {
  type: string;
  data: Row;
}
export interface Limits {
  maxRecords: number;
  metadataBytes: number;
  mediaBytes: number;
}
export const fileLimit = 1048576;
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const pathSchema = z
  .string()
  .regex(
    /^(records\/(sources|evidence|memory|journal|proposals|lifecycle|processing|policies|aliases)-[0-9]{4}\.ndjson|media\/[0-9a-f-]{36})$/,
  );
const baseManifestSchema = z.strictObject({
  format: z.literal("personal-context-layer"),
  format_version: z.literal(1),
  schema_version: z.literal(13),
  exporter: z.literal("pcl-bounded-export-1"),
  packageId: z.string().uuid(),
  originInstance: z.string().uuid(),
  ownerPortabilityId: z.string().uuid(),
  exportedAt: z.iso.datetime(),
  head: z.strictObject({
    sequence: z.number().int().nonnegative(),
    lifecycleRevision: z.number().int().nonnegative(),
  }),
  completeness: z.literal("complete_snapshot"),
  restoreCapability: z.literal("isolated_only"),
  policies: z.strictObject({
    projector: z.literal("stage-e2-2"),
    audio: z.literal("audio-v3"),
    runtime: z.literal("descriptions_only"),
  }),
  files: z
    .array(
      z.strictObject({
        path: pathSchema,
        bytes: z.number().int().nonnegative(),
        sha256: digestSchema,
        records: z.number().int().nonnegative(),
      }),
    )
    .max(256),
  counts: z.record(z.string(), z.number().int().nonnegative()),
});
const restrictionSchema = z.strictObject({
  entityType: z.enum(["source", "item"]),
  entityId: z.string().min(1).max(160),
  invalidThroughRevision: z.number().int().nonnegative(),
  deleted: z.boolean(),
  ledgerRevision: z.number().int().nonnegative(),
  recordedAt: z.iso.datetime(),
});
export const manifestSchema = z.discriminatedUnion("format_version", [
  baseManifestSchema,
  baseManifestSchema.extend({
    format_version: z.literal(2),
    schema_version: z.union([
      z.literal(17),
      z.literal(18),
      z.literal(19),
      z.literal(20),
      z.literal(21),
      z.literal(22),
      z.literal(23),
      z.literal(24),
      z.literal(25),
      z.literal(26),
      z.literal(27),
      z.literal(28),
      z.literal(29),
      z.literal(30),
      z.literal(31),
      z.literal(32),
      z.literal(33),
    ]),
    policies: baseManifestSchema.shape.policies.extend({
      projector: z.enum([
        "stage-e2-2",
        "stage-e2-3",
        "stage-e2-4",
        "stage-e2-5",
        "stage-e2-6",
        "stage-e2-7",
        "stage-e2-8",
        "stage-e2-9",
        "stage-e2-10",
        "stage-e2-11",
        "stage-e2-12",
        "stage-e2-13",
        "stage-e2-14",
        "stage-e2-15",
      ]),
    }),
    exporter: z.literal("pcl-bounded-export-2"),
    legacyLifecycle: z.strictObject({
      authority: z.literal("snapshot_description_only"),
      revision: z.number().int().nonnegative(),
      restrictions: z.array(restrictionSchema).max(1000),
    }),
  }),
]);
export type Manifest = z.infer<typeof manifestSchema>;
/** Versioned envelopes cannot declare later runtime or evidence descriptors. */
export function descriptorsForManifest(manifest: Manifest) {
  if (manifest.format_version === 1) return nativeDescriptors;
  return descriptors.filter(
    (d) =>
      (manifest.schema_version >= 33 ||
        d[0] !== "pcl_acceptance_amendment_effects") &&
      (manifest.schema_version >= 32 ||
        d[0] !== "pcl_acceptance_amendment_sources") &&
      (manifest.schema_version >= 27 ||
        d[0] !== "pcl_handover_standard_sources") &&
      (manifest.schema_version >= 26 ||
        d[0] !== "pcl_handover_business_sources") &&
      (manifest.schema_version !== 17 || d[0] !== "pcl_text_interpretations") &&
      (manifest.schema_version >= 19 ||
        !["pcl_text_work", "pcl_text_invocations"].includes(d[0])),
  );
}

export function invalid(code = "portable_package_invalid"): never {
  throw new DomainError(400, "恢复包不完整或不兼容，请使用原始完整包。", code);
}
export function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
export function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}
export function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return invalid();
  }
}
export function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(decode(bytes));
  } catch {
    return invalid();
  }
}
export async function columns(db: Database): Promise<Map<string, Set<string>>> {
  const result = await db.query<{ table_name: string; column_name: string }>(
    "SELECT table_name,column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=ANY($1::text[]) ORDER BY table_name,ordinal_position",
    [descriptors.map((d) => d[0])],
  );
  const all = new Map<string, Set<string>>();
  for (const [table, , removed] of descriptors)
    all.set(
      table,
      new Set(
        result.rows
          .filter(
            (r) =>
              r.table_name === table &&
              !["owner_id", "dataset_id", ...removed].includes(r.column_name),
          )
          .map((r) => r.column_name),
      ),
    );
  return all;
}
export function splitRecords(records: PortableRecord[]): PortableFile[] {
  const files: PortableFile[] = [];
  for (const group of groups) {
    let parts: Uint8Array[] = [];
    let size = 0;
    let index = 1;
    const flush = () => {
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const part of parts) {
        bytes.set(part, at);
        at += part.byteLength;
      }
      files.push({
        path: `records/${group}-${String(index++).padStart(4, "0")}.ndjson`,
        bytes,
      });
      parts = [];
      size = 0;
    };
    for (const record of records.filter(
      (r) => descriptors.find((d) => d[0] === r.type)?.[1] === group,
    )) {
      const part = new TextEncoder().encode(JSON.stringify(record) + "\n");
      if (part.byteLength > fileLimit) invalid("portable_record_too_large");
      if (size + part.byteLength > fileLimit) flush();
      parts.push(part);
      size += part.byteLength;
    }
    flush();
  }
  return files;
}
export function parseBundle(
  input: PortableBundle,
  limits: Limits,
): {
  manifest: Manifest;
  records: PortableRecord[];
  files: Map<string, Uint8Array>;
  digest: string;
} {
  if (
    !input ||
    Object.keys(input).join() !== "files" ||
    !Array.isArray(input.files) ||
    input.files.length > 257
  )
    invalid();
  const files = new Map<string, Uint8Array>();
  let metadata = 0;
  let media = 0;
  for (const f of input.files) {
    if (
      !f ||
      Object.keys(f).sort().join() !== "bytes,path" ||
      !(f.bytes instanceof Uint8Array) ||
      typeof f.path !== "string" ||
      files.has(f.path)
    )
      invalid();
    if (f.path !== "manifest.json" && !pathSchema.safeParse(f.path).success)
      invalid();
    if (f.path.startsWith("media/")) media += f.bytes.byteLength;
    else {
      if (f.bytes.byteLength > fileLimit) invalid();
      metadata += f.bytes.byteLength;
    }
    if (metadata > limits.metadataBytes || media > limits.mediaBytes)
      invalid("portable_limit_exceeded");
    files.set(f.path, new Uint8Array(f.bytes));
  }
  const bytes = files.get("manifest.json");
  if (!bytes) invalid();
  const parsed = manifestSchema.safeParse(json(bytes));
  if (!parsed.success) invalid();
  const manifest = parsed.data;
  const permitted = descriptorsForManifest(manifest);
  if (
    manifest.files.length + 1 !== files.size ||
    new Set(manifest.files.map((f) => f.path)).size !== manifest.files.length
  )
    invalid();
  const records: PortableRecord[] = [];
  const counts: Record<string, number> = {};
  for (const item of manifest.files) {
    const data = files.get(item.path);
    if (!data || data.byteLength !== item.bytes || sha(data) !== item.sha256)
      invalid();
    let n = 0;
    if (item.path.startsWith("records/")) {
      const text = decode(data);
      if (text && !text.endsWith("\n")) invalid();
      for (const line of text ? text.slice(0, -1).split("\n") : []) {
        if (!line) invalid();
        let row: PortableRecord;
        try {
          row = JSON.parse(line);
        } catch {
          invalid();
        }
        if (!row || typeof row !== "object") invalid();
        const d = permitted.find((d) => d[0] === row.type);
        if (
          !row ||
          Object.keys(row).sort().join() !== "data,type" ||
          !d ||
          !item.path.startsWith(`records/${d[1]}-`) ||
          !row.data ||
          Array.isArray(row.data) ||
          typeof row.data !== "object"
        )
          invalid();
        records.push(row);
        n++;
        counts[row.type] = (counts[row.type] ?? 0) + 1;
        if (records.length > limits.maxRecords)
          invalid("portable_limit_exceeded");
      }
    } else if (item.records !== 0) invalid();
    if (n !== item.records) invalid();
  }
  for (const group of groups)
    if (!manifest.files.some((f) => f.path.startsWith(`records/${group}-`)))
      invalid();
  if (manifest.format_version === 2) {
    if (
      records.length + manifest.legacyLifecycle.restrictions.length >
      limits.maxRecords
    )
      invalid("portable_limit_exceeded");
    const restrictionIds = new Set<string>();
    for (const restriction of manifest.legacyLifecycle.restrictions) {
      const key = `${restriction.entityType}:${restriction.entityId}`;
      if (
        restrictionIds.has(key) ||
        restriction.ledgerRevision > manifest.legacyLifecycle.revision
      )
        invalid();
      restrictionIds.add(key);
    }
  }
  for (const [type] of permitted) counts[type] ??= 0;
  if (
    JSON.stringify(Object.entries(counts).sort()) !==
    JSON.stringify(Object.entries(manifest.counts).sort())
  )
    invalid();
  return { manifest, records, files, digest: sha(bytes) };
}

/** Validate exact versions and quotes, including references nested in structured terms. */
export function validateClosure(
  records: PortableRecord[],
  files: Map<string, Uint8Array>,
  manifest: Manifest,
) {
  const rows = (type: string) =>
    records.filter((r) => r.type === type).map((r) => r.data);
  const captures = new Map(
    rows("pcl_capture_versions").map((r) => [
      `${r.capture_id}@${r.revision}`,
      r,
    ]),
  );
  const memories = new Map(
    rows("pcl_object_versions").map((r) => [`${r.object_id}@${r.revision}`, r]),
  );
  if (
    captures.size !== rows("pcl_capture_versions").length ||
    memories.size !== rows("pcl_object_versions").length
  )
    invalid();
  const current = new Map(rows("pcl_objects").map((r) => [r.id, r]));
  const currentCaptures = new Map(rows("pcl_captures").map((r) => [r.id, r]));
  if (
    current.size !== rows("pcl_objects").length ||
    currentCaptures.size !== rows("pcl_captures").length
  )
    invalid();
  if (
    manifest.schema_version < 29 &&
    rows("pcl_tombstones").some((r) => r.entity_kind === "standard_source")
  )
    invalid();
  const tombstones = new Set(
    rows("pcl_tombstones").map((r) => `${r.entity_kind}:${r.entity_id}`),
  );
  for (const [table, versionTable, key] of [
    ["pcl_captures", "pcl_capture_versions", "capture_id"],
    ["pcl_objects", "pcl_object_versions", "object_id"],
    ["pcl_audio", "pcl_audio_versions", "audio_id"],
  ]) {
    for (const row of rows(table)) {
      const revisions = rows(versionTable)
        .filter((v) => v[key] === row.id)
        .map((v) => Number(v.revision))
        .sort((a, b) => a - b);
      if (
        revisions.length !== row.revision ||
        revisions.some((r, index) => r !== index + 1)
      )
        invalid();
    }
  }
  function refs(
    value: unknown,
    scope: unknown,
    depth = 0,
    historicalCorrection = false,
  ) {
    if (depth > 32) invalid();
    if (!value || typeof value !== "object") return;
    const ref = value as Row;
    if (
      historicalCorrection &&
      "objectId" in ref &&
      "revision" in ref &&
      !current.has(ref.objectId) &&
      tombstones.has(`memory:${ref.objectId}`)
    )
      return;
    if ("textRange" in ref && manifest.schema_version < 21) invalid();
    if ("captureId" in ref && "revision" in ref) {
      const capture = captures.get(`${ref.captureId}@${ref.revision}`);
      const data = capture?.data as Row | undefined;
      if (
        !data ||
        data.scope !== scope ||
        ("quote" in ref &&
          (typeof ref.quote !== "string" ||
            !ref.quote ||
            typeof data.text !== "string" ||
            !exactQuote(data.text, ref as unknown as EvidenceRef)))
      )
        invalid();
    }
    if (
      "objectId" in ref &&
      "revision" in ref &&
      current.get(ref.objectId)?.scope !== scope
    )
      invalid();
    if (
      "objectId" in ref &&
      "revision" in ref &&
      !memories.has(`${ref.objectId}@${ref.revision}`)
    )
      invalid();
    for (const child of Object.values(value))
      refs(child, scope, depth + 1, historicalCorrection);
  }
  for (const row of rows("pcl_object_versions")) {
    const snapshot = row.snapshot as Row;
    if (
      !snapshot ||
      snapshot.id !== row.object_id ||
      snapshot.revision !== row.revision ||
      snapshot.scope !== current.get(row.object_id)?.scope
    )
      invalid();
    if (
      !validPortableMemoryRecord(snapshot) ||
      !Array.isArray(snapshot.sourceRefs) ||
      !Array.isArray(snapshot.derivedFrom)
    )
      invalid();
    const correctionPayload =
      snapshot.payload as import("../../shared/context-layer").MemoryPayload;
    if (
      correctionPayload.kind === "event" &&
      correctionPayload.interpretationCorrection
    ) {
      const c = correctionPayload.interpretationCorrection,
        record =
          snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
        history = [c.future, c.evidence, c.original].flatMap((r) => {
          const old = memories.get(`${r.objectId}@${r.revision}`)?.snapshot as
            import("../../shared/context-layer").MemoryRecord | undefined;
          if (!old && !tombstones.has(`memory:${r.objectId}`)) invalid();
          return old ? [old] : [];
        });
      if (
        manifest.schema_version < 31 ||
        !["stage-e2-13", "stage-e2-14", "stage-e2-15"].includes(
          manifest.policies.projector,
        ) ||
        !validInterpretationCorrection(record) ||
        !validCorrectionOrigin(c, String(snapshot.scope), history)
      )
        invalid();
      const source = (
          snapshot.sourceRefs as import("../../shared/context-layer").EvidenceRef[]
        )[0],
        capture = captures.get(`${source.captureId}@${source.revision}`)
          ?.data as Row | undefined;
      if (
        !capture ||
        capture.text !== correctionPayload.text ||
        capture.speaker !== "user"
      )
        invalid();
      const rawRow = rows("pcl_handover_business_sources").find(
        (r) => r.id === c.sourceId,
      );
      if (!rawRow && !tombstones.has(`business_source:${c.sourceId}`))
        invalid();
      if (
        rawRow &&
        (rawRow.scope !== snapshot.scope ||
          validateBusinessSourceData(rawRow.data).originalDigest !==
            c.originalDigest)
      )
        invalid();
      for (const r of [c.future, c.evidence]) {
        const old = current.get(r.objectId);
        if (old && (old.revision !== r.revision || old.superseded !== true))
          invalid();
      }
    }
    const evidence = snapshot.sourceEvidence as
      import("../../shared/context-layer").SourceEvidenceRef[] | undefined;
    if (evidence) {
      if (
        manifest.schema_version < 28 ||
        ![
          "stage-e2-9",
          "stage-e2-10",
          "stage-e2-11",
          "stage-e2-12",
          "stage-e2-13",
          "stage-e2-14",
          "stage-e2-15",
        ].includes(manifest.policies.projector) ||
        (snapshot.payload as Row).kind !== "event" ||
        (snapshot.payload as Row).attribution !== "other" ||
        (snapshot.sourceRefs as unknown[]).length
      )
        invalid();
      for (const source of evidence) {
        if (source.kind === "acceptance_amendment_source") {
          if (
            manifest.schema_version < 33 ||
            !["stage-e2-14", "stage-e2-15"].includes(
              manifest.policies.projector,
            )
          )
            invalid();
          const prior = memories.get(`${source.query.future.objectId}@1`)
            ?.snapshot as unknown as
            import("../../shared/context-layer").MemoryRecord | undefined;
          const next = memories.get(`${source.query.successor.objectId}@2`)
            ?.snapshot as unknown as
            import("../../shared/context-layer").MemoryRecord | undefined;
          if (prior && next) {
            if (
              !amendedPairShape(
                next,
                snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
                prior,
              )
            )
              invalid();
          } else if (
            !tombstones.has(`amendment_effect:${snapshot.id}`) ||
            (!prior &&
              !tombstones.has(`memory:${source.query.future.objectId}`)) ||
            (!next &&
              !tombstones.has(`memory:${source.query.successor.objectId}`))
          )
            invalid();
          if (
            !rows("pcl_acceptance_amendment_effects").some(
              (r) => r.id === snapshot.id,
            ) &&
            !tombstones.has(`amendment_effect:${snapshot.id}`)
          )
            invalid();
          continue;
        }
        if (
          source.kind === "business_source" &&
          !acceptanceEventSource(
            snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
          )
        )
          invalid();
        if (source.kind === "business_release_source") {
          const pair = releaseEventPair(
            snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
          );
          if (
            manifest.schema_version < 30 ||
            ![
              "stage-e2-11",
              "stage-e2-12",
              "stage-e2-13",
              "stage-e2-14",
              "stage-e2-15",
            ].includes(manifest.policies.projector) ||
            !pair ||
            Date.parse(source.validUntil) <= Date.parse(source.observedAt) ||
            Date.parse(source.validUntil) - Date.parse(source.observedAt) >
              30000 ||
            Date.parse(source.validUntil) >
              Date.parse(pair.standard.validUntil) ||
            Date.parse(source.observedAt) < Date.parse(source.satisfiedAt) ||
            Date.parse(source.observedAt) < Date.parse(source.effectiveAt)
          )
            invalid();
          const business = rows("pcl_handover_business_sources").find(
              (r) => r.id === source.sourceId,
            ),
            standard = rows("pcl_handover_standard_sources").find(
              (r) => r.id === pair.standard.sourceId,
            );
          if (
            !business &&
            !tombstones.has(`business_source:${source.sourceId}`)
          )
            invalid();
          if (
            !standard &&
            !tombstones.has(`standard_source:${pair.standard.sourceId}`)
          )
            invalid();
          try {
            if (business && standard)
              validateReleaseEvidenceMaterial(
                source,
                business.data,
                pair.standard,
                standard.data,
                (business.data as { binding: { ownerId: string } }).binding
                  .ownerId,
                String(snapshot.scope),
              );
            else {
              if (standard)
                validateStandardEvidenceMaterial(
                  pair.standard,
                  standard.data,
                  readStandardOriginal(
                    validateStandardSourceData(standard.data),
                    new Date(
                      (standard.data as { acceptedAt: string }).acceptedAt,
                    ),
                  ).query.ownerId,
                  String(snapshot.scope),
                );
              if (business) {
                const data = validateBusinessSourceData(business.data),
                  p = readHandoverBusinessReceipt(
                    Buffer.from(data.originalBase64, "base64"),
                  ).receipt.payload,
                  r = p.originalRelease;
                if (
                  !r ||
                  source.originalDigest !== data.originalDigest ||
                  source.payloadDigest !== data.payloadDigest ||
                  source.issuerId !== p.issuerId ||
                  source.keyId !== p.keyId ||
                  source.termsHash !== p.termsHash ||
                  source.originalResponsibleHash !==
                    p.originalResponsibleHash ||
                  hash(source.target) !== hash(p.target) ||
                  hash(source.member) !== hash(p.member) ||
                  source.effectiveAt !== p.effectiveAt ||
                  source.principalId !== r.principalId ||
                  source.satisfiedAt !== r.satisfiedAt ||
                  source.criterionHash !== r.criterionHash ||
                  hash(source.conditionAnchors) !==
                    hash(
                      r.evidence.map(({ sourceId, revision, digest }) => ({
                        sourceId,
                        revision,
                        digest,
                      })),
                    ) ||
                  hash(source.controls) !== hash(data.controls) ||
                  Date.parse(source.validUntil) > Date.parse(p.expiresAt)
                )
                  invalid();
              }
            }
          } catch {
            invalid();
          }
          const target = memories.get(
              `${source.target.objectId}@${source.target.revision}`,
            )?.snapshot as
              import("../../shared/context-layer").MemoryRecord | undefined,
            member = memories.get(
              `${source.member.objectId}@${source.member.revision}`,
            )?.snapshot as
              import("../../shared/context-layer").MemoryRecord | undefined;
          if (!target || !member) {
            if (
              [source.target, source.member].some(
                (r) =>
                  !memories.has(`${r.objectId}@${r.revision}`) &&
                  !tombstones.has(`memory:${r.objectId}`),
              )
            )
              invalid();
          } else {
            const t =
              target.payload.kind === "future_item"
                ? target.payload.terms
                : undefined;
            if (
              target.payload.kind !== "future_item" ||
              target.payload.status !== "open" ||
              !t ||
              !t.responsible.entity ||
              t.responsible.basis?.group ||
              t.occurrenceStatus === "unresolved" ||
              !t.deliverable ||
              !t.completionCriterion ||
              handoverTermsHash(t) !== source.termsHash ||
              handoverOriginalResponsibleHash(t.responsible) !==
                source.originalResponsibleHash ||
              handoverReleaseCriterionHash(t.completionCriterion) !==
                pair.standard.completionCriterionHash ||
              !t.handoverBasis ||
              hash(t.handoverBasis.member) !== hash(source.member) ||
              t.handoverBasis.effectiveAt !== source.effectiveAt ||
              handoverReleaseCriterionHash(
                t.handoverBasis.releaseCondition ?? "",
              ) !== source.criterionHash ||
              member.payload.kind !== "entity" ||
              member.payload.entityType !== "person"
            )
              invalid();
          }
          continue;
        }
        if (source.kind === "standard_source") {
          const p = snapshot.payload as Row;
          if (
            !(
              manifest.schema_version >= 30 &&
              [
                "stage-e2-11",
                "stage-e2-12",
                "stage-e2-13",
                "stage-e2-14",
                "stage-e2-15",
              ].includes(manifest.policies.projector) &&
              releaseEventPair(
                snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
              )
            ) &&
            (evidence.length !== 1 ||
              p.title !== "受信来源的原责任解除标准声明" ||
              p.text !==
                "来源声明准确原义务的解除标准；不确认条件已满足、原责任解除、接手或完成。" ||
              p.occurredAt !== source.declaredAt)
          )
            invalid();
          if (
            manifest.schema_version < 29 ||
            ![
              "stage-e2-10",
              "stage-e2-11",
              "stage-e2-12",
              "stage-e2-13",
              "stage-e2-14",
              "stage-e2-15",
            ].includes(manifest.policies.projector) ||
            Date.parse(source.validUntil) <= Date.parse(source.observedAt) ||
            Date.parse(source.validUntil) - Date.parse(source.observedAt) >
              30000
          )
            invalid();
          const body = rows("pcl_handover_standard_sources").find(
            (r) => r.id === source.sourceId,
          );
          if (!body) {
            if (!tombstones.has(`standard_source:${source.sourceId}`))
              invalid();
          } else {
            try {
              const data = validateStandardSourceData(body.data),
                original = readStandardOriginal(
                  data,
                  new Date(data.acceptedAt),
                );
              validateStandardEvidenceMaterial(
                source,
                data,
                original.query.ownerId,
                String(snapshot.scope),
              );
            } catch {
              invalid();
            }
          }
          const dependencies = [source.target, source.member],
            at = (r: MemoryRef) =>
              memories.get(`${r.objectId}@${r.revision}`)?.snapshot as
                import("../../shared/context-layer").MemoryRecord | undefined;
          if (
            (snapshot.derivedFrom as MemoryRef[]).length !== 2 ||
            !dependencies.every((r) =>
              (snapshot.derivedFrom as MemoryRef[]).some(
                (d) => hash(d) === hash(r),
              ),
            )
          )
            invalid();
          const target = at(source.target),
            member = at(source.member);
          if (!target || !member) {
            if (
              dependencies.some(
                (r) => !at(r) && !tombstones.has(`memory:${r.objectId}`),
              )
            )
              invalid();
          } else {
            const t =
              target.payload.kind === "future_item"
                ? target.payload.terms
                : undefined;
            if (
              target.payload.kind !== "future_item" ||
              target.payload.status !== "open" ||
              !t ||
              handoverTermsHash(t) !== source.termsHash ||
              handoverOriginalResponsibleHash(t.responsible) !==
                source.originalResponsibleHash ||
              !t.completionCriterion ||
              handoverReleaseCriterionHash(t.completionCriterion) !==
                source.completionCriterionHash ||
              !t.handoverBasis ||
              hash(t.handoverBasis.member) !== hash(source.member) ||
              t.handoverBasis.effectiveAt !== source.effectiveAt ||
              handoverReleaseCriterionHash(
                t.handoverBasis.releaseCondition ?? "",
              ) !== source.releaseCriterionHash ||
              member.payload.kind !== "entity" ||
              member.payload.entityType !== "person"
            )
              invalid();
          }
          continue;
        }
        const body = rows("pcl_handover_business_sources").find(
          (r) => r.id === source.sourceId,
        );
        if (!body) {
          if (!tombstones.has(`business_source:${source.sourceId}`)) invalid();
        } else {
          try {
            validateSourceEvidenceMaterial(
              source,
              body.data,
              (body.data as { binding: { ownerId: string } }).binding.ownerId,
              String(snapshot.scope),
            );
          } catch {
            invalid();
          }
        }
        const has = (r: MemoryRef) =>
          (snapshot.derivedFrom as MemoryRef[]).some(
            (d) => hash(d) === hash(r),
          );
        const at = (r: MemoryRef) =>
          memories.get(`${r.objectId}@${r.revision}`)?.snapshot as
            import("../../shared/context-layer").MemoryRecord | undefined;
        const target = at(source.target),
          member = at(source.member),
          different = at(source.differentDecision);
        if (
          ![source.target, source.member, source.differentDecision].every(has)
        )
          invalid();
        if (!target || !member || !different) {
          if (
            [source.target, source.member, source.differentDecision].some(
              (r) => !at(r) && !tombstones.has(`memory:${r.objectId}`),
            )
          )
            invalid();
        } else {
          if (
            target.payload.kind !== "future_item" ||
            !target.payload.terms ||
            target.payload.status !== "open" ||
            handoverTermsHash(target.payload.terms) !== source.termsHash ||
            handoverOriginalResponsibleHash(
              target.payload.terms.responsible,
            ) !== source.originalResponsibleHash ||
            !target.payload.terms.handoverBasis ||
            hash(target.payload.terms.handoverBasis.member) !==
              hash(source.member) ||
            target.payload.terms.handoverBasis.effectiveAt !==
              source.effectiveAt ||
            member.payload.kind !== "entity" ||
            member.payload.entityType !== "person" ||
            different.payload.kind !== "identity_decision" ||
            different.payload.relation !== "different_from" ||
            different.payload.status !== "active" ||
            ![source.member, target.payload.terms.responsible.entity].every(
              (r) =>
                r &&
                different.payload.kind === "identity_decision" &&
                different.payload.members.some(
                  (d) => d.objectId === r.objectId && d.revision === r.revision,
                ),
            )
          )
            invalid();
        }
      }
    }
    const payload = snapshot.payload as Row;
    const release = payload.release as
      import("../../shared/context-layer").ObligationRelease | undefined;
    if (release || payload.status === "released") {
      if (
        manifest.schema_version < 30 ||
        ![
          "stage-e2-11",
          "stage-e2-12",
          "stage-e2-13",
          "stage-e2-14",
          "stage-e2-15",
        ].includes(manifest.policies.projector) ||
        payload.kind !== "future_item" ||
        !release ||
        payload.status !== "released"
      )
        invalid();
      const original = memories.get(
          `${release.original.objectId}@${release.original.revision}`,
        )?.snapshot as
          import("../../shared/context-layer").MemoryRecord | undefined,
        event = memories.get(
          `${release.evidence.objectId}@${release.evidence.revision}`,
        )?.snapshot as
          import("../../shared/context-layer").MemoryRecord | undefined;
      if (
        !original ||
        !event ||
        !exactReleasedSuccessor(
          snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
          original,
          event,
        )
      )
        invalid();
    }
    if (payload.amendment) {
      if (
        manifest.schema_version < 33 ||
        !["stage-e2-14", "stage-e2-15"].includes(manifest.policies.projector) ||
        payload.kind !== "future_item"
      )
        invalid();
      const a =
        payload.amendment as import("./acceptance-amendment-evidence-schema").ObligationAmendment;
      const prior = memories.get(`${a.prior.objectId}@${a.prior.revision}`)
        ?.snapshot as unknown as
        import("../../shared/context-layer").MemoryRecord | undefined;
      const event = memories.get(
        `${a.evidence.objectId}@${a.evidence.revision}`,
      )?.snapshot as unknown as
        import("../../shared/context-layer").MemoryRecord | undefined;
      if (prior && event) {
        if (
          !amendedPairShape(
            snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
            event,
            prior,
          )
        )
          invalid();
      } else if (
        (!prior && !tombstones.has(`memory:${a.prior.objectId}`)) ||
        (!event && !tombstones.has(`memory:${a.evidence.objectId}`)) ||
        !tombstones.has(`amendment_effect:${a.evidence.objectId}`)
      )
        invalid();
    }
    const acceptance = payload.acceptance as
      import("../../shared/context-layer").ObligationAcceptance | undefined;
    if (acceptance && !payload.amendment) {
      if (
        manifest.schema_version < 28 ||
        payload.kind !== "future_item" ||
        ![
          "stage-e2-9",
          "stage-e2-10",
          "stage-e2-11",
          "stage-e2-12",
          "stage-e2-13",
          "stage-e2-14",
          "stage-e2-15",
        ].includes(manifest.policies.projector)
      )
        invalid();
      const event = memories.get(
        `${acceptance.evidence.objectId}@${acceptance.evidence.revision}`,
      )?.snapshot as
        import("../../shared/context-layer").MemoryRecord | undefined;
      if (
        !acceptedObligationShape(
          snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
          event,
        )
      )
        invalid();
      const source = event?.sourceEvidence?.[0];
      if (!event) {
        if (!tombstones.has(`memory:${acceptance.evidence.objectId}`))
          invalid();
      } else if (
        event.sourceEvidence?.length !== 1 ||
        !source ||
        source.kind !== "business_source" ||
        hash(source.target) !== hash(acceptance.original) ||
        hash(source.member) !== hash(acceptance.member) ||
        hash(source.differentDecision) !== hash(acceptance.differentDecision) ||
        source.effectiveAt !== acceptance.effectiveAt ||
        ![
          acceptance.evidence,
          acceptance.original,
          acceptance.member,
          acceptance.differentDecision,
        ].every((r) =>
          (snapshot.derivedFrom as MemoryRef[]).some(
            (d) => hash(d) === hash(r),
          ),
        )
      )
        invalid();
      const t = payload.terms as
        import("../../shared/context-layer").FutureTerms | undefined;
      const original = memories.get(
        `${acceptance.original.objectId}@${acceptance.original.revision}`,
      )?.snapshot as
        import("../../shared/context-layer").MemoryRecord | undefined;
      if (original?.payload.kind === "future_item" && original.payload.terms) {
        if (
          event &&
          !exactAcceptedObligation(
            snapshot as unknown as import("../../shared/context-layer").MemoryRecord,
            original,
            event,
          )
        )
          invalid();

        const expected = acceptedTerms(
          original.payload.terms,
          acceptance.member,
        );
        if (
          hash(t) !== hash(expected) ||
          payload.subject !== original.payload.subject ||
          payload.value !== original.payload.value ||
          payload.dueAt !== original.payload.dueAt ||
          payload.lineage
        )
          invalid();
      } else if (!tombstones.has(`memory:${acceptance.original.objectId}`))
        invalid();
      if (
        !t ||
        hash(t.responsible.entity) !==
          hash({ type: "member_ref", ...acceptance.member }) ||
        t.responsible.attribution !== "other" ||
        t.responsible.basis ||
        t.handoverBasis ||
        t.requirementsBasis ||
        t.changeAuthority !== "unresolved" ||
        t.completionEvidence !== "unresolved" ||
        payload.status !== "open" ||
        payload.completion
      )
        invalid();
    }

    const terms = (
      payload.kind === "future_item"
        ? payload.terms
        : payload.kind === "future_change"
          ? payload.proposedTerms
          : payload.kind === "assertion"
            ? (payload.futureProposal as Row | undefined)?.terms
            : undefined
    ) as Row | undefined;
    const responsibility = terms?.responsible as Row | undefined;
    const basis = responsibility?.basis as
      | import("../../shared/future-responsibility").FutureResponsibilityBasis
      | undefined;
    if (basis) {
      if (
        manifest.schema_version < 23 ||
        ![
          "stage-e2-6",
          "stage-e2-7",
          "stage-e2-8",
          "stage-e2-9",
          "stage-e2-10",
          "stage-e2-11",
          "stage-e2-12",
          "stage-e2-13",
          "stage-e2-14",
          "stage-e2-15",
        ].includes(manifest.policies.projector)
      )
        invalid();
      const deps = snapshot.derivedFrom as MemoryRef[];
      const has = (r: MemoryRef) =>
        deps.some(
          (d) => d.objectId === r.objectId && d.revision === r.revision,
        );
      const recordAt = (r: MemoryRef) =>
        memories.get(`${r.objectId}@${r.revision}`)?.snapshot as
          Row | undefined;
      const binding = recordAt(basis.mention),
        report = recordAt(basis.decisionEvent);
      const bindingPayload = binding?.payload as Row | undefined;
      const reportPayload = report?.payload as Row | undefined;
      if (
        !has(basis.mention) ||
        !has(basis.decisionEvent) ||
        bindingPayload?.kind !== "mention_binding" ||
        bindingPayload.status !== "active" ||
        bindingPayload.entityType !== "person" ||
        reportPayload?.kind !== "event" ||
        reportPayload.attribution !== "user" ||
        (!terms?.requirementsBasis &&
          (terms?.changeAuthority !== "unresolved" ||
            terms.completionEvidence !== "unresolved"))
      )
        invalid();
      const reportSources = report!.sourceRefs as EvidenceRef[];
      const reportCapture = captures.get(
        `${reportSources[0]?.captureId}@${reportSources[0]?.revision}`,
      )?.data as Row | undefined;
      if (
        reportSources.length !== 1 ||
        (report!.derivedFrom as MemoryRef[]).length ||
        reportSources[0].quote !== reportPayload!.text ||
        reportCapture?.text !== reportPayload!.text ||
        (
          captures.get(
            `${reportSources[0].captureId}@${reportSources[0].revision}`,
          )?.data as Row
        )?.speaker !== "user"
      )
        invalid();
      if (basis.group) {
        const use = recordAt(basis.group.use)?.payload as Row | undefined;
        const member = bindingPayload!.target as MemoryRef;
        if (
          basis.group.reference.members.some((r) => {
            const p = recordAt(r)?.payload as Row | undefined;
            return p?.kind !== "entity" || p.entityType !== "person";
          }) ||
          !has(basis.group.use) ||
          use?.kind !== "group_use" ||
          use.status !== "active" ||
          contentHash(use.reference) !== contentHash(basis.group.reference) ||
          !basis.group.reference.members.some(
            (r) =>
              r.objectId === member.objectId && r.revision === member.revision,
          ) ||
          responsibility!.entity !== null ||
          responsibility!.attribution !== "unresolved"
        )
          invalid();
      } else if (
        contentHash(responsibility!.entity) !==
          contentHash(bindingPayload!.target) ||
        responsibility!.attribution !== "other"
      )
        invalid();
      if (payload.kind === "assertion") invalid();
      if (payload.kind === "future_change") {
        const original = recordAt(payload.target as MemoryRef)?.payload as
          Row | undefined;
        const originalTerms = original?.terms as Row | undefined;
        if (
          contentHash(
            (originalTerms?.responsible as Row | undefined)?.basis ?? null,
          ) !== contentHash(basis)
        )
          invalid();
      }
      // The earliest correction must originate in the prior item's evidence, not in a newly added unrelated mention.
      const priorRef = (payload.lineage as Row | undefined)?.prior as
        MemoryRef | undefined;
      if (payload.kind === "future_item") {
        if (!priorRef) invalid();
        const prior = recordAt(priorRef);
        const priorTerms = (prior?.payload as Row | undefined)?.terms as
          Row | undefined;
        const priorBasis = (priorTerms?.responsible as Row | undefined)?.basis;
        if (contentHash(priorBasis ?? null) !== contentHash(basis)) {
          const visited = new Set<string>();
          const mention = bindingPayload!.mention as EvidenceRef;
          let found = false;
          const visit = (r: Row, depth: number) => {
            const key = `${r.id}@${r.revision}`;
            if (visited.has(key)) return;
            if (depth > 32 || visited.size >= 512) invalid();
            visited.add(key);
            if (
              (r.sourceRefs as EvidenceRef[]).some(
                (s) =>
                  s.captureId === mention.captureId &&
                  s.revision === mention.revision,
              )
            )
              found = true;
            for (const dependency of r.derivedFrom as MemoryRef[]) {
              const dependencyRecord = recordAt(dependency);
              if (!dependencyRecord) invalid();
              visit(dependencyRecord!, depth + 1);
            }
          };
          if (!prior) invalid();
          visit(prior!, 0);
          if (!found) invalid();
        }
      }
    }
    const handoverBasis = terms?.handoverBasis as
      import("../../shared/future-handover").FutureHandoverBasis | undefined;
    if (handoverBasis) {
      if (
        manifest.schema_version < 25 ||
        ![
          "stage-e2-8",
          "stage-e2-9",
          "stage-e2-10",
          "stage-e2-11",
          "stage-e2-12",
          "stage-e2-13",
          "stage-e2-14",
          "stage-e2-15",
        ].includes(manifest.policies.projector) ||
        payload.kind === "assertion" ||
        terms?.occurrenceStatus === "unresolved"
      )
        invalid();
      const deps = snapshot.derivedFrom as MemoryRef[],
        report = memories.get(
          `${handoverBasis.decisionEvent.objectId}@${handoverBasis.decisionEvent.revision}`,
        )?.snapshot as Row | undefined,
        member = memories.get(
          `${handoverBasis.member.objectId}@${handoverBasis.member.revision}`,
        )?.snapshot as Row | undefined,
        p = report?.payload as Row | undefined,
        sources = report?.sourceRefs as EvidenceRef[] | undefined,
        source = sources?.[0],
        capture = source
          ? (captures.get(`${source.captureId}@${source.revision}`)?.data as
              Row | undefined)
          : undefined;
      if (
        !deps.some(
          (d) =>
            d.objectId === handoverBasis.member.objectId &&
            d.revision === handoverBasis.member.revision,
        ) ||
        !deps.some(
          (d) =>
            d.objectId === handoverBasis.decisionEvent.objectId &&
            d.revision === handoverBasis.decisionEvent.revision,
        ) ||
        (member?.payload as Row | undefined)?.kind !== "entity" ||
        (member?.payload as Row | undefined)?.entityType !== "person" ||
        p?.kind !== "event" ||
        p.attribution !== "user" ||
        (report!.derivedFrom as MemoryRef[]).length ||
        sources?.length !== 1 ||
        source?.quote !== p.text ||
        capture?.text !== p.text ||
        capture?.speaker !== "user" ||
        !matchesHandoverReport(handoverBasis, p.text as string)
      )
        invalid();
      if (payload.kind === "future_change") {
        const prior = memories.get(
          `${(payload.target as MemoryRef).objectId}@${(payload.target as MemoryRef).revision}`,
        )?.snapshot as Row | undefined;
        if (
          contentHash(
            ((prior?.payload as Row | undefined)?.terms as Row | undefined)
              ?.handoverBasis ?? null,
          ) !== contentHash(handoverBasis)
        )
          invalid();
      } else if (payload.kind === "future_item") {
        const priorRef = (payload.lineage as Row | undefined)?.prior as
          MemoryRef | undefined;
        if (!priorRef) invalid();
        const prior = memories.get(
            `${priorRef!.objectId}@${priorRef!.revision}`,
          )?.snapshot as Row | undefined,
          priorPayload = prior?.payload as Row | undefined;
        if (
          priorPayload?.kind !== "future_item" ||
          contentHash((priorPayload?.terms as Row | undefined)?.responsible) !==
            contentHash(terms?.responsible)
        )
          invalid();
      }
    }

    const requirementsBasis = terms?.requirementsBasis as
      | import("../../shared/future-requirements").FutureRequirementsBasis
      | undefined;
    if (requirementsBasis) {
      if (
        manifest.schema_version < 24 ||
        ![
          "stage-e2-7",
          "stage-e2-8",
          "stage-e2-9",
          "stage-e2-10",
          "stage-e2-11",
          "stage-e2-12",
          "stage-e2-13",
          "stage-e2-14",
          "stage-e2-15",
        ].includes(manifest.policies.projector) ||
        payload.kind === "assertion" ||
        responsibility?.attribution === "self" ||
        requirementsBasis.changeAuthority !== terms!.changeAuthority ||
        requirementsBasis.completionEvidence !== terms!.completionEvidence
      )
        invalid();
      const deps = snapshot.derivedFrom as MemoryRef[],
        report = memories.get(
          `${requirementsBasis.decisionEvent.objectId}@${requirementsBasis.decisionEvent.revision}`,
        )?.snapshot as Row | undefined,
        p = report?.payload as Row | undefined;
      const sources = report?.sourceRefs as EvidenceRef[] | undefined,
        source = sources?.[0],
        capture = source
          ? (captures.get(`${source.captureId}@${source.revision}`)?.data as
              Row | undefined)
          : undefined;
      if (
        !deps.some(
          (d) =>
            d.objectId === requirementsBasis.decisionEvent.objectId &&
            d.revision === requirementsBasis.decisionEvent.revision,
        ) ||
        p?.kind !== "event" ||
        p.attribution !== "user" ||
        (report!.derivedFrom as MemoryRef[]).length ||
        sources?.length !== 1 ||
        source?.quote !== p.text ||
        capture?.text !== p.text ||
        capture?.speaker !== "user" ||
        !matchesRequirementsReport(requirementsBasis, p.text as string)
      )
        invalid();
      if (payload.kind === "future_change") {
        const original = memories.get(
          `${(payload.target as MemoryRef).objectId}@${(payload.target as MemoryRef).revision}`,
        )?.snapshot as Row | undefined;
        if (
          contentHash(
            ((original?.payload as Row | undefined)?.terms as Row | undefined)
              ?.requirementsBasis ?? null,
          ) !== contentHash(requirementsBasis)
        )
          invalid();
      } else if (payload.kind === "future_item") {
        const priorRef = (payload.lineage as Row | undefined)?.prior as
          MemoryRef | undefined;
        if (!priorRef) invalid();
        const prior = memories.get(
          `${priorRef!.objectId}@${priorRef!.revision}`,
        )?.snapshot as Row | undefined;
        if ((prior?.payload as Row | undefined)?.kind !== "future_item")
          invalid();
      }
    }
    if (payload.kind === "mention_binding") {
      if (
        manifest.schema_version < 21 ||
        ![
          "stage-e2-4",
          "stage-e2-5",
          "stage-e2-6",
          "stage-e2-7",
          "stage-e2-8",
          "stage-e2-9",
          "stage-e2-10",
          "stage-e2-11",
          "stage-e2-12",
          "stage-e2-13",
          "stage-e2-14",
          "stage-e2-15",
        ].includes(manifest.policies.projector)
      )
        invalid();
      const deps = snapshot.derivedFrom as MemoryRef[];
      const has = (r: MemoryRef) =>
        deps.some(
          (d) => d.objectId === r.objectId && d.revision === r.revision,
        );
      const target = payload.target as MemoryRef,
        sourceEvent = payload.sourceEvent as MemoryRef,
        decisionEvent = payload.decisionEvent as MemoryRef;
      const origin = memories.get(
        `${sourceEvent.objectId}@${sourceEvent.revision}`,
      )?.snapshot as Row;
      const entity = (
        memories.get(`${target.objectId}@${target.revision}`)?.snapshot as Row
      )?.payload as Row;
      const report = (
        memories.get(`${decisionEvent.objectId}@${decisionEvent.revision}`)
          ?.snapshot as Row
      )?.payload as Row;
      if (
        ![target, sourceEvent, decisionEvent].every(has) ||
        entity?.kind !== "entity" ||
        entity.entityType !== payload.entityType ||
        (origin?.payload as Row)?.kind !== "event" ||
        (origin?.payload as Row)?.text !== (payload.mention as Row).quote ||
        !Array.isArray(origin.sourceRefs) ||
        origin.sourceRefs.length !== 1 ||
        contentHash(origin.sourceRefs[0]) !== contentHash(payload.mention) ||
        report?.kind !== "event" ||
        report.attribution !== "user"
      )
        invalid();
      const history = rows("pcl_object_versions").filter(
        (r) => r.object_id === row.object_id,
      );
      if (
        history.some((r) => {
          const p = (r.snapshot as Row)?.payload as Row;
          return (
            p?.kind !== "mention_binding" ||
            contentHash(p.mention) !== contentHash(payload.mention) ||
            p.entityType !== payload.entityType ||
            contentHash(p.sourceEvent) !== contentHash(payload.sourceEvent)
          );
        })
      )
        invalid();
    }
    if (payload.kind === "identity_decision") {
      if (manifest.schema_version < 20) invalid();
      const deps = snapshot.derivedFrom as Array<{
        objectId: string;
        revision: number;
      }>;
      const members = payload.members as Array<{
        objectId: string;
        revision: number;
      }>;
      const decision = payload.decisionEvent as {
        objectId: string;
        revision: number;
      };
      const withdrawal = payload.withdrawalEvent as
        { objectId: string; revision: number } | undefined;
      const has = (r: { objectId: string; revision: number }) =>
        deps.some(
          (d) => d.objectId === r.objectId && d.revision === r.revision,
        );
      if (
        members[0].objectId === members[1].objectId ||
        members.some((m) => !has(m)) ||
        !has(decision) ||
        (payload.status === "revoked") !== Boolean(withdrawal) ||
        (withdrawal && !has(withdrawal))
      )
        invalid();
      const types = members.map(
        (m) =>
          (memories.get(`${m.objectId}@${m.revision}`)?.snapshot as Row)
            ?.payload as Row,
      );
      if (
        types.some((t) => t?.kind !== "entity") ||
        types[0].entityType !== types[1].entityType
      )
        invalid();
      for (const contrary of (payload.contestedBy ?? []) as Array<{
        objectId: string;
        revision: number;
      }>) {
        const relation = (
          memories.get(`${contrary.objectId}@${contrary.revision}`)
            ?.snapshot as Row
        )?.payload as Row;
        if (
          payload.relation !== "same_as" ||
          !has(contrary) ||
          relation?.kind !== "identity_decision" ||
          relation.relation !== "different_from"
        )
          invalid();
      }
      for (const r of [decision, ...(withdrawal ? [withdrawal] : [])]) {
        const event = (
          memories.get(`${r.objectId}@${r.revision}`)?.snapshot as Row
        )?.payload as Row;
        if (event?.kind !== "event" || event.attribution !== "user") invalid();
      }
    }

    const lineage = payload.lineage as
      | { kind: string; prior: { objectId: string; revision: number } }
      | undefined;
    if (lineage && payload.kind === "future_item") {
      const prior = memories.get(
        `${lineage.prior.objectId}@${lineage.prior.revision}`,
      )?.snapshot as
        import("../../shared/context-layer").MemoryRecord | undefined;
      if (prior && controlledCorrectionPrior(prior)) invalid();
    }
    // A deleted lineage parent is unavailable provenance, never a surviving support dependency.
    if (lineage && tombstones.has(`memory:${lineage.prior.objectId}`))
      refs(
        { ...snapshot, payload: { ...payload, lineage: null } },
        snapshot.scope,
      );
    else if (payload.kind === "event" && payload.interpretationCorrection) {
      refs(
        {
          ...snapshot,
          payload: { ...payload, interpretationCorrection: null },
        },
        snapshot.scope,
      );
      refs(payload.interpretationCorrection, snapshot.scope, 0, true);
    } else refs(snapshot, snapshot.scope);
  }
  for (const row of rows("pcl_objects")) {
    const version = memories.get(`${row.id}@${row.revision}`);
    const s = version?.snapshot as Row | undefined;
    if (
      !s ||
      JSON.stringify(s.payload) !== JSON.stringify(row.payload) ||
      JSON.stringify(s.sourceRefs) !== JSON.stringify(row.source_refs) ||
      hash(s.sourceEvidence ?? []) !== hash(row.source_evidence ?? []) ||
      ("source_evidence" in row && manifest.schema_version < 28) ||
      JSON.stringify(s.derivedFrom) !== JSON.stringify(row.derived_from) ||
      version?.commit_sequence !== row.commit_sequence ||
      s.commitSequence !== row.commit_sequence
    )
      invalid();
  }
  for (const row of rows("pcl_capture_versions"))
    if (
      !validPortableCapture(row.data) ||
      (row.data as Row)?.scope !== currentCaptures.get(row.capture_id)?.scope
    )
      invalid();
  for (const row of rows("pcl_captures"))
    if (
      (row.data as Row)?.scope !== row.scope ||
      (row.data as Row)?.streamId !== row.stream_id ||
      (row.data as Row)?.sequence !== row.sequence ||
      JSON.stringify(captures.get(`${row.id}@${row.revision}`)?.data) !==
        JSON.stringify(row.data)
    )
      invalid();
  const commits = rows("pcl_commits");
  if (
    commits.length !== manifest.head.sequence ||
    new Set(commits.map((r) => r.sequence)).size !== commits.length ||
    commits.some(
      (r) =>
        !Number.isSafeInteger(r.sequence) ||
        Number(r.sequence) < 1 ||
        Number(r.sequence) > manifest.head.sequence,
    )
  )
    invalid();
  validateGroupUseArchive(records, manifest, invalid);
  const textWorkSchema = z.strictObject({
    capture_id: z.string().min(1).max(160),
    revision: z.number().int().positive(),
    scope: z.string().min(1).max(160),
    status: z.enum([
      "queued",
      "running",
      "deferred",
      "retry_scheduled",
      "failed",
      "finished",
    ]),
    attempts: z.number().int().min(0).max(3),
    error_code: z.string().min(1).max(100).nullable(),
    available_at: z.iso.datetime({ offset: true }),
  });
  const workIds = new Set<string>();
  for (const raw of rows("pcl_text_work")) {
    const parsed = textWorkSchema.safeParse(raw);
    if (!parsed.success) invalid();
    const r = parsed.data;
    const source = rows("pcl_captures").find((c) => c.id === r.capture_id);
    if (
      workIds.has(r.capture_id) ||
      !source ||
      source.revision !== r.revision ||
      source.scope !== r.scope ||
      (source.data as Row).sourceLocator ||
      rows("pcl_audio_capture_links").some((l) => l.capture_id === r.capture_id)
    )
      invalid();
    workIds.add(r.capture_id);
    if (
      r.status === "finished" &&
      !rows("pcl_text_interpretations").some(
        (b) =>
          b.capture_id === r.capture_id && b.capture_revision === r.revision,
      )
    )
      invalid();
  }
  const textInvocationSchema = z.strictObject({
    id: z.uuid(),
    period: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
    model: z.string().trim().min(1).max(100),
    status: z.enum(["sent_unknown", "returned", "failed_unknown"]),
    reserved_at: z.iso.datetime({ offset: true }),
    settled_at: z.iso.datetime({ offset: true }).nullable(),
  });
  const invocationIds = new Set<string>();
  for (const raw of rows("pcl_text_invocations")) {
    const parsed = textInvocationSchema.safeParse(raw);
    if (!parsed.success) invalid();
    const r = parsed.data;
    if (
      invocationIds.has(r.id) ||
      (r.status === "sent_unknown") !== (r.settled_at === null) ||
      new Date(r.reserved_at).toISOString().slice(0, 7) !== r.period
    )
      invalid();
    invocationIds.add(r.id);
  }
  const heads = rows("pcl_heads");
  if (
    heads.length !== 1 ||
    heads[0].sequence !== manifest.head.sequence ||
    heads[0].lifecycle_revision !== manifest.head.lifecycleRevision
  )
    invalid();
  for (const row of rows("pcl_object_versions"))
    if (
      !commits.some(
        (c) =>
          c.sequence === row.commit_sequence &&
          c.target_id === row.object_id &&
          c.target_revision === row.revision,
      )
    )
      invalid();
  const batchSchema = z.strictObject({
    capture_id: z.string().min(1).max(160),
    capture_revision: z.number().int().positive(),
    scope: z.string().min(1).max(160),
    source_hash: digestSchema,
    input_hash: digestSchema,
    model: z.string().trim().min(1).max(100),
    policy_version: z.literal("text-candidates-1"),
    result_kind: z.enum(["memory_created", "no_memory"]),
    understanding: z.unknown(),
    memory_refs: z
      .array(
        z.strictObject({
          objectId: z.string().min(1).max(160),
          revision: z.number().int().positive(),
        }),
      )
      .max(784),
    memory_sequence: z.number().int().nonnegative(),
    recorded_at: z.iso.datetime({ offset: true }),
  });
  const batches = new Set<string>();
  const batchPrefixes = new Set<string>();
  for (const raw of rows("pcl_text_interpretations")) {
    const parsed = batchSchema.safeParse(raw);
    if (!parsed.success) invalid();
    const b = parsed.data,
      key = `${b.capture_id}@${b.capture_revision}`,
      source = captures.get(key),
      data = source?.data as Row | undefined;
    if (
      batches.has(key) ||
      !data ||
      data.scope !== b.scope ||
      hash(data) !== b.source_hash ||
      b.memory_sequence > manifest.head.sequence
    )
      invalid();
    batches.add(key);
    if (
      data.sourceLocator ||
      rows("pcl_audio_capture_links").some((r) => r.capture_id === b.capture_id)
    )
      invalid();
    let understanding;
    try {
      understanding = validateTextUnderstanding(
        b.understanding,
        String(data.text),
      );
    } catch {
      invalid();
    }
    if (
      hash({
        model: b.model,
        policy: b.policy_version,
        sourceHash: b.source_hash,
        understanding,
      }) !== b.input_hash
    )
      invalid();
    if (
      (b.result_kind === "no_memory") !== (b.memory_refs.length === 0) ||
      (understanding.events.length === 0) !== (b.memory_refs.length === 0)
    )
      invalid();
    if (
      new Set(b.memory_refs.map((r) => `${r.objectId}@${r.revision}`)).size !==
      b.memory_refs.length
    )
      invalid();
    const prefix = `text:${hash([b.capture_id, b.capture_revision])}:event:`;
    batchPrefixes.add(prefix);
    const expected = commits.filter(
      (c) =>
        typeof c.idempotency_key === "string" &&
        c.idempotency_key.startsWith(prefix),
    );
    if (
      expected.length !== b.memory_refs.length ||
      expected.some(
        (c) =>
          !b.memory_refs.some(
            (r) =>
              r.objectId === c.target_id && r.revision === c.target_revision,
          ),
      )
    )
      invalid();
    const roots = (ref: string, path = new Set<string>()): Set<string> => {
      if (path.has(ref) || path.size >= 32) invalid();
      const row = memories.get(ref),
        snapshot = row?.snapshot as Row | undefined;
      if (!snapshot || snapshot.scope !== b.scope) invalid();
      const out = new Set<string>();
      for (const source of snapshot.sourceRefs as Array<{
        captureId: string;
        revision: number;
      }>)
        out.add(`${source.captureId}@${source.revision}`);
      for (const r of snapshot.derivedFrom as Array<{
        objectId: string;
        revision: number;
      }>)
        for (const k of roots(
          `${r.objectId}@${r.revision}`,
          new Set(path).add(ref),
        ))
          out.add(k);
      return out;
    };
    for (const ref of b.memory_refs) {
      const v = memories.get(`${ref.objectId}@${ref.revision}`);
      if (!v || Number(v.commit_sequence) > b.memory_sequence) invalid();
      const supported = roots(`${ref.objectId}@${ref.revision}`);
      if (supported.size !== 1 || !supported.has(key)) invalid();
    }
    if (
      expected.length &&
      Math.max(...expected.map((c) => Number(c.sequence))) !== b.memory_sequence
    )
      invalid();
  }
  // Removing the batch while retaining its generated truth is an incomplete snapshot.
  // Deleted targets have only inert journal metadata left and need no retained body ledger.
  for (const commit of commits) {
    const key = commit.idempotency_key;
    if (
      typeof key !== "string" ||
      !/^text:[0-9a-f]{64}:event:/.test(key) ||
      tombstones.has(`memory:${commit.target_id}`)
    )
      continue;
    if (![...batchPrefixes].some((prefix) => key.startsWith(prefix))) invalid();
  }
  const used = new Set<string>();
  const archives = rows("pcl_legacy_records").map((row) => {
    const parsed = legacyArchiveSchema.safeParse(row);
    if (!parsed.success) invalid();
    return parsed.data;
  });
  if (new Set(archives.map((r) => r.ordinal)).size !== archives.length)
    invalid();
  const originRows = new Map<string, (typeof archives)[number]>();
  for (const row of archives) {
    const type =
      row.record_type === "context_sources"
        ? "source"
        : row.record_type === "context_items"
          ? "item"
          : null;
    if (type) {
      const key = `${type}:${row.origin_id}`;
      if (originRows.has(key)) invalid();
      originRows.set(key, row);
    }
    if (row.disposition === "excluded" && !isRedactedLegacyArchive(row))
      invalid();
    if (
      (row.data.redaction === "lifecycle_deleted" ||
        (row.data.metadata as Row)?.redaction === "lifecycle_deleted") &&
      !isRedactedLegacyArchive(row)
    )
      invalid();
    if (!type && Object.keys(row.mapping).length) invalid();
  }
  const bound = new Set<string>();
  for (const raw of rows("pcl_legacy_origin_bindings")) {
    const parsed = legacyBindingSchema.safeParse(raw);
    if (!parsed.success) invalid();
    const binding = parsed.data;
    if (binding.origin_type === "source" && binding.target_kind !== "capture")
      invalid();
    const origin = originRows.get(
      `${binding.origin_type}:${binding.origin_id}`,
    );
    const key = `${binding.origin_type}:${binding.origin_id}:${binding.target_kind}:${binding.target_id}`;
    if (!origin || bound.has(key)) invalid();
    bound.add(key);
    if (
      binding.origin_revision !==
      (binding.origin_type === "source" ? 1 : origin.data.revision)
    )
      invalid();
    const target =
      binding.target_kind === "capture"
        ? captures.get(`${binding.target_id}@${binding.target_revision}`)
        : memories.get(`${binding.target_id}@${binding.target_revision}`);
    if (
      !target &&
      !tombstones.has(`${binding.target_kind}:${binding.target_id}`)
    )
      invalid();
    const scope =
      binding.target_kind === "capture"
        ? (target?.data as Row)?.scope
        : (target?.snapshot as Row)?.scope;
    if (target && scope !== origin.data.scope) invalid();
  }
  for (const [origin, row] of originRows) {
    const mapping = row.mapping;
    if (!["excluded", "conflict"].includes(row.disposition)) {
      if (
        origin.startsWith("source:") &&
        (!Array.isArray(mapping.captures) || !mapping.captures.length)
      )
        invalid();
      if (
        origin.startsWith("item:") &&
        (!mapping.importCapture || !mapping.importEvent)
      )
        invalid();
    }
    if (origin.startsWith("source:")) {
      if (
        Array.isArray(mapping.captures) &&
        new Set(mapping.captures).size !== mapping.captures.length
      )
        invalid();
      if (
        Object.keys(mapping).some((k) => k !== "captures") ||
        (mapping.captures !== undefined &&
          (!Array.isArray(mapping.captures) ||
            mapping.captures.some((id) => typeof id !== "string")))
      )
        invalid();
    } else if (
      Object.keys(mapping).some(
        (k) => !["importCapture", "importEvent", "object"].includes(k),
      ) ||
      Object.values(mapping).some((v) => typeof v !== "string")
    )
      invalid();
    const targets = origin.startsWith("source:")
      ? ((mapping.captures as string[] | undefined) ?? []).map((id) => [
          "capture",
          id,
        ])
      : [
          ...(mapping.importCapture
            ? [["capture", mapping.importCapture]]
            : []),
          ...[mapping.importEvent, mapping.object]
            .filter(Boolean)
            .map((id) => ["memory", id]),
        ];
    for (const [kind, id] of targets)
      if (!bound.has(`${origin}:${kind}:${id}`)) invalid();
  }
  for (const raw of rows("pcl_legacy_origin_bindings")) {
    const binding = legacyBindingSchema.parse(raw),
      origin = originRows.get(`${binding.origin_type}:${binding.origin_id}`)!;
    const mapping = origin.mapping;
    const initial =
      binding.target_kind === "capture"
        ? binding.origin_type === "source"
          ? (mapping.captures as string[] | undefined)
          : [mapping.importCapture]
        : [mapping.importEvent, mapping.object];
    if (
      initial?.includes(binding.target_id) ||
      tombstones.has(`${binding.target_kind}:${binding.target_id}`)
    )
      continue;
    const snapshot = memories.get(
      `${binding.target_id}@${binding.target_revision}`,
    )?.snapshot as Row | undefined;
    const lineage = (snapshot?.payload as Row)?.lineage as
      { kind: string; prior: { objectId: string } } | undefined;
    if (
      binding.target_kind !== "memory" ||
      lineage?.kind !== "source_correction" ||
      !bound.has(
        `${binding.origin_type}:${binding.origin_id}:memory:${lineage.prior.objectId}`,
      )
    )
      invalid();
  }
  for (const row of [...rows("pcl_audio"), ...rows("pcl_audio_versions")]) {
    for (const [key, available, kind] of [
      ["capture_ids", currentCaptures, "capture"],
      ["memory_ids", current, "memory"],
    ] as const) {
      const ids = row[key];
      if (
        !Array.isArray(ids) ||
        ids.some(
          (id) =>
            typeof id !== "string" ||
            (!available.has(id) && !tombstones.has(`${kind}:${id}`)),
        )
      )
        invalid();
    }
    try {
      if (row.transcript) {
        const transcript = validateTranscript(row.transcript, {
          allowEmpty: true,
        });
        if (row.understanding)
          validateUnderstanding(row.understanding, transcript, {
            allowEmpty: true,
          });
      } else if (row.understanding) invalid();
    } catch {
      invalid();
    }
  }
  if (rows("pcl_handover_standard_sources").length > 128) invalid();
  for (const row of rows("pcl_handover_standard_sources")) {
    if (
      manifest.schema_version < 27 ||
      Object.keys(row).sort().join() !==
        "data,id,issuer_id,scope,standard_key,status" ||
      typeof row.id !== "string" ||
      !/^stdsource_[0-9a-f-]{36}$/.test(row.id) ||
      !["stored", "retired"].includes(String(row.status))
    )
      invalid();
    try {
      const data = validateStandardSourceData(row.data),
        read = readStandardOriginal(data, new Date(data.acceptedAt));
      if (
        row.scope !== read.query.scope ||
        row.issuer_id !== read.query.issuerId ||
        row.standard_key !==
          standardReplayKey(
            read.query.issuerId,
            data.control.key,
            read.standard.revision,
          )
      )
        invalid();
      const target = memories.get(
        `${read.query.target.objectId}@${read.query.target.revision}`,
      )?.snapshot as
        import("../../shared/context-layer").MemoryRecord | undefined;
      const member = memories.get(
        `${read.query.member.objectId}@${read.query.member.revision}`,
      )?.snapshot as
        import("../../shared/context-layer").MemoryRecord | undefined;
      if (target) {
        const terms =
          target.payload.kind === "future_item"
            ? target.payload.terms
            : undefined;
        if (
          !terms ||
          target.scope !== read.query.scope ||
          handoverTermsHash(terms) !== read.query.termsHash ||
          handoverOriginalResponsibleHash(terms.responsible) !==
            read.query.originalResponsibleHash ||
          !terms.completionCriterion ||
          handoverReleaseCriterionHash(terms.completionCriterion) !==
            read.query.completionCriterionHash ||
          !terms.handoverBasis ||
          hash(terms.handoverBasis.member) !== hash(read.query.member) ||
          terms.handoverBasis.effectiveAt !== read.query.effectiveAt ||
          !terms.handoverBasis.releaseCondition ||
          handoverReleaseCriterionHash(terms.handoverBasis.releaseCondition) !==
            read.query.releaseCriterionHash
        )
          invalid();
      }
      if (
        member &&
        (member.scope !== read.query.scope ||
          member.payload.kind !== "entity" ||
          member.payload.entityType !== "person")
      )
        invalid();
      for (const reference of [read.query.target, read.query.member]) {
        if (
          !memories.has(`${reference.objectId}@${reference.revision}`) &&
          !(
            row.status === "retired" &&
            tombstones.has(`memory:${reference.objectId}`)
          )
        )
          invalid();
      }
    } catch {
      invalid();
    }
  }
  if (rows("pcl_handover_business_sources").length > 256) invalid();
  for (const row of rows("pcl_handover_business_sources")) {
    if (
      manifest.schema_version < 26 ||
      Object.keys(row).sort().join() !==
        "data,id,issuer_id,receipt_key,scope,status" ||
      typeof row.id !== "string" ||
      !/^bizsource_[0-9a-f-]{36}$/.test(row.id) ||
      !["stored", "retired"].includes(String(row.status))
    )
      invalid();
    try {
      const data = validateBusinessSourceData(row.data);
      const { receipt } = readHandoverBusinessReceipt(
        Buffer.from(data.originalBase64, "base64"),
      );
      if (
        row.scope !== data.binding.scope ||
        row.issuer_id !== receipt.payload.issuerId ||
        row.receipt_key !==
          businessReceiptKey(
            receipt.payload.issuerId,
            receipt.payload.receiptId,
          )
      )
        invalid();
      for (const reference of [data.binding.target, data.binding.member]) {
        if (
          !memories.has(`${reference.objectId}@${reference.revision}`) &&
          !(
            row.status === "retired" &&
            tombstones.has(`memory:${reference.objectId}`)
          )
        )
          invalid();
      }
    } catch {
      invalid();
    }
  }
  if (
    manifest.schema_version < 32 &&
    rows("pcl_tombstones").some((r) => r.entity_kind === "amendment_source")
  )
    invalid();
  const amendmentRows = rows("pcl_acceptance_amendment_sources"),
    amendmentKeys = new Set<string>(),
    amendmentIds = new Set<string>();
  if (amendmentRows.length > 128) invalid();
  for (const row of amendmentRows) {
    try {
      if (
        manifest.schema_version < 32 ||
        Object.keys(row).sort().join() !==
          "data,history_key,history_refs,id,issuer_id,parent_source_id,scope" ||
        !/^amsource_[0-9a-f-]{36}$/.test(String(row.id)) ||
        amendmentIds.has(String(row.id)) ||
        amendmentKeys.has(String(row.history_key))
      )
        invalid();
      const parent = rows("pcl_handover_business_sources").find(
        (r) => r.id === row.parent_source_id,
      );
      if (!parent) invalid();
      const data = row.data as AcceptanceAmendmentRecord;
      const proof = rebuildAmendmentHistory(
        data,
        {
          id: String(parent!.id),
          data: parent!.data,
          scope: String(parent!.scope),
          issuer_id: String(parent!.issuer_id),
          receipt_key: String(parent!.receipt_key),
        },
        {
          memory: (r) =>
            memories.get(`${r.objectId}@${r.revision}`)?.snapshot as
              import("../../shared/context-layer").MemoryRecord | undefined,
          capture: (r) =>
            captures.get(`${r.captureId}@${r.revision}`)?.data as
              { scope: string; text: string } | undefined,
        },
      );
      const payload = readAcceptanceAmendmentMaterial(
        Buffer.from(data.originalBase64, "base64"),
      ).payload;
      if (
        proof.historyKey !== row.history_key ||
        hash(proof.refs) !== hash(row.history_refs) ||
        payload.issuerId !== row.issuer_id ||
        payload.scope !== row.scope ||
        tombstones.has(`amendment_source:${row.id}`)
      )
        invalid();
      amendmentIds.add(String(row.id));
      amendmentKeys.add(String(row.history_key));
    } catch {
      invalid();
    }
  }
  const effectRows = rows("pcl_acceptance_amendment_effects"),
    effectKeys = new Set<string>();
  if (
    effectRows.length > 128 ||
    (manifest.schema_version < 33 &&
      rows("pcl_tombstones").some((r) => r.entity_kind === "amendment_effect"))
  )
    invalid();
  for (const value of effectRows) {
    try {
      if (
        manifest.schema_version < 33 ||
        Object.keys(value).sort().join() !==
          "data,future_id,history_key,id,scope,source_id,status" ||
        effectKeys.has(String(value.history_key)) ||
        !["active", "retired"].includes(String(value.status))
      )
        invalid();
      const row = value as unknown as AmendmentEffectRow;
      if (
        Object.keys(row.data).sort().join() !==
          "storedRecordDigest,verification,writeEpoch" ||
        !Number.isSafeInteger(row.data.writeEpoch) ||
        row.data.writeEpoch < 1 ||
        "originalBase64" in row.data.verification
      )
        invalid();
      const raw = amendmentRows.find((r) => r.id === row.source_id),
        parent = rows("pcl_handover_business_sources").find(
          (r) => r.id === raw?.parent_source_id,
        );
      if (
        !raw ||
        !parent ||
        hash(raw.data) !== row.data.storedRecordDigest ||
        raw.scope !== row.scope ||
        raw.history_key !== row.history_key ||
        tombstones.has(`amendment_effect:${row.id}`)
      )
        invalid();
      const record = {
        ...row.data.verification,
        originalBase64: (raw!.data as AcceptanceAmendmentRecord).originalBase64,
      };
      const proof = rebuildAmendmentHistory(
        record,
        {
          id: String(parent!.id),
          data: parent!.data,
          scope: String(parent!.scope),
          issuer_id: String(parent!.issuer_id),
          receipt_key: String(parent!.receipt_key),
        },
        {
          memory: (r) =>
            memories.get(`${r.objectId}@${r.revision}`)?.snapshot as unknown as
              import("../../shared/context-layer").MemoryRecord | undefined,
          capture: (r) =>
            captures.get(`${r.captureId}@${r.revision}`)?.data as
              { scope: string; text: string } | undefined,
        },
      );
      const event = memories.get(`${row.id}@1`)?.snapshot as unknown as
          import("../../shared/context-layer").MemoryRecord | undefined,
        future = memories.get(`${row.future_id}@2`)?.snapshot as unknown as
          import("../../shared/context-layer").MemoryRecord | undefined;
      const d = (r: import("../../shared/context-layer").MemoryRecord) => ({
        objectId: r.id,
        revision: r.revision,
        scope: r.scope,
        payload: r.payload,
        sourceRefs: r.sourceRefs,
        sourceEvidence: r.sourceEvidence ?? [],
        derivedFrom: r.derivedFrom,
      });
      if (
        !event ||
        !future ||
        proof.historyKey !== row.history_key ||
        !compareAcceptanceAmendmentEffect(
          { event: d(event!), successor: d(future!) },
          row.source_id,
          row.id,
          record,
          proof.binding,
        ).matches
      )
        invalid();
      effectKeys.add(row.history_key);
    } catch {
      invalid();
    }
  }
  for (const row of rows("pcl_audio")) {
    const blob = row.media as Row;
    if (!blob || Object.keys(blob).sort().join() !== "bytes,path,sha256")
      invalid();
    const bytes = blob && files.get(String(blob.path));
    if (
      !bytes ||
      used.has(String(blob.path)) ||
      bytes.byteLength < 1 ||
      bytes.byteLength >= 25000000 ||
      bytes.byteLength !== blob.bytes ||
      sha(bytes) !== blob.sha256
    )
      invalid();
    const version = rows("pcl_audio_versions").find(
      (v) => v.audio_id === row.id && v.revision === row.revision,
    )!;
    for (const key of [
      "transcript_origin",
      "status",
      "attempts",
      "error_code",
      "transcript",
      "understanding",
      "capture_ids",
      "memory_ids",
      "processor_version",
      "understanding_model",
      "source_timezone",
      "result_kind",
    ])
      if (JSON.stringify(row[key]) !== JSON.stringify(version[key])) invalid();
    used.add(String(blob.path));
    if (
      !rows("pcl_audio_versions").some(
        (v) => v.audio_id === row.id && v.revision === row.revision,
      )
    )
      invalid();
  }
  if (
    manifest.files
      .filter((f) => f.path.startsWith("media/"))
      .some((f) => !used.has(f.path))
  )
    invalid();
  for (const row of rows("pcl_outcomes")) refs(row.data, row.scope);
  for (const row of rows("pcl_future_completions"))
    refs(row.receipt, row.scope);
  const edges = new Map<string, string[]>();
  const collect = (value: unknown, result: string[]) => {
    if (!value || typeof value !== "object") return;
    const r = value as Row;
    if ("objectId" in r && "revision" in r)
      result.push(`${r.objectId}@${r.revision}`);
    for (const child of Object.values(value)) collect(child, result);
  };
  for (const [key, row] of memories) {
    const links: string[] = [];
    const snapshot = row.snapshot as Row;
    // The signed amendment query (including successor) is historical binding, independently checked above.
    // Only its explicit derivedFrom edges participate in the current dependency graph.
    const evidence = snapshot.sourceEvidence as { kind: string }[] | undefined;
    collect(
      evidence?.some((e) => e.kind === "acceptance_amendment_source")
        ? {
            ...snapshot,
            sourceEvidence: evidence.filter(
              (e) => e.kind !== "acceptance_amendment_source",
            ),
          }
        : snapshot,
      links,
    );
    edges.set(key, links);
  }
  for (const key of memories.keys()) {
    const seen = new Set<string>();
    const visit = (key: string, path: Set<string>) => {
      if (path.has(key) || path.size >= 32) invalid();
      if (seen.has(key)) return;
      if (seen.size >= 512) invalid();
      seen.add(key);
      const next = new Set(path).add(key);
      for (const linked of edges.get(key) ?? []) visit(linked, next);
    };
    visit(key, new Set());
  }
}
