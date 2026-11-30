import type { Database } from "../database";
import { hash } from "./common";
import { transferFail } from "./native-transfer-proof";
export type RetirementFrame = Record<string, Record<string, unknown>[]>;
/** Ephemeral full SQL JSON; never persisted or exposed. Includes microseconds. */
export async function retirementFrame(tx: Database, owner: string) {
  const names = (
    await tx.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='owner_id' ORDER BY table_name",
    )
  ).rows;
  const frame: RetirementFrame = {};
  let bytes = 0;
  const read = async (
    name: string,
    sql: string,
    params: unknown[] = [owner],
  ) => {
    const rows = (
      await tx.query<{ row: Record<string, unknown> }>(sql, params)
    ).rows.map((r) => r.row);
    bytes += Buffer.byteLength(JSON.stringify(rows));
    if (rows.length > 4096 || bytes > 8388608)
      transferFail("native_transfer_capacity", 413);
    frame[name] = rows;
  };
  for (const { table_name: name } of names) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) transferFail();
    await read(
      name,
      `SELECT to_jsonb(a) AS row FROM ${name} a WHERE owner_id=$1 LIMIT 4097`,
    );
  }
  await read(
    "sessions",
    "SELECT to_jsonb(a) AS row FROM sessions a WHERE user_id=$1 LIMIT 4097",
  );
  await read(
    "users",
    "SELECT to_jsonb(a) AS row FROM users a WHERE id=$1 LIMIT 4097",
  );
  await read(
    "tokens",
    "SELECT to_jsonb(a) AS row FROM oauth_tokens a JOIN oauth_grants g ON a.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
  );
  await read(
    "codes",
    "SELECT to_jsonb(a) AS row FROM oauth_codes a JOIN oauth_grants g ON a.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
  );
  await read(
    "instance",
    "SELECT to_jsonb(a) AS row FROM pcl_portability_instance a WHERE id='instance'",
    [],
  );
  return frame;
}
export const retirementFrameHash = (f: RetirementFrame) =>
  hash(
    Object.fromEntries(
      Object.entries(f).map(([k, rows]) => [
        k,
        rows.map((r) => hash(r)).sort(),
      ]),
    ),
  );
