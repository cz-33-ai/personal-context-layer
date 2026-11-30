import { createHash } from "node:crypto";
import type {
  CaptureRecord,
  EvidenceRef,
  MemoryPayload,
  MemoryRecord,
} from "../../shared/context-layer";
import type {
  LegacyMigrationReport,
  MigrationDisposition,
} from "../../shared/legacy-migration";
import { hash } from "./common";
import type { LegacyOriginBinding } from "./legacy-origin";
import type { LegacyRestriction } from "./legacy-lifecycle";
import { validPortableCapture, validPortableMemoryRecord } from "./memory";

import { legacyTables } from "./legacy-archive";
export { legacyTables } from "./legacy-archive";
export interface LegacyRow {
  type: (typeof legacyTables)[number];
  data: Record<string, unknown>;
}
export interface PlannedLegacyRow extends LegacyRow {
  originId: string;
  disposition: MigrationDisposition;
  reasons: string[];
  mapping: Record<string, unknown>;
}
export interface LegacyPlan {
  bindings: LegacyOriginBinding[];
  records: PlannedLegacyRow[];
  captures: Array<{ id: string; scope: string; data: CaptureRecord["data"] }>;
  objects: Array<{
    id: string;
    scope: string;
    payload: MemoryPayload;
    sourceRefs: EvidenceRef[];
    derivedFrom: Array<{ objectId: string; revision: number }>;
    superseded: boolean;
  }>;
  report: LegacyMigrationReport;
}
const validScope = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 160 &&
  /^(personal|work|project:[^\s]+)$/.test(value);
const id = (kind: string, value: unknown) =>
  `legacy:${kind}:${hash(value).slice(0, 48)}`;
const validDate = (value: unknown) =>
  value === null ||
  (typeof value === "string" && Number.isFinite(new Date(value).getTime()));
