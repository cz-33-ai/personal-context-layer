import { mkdir } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { Pool, type PoolClient } from "pg";
import { runMigrations } from "./context-layer/migrations";

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}
export interface Database {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
  transaction<T>(fn: (db: Database) => Promise<T>): Promise<T>;
  close?(): Promise<void>;
}

async function initialize(db: Database, lockPostgres = false) {
  try {
    await db.transaction(async (tx) => {
      // One transaction/client serializes first boot across web and worker processes.
      if (lockPostgres)
        await tx.query("SELECT pg_advisory_xact_lock($1)", [746112309]);
      await runMigrations(tx);
    });
    return db;
  } catch (error) {
    await db.close?.();
    throw error;
  }
}

function postgresTransaction(client: PoolClient): Database {
  const db: Database = {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await client.query(sql, params);
      return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
    },
    async transaction(fn) {
      return fn(db);
    },
  };
  return db;
}

async function createPostgresDatabase(url: string): Promise<Database> {
  const pool = new Pool({ connectionString: url, max: 10 });
  const db: Database = {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await pool.query(sql, params);
      return { rows: result.rows as T[], rowCount: result.rowCount ?? 0 };
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const value = await fn(postgresTransaction(client));
        await client.query("COMMIT");
        return value;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
  return initialize(db, true);
}

async function createEmbeddedDatabase(directory?: string): Promise<Database> {
  const pg = directory ? new PGlite(directory) : new PGlite();
  await pg.waitReady;
  const db: Database = {
    async query<T>(sql: string, params: unknown[] = []) {
      const result = await pg.query<T>(sql, params);
      return {
        rows: result.rows,
        rowCount: result.rows.length || result.affectedRows || 0,
      };
    },
    async transaction(fn) {
      return pg.transaction(async (transaction) => {
        const tx: Database = {
          async query<T>(sql: string, params: unknown[] = []) {
            const result = await transaction.query<T>(sql, params);
            return {
              rows: result.rows,
              rowCount: result.rows.length || result.affectedRows || 0,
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
  return initialize(db);
}

const databaseGlobal = globalThis as typeof globalThis & {
  contextDatabase?: Promise<Database>;
};
export function getDatabase(): Promise<Database> {
  if (!databaseGlobal.contextDatabase) {
    databaseGlobal.contextDatabase = (async () => {
      if (process.env.DATABASE_URL)
        return createPostgresDatabase(process.env.DATABASE_URL);
      if (
        process.env.NODE_ENV === "production" &&
        process.env.ALLOW_EMBEDDED_DB !== "true"
      ) {
        throw new Error(
          "Production requires DATABASE_URL. Embedded PostgreSQL is for local development only.",
        );
      }
      const directory = path.resolve(process.cwd(), ".data", "postgres");
      await mkdir(directory, { recursive: true });
      return createEmbeddedDatabase(directory);
    })().catch((error: unknown) => {
      databaseGlobal.contextDatabase = undefined;
      throw error;
    });
  }
  return databaseGlobal.contextDatabase;
}

export function createTestDatabase(): Promise<Database> {
  return createEmbeddedDatabase();
}
