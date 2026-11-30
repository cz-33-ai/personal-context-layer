import type { NativeTransferFreezeReceipt } from "../../shared/native-transfer-freeze";
import { originRevocationDenied } from "./portable-origin-revocations";
import { validateStandardSourceData } from "./standard-source-record";
import {
  businessReceiptKey,
  validateBusinessSourceData,
} from "./business-source-record";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
import {
  LegacyMigrationService,
  type PreparationRef,
} from "./legacy-migration";
import { lockOwnerRoute } from "../owner-routing";
import {
  legacyLifecycleSnapshot,
  legacyRestrictionsForOrigin,
} from "./legacy-lifecycle";
import {
  affectedLegacyArchives,
  isRedactedLegacyArchive,
  type LegacyArchiveRow,
} from "./legacy-archive";
import { randomUUID } from "node:crypto";
import type { Actor } from "../../shared/types";
import type {
  PortableBundle,
  PortableFile,
  RestoreInspection,
} from "../../shared/portability";
import type { Database } from "../database";
import { DomainError } from "../core";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  iso,
  lockOwner,
  type LayerHead,
  requireOperation,
  requireScope,
} from "./common";
import {
  columns,
  descriptors,
  encode,
  fileLimit,
  invalid,
  parseBundle,
  sha,
  splitRecords,
  validateClosure,
  type Limits,
  type Manifest,
  type PortableRecord,
  type Row,
} from "./portable-format";
interface RunRow {
  id: string;
  dataset_id: string;
  status: RestoreInspection["status"];
  counts: Record<string, number>;
  expires_at: Date | string;
  source_instance: string;
  source_portability_id: string;
  source_package_id: string;
  digest: string;
  basis_hash: string | null;
  preparation_run_id?: string | null;
}
const isLive = (status: string) =>
  ["verified_isolated", "lifecycle_pending"].includes(status);

/** Actual portable rows only; neither a schema claim nor a cached qualification. */
function assertOrdinaryNativeRecords(records: PortableRecord[]) {
  const forbidden = new Set([
    "pcl_handover_business_sources",
    "pcl_handover_standard_sources",
    "pcl_acceptance_amendment_sources",
    "pcl_acceptance_amendment_effects",
    "pcl_legacy_records",
    "pcl_legacy_origin_bindings",
  ]);
  for (const r of records) {
    const evidence =
      r.type === "pcl_objects"
        ? r.data.source_evidence
        : r.type === "pcl_object_versions"
          ? (r.data.snapshot as Row)?.sourceEvidence
          : undefined;
    if (
      forbidden.has(r.type) ||
      (Array.isArray(evidence) && evidence.length > 0) ||
      (r.type === "pcl_tombstones" &&
        ["business_source", "standard_source", "amendment_source"].includes(
          String(r.data.entity_kind),
        ))
    )
      invalid("native_restore_controlled_material");
  }
}

