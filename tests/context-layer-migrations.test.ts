import { ensureOAuthSchema } from "../src/server/oauth";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { AudioService } from "../src/server/context-layer/audio";
import type { Actor } from "../src/shared/types";
import {
  migrations,
  runMigrations,
} from "../src/server/context-layer/migrations";

let db: Database;

async function rawDatabase(): Promise<Database> {
  const pg = new PGlite();
  await pg.waitReady;
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await pg.query<T>(sql, params);
      return {
        rows: result.rows,
        rowCount: result.affectedRows ?? result.rows.length,
      };
    },
    async transaction(fn) {
      return pg.transaction(async (client) => {
        const tx: Database = {
          async query<T>(sql: string, params: unknown[] = []) {
            const result = await client.query<T>(sql, params);
            return {
              rows: result.rows,
              rowCount: result.affectedRows ?? result.rows.length,
            };
          },
          async transaction(nested) {
            return nested(tx);
          },
        };
        return fn(tx);
      });
    },
    async close() {
      await pg.close();
    },
  };
}

beforeEach(async () => {
  db = await rawDatabase();
});
afterEach(async () => {
  await db.close?.();
});

async function migrate() {
  await db.transaction((tx) => runMigrations(tx));
}

async function createOwner(ownerId: string) {
  await db.query(
    "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic owner')",
    [ownerId, `${ownerId}@example.test`],
  );
  const table = await db.query<{ name: string | null }>(
    "SELECT to_regclass('pcl_datasets') AS name",
  );
  if (table.rows[0].name)
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'default')",
      [ownerId],
    );
}

const layerTables = [
  "pcl_heads",
  "pcl_captures",
  "pcl_capture_versions",
  "pcl_objects",
  "pcl_object_versions",
  "pcl_commits",
  "pcl_idempotency",
  "pcl_jobs",
  "pcl_state",
  "pcl_tombstones",
] as const;

async function seedLayer(ownerId: string) {
  await createOwner(ownerId);
  await db.query("INSERT INTO pcl_heads(owner_id,sequence) VALUES($1,1)", [
    ownerId,
  ]);
  await db.query(
    "INSERT INTO pcl_captures(owner_id,id,stream_id,sequence,scope,revision,data) VALUES($1,'capture','stream',0,'personal',1,'{}')",
    [ownerId],
  );
  await db.query(
    "INSERT INTO pcl_capture_versions(owner_id,capture_id,revision,data) VALUES($1,'capture',1,'{}')",
    [ownerId],
  );
  await db.query(
    "INSERT INTO pcl_objects(owner_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence) VALUES($1,'object','personal',1,'{}','[]','[]',1)",
    [ownerId],
  );
  await db.query(
    "INSERT INTO pcl_object_versions(owner_id,object_id,revision,snapshot,commit_sequence) VALUES($1,'object',1,'{}',1)",
    [ownerId],
  );
  await db.query(
    "INSERT INTO pcl_commits(owner_id,sequence,idempotency_key,input_hash,operation,target_id,target_revision) VALUES($1,1,'first','hash','memory','object',1)",
    [ownerId],
  );
  await db.query(
    "INSERT INTO pcl_idempotency(owner_id,key,input_hash,operation,target_id,target_revision,commit_sequence) VALUES($1,'alias','hash','memory','object',1,1)",
    [ownerId],
  );
  await db.query("INSERT INTO pcl_jobs(owner_id,sequence) VALUES($1,1)", [
    ownerId,
  ]);
  await db.query(
    "INSERT INTO pcl_state(owner_id,scope,memory_sequence,revision,projector_version,payload,refreshed_at) VALUES($1,'personal',1,1,'stage-a','{}',now())",
    [ownerId],
  );
  await db.query(
    "INSERT INTO pcl_tombstones(owner_id,entity_kind,entity_id) VALUES($1,'capture_stream','deleted-stream')",
    [ownerId],
  );
}

