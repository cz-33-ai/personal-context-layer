import { randomUUID, createHash } from "node:crypto";
import {
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  vi,
} from "vitest";
import { createTestDatabase, type Database } from "../src/server/database";
import { register, createSession, ensureAuthSchema } from "../src/server/auth";
import {
  approveAuthorization,
  ensureOAuthSchema,
  getAuthorizationRequest,
  getBearerActor,
  listGrants,
  registerClient,
  revokeGrant,
  routeOAuth,
  type McpContract,
} from "../src/server/oauth";
import { handleMcp } from "../src/server/mcp";
import { callLayerTool } from "../src/server/context-layer-mcp";
import { InputWaitService } from "../src/server/context-layer/input-wait";
import { TextUnderstandingService } from "../src/server/context-layer/text";
import { ContextService } from "../src/server/context-layer/context";
import type { ReviewFutureCandidate } from "../src/shared/future-review";
import { MemoryService } from "../src/server/context-layer/memory";
import { MaintenanceService } from "../src/server/context-layer/maintenance";
import type { Actor } from "../src/shared/types";
import type { MemoryRef } from "../src/shared/context-layer";
// Synthetic accounts, real PKCE/code/token paths, explicit native default fixture.
// No activation API, model/provider or external client authorization.
let db: Database;
const origin = "http://localhost:3456",
  confidence = { band: "high" as const, reasons: ["Synthetic fixture"] };
const resource = (contract: McpContract) =>
  origin + "/mcp" + (contract === "pcl-v2" ? "/v2" : "");
beforeAll(async () => {
  db = await createTestDatabase();
  await ensureAuthSchema(db);
  await ensureOAuthSchema(db);
});
afterAll(async () => {
  await db.close?.();
});
beforeEach(async () => {
  vi.stubEnv("APP_URL", origin);
  await db.query("TRUNCATE users,oauth_clients,auth_rate_limits CASCADE");
});
afterEach(() => vi.unstubAllEnvs());
async function account() {
  const user = await register(
    db,
    `${randomUUID()}@example.test`,
    "SyntheticPassword42!",
    "Synthetic",
  );
  const session = await createSession(db, user.id);
  return {
    actor: {
      ownerId: user.id,
      scopes: ["all"],
      operations: ["read", "propose", "manage"],
    } as Actor,
    session,
  };
}
type Account = Awaited<ReturnType<typeof account>>;
const browser = (a: Account, path: string, method = "GET") =>
  new Request(origin + path, {
    method,
    headers: { Cookie: `pca_session=${a.session}`, Origin: origin },
  });
async function flow(
  a: Account,
  contract: McpContract = "pcl-v2",
  scopes = ["work"],
  operations = ["read", "propose"],
) {
  const client = await registerClient(db, {
    client_name: "Synthetic Agent",
    redirect_uris: ["https://synthetic-client.example/callback"],
  });
  const clientId = String(client.client_id),
    verifier = "a".repeat(64);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: "https://synthetic-client.example/callback",
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: resource(contract),
    scope: [
      ...operations.map((o) => `context:${o}`),
      ...scopes.map((s) => `content:${encodeURIComponent(s)}`),
    ].join(" "),
  });
  const pending = await getAuthorizationRequest(
    db,
    browser(a, "/api/oauth/request?" + params),
  );
  const redirect = await approveAuthorization(
    db,
    a.actor,
    browser(a, "/api/oauth/approve", "POST"),
    { requestId: pending.requestId, scopes, operations, approved: true },
  );
  const code = new URL(redirect).searchParams.get("code")!;
  return { a, contract, clientId, verifier, code, pending };
}
type Flow = Awaited<ReturnType<typeof flow>>;
async function tokenRequest(f: Flow, fields: Record<string, string>) {
  const request = new Request(origin + "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: f.clientId,
      resource: resource(f.contract),
      ...fields,
    }),
  });
  const response = (await routeOAuth(request, "/oauth/token", db))!;
  return { response, body: await response.json() };
}
async function token(f: Flow) {
  const r = await tokenRequest(f, {
    grant_type: "authorization_code",
    code: f.code,
    redirect_uri: "https://synthetic-client.example/callback",
    code_verifier: f.verifier,
  });
  expect(r.response.status).toBe(200);
  return r.body as { access_token: string; refresh_token: string };
}
function bearer(access: string, contract: McpContract = "pcl-v2") {
  return new Request(resource(contract), {
    headers: { Authorization: `Bearer ${access}` },
  });
}
async function rpc(
  access: string,
  name: string,
  args?: unknown,
  contract: McpContract = "pcl-v2",
  headers: Record<string, string> = {},
) {
  const response = await handleMcp(
    new Request(resource(contract), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: name === "tools/list" ? "tools/list" : "tools/call",
        params: name === "tools/list" ? {} : { name, arguments: args },
      }),
    }),
    db,
    contract,
  );
  return { response, body: await response.json() };
}
async function tool(access: string, name: string, args: unknown) {
  const r = await rpc(access, name, args);
  expect(r.response.status).toBe(200);
  expect(r.body.result.isError, JSON.stringify(r.body.result)).toBe(false);
  return r.body.result.structuredContent;
}
async function native(a: Account) {
  await db.query(
    "UPDATE pcl_owner_routes SET backend='pcl' WHERE owner_id=$1",
    [a.actor.ownerId],
  );
  return new MemoryService(db);
}
const ref = (r: { entityId: string; revision: number }): MemoryRef => ({
  objectId: r.entityId,
  revision: r.revision,
});
async function event(a: Account, text: string) {
  const memory = new MemoryService(db),
    at = new Date().toISOString();
  const cap = await memory.ingestCapture(a.actor, {
    scope: "work",
    streamId: randomUUID(),
    sequence: 0,
    text,
    occurredAt: at,
    speaker: "user",
    idempotencyKey: randomUUID(),
  });
  const e = await memory.commitMemory(a.actor, {
    scope: "work",
    payload: {
      kind: "event",
      title: "合成讨论",
      text,
      occurredAt: at,
      attribution: "user",
    },
    sourceRefs: [
      { captureId: cap.entityId, revision: cap.revision, quote: text },
    ],
    derivedFrom: [],
    idempotencyKey: randomUUID(),
  });
  return { cap, ref: ref(e) };
}
async function constraint(a: Account, text: string, subject = "合成项目") {
  const e = await event(a, text);
  const r = await new MemoryService(db).commitMemory(a.actor, {
    scope: "work",
    payload: {
      kind: "assertion",
      facet: "constraint",
      subject,
      value: text,
      validFrom: null,
      validUntil: null,
      epistemicKind: "reported",
      confidence,
    },
    sourceRefs: [],
    derivedFrom: [e.ref],
    idempotencyKey: randomUUID(),
  });
  return { ...e, object: ref(r) };
}

