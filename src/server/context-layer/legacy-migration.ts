import { invalidatePreparationPackages } from "./legacy-migration-control";
import {
  authorizeLegacyControl,
  legacyLifecycleSnapshot,
} from "./legacy-lifecycle";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type {
  LegacyMigrationInspection,
  MigrationReadiness,
  LegacyMigrationReport,
} from "../../shared/legacy-migration";
import type { Database } from "../database";
import { DomainError } from "../core";
import {
  assertOwnerRoute,
  lockOwnerRoute,
  type OwnerRoute,
} from "../owner-routing";
import { authorizeScope, hash, iso } from "./common";
import {
  legacyTables,
  planLegacy,
  type LegacyPlan,
  type LegacyRow,
} from "./legacy-mapping";
import type { MaintenanceTicket } from "./maintenance";

const ticketSchema = z.strictObject({
  token: z.uuid(),
  epoch: z.number().int().min(1).max(2147483646),
});
const prepareSchema = z.strictObject({
  maintenance: ticketSchema,
  snapshotToken: z.string().regex(/^[a-f0-9]{64}$/),
});
const runSchema = z.uuid();
export interface PreparationRef {
  runId: string;
  maintenance: MaintenanceTicket;
}
interface RunRow {
  id: string;
  dataset_id: string;
  maintenance_token: string;
  write_epoch: number;
  snapshot_hash: string;
  prepared_hash: string | null;
  status: LegacyMigrationInspection["status"];
  report: LegacyMigrationReport;
  expires_at: Date | string;
}
function fail(
  code: string,
  status = 409,
  message = "迁移准备已变化，请重新检查当前资料。",
): never {
  throw new DomainError(status, message, code);
}
/** Deterministic, bounded legacy preparation. It cannot activate data or accept client records. */
export class LegacyMigrationService {
  private readonly now: () => Date;
  private readonly ttlMs: number;
  private readonly maxRecords: number;
  private readonly metadataBytes: number;
  constructor(
    private readonly db: Database,
    options: {
      now?: () => Date;
      ttlMs?: number;
      maxRecords?: number;
      metadataBytes?: number;
    } = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.ttlMs ?? 86400000;
    this.maxRecords = options.maxRecords ?? 1000;
    this.metadataBytes = options.metadataBytes ?? 16777216;
    if (
      !Number.isSafeInteger(this.ttlMs) ||
      this.ttlMs < 1 ||
      this.ttlMs > 604800000 ||
      !Number.isSafeInteger(this.maxRecords) ||
      this.maxRecords < 1 ||
      this.maxRecords > 1000 ||
      !Number.isSafeInteger(this.metadataBytes) ||
      this.metadataBytes < 1 ||
      this.metadataBytes > 16777216
    )
      throw Error("Invalid legacy preparation limits");
  }
  private authorize(actor: Actor) {
    authorizeLegacyControl(actor);
  }
  private async lock(tx: Database, actor: Actor): Promise<OwnerRoute> {
    const route = await lockOwnerRoute(tx, actor.ownerId);
    if (!route) fail("not_found", 404);
    await authorizeScope(tx, actor, "personal", "manage");
    await authorizeScope(tx, actor, "work", "manage");
    return route;
  }
  private requireMaintenance(route: OwnerRoute, ticket: MaintenanceTicket) {
    if (
      route.backend !== "legacy" ||
      route.datasetId !== "default" ||
      route.mode !== "maintenance" ||
      route.maintenanceToken !== ticket.token ||
      route.writeEpoch !== ticket.epoch
    )
      fail("migration_maintenance_lost");
  }
  private async snapshot(tx: Database, actor: Actor) {
    // Same order as old core and worker. This table may be absent for an empty account.
    await tx.query(
      "SELECT revision FROM context_state WHERE owner_id=$1 FOR UPDATE",
      [actor.ownerId],
    );
    const rows: LegacyRow[] = [];
    let bytes = 0;
    for (const type of legacyTables) {
      const available = this.maxRecords - rows.length;
      const size = (
        await tx.query<{ n: number; bytes: number }>(
          `SELECT count(*)::int AS n,COALESCE(sum(octet_length(record::text)),0)::bigint AS bytes FROM
        (SELECT to_jsonb(t)-'owner_id'-'lease_token' AS record FROM ${type} t WHERE owner_id=$1 ORDER BY (to_jsonb(t)-'owner_id'-'lease_token')::text LIMIT $2) bounded`,
          [actor.ownerId, available + 1],
        )
      ).rows[0];
      if (
        Number(size.n) > available ||
        bytes + Number(size.bytes) > this.metadataBytes
      )
        fail(
          "migration_limit_exceeded",
          413,
          "旧资料超过本次检查容量，请先扩容后重试。",
        );
      bytes += Number(size.bytes);
      const result = await tx.query<{ data: Record<string, unknown> }>(
        `SELECT to_jsonb(t)-'owner_id'-'lease_token' AS data FROM ${type} t WHERE owner_id=$1 ORDER BY (to_jsonb(t)-'owner_id'-'lease_token')::text LIMIT $2`,
        [actor.ownerId, available + 1],
      );
      rows.push(...result.rows.map((r) => ({ type, data: r.data })));
    }
    let targetEmpty = true;
    for (const table of [
      "pcl_captures",
      "pcl_objects",
      "pcl_audio",
      "pcl_commits",
      "pcl_tombstones",
      "pcl_outcomes",
      "pcl_future_completions",
      "pcl_legacy_origin_bindings",
      "pcl_legacy_records",
    ]) {
      if (
        (
          await tx.query(
            `SELECT 1 FROM ${table} WHERE owner_id=$1 AND dataset_id='default' LIMIT 1`,
            [actor.ownerId],
          )
        ).rows.length
      ) {
        targetEmpty = false;
        break;
      }
    }
    const heads = await tx.query<{
      sequence: number;
      lifecycle_revision: number;
    }>(
      "SELECT sequence,lifecycle_revision FROM pcl_heads WHERE owner_id=$1 AND dataset_id='default'",
      [actor.ownerId],
    );
    if (
      heads.rows.some(
        (h) => Number(h.sequence) > 0 || Number(h.lifecycle_revision) > 0,
      )
    )
      targetEmpty = false;
    const lifecycle = await legacyLifecycleSnapshot(tx, actor.ownerId);
    const token = hash({
      policy: "legacy-mapping-2",
      rows,
      targetEmpty,
      lifecycle,
    });
    return { rows, targetEmpty, token, lifecycle };
  }
  async preview(
    actor: Actor,
    maintenance?: MaintenanceTicket,
  ): Promise<LegacyMigrationReport> {
    this.authorize(actor);
    if (maintenance && !ticketSchema.safeParse(maintenance).success)
      fail("invalid_migration", 400);
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      if (maintenance) this.requireMaintenance(route, maintenance);
      else assertOwnerRoute(route, "legacy");
      const snapshot = await this.snapshot(tx, actor);
      return planLegacy(
        snapshot.rows,
        snapshot.token,
        this.now(),
        snapshot.targetEmpty,
        2000,
        this.metadataBytes,
        snapshot.lifecycle.restrictions,
      ).report;
    });
  }
  private view(run: RunRow): LegacyMigrationInspection {
    return {
      runId: run.id,
      status: run.status,
      active: run.status === "activated",
      report: run.report,
      expiresAt: iso(run.expires_at),
    };
  }
  private async clear(
    tx: Database,
    actor: Actor,
    run: RunRow,
    status: RunRow["status"],
  ) {
    await invalidatePreparationPackages(tx, actor.ownerId, run.id);
    await tx.query(
      "DELETE FROM pcl_datasets WHERE owner_id=$1 AND id=$2 AND id<>'default' AND id<>(SELECT active_dataset_id FROM pcl_owner_routes WHERE owner_id=$1)",
      [actor.ownerId, run.dataset_id],
    );
    await tx.query(
      "UPDATE pcl_legacy_exports SET status='revoked' WHERE owner_id=$1 AND run_id=$2",
      [actor.ownerId, run.id],
    );
    run.status = status;
    run.report = { ...run.report, details: [], detailsComplete: false };
    await tx.query(
      "UPDATE pcl_legacy_migration_runs SET status=$3,report=$4::jsonb WHERE owner_id=$1 AND id=$2",
      [actor.ownerId, run.id, status, JSON.stringify(run.report)],
    );
  }
  private async refresh(
    tx: Database,
    actor: Actor,
    route: OwnerRoute,
    run: RunRow,
  ) {
    if (run.status !== "prepared_isolated") return;
    if (this.now().getTime() >= new Date(run.expires_at).getTime())
      await this.clear(tx, actor, run, "expired");
    else if (
      route.mode !== "maintenance" ||
      route.maintenanceToken !== run.maintenance_token ||
      route.writeEpoch !== Number(run.write_epoch) ||
      route.backend !== "legacy" ||
      route.datasetId !== "default" ||
      (await this.snapshot(tx, actor)).token !== run.snapshot_hash
    )
      await this.clear(tx, actor, run, "stale");
  }
  private async cleanup(tx: Database, actor: Actor) {
    const expired = await tx.query<RunRow>(
      "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND status='prepared_isolated' AND expires_at<=$2 ORDER BY expires_at,id LIMIT 20",
      [actor.ownerId, this.now().toISOString()],
    );
    for (const run of expired.rows) await this.clear(tx, actor, run, "expired");
  }
  private async write(
    tx: Database,
    actor: Actor,
    dataset: string,
    plan: LegacyPlan,
  ) {
    await tx.query("INSERT INTO pcl_datasets(owner_id,id) VALUES($1,$2)", [
      actor.ownerId,
      dataset,
    ]);
    await tx.query("INSERT INTO pcl_heads(owner_id,dataset_id) VALUES($1,$2)", [
      actor.ownerId,
      dataset,
    ]);
    let sequence = 0;
    const journal = async (
      operation: string,
      target: string,
      input: unknown,
    ) => {
      sequence++;
      await tx.query(
        "INSERT INTO pcl_commits(owner_id,dataset_id,sequence,idempotency_key,input_hash,operation,target_id,target_revision) VALUES($1,$2,$3,$4,$5,$6,$7,1)",
        [
          actor.ownerId,
          dataset,
          sequence,
          `legacy:${sequence}`,
          hash(input),
          operation,
          target,
        ],
      );
      return sequence;
    };
    for (const capture of plan.captures) {
      await tx.query(
        "INSERT INTO pcl_captures(owner_id,dataset_id,id,stream_id,sequence,scope,revision,data) VALUES($1,$2,$3,$4,$5,$6,1,$7::jsonb)",
        [
          actor.ownerId,
          dataset,
          capture.id,
          capture.data.streamId,
          capture.data.sequence,
          capture.scope,
          JSON.stringify(capture.data),
        ],
      );
      await tx.query(
        "INSERT INTO pcl_capture_versions(owner_id,dataset_id,capture_id,revision,data) VALUES($1,$2,$3,1,$4::jsonb)",
        [actor.ownerId, dataset, capture.id, JSON.stringify(capture.data)],
      );
      await journal("ingest_capture", capture.id, capture.data);
    }
    for (const object of plan.objects) {
      const commitSequence = await journal("commit_memory", object.id, object);
      await tx.query(
        "INSERT INTO pcl_objects(owner_id,dataset_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence,superseded) VALUES($1,$2,$3,$4,1,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9)",
        [
          actor.ownerId,
          dataset,
          object.id,
          object.scope,
          JSON.stringify(object.payload),
          JSON.stringify(object.sourceRefs),
          JSON.stringify(object.derivedFrom),
          commitSequence,
          object.superseded,
        ],
      );
      await tx.query(
        "INSERT INTO pcl_object_versions(owner_id,dataset_id,object_id,revision,snapshot,commit_sequence) VALUES($1,$2,$3,1,$4::jsonb,$5)",
        [
          actor.ownerId,
          dataset,
          object.id,
          JSON.stringify({
            ...object,
            revision: 1,
            commitSequence,
            dependenciesValid: true,
          }),
          commitSequence,
        ],
      );
    }
    for (const binding of plan.bindings)
      await tx.query(
        "INSERT INTO pcl_legacy_origin_bindings(owner_id,dataset_id,origin_type,origin_id,origin_revision,target_kind,target_id,target_revision) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          actor.ownerId,
          dataset,
          binding.originType,
          binding.originId,
          binding.originRevision,
          binding.targetKind,
          binding.targetId,
          binding.targetRevision,
        ],
      );
    for (const [ordinal, r] of plan.records.entries())
      await tx.query(
        "INSERT INTO pcl_legacy_records(owner_id,dataset_id,ordinal,record_type,origin_id,disposition,data,mapping,reasons) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)",
        [
          actor.ownerId,
          dataset,
          ordinal,
          r.type,
          r.originId,
          r.disposition,
          JSON.stringify(r.data),
          JSON.stringify(r.mapping),
          JSON.stringify(r.reasons),
        ],
      );
    await tx.query(
      "UPDATE pcl_heads SET sequence=$3 WHERE owner_id=$1 AND dataset_id=$2",
      [actor.ownerId, dataset, sequence],
    );
    // No live State/audio jobs. Original jobs, usage and pending proposals remain inspection records.
  }
  private async preparedRecords(
    tx: Database,
    actor: Actor,
    dataset: string,
    restrictionCount: number,
  ) {
    const unexpected = [
      "pcl_idempotency",
      "pcl_tombstones",
      "pcl_audio",
      "pcl_audio_versions",
      "pcl_audio_capture_links",
      "pcl_audio_memory_links",
      "pcl_audio_edits",
      "pcl_audio_work",
      "pcl_jobs",
      "pcl_state",
      "pcl_context_reads",
      "pcl_input_waits",
      "pcl_outcomes",
      "pcl_outcome_journal",
      "pcl_future_completions",
      "pcl_restored_processing",
    ]
      .map(
        (table) => `SELECT 1 FROM ${table} WHERE owner_id=$1 AND dataset_id=$2`,
      )
      .join(" UNION ALL ");
    if (
      (await tx.query(`${unexpected} LIMIT 1`, [actor.ownerId, dataset])).rows
        .length
    )
      return null;
    let bytes = 0;
    const records: { type: string; data: Record<string, unknown> }[] = [];
    for (const table of [
      "pcl_heads",
      "pcl_captures",
      "pcl_capture_versions",
      "pcl_objects",
      "pcl_object_versions",
      "pcl_commits",
      "pcl_legacy_records",
      "pcl_legacy_origin_bindings",
    ] as const) {
      const size = (
        await tx.query<{ n: number; bytes: number }>(
          `SELECT count(*)::int AS n,COALESCE(sum(octet_length(record::text)),0)::bigint AS bytes FROM (SELECT to_jsonb(t)-'owner_id'-'dataset_id' AS record FROM ${table} t WHERE owner_id=$1 AND dataset_id=$2 LIMIT $3) bounded`,
          [actor.ownerId, dataset, 2001 - records.length - restrictionCount],
        )
      ).rows[0];
      bytes += Number(size.bytes);
      if (
        records.length + Number(size.n) + restrictionCount > 2000 ||
        bytes > this.metadataBytes
      )
        fail("migration_limit_exceeded", 413);
      const result = await tx.query<{ data: Record<string, unknown> }>(
        `SELECT to_jsonb(t)-'owner_id'-'dataset_id' AS data FROM ${table} t WHERE owner_id=$1 AND dataset_id=$2 ORDER BY (to_jsonb(t)-'owner_id'-'dataset_id')::text LIMIT $3`,
        [actor.ownerId, dataset, 2001 - records.length - restrictionCount],
      );
      records.push(...result.rows.map((r) => ({ type: table, data: r.data })));
      if (records.length + restrictionCount > 2000)
        fail("migration_limit_exceeded", 413);
    }
    return records;
  }
  async prepare(
    actor: Actor,
    input: { maintenance: MaintenanceTicket; snapshotToken: string },
  ): Promise<LegacyMigrationInspection> {
    this.authorize(actor);
    const parsed = prepareSchema.safeParse(input);
    if (!parsed.success) fail("invalid_migration", 400);
    const request = parsed.data;
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      this.requireMaintenance(route, request.maintenance);
      await this.cleanup(tx, actor);
      const prior = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND maintenance_token=$2 AND write_epoch=$3 AND snapshot_hash=$4",
          [
            actor.ownerId,
            request.maintenance.token,
            request.maintenance.epoch,
            request.snapshotToken,
          ],
        )
      ).rows[0];
      if (prior) {
        await this.refresh(tx, actor, route, prior);
        return this.view(prior);
      }
      const snapshot = await this.snapshot(tx, actor);
      if (snapshot.token !== request.snapshotToken)
        fail("migration_source_changed");
      const at = this.now();
      const plan = planLegacy(
        snapshot.rows,
        snapshot.token,
        at,
        snapshot.targetEmpty,
        2000,
        this.metadataBytes,
        snapshot.lifecycle.restrictions,
      );
      if (plan.report.status === "blocked")
        fail(
          "migration_requires_review",
          409,
          "迁移检查有未解决的问题，请先按报告核对。",
        );
      const active = await tx.query(
        "SELECT id FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND status='prepared_isolated' LIMIT 2",
        [actor.ownerId],
      );
      if (active.rows.length >= 2)
        fail(
          "migration_capacity_reached",
          409,
          "已有两份迁移准备，请先取消不用的准备。",
        );
      const id = randomUUID(),
        dataset = `migrate:${id}`,
        expires = new Date(at.getTime() + this.ttlMs).toISOString();
      await this.write(tx, actor, dataset, plan);
      const preparedRecords = await this.preparedRecords(
        tx,
        actor,
        dataset,
        snapshot.lifecycle.restrictions.length,
      );
      if (!preparedRecords) fail("migration_preparation_changed");
      const preparedHash = hash({
        records: preparedRecords,
        report: plan.report,
      });
      await tx.query(
        "INSERT INTO pcl_legacy_migration_runs(owner_id,id,dataset_id,maintenance_token,write_epoch,snapshot_hash,status,report,created_at,expires_at,prepared_hash) VALUES($1,$2,$3,$4,$5,$6,'prepared_isolated',$7::jsonb,$8,$9,$10)",
        [
          actor.ownerId,
          id,
          dataset,
          request.maintenance.token,
          request.maintenance.epoch,
          request.snapshotToken,
          JSON.stringify(plan.report),
          at.toISOString(),
          expires,
          preparedHash,
        ],
      );
      return {
        runId: id,
        status: "prepared_isolated",
        active: false,
        report: plan.report,
        expiresAt: expires,
      };
    });
  }
  async inspect(actor: Actor, id: string) {
    this.authorize(actor);
    if (!runSchema.safeParse(id).success) fail("invalid_migration", 400);
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!run) fail("not_found", 404);
      await this.refresh(tx, actor, route, run);
      return this.view(run);
    });
  }
  /** Server-only resolution under the same transaction as formal export/restore. No arbitrary dataset input. */
  async resolvePrepared(actor: Actor, input: PreparationRef) {
    this.authorize(actor);
    const parsed = z
      .strictObject({ runId: runSchema, maintenance: ticketSchema })
      .safeParse(input);
    if (!parsed.success) fail("invalid_migration", 400);
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      this.requireMaintenance(route, parsed.data.maintenance);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, parsed.data.runId],
        )
      ).rows[0];
      if (!run) fail("not_found", 404);
      await this.refresh(tx, actor, route, run);
      if (run.status !== "prepared_isolated")
        fail("migration_preparation_unavailable");
      const lifecycle = await legacyLifecycleSnapshot(tx, actor.ownerId);
      const records = await this.preparedRecords(
        tx,
        actor,
        run.dataset_id,
        lifecycle.restrictions.length,
      );
      if (
        !records ||
        !run.prepared_hash ||
        hash({ records, report: run.report }) !== run.prepared_hash
      )
        fail("migration_preparation_changed");
      const head = (
        await tx.query<{ sequence: number; lifecycle_revision: number }>(
          "SELECT sequence,lifecycle_revision FROM pcl_heads WHERE owner_id=$1 AND dataset_id=$2 FOR UPDATE",
          [actor.ownerId, run.dataset_id],
        )
      ).rows[0];
      if (!head) fail("migration_preparation_changed");
      return {
        datasetId: run.dataset_id,
        sequence: Number(head.sequence),
        lifecycleRevision: Number(head.lifecycle_revision),
        writeEpoch: route.writeEpoch,
        expiresAt: iso(run.expires_at),
      };
    });
  }
  /** Complete bounded preparation inspection only; no restore or activation authority. */
  async exportPrepared(
    actor: Actor,
    input: { runId: string; maintenance: MaintenanceTicket },
  ) {
    this.authorize(actor);
    const parsed = z
      .strictObject({ runId: runSchema, maintenance: ticketSchema })
      .safeParse(input);
    if (!parsed.success) fail("invalid_migration", 400);
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      this.requireMaintenance(route, parsed.data.maintenance);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, parsed.data.runId],
        )
      ).rows[0];
      if (!run) fail("not_found", 404);
      await this.refresh(tx, actor, route, run);
      if (run.status !== "prepared_isolated")
        return { status: "unavailable" as const, active: false as const };
      const lifecycle = await legacyLifecycleSnapshot(tx, actor.ownerId);
      const records = await this.preparedRecords(
        tx,
        actor,
        run.dataset_id,
        lifecycle.restrictions.length,
      );
      if (
        !records ||
        !run.prepared_hash ||
        hash({ records, report: run.report }) !== run.prepared_hash
      ) {
        await this.clear(tx, actor, run, "stale");
        return { status: "unavailable" as const, active: false as const };
      }
      const id = randomUUID(),
        expiresAt = iso(run.expires_at);
      const value = {
        format: "pcl-legacy-preparation",
        formatVersion: 1,
        schemaVersion: 17,
        capability: "isolated_inspection_only",
        exportId: id,
        runId: run.id,
        mappingPolicy: "legacy-mapping-2",
        snapshotToken: run.snapshot_hash,
        writeEpoch: route.writeEpoch,
        exportedAt: this.now().toISOString(),
        expiresAt,
        report: run.report,
        lifecycle: { ...lifecycle, authority: "snapshot_description_only" },
        records,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(value));
      if (bytes.byteLength > this.metadataBytes)
        fail("migration_limit_exceeded", 413);
      const digest = createHash("sha256").update(bytes).digest("hex");
      await tx.query(
        "INSERT INTO pcl_legacy_exports(owner_id,id,run_id,digest,lifecycle_revision,write_epoch,status,expires_at) VALUES($1,$2,$3,$4,$5,$6,'valid',$7)",
        [
          actor.ownerId,
          id,
          run.id,
          digest,
          lifecycle.revision,
          route.writeEpoch,
          expiresAt,
        ],
      );
      return {
        status: "exported" as const,
        active: false as const,
        exportId: id,
        digest,
        file: { path: `legacy-preparation-${id}.json`, bytes },
      };
    });
  }
  async inspectExport(actor: Actor, id: string) {
    this.authorize(actor);
    if (!runSchema.safeParse(id).success) fail("invalid_migration", 400);
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      const receipt = (
        await tx.query<{
          run_id: string;
          status: string;
          lifecycle_revision: number;
          write_epoch: number;
        }>(
          "SELECT run_id,status,lifecycle_revision,write_epoch FROM pcl_legacy_exports WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!receipt) fail("not_found", 404);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, receipt.run_id],
        )
      ).rows[0];
      await this.refresh(tx, actor, route, run);
      const lifecycle = await legacyLifecycleSnapshot(tx, actor.ownerId);
      if (
        run.status === "prepared_isolated" &&
        (!run.prepared_hash ||
          hash({
            records: await this.preparedRecords(
              tx,
              actor,
              run.dataset_id,
              lifecycle.restrictions.length,
            ),
            report: run.report,
          }) !== run.prepared_hash)
      )
        await this.clear(tx, actor, run, "stale");
      const valid =
        receipt.status === "valid" &&
        run.status === "prepared_isolated" &&
        lifecycle.revision === receipt.lifecycle_revision &&
        route.writeEpoch === receipt.write_epoch;
      if (!valid)
        await tx.query(
          "UPDATE pcl_legacy_exports SET status='revoked' WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, id],
        );
      return {
        exportId: id,
        status: valid ? ("valid" as const) : ("revoked" as const),
        active: false as const,
      };
    });
  }
  async readiness(
    actor: Actor,
    input: { runId: string; maintenance: MaintenanceTicket },
  ): Promise<MigrationReadiness> {
    this.authorize(actor);
    const parsed = z
      .strictObject({ runId: runSchema, maintenance: ticketSchema })
      .safeParse(input);
    if (!parsed.success) fail("invalid_migration", 400);
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      this.requireMaintenance(route, parsed.data.maintenance);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, parsed.data.runId],
        )
      ).rows[0];
      if (!run) fail("not_found", 404);
      await this.refresh(tx, actor, route, run);
      if (run.status === "prepared_isolated") {
        const lifecycle = await legacyLifecycleSnapshot(tx, actor.ownerId);
        const records = await this.preparedRecords(
          tx,
          actor,
          run.dataset_id,
          lifecycle.restrictions.length,
        );
        if (
          !records ||
          !run.prepared_hash ||
          hash({ records, report: run.report }) !== run.prepared_hash
        )
          await this.clear(tx, actor, run, "stale");
      }
      const current = run.status === "prepared_isolated";
      return {
        status: current ? "review_ready" : "preparation_unavailable",
        checkedAt: this.now().toISOString(),
        activationAvailable: false,
        checks: [
          {
            key: "paused",
            label: "核对期间工作暂停",
            status: "passed",
            detail: "工作台与后台处理均保持暂停。",
          },
          {
            key: "source",
            label: "资料与删除限制",
            status: current ? "passed" : "unavailable",
            detail: current
              ? "本次副本对应当前资料与删除限制。"
              : "准备已经过期或变化，需要重新核对。",
          },
          {
            key: "copy",
            label: "检查副本完整性",
            status: current ? "passed" : "unavailable",
            detail: current
              ? "实际副本、记录归宿和核对报告与准备时一致。"
              : "旧副本不能继续使用。",
          },
          {
            key: "restore",
            label: "新版本完整备份与恢复",
            status: "unavailable",
            detail: "检查包仅供核对，正式迁移恢复尚未开放。",
          },
          {
            key: "clients",
            label: "新版本 AI 连接",
            status: "unavailable",
            detail: "正式切换前需要新的客户端授权与接力验证。",
          },
        ],
      };
    });
  }
  async cancel(actor: Actor, id: string) {
    this.authorize(actor);
    if (!runSchema.safeParse(id).success) fail("invalid_migration", 400);
    return this.db.transaction(async (tx) => {
      await this.lock(tx, actor);
      const run = (
        await tx.query<RunRow>(
          "SELECT * FROM pcl_legacy_migration_runs WHERE owner_id=$1 AND id=$2",
          [actor.ownerId, id],
        )
      ).rows[0];
      if (!run) fail("not_found", 404);
      if (run.status === "prepared_isolated")
        await this.clear(tx, actor, run, "cancelled");
      return this.view(run);
    });
  }
}
