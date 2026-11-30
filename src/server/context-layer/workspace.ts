import { getTextProgress } from "./text-worker";
import type { TextProgress } from "../../shared/text-understanding";
import type { Actor } from "../../shared/types";
import type {
  NativeWorkspaceSnapshot,
  NativeWorkspaceScopes,
  WorkspacePage,
  WorkspaceRouteStatus,
} from "../../shared/native-workspace";
import type { Database } from "../database";
import { DomainError } from "../core";
import { lockOwnerRoute, requireOwnerRoute } from "../owner-routing";
import { activeDatasetSql, authorizeScope, requireOperation } from "./common";
import { MemoryService } from "./memory";
import { StateService } from "./state";

export function requireWorkspaceOwner(actor: Actor) {
  requireOperation(actor, "manage");
  if (
    actor.clientId ||
    actor.grantId ||
    !actor.scopes.some((s) => s === "all" || s === "*")
  )
    throw new DomainError(403, "请通过本人工作台操作。", "operation_denied");
}
export class NativeWorkspaceService {
  constructor(private readonly db: Database) {}
  async status(actor: Actor): Promise<WorkspaceRouteStatus> {
    requireWorkspaceOwner(actor);
    return this.db.transaction(async (tx) => {
      const route = await lockOwnerRoute(tx, actor.ownerId);
      if (!route) throw new DomainError(404, "账户不可用。", "not_found");
      return {
        datasetId: route.datasetId,
        backend: route.backend,
        mode: route.mode,
        writeEpoch: route.writeEpoch,
      };
    });
  }
  async scopes(actor: Actor): Promise<NativeWorkspaceScopes> {
    requireWorkspaceOwner(actor);
    return this.db.transaction(async (tx) => {
      await requireOwnerRoute(tx, actor.ownerId, "pcl");
      const rows = await tx.query<{ scope: string }>(
        `SELECT scope FROM (SELECT scope FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}
         UNION SELECT scope FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}
         UNION SELECT scope FROM pcl_audio WHERE owner_id=$1 AND dataset_id=${activeDatasetSql}) s ORDER BY scope LIMIT 101`,
        [actor.ownerId],
      );
      for (const row of rows.rows) await authorizeScope(tx, actor, row.scope);
      return {
        scopes: rows.rows.slice(0, 100).map((row) => row.scope),
        complete: rows.rows.length <= 100,
      };
    });
  }
  async snapshot(
    actor: Actor,
    scope: string,
    captureAfter?: string,
    memoryAfter?: string,
  ): Promise<NativeWorkspaceSnapshot> {
    requireWorkspaceOwner(actor);
    return this.db.transaction(async (tx) => {
      const route = await requireOwnerRoute(tx, actor.ownerId, "pcl");
      await authorizeScope(tx, actor, scope);
      const captures = await tx.query<{ id: string }>(
        `SELECT id FROM pcl_captures WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND ($3::text IS NULL OR id>$3) ORDER BY id LIMIT 31`,
        [actor.ownerId, scope, captureAfter ?? null],
      );
      const memories = await tx.query<{ id: string }>(
        `SELECT id FROM pcl_objects WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND scope=$2 AND ($3::text IS NULL OR id>$3) ORDER BY id LIMIT 51`,
        [actor.ownerId, scope, memoryAfter ?? null],
      );
      const memory = new MemoryService(tx);
      async function page<T>(
        rows: { id: string }[],
        limit: number,
        read: (id: string) => Promise<T>,
      ): Promise<WorkspacePage<T>> {
        const selected = rows.slice(0, limit);
        const records: T[] = [];
        for (const row of selected) records.push(await read(row.id));
        return {
          records,
          nextAfter: rows.length > limit ? selected.at(-1)!.id : null,
        };
      }
      const capturePage = await page(captures.rows, 30, (id) =>
        memory.getCapture(actor, id),
      );
      const textProgress: TextProgress[] = [];
      for (const c of capturePage.records)
        if (!c.audioOrigin && !c.data.sourceLocator) {
          try {
            textProgress.push(await getTextProgress(tx, actor, c.id));
          } catch (error) {
            if (!(
              error instanceof DomainError &&
              error.code === "text_processing_not_found"
            ))
              throw error;
          }
        }
      return {
        writeEpoch: route.writeEpoch,
        scope,
        captures: capturePage,
        textProgress,
        textProcessingConfigured:
          process.env.CONTEXT_LAYER_TEXT_ENABLED === "true" &&
          !!process.env.OPENAI_API_KEY?.trim(),
        memories: await page(memories.rows, 50, (id) =>
          memory.getMemory(actor, id),
        ),
        state: await new StateService(tx).getState(actor, scope),
      };
    });
  }
}
