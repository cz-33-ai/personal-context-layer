import type { Database } from "../database";
import { DomainError } from "../core";
import { hash } from "./common";
type Row = Record<string, unknown>;
/** Complete bounded original scope and owner controls, independent of the writer's result. */
export async function amendmentWriteState(
  tx: Database,
  owner: string,
  dataset: string,
  scope: string,
  contextId: string,
) {
  const state: Record<string, Row[]> = {};
  // Read database JSON rather than driver Date objects: timestamps may contain
  // microseconds which JavaScript Date would silently truncate before hashing.
  const rows = async (sql: string, params: unknown[]) =>
    (
      await tx.query<{ row: Row }>(
        `SELECT to_jsonb(fence_row) AS row FROM (${sql}) fence_row`,
        params,
      )
    ).rows.map((r) => r.row);

  const scoped = [
    "pcl_objects",
    "pcl_captures",
    "pcl_audio",
    "pcl_handover_business_sources",
    "pcl_handover_standard_sources",
    "pcl_acceptance_supports",
    "pcl_amended_acceptance_supports",
    "pcl_handover_qualifications",
    "pcl_acceptance_amendment_sources",
    "pcl_acceptance_amendment_effects",
  ];
  const global = [
    "pcl_tombstones",
    "pcl_handover_source_controls",
    "pcl_handover_business_replays",
    "pcl_handover_standard_replays",
    "pcl_handover_consumptions",
    "pcl_acceptance_amendment_history",
    "pcl_acceptance_amendment_consumptions",
  ];
  for (const table of [...scoped, ...global]) {
    const params: unknown[] = [owner];
    let filter = "owner_id=$1";
    if (scoped.includes(table)) {
      params.push(dataset, scope);
      filter += " AND dataset_id=$2 AND scope=$3";
    }
    state[table] = await rows(
      `SELECT * FROM ${table} WHERE ${filter} LIMIT 4097`,
      params,
    );
  }
  for (const table of ["pcl_object_versions", "pcl_capture_versions"]) {
    const filter =
      table === "pcl_object_versions" ? "snapshot->>'scope'" : "data->>'scope'";
    state[table] = await rows(
      `SELECT * FROM ${table} WHERE owner_id=$1 AND dataset_id=$2 AND ${filter}=$3 LIMIT 4097`,
      [owner, dataset, scope],
    );
  }
  state.context = await rows(
    "SELECT * FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
    [owner, dataset, contextId],
  );
  state.route = await rows("SELECT * FROM pcl_owner_routes WHERE owner_id=$1", [
    owner,
  ]);
  if (Object.values(state).some((rows) => rows.length > 4096))
    throw new DomainError(
      409,
      "完整写后核对超过容量。",
      "acceptance_amendment_write_limit",
    );
  return state;
}
export function expectedAmendmentRetirement(
  before: Awaited<ReturnType<typeof amendmentWriteState>>,
) {
  const expected = structuredClone(before);
  const business = new Set(
    expected.pcl_handover_business_sources
      .filter((r) => r.status === "stored")
      .map((r) => r.id),
  );
  const standard = new Set(
    expected.pcl_handover_standard_sources
      .filter((r) => r.status === "stored")
      .map((r) => r.id),
  );
  for (const table of [
    "pcl_handover_business_sources",
    "pcl_handover_standard_sources",
    "pcl_acceptance_supports",
    "pcl_amended_acceptance_supports",
    "pcl_handover_qualifications",
    "pcl_acceptance_amendment_effects",
  ])
    expected[table] = expected[table].map((r) => ({
      ...r,
      status: ["stored", "registered", "active"].includes(String(r.status))
        ? "retired"
        : r.status,
    }));
  for (const [table, ids] of [
    ["pcl_handover_business_replays", business],
    ["pcl_handover_standard_replays", standard],
  ] as const)
    expected[table] = expected[table].map((r) =>
      r.status === "stored" && ids.has(r.source_id)
        ? { ...r, status: "retired" }
        : r,
    );
  return expected;
}
export const amendmentStateDigest = (
  state: Awaited<ReturnType<typeof amendmentWriteState>>,
) =>
  hash(
    Object.fromEntries(
      // Database timestamp columns are Date objects. The ordinary canonical hash
      // enumerates object fields, so serialize dates before comparing whole rows.
      Object.entries(JSON.parse(JSON.stringify(state)) as typeof state).map(
        ([k, rows]) => [
          k,
          [...rows].sort((a, b) => hash(a).localeCompare(hash(b))),
        ],
      ),
    ),
  );