function assertPersonlessRecords(records: PortableRecord[]) {
  assertOrdinaryNativeRecords(records);
  for (const r of records) {
    const payload =
      r.type === "pcl_objects"
        ? r.data.payload
        : r.type === "pcl_object_versions"
          ? (r.data.snapshot as Row)?.payload
          : null;
    if (payload && !["event", "future"].includes(String((payload as Row).kind)))
      invalid("native_transfer_person_binding_required");
  }
}
export class PortabilityService {
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly limits: Limits;
  constructor(
    private readonly db: Database,
    options: {
      now?: () => Date;
      ttlMs?: number;
      maxRecords?: number;
      metadataBytes?: number;
      mediaBytes?: number;
    } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.ttlMs ?? 86400000;
    this.limits = {
      maxRecords: options.maxRecords ?? 2000,
      metadataBytes: options.metadataBytes ?? 16777216,
      mediaBytes: options.mediaBytes ?? 67108864,
    };
    if (
      !Number.isSafeInteger(this.ttlMs) ||
      this.ttlMs < 1 ||
      this.ttlMs > 604800000 ||
      !Number.isSafeInteger(this.limits.maxRecords) ||
      this.limits.maxRecords < 1 ||
      this.limits.maxRecords > 10000 ||
      !Number.isSafeInteger(this.limits.metadataBytes) ||
      this.limits.metadataBytes < 1024 ||
      this.limits.metadataBytes > 16777216 ||
      !Number.isSafeInteger(this.limits.mediaBytes) ||
      this.limits.mediaBytes < 1 ||
      this.limits.mediaBytes > 67108864
    )
      throw new Error("Invalid portable snapshot limits");
  }
  private async auth(tx: Database, actor: Actor) {
    requireOperation(actor, "manage");
    if (!actor.scopes.includes("all") && !actor.scopes.includes("*"))
      throw new DomainError(
        403,
        "完整恢复需要本人完整范围权限。",
        "portable_scope_denied",
      );
    // A live grant cannot add owner management rights; clientId is rejected by requireOperation.
    for (const scope of ["personal", "work"])
      await authorizeScope(tx, actor, scope, "manage");
  }
  private async identity(tx: Database, actor: Actor) {
    await tx.query(
      "INSERT INTO pcl_portability_instance(id,instance_id) VALUES('instance',$1) ON CONFLICT DO NOTHING",
      [randomUUID()],
    );
    await tx.query(
      "INSERT INTO pcl_portability_owners(owner_id,portability_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [actor.ownerId, randomUUID()],
    );
    const instance = (
      await tx.query<{ instance_id: string }>(
        "SELECT instance_id FROM pcl_portability_instance WHERE id='instance'",
      )
    ).rows[0].instance_id;
    const owner = (
      await tx.query<{ portability_id: string }>(
        "SELECT portability_id FROM pcl_portability_owners WHERE owner_id=$1",
        [actor.ownerId],
      )
    ).rows[0].portability_id;
    return { instance, owner };
  }
  private async gate(
    tx: Database,
    actor: Actor,
    preparation?: PreparationRef,
  ): Promise<LayerHead & { expiresAt?: string }> {
    return preparation
      ? new LegacyMigrationService(tx, { now: this.now }).resolvePrepared(
          actor,
          preparation,
        )
      : lockOwner(tx, actor.ownerId);
  }
  private async snapshot(tx: Database, actor: Actor, datasetId: string) {
    const records: PortableRecord[] = [];
    let size = 0;
    const allowed = await columns(tx);
    for (const [table] of descriptors) {
      // Select only portable metadata before JSON conversion: BYTEA must not be serialized here.
      const fields = [...allowed.get(table)!]
        .map((field) => `"${field.replaceAll('"', '""')}"`)
        .join(",");
      const where = ["pcl_audio_invocations", "pcl_text_invocations"].includes(
        table,
      )
        ? "owner_id=$1 AND $3::text IS NOT NULL"
        : "owner_id=$1 AND dataset_id=$3";
      const estimated = (
        await tx.query<{ n: number; bytes: number }>(
          `SELECT COUNT(*)::int AS n,COALESCE(sum(octet_length(to_jsonb(t)::text)),0)::bigint AS bytes FROM (SELECT ${fields} FROM ${table} WHERE ${where} LIMIT $2) t`,
          [
            actor.ownerId,
            this.limits.maxRecords - records.length + 1,
            datasetId,
          ],
        )
      ).rows[0];
      size += Number(estimated.bytes);
      if (
        records.length + estimated.n > this.limits.maxRecords ||
        size > this.limits.metadataBytes
      )
        invalid("portable_limit_exceeded");
      const result = await tx.query<{ data: Row }>(
        `SELECT to_jsonb(t) AS data FROM (SELECT ${fields} FROM ${table} WHERE ${where} LIMIT $2) t ORDER BY to_jsonb(t)::text`,
        [actor.ownerId, this.limits.maxRecords - records.length + 1, datasetId],
      );
      for (const row of result.rows) {
        if (
          table === "pcl_objects" &&
          Array.isArray(row.data.source_evidence) &&
          !row.data.source_evidence.length
        )
          delete row.data.source_evidence;
        if (encode({ type: table, data: row.data }).byteLength + 1 > fileLimit)
          invalid("portable_record_too_large");
        records.push({ type: table, data: row.data });
      }
    }
    const media = (
      await tx.query<{ id: string; bytes: number }>(
        "SELECT id,octet_length(bytes) AS bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2 ORDER BY id",
        [actor.ownerId, datasetId],
      )
    ).rows;
    if (media.reduce((n, r) => n + r.bytes, 0) > this.limits.mediaBytes)
      invalid("portable_limit_exceeded");
    const verifiedMedia: Array<{ id: string; bytes: number; sha256: string }> =
      [];
    for (const item of media) {
      const stored = (
        await tx.query<{ bytes: Uint8Array }>(
          "SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
          [actor.ownerId, datasetId, item.id],
        )
      ).rows[0];
      if (!stored || stored.bytes.byteLength !== Number(item.bytes))
        invalid("portable_source_changed");
      verifiedMedia.push({
        id: item.id,
        bytes: Number(item.bytes),
        sha256: sha(stored.bytes),
      });
    }
    const lifecycle = await legacyLifecycleSnapshot(tx, actor.ownerId);
    const legacyLifecycle = {
      authority: "snapshot_description_only" as const,
      revision: lifecycle.revision,
      restrictions: lifecycle.restrictions.map((r) => ({
        entityType: r.entity_type,
        entityId: r.entity_id,
        invalidThroughRevision: r.invalid_through_revision,
        deleted: r.deleted,
        ledgerRevision: r.ledger_revision,
        recordedAt: iso(r.recorded_at),
      })),
    };
    const archives = records
      .filter((r) => r.type === "pcl_legacy_records")
      .map((r) => r.data as LegacyArchiveRow);
    for (const restriction of lifecycle.restrictions.filter((r) => r.deleted))
      if (
        affectedLegacyArchives(archives, restriction.entity_type, [
          restriction.entity_id,
        ]).some((row) => !isRedactedLegacyArchive(row))
      )
        invalid("portable_current_restriction");
    // Runtime descriptions may advance independently; they do not change the accepted truth.
    const truth = records.filter(
      (r) => descriptors.find((d) => d[0] === r.type)?.[1] !== "processing",
    );
    return {
      records,
      media: verifiedMedia,
      legacyLifecycle,
      basis: hash({
        datasetId,
        records: truth,
        media: verifiedMedia,
        legacyLifecycle,
      }),
      contentBasis: hash({
        records: truth,
        media: verifiedMedia,
        legacyLifecycle,
      }),
    };
  }
  private async cleanup(tx: Database, actor: Actor) {
    const expired = await tx.query<RunRow>(
      "SELECT * FROM pcl_restore_runs WHERE owner_id=$1 AND status IN ('verified_isolated','lifecycle_pending') AND expires_at<=$2 ORDER BY expires_at,id LIMIT 20",
      [actor.ownerId, this.now().toISOString()],
    );
    for (const run of expired.rows) await this.clear(tx, actor, run, "expired");
  }
  async export(actor: Actor): Promise<PortableBundle> {
    return this.exportFrom(actor);
  }
  async exportPrepared(
    actor: Actor,
    preparation: PreparationRef,
  ): Promise<PortableBundle> {
    return this.exportFrom(actor, preparation);
  }
  private async exportFrom(
    actor: Actor,
    preparation?: PreparationRef,
  ): Promise<PortableBundle> {
    requireOperation(actor, "manage");
    const start = await this.db.transaction(async (tx) => {
      const head = await this.gate(tx, actor, preparation);
      await this.auth(tx, actor);
      await this.cleanup(tx, actor);
      const identity = await this.identity(tx, actor);
      return {
        ...(await this.snapshot(tx, actor, head.datasetId)),
        identity,
        head,
        at: this.now(),
      };
    });
    const files: PortableFile[] = [];
    for (const media of start.media) {
      const found = (
        await this.db.query<{ bytes: Uint8Array }>(
          "SELECT bytes FROM pcl_audio WHERE owner_id=$1 AND dataset_id=$3 AND id=$2",
          [actor.ownerId, media.id, start.head.datasetId],
        )
      ).rows[0];
      if (
        !found ||
        found.bytes.byteLength !== media.bytes ||
        sha(found.bytes) !== media.sha256
      )
        invalid("portable_source_changed");
      const bytes = new Uint8Array(found.bytes);
      const path = `media/${randomUUID()}`;
      files.push({ path, bytes });
      const record = start.records.find(
        (r) => r.type === "pcl_audio" && r.data.id === media.id,
      )!;
      record.data.media = { path, bytes: bytes.byteLength, sha256: sha(bytes) };
    }
    files.push(...splitRecords(start.records));
    if (files.length > 256) invalid("portable_limit_exceeded");
    const hasReleaseEffect = start.records.some(
      (r) =>
        (r.type === "pcl_objects" &&
          ((r.data.payload as { release?: unknown })?.release ||
            (Array.isArray(r.data.source_evidence) &&
              r.data.source_evidence.some(
                (e: { kind?: string }) => e.kind === "business_release_source",
              )))) ||
        (r.type === "pcl_object_versions" &&
          ((
            r.data.snapshot as {
              payload?: { release?: unknown };
              sourceEvidence?: { kind?: string }[];
            }
          )?.payload?.release ||
            (
              r.data.snapshot as { sourceEvidence?: { kind?: string }[] }
            )?.sourceEvidence?.some(
              (e) => e.kind === "business_release_source",
            ))),
    );
    const hasInterpretationCorrection = start.records.some((r) =>
      r.type === "pcl_objects"
        ? Boolean(
            (r.data.payload as { interpretationCorrection?: unknown })
              ?.interpretationCorrection,
          )
        : r.type === "pcl_object_versions" &&
          Boolean(
            (
              r.data.snapshot as {
                payload?: { interpretationCorrection?: unknown };
              }
            )?.payload?.interpretationCorrection,
          ),
    );
    const hasAmendmentEffects = start.records.some(
      (r) =>
        r.type === "pcl_acceptance_amendment_effects" ||
        (r.type === "pcl_tombstones" &&
          r.data.entity_kind === "amendment_effect") ||
        (r.type === "pcl_objects" &&
          Boolean((r.data.payload as { amendment?: unknown })?.amendment)),
    );
    const hasAmendments = start.records.some(
      (r) =>
        r.type === "pcl_acceptance_amendment_sources" ||
        (r.type === "pcl_tombstones" &&
          r.data.entity_kind === "amendment_source"),
    );
    const hasBusinessSources = start.records.some(
      (r) => r.type === "pcl_handover_business_sources",
    );
    const hasSourceEvidence = start.records.some(
      (r) =>
        r.type === "pcl_objects" &&
        Array.isArray(r.data.source_evidence) &&
        r.data.source_evidence.length > 0,
    );
    const hasStandardEvidence = start.records.some(
      (r) =>
        (r.type === "pcl_objects" &&
          Array.isArray(r.data.source_evidence) &&
          r.data.source_evidence.some(
            (e: { kind?: string }) => e.kind === "standard_source",
          )) ||
        (r.type === "pcl_tombstones" &&
          r.data.entity_kind === "standard_source"),
    );
    const hasStandardSources = start.records.some(
      (r) => r.type === "pcl_handover_standard_sources",
    );
    const exportDescriptors = descriptors.filter(
      (d) =>
        (hasAmendmentEffects || d[0] !== "pcl_acceptance_amendment_effects") &&
        (hasAmendments ||
          hasAmendmentEffects ||
          d[0] !== "pcl_acceptance_amendment_sources") &&
        (hasAmendments ||
          hasInterpretationCorrection ||
          hasStandardEvidence ||
          hasSourceEvidence ||
          hasStandardSources ||
          d[0] !== "pcl_handover_standard_sources") &&
        (hasAmendments ||
          hasInterpretationCorrection ||
          hasStandardEvidence ||
          hasSourceEvidence ||
          hasStandardSources ||
          hasBusinessSources ||
          d[0] !== "pcl_handover_business_sources"),
    );
    const counts = Object.fromEntries(
      exportDescriptors.map(([type]) => [
        type,
        start.records.filter((r) => r.type === type).length,
      ]),
    );
    const manifest: Manifest = {
      format: "personal-context-layer",
      format_version: 2,
      schema_version: hasAmendmentEffects
        ? 33
        : hasAmendments
          ? 32
          : hasInterpretationCorrection
            ? 31
            : hasReleaseEffect
              ? 30
              : hasStandardEvidence
                ? 29
                : hasSourceEvidence
                  ? 28
                  : hasStandardSources
                    ? 27
                    : hasBusinessSources
                      ? 26
                      : 25,
      exporter: "pcl-bounded-export-2",
      legacyLifecycle: start.legacyLifecycle,
      packageId: randomUUID(),
      originInstance: start.identity.instance,
      ownerPortabilityId: start.identity.owner,
      exportedAt: start.at.toISOString(),
      head: {
        sequence: start.head.sequence,
        lifecycleRevision: start.head.lifecycleRevision,
      },
      completeness: "complete_snapshot",
      restoreCapability: "isolated_only",
      policies: {
        projector: "stage-e2-15",
        audio: "audio-v3",
        runtime: "descriptions_only",
      },
      counts,
      files: files.map((f) => ({
        path: f.path,
        bytes: f.bytes.byteLength,
        sha256: sha(f.bytes),
        records: f.path.startsWith("records/")
          ? (new TextDecoder().decode(f.bytes).match(/\n/g) ?? []).length
          : 0,
      })),
    };
    const bytes = encode(manifest);
    files.unshift({ path: "manifest.json", bytes });
    const bundle = { files };
    // Also applies the final combined metadata budget, not only DB row estimates.
    const parsed = parseBundle(bundle, this.limits);
    validateClosure(parsed.records, parsed.files, parsed.manifest);
    await this.db.transaction(async (tx) => {
      const head = await this.gate(tx, actor, preparation);
      if (
        head.writeEpoch !== start.head.writeEpoch ||
        head.datasetId !== start.head.datasetId
      )
        throw new DomainError(
          409,
          "导出期间数据入口已变化，请重新导出。",
          "write_epoch_changed",
        );
      await this.auth(tx, actor);
      if (
        (await this.snapshot(tx, actor, head.datasetId)).basis !== start.basis
      )
        invalid("portable_source_changed");
      const expires = new Date(
        Math.min(
          start.at.getTime() + this.ttlMs,
          start.head.expiresAt
            ? new Date(start.head.expiresAt).getTime()
            : Infinity,
        ),
      );
      if (this.now() >= expires) invalid("portable_export_expired");
      await tx.query(
        "INSERT INTO pcl_export_receipts(owner_id,id,digest,basis_hash,status,created_at,expires_at,preparation_run_id) VALUES($1,$2,$3,$4,'valid',$5,$6,$7)",
        [
          actor.ownerId,
          manifest.packageId,
          sha(bytes),
          start.basis,
          start.at.toISOString(),
          expires.toISOString(),
          preparation?.runId ?? null,
        ],
      );
    });
    return bundle;
  }
  private view(run: RunRow): RestoreInspection {
    return {
      runId: run.id,
      status: run.status,
      counts: run.counts,
      active: run.status === "activated",
      expiresAt: iso(run.expires_at),
    };
  }
  private async clear(
    tx: Database,
    actor: Actor,
    run: RunRow,
    status: "cancelled" | "expired" | "rejected",
  ) {
    await tx.query(
      `DELETE FROM pcl_datasets WHERE owner_id=$1 AND id=$2 AND id<>'default' AND id<>${activeDatasetSql}`,
      [actor.ownerId, run.dataset_id],
    );
    await tx.query(
      "UPDATE pcl_restore_runs SET status=$3 WHERE owner_id=$1 AND id=$2",
      [actor.ownerId, run.id, status],
    );
    if (run.preparation_run_id && status !== "cancelled")
      await tx.query(
        "UPDATE pcl_export_receipts SET status='revoked' WHERE owner_id=$1 AND id IN (SELECT source_package_id FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2)",
        [actor.ownerId, run.id],
      );
    run.status = status;
  }
  private async refresh(tx: Database, actor: Actor, run: RunRow) {
    if (!isLive(run.status)) return;
    if (
      await originRevocationDenied(
        tx,
        actor.ownerId,
        run.source_instance,
        run.source_portability_id,
        run.source_package_id,
        run.digest,
      )
    )
      return this.clear(tx, actor, run, "rejected");
    if (this.now().getTime() >= new Date(run.expires_at).getTime())
      await this.clear(tx, actor, run, "expired");
    else if (run.preparation_run_id) {
      const route = await lockOwnerRoute(tx, actor.ownerId);
      if (!route?.maintenanceToken)
        return this.clear(tx, actor, run, "rejected");
      try {
        const receipt = await tx.query(
          "SELECT 1 FROM pcl_export_receipts e JOIN pcl_restore_runs r ON r.owner_id=e.owner_id AND r.source_package_id=e.id WHERE r.owner_id=$1 AND r.id=$2 AND e.status='valid' AND e.digest=r.digest AND e.basis_hash=r.basis_hash AND e.preparation_run_id=r.preparation_run_id AND e.expires_at>$3",
          [actor.ownerId, run.id, this.now().toISOString()],
        );
        if (!receipt.rows.length) return this.clear(tx, actor, run, "rejected");
        const source = await this.gate(tx, actor, {
          runId: run.preparation_run_id,
          maintenance: {
            token: route.maintenanceToken,
            epoch: route.writeEpoch,
          },
        });
        const snapshot = await this.snapshot(tx, actor, source.datasetId);
        if (
          snapshot.basis !== run.basis_hash ||
          (await this.snapshot(tx, actor, run.dataset_id)).contentBasis !==
            snapshot.contentBasis
        )
          await this.clear(tx, actor, run, "rejected");
      } catch (error) {
        if (
          !(error instanceof DomainError) ||
          !(
            [409, 404, 413].includes(error.status) ||
            (error.status === 400 && error.code?.startsWith("portable_"))
          )
        )
          throw error;
        await this.clear(tx, actor, run, "rejected");
      }
    } else if (run.basis_hash) {
      const source = await this.snapshot(
        tx,
        actor,
        (await lockOwner(tx, actor.ownerId)).datasetId,
      );
      if (
        source.basis !== run.basis_hash ||
        (await this.snapshot(tx, actor, run.dataset_id)).contentBasis !==
          source.contentBasis
      )
        await this.clear(tx, actor, run, "rejected");
    }
  }

