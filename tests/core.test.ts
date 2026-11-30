import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { ContextService } from "../src/server/core";
import type { Actor, ItemInput } from "../src/shared/types";

let db: Database;
let core: ContextService;
const owner: Actor = {
  ownerId: "owner-a",
  scopes: ["all"],
  operations: ["read", "manage", "propose"],
};
const other: Actor = { ...owner, ownerId: "owner-b" };
const narrow: Actor = {
  ...owner,
  scopes: ["personal"],
  operations: ["read", "propose"],
  clientId: "client-a",
};
const itemInput: ItemInput = {
  kind: "preference",
  subject: "语言",
  value: "默认使用简体中文",
  scope: "personal",
};
beforeAll(async () => {
  db = await createTestDatabase();
  core = new ContextService(db);
  for (const actor of [owner, other])
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES ($1,$2,'test','Demo')",
      [actor.ownerId, `${actor.ownerId}@example.test`],
    );
});
afterAll(async () => {
  await db.close?.();
});

describe("personal context lifecycle", () => {
  it("isolates owners, rejects client scope expansion and requires explicit write permissions", async () => {
    const personal = await core.createItem(owner, itemInput);
    const work = await core.createItem(owner, {
      ...itemInput,
      scope: "work",
      subject: "工作",
      value: "测试项目",
    });
    expect(await core.listItems(other)).toEqual([]);
    await expect(
      core.updateItem(other, personal.id, { value: "恶意修改" }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await core.listItems(narrow)).map((row) => row.id)).toEqual([
      personal.id,
    ]);
    await expect(
      core.getContext(narrow, { task: "继续工作", requestedScope: "all" }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      core.proposeUpdate(narrow, {
        operation: "update",
        itemId: work.id,
        value: "新进度",
        idempotencyKey: "denied",
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(core.createItem(narrow, itemInput)).rejects.toMatchObject({
      status: 403,
    });
  });

  it("deduplicates per owner/scope and detects idempotency payload conflicts", async () => {
    const input = {
      title: "演示记录",
      content: "语言：默认使用中文。",
      scope: "personal",
      idempotencyKey: "import-1",
    };
    const first = await core.importSource(owner, input);
    const again = await core.importSource(owner, input);
    expect(again.source.id).toBe(first.source.id);
    expect(again.duplicate).toBe(true);
    expect(
      (await core.importSource(owner, { ...input, idempotencyKey: "import-2" }))
        .source.id,
    ).toBe(first.source.id);
    expect((await core.importSource(other, input)).source.id).not.toBe(
      first.source.id,
    );
    await expect(
      core.importSource(owner, { ...input, content: "不同材料" }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("keeps inferred state pending, validates evidence and applies a reviewed update once", async () => {
    const imported = await core.importSource(owner, {
      title: "演示推断材料",
      content: "计划继续准备测试项目。",
      scope: "work",
    });
    await expect(
      core.createItem(owner, { ...itemInput, evidenceKind: "inference" }),
    ).rejects.toMatchObject({ code: "unconfirmed_inference" });
    await expect(
      core.createItem(other, { ...itemInput, sourceIds: [imported.source.id] }),
    ).rejects.toMatchObject({ code: "missing_evidence" });
    const pending = await core.proposeUpdate(owner, {
      operation: "create",
      kind: "project",
      subject: "测试项目",
      value: "准备中",
      scope: "work",
      sourceIds: [imported.source.id],
      evidenceQuote: "计划继续准备测试项目。",
      idempotencyKey: "proposal-1",
    });
    expect(
      (await core.listItems(owner)).some((row) => row.subject === "测试项目"),
    ).toBe(false);
    expect(
      (
        await core.proposeUpdate(owner, {
          operation: "create",
          kind: "project",
          subject: "测试项目",
          value: "准备中",
          scope: "work",
          sourceIds: [imported.source.id],
          evidenceQuote: "计划继续准备测试项目。",
          idempotencyKey: "proposal-1",
        })
      ).id,
    ).toBe(pending.id);
    const reviewed = await core.reviewProposal(owner, pending.id, true);
    expect(reviewed.item?.evidenceKind).toBe("user_confirmed");
    await expect(
      core.reviewProposal(owner, pending.id, true),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("rejects stale edits/proposals and omits future, expired and completed states", async () => {
    const current = await core.createItem(owner, {
      ...itemInput,
      subject: "修订",
    });
    const pending = await core.proposeUpdate(owner, {
      operation: "update",
      itemId: current.id,
      value: "客户端建议",
      idempotencyKey: "stale",
      baseRevision: 1,
    });
    await core.updateItem(owner, current.id, {
      value: "最新已核对值",
      baseRevision: 1,
    });
    await expect(
      core.updateItem(owner, current.id, { value: "旧值", baseRevision: 1 }),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    await expect(
      core.reviewProposal(owner, pending.id, true),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    for (const input of [
      { subject: "未来角色", validFrom: "2099-10-19" },
      { subject: "过期角色", validUntil: "2000-01-01" },
      { subject: "已完成", status: "done" as const },
    ])
      await core.createItem(owner, { ...itemInput, ...input });
    const pack = await core.getContext(owner, {
      task: "角色与任务",
      budget: 2000,
    });
    expect(pack.content).not.toContain("未来角色");
    expect(pack.content).not.toContain("过期角色");
    expect(pack.content).not.toContain("已完成");
    expect(pack.items.some((row) => row.value === "最新已核对值")).toBe(true);
  });

  it("deletes source-derived items, pending proposals, jobs and history, and blocks resurrection", async () => {
    const imported = await core.importSource(owner, {
      title: "删除演示",
      content: "只能出现于删除前的内容",
      scope: "personal",
    });
    const record = await core.createItem(owner, {
      ...itemInput,
      subject: "删除演示",
      value: imported.source.content,
      sourceIds: [imported.source.id],
      evidenceQuote: imported.source.content,
    });
    await core.proposeUpdate(owner, {
      operation: "create",
      kind: "fact",
      subject: "待删提议",
      value: imported.source.content,
      scope: "personal",
      sourceIds: [imported.source.id],
      idempotencyKey: "delete-proposal",
    });
    const oldBundle = await core.exportBundle(owner);
    await core.deleteSource(owner, imported.source.id);
    const clean = await core.exportBundle(owner);
    expect(JSON.stringify(clean)).not.toContain(imported.source.content);
    expect(clean.tombstones.some((row) => row.entityId === record.id)).toBe(
      true,
    );
    const restored = await core.restoreBundle(owner, oldBundle);
    expect(restored.skipped).toBeGreaterThan(0);
    expect(
      (await core.dashboard(owner)).sources.some(
        (row) => row.id === imported.source.id,
      ),
    ).toBe(false);
    expect(
      (await core.listItems(owner)).some((row) => row.id === record.id),
    ).toBe(false);
  });

  it("exports/restores owner-isolated complete context and preserves newer local state", async () => {
    const bundle = await core.exportBundle(owner);
    const result = await core.restoreBundle(other, bundle);
    expect(result.items).toBeGreaterThan(0);
    const restored = await core.exportBundle(other);
    expect(restored.items.every((row) => row.ownerId === other.ownerId)).toBe(
      true,
    );
    expect(restored.sources.every((row) => row.ownerId === other.ownerId)).toBe(
      true,
    );
    expect(restored.proposals.length).toBe(bundle.proposals.length);
    expect(restored.revisions.length).toBe(bundle.revisions.length);
    expect(
      restored.revisions.every(
        (row) =>
          (row.snapshot as { ownerId: string }).ownerId === other.ownerId,
      ),
    ).toBe(true);
    const before = restored.items.length;
    await core.restoreBundle(other, bundle);
    expect((await core.listItems(other)).length).toBe(before);
    const mapped = (await core.listItems(other)).find(
      (row) => row.subject === "修订",
    )!;
    await core.deleteItem(other, mapped.id);
    await core.restoreBundle(other, bundle);
    expect(
      (await core.listItems(other)).some((row) => row.subject === "修订"),
    ).toBe(false);
    const local = (await core.listItems(owner))[0];
    await core.updateItem(owner, local.id, { value: "后来的本地修改" });
    const merge = await core.restoreBundle(owner, bundle);
    expect(merge.conflicts).toBeGreaterThan(0);
    expect(merge.reviewConflicts).toBeGreaterThan(0);
    const conflicts = (await core.dashboard(owner)).proposals.filter((row) =>
      row.reason?.startsWith("迁移包中的版本"),
    );
    expect(
      conflicts.some(
        (row) => row.itemId === local.id && row.status === "pending",
      ),
    ).toBe(true);
    await core.restoreBundle(owner, bundle);
    expect(
      (await core.dashboard(owner)).proposals.filter((row) =>
        row.reason?.startsWith("迁移包中的版本"),
      ),
    ).toHaveLength(conflicts.length);
    expect(
      (await core.listItems(owner)).find((row) => row.id === local.id)?.value,
    ).toBe("后来的本地修改");
  });
  it("keeps context budgets bounded and removes accepted proposal payloads with a deleted item", async () => {
    const pack = await core.getContext(owner, {
      task: "长任务".repeat(300),
      budget: 100,
    });
    expect(pack.approximateTokens).toBeLessThanOrEqual(100);
    const uniqueValue = "只在此条目存储的可删除演示内容";
    const pending = await core.proposeUpdate(owner, {
      operation: "create",
      kind: "fact",
      subject: "一次性记录",
      value: uniqueValue,
      scope: "personal",
      idempotencyKey: "item-delete-payload",
    });
    const applied = await core.reviewProposal(owner, pending.id, true);
    await core.deleteItem(owner, applied.item!.id);
    expect(JSON.stringify(await core.exportBundle(owner))).not.toContain(
      uniqueValue,
    );
  });

  it("enforces the configured monthly import quota without charging duplicate requests", async () => {
    const quotaOwner: Actor = { ...owner, ownerId: "owner-quota" };
    await db.query(
      "INSERT INTO users(id,email,password_hash,name) VALUES ($1,$2,'test','Quota Demo')",
      [quotaOwner.ownerId, "quota@example.test"],
    );
    vi.stubEnv("CONTEXT_MONTHLY_IMPORT_LIMIT", "1");
    try {
      const input = {
        title: "额度演示",
        content: "一个演示材料",
        scope: "personal",
      };
      await core.importSource(quotaOwner, input);
      expect((await core.importSource(quotaOwner, input)).duplicate).toBe(true);
      await expect(
        core.importSource(quotaOwner, { ...input, content: "另一份演示材料" }),
      ).rejects.toMatchObject({ status: 429, code: "quota_exceeded" });
      expect((await core.dashboard(quotaOwner)).usage).toEqual({
        used: 1,
        limit: 1,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
