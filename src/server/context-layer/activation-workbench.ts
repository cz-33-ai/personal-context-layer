import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import {
  activationCandidatesInput,
  activationCandidatesSchema,
} from "../../shared/activation-workbench";
import {
  activationAuthorization,
  activationState,
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import { LegacyMigrationService } from "./legacy-migration";
import { lockOwnerRoute } from "../owner-routing";
import { DomainError } from "../core";
import { iso } from "./common";
/** Complete metadata for one explicit preparation; never selects or activates a restore. */
export class ActivationWorkbenchService {
  constructor(
    private db: Database,
    private options: ActivationAuthorizationOptions = {},
  ) {}
  async candidates(actor: Actor, value: unknown, signal?: AbortSignal) {
    const input = activationCandidatesInput.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      const route = await lockOwnerRoute(tx, actor.ownerId);
      if (!route || route.backend !== "legacy" || route.datasetId !== "default")
        throw new DomainError(
          409,
          "请重新读取工作台。",
          "activation_route_changed",
        );
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId);
      const source = await new LegacyMigrationService(tx, {
        now: this.options.now,
      }).resolvePrepared(actor, input);
      const rows = (
        await tx.query<{
          id: string;
          status: string;
          counts: Record<string, number>;
          created_at: Date;
          expires_at: Date;
        }>(
          "SELECT id,status,counts,created_at,expires_at FROM pcl_restore_runs WHERE owner_id=$1 AND preparation_run_id=$2 ORDER BY id LIMIT 33",
          [actor.ownerId, input.runId],
        )
      ).rows;
      if (rows.length > 32)
        throw new DomainError(
          413,
          "本次完整恢复清单超过容量，请重新准备。",
          "activation_candidate_capacity",
        );
      const now = this.options.now ?? (() => new Date());
      const result = activationCandidatesSchema.parse({
        ownerId: actor.ownerId,
        datasetId: "default",
        writeEpoch: source.writeEpoch,
        preparationRunId: input.runId,
        checkedAt: now().toISOString(),
        expiresAt: source.expiresAt,
        deploymentAvailable:
          process.env.CONTEXT_LAYER_SAME_INSTANCE_ACTIVATION === "owner-v1",
        permission: "none",
        canApply: false,
        records: rows.map((r) => ({
          runId: r.id,
          status: r.status,
          counts: r.counts,
          createdAt: iso(r.created_at),
          expiresAt: iso(r.expires_at),
        })),
      });
      if (Buffer.byteLength(JSON.stringify(result), "utf8") > 65536)
        throw new DomainError(
          413,
          "完整清单超过容量。",
          "activation_candidate_capacity",
        );
      await gate.auth(tx);
      await lockOwnerRoute(tx, actor.ownerId);
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      if (now().getTime() >= Date.parse(source.expiresAt))
        throw new DomainError(
          409,
          "准备已到期，请重新核对。",
          "activation_expired",
        );
      return result;
    });
  }
}