  async restore(
    actor: Actor,
    input: PortableBundle,
  ): Promise<RestoreInspection> {
    return this.restoreFrom(actor, input);
  }
  async restorePrepared(
    actor: Actor,
    input: PortableBundle,
    preparation: PreparationRef,
  ): Promise<RestoreInspection> {
    return this.restoreFrom(actor, input, preparation);
  }
  private async restoreFrom(
    actor: Actor,
    input: PortableBundle,
    preparation?: PreparationRef,
  ): Promise<RestoreInspection> {
    requireOperation(actor, "manage");
    // Copy and validate all bytes before awaiting; the caller cannot mutate them during import.
    const bundle = parseBundle(input, this.limits);
    validateClosure(bundle.records, bundle.files, bundle.manifest);
    return this.db.transaction(async (tx) => {
      const sourceHead = await this.gate(tx, actor, preparation);
      await this.auth(tx, actor);
      const m = bundle.manifest;
      if (
        await originRevocationDenied(
          tx,
          actor.ownerId,
          m.originInstance,
          m.ownerPortabilityId,
          m.packageId,
          bundle.digest,
        )
      )
        invalid("portable_origin_revoked");
      for (const r of bundle.records.filter(
        (r) => r.type === "pcl_acceptance_amendment_effects",
      ))
        if (
          (
            await tx.query(
              "SELECT 1 FROM pcl_acceptance_amendment_consumptions WHERE owner_id=$1 AND history_key=$2 AND status='deleted'",
              [actor.ownerId, r.data.history_key],
            )
          ).rows.length
        )
          invalid("portable_current_restriction");
      const amendmentSources = bundle.records.filter(
        (r) => r.type === "pcl_acceptance_amendment_sources",
      );
      for (const record of amendmentSources) {
        if (
          (
            await tx.query(
              "SELECT 1 FROM pcl_acceptance_amendment_history WHERE owner_id=$1 AND history_key=$2 AND status='deleted'",
              [actor.ownerId, record.data.history_key],
            )
          ).rows.length
        )
          invalid("portable_current_restriction");
      }
      const businessSources = bundle.records.filter(
        (r) => r.type === "pcl_handover_business_sources",
      );
      const standardSources = bundle.records.filter(
        (r) => r.type === "pcl_handover_standard_sources",
      );
      for (const record of standardSources) {
        validateStandardSourceData(record.data.data);
        if (
          (
            await tx.query(
              "SELECT 1 FROM pcl_handover_standard_replays WHERE owner_id=$1 AND standard_key=$2 AND status='deleted'",
              [actor.ownerId, record.data.standard_key],
            )
          ).rows.length
        )
          invalid("portable_current_restriction");
      }
      for (const record of businessSources) {
        const data = validateBusinessSourceData(record.data.data);
        const { receipt } = readHandoverBusinessReceipt(
          Buffer.from(data.originalBase64, "base64"),
        );
        const key = businessReceiptKey(
          receipt.payload.issuerId,
          receipt.payload.receiptId,
        );
        const deleted = (
          await tx.query(
            "SELECT 1 FROM pcl_handover_business_replays WHERE owner_id=$1 AND receipt_key=$2 AND status='deleted'",
            [actor.ownerId, key],
          )
        ).rows.length;
        if (deleted) invalid("portable_current_restriction");
      }

      if (preparation && m.format_version !== 2)
        invalid("portable_origin_unverified");
      const identity = await this.identity(tx, actor);
      await this.cleanup(tx, actor);
      const prior = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_restore_runs WHERE owner_id=$1 AND digest=$2",
          [actor.ownerId, bundle.digest],
        )
      ).rows[0];
      if (prior) {
        if ((prior.preparation_run_id ?? null) !== (preparation?.runId ?? null))
          invalid("portable_origin_unverified");
        await this.refresh(tx, actor, prior);
        return this.view(prior);
      }
      // Known local deletion remains a veto even if an offline package claims a different origin.
      const deleted = new Set(
        (
          await tx.query<{ entity_kind: string; entity_id: string }>(
            `SELECT entity_kind,entity_id FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}`,
            [actor.ownerId],
          )
        ).rows.map((r) => `${r.entity_kind}:${r.entity_id}`),
      );
      for (const record of bundle.records) {
        const kind =
          record.type === "pcl_captures"
            ? "capture"
            : record.type === "pcl_objects"
              ? "memory"
              : record.type === "pcl_audio"
                ? "audio"
                : null;
        if (kind && deleted.has(`${kind}:${record.data.id}`))
          invalid("portable_current_restriction");
        if (
          record.type === "pcl_audio" &&
          deleted.has(`audio_key:${record.data.key_hash}`)
        )
          invalid("portable_current_restriction");
        if (
          record.type === "pcl_captures" &&
          deleted.has(
            `capture_stream:${hash([record.data.stream_id, record.data.sequence])}`,
          )
        )
          invalid("portable_current_restriction");
      }
      if (m.originInstance !== identity.instance) {
        const archives = bundle.records
          .filter((r) => r.type === "pcl_legacy_records")
          .map((r) => r.data as LegacyArchiveRow);
        const currentLegacy = await legacyLifecycleSnapshot(tx, actor.ownerId);
        for (const restriction of currentLegacy.restrictions)
          if (
            affectedLegacyArchives(archives, restriction.entity_type, [
              restriction.entity_id,
            ]).some((row) => !isRedactedLegacyArchive(row))
          )
            invalid("portable_current_restriction");
        const origins = new Map<
          string,
          { type: "source" | "item"; id: string }
        >();
        for (const row of archives)
          if (["context_sources", "context_items"].includes(row.record_type)) {
            const type =
              row.record_type === "context_sources" ? "source" : "item";
            origins.set(`${type}:${row.origin_id}`, {
              type,
              id: row.origin_id,
            });
          }
        for (const row of bundle.records.filter(
          (r) => r.type === "pcl_legacy_origin_bindings",
        )) {
          const type = row.data.origin_type as "source" | "item",
            id = String(row.data.origin_id);
          origins.set(`${type}:${id}`, { type, id });
        }
        for (const origin of origins.values())
          if (
            (
              await legacyRestrictionsForOrigin(
                tx,
                actor.ownerId,
                origin.type,
                origin.id,
              )
            ).length &&
            affectedLegacyArchives(archives, origin.type, [origin.id]).some(
              (row) => !isRedactedLegacyArchive(row),
            )
          )
            invalid("portable_current_restriction");
      }
      const live = (
        await tx.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pcl_restore_runs WHERE owner_id=$1 AND status IN ('verified_isolated','lifecycle_pending')",
          [actor.ownerId],
        )
      ).rows[0].n;
      if (live >= 2)
        throw new DomainError(
          409,
          "已有两份待检查的恢复，请先取消或完成核对。",
          "restore_capacity_reached",
        );
      let basis: string | null = null;
      let restoreExpiresAt = new Date(this.now().getTime() + this.ttlMs);
      if (m.originInstance === identity.instance) {
        const receipt = (
          await tx.query<{
            digest: string;
            preparation_run_id: string | null;
            basis_hash: string;
            status: string;
            expires_at: Date | string;
          }>(
            "SELECT digest,basis_hash,status,expires_at,preparation_run_id FROM pcl_export_receipts WHERE owner_id=$1 AND id=$2",
            [actor.ownerId, m.packageId],
          )
        ).rows[0];
        if (
          m.ownerPortabilityId !== identity.owner ||
          !receipt ||
          (receipt.preparation_run_id ?? null) !==
            (preparation?.runId ?? null) ||
          receipt.digest !== bundle.digest ||
          receipt.status !== "valid" ||
          this.now().getTime() >= new Date(receipt.expires_at).getTime()
        )
          invalid("portable_origin_unverified");
        basis = (await this.snapshot(tx, actor, sourceHead.datasetId)).basis;
        if (basis !== receipt.basis_hash) invalid("portable_source_changed");
        restoreExpiresAt = new Date(
          Math.min(
            restoreExpiresAt.getTime(),
            new Date(receipt.expires_at).getTime(),
            sourceHead.expiresAt
              ? new Date(sourceHead.expiresAt).getTime()
              : Infinity,
          ),
        );
      } else if (preparation) invalid("portable_origin_unverified");
      const allowed = await columns(tx);
      for (const record of bundle.records) {
        const keys = new Set(Object.keys(record.data));
        if (record.type === "pcl_audio") keys.delete("media");
        const expected = new Set(allowed.get(record.type)!);
        if (
          record.type === "pcl_objects" &&
          !("source_evidence" in record.data)
        )
          expected.delete("source_evidence");
        if (
          keys.size !== expected.size ||
          [...keys].some((k) => !expected.has(k))
        )
          invalid();
        if ("scope" in record.data && record.data.scope !== null)
          requireScope(actor, String(record.data.scope));
      }
      const id = randomUUID();
      const dataset = `restore:${id}`;
      await tx.query("INSERT INTO pcl_datasets(owner_id,id) VALUES($1,$2)", [
        actor.ownerId,
        dataset,
      ]);
      let ordinal = 0;
      for (const [table, group] of descriptors) {
        for (const record of bundle.records.filter((r) => r.type === table)) {
          const data = { ...record.data };
          if (table === "pcl_objects" && !("source_evidence" in data))
            data.source_evidence = [];
          if (group === "processing") {
            await tx.query(
              "INSERT INTO pcl_restored_processing(owner_id,dataset_id,ordinal,record_type,data) VALUES($1,$2,$3,$4,$5::jsonb)",
              [actor.ownerId, dataset, ordinal++, table, JSON.stringify(data)],
            );
          } else {
            let bytes: Uint8Array | null = null;
            if (table === "pcl_heads") {
              data.projection_turn = 0;
              data.audio_turn = 0;
            }
            if (table === "pcl_audio") {
              bytes = bundle.files.get(String((data.media as Row).path))!;
              delete data.media;
            }
            // Table identifiers are fixed server constants. Owner/dataset and media are trusted parameters.
            const sql = `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},$3::jsonb||jsonb_build_object('owner_id',$1::text,'dataset_id',$2::text))).*`;
            if (bytes) {
              // PostgreSQL BYTEA JSON input requires the explicit hex marker.
              data.bytes = "\\x" + Buffer.from(bytes).toString("hex");
              await tx.query(sql, [
                actor.ownerId,
                dataset,
                JSON.stringify(data),
              ]);
            } else
              await tx.query(sql, [
                actor.ownerId,
                dataset,
                JSON.stringify(data),
              ]);
          }
        }
      }
      const run: RunRow = {
        id,
        dataset_id: dataset,
        status:
          basis &&
          !bundle.records.some(
            (r) => r.type === "pcl_acceptance_amendment_effects",
          ) &&
          !amendmentSources.length &&
          !bundle.records.some(
            (r) =>
              r.type === "pcl_tombstones" &&
              r.data.entity_kind === "amendment_source",
          ) &&
          !businessSources.length &&
          !standardSources.length &&
          !bundle.records.some(
            (r) =>
              r.type === "pcl_objects" &&
              Array.isArray(r.data.source_evidence) &&
              r.data.source_evidence.length > 0,
          )
            ? "verified_isolated"
            : "lifecycle_pending",
        counts: m.counts,
        expires_at: restoreExpiresAt,
        source_instance: m.originInstance,
        source_portability_id: m.ownerPortabilityId,
        source_package_id: m.packageId,
        digest: bundle.digest,
        basis_hash: basis,
        preparation_run_id: preparation?.runId ?? null,
      };
      await tx.query(
        `INSERT INTO pcl_restore_runs(owner_id,id,dataset_id,digest,source_package_id,source_instance,source_portability_id,basis_hash,status,counts,created_at,expires_at,preparation_run_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13)`,
        [
          actor.ownerId,
          id,
          dataset,
          bundle.digest,
          m.packageId,
          m.originInstance,
          m.ownerPortabilityId,
          basis,
          run.status,
          JSON.stringify(run.counts),
          this.now().toISOString(),
          iso(run.expires_at),
          run.preparation_run_id,
        ],
      );
      if (
        await originRevocationDenied(
          tx,
          actor.ownerId,
          m.originInstance,
          m.ownerPortabilityId,
          m.packageId,
          bundle.digest,
        )
      )
        throw new DomainError(
          409,
          "来源已撤销此备份，请保留来源沿革。",
          "portable_origin_revoked",
        );
      return this.view(run);
    });
  }
  /** Read-only readiness: no export/import and no client-supplied target dataset. */
  async verifyPreparedRestoration(
    actor: Actor,
    preparation: PreparationRef,
  ): Promise<boolean> {
    requireOperation(actor, "manage");
    return this.db.transaction(async (tx) => {
      await this.gate(tx, actor, preparation);
      await this.auth(tx, actor);
      const runs = await tx.query<RunRow>(
        "SELECT * FROM pcl_restore_runs WHERE owner_id=$1 AND preparation_run_id=$2 AND status='verified_isolated' ORDER BY created_at DESC,id DESC LIMIT 2",
        [actor.ownerId, preparation.runId],
      );
      let verified = false;
      for (const run of runs.rows) {
        await this.refresh(tx, actor, run);
        if (run.status === "verified_isolated") verified = true;
      }
      return verified;
    });
  }
  /** Exact server-only candidate. Rechecks current authority/content; no "latest" selection. */
  async resolvePreparedActivation(
    actor: Actor,
    preparation: PreparationRef,
    restoreRunId: string,
  ) {
    requireOperation(actor, "manage");
    return this.db.transaction(async (tx) => {
      await this.gate(tx, actor, preparation);
      await this.auth(tx, actor);
      const run = (
        await tx.query<
          RunRow & { digest: string; source_portability_id: string }
        >(
          "SELECT * FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2 FOR UPDATE",
          [actor.ownerId, restoreRunId],
        )
      ).rows[0];
      if (!run || run.preparation_run_id !== preparation.runId)
        throw new DomainError(
          409,
          "请选择本次准备对应的准确恢复运行。",
          "activation_restore_mismatch",
        );
      await this.refresh(tx, actor, run);
      const identity = await this.identity(tx, actor);
      if (
        run.status !== "verified_isolated" ||
        run.source_instance !== identity.instance ||
        run.source_portability_id !== identity.owner ||
        !run.basis_hash
      )
        throw new DomainError(
          409,
          "恢复内容或当前控制不可用，请重新核对。",
          "activation_restore_unavailable",
        );
      const restored = await this.snapshot(tx, actor, run.dataset_id);
      return {
        datasetId: run.dataset_id,
        sourceInstance: identity.instance,
        digest: run.digest,
        sourceBasis: run.basis_hash,
        contentBasis: restored.contentBasis,
        lifecycleRevision: restored.legacyLifecycle.revision,
        expiresAt: iso(run.expires_at),
      };
    });
  }
  /** Independent local current-source check for the ordinary native activation consumer. */
  async resolveNativeActivation(actor: Actor, restoreRunId: string) {
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      await this.auth(tx, actor);
      const identity = await this.identity(tx, actor);
      const restored = await this.restoredSealPackage(actor, restoreRunId);
      const run = restored.run;
      if (
        run.status !== "verified_isolated" ||
        run.source_instance !== identity.instance ||
        run.source_portability_id !== identity.owner ||
        !run.basis_hash ||
        run.dataset_id !== `restore:${restoreRunId}`
      )
        invalid("native_restore_unavailable");
      const source = await this.sourceSealPackage(
        actor,
        String(run.source_package_id),
        String(run.digest),
      );
      if (
        source.basisHash !== run.basis_hash ||
        source.contentBasis !== restored.contentBasis ||
        source.sourceDatasetId !== head.datasetId
      )
        invalid("native_restore_source_changed");
      const snapshot = await this.snapshot(tx, actor, String(run.dataset_id));
      assertOrdinaryNativeRecords(snapshot.records);
      return {
        datasetId: String(run.dataset_id),
        sourceDatasetId: head.datasetId,
        sourceInstance: identity.instance,
        sourcePortabilityId: identity.owner,
        packageId: String(run.source_package_id),
        digest: String(run.digest),
        sourceBasis: source.basisHash,
        contentBasis: restored.contentBasis,
        lifecycleRevision: source.lifecycleRevision,
        runHash: restored.runHash,
        expiresAt: new Date(
          Math.min(
            Date.parse(source.receiptExpiresAt),
            Date.parse(String(run.expires_at)),
          ),
        ).toISOString(),
      };
    });
  }
  /** Exact native export for a separate challenge-bound source seal; no new export or renewal. */
  async sourceSealPackage(actor: Actor, packageId: string, digest: string) {
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      await this.auth(tx, actor);
      const identity = await this.identity(tx, actor);
      const rows = (
        await tx.query<{ row: Row }>(
          "SELECT to_jsonb(e) AS row FROM pcl_export_receipts e WHERE owner_id=$1 AND id=$2 AND digest=$3 AND preparation_run_id IS NULL AND status='valid' AND expires_at>$4",
          [actor.ownerId, packageId, digest, this.now().toISOString()],
        )
      ).rows;
      if (rows.length !== 1) invalid("portable_source_seal_unavailable");
      const receipt = rows[0].row,
        snapshot = await this.snapshot(tx, actor, head.datasetId);
      if (receipt.basis_hash !== snapshot.basis)
        invalid("portable_source_changed");
      return {
        sourceInstance: identity.instance,
        sourcePortabilityId: identity.owner,
        sourceDatasetId: head.datasetId,
        sourceWriteEpoch: head.writeEpoch,
        basisHash: snapshot.basis,
        contentBasis: snapshot.contentBasis,
        lifecycleRevision: snapshot.legacyLifecycle.revision,
        receiptExpiresAt: iso(String(receipt.expires_at)),
      };
    });
  }
  /** Source-side transfer consumer; exact ordinary export and actual current native rows. */
  async nativeTransferSource(actor: Actor, packageId: string, digest: string) {
    const source = await this.sourceSealPackage(actor, packageId, digest);
    const snapshot = await this.snapshot(
      this.db,
      actor,
      source.sourceDatasetId,
    );
    assertOrdinaryNativeRecords(snapshot.records);
    if (
      snapshot.basis !== source.basisHash ||
      snapshot.contentBasis !== source.contentBasis
    )
      invalid("portable_source_changed");
    return source;
  }
  /** Caller holds owner route lock and independently verifies its frozen receipt. No active-route bypass for ordinary readers. */
  async verifyFrozenNativeTransfer(
    actor: Actor,
    value: {
      packageId: string;
      digest: string;
      sourceInstance: string;
      sourcePortabilityId: string;
      sourceDatasetId: string;
      sourceBasis: string;
      contentBasis: string;
    },
    personless = false,
  ) {
    await this.auth(this.db, actor);
    const identity = await this.identity(this.db, actor);
    if (
      identity.instance !== value.sourceInstance ||
      identity.owner !== value.sourcePortabilityId
    )
      invalid("native_transfer_source_changed");
    const receipts = (
      await this.db.query<{ basis_hash: string }>(
        "SELECT basis_hash FROM pcl_export_receipts WHERE owner_id=$1 AND id=$2 AND digest=$3 AND preparation_run_id IS NULL AND status='valid'",
        [actor.ownerId, value.packageId, value.digest],
      )
    ).rows;
    if (receipts.length !== 1 || receipts[0].basis_hash !== value.sourceBasis)
      invalid("native_transfer_source_changed");
    const snapshot = await this.snapshot(this.db, actor, value.sourceDatasetId);
    assertOrdinaryNativeRecords(snapshot.records);
    if (personless) assertPersonlessRecords(snapshot.records);
    if (
      snapshot.basis !== value.sourceBasis ||
      snapshot.contentBasis !== value.contentBasis
    )
      invalid("native_transfer_source_changed");
  }
  /** New remote consumer only: local copy and target identity, never a cached package qualification. */
  async resolveTransferActivation(
    actor: Actor,
    restoreRunId: string,
    receipt: NativeTransferFreezeReceipt,
    ordinaryPeople = false,
  ) {
    const head = await lockOwner(this.db, actor.ownerId);
    await this.auth(this.db, actor);
    const identity = await this.identity(this.db, actor);
    const restored = await this.restoredSealPackage(actor, restoreRunId),
      r = restored.run;
    if (
      !["verified_isolated", "lifecycle_pending"].includes(String(r.status)) ||
      r.dataset_id !== `restore:${restoreRunId}` ||
      receipt.target.targetOwnerId !== actor.ownerId ||
      receipt.target.targetInstance !== identity.instance ||
      receipt.target.targetPortabilityId !== identity.owner ||
      receipt.sourceInstance === identity.instance ||
      r.source_instance !== receipt.sourceInstance ||
      r.source_portability_id !== receipt.sourcePortabilityId ||
      r.source_package_id !== receipt.packageId ||
      r.digest !== receipt.digest ||
      (r.basis_hash !== null && r.basis_hash !== receipt.sourceBasis) ||
      restored.contentBasis !== receipt.contentBasis
    )
      invalid("native_transfer_copy_changed");
    const snapshot = await this.snapshot(this.db, actor, String(r.dataset_id));
    if (ordinaryPeople) {
      assertOrdinaryNativeRecords(snapshot.records);
      await this.ordinaryTransferPeople(actor, String(r.dataset_id));
    } else assertPersonlessRecords(snapshot.records);
    return {
      datasetId: String(r.dataset_id),
      sourceDatasetId: head.datasetId,
      sourceInstance: receipt.sourceInstance,
      sourcePortabilityId: receipt.sourcePortabilityId,
      packageId: receipt.packageId,
      digest: receipt.digest,
      sourceBasis: receipt.sourceBasis,
      contentBasis: receipt.contentBasis,
      lifecycleRevision: snapshot.legacyLifecycle.revision,
      runHash: restored.runHash,
      expiresAt: iso(String(r.expires_at)),
    };
  }
  /** Frozen-source/isolated-copy consumers only. No route bypass or identity rewrite. */
  async ordinaryTransferPeople(actor: Actor, datasetId: string) {
    await this.auth(this.db, actor);
    const snapshot = await this.snapshot(this.db, actor, datasetId);
    assertOrdinaryNativeRecords(snapshot.records);
    const people = snapshot.records.filter(
      (r) =>
        r.type === "pcl_objects" &&
        (r.data.payload as Row)?.kind === "entity" &&
        (r.data.payload as Row)?.entityType === "person",
    );
    const ids = new Set(people.map((r) => String(r.data.id)));
    const history = snapshot.records.filter(
      (r) =>
        (r.type === "pcl_objects" && ids.has(String(r.data.id))) ||
        (r.type === "pcl_object_versions" &&
          ((r.data.snapshot as Row)?.payload as Row)?.kind === "entity" &&
          ((r.data.snapshot as Row)?.payload as Row)?.entityType ===
            "person") ||
        (r.type === "pcl_tombstones" &&
          r.data.entity_kind === "memory" &&
          ids.has(String(r.data.entity_id))),
    );
    if (
      !people.some((r) => !r.data.superseded) ||
      people.length > 128 ||
      history.length > 4096 ||
      Buffer.byteLength(JSON.stringify(history)) > 1048576
    )
      invalid("native_person_transfer_capacity");
    return hash(history);
  }
  async transferTargetIdentity(actor: Actor) {
    await lockOwner(this.db, actor.ownerId);
    await this.auth(this.db, actor);
    return this.identity(this.db, actor);
  }
  /** Actual isolated content, not a caller-supplied manifest or digest. No refresh/writes. */
  async restoredSealPackage(
    actor: Actor,
    restoreRunId: string,
    personless = false,
  ) {
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      await this.auth(tx, actor);
      const rows = (
        await tx.query<{ row: Row }>(
          "SELECT to_jsonb(r) AS row FROM pcl_restore_runs r WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, restoreRunId],
        )
      ).rows;
      if (rows.length !== 1) invalid("portable_restore_unavailable");
      const run = rows[0].row;
      if (
        run.preparation_run_id ||
        !isLive(String(run.status)) ||
        run.dataset_id === head.datasetId ||
        run.dataset_id === "default" ||
        this.now().getTime() >= Date.parse(String(run.expires_at))
      )
        invalid("portable_restore_unavailable");
      if (
        await originRevocationDenied(
          tx,
          actor.ownerId,
          String(run.source_instance),
          String(run.source_portability_id),
          String(run.source_package_id),
          String(run.digest),
        )
      )
        invalid("portable_origin_revoked");
      const snapshot = await this.snapshot(tx, actor, String(run.dataset_id));
      if (personless) assertPersonlessRecords(snapshot.records);
      return { run, runHash: hash(run), contentBasis: snapshot.contentBasis };
    });
  }
  /** Final HTTP publication gate, after ZIP generation. No receipt grants write authority. */
  async verifyNativeExport(
    actor: Actor,
    reference: { packageId: string; digest: string },
  ): Promise<void> {
    return this.db.transaction(async (tx) => {
      const head = await lockOwner(tx, actor.ownerId);
      await this.auth(tx, actor);
      const receipt = (
        await tx.query<{ basis_hash: string }>(
          "SELECT basis_hash FROM pcl_export_receipts WHERE owner_id=$1 AND id=$2 AND digest=$3 AND preparation_run_id IS NULL AND status='valid' AND expires_at>$4",
          [
            actor.ownerId,
            reference.packageId,
            reference.digest,
            this.now().toISOString(),
          ],
        )
      ).rows[0];
      if (
        !receipt ||
        (await this.snapshot(tx, actor, head.datasetId)).basis !==
          receipt.basis_hash
      )
        throw new DomainError(
          409,
          "备份生成期间资料已变化，请重新下载。",
          "portable_export_changed",
        );
    });
  }
  /** Bounded metadata only. Ordinary restoration status cannot select or activate a dataset. */
  async listRestorations(
    actor: Actor,
  ): Promise<{ records: RestoreInspection[]; hasMore: boolean }> {
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await this.auth(tx, actor);
      const runs = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_restore_runs WHERE owner_id=$1 AND preparation_run_id IS NULL ORDER BY created_at DESC,id DESC LIMIT 21",
          [actor.ownerId],
        )
      ).rows;
      const records: RestoreInspection[] = [];
      for (const run of runs.slice(0, 20)) {
        await this.refresh(tx, actor, run);
        records.push(this.view(run));
      }
      return { records, hasMore: runs.length > 20 };
    });
  }
  async inspect(actor: Actor, runId: string): Promise<RestoreInspection> {
    requireOperation(actor, "manage");
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await this.auth(tx, actor);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, runId],
        )
      ).rows[0];
      if (!run)
        throw new DomainError(404, "找不到恢复运行。", "restore_not_found");
      if (!run.preparation_run_id) await lockOwner(tx, actor.ownerId);
      await this.refresh(tx, actor, run);
      return this.view(run);
    });
  }
  async cancel(actor: Actor, runId: string): Promise<RestoreInspection> {
    requireOperation(actor, "manage");
    return this.db.transaction(async (tx) => {
      await lockOwnerRoute(tx, actor.ownerId);
      await this.auth(tx, actor);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_restore_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, runId],
        )
      ).rows[0];
      if (!run)
        throw new DomainError(404, "找不到恢复运行。", "restore_not_found");
      if (!run.preparation_run_id) await lockOwner(tx, actor.ownerId);
      if (isLive(run.status)) await this.clear(tx, actor, run, "cancelled");
      return this.view(run);
    });
  }
}
