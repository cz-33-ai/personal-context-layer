import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import { hash, requireOperation } from "./common";
export interface ActivationAuthorizationOptions {
  now?: () => Date;
  reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
}
const changed = (): never => {
  throw new DomainError(
    409,
    "切换期间依据已变化，请重新核对原命令。",
    "activation_state_changed",
  );
};
const mutable = new Set([
  "context_proposals",
  "context_revisions",
  "context_items",
  "context_jobs",
  "context_sources",
  "context_audit",
  "context_idempotency",
  "pcl_owner_routes",
  "pcl_restore_runs",
  "pcl_legacy_migration_runs",
  "pcl_legacy_exports",
  "pcl_export_receipts",
  "pcl_portability_seal_heads",
  "pcl_dataset_admissions",
  "pcl_native_restore_admissions",
  "pcl_state",
  "pcl_jobs",
  "pcl_datasets",
  "oauth_grants",
  "oauth_tokens",
  "oauth_codes",
  "oauth_requests",
]);
/** Ephemeral complete SQL JSON only; no persistent copy, logs, or client output. */
export async function activationState(
  tx: Database,
  ownerId: string,
  protectedOnly = false,
  removedDataset?: string | readonly string[],
  omittedTables: readonly string[] = [],
) {
  const names = (
    await tx.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='owner_id' ORDER BY table_name",
    )
  ).rows;
  const state: Record<string, unknown> = {};
  let bytes = 0;
  for (const { table_name: table } of names) {
    if (!/^[a-z][a-z0-9_]*$/.test(table)) changed();
    if (omittedTables.includes(table)) continue;
    if (protectedOnly && mutable.has(table)) continue;
    const rows = (
      await tx.query<{ row: Record<string, unknown> }>(
        `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1 LIMIT 4097`,
        [ownerId],
      )
    ).rows.map((r) => r.row);
    if (rows.length > 4096)
      throw new DomainError(
        413,
        "账户完整核对超过本次容量。",
        "activation_capacity",
      );
    const retired = Array.isArray(removedDataset)
      ? removedDataset
      : [removedDataset];
    const selected = protectedOnly
      ? rows.filter((r) => !retired.includes(r.dataset_id as string))
      : rows;
    bytes += Buffer.byteLength(JSON.stringify(selected), "utf8");
    if (bytes > 8388608)
      throw new DomainError(
        413,
        "账户完整核对超过本次容量。",
        "activation_capacity",
      );
    state[table] = selected.map((r) => hash(r)).sort();
  }
  for (const [name, sql] of [
    [
      "sessionRows",
      "SELECT to_jsonb(a) AS row FROM sessions a WHERE user_id=$1 LIMIT 4097",
    ],
    [
      "userRows",
      "SELECT to_jsonb(a) AS row FROM users a WHERE id=$1 LIMIT 4097",
    ],
    [
      "tokenRows",
      "SELECT to_jsonb(a) AS row FROM oauth_tokens a JOIN oauth_grants g ON a.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
    ],
    [
      "codeRows",
      "SELECT to_jsonb(a) AS row FROM oauth_codes a JOIN oauth_grants g ON a.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
    ],
  ]) {
    if (protectedOnly && ["tokenRows", "codeRows"].includes(name)) continue;
    const rows = (await tx.query<{ row: unknown }>(sql, [ownerId])).rows.map(
      (r) => r.row,
    );
    bytes += Buffer.byteLength(JSON.stringify(rows), "utf8");
    if (rows.length > 4096 || bytes > 8388608)
      throw new DomainError(
        413,
        "账户完整核对超过本次容量。",
        "activation_capacity",
      );
    state[name] = rows.map((r) => hash(r)).sort();
  }
  return hash(state);
}
export function activationAuthorization(
  actor: Actor,
  options: ActivationAuthorizationOptions,
  outer?: AbortSignal,
) {
  requireOperation(actor, "manage");
  requireOperation(actor, "read");
  if (
    actor.clientId ||
    actor.grantId ||
    !actor.scopes.some((s) => s === "all" || s === "*")
  )
    throw new DomainError(
      403,
      "正式切换需要本人完整权限。",
      "operation_denied",
    );
  const reauthorize = options.reauthorize;
  if (!reauthorize)
    throw new DomainError(
      503,
      "正式切换会话核对尚未配置。",
      "activation_session_unavailable",
    );
  const clock = options.now ?? (() => new Date()),
    start = clock().getTime();
  if (!Number.isFinite(start)) changed();
  let last = start;
  const signal = AbortSignal.any([
    ...(outer ? [outer] : []),
    AbortSignal.timeout(10000),
  ]);
  const check = () => {
    signal.throwIfAborted();
    const n = clock().getTime();
    if (!Number.isFinite(n) || n < last || n >= start + 10000) changed();
    last = n;
  };
  check();
  return {
    check,
    auth: async (tx: Database) => {
      await reauthorize(tx, actor);
      check();
    },
  };
}
export type ActivationAuthorization = ReturnType<
  typeof activationAuthorization
>;
export function assertActivationState(before: string, after: string) {
  if (before !== after) changed();
}

/** Old truth must remain byte-for-byte stable until its deliberate retirement. */
export async function activationLegacyState(tx: Database, ownerId: string) {
  const state: Record<string, unknown> = {};
  let bytes = 0;
  for (const table of [
    "context_proposals",
    "context_revisions",
    "context_items",
    "context_jobs",
    "context_sources",
    "context_audit",
    "context_idempotency",
  ]) {
    const rows = (
      await tx.query<{ row: unknown }>(
        `SELECT to_jsonb(r) AS row FROM ${table} r WHERE owner_id=$1 LIMIT 4097`,
        [ownerId],
      )
    ).rows.map((r) => r.row);
    bytes += Buffer.byteLength(JSON.stringify(rows), "utf8");
    if (rows.length > 4096 || bytes > 8388608)
      throw new DomainError(
        413,
        "账户完整核对超过本次容量。",
        "activation_capacity",
      );
    state[table] = rows.map((r) => hash(r)).sort();
  }
  return hash(state);
}