function iso(value: unknown) {
  return value === null ? null : new Date(value as string).toISOString();
}
function fragments(text: string) {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(at + 10000, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
}
const kindLabels: Record<string, string> = {
  preference: "个人偏好",
  fact: "事实记录",
  project: "项目记录",
  relationship: "人物关系",
  commitment: "事项记录",
  episode: "经历记录",
};
const statuses = new Set([
  "active",
  "open",
  "done",
  "cancelled",
  "superseded",
  "disputed",
]);
export function planLegacy(
  rows: LegacyRow[],
  snapshotToken: string,
  at: Date,
  targetEmpty: boolean,
  maxDomainRecords = 2000,
  maxMetadataBytes = 16777216,
  restrictions: readonly LegacyRestriction[] = [],
): LegacyPlan {
  const records: PlannedLegacyRow[] = rows.map((r, index) => ({
    type: r.type,
    data: structuredClone(r.data),
    originId: String(
      r.data.id ??
        r.data.entity_id ??
        r.data.item_id ??
        r.data.original_id ??
        r.data.key ??
        r.data.month ??
        index,
    ),
    disposition: "preserved_pending",
    reasons: [],
    mapping: {},
  }));
  const captures: LegacyPlan["captures"] = [],
    objects: LegacyPlan["objects"] = [],
    blockers = new Set<string>();
  if (!targetEmpty) blockers.add("新内核已有数据，首版不能自动合并或覆盖。");
  const tombstones = records.filter((r) => r.type === "context_tombstones");
  const deletedSources = new Set(
    tombstones
      .filter((r) => r.data.entity_type === "source")
      .map((r) => String(r.data.entity_id)),
  );
  const deletedItems = new Set(
    tombstones
      .filter((r) => r.data.entity_type === "item")
      .map((r) => String(r.data.entity_id)),
  );
  // Current control records are not backup data; they veto missing/stale old records.
  for (const restriction of restrictions) {
    const type =
      restriction.entity_type === "source"
        ? "context_sources"
        : "context_items";
    const current = records.find(
      (r) => r.type === type && r.data.id === restriction.entity_id,
    );
    if (
      restriction.deleted ||
      (current &&
        (!Number.isSafeInteger(current.data.revision) ||
          Number(current.data.revision) <=
            restriction.invalid_through_revision))
    )
      (restriction.entity_type === "source"
        ? deletedSources
        : deletedItems
      ).add(restriction.entity_id);
  }
  // Deletion follows every known restore alias, including chains and cycles.
  const aliases = records.filter((r) => r.type === "context_restore_ids");
  for (let pass = 0; pass < aliases.length; pass++) {
    let changed = false;
    for (const { data } of aliases) {
      const deleted =
        data.entity_type === "source"
          ? deletedSources
          : data.entity_type === "item"
            ? deletedItems
            : null;
      if (!deleted) continue;
      const original = String(data.original_id),
        local = String(data.local_id);
      if (deleted.has(original) || deleted.has(local)) {
        const size = deleted.size;
        deleted.add(original);
        deleted.add(local);
        changed ||= deleted.size !== size;
      }
    }
    if (!changed) break;
  }
  for (const r of tombstones) {
    if (
      !["source", "item"].includes(String(r.data.entity_type)) ||
      typeof r.data.entity_id !== "string" ||
      !r.data.entity_id ||
      !Number.isSafeInteger(r.data.revision) ||
      Number(r.data.revision) < 1
    )
      blockers.add("存在无法解释的旧删除记录，请先核对。");
  }
  const sources = new Map<string, PlannedLegacyRow>();
  const captureBySource = new Map<string, LegacyPlan["captures"]>();
  const sourceIds = (r: Record<string, unknown>): string[] =>
    Array.isArray(r.source_ids ?? r.sourceIds)
      ? ((r.source_ids ?? r.sourceIds) as string[])
      : [];
  const excluded = (r: PlannedLegacyRow, reason: string) => {
    r.disposition = "excluded";
    r.reasons.push(reason);
    r.data = {
      id: r.data.id ?? r.originId,
      revision: r.data.revision ?? null,
      scope: r.data.scope ?? null,
      redaction: "lifecycle_deleted",
    };
  };
  const conflict = (r: PlannedLegacyRow, reason: string) => {
    r.disposition = "conflict";
    r.reasons.push(reason);
    blockers.add(reason);
  };
  const addCapture = (
    key: unknown,
    scope: string,
    text: string,
    speaker: "user" | "unknown",
    sequence = 0,
    streamKey: unknown = key,
  ) => {
    const capture = {
      id: id("capture", key),
      scope,
      data: {
        streamId: id("stream", streamKey),
        sequence,
        scope,
        text,
        occurredAt: null,
        speaker,
      },
    };
    if (!validPortableCapture(capture.data))
      throw new Error("Invalid deterministic legacy capture");
    captures.push(capture);
    return capture;
  };
  const addObject = (
    key: unknown,
    scope: string,
    payload: MemoryPayload,
    sourceRefs: EvidenceRef[],
    derivedFrom: MemoryRecord["derivedFrom"],
    superseded = false,
  ) => {
    const object = {
      id: id("object", key),
      scope,
      payload,
      sourceRefs,
      derivedFrom,
      superseded,
    };
    if (
      !validPortableMemoryRecord({
        ...object,
        revision: 1,
        commitSequence: 1,
        dependenciesValid: true,
      })
    )
      throw new Error("Invalid deterministic legacy object");
    objects.push(object);
    return object;
  };
  for (const r of records.filter((r) => r.type === "context_sources")) {
    const d = r.data,
      key = String(d.id);
    sources.set(key, r);
    if (deletedSources.has(key)) {
      excluded(r, "来源已有删除记录，正文不进入准备。");
      continue;
    }
    if (d.status !== "active") {
      conflict(r, "来源状态无法解释，请先核对，不能视为已删除。");
      continue;
    }
    if (!validScope(d.scope)) {
      conflict(r, "存在无法映射的访问范围，请先修正旧记录。");
      continue;
    }
    if (
      typeof d.content !== "string" ||
      !d.content.trim() ||
      d.content.length > 1000000
    ) {
      conflict(r, "存在不合法或超长的来源正文。");
      continue;
    }
    if (
      d.content_hash !== createHash("sha256").update(d.content).digest("hex")
    ) {
      conflict(r, "来源摘要与正文不一致，请核对原始资料。");
      continue;
    }
    const chunks = fragments(d.content).map((part, index) =>
      addCapture(
        ["source", key, index],
        d.scope as string,
        part,
        "unknown",
        index,
        ["source", key],
      ),
    );
    captureBySource.set(key, chunks);
    r.disposition = "mapped";
    r.mapping = { captures: chunks.map((c) => c.id) };
    r.reasons.push(
      "保留原文；说话人和现实发生时间未知，采集时间不代替发生时间。",
    );
  }
  for (const r of records.filter((r) => r.type === "context_items")) {
    const d = r.data,
      key = String(d.id),
      links = sourceIds(d);
    if (deletedItems.has(key) || links.some((s) => deletedSources.has(s))) {
      deletedItems.add(key);
      excluded(r, "条目或依赖来源已有删除记录，旧正文不恢复。");
      continue;
    }
    if (!validScope(d.scope)) {
      conflict(r, "存在无法映射的访问范围，请先修正旧记录。");
      continue;
    }
    if (
      typeof d.kind !== "string" ||
      !kindLabels[d.kind] ||
      !statuses.has(String(d.status))
    ) {
      conflict(r, "存在无法解释的旧种类或状态，请先核对。");
      continue;
    }
    if (
      typeof d.subject !== "string" ||
      !d.subject.trim() ||
      d.subject.length > 300 ||
      typeof d.value !== "string" ||
      !d.value.trim() ||
      d.value.length > 12000
    ) {
      conflict(r, "存在无法映射的条目文字，不能截断旧记录。");
      continue;
    }
    if (
      !Array.isArray(d.source_ids) ||
      links.length > 50 ||
      links.some((s) => typeof s !== "string")
    ) {
      conflict(r, "条目来源集合不合法，请先核对。");
      continue;
    }
    if (
      !validDate(d.valid_from) ||
      !validDate(d.valid_until) ||
      (d.valid_from &&
        d.valid_until &&
        new Date(d.valid_from as string) >= new Date(d.valid_until as string))
    ) {
      conflict(r, "存在不合法的旧有效区间。");
      continue;
    }
    if (!Number.isSafeInteger(d.revision) || Number(d.revision) < 1) {
      conflict(r, "存在不合法的旧版本记录。");
      continue;
    }
    if (
      !["user_confirmed", "source_record", "inference", "inferred"].includes(
        String(d.evidence_kind),
      )
    ) {
      conflict(r, "旧证据标签无法解释，请先核对。");
      continue;
    }
    const text = `迁移时导入旧记录。旧类别：${kindLabels[d.kind]}；旧状态：${String(d.status)}；旧标签：${String(d.evidence_kind)}。这只证明本次导入，不证明过去的本人确认或实际完成。\n${d.subject}：${d.value}`;
    const note = addCapture(["item-import", key], d.scope, text, "user");
    const noteRef = {
      captureId: note.id,
      revision: 1,
      quote:
        d.value.length <= 4000
          ? note.data.text
          : note.data.text.slice(0, note.data.text.indexOf("\n")),
    };
    const event = addObject(
      ["item-import", key],
      d.scope,
      {
        kind: "event",
        title: "legacy_imported：旧记录导入",
        text: noteRef.quote,
        occurredAt: at.toISOString(),
        attribution: "user",
      },
      [noteRef],
      [],
    );
    const refs: EvidenceRef[] = [noteRef];
    for (const sourceId of links) {
      const source = sources.get(sourceId);
      if (!source) {
        r.reasons.push("原来源缺失，不能补造历史证据。");
        continue;
      }
      if (source.data.scope !== d.scope) {
        conflict(r, "条目来源跨越访问范围，不能扩大原授权。");
        continue;
      }
      if (source.disposition !== "mapped") {
        r.reasons.push("原来源不可用，未授予原文支持。");
        continue;
      }
      const quote = d.evidence_quote;
      if (typeof quote !== "string" || !quote.trim()) {
        r.reasons.push("旧记录没有可解析的原文引文。");
        continue;
      }
      const original = source.data.content as string,
        first = original.indexOf(quote);
      if (first < 0) {
        r.reasons.push("旧引文与原文不匹配，保留为待核对。");
        continue;
      }
      if (original.indexOf(quote, first + 1) >= 0) {
        r.reasons.push("旧引文有多个匹配位置，未选择任意一处。");
        continue;
      }
      const piece = captureBySource
        .get(sourceId)
        ?.find((c) => c.data.text.includes(quote));
      if (!piece || quote.length > 12000) {
        r.reasons.push("引文跨分片或过长，原文保留但引用待核对。");
        continue;
      }
      if (refs.length >= 32) {
        r.reasons.push("证据数量超过当前字段上限，其余来源原样保留供核对。");
        continue;
      }
      refs.push({ captureId: piece.id, revision: 1, quote });
    }
    r.mapping = { importCapture: note.id, importEvent: event.id };
    if (d.value.length > 4000) {
      r.reasons.push(
        "旧文字超过当前语义字段上限，原样保留，等待明确缩写后再采用。",
      );
      continue;
    }
    const confidence = {
      band: "low" as const,
      reasons: [
        "迁移仅保留旧表达；旧标签不等于新版本的本人确认。",
        ...r.reasons,
      ].slice(0, 12),
    };
    const epistemicKind = ["inference", "inferred"].includes(
      String(d.evidence_kind),
    )
      ? ("inferred" as const)
      : ("reported" as const);
    let payload: MemoryPayload;
    if (d.kind === "commitment" && d.status === "open") {
      payload = {
        kind: "future_item",
        subject: d.subject,
        value: d.value,
        dueAt: null,
        status: "open",
        epistemicKind,
        confidence,
        terms: {
          project: null,
          responsible: { entity: null, attribution: "unresolved" },
          recipient: null,
          deliverable: null,
          completionCriterion: null,
          completionEvidence: "unresolved",
          occurrence: id("occurrence", key),
          occurrenceStatus: "unresolved",
          strength: "unresolved",
          changeAuthority: "unresolved",
          time: null,
        },
      };
      r.reasons.push(
        "责任人、完成标准、交付日期和轮次未决；旧有效期不当作交付日期。",
      );
    } else {
      payload = {
        kind: "assertion",
        subject: d.subject,
        facet: "fact",
        value:
          d.status === "done"
            ? `旧系统报告“已完成”，实际完成未核验：${d.value}`
            : d.status === "cancelled"
              ? `旧系统报告“已取消”：${d.value}`
              : d.value,
        validFrom: iso(d.valid_from),
        validUntil: iso(d.valid_until),
        epistemicKind,
        confidence,
      };
      if (payload.value.length > 4000) {
        r.reasons.push(
          "需要保留状态说明的完整文字，超过当前字段上限，等待核对。",
        );
        continue;
      }
    }
    if (r.disposition === "conflict") continue;
    const object = addObject(
      ["item", key],
      d.scope,
      payload,
      refs,
      [{ objectId: event.id, revision: 1 }],
      ["superseded", "disputed"].includes(String(d.status)),
    );
    r.mapping.object = object.id;
    r.disposition =
      ["done", "cancelled", "superseded", "disputed"].includes(
        String(d.status),
      ) || r.reasons.length
        ? "preserved_pending"
        : "mapped";
    if (d.status === "done")
      r.reasons.push("旧完成标签仅作为报告保留，不生成实际完成回执。");
    if (d.status === "cancelled")
      r.reasons.push("保留旧取消记录，不重新开放事项。");
    if (["superseded", "disputed"].includes(String(d.status)))
      r.reasons.push("保留旧版本供核对，不采用为当前判断。");
    if (d.evidence_kind === "user_confirmed") {
      r.reasons.push("旧“已确认”标签原样保存，不升级成新确认依据。");
      r.disposition = "preserved_pending";
    }
  }
  for (const r of records) {
    const d = r.data;
    if (r.type === "context_tombstones") {
      r.disposition = "mapped";
      r.reasons.push("保留 origin 删除记录，先于正文处理。");
    }
    if (r.type === "context_revisions") {
      const snapshot = d.snapshot as Record<string, unknown> | undefined;
      if (
        deletedItems.has(String(d.item_id)) ||
        (snapshot && sourceIds(snapshot).some((s) => deletedSources.has(s)))
      )
        excluded(r, "历史已受删除影响，旧正文不进入准备。");
      else if (
        !snapshot ||
        Array.isArray(snapshot) ||
        typeof snapshot !== "object" ||
        !validScope(snapshot.scope) ||
        !Number.isSafeInteger(d.revision) ||
        Number(d.revision) < 1
      )
        conflict(r, "旧历史结构或版本无法解释，请先核对。");
      else r.reasons.push("旧历史原样保存，旧修订号不当作新版本；缺版不插值。");
    }
    if (r.type === "context_proposals") {
      const payload = d.payload as Record<string, unknown> | undefined;
      if (
        deletedItems.has(String(d.item_id)) ||
        (payload && sourceIds(payload).some((s) => deletedSources.has(s)))
      )
        excluded(r, "提议依赖已有删除记录，正文不恢复。");
      else
        r.reasons.push(
          d.status === "pending"
            ? "等待本人核对，不自动接受或执行。"
            : "保留审核历史，不重放旧决定。",
        );
      if (
        r.disposition !== "excluded" &&
        (!validScope(d.scope) ||
          !payload ||
          Array.isArray(payload) ||
          typeof payload !== "object" ||
          !["pending", "accepted", "rejected"].includes(String(d.status)))
      )
        conflict(r, "旧提议结构、范围或状态无法解释，请先核对。");
    }
    if (
      r.type === "context_audit" &&
      (deletedItems.has(String(d.entity_id)) ||
        deletedSources.has(String(d.entity_id)))
    ) {
      r.data = {
        id: d.id,
        action: d.action,
        entity_id: d.entity_id,
        created_at: d.created_at,
        metadata: { redaction: "lifecycle_deleted" },
      };
      r.disposition = "excluded";
      r.reasons.push("受删除影响的审核元数据正文已排除。");
    }
    if (r.type === "context_jobs") {
      if (deletedSources.has(String(d.source_id)))
        excluded(r, "旧处理记录依赖已删除来源，错误正文不恢复。");
      delete r.data.lease_token;
      r.reasons.push("仅保留处理描述；旧 completed 不代表新理解已完成。");
    }
    if (r.type === "context_usage") {
      r.disposition = "mapped";
      r.reasons.push("保存已有用量，不重置额度。");
    }
    if (["context_idempotency", "context_restore_ids"].includes(r.type)) {
      r.disposition = "mapped";
      r.reasons.push("保存 origin 回执，不解释为新的业务指令。");
    }
  }
  for (const r of records.filter(
    (r) => r.type === "context_items" && r.disposition !== "excluded",
  )) {
    const versions = records
      .filter(
        (v) => v.type === "context_revisions" && v.data.item_id === r.data.id,
      )
      .map((v) => Number(v.data.revision))
      .sort((a, b) => a - b);
    const unique = new Set(versions);
    const revision = Number(r.data.revision);
    if (
      versions.length !== unique.size ||
      unique.size !== revision ||
      versions.some((v, i) => v !== i + 1)
    ) {
      r.reasons.push("旧历史存在版本缺口，保留缺口，不补造历史。");
      if (r.disposition === "mapped") r.disposition = "preserved_pending";
    }
  }
  const bindings: LegacyOriginBinding[] = [];
  for (const r of records) {
    if (
      !["context_sources", "context_items"].includes(r.type) ||
      r.disposition === "excluded"
    )
      continue;
    const originType = r.type === "context_sources" ? "source" : "item";
    const originRevision =
      originType === "source" ? 1 : Number(r.data.revision);
    const targets =
      originType === "source"
        ? ((r.mapping.captures as string[] | undefined) ?? []).map(
            (targetId) => ({ targetKind: "capture" as const, targetId }),
          )
        : [
            ...(typeof r.mapping.importCapture === "string"
              ? [
                  {
                    targetKind: "capture" as const,
                    targetId: r.mapping.importCapture,
                  },
                ]
              : []),
            ...[r.mapping.importEvent, r.mapping.object]
              .filter((target): target is string => typeof target === "string")
              .map((targetId) => ({ targetKind: "memory" as const, targetId })),
          ];
    for (const target of targets)
      bindings.push({
        originType,
        originId: r.originId,
        originRevision,
        ...target,
        targetRevision: 1,
      });
  }
  const domainRecords =
    1 +
    records.length +
    bindings.length +
    3 * captures.length +
    3 * objects.length;
  if (domainRecords > maxDomainRecords)
    blockers.add("映射结果超过当前完整包容量，请先扩容或缩小迁移范围。");
  // Include duplicate current/version/journal metadata; fail the whole plan, never trim.
  const metadataEstimate =
    Buffer.byteLength(JSON.stringify(bindings)) +
    Buffer.byteLength(JSON.stringify(records)) +
    3 * Buffer.byteLength(JSON.stringify(captures)) +
    3 * Buffer.byteLength(JSON.stringify(objects)) +
    (records.length + captures.length + objects.length) * 512 +
    1024;
  if (metadataEstimate > maxMetadataBytes)
    blockers.add("映射后的完整记录超过本次容量，请先扩容后重试。");
  const counts = Object.fromEntries(
    legacyTables.map((t) => [t, records.filter((r) => r.type === t).length]),
  );
  const dispositions = {
    mapped: 0,
    preserved_pending: 0,
    excluded: 0,
    conflict: 0,
  };
  for (const r of records) dispositions[r.disposition]++;
  const details = records
    .filter(
      (r) =>
        r.type === "context_items" ||
        r.type === "context_sources" ||
        (r.type === "context_proposals" &&
          r.data.status === "pending" &&
          r.disposition !== "excluded") ||
        r.disposition === "conflict",
    )
    .map((r) => ({
      label:
        r.disposition === "excluded"
          ? "受删除影响的旧记录"
          : String(
              r.data.subject ??
                r.data.title ??
                (r.data.payload as Record<string, unknown> | undefined)
                  ?.subject ??
                "旧审核或历史记录",
            ),
      kind:
        r.type === "context_items"
          ? (kindLabels[String(r.data.kind)] ?? "未知条目")
          : r.type === "context_sources"
            ? "原始资料"
            : "旧记录",
      scope: typeof r.data.scope === "string" ? r.data.scope : null,
      disposition: r.disposition,
      reasons: [...new Set(r.reasons)],
    }));
  return {
    bindings,
    records,
    captures,
    objects,
    report: {
      snapshotToken,
      checkedAt: at.toISOString(),
      status: blockers.size ? "blocked" : "reviewable",
      counts,
      dispositions,
      domainRecords,
      reviewRecords: details.filter((d) =>
        ["preserved_pending", "conflict"].includes(d.disposition),
      ).length,
      captures: captures.length,
      objects: objects.length,
      blockers: [...blockers],
      notes: [
        "检查和隔离准备不会切换当前工作台或执行旧任务。",
        "旧确认、完成和日期标签保留原意，缺少新依据的内容需要核对。",
      ],
      details: details.slice(0, 100),
      detailsComplete: details.length <= 100,
    },
  };
}
