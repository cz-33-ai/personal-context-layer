"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MemoryRecord,
  MemoryRef,
  PublishedContext,
} from "../shared/context-layer";
import type {
  IdentityDecisionRequest,
  IdentityInspectionRequest,
  IdentityReview,
  IdentityView,
} from "../shared/identity";
import { workspaceApi as api } from "./workspace-api";
const name = (r: MemoryRecord) =>
  r.payload.kind === "entity" ? r.payload.label : "来源记录";
export function NativeIdentitySummary({
  view,
  records,
  onGroup,
  busy,
}: {
  view: IdentityView;
  records: MemoryRecord[];
  onGroup: (reference: import("../shared/identity").IdentityGroupRef) => void;
  busy: boolean;
}) {
  const label = (id: string) => {
    const member = records.find((r) => r.id === id);
    return member ? name(member) : "此范围的其他来源记录";
  };
  return (
    <section className="native-identity-state" aria-label="当前身份关系">
      <span className="native-eyebrow">身份核对 / 仅限当前范围</span>
      <h3>当前身份关系</h3>
      <p className="muted">
        以下为本人报告。原文和成员记录保留，责任与事项不会自动合并。
      </p>
      {!view.complete && (
        <p className="native-notice">身份资料不完整，暂不使用身份组。</p>
      )}
      {view.conflicts.length > 0 && (
        <p className="native-notice">
          存在相同与不同的矛盾，整个冲突组已停止使用；请核对原决定。
        </p>
      )}
      {view.groups.map((g, i) => (
        <article className="native-group-summary" key={JSON.stringify(g.ref)}>
          <p>
            <strong>{g.label}</strong> · 组 {i + 1} · 本人认为{" "}
            {g.ref.members.length} 条来源记录指向同一对象。
          </p>
          <button
            type="button"
            className="secondary"
            disabled={busy || !view.complete}
            onClick={() => onGroup(g.ref)}
          >
            对照完整组 {i + 1}（{g.ref.members.length} 条记录）
          </button>
        </article>
      ))}
      {view.exclusions.map((e) => (
        <p key={e.decision.objectId}>
          {label(e.members[0].objectId)} / {label(e.members[1].objectId)} ·
          本人认为不是同一对象。
        </p>
      ))}
      {view.complete && !view.groups.length && (
        <p>当前没有可用于分组的同一身份决定。</p>
      )}
      {view.unknowns.map((u, i) => (
        <p className="muted" key={i}>
          {u}
        </p>
      ))}
    </section>
  );
}
export default function NativeIdentityReview({
  target,
  candidates,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
  onInvalid,
  onSubmit,
}: {
  target: MemoryRecord;
  candidates: MemoryRecord[];
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onInvalid: (message: string) => void;
  onSubmit: (input: IdentityDecisionRequest) => Promise<void>;
}) {
  const revoke = target.payload.kind === "identity_decision";
  const [second, setSecond] = useState(""),
    [relation, setRelation] = useState<"same_as" | "different_from" | "">(""),
    [statement, setStatement] = useState(""),
    [acknowledged, setAcknowledged] = useState(false);
  const [preview, setPreview] = useState<IdentityReview | null>(null),
    [loading, setLoading] = useState(revoke);
  const generation = useRef(0),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const inspect = useCallback(
    async (request: IdentityInspectionRequest) => {
      const seq = ++generation.current;
      setPreview(null);
      setLoading(true);
      try {
        const data = await api<IdentityReview>(
          "/v2/workspace/identity/inspect",
          "POST",
          request,
        );
        if (!alive.current || seq !== generation.current) return;
        const wanted =
          request.action === "relate" ? request.members : [request.decision];
        const actual =
          request.action === "relate"
            ? data.members.map((m) => ({
                objectId: m.id,
                revision: m.revision,
              }))
            : data.decision
              ? [
                  {
                    objectId: data.decision.id,
                    revision: data.decision.revision,
                  },
                ]
              : [];
        if (
          data.contextId !== context.contextId ||
          data.scope !== scope ||
          data.writeEpoch !== writeEpoch ||
          data.action !== request.action ||
          wanted.length !== actual.length ||
          wanted.some(
            (r, i) =>
              r.objectId !== actual[i]?.objectId ||
              r.revision !== actual[i]?.revision,
          )
        )
          throw Error("核对内容已变化，请重新读取。");
        setPreview(data);
      } catch (error) {
        if (alive.current && seq === generation.current)
          onInvalid((error as Error).message);
      } finally {
        if (alive.current && seq === generation.current) setLoading(false);
      }
    },
    [context.contextId, scope, writeEpoch, onInvalid],
  );
  useEffect(() => {
    if (!revoke) return;
    const timer = setTimeout(
      () =>
        void inspect({
          action: "revoke",
          scope,
          writeEpoch,
          context: {
            contextId: context.contextId,
            freshnessToken: context.freshnessToken,
          },
          decision: { objectId: target.id, revision: target.revision },
        }),
      0,
    );
    return () => clearTimeout(timer);
  }, [
    revoke,
    inspect,
    scope,
    writeEpoch,
    context.contextId,
    context.freshnessToken,
    target.id,
    target.revision,
  ]);
  const options = candidates.filter(
    (r) =>
      r.id !== target.id &&
      r.payload.kind === "entity" &&
      target.payload.kind === "entity" &&
      r.payload.entityType === target.payload.entityType,
  );
  const ready =
    !!preview &&
    !loading &&
    !busy &&
    acknowledged &&
    !!statement.trim() &&
    (revoke || !!relation);
  return (
    <form
      className="native-task native-future-review native-identity-review"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || !preview) return;
        const base = {
          scope,
          writeEpoch,
          context: {
            contextId: context.contextId,
            freshnessToken: context.freshnessToken,
          },
          statement,
          idempotencyKey: crypto.randomUUID(),
        };
        if (revoke && preview.decision)
          void onSubmit({
            ...base,
            action: "revoke",
            decision: {
              objectId: preview.decision.id,
              revision: preview.decision.revision,
            },
          });
        else if (relation)
          void onSubmit({
            ...base,
            action: "relate",
            relation,
            members: preview.members.map((m) => ({
              objectId: m.id,
              revision: m.revision,
            })) as [MemoryRef, MemoryRef],
          });
      }}
    >
      <span className="native-eyebrow">对照原文 / 明确本人判断</span>
      <h3>{revoke ? "撤销这项身份决定" : "核对两处记录的身份"}</h3>
      <p className="muted">
        只核对当前范围的身份关系，不改变责任、完成情况或对方同意。
      </p>
      {!revoke && (
        <>
          <p>
            <strong>记录甲：{name(target)}</strong> · 记录版本 {target.revision}
          </p>
          <label>
            选择记录乙
            <select
              required
              value={second}
              disabled={busy}
              onChange={(e) => {
                const id = e.target.value;
                setSecond(id);
                setPreview(null);
                setRelation("");
                setStatement("");
                setAcknowledged(false);
                ++generation.current;
                const other = options.find((r) => r.id === id);
                if (!other) {
                  setLoading(false);
                  return;
                }
                void inspect({
                  action: "relate",
                  scope,
                  writeEpoch,
                  context: {
                    contextId: context.contextId,
                    freshnessToken: context.freshnessToken,
                  },
                  members: [
                    { objectId: target.id, revision: target.revision },
                    { objectId: other.id, revision: other.revision },
                  ],
                });
              }}
            >
              <option value="">请明确选择另一处记录</option>
              {options.map((r, i) => {
                const covered = context.selectedRefs.some(
                  (s) => s.objectId === r.id && s.revision === r.revision,
                );
                return (
                  <option key={r.id} value={r.id} disabled={!covered}>
                    {name(r)} · 本页记录 {i + 1} · 版本 {r.revision}
                    {covered ? "" : "（本次读取未覆盖）"}
                  </option>
                );
              })}
            </select>
          </label>
          <p className="muted">
            这里只列当前页同类型记录。没有合适项时，可翻到下一页；不会把同名或唯一显示项默认当作同一对象。
          </p>
        </>
      )}
      {loading && <p role="status">正在核验两处记录的当前原文…</p>}
      {preview && (
        <>
          <div className="native-review-grid native-identity-sources">
            {preview.members.map((member, i) => (
              <article key={member.id}>
                <span className="native-eyebrow">
                  {i === 0 ? "记录甲" : "记录乙"} · 版本 {member.revision}
                </span>
                <h4>{name(member)}</h4>
                {preview.sources
                  .find((s) => s.target.objectId === member.id)
                  ?.quotes.map((q, n) => (
                    <blockquote key={n}>
                      <p>{q.quote}</p>
                      <small>原文版本 {q.revision}</small>
                    </blockquote>
                  ))}
              </article>
            ))}
          </div>
          {revoke && preview.decision?.payload.kind === "identity_decision" && (
            <div className="native-notice">
              <p>
                原决定：本人认为
                {preview.decision.payload.relation === "same_as"
                  ? "指向同一对象"
                  : "不是同一对象"}{" "}
                · 决定版本 {preview.decision.revision}
              </p>
              <p>{preview.decision.payload.value}</p>
              <p>
                撤销会使依赖此决定的判断退出。它不会删除原文，也不会恢复旧错误身份组。
              </p>
            </div>
          )}
          {revoke && preview.decision && (
            <details>
              <summary>查看此决定的本人表达依据</summary>
              {preview.sources
                .find((s) => s.target.objectId === preview.decision?.id)
                ?.quotes.map((q, i) => (
                  <blockquote key={i}>
                    <p>{q.quote}</p>
                    <small>原文版本 {q.revision}</small>
                  </blockquote>
                ))}
            </details>
          )}
          {!revoke && (
            <label>
              这两处记录的关系
              <select
                required
                value={relation}
                disabled={busy}
                onChange={(e) => {
                  setRelation(e.target.value as typeof relation);
                  setAcknowledged(false);
                }}
              >
                <option value="">仍不确定时请取消</option>
                <option value="same_as">是同一个人物 / 项目</option>
                <option value="different_from">不是同一个人物 / 项目</option>
              </select>
            </label>
          )}
          <label>
            {revoke ? "撤销说明" : "核对说明"}
            <textarea
              required
              rows={3}
              maxLength={2000}
              disabled={busy}
              value={statement}
              onChange={(e) => setStatement(e.target.value)}
              placeholder="说明你依据什么作出这项身份判断。"
            />
          </label>
          <label className="native-check">
            <input
              type="checkbox"
              required
              disabled={busy}
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            {revoke
              ? "我明确撤销上述指定身份决定；不恢复旧错误判断。"
              : "我已对照两处原文，明确选择了身份关系；不确认其他事实。"}
          </label>
        </>
      )}
      <div className="native-actions">
        <button className="primary" disabled={!ready}>
          {revoke ? "撤销这项决定" : "保存身份核对"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </form>
  );
}
