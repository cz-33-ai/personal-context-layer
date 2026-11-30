import { createHash } from "node:crypto";
import type { Database } from "../database";

const legacySchema = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS context_state (
  owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS context_sources (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, content TEXT NOT NULL, scope TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(), content_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
);
CREATE INDEX IF NOT EXISTS context_source_owner ON context_sources(owner_id, scope);
CREATE INDEX IF NOT EXISTS context_source_hash ON context_sources(owner_id, scope, content_hash);
CREATE TABLE IF NOT EXISTS context_jobs (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES context_sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(), locked_at TIMESTAMPTZ, lease_token TEXT
);
CREATE INDEX IF NOT EXISTS context_job_queue ON context_jobs(status, available_at);
CREATE TABLE IF NOT EXISTS context_items (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, subject TEXT NOT NULL, value TEXT NOT NULL, scope TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', evidence_kind TEXT NOT NULL DEFAULT 'user_confirmed',
  source_ids JSONB NOT NULL DEFAULT '[]', evidence_quote TEXT,
  valid_from TIMESTAMPTZ, valid_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS context_item_owner ON context_items(owner_id, scope);
CREATE TABLE IF NOT EXISTS context_proposals (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id TEXT REFERENCES context_items(id) ON DELETE CASCADE,
  operation TEXT NOT NULL, payload JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  reason TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL,
  UNIQUE(owner_id, idempotency_key)
);
CREATE TABLE IF NOT EXISTS context_revisions (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES context_items(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL, snapshot JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(item_id, revision)
);
CREATE TABLE IF NOT EXISTS context_tombstones (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(owner_id, entity_type, entity_id)
);
CREATE TABLE IF NOT EXISTS context_audit (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL, entity_id TEXT, metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS context_usage (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, month TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, extraction_used INTEGER NOT NULL DEFAULT 0,
  extraction_reserved INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner_id, month)
);
CREATE TABLE IF NOT EXISTS context_restore_ids (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL, original_id TEXT NOT NULL, local_id TEXT NOT NULL,
  PRIMARY KEY(owner_id, entity_type, original_id)
);
CREATE TABLE IF NOT EXISTS context_idempotency (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, operation TEXT NOT NULL,
  key TEXT NOT NULL, input_hash TEXT NOT NULL, entity_id TEXT NOT NULL,
  PRIMARY KEY(owner_id, operation, key)
);
`;

const contextLayerSchema = `
CREATE TABLE pcl_heads (
  owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL DEFAULT 0 CHECK (sequence >= 0),
  lifecycle_revision INTEGER NOT NULL DEFAULT 0 CHECK (lifecycle_revision >= 0)
);
CREATE TABLE pcl_captures (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL, stream_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK (sequence >= 0), scope TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0), data JSONB NOT NULL,
  PRIMARY KEY(owner_id, id), UNIQUE(owner_id, stream_id, sequence)
);
CREATE INDEX pcl_capture_scope ON pcl_captures(owner_id, scope);
CREATE TABLE pcl_capture_versions (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  capture_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
  data JSONB NOT NULL, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id, capture_id, revision),
  FOREIGN KEY(owner_id, capture_id) REFERENCES pcl_captures(owner_id, id) ON DELETE CASCADE
);
CREATE TABLE pcl_objects (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL, scope TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0), payload JSONB NOT NULL,
  source_refs JSONB NOT NULL, derived_from JSONB NOT NULL,
  commit_sequence INTEGER NOT NULL CHECK (commit_sequence > 0),
  PRIMARY KEY(owner_id, id)
);
CREATE INDEX pcl_object_scope ON pcl_objects(owner_id, scope);
CREATE INDEX pcl_object_commit ON pcl_objects(owner_id, commit_sequence);
CREATE TABLE pcl_object_versions (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0),
  snapshot JSONB NOT NULL, commit_sequence INTEGER NOT NULL CHECK (commit_sequence > 0),
  PRIMARY KEY(owner_id, object_id, revision),
  FOREIGN KEY(owner_id, object_id) REFERENCES pcl_objects(owner_id, id) ON DELETE CASCADE
);
CREATE TABLE pcl_commits (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL, operation TEXT NOT NULL,
  target_id TEXT NOT NULL, target_revision INTEGER NOT NULL CHECK (target_revision > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id, sequence), UNIQUE(owner_id, idempotency_key)
);
CREATE TABLE pcl_idempotency (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL, input_hash TEXT NOT NULL, operation TEXT NOT NULL,
  target_id TEXT NOT NULL, target_revision INTEGER NOT NULL CHECK (target_revision > 0),
  commit_sequence INTEGER NOT NULL CHECK (commit_sequence > 0),
  PRIMARY KEY(owner_id, key),
  FOREIGN KEY(owner_id, commit_sequence) REFERENCES pcl_commits(owner_id, sequence) ON DELETE CASCADE
);
CREATE TABLE pcl_jobs (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  status TEXT NOT NULL DEFAULT 'queued', kind TEXT NOT NULL DEFAULT 'project_state',
  PRIMARY KEY(owner_id, sequence),
  FOREIGN KEY(owner_id, sequence) REFERENCES pcl_commits(owner_id, sequence) ON DELETE CASCADE
);
CREATE INDEX pcl_job_queue ON pcl_jobs(status, kind, owner_id, sequence);
CREATE TABLE pcl_state (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL, memory_sequence INTEGER NOT NULL CHECK (memory_sequence >= 0),
  revision INTEGER NOT NULL CHECK (revision > 0), projector_version TEXT NOT NULL,
  payload JSONB NOT NULL, refreshed_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(owner_id, scope)
);
CREATE TABLE pcl_tombstones (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity_kind TEXT NOT NULL, entity_id TEXT NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id, entity_kind, entity_id)
);
`;

export interface Migration {
  version: number;
  name: string;
  statements: readonly string[];
}

// These schemas contain plain DDL only. Future functions or SQL containing
// semicolons must be supplied as complete entries in Migration.statements.
function statements(schema: string): string[] {
  return schema
    .split(";")
    .map((statement) => statement.trim())
    .filter(Boolean);
}

const datasetTables = [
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
  "pcl_audio",
  "pcl_audio_versions",
  "pcl_audio_capture_links",
  "pcl_audio_memory_links",
  "pcl_audio_edits",
] as const;
const datasetPrimaryKeys: Record<(typeof datasetTables)[number], string> = {
  pcl_heads: "",
  pcl_captures: ",id",
  pcl_capture_versions: ",capture_id,revision",
  pcl_objects: ",id",
  pcl_object_versions: ",object_id,revision",
  pcl_commits: ",sequence",
  pcl_idempotency: ",key",
  pcl_jobs: ",sequence",
  pcl_state: ",scope",
  pcl_tombstones: ",entity_kind,entity_id",
  pcl_audio: ",id",
  pcl_audio_versions: ",audio_id,revision",
  pcl_audio_capture_links: ",capture_id",
  pcl_audio_memory_links: ",memory_id",
  pcl_audio_edits: ",key_hash",
};
const datasetForeignKeys = [
  [
    "pcl_capture_versions",
    "capture_id",
    "pcl_captures",
    "id",
    "ON DELETE CASCADE",
  ],
  [
    "pcl_object_versions",
    "object_id",
    "pcl_objects",
    "id",
    "ON DELETE CASCADE",
  ],
  [
    "pcl_idempotency",
    "commit_sequence",
    "pcl_commits",
    "sequence",
    "ON DELETE CASCADE",
  ],
  ["pcl_jobs", "sequence", "pcl_commits", "sequence", "ON DELETE CASCADE"],
  ["pcl_audio_versions", "audio_id", "pcl_audio", "id", "ON DELETE CASCADE"],
  [
    "pcl_audio_capture_links",
    "audio_id,audio_revision",
    "pcl_audio_versions",
    "audio_id,revision",
    "DEFERRABLE INITIALLY DEFERRED",
  ],
  [
    "pcl_audio_capture_links",
    "capture_id,capture_revision",
    "pcl_capture_versions",
    "capture_id,revision",
    "ON DELETE CASCADE",
  ],
  [
    "pcl_audio_memory_links",
    "audio_id,audio_revision",
    "pcl_audio_versions",
    "audio_id,revision",
    "DEFERRABLE INITIALLY DEFERRED",
  ],
  [
    "pcl_audio_memory_links",
    "memory_id",
    "pcl_objects",
    "id",
    "ON DELETE CASCADE",
  ],
  ["pcl_audio_edits", "audio_id", "pcl_audio", "id", "ON DELETE CASCADE"],
] as const;

export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: "legacy_context_schema",
    statements: statements(legacySchema),
  },
  {
    version: 2,
    name: "context_layer_stage_a",
    statements: statements(contextLayerSchema),
  },
  {
    version: 3,
    name: "context_layer_audio_intake",
    statements: statements(`
      CREATE TABLE pcl_audio (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id TEXT NOT NULL, scope TEXT NOT NULL, filename TEXT NOT NULL,
        occurred_at TIMESTAMPTZ, bytes BYTEA NOT NULL,
        key_hash TEXT NOT NULL, input_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','failed','completed')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
        lease_token TEXT, lease_expires_at TIMESTAMPTZ, error_code TEXT,
        processor_version TEXT NOT NULL DEFAULT 'audio-v1', understanding_model TEXT,
        transcript JSONB, understanding JSONB,
        capture_ids JSONB NOT NULL DEFAULT '[]', memory_ids JSONB NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id,id), UNIQUE(owner_id,key_hash),
        CHECK(octet_length(bytes) > 0 AND octet_length(bytes) < 25000000)
      );
      CREATE INDEX pcl_audio_queue ON pcl_audio(owner_id,status,lease_expires_at);
    `),
  },
  {
    version: 4,
    name: "context_layer_audio_revisions",
    statements: statements(`
      ALTER TABLE pcl_audio ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0);
      ALTER TABLE pcl_audio ADD COLUMN transcript_origin TEXT NOT NULL DEFAULT 'provider' CHECK(transcript_origin IN ('provider','user'));
      ALTER TABLE pcl_audio DROP CONSTRAINT pcl_audio_status_check;
      ALTER TABLE pcl_audio ADD CHECK(status IN ('queued','processing','failed','completed','withdrawn'));
      ALTER TABLE pcl_objects ADD COLUMN superseded BOOLEAN NOT NULL DEFAULT false;
      CREATE TABLE pcl_audio_versions (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        audio_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
        transcript_origin TEXT NOT NULL CHECK(transcript_origin IN ('provider','user')),
        status TEXT NOT NULL CHECK(status IN ('queued','processing','failed','completed','withdrawn')),
        attempts INTEGER NOT NULL CHECK(attempts >= 0), error_code TEXT,
        transcript JSONB, understanding JSONB,
        capture_ids JSONB NOT NULL, memory_ids JSONB NOT NULL,
        processor_version TEXT NOT NULL, understanding_model TEXT,
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id,audio_id,revision),
        FOREIGN KEY(owner_id,audio_id) REFERENCES pcl_audio(owner_id,id) ON DELETE CASCADE
      );
      CREATE TABLE pcl_audio_capture_links (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        audio_id TEXT NOT NULL, audio_revision INTEGER NOT NULL,
        capture_id TEXT NOT NULL, capture_revision INTEGER NOT NULL,
        segment_index INTEGER NOT NULL CHECK(segment_index >= 0),
        PRIMARY KEY(owner_id,capture_id),
        FOREIGN KEY(owner_id,audio_id,audio_revision) REFERENCES pcl_audio_versions(owner_id,audio_id,revision) DEFERRABLE INITIALLY DEFERRED,
        FOREIGN KEY(owner_id,capture_id,capture_revision) REFERENCES pcl_capture_versions(owner_id,capture_id,revision) ON DELETE CASCADE
      );
      CREATE TABLE pcl_audio_memory_links (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        audio_id TEXT NOT NULL, audio_revision INTEGER NOT NULL,
        memory_id TEXT NOT NULL,
        PRIMARY KEY(owner_id,memory_id),
        FOREIGN KEY(owner_id,audio_id,audio_revision) REFERENCES pcl_audio_versions(owner_id,audio_id,revision) DEFERRABLE INITIALLY DEFERRED,
        FOREIGN KEY(owner_id,memory_id) REFERENCES pcl_objects(owner_id,id) ON DELETE CASCADE
      );
      CREATE TABLE pcl_audio_edits (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key_hash TEXT NOT NULL, input_hash TEXT NOT NULL, audio_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0), memory_sequence INTEGER NOT NULL CHECK(memory_sequence >= 0),
        changed BOOLEAN NOT NULL,
        PRIMARY KEY(owner_id,key_hash),
        FOREIGN KEY(owner_id,audio_id) REFERENCES pcl_audio(owner_id,id) ON DELETE CASCADE
      );
      INSERT INTO pcl_audio_versions(owner_id,audio_id,revision,transcript_origin,status,attempts,error_code,transcript,understanding,capture_ids,memory_ids,processor_version,understanding_model,recorded_at)
        SELECT owner_id,id,revision,transcript_origin,status,attempts,error_code,transcript,understanding,capture_ids,memory_ids,processor_version,understanding_model,created_at FROM pcl_audio;
      INSERT INTO pcl_audio_capture_links(owner_id,audio_id,audio_revision,capture_id,capture_revision,segment_index)
        SELECT a.owner_id,a.id,1,c.id,c.revision,(ids.ordinality-1)::integer FROM pcl_audio a
        CROSS JOIN LATERAL jsonb_array_elements_text(a.capture_ids) WITH ORDINALITY ids(id,ordinality)
        JOIN pcl_captures c ON c.owner_id=a.owner_id AND c.id=ids.id;
      INSERT INTO pcl_audio_memory_links(owner_id,audio_id,audio_revision,memory_id)
        SELECT a.owner_id,a.id,1,o.id FROM pcl_audio a
        CROSS JOIN LATERAL jsonb_array_elements_text(a.memory_ids) ids(id)
        JOIN pcl_objects o ON o.owner_id=a.owner_id AND o.id=ids.id;
    `),
  },
  {
    version: 5,
    name: "context_layer_dataset_isolation",
    statements: [
      "SET CONSTRAINTS ALL IMMEDIATE",
      `CREATE TABLE pcl_datasets (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id TEXT NOT NULL CHECK(length(id) BETWEEN 1 AND 160),
        PRIMARY KEY(owner_id,id)
      )`,
      "INSERT INTO pcl_datasets(owner_id,id) SELECT id,'default' FROM users",
      ...datasetTables.map(
        (table) =>
          `ALTER TABLE ${table} ADD COLUMN dataset_id TEXT NOT NULL DEFAULT 'default'`,
      ),
      // Complete PL/pgSQL statements, not split on semicolons.
      `DO $$ DECLARE c RECORD; BEGIN
        FOR c IN SELECT r.conname,t.relname FROM pg_constraint r JOIN pg_class t ON t.oid=r.conrelid
          WHERE t.relname=ANY(ARRAY[${datasetTables.map((t) => `'${t}'`).join(",")}]) AND t.relnamespace=current_schema()::regnamespace AND r.contype='f' AND r.confrelid<>'users'::regclass
        LOOP EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I',c.relname,c.conname); END LOOP;
        FOR c IN SELECT r.conname,t.relname FROM pg_constraint r JOIN pg_class t ON t.oid=r.conrelid
          WHERE t.relname=ANY(ARRAY[${datasetTables.map((t) => `'${t}'`).join(",")}]) AND t.relnamespace=current_schema()::regnamespace AND r.contype IN ('p','u')
        LOOP EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I',c.relname,c.conname); END LOOP;
      END $$`,
      ...datasetTables.flatMap((table) => [
        `ALTER TABLE ${table} ADD PRIMARY KEY(owner_id,dataset_id${datasetPrimaryKeys[table]})`,
        `ALTER TABLE ${table} ADD FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE`,
      ]),
      "ALTER TABLE pcl_captures ADD UNIQUE(owner_id,dataset_id,stream_id,sequence)",
      "ALTER TABLE pcl_commits ADD UNIQUE(owner_id,dataset_id,idempotency_key)",
      "ALTER TABLE pcl_audio ADD UNIQUE(owner_id,dataset_id,key_hash)",
      ...datasetForeignKeys.map(
        ([table, fields, parent, parentFields, action]) =>
          `ALTER TABLE ${table} ADD FOREIGN KEY(owner_id,dataset_id,${fields}) REFERENCES ${parent}(owner_id,dataset_id,${parentFields}) ${action}`,
      ),
      "CREATE INDEX pcl_capture_dataset_scope ON pcl_captures(owner_id,dataset_id,scope)",
      "CREATE INDEX pcl_object_dataset_scope ON pcl_objects(owner_id,dataset_id,scope)",
      "CREATE INDEX pcl_job_dataset_queue ON pcl_jobs(dataset_id,status,kind,owner_id,sequence)",
    ],
  },
  {
    version: 6,
    name: "context_layer_audio_source_timezone",
    statements: [
      "ALTER TABLE pcl_audio ADD COLUMN source_timezone TEXT CHECK(source_timezone IS NULL OR length(source_timezone) BETWEEN 1 AND 100)",
      "ALTER TABLE pcl_audio_versions ADD COLUMN source_timezone TEXT CHECK(source_timezone IS NULL OR length(source_timezone) BETWEEN 1 AND 100)",
      "ALTER TABLE pcl_audio ALTER COLUMN processor_version SET DEFAULT 'audio-v3'",
    ],
  },
  {
    version: 7,
    name: "context_layer_context_publication",
    statements: [
      `CREATE TABLE pcl_context_reads (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL DEFAULT 'default',
        id TEXT NOT NULL, scope TEXT NOT NULL, token_hash TEXT NOT NULL,
        request JSONB NOT NULL, manifest JSONB NOT NULL, basis_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id), UNIQUE(owner_id,dataset_id,token_hash),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE,
        CHECK(expires_at > created_at)
      )`,
      "CREATE INDEX pcl_context_read_scope ON pcl_context_reads(owner_id,dataset_id,scope)",
      "CREATE INDEX pcl_context_read_expiry ON pcl_context_reads(owner_id,dataset_id,expires_at)",
    ],
  },
  {
    version: 8,
    name: "context_layer_artifact_outcomes",
    statements: [
      `CREATE TABLE pcl_outcomes (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL DEFAULT 'default', id TEXT NOT NULL,
        scope TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision IN (1,2)),
        producer TEXT NOT NULL, idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        data JSONB NOT NULL, review_key TEXT, review_hash TEXT, review JSONB,
        created_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id),
        UNIQUE(owner_id,dataset_id,producer,idempotency_key),
        UNIQUE(owner_id,dataset_id,review_key),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      `CREATE TABLE pcl_outcome_journal (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL DEFAULT 'default', outcome_id TEXT NOT NULL,
        revision INTEGER NOT NULL, entry JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,outcome_id,revision),
        FOREIGN KEY(owner_id,dataset_id,outcome_id) REFERENCES pcl_outcomes(owner_id,dataset_id,id) ON DELETE CASCADE
      )`,
      "CREATE INDEX pcl_outcome_scope ON pcl_outcomes(owner_id,dataset_id,scope,id)",
    ],
  },
  {
    version: 9,
    name: "context_layer_reported_completion",
    statements: [
      `CREATE TABLE pcl_future_completions (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL DEFAULT 'default', id TEXT NOT NULL,
        scope TEXT NOT NULL, idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        receipt JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id), UNIQUE(owner_id,dataset_id,idempotency_key),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      "CREATE INDEX pcl_completion_scope ON pcl_future_completions(owner_id,dataset_id,scope)",
    ],
  },
  {
    version: 10,
    name: "context_layer_bounded_projection",
    statements: [
      "ALTER TABLE pcl_jobs ADD COLUMN scope TEXT, ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3), ADD COLUMN available_at TIMESTAMPTZ NOT NULL DEFAULT '-infinity', ADD COLUMN error_code TEXT",
      `UPDATE pcl_jobs j SET scope=CASE
        WHEN c.operation IN ('ingest_capture','delete_capture') THEN
          (SELECT scope FROM pcl_captures s WHERE s.owner_id=j.owner_id AND s.dataset_id=j.dataset_id AND s.id=c.target_id)
        WHEN c.operation IN ('commit_memory','resolve_future_proposal') THEN
          (SELECT scope FROM pcl_objects s WHERE s.owner_id=j.owner_id AND s.dataset_id=j.dataset_id AND s.id=c.target_id)
        ELSE NULL END
        FROM pcl_commits c WHERE c.owner_id=j.owner_id AND c.dataset_id=j.dataset_id AND c.sequence=j.sequence`,
      "UPDATE pcl_jobs SET status='blocked',error_code='scope_unknown' WHERE kind='project_state' AND status='queued' AND scope IS NULL",
      "CREATE SEQUENCE pcl_projection_turn",
      "ALTER TABLE pcl_heads ADD COLUMN projection_turn BIGINT NOT NULL DEFAULT 0",
      "CREATE INDEX pcl_projection_fair ON pcl_heads(dataset_id,projection_turn,owner_id)",
      "CREATE INDEX pcl_projection_ready ON pcl_jobs(owner_id,dataset_id,available_at,sequence) WHERE status='queued' AND kind='project_state'",
      "CREATE INDEX pcl_projection_scope ON pcl_jobs(owner_id,dataset_id,scope,status,sequence)",
    ],
  },
  {
    version: 11,
    name: "context_layer_audio_scheduler",
    statements: [
      "ALTER TABLE pcl_audio ADD COLUMN result_kind TEXT CHECK(result_kind IN ('memory_created','no_memory','no_usable_audio'))",
      "ALTER TABLE pcl_audio_versions ADD COLUMN result_kind TEXT CHECK(result_kind IN ('memory_created','no_memory','no_usable_audio'))",
      "UPDATE pcl_audio SET result_kind='memory_created' WHERE status='completed' AND jsonb_array_length(memory_ids)>0",
      "UPDATE pcl_audio_versions SET result_kind='memory_created' WHERE status='completed' AND jsonb_array_length(memory_ids)>0",
      "CREATE SEQUENCE pcl_audio_enqueue_turn",
      `CREATE TABLE pcl_audio_work (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL DEFAULT 'default', audio_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision>0),
        status TEXT NOT NULL CHECK(status IN ('queued','running','deferred','retry_scheduled','finished','failed')),
        available_at TIMESTAMPTZ NOT NULL DEFAULT '-infinity',
        run_token TEXT, lease_expires_at TIMESTAMPTZ, error_code TEXT,
        queued_turn BIGINT NOT NULL DEFAULT nextval('pcl_audio_enqueue_turn'),
        PRIMARY KEY(owner_id,dataset_id,audio_id),
        FOREIGN KEY(owner_id,dataset_id,audio_id) REFERENCES pcl_audio(owner_id,dataset_id,id) ON DELETE CASCADE
      )`,
      `INSERT INTO pcl_audio_work(owner_id,dataset_id,audio_id,revision,status,error_code)
        SELECT owner_id,dataset_id,id,revision,
          CASE WHEN status IN ('completed','withdrawn') THEN 'finished'
            WHEN status='failed' AND (attempts>=3 OR error_code IN ('invalid_audio','invalid_transcript','empty_transcript','invalid_understanding','no_events','provider_rejected','provider_refusal','audio_config_missing')) THEN 'failed'
            ELSE 'queued' END,
          CASE WHEN status='failed' THEN error_code ELSE NULL END FROM pcl_audio`,
      "CREATE INDEX pcl_audio_ready ON pcl_audio_work(status,available_at,owner_id,dataset_id)",
      "CREATE INDEX pcl_audio_running ON pcl_audio_work(lease_expires_at,owner_id) WHERE status='running'",
      "CREATE SEQUENCE pcl_audio_turn",
      "ALTER TABLE pcl_heads ADD COLUMN audio_turn BIGINT NOT NULL DEFAULT 0",
      "CREATE INDEX pcl_audio_fair ON pcl_heads(dataset_id,audio_turn,owner_id)",
      `CREATE TABLE pcl_audio_worker_control (
        id TEXT PRIMARY KEY CHECK(id='audio-v1'), config_hash TEXT NOT NULL, config JSONB NOT NULL
      )`,
      `CREATE TABLE pcl_audio_invocations (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
        period TEXT NOT NULL, run_token TEXT NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('transcribe','understand')),
        model TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('sent_unknown','returned','failed_unknown')),
        reserved_at TIMESTAMPTZ NOT NULL, settled_at TIMESTAMPTZ,
        PRIMARY KEY(owner_id,id)
      )`,
      "CREATE INDEX pcl_audio_invocation_period ON pcl_audio_invocations(owner_id,period)",
      `UPDATE pcl_jobs j SET scope=a.scope,status=CASE WHEN j.status='blocked' AND j.error_code='scope_unknown' THEN 'queued' ELSE j.status END,
        error_code=CASE WHEN j.error_code='scope_unknown' THEN NULL ELSE j.error_code END
        FROM pcl_commits c,pcl_audio a WHERE j.owner_id=c.owner_id AND j.dataset_id=c.dataset_id AND j.sequence=c.sequence
        AND c.operation='revise_audio' AND a.owner_id=c.owner_id AND a.dataset_id=c.dataset_id AND a.id=c.target_id AND j.scope IS NULL`,
    ],
  },
  {
    version: 12,
    name: "context_layer_input_waits",
    statements: [
      `CREATE TABLE pcl_input_waits (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL DEFAULT 'default', id TEXT NOT NULL,
        scope TEXT NOT NULL, token_hash TEXT NOT NULL, boundary JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id), CHECK(expires_at>created_at),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      "CREATE INDEX pcl_input_wait_scope ON pcl_input_waits(owner_id,dataset_id,scope)",
      "CREATE INDEX pcl_input_wait_expiry ON pcl_input_waits(owner_id,dataset_id,expires_at,id)",
    ],
  },
  {
    version: 13,
    name: "context_layer_portable_staging",
    statements: [
      "CREATE TABLE pcl_portability_instance (id TEXT PRIMARY KEY CHECK(id='instance'), instance_id TEXT NOT NULL UNIQUE)",
      "CREATE TABLE pcl_portability_owners (owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, portability_id TEXT NOT NULL UNIQUE)",
      `CREATE TABLE pcl_export_receipts (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
        digest TEXT NOT NULL, basis_hash TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('valid','revoked')),
        created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,id)
      )`,
      `CREATE TABLE pcl_restore_runs (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
        dataset_id TEXT NOT NULL, digest TEXT NOT NULL, source_package_id TEXT NOT NULL,
        source_instance TEXT NOT NULL, source_portability_id TEXT NOT NULL,
        basis_hash TEXT, status TEXT NOT NULL CHECK(status IN ('verified_isolated','lifecycle_pending','rejected','cancelled','expired')),
        counts JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,id), UNIQUE(owner_id,digest)
      )`,
      "CREATE INDEX pcl_restore_expiry ON pcl_restore_runs(owner_id,expires_at,id)",
      `CREATE TABLE pcl_restored_processing (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
        record_type TEXT NOT NULL, data JSONB NOT NULL, PRIMARY KEY(owner_id,dataset_id,ordinal),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    version: 14,
    name: "context_layer_owner_route_fence",
    statements: [
      `CREATE TABLE pcl_owner_routes (
        owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        backend TEXT NOT NULL DEFAULT 'legacy' CHECK(backend IN ('legacy','pcl')),
        active_dataset_id TEXT NOT NULL DEFAULT 'default',
        mode TEXT NOT NULL DEFAULT 'active' CHECK(mode IN ('active','maintenance','migrating')),
        write_epoch INTEGER NOT NULL DEFAULT 1 CHECK(write_epoch>0),
        maintenance_token TEXT, resumed_token TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CHECK((mode='maintenance')=(maintenance_token IS NOT NULL))
      )`,
      "INSERT INTO pcl_owner_routes(owner_id) SELECT id FROM users",
      "ALTER TABLE pcl_input_waits ADD COLUMN write_epoch INTEGER NOT NULL DEFAULT 1 CHECK(write_epoch>0)",
    ],
  },
  {
    version: 15,
    name: "context_layer_legacy_preparation",
    statements: [
      `CREATE TABLE pcl_legacy_migration_runs (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
        dataset_id TEXT NOT NULL, maintenance_token TEXT NOT NULL, write_epoch INTEGER NOT NULL CHECK(write_epoch>0),
        snapshot_hash TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('prepared_isolated','stale','cancelled','expired')),
        report JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,id), CHECK(expires_at>created_at), UNIQUE(owner_id,maintenance_token,write_epoch,snapshot_hash)
      )`,
      "CREATE INDEX pcl_legacy_migration_expiry ON pcl_legacy_migration_runs(owner_id,expires_at,id)",
      `CREATE TABLE pcl_legacy_records (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal>=0),
        record_type TEXT NOT NULL, origin_id TEXT NOT NULL, disposition TEXT NOT NULL CHECK(disposition IN ('mapped','preserved_pending','excluded','conflict')),
        data JSONB NOT NULL, mapping JSONB NOT NULL, reasons JSONB NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,ordinal), FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    version: 16,
    name: "context_layer_legacy_lifecycle",
    statements: [
      `CREATE TABLE pcl_legacy_lifecycle_heads (
        owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0)
      )`,
      `CREATE TABLE pcl_legacy_restrictions (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        entity_type TEXT NOT NULL CHECK(entity_type IN ('source','item')), entity_id TEXT NOT NULL,
        invalid_through_revision INTEGER NOT NULL CHECK(invalid_through_revision>=0),
        deleted BOOLEAN NOT NULL, ledger_revision INTEGER NOT NULL CHECK(ledger_revision>0),
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(owner_id,entity_type,entity_id)
      )`,
      `INSERT INTO pcl_legacy_lifecycle_heads(owner_id,revision)
        SELECT u.id,CASE WHEN EXISTS(SELECT 1 FROM context_tombstones t WHERE t.owner_id=u.id AND t.entity_type IN ('source','item')) THEN 1 ELSE 0 END FROM users u`,
      `INSERT INTO pcl_legacy_restrictions(owner_id,entity_type,entity_id,invalid_through_revision,deleted,ledger_revision,recorded_at)
        SELECT owner_id,entity_type,entity_id,GREATEST(revision,0),true,1,deleted_at
        FROM context_tombstones WHERE entity_type IN ('source','item')`,
      "ALTER TABLE pcl_legacy_migration_runs ADD COLUMN prepared_hash TEXT",
      "CREATE INDEX context_restore_alias_reverse ON context_restore_ids(owner_id,entity_type,local_id)",
      `CREATE TABLE pcl_legacy_control_requests (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL,
        input_hash TEXT NOT NULL, receipt JSONB NOT NULL,
        PRIMARY KEY(owner_id,key)
      )`,
      `CREATE TABLE pcl_legacy_exports (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
        run_id TEXT NOT NULL, digest TEXT NOT NULL, lifecycle_revision INTEGER NOT NULL CHECK(lifecycle_revision>=0),
        write_epoch INTEGER NOT NULL CHECK(write_epoch>0), status TEXT NOT NULL CHECK(status IN ('valid','revoked')),
        expires_at TIMESTAMPTZ NOT NULL, PRIMARY KEY(owner_id,id),
        FOREIGN KEY(owner_id,run_id) REFERENCES pcl_legacy_migration_runs(owner_id,id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    version: 17,
    name: "context_layer_legacy_origin_bindings",
    statements: [
      `CREATE TABLE pcl_legacy_origin_bindings (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL,
        origin_type TEXT NOT NULL CHECK(origin_type IN ('source','item')),
        origin_id TEXT NOT NULL, origin_revision INTEGER NOT NULL CHECK(origin_revision>0),
        target_kind TEXT NOT NULL CHECK(target_kind IN ('capture','memory')),
        target_id TEXT NOT NULL, target_revision INTEGER NOT NULL CHECK(target_revision>0),
        PRIMARY KEY(owner_id,dataset_id,origin_type,origin_id,target_kind,target_id),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      `CREATE INDEX pcl_legacy_origin_target ON pcl_legacy_origin_bindings(owner_id,dataset_id,target_kind,target_id)`,
    ],
  },
  {
    version: 18,
    name: "context_layer_preparation_portable_binding",
    statements: [
      "ALTER TABLE pcl_export_receipts ADD COLUMN preparation_run_id TEXT",
      "ALTER TABLE pcl_export_receipts ADD FOREIGN KEY(owner_id,preparation_run_id) REFERENCES pcl_legacy_migration_runs(owner_id,id) ON DELETE CASCADE",
      "ALTER TABLE pcl_restore_runs ADD COLUMN preparation_run_id TEXT",
      "ALTER TABLE pcl_restore_runs ADD FOREIGN KEY(owner_id,preparation_run_id) REFERENCES pcl_legacy_migration_runs(owner_id,id) ON DELETE CASCADE",
      "CREATE INDEX pcl_preparation_restore ON pcl_restore_runs(owner_id,preparation_run_id,status)",
    ],
  },
  {
    version: 19,
    name: "context_layer_versioned_oauth_contract",
    statements: [
      `CREATE TABLE pcl_oauth_contracts (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        grant_id TEXT NOT NULL UNIQUE, client_id TEXT NOT NULL,
        resource TEXT NOT NULL, contract TEXT NOT NULL CHECK(contract='pcl-v2'),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id,grant_id)
      )`,
    ],
  },
  {
    version: 20,
    name: "context_layer_atomic_prepared_admission",
    statements: [
      "ALTER TABLE pcl_restore_runs DROP CONSTRAINT pcl_restore_runs_status_check",
      "ALTER TABLE pcl_restore_runs ADD CONSTRAINT pcl_restore_runs_status_check CHECK(status IN ('verified_isolated','lifecycle_pending','rejected','cancelled','expired','activated'))",
      "ALTER TABLE pcl_legacy_migration_runs DROP CONSTRAINT pcl_legacy_migration_runs_status_check",
      "ALTER TABLE pcl_legacy_migration_runs ADD CONSTRAINT pcl_legacy_migration_runs_status_check CHECK(status IN ('prepared_isolated','stale','cancelled','expired','activated'))",
      `CREATE TABLE pcl_dataset_admissions (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL, activation_id TEXT NOT NULL,
        preparation_run_id TEXT NOT NULL, restore_run_id TEXT NOT NULL,
        source_instance TEXT NOT NULL, package_digest TEXT NOT NULL,
        source_basis TEXT NOT NULL, content_basis TEXT NOT NULL, lifecycle_revision INTEGER NOT NULL CHECK(lifecycle_revision>=0),
        activation_epoch INTEGER NOT NULL CHECK(activation_epoch>0),
        idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','revoked')), receipt JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id,dataset_id), UNIQUE(owner_id,activation_id), UNIQUE(owner_id,idempotency_key),
        UNIQUE(owner_id,preparation_run_id), UNIQUE(owner_id,restore_run_id),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE,
        FOREIGN KEY(owner_id,preparation_run_id) REFERENCES pcl_legacy_migration_runs(owner_id,id) ON DELETE CASCADE,
        FOREIGN KEY(owner_id,restore_run_id) REFERENCES pcl_restore_runs(owner_id,id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    version: 21,
    name: "context_layer_text_interpretation_batches",
    statements: [
      `CREATE TABLE pcl_text_interpretations (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, capture_id TEXT NOT NULL,
        capture_revision INTEGER NOT NULL CHECK(capture_revision>0), scope TEXT NOT NULL,
        source_hash TEXT NOT NULL, input_hash TEXT NOT NULL, model TEXT NOT NULL,
        policy_version TEXT NOT NULL CHECK(policy_version='text-candidates-1'),
        result_kind TEXT NOT NULL CHECK(result_kind IN ('memory_created','no_memory')),
        understanding JSONB NOT NULL, memory_refs JSONB NOT NULL, memory_sequence INTEGER NOT NULL CHECK(memory_sequence>=0),
        recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id,dataset_id,capture_id,capture_revision),
        FOREIGN KEY(owner_id,dataset_id,capture_id,capture_revision) REFERENCES pcl_capture_versions(owner_id,dataset_id,capture_id,revision) ON DELETE CASCADE
      )`,
    ],
  },
  {
    version: 22,
    name: "context_layer_text_work_queue",
    statements: [
      `CREATE TABLE pcl_text_work (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, capture_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision>0), scope TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','deferred','retry_scheduled','failed','finished')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
        error_code TEXT, available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        run_token TEXT, lease_expires_at TIMESTAMPTZ, queued_turn BIGSERIAL NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,capture_id),
        FOREIGN KEY(owner_id,dataset_id,capture_id,revision) REFERENCES pcl_capture_versions(owner_id,dataset_id,capture_id,revision) ON DELETE CASCADE
      )`,
      "CREATE INDEX pcl_text_ready ON pcl_text_work(status,available_at,owner_id,dataset_id)",
      "CREATE INDEX pcl_text_running ON pcl_text_work(lease_expires_at,owner_id) WHERE status='running'",
      "CREATE SEQUENCE pcl_text_turn",
      `CREATE TABLE pcl_text_scheduler (
        owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        last_turn BIGINT NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE pcl_text_worker_control (
        id TEXT PRIMARY KEY CHECK(id='text-v1'), config_hash TEXT NOT NULL, config JSONB NOT NULL
      )`,
      `CREATE TABLE pcl_text_invocations (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
        period TEXT NOT NULL, model TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('sent_unknown','returned','failed_unknown')),
        reserved_at TIMESTAMPTZ NOT NULL, settled_at TIMESTAMPTZ,
        PRIMARY KEY(owner_id,id)
      )`,
      "CREATE INDEX pcl_text_invocation_period ON pcl_text_invocations(owner_id,period)",
    ],
  },
  {
    version: 23,
    name: "context_layer_handover_source_controls",
    statements: [
      `CREATE TABLE pcl_handover_source_controls (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        issuer_id TEXT NOT NULL, plane TEXT NOT NULL CHECK(plane IN ('authority','lifecycle')),
        control_key TEXT NOT NULL, anchor_hash TEXT NOT NULL,
        version BIGINT NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
        content_hash TEXT NOT NULL, snapshot JSONB NOT NULL,
        checked_at TIMESTAMPTZ NOT NULL,
        revoked BOOLEAN NOT NULL DEFAULT false, quarantined BOOLEAN NOT NULL DEFAULT false,
        PRIMARY KEY(owner_id,issuer_id,plane,control_key)
      )`,
    ],
  },
  {
    version: 24,
    name: "context_layer_handover_receipt_observations",
    statements: [
      `CREATE TABLE pcl_handover_receipt_observations (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        issuer_id TEXT NOT NULL, receipt_id TEXT NOT NULL, digest TEXT NOT NULL,
        binding_hash TEXT NOT NULL, dataset_id TEXT NOT NULL, scope TEXT NOT NULL,
        target_id TEXT NOT NULL, member_id TEXT NOT NULL,
        controls JSONB NOT NULL, proof JSONB NOT NULL,
        observed_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('recorded','retired')),
        retirement_reason TEXT,
        PRIMARY KEY(owner_id,issuer_id,receipt_id)
      )`,
      "CREATE INDEX pcl_handover_receipt_scope ON pcl_handover_receipt_observations(owner_id,dataset_id,scope,status)",
    ],
  },
  {
    version: 25,
    name: "context_layer_complete_business_sources",
    statements: [
      `CREATE TABLE pcl_handover_business_sources (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, id TEXT NOT NULL,
        scope TEXT NOT NULL, issuer_id TEXT NOT NULL, receipt_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('stored','retired')),
        data JSONB NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id),
        UNIQUE(owner_id,dataset_id,receipt_key),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      `CREATE TABLE pcl_handover_business_replays (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        receipt_key TEXT NOT NULL, digest TEXT NOT NULL, binding_hash TEXT NOT NULL,
        dataset_id TEXT NOT NULL, source_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('stored','retired','deleted')),
        expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,receipt_key)
      )`,
      "CREATE INDEX pcl_business_source_scope ON pcl_handover_business_sources(owner_id,dataset_id,scope,status)",
    ],
  },
  {
    version: 26,
    name: "context_layer_complete_standard_sources",
    statements: [
      `CREATE TABLE pcl_handover_standard_sources (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, id TEXT NOT NULL,
        scope TEXT NOT NULL, issuer_id TEXT NOT NULL, standard_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('stored','retired')),
        data JSONB NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id), UNIQUE(owner_id,dataset_id,standard_key),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      `CREATE TABLE pcl_handover_standard_replays (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        standard_key TEXT NOT NULL, digest TEXT NOT NULL, binding_hash TEXT NOT NULL,
        dataset_id TEXT NOT NULL, source_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('stored','retired','deleted')),
        expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY(owner_id,standard_key)
      )`,
      "CREATE INDEX pcl_standard_source_scope ON pcl_handover_standard_sources(owner_id,dataset_id,scope,status)",
    ],
  },
  {
    version: 27,
    name: "context_layer_independent_handover_qualifications",
    statements: [
      `CREATE TABLE pcl_handover_qualifications (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL, id TEXT NOT NULL,
        scope TEXT NOT NULL, command_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        issuer_id TEXT NOT NULL, source_id TEXT NOT NULL, standard_source_id TEXT,
        status TEXT NOT NULL CHECK(status IN ('registered','retired')), data JSONB NOT NULL,
        PRIMARY KEY(owner_id,id), UNIQUE(owner_id,command_key)
      )`,
      "CREATE INDEX pcl_handover_qualification_scope ON pcl_handover_qualifications(owner_id,dataset_id,scope,status)",
    ],
  },
  {
    version: 28,
    name: "context_layer_source_evidence_and_handover_consumption",
    statements: [
      "ALTER TABLE pcl_objects ADD COLUMN source_evidence JSONB NOT NULL DEFAULT '[]'::jsonb",
      `CREATE TABLE pcl_handover_consumptions (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        receipt_key TEXT NOT NULL, command_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        dataset_id TEXT NOT NULL, source_id TEXT NOT NULL, source_digest TEXT NOT NULL,
        evidence_id TEXT NOT NULL, future_id TEXT NOT NULL,
        PRIMARY KEY(owner_id,receipt_key), UNIQUE(owner_id,command_key)
      )`,
    ],
  },
  {
    version: 29,
    name: "context_layer_existing_acceptance_supports",
    statements: [
      `CREATE TABLE pcl_acceptance_supports (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL, id TEXT NOT NULL, scope TEXT NOT NULL,
        command_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        issuer_id TEXT NOT NULL, source_id TEXT NOT NULL,
        event_id TEXT NOT NULL, future_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('preparing','registered','retired')), data JSONB NOT NULL,
        PRIMARY KEY(owner_id,id), UNIQUE(owner_id,command_key)
      )`,
      "CREATE INDEX pcl_acceptance_support_scope ON pcl_acceptance_supports(owner_id,dataset_id,scope,status,event_id)",
    ],
  },
  {
    version: 30,
    name: "context_layer_acceptance_amendment_materials",
    statements: [
      `CREATE TABLE pcl_acceptance_amendment_sources (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, id TEXT NOT NULL,
        scope TEXT NOT NULL, issuer_id TEXT NOT NULL, history_key TEXT NOT NULL,
        parent_source_id TEXT NOT NULL, history_refs JSONB NOT NULL, data JSONB NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id), UNIQUE(owner_id,dataset_id,history_key),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      `CREATE TABLE pcl_acceptance_amendment_history (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        history_key TEXT NOT NULL, command_key TEXT NOT NULL, command_hash TEXT NOT NULL,
        scope TEXT NOT NULL, future_id TEXT NOT NULL, source_id TEXT NOT NULL,
        dataset_id TEXT NOT NULL, original_digest TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('stored','deleted')),
        PRIMARY KEY(owner_id,history_key), UNIQUE(owner_id,command_key)
      )`,
    ],
  },
  {
    version: 31,
    name: "acceptance_amendment_atomic_effects",
    statements: [
      `CREATE TABLE pcl_acceptance_amendment_effects (
        owner_id TEXT NOT NULL, dataset_id TEXT NOT NULL, id TEXT NOT NULL,
        scope TEXT NOT NULL, history_key TEXT NOT NULL, source_id TEXT NOT NULL,
        future_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','retired')),
        data JSONB NOT NULL,
        PRIMARY KEY(owner_id,dataset_id,id), UNIQUE(owner_id,dataset_id,history_key),
        FOREIGN KEY(owner_id,dataset_id) REFERENCES pcl_datasets(owner_id,id) ON DELETE CASCADE
      )`,
      `CREATE TABLE pcl_acceptance_amendment_consumptions (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        history_key TEXT NOT NULL, command_key TEXT NOT NULL, command_hash TEXT NOT NULL,
        dataset_id TEXT NOT NULL, scope TEXT NOT NULL, source_id TEXT NOT NULL,
        event_id TEXT NOT NULL, future_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('consumed','deleted')),
        PRIMARY KEY(owner_id,history_key), UNIQUE(owner_id,command_key)
      )`,
    ],
  },
  {
    version: 32,
    name: "amended_acceptance_current_supports",
    statements: [
      `CREATE TABLE pcl_amended_acceptance_supports (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL, id TEXT NOT NULL, scope TEXT NOT NULL,
        command_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        source_id TEXT NOT NULL, history_key TEXT NOT NULL, event_id TEXT NOT NULL,
        future_id TEXT NOT NULL, original_digest TEXT NOT NULL, payload_digest TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('preparing','registered','retired','deleted')),
        data JSONB,
        PRIMARY KEY(owner_id,id), UNIQUE(owner_id,command_key),
        CHECK((status='deleted') = (data IS NULL))
      )`,
      "CREATE INDEX pcl_amended_acceptance_support_scope ON pcl_amended_acceptance_supports(owner_id,dataset_id,scope,status,event_id)",
    ],
  },
  {
    version: 33,
    name: "portable_origin_revocation_controls",
    statements: [
      `CREATE TABLE pcl_portability_seal_heads (
        owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK(revision>0),
        revoked_packages JSONB NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(revoked_packages)='array' AND jsonb_array_length(revoked_packages)<=1024)
      )`,
      `INSERT INTO pcl_portability_seal_heads(owner_id,revision,revoked_packages)
        SELECT owner_id,1,COALESCE(jsonb_agg(jsonb_build_object('packageId',id,'digest',digest) ORDER BY id) FILTER(WHERE status='revoked'),'[]'::jsonb)
        FROM pcl_export_receipts GROUP BY owner_id`,
      `CREATE FUNCTION pcl_advance_portability_seal() RETURNS trigger LANGUAGE plpgsql AS $seal$
        DECLARE affected TEXT; negatives JSONB := '[]'::jsonb;
        BEGIN
          IF TG_OP='DELETE' THEN affected:=OLD.owner_id; ELSE affected:=NEW.owner_id; END IF;
          IF TG_OP='UPDATE' THEN
            IF to_jsonb(OLD) IS NOT DISTINCT FROM to_jsonb(NEW) THEN RETURN NEW; END IF;
          END IF;
          IF TG_OP='DELETE' THEN negatives:=jsonb_build_array(jsonb_build_object('packageId',OLD.id,'digest',OLD.digest));
          ELSIF TG_OP='UPDATE' THEN
            IF OLD.status='revoked' THEN
              negatives:=negatives||jsonb_build_array(jsonb_build_object('packageId',OLD.id,'digest',OLD.digest));
            END IF;
            IF OLD.owner_id<>NEW.owner_id OR OLD.id<>NEW.id OR OLD.digest<>NEW.digest THEN RAISE EXCEPTION 'Export receipt identity cannot change'; END IF;
          END IF;
          IF TG_OP<>'DELETE' THEN
            IF NEW.status='revoked' THEN negatives:=negatives||jsonb_build_array(jsonb_build_object('packageId',NEW.id,'digest',NEW.digest)); END IF;
          END IF;
          IF EXISTS (SELECT 1 FROM users WHERE id=affected) THEN
            INSERT INTO pcl_portability_seal_heads(owner_id,revision,revoked_packages) VALUES(affected,1,negatives)
              ON CONFLICT(owner_id) DO UPDATE SET revision=pcl_portability_seal_heads.revision+1,
              revoked_packages=(SELECT COALESCE(jsonb_agg(v ORDER BY v->>'packageId',v->>'digest'),'[]'::jsonb) FROM
                (SELECT DISTINCT value AS v FROM jsonb_array_elements(pcl_portability_seal_heads.revoked_packages||EXCLUDED.revoked_packages)) unioned);
          END IF;
          IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
        END $seal$`,
      `CREATE TRIGGER pcl_export_seal_revision AFTER INSERT OR UPDATE OR DELETE ON pcl_export_receipts FOR EACH ROW EXECUTE FUNCTION pcl_advance_portability_seal()`,
      `CREATE TABLE pcl_portability_origin_controls (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_instance TEXT NOT NULL,source_portability_id TEXT NOT NULL,
        anchor_hash TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),content_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('observed','quarantined')),data JSONB NOT NULL,
        PRIMARY KEY(owner_id,source_instance,source_portability_id)
      )`,
      `CREATE TABLE pcl_portability_origin_commands (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        command_key TEXT NOT NULL,command_hash TEXT NOT NULL,receipt JSONB NOT NULL,
        PRIMARY KEY(owner_id,command_key)
      )`,
    ],
  },
  {
    version: 34,
    name: "portable_origin_package_seals",
    statements: [
      `CREATE TABLE pcl_portability_origin_seals (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        command_key TEXT NOT NULL,input_hash TEXT NOT NULL,
        restore_run_id TEXT NOT NULL,data JSONB NOT NULL,
        PRIMARY KEY(owner_id,command_key)
      )`,
    ],
  },
  {
    version: 35,
    name: "portable_trusted_party_directory",
    statements: [
      `CREATE TABLE pcl_portability_party_commands (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        command_key TEXT NOT NULL,input_hash TEXT NOT NULL,
        restore_run_id TEXT NOT NULL,data JSONB NOT NULL,
        PRIMARY KEY(owner_id,command_key)
      )`,
      `CREATE TABLE pcl_portability_party_controls (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_instance TEXT NOT NULL,source_portability_id TEXT NOT NULL,
        data JSONB NOT NULL,
        PRIMARY KEY(owner_id,source_instance,source_portability_id)
      )`,
    ],
  },
  {
    version: 36,
    name: "portable_original_material_role_bindings",
    statements: [
      `CREATE TABLE pcl_portability_material_bindings (
        owner_id TEXT NOT NULL,command_key TEXT NOT NULL,
        restore_run_id TEXT NOT NULL,data JSONB NOT NULL,
        PRIMARY KEY(owner_id,command_key),
        FOREIGN KEY(owner_id,command_key) REFERENCES pcl_portability_party_commands(owner_id,command_key) ON DELETE CASCADE
      )`,
    ],
  },
  {
    version: 37,
    name: "native_ordinary_restore_admission",
    statements: [
      "ALTER TABLE pcl_dataset_admissions DROP CONSTRAINT pcl_dataset_admissions_owner_id_dataset_id_fkey",
      `CREATE TABLE pcl_native_restore_admissions (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL, restore_run_id TEXT NOT NULL,
        activation_id TEXT NOT NULL, source_instance TEXT NOT NULL,
        source_portability_id TEXT NOT NULL, package_id TEXT NOT NULL,
        package_digest TEXT NOT NULL, source_basis TEXT NOT NULL, content_basis TEXT NOT NULL,
        activation_epoch INTEGER NOT NULL CHECK(activation_epoch>1),
        idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','revoked')), receipt JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY(owner_id,dataset_id), UNIQUE(owner_id,restore_run_id),
        UNIQUE(owner_id,activation_id), UNIQUE(owner_id,idempotency_key),
        FOREIGN KEY(owner_id,restore_run_id) REFERENCES pcl_restore_runs(owner_id,id) ON DELETE CASCADE
      )`,
    ],
  },
  {
    version: 38,
    name: "native_transfer_source_freeze",
    statements: [
      `CREATE TABLE pcl_native_transfer_freezes (
        owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        command JSONB NOT NULL, receipt JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`,
    ],
  },
  {
    version: 39,
    name: "native_transfer_target_admission",
    statements: [
      "ALTER TABLE pcl_native_restore_admissions ADD COLUMN transfer_authority JSONB",
      `CREATE TABLE pcl_native_transfer_commands (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL, freeze_id TEXT NOT NULL,
        command JSONB NOT NULL, input_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('reserved','activated')),
        receipt JSONB,
        PRIMARY KEY(owner_id,idempotency_key), UNIQUE(owner_id,freeze_id)
      )`,
    ],
  },
  {
    version: 40,
    name: "native_transfer_source_retirement",
    statements: [
      `CREATE TABLE pcl_native_transfer_retirements (
        owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        freeze_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
        command JSONB NOT NULL, input_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('reserved','retired')),
        receipt JSONB
      )`,
    ],
  },
  {
    version: 41,
    name: "native_transfer_command_closure",
    statements: [
      `CREATE TABLE pcl_native_transfer_closures (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL, input_hash TEXT NOT NULL,
        original_key TEXT NOT NULL, original_hash TEXT NOT NULL,
        command JSONB NOT NULL, receipt JSONB NOT NULL,
        PRIMARY KEY(owner_id,idempotency_key),
        UNIQUE(owner_id,original_key), UNIQUE(owner_id,original_hash)
      )`,
    ],
  },
  {
    version: 42,
    name: "closed_native_transfer_forward_admission",
    statements: [
      `CREATE TABLE pcl_native_transfer_forward_commands (
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL, freeze_id TEXT NOT NULL,
        command JSONB NOT NULL, input_hash TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('reserved','activated')),
        receipt JSONB,
        PRIMARY KEY(owner_id,idempotency_key), UNIQUE(owner_id,freeze_id)
      )`,
    ],
  },
];

