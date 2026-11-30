import {
  recordAcceptanceCorrectionSchema,
  type RecordAcceptanceCorrection,
} from "../../shared/acceptance-interpretation-correction";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import {
  activeDatasetSql,
  authorizeScope,
  hash,
  requireOperation,
} from "./common";
import { MemoryService } from "./memory";
import { validInterpretationCorrection } from "./interpretation-correction";

const operation = "record_acceptance_interpretation_correction";
const result = () => ({
  policyVersion: "acceptance-interpretation-report-consumption-1" as const,
  permission: "none" as const,
  canApply: false as const,
  sourceAuthentication: "not_checked" as const,
  externalConsent: false as const,
  realObligation: "unchanged" as const,
  qualificationRegistered: false as const,
});
const fail = (code: string): never => {
  throw new DomainError(
    409,
    "准确更正命令或本人读取已变化，请重新核对。",
    code,
  );
};
/** Exact command history, not current qualification. Never creates or renews anything. */
async function commandHistory(
  tx: Database,
  actor: Actor,
  request: RecordAcceptanceCorrection,
) {
  const prior = (
    await tx.query<{
      input_hash: string;
      operation: string;
      target_id: string;
      target_revision: number;
      commit_sequence: number;
    }>(
      `SELECT input_hash,operation,target_id,target_revision,commit_sequence FROM pcl_idempotency WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND key=$2`,
      [actor.ownerId, request.idempotencyKey],
    )
  ).rows[0];
  const base = { ...result(), purpose: "history_locator_only" as const };
  if (!prior)
    return {
      ...base,
      status: "history_not_found" as const,
      requestStillMayBeInFlight: true as const,
    };
  if (
    prior.input_hash !== hash({ operation, request }) ||
    prior.operation !== operation ||
    prior.target_revision !== 1
  )
    fail("idempotency_conflict");
  const report = { objectId: prior.target_id, revision: prior.target_revision };
  const tombstone = (
    await tx.query(
      `SELECT entity_id FROM pcl_tombstones WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND entity_kind='memory' AND entity_id=$2`,
      [actor.ownerId, prior.target_id],
    )
  ).rows[0];
  if (tombstone)
    return {
      ...base,
      status: "history_deleted" as const,
      report,
      duplicate: true as const,
    };
  const saved = await new MemoryService(tx).getMemory(actor, report.objectId);
  if (
    !validInterpretationCorrection(saved) ||
    saved.scope !== request.input.scope ||
    saved.commitSequence !== prior.commit_sequence ||
    saved.payload.kind !== "event" ||
    !saved.payload.interpretationCorrection
  )
    return fail("acceptance_correction_history_conflict");
  const c = saved.payload.interpretationCorrection;
  if (
    hash([c.future, c.original, c.member, c.changes, c.statement]) !==
    hash([
      request.future,
      request.input.target,
      request.input.member,
      request.changes,
      request.statement,
    ])
  )
    fail("acceptance_correction_history_conflict");
  return {
    ...base,
    status: "history_found" as const,
    report,
    duplicate: true as const,
  };
}
export class AcceptanceCorrectionConsumer {
  constructor(
    private db: Database,
    private options: {
      now?: () => Date;
      reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
    },
  ) {}
  private guards(actor: Actor, signal?: AbortSignal) {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台保存。", "operation_denied");
    const reauthorize = this.options.reauthorize;
    if (!reauthorize)
      throw new DomainError(
        503,
        "当前无法核对本人会话。",
        "acceptance_correction_session_unavailable",
      );
    const now = () => (this.options.now?.() ?? new Date()).getTime(),
      started = now();
    const assertCurrent = () => {
      signal?.throwIfAborted();
      const current = now();
      if (current < started || current >= started + 10000)
        fail("acceptance_correction_consumer_late");
    };
    return {
      assertCurrent,
      reauthorize: async (tx: Database) => {
        await reauthorize(tx, actor);
        assertCurrent();
      },
    };
  }
  async record(
    actor: Actor,
    input: RecordAcceptanceCorrection,
    signal?: AbortSignal,
  ) {
    const request = recordAcceptanceCorrectionSchema.parse(input),
      guard = this.guards(actor, signal);
    await guard.reauthorize(this.db);
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope, "manage");
      const lifecycle = {
        assertCurrent: guard.assertCurrent,
        reauthorize: async (db: Database) => {
          await guard.reauthorize(db);
          const current = await requireOwnerRoute(
            db,
            actor.ownerId,
            "pcl",
            request.input.writeEpoch,
          );
          if (hash(current) !== hash(route))
            fail("acceptance_correction_route_changed");
          guard.assertCurrent();
        },
      };
      await lifecycle.reauthorize(tx);
      const history = await commandHistory(tx, actor, request);
      if (history.status !== "history_not_found") {
        await lifecycle.reauthorize(tx);
        const latest = await commandHistory(tx, actor, request);
        if (latest.status === "history_not_found")
          return fail("acceptance_correction_history_conflict");
        if (hash(history) !== hash(latest))
          fail("acceptance_correction_history_conflict");
        guard.assertCurrent();
        return latest;
      }
      const saved = await new MemoryService(tx, {
        now: this.options.now,
      }).recordAcceptanceInterpretationCorrection(
        actor,
        request,
        signal,
        lifecycle,
      );
      return {
        ...result(),
        ...saved,
        status: saved.duplicate
          ? ("history_found" as const)
          : ("recorded" as const),
        ownerStatementStored: true as const,
      };
    });
  }
  async history(
    actor: Actor,
    input: RecordAcceptanceCorrection,
    signal?: AbortSignal,
  ) {
    const request = recordAcceptanceCorrectionSchema.parse(input),
      guard = this.guards(actor, signal);
    await guard.reauthorize(this.db);
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      await authorizeScope(tx, actor, request.input.scope, "manage");
      await guard.reauthorize(tx);
      const history = await commandHistory(tx, actor, request);
      await guard.reauthorize(tx);
      const current = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        request.input.writeEpoch,
      );
      if (hash(route) !== hash(current))
        fail("acceptance_correction_route_changed");
      const latest = await commandHistory(tx, actor, request);
      if (hash(history) !== hash(latest))
        fail("acceptance_correction_history_conflict");
      guard.assertCurrent();
      return latest;
    });
  }
}
