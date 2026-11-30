import { z } from "zod";
import type {
  IdentityView,
  IdentityDecisionPayload,
} from "../../shared/identity";
import type { MemoryRecord, MemoryRef } from "../../shared/context-layer";
const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const revision = z.number().int().min(1).max(2147483647);
const reference = z.strictObject({ objectId: identifier, revision });
const base = {
  scope: z.string().trim().min(1).max(160),
  writeEpoch: revision,
  context: z.strictObject({
    contextId: z.uuid(),
    freshnessToken: z.string().regex(/^[\w-]{43}$/),
  }),
  statement: z.string().trim().min(1).max(2000),
  idempotencyKey: identifier,
};
export const identityRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...base,
    action: z.literal("relate"),
    relation: z.enum(["same_as", "different_from"]),
    members: z.tuple([reference, reference]),
  }),
  z.strictObject({ ...base, action: z.literal("revoke"), decision: reference }),
]);
export const identityPayloadSchema = z.strictObject({
  kind: z.literal("identity_decision"),
  usePolicy: z.literal("current_scope_view_only"),
  subject: z.string().trim().min(1).max(300),
  value: z.string().trim().min(1).max(4000),
  relation: z.enum(["same_as", "different_from"]),
  members: z.tuple([reference, reference]),
  status: z.enum(["active", "revoked"]),
  decisionEvent: reference,
  withdrawalEvent: reference.optional(),
  contestedBy: z.array(reference).min(1).max(29).optional(),
  epistemicKind: z.literal("reported"),
  confidence: z.strictObject({
    band: z.enum(["low", "medium", "high"]),
    reasons: z.array(z.string().min(1).max(500)).min(1).max(12),
  }),
});
const ref = (r: MemoryRecord): MemoryRef => ({
  objectId: r.id,
  revision: r.revision,
});
const sorted = (refs: MemoryRef[]) =>
  refs.sort((a, b) => a.objectId.localeCompare(b.objectId));
/** Current scoped membership only. Member facts are never copied or re-attributed. */
export function projectIdentity(
  records: MemoryRecord[],
  scope: string,
): IdentityView {
  const view: IdentityView = {
    policyVersion: "identity-scope-1",
    scope,
    complete: true,
    groups: [],
    conflicts: [],
    exclusions: [],
    unknowns: [],
  };
  if (
    records.some(
      (r) =>
        r.scope === scope &&
        !r.superseded &&
        !r.dependenciesValid &&
        r.payload.kind === "identity_decision" &&
        r.payload.status === "active",
    )
  )
    view.unknowns.push(
      "部分身份决定的来源、成员或反证版本已变化，须重新核对；未恢复旧身份组。",
    );
  const current = new Map(
    records
      .filter((r) => r.scope === scope && !r.superseded && r.dependenciesValid)
      .map((r) => [r.id, r]),
  );
  const decisions = [...current.values()]
    .filter(
      (r): r is MemoryRecord & { payload: IdentityDecisionPayload } =>
        r.payload.kind === "identity_decision" && r.payload.status === "active",
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  if (decisions.length > 128) {
    view.complete = false;
    view.unknowns.push("身份决定超过有界读取范围，不能据截断结果确定身份组。");
    return view;
  }
  const nodes = new Map<string, MemoryRecord>(),
    links = new Map<string, Set<string>>();
  for (const d of decisions) {
    const entities = d.payload.members.map((m) => current.get(m.objectId));
    if (
      entities.some(
        (e, i) =>
          !e ||
          e.revision !== d.payload.members[i].revision ||
          e.payload.kind !== "entity",
      ) ||
      entities[0]!.payload.kind !== "entity" ||
      entities[1]!.payload.kind !== "entity" ||
      entities[0]!.payload.entityType !== entities[1]!.payload.entityType
    ) {
      view.complete = false;
      continue;
    }
    for (const e of entities) {
      nodes.set(e!.id, e!);
      if (!links.has(e!.id)) links.set(e!.id, new Set());
    }
    if (d.payload.relation === "same_as") {
      const [a, b] = d.payload.members;
      links.get(a.objectId)!.add(b.objectId);
      links.get(b.objectId)!.add(a.objectId);
    } else
      view.exclusions.push({ decision: ref(d), members: d.payload.members });
  }
  if (!view.complete || nodes.size > 256) {
    view.complete = false;
    view.exclusions = [];
    view.unknowns.push("身份依据不完整，不能据此确定身份组。");
    return view;
  }
  const visited = new Set<string>();
  for (const start of [...nodes.keys()].sort()) {
    if (visited.has(start)) continue;
    const ids = new Set<string>(),
      todo = [start];
    while (todo.length) {
      const id = todo.pop()!;
      if (ids.has(id)) continue;
      ids.add(id);
      visited.add(id);
      for (const next of links.get(id) ?? []) todo.push(next);
    }
    const members = sorted([...ids].map((id) => ref(nodes.get(id)!)));
    const supports = decisions
      .filter(
        (d) =>
          d.payload.relation === "same_as" &&
          d.payload.members.every((m) => ids.has(m.objectId)),
      )
      .map(ref);
    const conflicts = view.exclusions
      .filter((e) => e.members.every((m) => ids.has(m.objectId)))
      .map((e) => e.decision);
    if (conflicts.length) {
      view.conflicts.push({
        members,
        decisions: sorted(supports),
        exclusions: sorted(conflicts),
      });
      continue;
    }
    if (members.length > 1) {
      const representative = members[0],
        payload = nodes.get(representative.objectId)!.payload;
      view.groups.push({
        ref: {
          type: "group_ref",
          policyVersion: "identity-scope-1",
          scope,
          members,
          decisions: sorted(supports),
        },
        representative,
        label: payload.kind === "entity" ? payload.label : "",
      });
    }
  }
  if (view.conflicts.length)
    view.unknowns.push(
      "身份决定存在矛盾；整个冲突组件停止确定身份传播，不能通过另一条相同关系绕过。",
    );
  return view;
}

export const identityInspectionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    scope: base.scope,
    writeEpoch: base.writeEpoch,
    context: base.context,
    action: z.literal("relate"),
    members: z.tuple([reference, reference]),
  }),
  z.strictObject({
    scope: base.scope,
    writeEpoch: base.writeEpoch,
    context: base.context,
    action: z.literal("revoke"),
    decision: reference,
  }),
]);
