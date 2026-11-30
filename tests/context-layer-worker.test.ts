import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { MemoryService } from "../src/server/context-layer/memory";
import { StateService } from "../src/server/context-layer/state";
import { ensureOAuthSchema } from "../src/server/oauth";
import type { Actor } from "../src/shared/types";

let db: Database;
let at: Date;
const owner: Actor = {
  ownerId: "projection-a",
  scopes: ["all"],
  operations: ["read", "manage"],
};
const other: Actor = { ...owner, ownerId: "projection-b" };
const now = () => at;

beforeEach(async () => {
  db = await createTestDatabase();
  at = new Date("2026-10-10T00:00:00Z");
  for (const actor of [owner, other])
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES($1,$2,'synthetic','Synthetic')",
      [actor.ownerId, `${actor.ownerId}@example.test`],
    );
});
afterEach(async () => {
  await db.close?.();
});

async function capture(actor = owner, scope = "work", key = "source") {
  return new MemoryService(db).ingestCapture(actor, {
    streamId: key,
    sequence: 0,
    scope,
    text: `合成资料 ${key}`,
    occurredAt: null,
    speaker: "user",
    idempotencyKey: key,
  });
}
async function jobs(actor = owner) {
  return (
    await db.query<{
      sequence: number;
      scope: string;
      status: string;
      attempts: number;
      error_code: string | null;
    }>(
      "SELECT sequence,scope,status,attempts,error_code FROM pcl_jobs WHERE owner_id=$1 AND dataset_id='default' ORDER BY sequence",
      [actor.ownerId],
    )
  ).rows;
}
function failingProjection(database: Database): Database {
  return {
    query(sql, params) {
      if (/INSERT INTO pcl_state/.test(sql) && params?.[1] === "project:second")
        throw new Error("Private provider body must never be stored or logged");
      return database.query(sql, params);
    },
    transaction(fn) {
      return database.transaction((tx) => fn(failingProjection(tx)));
    },
  };
}