function checksum(migration: Migration): string {
  return createHash("sha256").update(JSON.stringify(migration)).digest("hex");
}

interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
}

/** The caller owns the transaction and, on PostgreSQL, the advisory lock. */
export async function runMigrations(
  tx: Database,
  plan: readonly Migration[] = migrations,
): Promise<void> {
  for (const [index, migration] of plan.entries()) {
    if (
      migration.version !== index + 1 ||
      !migration.name.trim() ||
      !migration.statements.length ||
      migration.statements.some((statement) => !statement.trim())
    ) {
      throw new Error(
        "Migrations must be a contiguous ordered sequence starting at version 1",
      );
    }
  }
  await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY CHECK (version > 0), name TEXT NOT NULL,
    checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const applied = await tx.query<AppliedMigration>(
    "SELECT version,name,checksum FROM schema_migrations ORDER BY version",
  );
  // Validate the entire applied history before running any new statements.
  for (const [index, stored] of applied.rows.entries()) {
    const migration = plan[stored.version - 1];
    if (!migration) {
      throw new Error(`Unsupported schema migration version ${stored.version}`);
    }
    if (stored.version !== index + 1) {
      throw new Error(
        `Schema migration history has a gap before version ${stored.version}`,
      );
    }
    if (
      stored.name !== migration.name ||
      stored.checksum !== checksum(migration)
    ) {
      throw new Error(
        `Schema migration checksum mismatch at version ${stored.version}`,
      );
    }
  }
  for (const migration of plan.slice(applied.rows.length)) {
    for (const statement of migration.statements) await tx.query(statement);
    await tx.query(
      "INSERT INTO schema_migrations(version,name,checksum) VALUES($1,$2,$3)",
      [migration.version, migration.name, checksum(migration)],
    );
  }
}
