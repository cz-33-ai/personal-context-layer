"use client";
import { sameGroupReference } from "../shared/identity";
import { useEffect, useRef, useState } from "react";
import type { PublishedContext, MemoryRecord } from "../shared/context-layer";
import type {
  GroupUseChoice,
  GroupUseRequest,
  GroupUseReview,
} from "../shared/group-use";
import { workspaceApi as api } from "./workspace-api";
const name = (r: MemoryRecord) =>
  r.payload.kind === "entity"
    ? r.payload.label
    : r.payload.kind === "event"
      ? r.payload.title
      : r.payload.subject;
export default function NativeGroupUse({
  target,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
  onInvalid,
  onChoose,
  onSubmit,
}: {
  target: GroupUseChoice;
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onInvalid: (message: string) => void;
  onChoose: (target: GroupUseChoice) => void;
  onSubmit: (input: GroupUseRequest) => Promise<void>;
}) {
  const [preview, setPreview] = useState<GroupUseReview | null>(null),
    [loading, setLoading] = useState(true),
    [statement, setStatement] = useState(""),
    [acknowledged, setAcknowledged] = useState(false);
  const alive = useRef(true),
    form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    alive.current = true;
    const timer = setTimeout(async () => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      try {
        const data = await api<GroupUseReview>(
          "/v2/workspace/group-uses/inspect",
          "POST",
          {
            ...target,
            scope,
            writeEpoch,
            context: {
              contextId: context.contextId,
              freshnessToken: context.freshnessToken,
            },
          },
        );
        if (!alive.current) return;
        if (
          data.policyVersion !== "group-owner-review-1" ||
          data.contextId !== context.contextId ||
          data.scope !== scope ||
          data.writeEpoch !== writeEpoch ||
          data.action !== target.action ||
          data.reference.scope !== scope ||
          data.members.length !== data.reference.members.length ||
          data.decisions.length !== data.reference.decisions.length ||
          (target.action === "register" &&
            !sameGroupReference(data.reference, target.reference)) ||
          (target.action === "withdraw" &&
            (data.use?.id !== target.use.objectId ||
              data.use.revision !== target.use.revision)) ||
          [...data.members, ...data.decisions].some(
            (r, i) =>
              r.id !==
                [...data.reference.members, ...data.reference.decisions][i]
                  ?.objectId ||
              r.revision !==
                [...data.reference.members, ...data.reference.decisions][i]
                  ?.revision,
          )
        )
          throw Error("完整组或使用版本已变化，请重新读取。");
        setPreview(data);
      } catch (error) {
        if (alive.current) onInvalid((error as Error).message);
      } finally {
        if (alive.current) setLoading(false);
      }
    }, 0);
    return () => {
      clearTimeout(timer);
      alive.current = false;
    };
  }, [
    target,
    scope,
    writeEpoch,
    context.contextId,
    context.freshnessToken,
    onInvalid,
  ]);
  const existing = target.action === "register" && !!preview?.use;
  const ready =
    !!preview &&
    !loading &&
    !busy &&
    !existing &&
    acknowledged &&
    !!statement.trim();
  const evidenceKeys = preview
    ? [
        ...new Set(
          preview.sources.flatMap((s) =>
            s.quotes.map((q) => JSON.stringify(q)),
          ),
        ),
      ]
    : [];
  const quotes = (record: MemoryRecord) =>
    preview?.sources
      .find(
        (s) =>
          s.target.objectId === record.id &&
          s.target.revision === record.revision,
      )
      ?.quotes.map((q) => (
        <blockquote key={JSON.stringify(q)}>
          <p>{q.quote}</p>
          <small>
            来源 {evidenceKeys.indexOf(JSON.stringify(q)) + 1} · 原文版本{" "}
            {q.revision}
          </small>
        </blockquote>
      ));
  return (
    <form
      ref={form}
      className="native-task native-future-review native-group-review"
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
        void onSubmit(
          target.action === "register"
            ? { ...base, action: "register", reference: preview.reference }
            : { ...base, action: "withdraw", use: target.use },
        );
      }}
    >
      <span className="native-eyebrow">完整组对照 / 本人明确选择</span>
      <h3>
        {target.action === "withdraw"
          ? "撤销这条组使用"
          : "核对这一完整组的使用"}
      </h3>
      <p className="muted">
        仅限当前范围。保存的是这些来源记录作为一组的可用性；责任、本人身份、对方同意和完成情况仍需逐项核对。
      </p>
      {loading && <p role="status">正在核验完整成员与全部支撑决定…</p>}
      {preview && (
        <>
          <p>
            <strong>
              完整成员：{preview.members.length} 条记录 · 支撑决定：
              {preview.decisions.length} 条
            </strong>
          </p>
          <p className="muted">
            原始记录分别保留。相同来源编号表示同一份依据，重复出现不会变成多份独立证据。
          </p>
          <div className="native-review-grid native-identity-sources">
            {preview.members.map((m, i) => (
              <article key={m.id}>
                <span className="native-eyebrow">
                  成员记录 {i + 1} · 版本 {m.revision}
                </span>
                <h4>{name(m)}</h4>
                {quotes(m)}
              </article>
            ))}
          </div>
          <details className="native-group-support" open>
            <summary>全部支撑决定与原文</summary>
            {preview.decisions.map((d, i) => (
              <article key={d.id}>
                <h4>
                  支撑决定 {i + 1} · 版本 {d.revision}
                </h4>
                <p>
                  {d.payload.kind === "identity_decision"
                    ? d.payload.value
                    : "身份决定"}
                </p>
                <p className="muted">本人报告，未独立核验。</p>
                {quotes(d)}
              </article>
            ))}
          </details>
          {preview.use && (
            <div className="native-notice">
              <p>当前活动使用 · 版本 {preview.use.revision}</p>
              <p>
                {preview.use.payload.kind === "group_use"
                  ? preview.use.payload.value
                  : ""}
              </p>
              {target.action === "withdraw" ? (
                <p>
                  撤销后，依赖这条使用的旧判断立即退出。原成员、身份决定和独立事实保留；组恢复也不会复活这条旧使用。
                </p>
              ) : (
                <>
                  <p>这组已有活动使用，无需重复登记。</p>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      onChoose({
                        action: "withdraw",
                        use: {
                          objectId: preview.use!.id,
                          revision: preview.use!.revision,
                        },
                      })
                    }
                  >
                    核对这条使用的撤销
                  </button>
                </>
              )}
            </div>
          )}
          {!existing && (
            <>
              <label>
                本人说明
                <textarea
                  required
                  maxLength={2000}
                  value={statement}
                  disabled={busy}
                  onChange={(e) => {
                    setStatement(e.target.value);
                    setAcknowledged(false);
                  }}
                  placeholder={
                    target.action === "withdraw"
                      ? "说明为何退出这条组使用"
                      : "说明为何采用这组来源记录"
                  }
                />
              </label>
              <label className="native-check">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  disabled={busy}
                  onChange={(e) => setAcknowledged(e.target.checked)}
                />
                我已核对完整成员和全部支撑决定；这次操作仅限该组使用，不确认责任或完成。
              </label>
            </>
          )}
        </>
      )}
      <div className="native-form-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
        {!existing && (
          <button type="submit" disabled={!ready}>
            {target.action === "withdraw"
              ? "确认撤销这条组使用"
              : "确认登记这组使用"}
          </button>
        )}
      </div>
    </form>
  );
}