describe("explicit pcl-v2 OAuth and MCP contract", () => {
  it("MCP preserves exact explicit task requirements; field checks never grant consent or unilateral authority", async () => {
    const a = await account(),
      e = await event(a, "【合成】外部事项，现实轮次仍待核对");
    const memory = await native(a),
      access = await token(await flow(a));
    const item = await memory.commitMemory(a.actor, {
      scope: "work",
      payload: {
        kind: "future_item",
        subject: "合成明确任务",
        value: "合成待核对条件",
        status: "open",
        dueAt: null,
        terms: {
          project: null,
          responsible: { entity: null, attribution: "unresolved" },
          recipient: null,
          deliverable: "合成原型",
          completionCriterion: "按合成表核对",
          completionEvidence: "verified_receipt",
          occurrence: randomUUID(),
          occurrenceStatus: "unresolved",
          strength: "expectation",
          changeAuthority: "agreement_required",
          time: null,
        },
        epistemicKind: "reported",
        confidence,
      },
      sourceRefs: [],
      derivedFrom: [e.ref],
      idempotencyKey: randomUUID(),
    });
    const target = ref(item),
      requiredFuture = [
        {
          target,
          fields: [
            "occurrence",
            "self_change",
            "change_authority",
            "completion_evidence",
          ],
        },
      ];
    const prepared = await tool(access.access_token, "prepare_task_context", {
      scope: "work",
      task: "合成任务条件检查",
      budget: 40000,
      requiredFuture,
    });
    expect(prepared.context.taskAssessment).toMatchObject({
      status: "blocked",
      permission: "none",
      checks: [
        {
          target,
          missing: [
            { field: "occurrence", reason: "field_unresolved" },
            { field: "self_change", reason: "self_authority_unavailable" },
          ],
        },
      ],
    });
    const receipt = {
      contextId: prepared.context.contextId,
      freshnessToken: prepared.context.freshnessToken,
    };
    const validated = await tool(
      access.access_token,
      "validate_task_context",
      receipt,
    );
    expect(validated.status).toBe("current");
    expect(validated.taskAssessment.status).toBe("blocked");
    const continued = await tool(access.access_token, "continue_task_context", {
      ...receipt,
      budget: 40000,
    });
    expect(continued.context.taskAssessment.checks[0].fields).toEqual(
      requiredFuture[0].fields,
    );
    const narrowed = await tool(access.access_token, "continue_task_context", {
      ...receipt,
      requiredFuture: [{ target, fields: ["completion_criterion"] }],
    });
    expect(narrowed.context.taskAssessment).toMatchObject({
      status: "meets_declared_requirements",
      permission: "none",
    });
    const invalid = await rpc(access.access_token, "prepare_task_context", {
      scope: "work",
      task: "合成",
      requiredFuture: [{ target, fields: ["consent"] }],
    });
    expect(invalid.body.error?.code).toBe(-32602);
  });

  it("discovers the distinct resource and rejects old tokens in both directions", async () => {
    const a = await account(),
      old = await flow(a, "legacy"),
      fresh = await flow(a),
      ot = await token(old),
      nt = await token(fresh);
    expect(fresh.pending).toMatchObject({
      dataContract: "pcl-v2",
      resource: resource("pcl-v2"),
    });
    expect(old.pending.dataContract).toBe("legacy");
    expect(await getBearerActor(db, bearer(ot.access_token), "pcl-v2")).toBe(
      null,
    );
    expect(await getBearerActor(db, bearer(nt.access_token, "legacy"))).toBe(
      null,
    );
    expect((await rpc(ot.access_token, "tools/list")).response.status).toBe(
      401,
    );
    expect(
      (await rpc(nt.access_token, "tools/list", undefined, "legacy")).response
        .status,
    ).toBe(401);
    const unauth = await handleMcp(
      new Request(resource("pcl-v2"), { method: "POST" }),
      db,
      "pcl-v2",
    );
    expect(unauth.headers.get("www-authenticate")).toContain(
      "oauth-protected-resource/mcp/v2",
    );
    expect(unauth.headers.get("www-authenticate")).toContain(
      'scope="context:read"',
    );
    const metadata = (await routeOAuth(
      new Request(origin + "/.well-known/oauth-protected-resource/mcp/v2"),
      "/.well-known/oauth-protected-resource/mcp/v2",
      db,
    ))!;
    expect(await metadata.json()).toMatchObject({
      resource: resource("pcl-v2"),
    });
    expect(
      (await listGrants(db, a.actor)).map((g) => g.dataContract).sort(),
    ).toEqual(["legacy", "pcl-v2"]);
  });
  it("keeps code and refresh exchanges bound to their approved resource", async () => {
    const a = await account(),
      f = await flow(a);
    const wrong = await tokenRequest(f, {
      grant_type: "authorization_code",
      code: f.code,
      redirect_uri: "https://synthetic-client.example/callback",
      code_verifier: f.verifier,
      resource: resource("legacy"),
    });
    expect(wrong.response.status).toBe(400);
    const t = await token(f);
    expect(
      (
        await tokenRequest(f, {
          grant_type: "refresh_token",
          refresh_token: t.refresh_token,
          resource: resource("legacy"),
        })
      ).response.status,
    ).toBe(400);
    const refreshed = await tokenRequest(f, {
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
    });
    expect(refreshed.response.status).toBe(200);
    expect(await getBearerActor(db, bearer(t.access_token), "pcl-v2")).toBe(
      null,
    );
    expect(
      await getBearerActor(db, bearer(refreshed.body.access_token), "pcl-v2"),
    ).not.toBe(null);
    expect(
      (
        await tokenRequest(f, {
          grant_type: "refresh_token",
          refresh_token: t.refresh_token,
        })
      ).response.status,
    ).toBe(400);
    expect(
      await getBearerActor(db, bearer(refreshed.body.access_token), "pcl-v2"),
    ).toBe(null);
  });
  it("wrong-resource replay cannot revoke the current grant", async () => {
    const f = await flow(await account(), "legacy"),
      t = await token(f);
    const fresh = await tokenRequest(f, {
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
    });
    expect(fresh.response.status).toBe(200);
    expect(
      (
        await tokenRequest(f, {
          grant_type: "refresh_token",
          refresh_token: t.refresh_token,
          resource: resource("pcl-v2"),
        })
      ).response.status,
    ).toBe(400);
    expect(
      await getBearerActor(db, bearer(fresh.body.access_token, "legacy")),
    ).not.toBe(null);
  });
  it("lists only new tools and refuses legacy business access before cutover", async () => {
    const f = await flow(await account()),
      t = await token(f),
      listed = await rpc(t.access_token, "tools/list");
    expect(
      listed.body.result.tools.map((x: { name: string }) => x.name),
    ).toEqual([
      "prepare_task_context",
      "validate_task_context",
      "continue_task_context",
      "get_memory",
      "resolve_source",
      "submit_artifact",
    ]);
    const denied = await rpc(t.access_token, "prepare_task_context", {
      task: "合成",
      scope: "work",
    });
    expect(denied.body.result).toMatchObject({
      isError: true,
      structuredContent: { code: "pcl_route_not_enabled" },
    });
    expect(
      (await rpc(t.access_token, "get_task_context", { task: "合成" })).body
        .error.code,
    ).toBe(-32602);
  });
  it("does not let an approved Agent confirm a candidate and continues owner-reviewed constraints through the second grant", async () => {
    const a = await account(),
      first = await token(await flow(a)),
      second = await token(await flow(a)),
      memory = await native(a);
    const value = "【合成核对】合成人物甲计划2026-10-16交付原型。";
    const c = await memory.ingestCapture(a.actor, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text: value,
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    const batch = await new TextUnderstandingService(db).apply(a.actor, {
      captureId: c.entityId,
      baseRevision: 1,
      writeEpoch: 1,
      model: "synthetic-review-mcp",
      understanding: {
        events: [
          {
            title: "合成核对讨论",
            summary: value,
            evidence: [{ quote: value }],
            observations: [
              {
                kind: "open_loop",
                subject: "合成原型",
                value,
                evidence: { quote: value },
                future: {
                  intent: "arrangement",
                  evidence: { quote: value },
                  project: null,
                  responsible: {
                    text: "合成人物甲",
                    evidence: { quote: value },
                  },
                  recipient: null,
                  deliverable: { text: "原型", evidence: { quote: value } },
                  completionCriterion: null,
                  deadline: { text: "2026-10-16", evidence: { quote: value } },
                  strength: { kind: "plan", evidence: { quote: value } },
                },
              },
            ],
          },
        ],
      },
    });
    const records = await Promise.all(
        batch.memories.map((r) => memory.getMemory(a.actor, r.objectId)),
      ),
      f = records.find((r) => r.payload.kind === "future_item")!,
      target = { objectId: f.id, revision: f.revision };
    const old = await tool(first.access_token, "prepare_task_context", {
      scope: "work",
      task: "继续合成原型",
      budget: 8000,
    });
    expect(old.status).toBe("prepared");
    const oldRef = {
      contextId: old.context.contextId,
      freshnessToken: old.context.freshnessToken,
    };
    const ownerContext = await new ContextService(db).prepare(a.actor, {
      scope: "work",
      task: "核对合成原型",
      budget: 8000,
    });
    if (ownerContext.status !== "prepared") throw Error();
    const view = await memory.inspectFutureCandidate(a.actor, {
      scope: "work",
      target,
    });
    const request: ReviewFutureCandidate = {
      assessment: "clarify_interpretation",
      scope: "work",
      writeEpoch: 1,
      target,
      reviewToken: view.token,
      context: {
        contextId: ownerContext.context.contextId,
        freshnessToken: ownerContext.context.freshnessToken,
      },
      responsibility: "self",
      occurrence: "this_item",
      strength: "plan",
      changeAuthority: "self",
      completionCriterion: "走通合成原型",
      completionEvidence: "user_report",
      deadline: { expression: "2026-10-19", timezone: "+08:00" },
      statement: "合成本人核对：本人的这轮计划，原理解日期不对。",
      idempotencyKey: randomUUID(),
    };
    const client = await getBearerActor(
      db,
      bearer(first.access_token),
      "pcl-v2",
    );
    await expect(
      memory.reviewFutureCandidate(client!, request),
    ).rejects.toMatchObject({ status: 403 });
    const reviewed = await memory.reviewFutureCandidate(a.actor, request);
    expect(
      await tool(first.access_token, "validate_task_context", oldRef),
    ).toEqual({ status: "stale" });
    const next = await tool(
      second.access_token,
      "continue_task_context",
      oldRef,
    );
    expect(next.status).toBe("prepared");
    expect(next.context.selectedRefs).toContainEqual(reviewed.result);
    expect(next.context.selectedRefs).not.toContainEqual(target);
    expect(next.context.content).toContain("2026-10-19");
    const ownedRead = await new ContextService(db).prepare(a.actor, {
      scope: "work",
      task: "调整合成日期",
      budget: 8000,
    });
    if (ownedRead.status !== "prepared") throw Error();
    const changed = await memory.changeFutureDate(a.actor, {
      scope: "work",
      writeEpoch: 1,
      target: reviewed.result,
      context: {
        contextId: ownedRead.context.contextId,
        freshnessToken: ownedRead.context.freshnessToken,
      },
      mode: "real_change",
      deadline: { expression: "2026-10-26", timezone: "+08:00" },
      statement: "【合成MCP】本人调整同一轮计划日期。",
      idempotencyKey: randomUUID(),
    });
    const nextRef = {
      contextId: next.context.contextId,
      freshnessToken: next.context.freshnessToken,
    };
    expect(
      await tool(second.access_token, "validate_task_context", nextRef),
    ).toEqual({ status: "stale" });
    const updated = await tool(
      first.access_token,
      "continue_task_context",
      nextRef,
    );
    expect(updated.status).toBe("prepared");
    expect(updated.context.selectedRefs).toContainEqual(changed.result);
    expect(updated.context.selectedRefs).not.toContainEqual(reviewed.result);
    expect(updated.context.content).toContain("2026-10-26");
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("retires an exact occurrence binding and lets another approved Agent read its corrected version", async () => {
    const a = await account(),
      first = await token(await flow(a)),
      second = await token(await flow(a)),
      memory = await native(a);
    const text = "【合成】小林说准备，另一位小林说校对。";
    const capture = await memory.ingestCapture(a.actor, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text,
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    const event = await memory.commitMemory(a.actor, {
      scope: "work",
      payload: {
        kind: "event",
        title: "合成重复提及",
        text,
        attribution: "unknown",
        occurredAt: null,
      },
      sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
      derivedFrom: [],
      idempotencyKey: randomUUID(),
    });
    const members = [];
    for (let i = 0; i < 2; i++) {
      const r = await memory.commitMemory(a.actor, {
        scope: "work",
        payload: {
          kind: "entity",
          entityType: "person",
          label: "小林",
          epistemicKind: "inferred",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: [{ objectId: event.entityId, revision: 1 }],
        idempotencyKey: randomUUID(),
      });
      members.push({
        type: "member_ref" as const,
        objectId: r.entityId,
        revision: r.revision,
      });
    }
    const own = async () => {
      const p = await new ContextService(db).prepare(a.actor, {
        scope: "work",
        task: "合成精确提及",
        budget: 8000,
      });
      if (p.status !== "prepared") throw Error();
      return {
        contextId: p.context.contextId,
        freshnessToken: p.context.freshnessToken,
      };
    };
    const located = {
      captureId: capture.entityId,
      revision: 1,
      quote: "小林",
      textRange: {
        unit: "utf16" as const,
        start: text.lastIndexOf("小林"),
        end: text.lastIndexOf("小林") + 2,
      },
    };
    const bound = await memory.recordMentionBinding(a.actor, {
      action: "bind",
      scope: "work",
      writeEpoch: 1,
      context: await own(),
      mention: located,
      entityType: "person",
      target: members[0],
      statement: "【合成】本人登记第二处指代。",
      idempotencyKey: randomUUID(),
    });
    const read = await tool(first.access_token, "prepare_task_context", {
      scope: "work",
      task: "合成精确提及",
      budget: 8000,
    });
    const old = {
      contextId: read.context.contextId,
      freshnessToken: read.context.freshnessToken,
    };
    const changed = await memory.recordMentionBinding(a.actor, {
      action: "correct",
      scope: "work",
      writeEpoch: 1,
      context: await own(),
      binding: bound.result,
      target: members[1],
      statement: "【合成】本人纠正第二处指代。",
      idempotencyKey: randomUUID(),
    });
    expect(
      await tool(first.access_token, "validate_task_context", old),
    ).toEqual({ status: "stale" });
    const next = await tool(second.access_token, "continue_task_context", old);
    expect(next.status).toBe("prepared");
    expect(next.context.selectedRefs).toContainEqual(changed.result);
    expect(next.context.selectedRefs).not.toContainEqual(bound.result);
    const data = next.context.content
      .split("\n")
      .filter((line: string) => line.startsWith("{"))
      .map((line: string) => JSON.parse(line));
    expect(
      data.find((x: { kind: string }) => x.kind === "mention_binding"),
    ).toMatchObject({
      mention: located,
      target: members[1],
      status: "active",
      usePolicy: "exact_mention_only",
    });
    for (const m of members)
      expect((await memory.getMemory(a.actor, m.objectId)).revision).toBe(1);
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("makes scoped identity contradictions stale across two approved Agents without merging member facts", async () => {
    const a = await account(),
      first = await token(await flow(a)),
      second = await token(await flow(a)),
      memory = await native(a);
    const members: MemoryRef[] = [];
    for (let i = 0; i < 2; i++) {
      const text = `【合成身份来源${i}】小林是此来源内的人物。`;
      const capture = await memory.ingestCapture(a.actor, {
        scope: "work",
        streamId: randomUUID(),
        sequence: 0,
        text,
        speaker: "unknown",
        occurredAt: null,
        idempotencyKey: randomUUID(),
      });
      const event = await memory.commitMemory(a.actor, {
        scope: "work",
        payload: {
          kind: "event",
          title: "合成身份表达",
          text,
          occurredAt: null,
          attribution: "unknown",
        },
        sourceRefs: [{ captureId: capture.entityId, revision: 1, quote: text }],
        derivedFrom: [],
        idempotencyKey: randomUUID(),
      });
      const person = await memory.commitMemory(a.actor, {
        scope: "work",
        payload: {
          kind: "entity",
          entityType: "person",
          label: "小林",
          identityStatus: "source_local",
          mention: { captureId: capture.entityId, revision: 1, quote: "小林" },
          epistemicKind: "reported",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: [{ objectId: event.entityId, revision: 1 }],
        idempotencyKey: randomUUID(),
      });
      members.push({ objectId: person.entityId, revision: 1 });
    }
    const old = await tool(first.access_token, "prepare_task_context", {
      scope: "work",
      task: "核对合成人物",
      budget: 8000,
    });
    expect(old.context.identity).toBeUndefined();
    const owned = await new ContextService(db).prepare(a.actor, {
      scope: "work",
      task: "核对合成人物",
      budget: 8000,
    });
    if (owned.status !== "prepared") throw Error();
    const request = {
      action: "relate" as const,
      scope: "work",
      writeEpoch: 1,
      context: {
        contextId: owned.context.contextId,
        freshnessToken: owned.context.freshnessToken,
      },
      members: members as [MemoryRef, MemoryRef],
      relation: "same_as" as const,
      statement: "【合成MCP】本人报告此范围内为同一人，不确认其他事实。",
      idempotencyKey: randomUUID(),
    };
    const client = await getBearerActor(
      db,
      bearer(first.access_token),
      "pcl-v2",
    );
    await expect(
      memory.recordIdentityDecision(client!, request),
    ).rejects.toMatchObject({ status: 403 });
    await memory.recordIdentityDecision(a.actor, request);
    const oldRef = {
      contextId: old.context.contextId,
      freshnessToken: old.context.freshnessToken,
    };
    expect(
      await tool(first.access_token, "validate_task_context", oldRef),
    ).toEqual({ status: "stale" });
    const joined = await tool(
      second.access_token,
      "continue_task_context",
      oldRef,
    );
    expect(joined.context.identity.groups).toHaveLength(1);
    const latest = await new ContextService(db).prepare(a.actor, {
      scope: "work",
      task: "登记不同身份反证",
      budget: 8000,
    });
    if (latest.status !== "prepared") throw Error();
    await memory.recordIdentityDecision(a.actor, {
      ...request,
      relation: "different_from",
      context: {
        contextId: latest.context.contextId,
        freshnessToken: latest.context.freshnessToken,
      },
      statement: "【合成MCP】本人新增不同身份约束，先停止整个冲突组件。",
      idempotencyKey: randomUUID(),
    });
    const joinedRef = {
      contextId: joined.context.contextId,
      freshnessToken: joined.context.freshnessToken,
    };
    expect(
      await tool(second.access_token, "validate_task_context", joinedRef),
    ).toEqual({ status: "stale" });
    const separated = await tool(
      first.access_token,
      "continue_task_context",
      joinedRef,
    );
    expect(separated.context.identity.groups).toEqual([]);
    expect(separated.context.identity.conflicts).toHaveLength(1);
    for (const member of members) {
      expect(separated.context.selectedRefs).toContainEqual(member);
      expect((await memory.getMemory(a.actor, member.objectId)).revision).toBe(
        1,
      );
    }
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("gates two approved versioned Agents on fixed text versions and explicit replacement waits", async () => {
    const a = await account(),
      first = await token(await flow(a)),
      second = await token(await flow(a)),
      memory = await native(a),
      value = "【合成】人物甲于2026-10-16交付，不能公开客户名称。";
    const c = await memory.ingestCapture(a.actor, {
      scope: "work",
      streamId: randomUUID(),
      sequence: 0,
      text: value,
      speaker: "unknown",
      occurredAt: null,
      idempotencyKey: randomUUID(),
    });
    const waits = new InputWaitService(db),
      wait = await waits.createText(a.actor, {
        scope: "work",
        inputs: [{ captureId: c.entityId, revision: 1 }],
      });
    const task = {
      task: "继续合成原型",
      scope: "work",
      budget: 8000,
      requiredInputs: wait.reference,
    };
    expect(
      await tool(first.access_token, "prepare_task_context", task),
    ).toMatchObject({ status: "processing" });
    const apply = async (revision: number, text: string) =>
      new TextUnderstandingService(db).apply(a.actor, {
        captureId: c.entityId,
        baseRevision: revision,
        writeEpoch: 1,
        model: "synthetic-fixed-text",
        understanding: {
          events: [
            {
              title: "合成讨论",
              summary: text,
              evidence: [{ quote: text }],
              observations: [
                {
                  kind: "constraint",
                  subject: "合成原型",
                  value: text,
                  evidence: { quote: text },
                  future: null,
                },
              ],
            },
          ],
        },
      });
    await apply(1, value);
    const old = await tool(first.access_token, "prepare_task_context", task);
    expect(old.status).toBe("prepared");
    const ref = {
      contextId: old.context.contextId,
      freshnessToken: old.context.freshnessToken,
    };
    const current = await memory.getCapture(a.actor, c.entityId),
      corrected = value
        .replace("人物甲", "人物乙")
        .replace("2026-10-16", "2026-10-19");
    await memory.ingestCapture(a.actor, {
      ...current.data,
      captureId: c.entityId,
      baseRevision: 1,
      text: corrected,
      idempotencyKey: randomUUID(),
    });
    expect(
      await tool(second.access_token, "validate_task_context", ref),
    ).toEqual({ status: "stale" });
    expect(
      await tool(second.access_token, "continue_task_context", ref),
    ).toMatchObject({ status: "superseded" });
    await apply(2, corrected);
    expect(
      await tool(second.access_token, "continue_task_context", ref),
    ).toMatchObject({ status: "superseded" });
    const next = await waits.createText(a.actor, {
      scope: "work",
      inputs: [{ captureId: c.entityId, revision: 2 }],
    });
    const fresh = await tool(second.access_token, "continue_task_context", {
      ...ref,
      requiredInputs: next.reference,
    });
    expect(fresh.status).toBe("prepared");
    expect(fresh.context.content).toContain("人物乙");
    expect(fresh.context.content).not.toContain("人物甲");
    expect(fresh.context.inputBoundary.processorVersion).toBe(
      "text-candidates-1",
    );
    expect(
      (await db.query("SELECT * FROM pcl_text_invocations")).rows,
    ).toHaveLength(0);
  });
  it("corrects stale context, lets a second approved Agent continue and records a draft", async () => {
    const a = await account(),
      f = await flow(a),
      g = await flow(a),
      first = await token(f),
      second = await token(g),
      memory = await native(a);
    const oldText = "合成协作要求：甲负责十六日交付。",
      newText = "合成协作要求：乙负责十九日交付。";
    const old = await constraint(a, oldText),
      source = await event(a, "我计划准备原型，验收标准是能打开流程。");
    const person = ref(
      await memory.commitMemory(a.actor, {
        scope: "work",
        payload: {
          kind: "entity",
          entityType: "person",
          label: "合成本人",
          epistemicKind: "reported",
          confidence,
        },
        sourceRefs: [],
        derivedFrom: [source.ref],
        idempotencyKey: randomUUID(),
      }),
    );
    const target = ref(
      await memory.commitMemory(a.actor, {
        scope: "work",
        payload: {
          kind: "future_item",
          subject: "合成原型",
          value: "准备原型",
          dueAt: null,
          status: "open",
          epistemicKind: "reported",
          confidence,
          terms: {
            project: null,
            responsible: {
              entity: { ...person, type: "member_ref" },
              attribution: "self",
            },
            recipient: null,
            deliverable: "原型",
            completionCriterion: "能打开流程",
            occurrence: "round-1",
            strength: "plan",
            changeAuthority: "self",
            time: null,
          },
        },
        sourceRefs: [],
        derivedFrom: [source.ref, person],
        idempotencyKey: randomUUID(),
      }),
    );
    const prepared = await tool(first.access_token, "prepare_task_context", {
      task: "继续准备合成原型",
      scope: "work",
      budget: 8000,
    });
    expect(prepared.status).toBe("prepared");
    const oldRef = {
      contextId: prepared.context.contextId,
      freshnessToken: prepared.context.freshnessToken,
    };
    const cap = await memory.getCapture(a.actor, old.cap.entityId);
    await memory.ingestCapture(a.actor, {
      ...cap.data,
      captureId: cap.id,
      baseRevision: cap.revision,
      text: newText,
      idempotencyKey: randomUUID(),
    });
    await constraint(a, newText);
    expect(
      await tool(first.access_token, "validate_task_context", oldRef),
    ).toEqual({ status: "stale" });
    const current = await tool(
      second.access_token,
      "continue_task_context",
      oldRef,
    );
    expect(current.status).toBe("prepared");
    expect(JSON.stringify(current.context)).toContain(newText);
    expect(JSON.stringify(current.context)).not.toContain(oldText);
    const nextRef = {
      contextId: current.context.contextId,
      freshnessToken: current.context.freshnessToken,
    };
    const stale = await rpc(first.access_token, "submit_artifact", {
      scope: "work",
      context: oldRef,
      target,
      operationId: "stale",
      kind: "generated_artifact",
      artifact: { title: "合成草稿", text: "旧草稿" },
      idempotencyKey: "stale",
    });
    expect(stale.body.result.isError).toBe(true);
    const draft = await tool(second.access_token, "submit_artifact", {
      scope: "work",
      context: nextRef,
      target,
      operationId: "fresh",
      kind: "generated_artifact",
      artifact: { title: "合成草稿", text: newText },
      idempotencyKey: "fresh",
    });
    expect(draft.status).toBe("recorded");
    expect(
      (await memory.getMemory(a.actor, target.objectId)).payload,
    ).toMatchObject({ status: "open" });
    expect(
      (await memory.getMemory(a.actor, old.object.objectId)).dependenciesValid,
    ).toBe(false);
  });
  it("current grant narrowing and contract removal defeat an already obtained Actor", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f);
    await native(a);
    const c = await constraint(a, "合成约束");
    const actor = (await getBearerActor(db, bearer(t.access_token), "pcl-v2"))!;
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"personal\"]'::jsonb WHERE id=$1",
      [actor.grantId],
    );
    await expect(
      callLayerTool(db, actor, "get_memory", { objectId: c.object.objectId }),
    ).rejects.toMatchObject({ code: "scope_denied" });
    await db.query(
      "UPDATE oauth_grants SET scopes='[\"work\"]'::jsonb WHERE id=$1",
      [actor.grantId],
    );
    await db.query(
      "DELETE FROM pcl_oauth_contracts WHERE owner_id=$1 AND grant_id=$2",
      [a.actor.ownerId, actor.grantId],
    );
    await expect(
      callLayerTool(db, actor, "get_memory", { objectId: c.object.objectId }),
    ).rejects.toMatchObject({ code: "operation_denied" });
    expect((await rpc(t.access_token, "tools/list")).response.status).toBe(401);
  });
  it("revocation blocks bearer and core snapshots immediately", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f);
    await native(a);
    const c = await constraint(a, "合成约束");
    const actor = (await getBearerActor(db, bearer(t.access_token), "pcl-v2"))!;
    await revokeGrant(db, a.actor, actor.grantId!);
    expect(
      (await rpc(t.access_token, "get_memory", { objectId: c.object.objectId }))
        .response.status,
    ).toBe(401);
    await expect(
      callLayerTool(db, actor, "get_memory", { objectId: c.object.objectId }),
    ).rejects.toMatchObject({ code: "operation_denied" });
  });
  it.each(["scope", "owner", "dataset", "grant", "lineage"])(
    "rejects client-supplied %s expansion",
    async (field) => {
      const a = await account(),
        f = await flow(a),
        t = await token(f);
      await native(a);
      await constraint(a, "合成约束");
      const args = {
        task: "合成",
        scope: "work",
        ...(field === "scope" ? { scope: "personal" } : { [field]: "forged" }),
      };
      const result = await rpc(t.access_token, "prepare_task_context", args);
      expect(
        result.response.status === 403 ||
          !!result.body.error ||
          result.body.result?.isError,
      ).toBe(true);
    },
  );
  it("maintenance rejects reads and receipts cannot turn a restore into an activity route", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f);
    await native(a);
    await constraint(a, "合成约束");
    await new MaintenanceService(db).enter(a.actor, {
      token: randomUUID(),
      epoch: 1,
    });
    expect(
      (
        await rpc(t.access_token, "prepare_task_context", {
          task: "合成",
          scope: "work",
        })
      ).body.result.structuredContent.code,
    ).toBe("owner_maintenance");
    await db.query(
      "UPDATE pcl_owner_routes SET mode='active',maintenance_token=NULL,active_dataset_id='restore:forged' WHERE owner_id=$1",
      [a.actor.ownerId],
    );
    expect(
      (
        await rpc(t.access_token, "prepare_task_context", {
          task: "合成",
          scope: "work",
        })
      ).body.result.isError,
    ).toBe(true);
  });
  it("rejects a stale exact source revision and a foreign origin", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f),
      memory = await native(a),
      c = await constraint(a, "合成约束");
    const cap = await memory.getCapture(a.actor, c.cap.entityId);
    await memory.ingestCapture(a.actor, {
      ...cap.data,
      captureId: cap.id,
      baseRevision: 1,
      text: "合成新约束",
      idempotencyKey: randomUUID(),
    });
    expect(
      (
        await rpc(t.access_token, "resolve_source", {
          captureId: cap.id,
          revision: 1,
        })
      ).body.result.structuredContent.code,
    ).toBe("source_version_changed");
    expect(
      (
        await rpc(t.access_token, "tools/list", undefined, "pcl-v2", {
          Origin: "https://foreign.example",
        })
      ).response.status,
    ).toBe(403);
  });
  it("expired access tokens cannot survive as a cached Actor", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f);
    await native(a);
    const c = await constraint(a, "合成约束");
    const actor = (await getBearerActor(db, bearer(t.access_token), "pcl-v2"))!;
    await db.query(
      "UPDATE oauth_tokens SET expires_at=now()-interval '1 second' WHERE grant_id=$1",
      [actor.grantId],
    );
    expect(
      (await rpc(t.access_token, "get_memory", { objectId: c.object.objectId }))
        .response.status,
    ).toBe(401);
    await expect(
      callLayerTool(db, actor, "get_memory", { objectId: c.object.objectId }),
    ).rejects.toMatchObject({ code: "operation_denied" });
    const memory = new MemoryService(db);
    for (const read of [
      () => memory.getCapture(actor, c.cap.entityId),
      () => memory.getHistory(actor, c.object.objectId),
      () => memory.getSupportRoots(actor, c.object.objectId),
      () => memory.listMemory(actor, "work"),
    ])
      await expect(read()).rejects.toMatchObject({ code: "operation_denied" });
  });
  it("refresh invalidates the old Actor while the new token retains scope", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f);
    await native(a);
    const c = await constraint(a, "合成约束");
    const actor = (await getBearerActor(db, bearer(t.access_token), "pcl-v2"))!;
    const fresh = await tokenRequest(f, {
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
    });
    expect(fresh.response.status).toBe(200);
    await expect(
      callLayerTool(db, actor, "get_memory", { objectId: c.object.objectId }),
    ).rejects.toMatchObject({ code: "operation_denied" });
    expect(
      (
        await tool(fresh.body.access_token, "get_memory", {
          objectId: c.object.objectId,
        })
      ).id,
    ).toBe(c.object.objectId);
  });
  it("read-only grants cannot propose artifacts or receive management tools", async () => {
    const a = await account(),
      f = await flow(a, "pcl-v2", ["work"], ["read"]),
      t = await token(f);
    await native(a);
    const denied = await rpc(t.access_token, "submit_artifact", {});
    expect(denied.response.status).toBe(403);
    expect(
      (
        await db.query("SELECT * FROM pcl_outcomes WHERE owner_id=$1", [
          a.actor.ownerId,
        ])
      ).rows,
    ).toEqual([]);
    const list = await rpc(t.access_token, "tools/list");
    expect(
      list.body.result.tools.some((x: { name: string }) =>
        /delete|complete|restore|activate|export/.test(x.name),
      ),
    ).toBe(false);
  });
  it("a second account cannot read a known native Memory ID", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f);
    await native(a);
    const c = await constraint(a, "合成私有约束");
    const b = await account(),
      g = await flow(b),
      u = await token(g);
    await native(b);
    const denied = await rpc(u.access_token, "get_memory", {
      objectId: c.object.objectId,
    });
    expect(denied.body.result.isError).toBe(true);
    expect(JSON.stringify(denied.body)).not.toContain("合成私有约束");
    expect(
      (
        await tool(t.access_token, "get_memory", {
          objectId: c.object.objectId,
        })
      ).id,
    ).toBe(c.object.objectId);
  });
  it("project scope consent reads the current native scope inventory", async () => {
    const a = await account();
    await flow(a);
    const memory = await native(a),
      scope = "project:synthetic-native";
    await memory.ingestCapture(a.actor, {
      scope,
      streamId: randomUUID(),
      sequence: 0,
      text: "合成项目原文",
      occurredAt: new Date().toISOString(),
      speaker: "user",
      idempotencyKey: randomUUID(),
    });
    const f = await flow(a, "pcl-v2", [scope], ["read"]);
    expect(f.pending.requestedScopes).toEqual([scope]);
    const t = await token(f);
    expect(
      (
        await tool(t.access_token, "prepare_task_context", {
          task: "合成项目",
          scope,
        })
      ).status,
    ).toBe("prepared");
  });
  it("uses the existing modern transport version with a distinct server identity", async () => {
    const f = await flow(await account()),
      t = await token(f),
      version = "2026-07-28";
    const response = await handleMcp(
      new Request(resource("pcl-v2"), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${t.access_token}`,
          "Content-Type": "application/json",
          "MCP-Protocol-Version": version,
          "MCP-Method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": version,
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      db,
      "pcl-v2",
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.result._meta["io.modelcontextprotocol/serverInfo"]).toEqual({
      name: "personal-context-layer",
      version: "2.0.0",
    });
    expect(body.result.resultType).toBe("complete");
  });
  it("expiration while reading a request returns invalid-token without personal content", async () => {
    const a = await account(),
      f = await flow(a),
      t = await token(f);
    await native(a);
    const c = await constraint(a, "合成不可泄露原文");
    const actor = (await getBearerActor(db, bearer(t.access_token), "pcl-v2"))!;
    const request = new Request(resource("pcl-v2"), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${t.access_token}`,
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: "placeholder",
    });
    Object.defineProperty(request, "body", {
      get: () =>
        new ReadableStream<Uint8Array>({
          async start(controller) {
            await db.query(
              "UPDATE oauth_tokens SET expires_at=now()-interval '1 second' WHERE grant_id=$1",
              [actor.grantId],
            );
            controller.enqueue(
              new TextEncoder().encode(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: {
                    name: "get_memory",
                    arguments: { objectId: c.object.objectId },
                  },
                }),
              ),
            );
            controller.close();
          },
        }),
    });
    const response = await handleMcp(request, db, "pcl-v2");
    expect(response.status).toBe(401);
    expect(JSON.stringify(await response.json())).not.toContain(
      "合成不可泄露原文",
    );
    expect(response.headers.get("www-authenticate")).toContain(
      'scope="context:read"',
    );
  });
  it("does not retain a grant when contract binding fails", async () => {
    const a = await account(),
      client = await registerClient(db, {
        client_name: "Synthetic",
        redirect_uris: ["https://synthetic-client.example/callback"],
      }),
      verifier = "a".repeat(64);
    const params = new URLSearchParams({
      client_id: String(client.client_id),
      redirect_uri: "https://synthetic-client.example/callback",
      response_type: "code",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: resource("pcl-v2"),
      scope: "context:read content:work",
    });
    const pending = await getAuthorizationRequest(
      db,
      browser(a, "/api/oauth/request?" + params),
    );
    const wrap = (tx: Database): Database => ({
      query: async (sql, args) => {
        if (sql.startsWith("INSERT INTO pcl_oauth_contracts"))
          throw Error("synthetic binding failure");
        return tx.query(sql, args);
      },
      transaction: async (fn) => fn(wrap(tx)),
    });
    const failing: Database = {
      query: (sql, args) => db.query(sql, args),
      transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
    };
    await expect(
      approveAuthorization(
        failing,
        a.actor,
        browser(a, "/api/oauth/approve", "POST"),
        {
          requestId: pending.requestId,
          scopes: ["work"],
          operations: ["read"],
          approved: true,
        },
      ),
    ).rejects.toThrow("synthetic binding failure");
    expect(await listGrants(db, a.actor)).toEqual([]);
    expect(
      (
        await db.query("SELECT consumed_at FROM oauth_requests WHERE id=$1", [
          pending.requestId,
        ])
      ).rows[0].consumed_at,
    ).toBe(null);
  });
  it("reports complete necessary budget and accepts explicit larger bounded MCP rereads", async () => {
    const a = await account();
    const first = await constraint(
      a,
      "【合成预算甲】" + "x".repeat(3900),
      "合成甲项目",
    );
    const second = await constraint(
      a,
      "【合成预算乙】" + "y".repeat(3900),
      "合成乙项目",
    );
    await native(a);
    const access = await token(await flow(a, "pcl-v2", ["work"], ["read"]));
    const low = await tool(access.access_token, "prepare_task_context", {
      scope: "work",
      task: "完整读取两条合成约束",
      budget: 8000,
    });
    expect(low.context.coverage).toBe("insufficient_budget");
    expect(low.context.content).toBe("");
    expect(low.context.selectedRefs).toEqual([]);
    expect(low.context.budgetRequirement.requested).toBe(8000);
    expect(low.context.budgetRequirement.estimatedMinimum).toBeGreaterThan(
      8000,
    );
    expect(low.context.budgetRequirement.estimatedMinimum).toBeLessThanOrEqual(
      40000,
    );
    expect(low.context.budgetRequirement.basis).toBe("unicode-json-1");
    const enough = await tool(access.access_token, "continue_task_context", {
      contextId: low.context.contextId,
      freshnessToken: low.context.freshnessToken,
      budget: 40000,
    });
    expect(enough.context.coverage).not.toBe("insufficient_budget");
    expect(enough.context.content).toContain("【合成预算甲】");
    expect(enough.context.content).toContain("【合成预算乙】");
    expect(enough.context.scope).toBe("work");
    expect(enough.context.approximateTokens).toBeLessThanOrEqual(40000);
    expect(
      enough.context.selectedRefs.some(
        (r: MemoryRef) => r.objectId === first.object.objectId,
      ),
    ).toBe(true);
    expect(
      enough.context.selectedRefs.some(
        (r: MemoryRef) => r.objectId === second.object.objectId,
      ),
    ).toBe(true);
    const invalid = await rpc(access.access_token, "prepare_task_context", {
      scope: "work",
      task: "合成",
      budget: 40001,
    });
    expect(invalid.body.error.code).toBe(-32602);
  });
});