describe("bounded durable State maintenance", () => {
  it("saves exact scopes and completes only a bounded batch even when projecting the newest head", async () => {
    for (let n = 0; n < 23; n++) await capture(owner, "work", `source-${n}`);
    const state = new StateService(db, { now });
    expect(await state.processPending()).toBe(true);
    const first = await jobs();
    expect(first.filter((job) => job.status === "completed")).toHaveLength(20);
    expect(first.filter((job) => job.status === "queued")).toHaveLength(3);
    expect(first.every((job) => job.scope === "work")).toBe(true);
    const stored = (
      await db.query<{ memory_sequence: number }>(
        "SELECT memory_sequence FROM pcl_state WHERE owner_id=$1",
        [owner.ownerId],
      )
    ).rows;
    expect(stored[0].memory_sequence).toBe(23);
    expect((await state.getProjectionProgress(owner, "work")).status).toBe(
      "pending",
    );
    expect(await state.processPending()).toBe(true);
    expect(await state.processPending()).toBe(false);
    expect((await state.getProjectionProgress(owner, "work")).status).toBe(
      "updated",
    );
  });
  it("projects no more than four scopes per dispatch", async () => {
    for (let n = 0; n < 5; n++)
      await capture(owner, `project:scope-${n}`, `source-${n}`);
    expect(await new StateService(db, { now }).processPending()).toBe(true);
    expect((await db.query("SELECT scope FROM pcl_state")).rows).toHaveLength(
      4,
    );
    expect(
      (await jobs()).filter((job) => job.status === "queued"),
    ).toHaveLength(1);
  });
  it("persists account fairness across worker instances with identical clocks", async () => {
    for (let n = 0; n < 4; n++) await capture(owner, "work", `flood-${n}`);
    await capture(other);
    expect(
      await new StateService(db, { now, workerBatchSize: 1 }).processPending(),
    ).toBe(true);
    expect(
      (await jobs()).filter((job) => job.status === "completed"),
    ).toHaveLength(1);
    expect(
      await new StateService(db, { now, workerBatchSize: 1 }).processPending(),
    ).toBe(true);
    expect((await jobs(other))[0].status).toBe("completed");
    expect(
      (await jobs()).filter((job) => job.status === "queued"),
    ).toHaveLength(3);
  });
  it("blocks oversized scopes and resumes only after an explicit owner retry", async () => {
    const first = await capture();
    const second = await capture(owner, "work", "second");
    const state = new StateService(db, { now, workerWindow: 1 });
    expect(await state.processPending()).toBe(true);
    expect(await state.getProjectionProgress(owner, "work")).toEqual({
      status: "blocked",
      reason: "scope_window_exceeded",
      retryAt: null,
    });
    expect((await db.query("SELECT * FROM pcl_state")).rows).toHaveLength(0);
    expect(await state.processPending()).toBe(false);
    await new MemoryService(db).deleteCapture(
      owner,
      second.entityId,
      "remove-second",
    );
    await state.retryProjection(owner, "work");
    expect(await state.processPending()).toBe(true);
    expect((await state.getProjectionProgress(owner, "work")).status).toBe(
      "updated",
    );
    expect(
      (await new MemoryService(db).getCapture(owner, first.entityId)).revision,
    ).toBe(1);
  });
  it("rolls back the entire batch and persists bounded backoff before stopping after three failures", async () => {
    await capture(owner, "project:first", "first");
    await capture(owner, "project:second", "second");
    const state = new StateService(failingProjection(db), { now });
    expect(await state.processPending()).toBe(true);
    expect((await db.query("SELECT * FROM pcl_state")).rows).toHaveLength(0);
    expect((await jobs()).map((job) => job.attempts)).toEqual([1, 1]);
    expect(await state.getProjectionProgress(owner, "project:first")).toEqual({
      status: "retrying",
      reason: "projection_failed",
      retryAt: "2026-10-10T00:00:10.000Z",
    });
    at = new Date("2026-10-10T00:00:09Z");
    expect(await state.processPending()).toBe(false);
    at = new Date("2026-10-10T00:00:10Z");
    expect(await state.processPending()).toBe(true);
    at = new Date("2026-10-10T00:00:30Z");
    expect(await state.processPending()).toBe(true);
    expect(
      (await jobs()).every(
        (job) =>
          job.attempts === 3 &&
          job.status === "failed" &&
          job.error_code === "projection_failed",
      ),
    ).toBe(true);
    at = new Date("2026-10-10T01:00:00Z");
    expect(await state.processPending()).toBe(false);
    await state.retryProjection(owner, "project:first");
    expect(await new StateService(db, { now }).processPending()).toBe(true);
    expect(
      (await state.getProjectionProgress(owner, "project:first")).status,
    ).toBe("updated");
    expect(
      (await state.getProjectionProgress(owner, "project:second")).status,
    ).toBe("blocked");
  });
  it("does not let a failing account starve another ready account", async () => {
    await capture(owner, "project:second");
    await capture(other);
    const state = new StateService(failingProjection(db), { now });
    await state.processPending();
    await state.processPending();
    expect((await jobs(other))[0].status).toBe("completed");
  });
  it("filters progress and retry by owner and scope without exposing global sequence or source text", async () => {
    await capture();
    await capture(owner, "project:secret", "secret");
    const state = new StateService(db, { now });
    const reader: Actor = {
      ...owner,
      scopes: ["work"],
      operations: ["read"],
      clientId: "synthetic-reader",
    };
    expect(await state.getProjectionProgress(reader, "work")).toEqual({
      status: "pending",
      reason: null,
      retryAt: null,
    });
    expect((await state.getProjectionProgress(other, "work")).status).toBe(
      "empty",
    );
    await expect(
      state.getProjectionProgress(reader, "project:secret"),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await expect(state.retryProjection(reader, "work")).rejects.toMatchObject({
      code: "operation_denied",
    });
  });
  it("rechecks live connection revocation and scope when reading progress", async () => {
    await capture();
    await ensureOAuthSchema(db);
    await db.query(
      "INSERT INTO oauth_clients(id,name,redirect_uris) VALUES('worker-reader','Synthetic','[]')",
    );
    await db.query(
      "INSERT INTO oauth_grants(id,owner_id,client_id,scopes,operations) VALUES('worker-grant',$1,'worker-reader','[\"work\"]','[\"read\"]')",
      [owner.ownerId],
    );
    const reader: Actor = {
      ...owner,
      scopes: ["work"],
      operations: ["read"],
      clientId: "worker-reader",
      grantId: "worker-grant",
    };
    const state = new StateService(db, { now });
    expect((await state.getProjectionProgress(reader, "work")).status).toBe(
      "pending",
    );
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"personal\"]' WHERE id='worker-grant'",
    );
    await expect(
      state.getProjectionProgress(reader, "work"),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await db.query(
      "UPDATE oauth_grants SET revoked_at=now() WHERE id='worker-grant'",
    );
    await expect(
      state.getProjectionProgress(reader, "work"),
    ).rejects.toMatchObject({ code: "operation_denied" });
  });
  it("never revives old evidence after a source correction", async () => {
    const source = await capture();
    const memory = new MemoryService(db);
    await memory.commitMemory(owner, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成事件",
        text: "合成资料 source",
        occurredAt: null,
        attribution: "user",
      },
      sourceRefs: [
        { captureId: source.entityId, revision: 1, quote: "合成资料 source" },
      ],
      derivedFrom: [],
      idempotencyKey: "event",
    });
    const state = new StateService(db, { now });
    await state.processPending();
    await memory.ingestCapture(owner, {
      captureId: source.entityId,
      baseRevision: 1,
      streamId: "source",
      sequence: 0,
      scope: "work",
      text: "本人更正了原资料",
      occurredAt: null,
      speaker: "user",
      idempotencyKey: "correct-source",
    });
    const before = await state.getState(owner, "work");
    expect(before.entries).toHaveLength(0);
    await state.processPending();
    const after = await state.getState(owner, "work");
    expect(after.entries).toHaveLength(0);
    expect(after.unknowns.join()).toContain("来源已修订");
  });
  it("excludes a staging dataset even when it has identical queued job IDs", async () => {
    await capture();
    await db.query(
      "INSERT INTO pcl_datasets(owner_id,id) VALUES($1,'staging')",
      [owner.ownerId],
    );
    for (const table of ["pcl_heads", "pcl_commits", "pcl_jobs"])
      await db.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table},to_jsonb(t)||jsonb_build_object('dataset_id','staging'))).* FROM ${table} t WHERE owner_id=$1 AND dataset_id='default'`,
        [owner.ownerId],
      );
    const state = new StateService(db, { now });
    await state.processPending();
    expect(await state.processPending()).toBe(false);
    expect(
      (
        await db.query<{ status: string }>(
          "SELECT status FROM pcl_jobs WHERE dataset_id='staging'",
        )
      ).rows[0].status,
    ).toBe("queued");
    expect(
      (await db.query("SELECT * FROM pcl_state WHERE dataset_id='staging'"))
        .rows,
    ).toHaveLength(0);
  });
  it("rejects unbounded scheduler configuration", () => {
    for (const options of [
      { workerBatchSize: 21 },
      { workerScopeLimit: 5 },
      { workerWindow: 1001 },
      { workerWindow: 0 },
    ])
      expect(() => new StateService(db, options)).toThrow(
        "Invalid projection worker bound",
      );
  });
});