describe("versioned context layer migrations", () => {
  it("upgrades v21 without replaying accepted text batches or backfilling old sources", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 21)));
    await createOwner("synthetic-v21");
    const data = {
      streamId: "synthetic-old",
      sequence: 0,
      scope: "work",
      text: "【合成】空结果已处理。",
      occurredAt: null,
      speaker: "unknown",
    };
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,backend) VALUES('synthetic-v21','pcl')",
    );
    await db.query(
      "INSERT INTO pcl_captures(owner_id,dataset_id,id,stream_id,sequence,scope,revision,data) VALUES('synthetic-v21','default','accepted-old','synthetic-old',0,'work',1,$1::jsonb)",
      [JSON.stringify(data)],
    );
    await db.query(
      "INSERT INTO pcl_capture_versions(owner_id,dataset_id,capture_id,revision,data) VALUES('synthetic-v21','default','accepted-old',1,$1::jsonb)",
      [JSON.stringify(data)],
    );
    await db.query(
      "INSERT INTO pcl_text_interpretations(owner_id,dataset_id,capture_id,capture_revision,scope,source_hash,input_hash,model,policy_version,result_kind,understanding,memory_refs,memory_sequence) VALUES('synthetic-v21','default','accepted-old',1,'work','synthetic-source-hash','synthetic-input-hash','synthetic','text-candidates-1','no_memory','{\"events\":[]}','[]',0)",
    );
    const sources = (await db.query("SELECT * FROM pcl_captures")).rows,
      batches = (await db.query("SELECT * FROM pcl_text_interpretations")).rows,
      routes = (await db.query("SELECT * FROM pcl_owner_routes")).rows;
    await migrate();
    expect((await db.query("SELECT * FROM pcl_captures")).rows).toEqual(
      sources,
    );
    expect(
      (await db.query("SELECT * FROM pcl_text_interpretations")).rows,
    ).toEqual(batches);
    expect((await db.query("SELECT * FROM pcl_owner_routes")).rows).toEqual(
      routes,
    );
    for (const table of [
      "pcl_text_work",
      "pcl_text_scheduler",
      "pcl_text_worker_control",
      "pcl_text_invocations",
    ])
      expect((await db.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
  });

  it("upgrades v20 without interpreting sources or changing active routes", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 20)));
    await createOwner("synthetic-text-upgrade");
    const m = new MemoryService(db),
      owner: Actor = {
        ownerId: "synthetic-text-upgrade",
        scopes: ["all"],
        operations: ["read", "manage"],
      };
    const data = {
      streamId: "synthetic",
      sequence: 0,
      scope: "work",
      text: "【合成】明天交付，责任未知",
      occurredAt: null,
      speaker: "unknown",
    };
    await db.query("INSERT INTO pcl_owner_routes(owner_id) VALUES($1)", [
      owner.ownerId,
    ]);
    await db.query(
      "INSERT INTO pcl_heads(owner_id,dataset_id) VALUES($1,'default')",
      [owner.ownerId],
    );
    await db.query(
      "INSERT INTO pcl_captures(owner_id,dataset_id,id,stream_id,sequence,scope,revision,data) VALUES($1,'default','old-capture','synthetic',0,'work',1,$2::jsonb)",
      [owner.ownerId, JSON.stringify(data)],
    );
    await db.query(
      "INSERT INTO pcl_capture_versions(owner_id,dataset_id,capture_id,revision,data) VALUES($1,'default','old-capture',1,$2::jsonb)",
      [owner.ownerId, JSON.stringify(data)],
    );
    const before = (await db.query("SELECT * FROM pcl_owner_routes")).rows;
    await migrate();
    expect((await db.query("SELECT * FROM pcl_owner_routes")).rows).toEqual(
      before,
    );
    expect(
      (await db.query("SELECT * FROM pcl_text_interpretations")).rows,
    ).toEqual([]);
    expect(await m.listMemory(owner, "work")).toEqual([]);
    expect((await db.query("SELECT * FROM pcl_text_work")).rows).toEqual([]);
    expect((await db.query("SELECT * FROM pcl_text_invocations")).rows).toEqual(
      [],
    );
  });

  it("upgrades v19 with no automatic dataset admissions or consumed runs", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 19)));
    await createOwner("synthetic-v19-upgrade");
    await db.query(
      "INSERT INTO pcl_restore_runs(owner_id,id,dataset_id,digest,source_package_id,source_instance,source_portability_id,status,counts,created_at,expires_at) VALUES('synthetic-v19-upgrade','synthetic-restore','restore:synthetic','synthetic-digest','synthetic-package','synthetic-instance','synthetic-owner','lifecycle_pending','{}',now(),now()+interval '1 day')",
    );
    await migrate();
    expect(
      (await db.query("SELECT * FROM pcl_dataset_admissions")).rows,
    ).toEqual([]);
    expect(
      (
        await db.query<{ status: string }>(
          "SELECT status FROM pcl_restore_runs WHERE id='synthetic-restore'",
        )
      ).rows[0].status,
    ).toBe("lifecycle_pending");
    expect(
      (
        await db.query(
          "SELECT * FROM pcl_owner_routes WHERE owner_id='synthetic-v19-upgrade'",
        )
      ).rows,
    ).toEqual([]);
  });
  it("upgrades v15 tombstones into owner control without changing old data or prepared records", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 15)));
    await createOwner("v15-lifecycle-owner");
    await db.query(
      "INSERT INTO context_tombstones(owner_id,entity_type,entity_id,revision) VALUES('v15-lifecycle-owner','source','removed-source',7)",
    );
    const before = (await db.query("SELECT * FROM context_tombstones")).rows;
    await migrate();
    expect((await db.query("SELECT * FROM context_tombstones")).rows).toEqual(
      before,
    );
    expect(
      (
        await db.query(
          "SELECT revision FROM pcl_legacy_lifecycle_heads WHERE owner_id='v15-lifecycle-owner'",
        )
      ).rows,
    ).toEqual([{ revision: 1 }]);
    expect(
      (
        await db.query(
          "SELECT entity_id,deleted,invalid_through_revision FROM pcl_legacy_restrictions WHERE owner_id='v15-lifecycle-owner'",
        )
      ).rows,
    ).toEqual([
      {
        entity_id: "removed-source",
        deleted: true,
        invalid_through_revision: 7,
      },
    ]);
    const head = (await db.query("SELECT * FROM pcl_legacy_lifecycle_heads"))
      .rows;
    await migrate();
    expect(
      (await db.query("SELECT * FROM pcl_legacy_lifecycle_heads")).rows,
    ).toEqual(head);
  });
  it("upgrades v14 without changing route maintenance or existing truth", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 14)));
    await seedLayer("v14-migration-owner");
    await db.query(
      "INSERT INTO pcl_owner_routes(owner_id,mode,write_epoch,maintenance_token) VALUES('v14-migration-owner','maintenance',2,'synthetic-ticket')",
    );
    const route = (await db.query("SELECT * FROM pcl_owner_routes")).rows;
    const truth = (await db.query("SELECT * FROM pcl_objects")).rows;
    await migrate();
    expect((await db.query("SELECT * FROM pcl_owner_routes")).rows).toEqual(
      route,
    );
    expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual(
      truth.map((r) => ({ ...r, source_evidence: [] })),
    );
    expect((await db.query("SELECT * FROM pcl_legacy_records")).rows).toEqual(
      [],
    );
    expect(
      (await db.query("SELECT * FROM pcl_legacy_migration_runs")).rows,
    ).toEqual([]);
  });

  it("upgrades v13 with route controls outside datasets and preserves old waits and truth", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 13)));
    await seedLayer("v13-route-owner");
    await db.query(
      "INSERT INTO pcl_input_waits(owner_id,id,scope,token_hash,boundary,created_at,expires_at) VALUES('v13-route-owner','wait','work','hash','{}',now(),now()+interval '1 day')",
    );
    const before = (await db.query("SELECT * FROM pcl_objects")).rows;
    await migrate();
    expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual(
      before.map((r) => ({ ...r, source_evidence: [] })),
    );
    expect(
      (
        await db.query(
          "SELECT backend,active_dataset_id,mode,write_epoch FROM pcl_owner_routes WHERE owner_id='v13-route-owner'",
        )
      ).rows[0],
    ).toEqual({
      backend: "legacy",
      active_dataset_id: "default",
      mode: "active",
      write_epoch: 1,
    });
    expect(
      (await db.query("SELECT write_epoch FROM pcl_input_waits")).rows[0],
    ).toEqual({ write_epoch: 1 });
    await db.query("DELETE FROM pcl_datasets WHERE owner_id='v13-route-owner'");
    expect(
      (await db.query("SELECT owner_id FROM pcl_owner_routes")).rows,
    ).toHaveLength(1);
    await db.query("DELETE FROM users WHERE id='v13-route-owner'");
    expect((await db.query("SELECT * FROM pcl_owner_routes")).rows).toEqual([]);
  });

  it("upgrades v12 with independent portability control and isolated processing descriptions", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 12)));
    await seedLayer("v12-portable-owner");
    const before = (await db.query("SELECT * FROM pcl_objects")).rows;
    await migrate();
    expect((await db.query("SELECT * FROM pcl_objects")).rows).toEqual(
      before.map((r) => ({ ...r, source_evidence: [] })),
    );
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES('v12-portable-owner','restore:synthetic')",
    );
    await db.query(
      "INSERT INTO pcl_restored_processing(owner_id,dataset_id,ordinal,record_type,data) VALUES('v12-portable-owner','restore:synthetic',0,'pcl_jobs','{}')",
    );
    await db.query(
      "INSERT INTO pcl_export_receipts(owner_id,id,digest,basis_hash,status,created_at,expires_at) VALUES('v12-portable-owner','export','hash','basis','valid',now(),now()+interval '1 day')",
    );
    await db.query("DELETE FROM pcl_datasets WHERE id='restore:synthetic'");
    expect(
      (await db.query("SELECT * FROM pcl_restored_processing")).rows,
    ).toEqual([]);
    expect(
      (await db.query("SELECT id FROM pcl_export_receipts")).rows,
    ).toHaveLength(1);
    await db.query("DELETE FROM users WHERE id='v12-portable-owner'");
    expect((await db.query("SELECT id FROM pcl_export_receipts")).rows).toEqual(
      [],
    );
  });
  it("upgrades v11 without changing existing audio work and adds isolated input wait metadata", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 11)));
    await createOwner("v11-wait-owner");
    await createOwner("v11-other-owner");
    const id = "11111111-1111-4111-8111-111111111111";
    await db.query(
      "INSERT INTO pcl_audio(owner_id,id,scope,filename,bytes,key_hash,input_hash) VALUES('v11-wait-owner',$1,'work','synthetic.wav',$2,'key','hash')",
      [id, new Uint8Array([1])],
    );
    await db.query(
      "INSERT INTO pcl_audio_work(owner_id,audio_id,revision,status) VALUES('v11-wait-owner',$1,1,'queued')",
      [id],
    );
    const before = (await db.query("SELECT * FROM pcl_audio_work")).rows;
    await migrate();
    expect((await db.query("SELECT * FROM pcl_audio_work")).rows).toEqual(
      before,
    );
    expect((await db.query("SELECT id FROM pcl_input_waits")).rows).toEqual([]);
    for (const owner of ["v11-wait-owner", "v11-other-owner"])
      await db.query(
        `INSERT INTO pcl_input_waits(owner_id,id,scope,token_hash,boundary,created_at,expires_at)
         VALUES($1,'same-id','work','hash','{}','2026-10-11T00:00:00Z','2026-10-12T00:00:00Z')`,
        [owner],
      );
    await expect(
      db.query(
        `INSERT INTO pcl_input_waits(owner_id,id,scope,token_hash,boundary,created_at,expires_at)
         VALUES('v11-wait-owner','bad-expiry','work','hash','{}','2026-10-11T00:00:00Z','2026-10-11T00:00:00Z')`,
      ),
    ).rejects.toThrow(/check constraint/);
    await db.query("DELETE FROM users WHERE id='v11-wait-owner'");
    expect(
      (await db.query("SELECT owner_id FROM pcl_input_waits")).rows,
    ).toEqual([{ owner_id: "v11-other-owner" }]);
  });
  it("upgrades v10 audio into a persistent queue and recovers only attributable correction scopes", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 10)));
    const id = "11111111-1111-4111-8111-111111111111";
    await createOwner("v10-audio-worker");
    await db.query(
      "INSERT INTO pcl_heads(owner_id,sequence) VALUES('v10-audio-worker',2)",
    );
    await db.query(
      "INSERT INTO pcl_audio(owner_id,id,scope,filename,bytes,key_hash,input_hash) VALUES('v10-audio-worker',$1,'work','synthetic.wav',$2,'key','hash')",
      [id, new Uint8Array([1])],
    );
    for (const [sequence, target] of [
      [1, id],
      [2, "deleted-audio"],
    ] as const) {
      await db.query(
        "INSERT INTO pcl_commits(owner_id,sequence,idempotency_key,input_hash,operation,target_id,target_revision) VALUES('v10-audio-worker',$1,$2,'hash','revise_audio',$3,1)",
        [sequence, `revision-${sequence}`, target],
      );
      await db.query(
        "INSERT INTO pcl_jobs(owner_id,sequence,status,error_code) VALUES('v10-audio-worker',$1,'blocked','scope_unknown')",
        [sequence],
      );
    }
    await migrate();
    expect(
      (
        await db.query(
          "SELECT revision,status FROM pcl_audio_work WHERE owner_id='v10-audio-worker'",
        )
      ).rows,
    ).toEqual([{ revision: 1, status: "queued" }]);
    expect(
      (
        await db.query(
          "SELECT sequence,scope,status,error_code FROM pcl_jobs WHERE owner_id='v10-audio-worker' ORDER BY sequence",
        )
      ).rows,
    ).toEqual([
      { sequence: 1, scope: "work", status: "queued", error_code: null },
      {
        sequence: 2,
        scope: null,
        status: "blocked",
        error_code: "scope_unknown",
      },
    ]);
  });
  it("upgrades v9 scoped jobs and blocks deleted or unrecognized targets without guessing", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 9)));
    await seedLayer("v9-worker-owner");
    await db.query(
      "UPDATE pcl_commits SET operation='commit_memory' WHERE owner_id='v9-worker-owner'",
    );
    await db.query(
      "INSERT INTO pcl_commits(owner_id,sequence,idempotency_key,input_hash,operation,target_id,target_revision) VALUES('v9-worker-owner',2,'deleted','hash','delete_capture','gone',2)",
    );
    await db.query(
      "INSERT INTO pcl_jobs(owner_id,sequence) VALUES('v9-worker-owner',2)",
    );
    await migrate();
    const result = await db.query(
      "SELECT sequence,scope,status,error_code FROM pcl_jobs WHERE owner_id='v9-worker-owner' ORDER BY sequence",
    );
    expect(result.rows).toEqual([
      { sequence: 1, scope: "personal", status: "queued", error_code: null },
      {
        sequence: 2,
        scope: null,
        status: "blocked",
        error_code: "scope_unknown",
      },
    ]);
  });

  it("upgrades a real-shaped completed v3 audio record with its provenance and prevents old sources being reused", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 3)));
    await createOwner("v3-audio-owner");
    const actor: Actor = {
      ownerId: "v3-audio-owner",
      scopes: ["all"],
      operations: ["read", "manage"],
    };
    const audioId = "12345678-1234-4123-8123-123456789abc";
    const text = "合成项目原型周五交付。";
    const capture = {
      streamId: `audio:${audioId}`,
      sequence: 0,
      scope: "work",
      text,
      occurredAt: null,
      speaker: "unknown",
      sourceLocator: { startMs: 0, endMs: 1000 },
    };
    const payload = {
      kind: "event",
      title: "合成旧会议",
      text,
      occurredAt: null,
      attribution: "unknown",
    };
    const refs = [{ captureId: "v3-capture", revision: 1, quote: text }];
    const transcript = {
      model: "synthetic-asr-v3",
      segments: [{ text, startMs: 0, endMs: 1000, speakerLabel: "A" }],
    };
    await db.query("INSERT INTO pcl_heads(owner_id,sequence) VALUES($1,2)", [
      actor.ownerId,
    ]);
    await db.query(
      "INSERT INTO pcl_captures(owner_id,id,stream_id,sequence,scope,revision,data) VALUES($1,'v3-capture',$2,0,'work',1,$3::jsonb)",
      [actor.ownerId, capture.streamId, JSON.stringify(capture)],
    );
    await db.query(
      "INSERT INTO pcl_capture_versions(owner_id,capture_id,revision,data) VALUES($1,'v3-capture',1,$2::jsonb)",
      [actor.ownerId, JSON.stringify(capture)],
    );
    await db.query(
      "INSERT INTO pcl_objects(owner_id,id,scope,revision,payload,source_refs,derived_from,commit_sequence) VALUES($1,'v3-event','work',1,$2::jsonb,$3::jsonb,'[]',2)",
      [actor.ownerId, JSON.stringify(payload), JSON.stringify(refs)],
    );
    await db.query(
      "INSERT INTO pcl_object_versions(owner_id,object_id,revision,snapshot,commit_sequence) VALUES($1,'v3-event',1,$2::jsonb,2)",
      [
        actor.ownerId,
        JSON.stringify({
          id: "v3-event",
          revision: 1,
          scope: "work",
          payload,
          sourceRefs: refs,
          derivedFrom: [],
          commitSequence: 2,
          dependenciesValid: true,
        }),
      ],
    );
    await db.query(
      "INSERT INTO pcl_commits(owner_id,sequence,idempotency_key,input_hash,operation,target_id,target_revision) VALUES($1,1,'v3-capture-key','synthetic-hash','ingest_capture','v3-capture',1),($1,2,'v3-event-key','synthetic-hash','commit_memory','v3-event',1)",
      [actor.ownerId],
    );
    await db.query(
      "INSERT INTO pcl_audio(owner_id,id,scope,filename,bytes,key_hash,input_hash,status,attempts,transcript,understanding,capture_ids,memory_ids) VALUES($1,$2,'work','synthetic.wav',$3,'old-key','old-input','completed',1,$4::jsonb,$5::jsonb,'[\"v3-capture\"]','[\"v3-event\"]')",
      [
        actor.ownerId,
        audioId,
        new Uint8Array([1]),
        JSON.stringify(transcript),
        JSON.stringify({
          events: [
            {
              title: "合成旧会议",
              summary: text,
              evidence: [{ segmentIndex: 0, quote: text }],
              observations: [],
            },
          ],
        }),
      ],
    );
    await migrate();
    const memory = new MemoryService(db);
    expect((await memory.getCapture(actor, "v3-capture")).audioOrigin).toEqual({
      audioId,
      revision: 1,
      current: true,
    });
    expect((await memory.getMemory(actor, "v3-event")).dependenciesValid).toBe(
      true,
    );
    const audio = new AudioService(db, {
      transcribe: async () => transcript,
      understand: async () => ({ events: [] }),
    });
    expect((await audio.history(actor, audioId))[0]).toMatchObject({
      revision: 1,
      status: "completed",
      transcriptOrigin: "provider",
      captureIds: ["v3-capture"],
      memoryIds: ["v3-event"],
    });
    await audio.reviseTranscript(actor, audioId, {
      baseRevision: 1,
      segments: [
        { ...transcript.segments[0], text: "合成项目原型下周一交付。" },
      ],
      idempotencyKey: "correct-v3",
    });
    expect(await memory.getMemory(actor, "v3-event")).toMatchObject({
      superseded: true,
      dependenciesValid: false,
    });
    expect(
      (await memory.getCapture(actor, "v3-capture")).audioOrigin?.current,
    ).toBe(false);
    await audio.remove(actor, audioId);
    expect(
      (
        await db.query("SELECT * FROM pcl_audio_versions WHERE owner_id=$1", [
          actor.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    expect(
      (
        await db.query("SELECT * FROM pcl_object_versions WHERE owner_id=$1", [
          actor.ownerId,
        ])
      ).rows,
    ).toEqual([]);
  });

  it("upgrades v18 without promoting an existing OAuth grant", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 18)));
    await createOwner("synthetic-v18");
    await ensureOAuthSchema(db);
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES('old-client','Synthetic old client','[\"https://synthetic.example/callback\"]')",
    );
    await db.query(
      "INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES('old-grant','synthetic-v18','old-client','[\"work\"]','[\"read\"]')",
    );
    await migrate();
    expect((await db.query("SELECT * FROM pcl_oauth_contracts")).rows).toEqual(
      [],
    );
    expect(
      (await db.query("SELECT id,scopes,operations FROM oauth_grants")).rows,
    ).toEqual([{ id: "old-grant", scopes: ["work"], operations: ["read"] }]);
  });
  it("upgrades v17 portable receipts without importing preparation authority", async () => {
    await db.transaction((tx) => runMigrations(tx, migrations.slice(0, 17)));
    await createOwner("synthetic-v17");
    await db.query(
      "INSERT INTO pcl_export_receipts(owner_id,id,digest,basis_hash,status,created_at,expires_at) VALUES('synthetic-v17','archive','digest','basis','valid',now(),now()+interval '1 day')",
    );
    await db.query(
      "INSERT INTO pcl_restore_runs(owner_id,id,dataset_id,digest,source_package_id,source_instance,source_portability_id,status,counts,created_at,expires_at) VALUES('synthetic-v17','restore','restore:old','digest','archive','instance','owner','lifecycle_pending','{}',now(),now()+interval '1 day')",
    );
    await migrate();
    expect(
      (
        await db.query(
          "SELECT preparation_run_id FROM pcl_export_receipts WHERE owner_id='synthetic-v17'",
        )
      ).rows,
    ).toEqual([{ preparation_run_id: null }]);
    expect(
      (
        await db.query(
          "SELECT preparation_run_id,status FROM pcl_restore_runs WHERE owner_id='synthetic-v17'",
        )
      ).rows,
    ).toEqual([{ preparation_run_id: null, status: "lifecycle_pending" }]);
    await expect(
      db.query(
        "UPDATE pcl_export_receipts SET preparation_run_id='foreign-or-absent' WHERE owner_id='synthetic-v17'",
      ),
    ).rejects.toThrow();
  });

  it("initializes the normal database path with all migrations and empty new tables", async () => {
    const initialized = await createTestDatabase();
    try {
      const result = await initialized.query(
        "SELECT version,name,checksum FROM schema_migrations ORDER BY version",
      );
      expect(result.rows).toEqual([
        {
          version: 1,
          name: "legacy_context_schema",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 2,
          name: "context_layer_stage_a",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 3,
          name: "context_layer_audio_intake",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 4,
          name: "context_layer_audio_revisions",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 5,
          name: "context_layer_dataset_isolation",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 6,
          name: "context_layer_audio_source_timezone",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 7,
          name: "context_layer_context_publication",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 8,
          name: "context_layer_artifact_outcomes",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 9,
          name: "context_layer_reported_completion",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 10,
          name: "context_layer_bounded_projection",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 11,
          name: "context_layer_audio_scheduler",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 12,
          name: "context_layer_input_waits",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 13,
          name: "context_layer_portable_staging",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 14,
          name: "context_layer_owner_route_fence",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 15,
          name: "context_layer_legacy_preparation",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 16,
          name: "context_layer_legacy_lifecycle",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 17,
          name: "context_layer_legacy_origin_bindings",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 18,
          name: "context_layer_preparation_portable_binding",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 19,
          name: "context_layer_versioned_oauth_contract",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 20,
          name: "context_layer_atomic_prepared_admission",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 21,
          name: "context_layer_text_interpretation_batches",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 22,
          name: "context_layer_text_work_queue",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 23,
          name: "context_layer_handover_source_controls",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 24,
          name: "context_layer_handover_receipt_observations",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 25,
          name: "context_layer_complete_business_sources",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 26,
          name: "context_layer_complete_standard_sources",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 27,
          name: "context_layer_independent_handover_qualifications",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 28,
          name: "context_layer_source_evidence_and_handover_consumption",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 29,
          name: "context_layer_existing_acceptance_supports",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 30,
          name: "context_layer_acceptance_amendment_materials",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 31,
          name: "acceptance_amendment_atomic_effects",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 32,
          name: "amended_acceptance_current_supports",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 33,
          name: "portable_origin_revocation_controls",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 34,
          name: "portable_origin_package_seals",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 35,
          name: "portable_trusted_party_directory",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 36,
          name: "portable_original_material_role_bindings",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 37,
          name: "native_ordinary_restore_admission",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 38,
          name: "native_transfer_source_freeze",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 39,
          name: "native_transfer_target_admission",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 40,
          name: "native_transfer_source_retirement",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 41,
          name: "native_transfer_command_closure",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        {
          version: 42,
          name: "closed_native_transfer_forward_admission",
          checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ]);
      for (const table of [
        ...layerTables,
        "pcl_handover_business_sources",
        "pcl_handover_business_replays",
        "pcl_handover_standard_sources",
        "pcl_handover_standard_replays",
        "pcl_handover_qualifications",
        "pcl_acceptance_supports",
        "pcl_acceptance_amendment_effects",
        "pcl_acceptance_amendment_consumptions",
        "pcl_amended_acceptance_supports",
        "pcl_portability_origin_seals",
        "pcl_portability_party_commands",
        "pcl_portability_party_controls",
        "pcl_portability_material_bindings",
        "pcl_native_transfer_freezes",
        "pcl_native_transfer_commands",
        "pcl_native_transfer_retirements",
        "pcl_native_transfer_closures",
        "pcl_native_transfer_forward_commands",
      ])
        expect(
          (await initialized.query(`SELECT * FROM ${table}`)).rows,
        ).toEqual([]);
    } finally {
      await initialized.close?.();
    }
  });

  it("adopts the unversioned legacy schema without rewriting existing product data", async () => {
    await db.transaction(async (tx) => {
      for (const statement of migrations[0].statements)
        await tx.query(statement);
    });
    await createOwner("legacy-owner");
    await db.query(
      "INSERT INTO context_state(owner_id,revision) VALUES('legacy-owner',7)",
    );
    await db.query(
      "INSERT INTO context_sources(id,owner_id,title,content,scope,content_hash) VALUES('source','legacy-owner','Synthetic title','Synthetic evidence','personal','hash')",
    );
    await db.query(
      "INSERT INTO context_jobs(id,owner_id,source_id,status,attempts) VALUES('job','legacy-owner','source','completed',2)",
    );
    await db.query(
      "INSERT INTO context_items(id,owner_id,kind,subject,value,scope,source_ids,revision) VALUES('item','legacy-owner','fact','Synthetic subject','Synthetic value','personal','[\"source\"]',3)",
    );
    await db.query(
      "INSERT INTO context_revisions(id,owner_id,item_id,revision,snapshot) VALUES('revision','legacy-owner','item',3,'{\"value\":\"Synthetic value\"}')",
    );
    await db.query(
      "INSERT INTO context_proposals(id,owner_id,item_id,operation,payload,scope,idempotency_key,input_hash) VALUES('proposal','legacy-owner','item','update','{\"value\":\"Synthetic proposal\"}','personal','legacy-key','hash')",
    );
    const tables = [
      "users",
      "context_state",
      "context_sources",
      "context_jobs",
      "context_items",
      "context_revisions",
      "context_proposals",
    ];
    const before = await Promise.all(
      tables.map(
        async (table) => (await db.query(`SELECT * FROM ${table}`)).rows,
      ),
    );
    await migrate();
    const after = await Promise.all(
      tables.map(
        async (table) => (await db.query(`SELECT * FROM ${table}`)).rows,
      ),
    );
    expect(after).toEqual(before);
    for (const table of layerTables)
      expect((await db.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
  });

  it("does not rerun applied migrations or change their applied timestamps", async () => {
    await migrate();
    await seedLayer("repeat-owner");
    const history = (
      await db.query("SELECT * FROM schema_migrations ORDER BY version")
    ).rows;
    const data = await Promise.all(
      layerTables.map(
        async (table) => (await db.query(`SELECT * FROM ${table}`)).rows,
      ),
    );
    await migrate();
    expect(
      (await db.query("SELECT * FROM schema_migrations ORDER BY version")).rows,
    ).toEqual(history);
    expect(
      await Promise.all(
        layerTables.map(
          async (table) => (await db.query(`SELECT * FROM ${table}`)).rows,
        ),
      ),
    ).toEqual(data);
  });

  it("rolls back failed DDL, data changes and migration history together", async () => {
    await migrate();
    await createOwner("rollback-owner");
    const broken = {
      version: migrations.length + 1,
      name: "failure_probe",
      statements: [
        "CREATE TABLE migration_probe(id TEXT PRIMARY KEY)",
        "UPDATE users SET name='Must roll back' WHERE id='rollback-owner'",
        "INSERT INTO migration_probe_missing(id) VALUES('invalid')",
      ],
    };
    await expect(
      db.transaction((tx) => runMigrations(tx, [...migrations, broken])),
    ).rejects.toThrow();
    expect(
      (
        await db.query(
          "SELECT to_regclass('public.migration_probe') AS table_name",
        )
      ).rows,
    ).toEqual([{ table_name: null }]);
    expect(
      (await db.query("SELECT name FROM users WHERE id='rollback-owner'")).rows,
    ).toEqual([{ name: "Synthetic owner" }]);
    expect(
      (await db.query("SELECT version FROM schema_migrations ORDER BY version"))
        .rows,
    ).toEqual(migrations.map(({ version }) => ({ version })));
    await db.transaction((tx) =>
      runMigrations(tx, [
        ...migrations,
        { ...broken, statements: broken.statements.slice(0, 1) },
      ]),
    );
    expect(
      (await db.query("SELECT version FROM schema_migrations ORDER BY version"))
        .rows,
    ).toEqual([...migrations, broken].map(({ version }) => ({ version })));
  });

  it("rejects edits to an applied migration before executing a newer migration", async () => {
    await migrate();
    const changed = {
      ...migrations[0],
      statements: [...migrations[0].statements, "SELECT 1"],
    };
    await expect(
      db.transaction((tx) =>
        runMigrations(tx, [
          changed,
          ...migrations.slice(1),
          {
            version: migrations.length + 1,
            name: "must_not_apply",
            statements: ["CREATE TABLE checksum_probe(id TEXT)"],
          },
        ]),
      ),
    ).rejects.toThrow("checksum mismatch at version 1");
    expect(
      (
        await db.query(
          "SELECT to_regclass('public.checksum_probe') AS table_name",
        )
      ).rows,
    ).toEqual([{ table_name: null }]);
  });

  it("rejects a database upgraded by a newer application and corrupt history gaps", async () => {
    await db.transaction((tx) =>
      runMigrations(tx, [
        ...migrations,
        {
          version: migrations.length + 1,
          name: "future_schema",
          statements: ["CREATE TABLE future_probe(id TEXT)"],
        },
      ]),
    );
    await expect(migrate()).rejects.toThrow(
      `Unsupported schema migration version ${migrations.length + 1}`,
    );
    await db.query(
      "DELETE FROM schema_migrations WHERE version=1 OR version=$1",
      [migrations.length + 1],
    );
    await expect(migrate()).rejects.toThrow(
      "history has a gap before version 2",
    );
  });

  it("enforces tenant-qualified references and independent stream identities", async () => {
    await migrate();
    await seedLayer("tenant-a");
    await createOwner("tenant-b");
    const invalidReferences = [
      "INSERT INTO pcl_capture_versions(owner_id,capture_id,revision,data) VALUES('tenant-b','capture',1,'{}')",
      "INSERT INTO pcl_object_versions(owner_id,object_id,revision,snapshot,commit_sequence) VALUES('tenant-b','object',1,'{}',1)",
      "INSERT INTO pcl_jobs(owner_id,sequence) VALUES('tenant-b',1)",
      "INSERT INTO pcl_idempotency(owner_id,key,input_hash,operation,target_id,target_revision,commit_sequence) VALUES('tenant-b','alias','hash','memory','object',1,1)",
    ];
    for (const statement of invalidReferences)
      await expect(db.query(statement)).rejects.toThrow(
        /foreign key constraint/,
      );
    await expect(
      db.query(
        "INSERT INTO pcl_captures(owner_id,id,stream_id,sequence,scope,revision,data) VALUES('tenant-a','duplicate','stream',0,'personal',1,'{}')",
      ),
    ).rejects.toThrow(/unique constraint/);
    await db.query(
      "INSERT INTO pcl_captures(owner_id,id,stream_id,sequence,scope,revision,data) VALUES('tenant-b','capture','stream',0,'personal',1,'{}')",
    );
    expect(
      (await db.query("SELECT owner_id FROM pcl_captures ORDER BY owner_id"))
        .rows,
    ).toEqual([{ owner_id: "tenant-a" }, { owner_id: "tenant-b" }]);
  });

  it("cascades entity history, commit jobs and aliases without crossing tenant boundaries", async () => {
    await migrate();
    await seedLayer("delete-a");
    await seedLayer("keep-b");
    await db.query(
      "DELETE FROM pcl_captures WHERE owner_id='delete-a' AND id='capture'",
    );
    await db.query(
      "DELETE FROM pcl_objects WHERE owner_id='delete-a' AND id='object'",
    );
    await db.query(
      "DELETE FROM pcl_commits WHERE owner_id='delete-a' AND sequence=1",
    );
    for (const table of [
      "pcl_capture_versions",
      "pcl_object_versions",
      "pcl_jobs",
      "pcl_idempotency",
    ])
      expect((await db.query(`SELECT owner_id FROM ${table}`)).rows).toEqual([
        { owner_id: "keep-b" },
      ]);
    await db.query("DELETE FROM users WHERE id='delete-a'");
    for (const table of layerTables)
      expect((await db.query(`SELECT owner_id FROM ${table}`)).rows).toEqual([
        { owner_id: "keep-b" },
      ]);
  });

  it("rejects invalid revisions and watermarks while accepting zero-based capture streams", async () => {
    await migrate();
    await seedLayer("bounds-owner");
    const invalidUpdates = [
      "UPDATE pcl_heads SET sequence=-1",
      "UPDATE pcl_heads SET lifecycle_revision=-1",
      "UPDATE pcl_captures SET sequence=-1",
      "UPDATE pcl_captures SET revision=0",
      "UPDATE pcl_objects SET revision=0",
      "UPDATE pcl_objects SET commit_sequence=0",
      "UPDATE pcl_commits SET target_revision=0",
      "UPDATE pcl_state SET memory_sequence=-1",
      "UPDATE pcl_state SET revision=0",
    ];
    for (const statement of invalidUpdates)
      await expect(db.query(statement)).rejects.toThrow(/check constraint/);
    expect((await db.query("SELECT sequence FROM pcl_captures")).rows).toEqual([
      { sequence: 0 },
    ]);
  });
});
