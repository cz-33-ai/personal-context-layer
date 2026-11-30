import { z } from "zod";
import { invalidateLegacyPreparations } from "./legacy-migration-control";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import { lockOwnerRoute, type OwnerRoute } from "../owner-routing";
import { authorizeScope, requireOperation } from "./common";

const epoch = z.number().int().min(1).max(2147483646);
const ticket = z.strictObject({ token: z.uuid(), epoch });
export interface MaintenanceTicket {
  token: string;
  epoch: number;
}
function invalid(): never {
  throw new DomainError(
    409,
    "维护状态已变化，请重新检查。",
    "maintenance_conflict",
  );
}
function authorizeOwner(actor: Actor) {
  requireOperation(actor, "manage");
  if (!actor.scopes.includes("all") && !actor.scopes.includes("*"))
    throw new DomainError(403, "维护需要本人完整管理权限。", "scope_denied");
}
export class MaintenanceService {
  constructor(private readonly db: Database) {}
  private async lock(tx: Database, actor: Actor): Promise<OwnerRoute> {
    const route = await lockOwnerRoute(tx, actor.ownerId);
    await authorizeScope(tx, actor, "personal", "manage");
    await authorizeScope(tx, actor, "work", "manage");
    if (!route) invalid();
    return route;
  }
  async inspect(actor: Actor) {
    authorizeOwner(actor);
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      return {
        mode: route.mode,
        writeEpoch: route.writeEpoch,
        backend: route.backend,
        datasetId: route.datasetId,
      };
    });
  }
  async enter(
    actor: Actor,
    input: MaintenanceTicket,
  ): Promise<MaintenanceTicket> {
    authorizeOwner(actor);
    const parsed = ticket.safeParse(input);
    if (!parsed.success)
      throw new DomainError(400, "维护请求格式不正确。", "invalid_maintenance");
    const request = parsed.data;
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      if (
        route.mode === "maintenance" &&
        route.maintenanceToken === request.token &&
        route.writeEpoch === request.epoch + 1
      )
        return { token: request.token, epoch: route.writeEpoch };
      if (
        request.epoch > 2147483645 ||
        route.mode !== "active" ||
        route.writeEpoch !== request.epoch ||
        route.resumedToken === request.token
      )
        invalid();
      await invalidateLegacyPreparations(tx, actor.ownerId);
      await tx.query(
        "UPDATE pcl_owner_routes SET mode='maintenance',write_epoch=write_epoch+1,maintenance_token=$2,updated_at=now() WHERE owner_id=$1",
        [actor.ownerId, request.token],
      );
      return { token: request.token, epoch: route.writeEpoch + 1 };
    });
  }
  async resume(actor: Actor, input: MaintenanceTicket) {
    authorizeOwner(actor);
    const parsed = ticket.safeParse(input);
    if (!parsed.success)
      throw new DomainError(400, "维护凭据格式不正确。", "invalid_maintenance");
    const request = parsed.data;
    return this.db.transaction(async (tx) => {
      const route = await this.lock(tx, actor);
      if (
        route.mode === "active" &&
        route.resumedToken === request.token &&
        route.writeEpoch === request.epoch + 1
      )
        return { mode: "active" as const, writeEpoch: route.writeEpoch };
      if (
        route.mode !== "maintenance" ||
        route.maintenanceToken !== request.token ||
        route.writeEpoch !== request.epoch
      )
        invalid();
      await invalidateLegacyPreparations(tx, actor.ownerId);
      await tx.query(
        "UPDATE pcl_owner_routes SET mode='active',write_epoch=write_epoch+1,maintenance_token=NULL,resumed_token=$2,updated_at=now() WHERE owner_id=$1",
        [actor.ownerId, request.token],
      );
      return { mode: "active" as const, writeEpoch: route.writeEpoch + 1 };
    });
  }
}
