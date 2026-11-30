"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CaptureRecord,
  MemoryRecord,
  PublishedContext,
} from "../shared/context-layer";
import type {
  ExactMention,
  MentionBindingRequest,
  MentionInspectionRequest,
  MentionReview,
} from "../shared/mentions";
import { mentionOccurrences, selectedText } from "../shared/mention-selection";
import { workspaceApi as api } from "./workspace-api";
export type MentionEditorTarget =
  | { action: "bind"; capture: CaptureRecord }
  | { action: "correct" | "revoke"; binding: MemoryRecord };
const name = (r: MemoryRecord) =>
  r.payload.kind === "entity" ? r.payload.label : "对象";
export default function NativeMentions({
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
  target: MentionEditorTarget;
  candidates: MemoryRecord[];
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onInvalid: (message: string) => void;
  onSubmit: (input: MentionBindingRequest) => Promise<void>;
}) {
  const [chosen, setChosen] = useState<ExactMention | null>(null),
    [query, setQuery] = useState(""),
    [entityType, setEntityType] = useState<"person" | "project">("person"),
    [object, setObject] = useState(""),
    [statement, setStatement] = useState(""),
    [acknowledged, setAcknowledged] = useState(false),
    [preview, setPreview] = useState<MentionReview | null>(null),
    [loading, setLoading] = useState(target.action !== "bind"),
    [selectionError, setSelectionError] = useState("");
  const editor = useRef<HTMLFormElement>(null);
  const original = useRef<HTMLSpanElement>(null),
    alive = useRef(true),
    generation = useRef(0);
  useEffect(() => {
    alive.current = true;
    editor.current?.scrollIntoView({ block: "start" });
    return () => {
      alive.current = false;
    };
  }, []);
  const binding =
    target.action !== "bind" &&
    target.binding.payload.kind === "mention_binding"
      ? target.binding
      : undefined;
  const prior =
    binding?.payload.kind === "mention_binding" ? binding.payload : null;
  const category = prior?.entityType ?? entityType;
  const options = candidates.filter(
    (r) =>
      r.payload.kind === "entity" &&
      r.payload.entityType === category &&
      (target.action !== "correct" || r.id !== prior?.target.objectId),
  );
  const reset = () => {
    generation.current++;
    setPreview(null);
    setLoading(false);
    setStatement("");
    setAcknowledged(false);
  };
  const inspect = useCallback(
    async (request: MentionInspectionRequest) => {
      const seq = ++generation.current;
      setPreview(null);
      setLoading(true);
      setStatement("");
      setAcknowledged(false);
      try {
        const data = await api<MentionReview>(
          "/v2/workspace/mentions/inspect",
          "POST",
          request,
        );
        if (!alive.current || seq !== generation.current) return;
        const wanted =
          request.action === "bind"
            ? request.target
            : request.action === "correct"
              ? request.target
              : undefined;
        if (
          data.policyVersion !== "mention-owner-review-1" ||
          data.action !== request.action ||
          data.contextId !== context.contextId ||
          data.scope !== scope ||
          data.writeEpoch !== writeEpoch ||
          (wanted &&
            (data.target.id !== wanted.objectId ||
              data.target.revision !== wanted.revision)) ||
          (request.action !== "bind" &&
            (data.binding?.id !== request.binding.objectId ||
              data.binding.revision !== request.binding.revision)) ||
          (request.action === "bind" &&
            (data.mention.captureId !== request.mention.captureId ||
              data.mention.revision !== request.mention.revision ||
              data.mention.quote !== request.mention.quote ||
              data.mention.textRange.start !==
                request.mention.textRange.start ||
              data.mention.textRange.end !== request.mention.textRange.end)) ||
          data.source.captureId !== data.mention.captureId ||
          data.source.revision !== data.mention.revision ||
          data.source.text.slice(
            data.mention.textRange.start - data.source.start,
            data.mention.textRange.end - data.source.start,
          ) !== data.mention.quote
        )
          throw Error("预览已变化，请重新读取后核对。");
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
    if (target.action === "bind") return;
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
          binding: {
            objectId: target.binding.id,
            revision: target.binding.revision,
          },
        }),
      0,
    );
    return () => clearTimeout(timer);
  }, [
    target,
    inspect,
    scope,
    writeEpoch,
    context.contextId,
    context.freshnessToken,
  ]);
  const pick = (selection: ReturnType<typeof selectedText>) => {
    reset();
    setObject("");
    setSelectionError("");
    if (target.action !== "bind" || !selection) {
      setChosen(null);
      setSelectionError("请选择这份原文中的完整片段。");
      return;
    }
    setChosen({
      ...selection,
      captureId: target.capture.id,
      revision: target.capture.revision,
    });
  };
  function browserSelection() {
    if (target.action !== "bind") return;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    const range = selection.getRangeAt(0),
      node = original.current?.firstChild;
    if (
      !node ||
      range.startContainer !== node ||
      range.endContainer !== node ||
      node.textContent !== target.capture.data.text
    )
      return;
    if (range.collapsed) return;
    pick(
      selectedText(
        target.capture.data.text,
        range.startOffset,
        range.endOffset,
      ),
    );
  }
  const matches =
    target.action === "bind"
      ? mentionOccurrences(target.capture.data.text, query)
      : { matches: [], truncated: false };
  const ready =
    !!preview &&
    preview.action === target.action &&
    !busy &&
    !loading &&
    acknowledged &&
    !!statement.trim();
  return (
    <form
      ref={editor}
      tabIndex={-1}
      className="native-task native-future-review native-mention-review"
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
        const reference = {
          type: "member_ref" as const,
          objectId: preview.target.id,
          revision: preview.target.revision,
        };
        if (target.action === "bind")
          void onSubmit({
            ...base,
            action: "bind",
            mention: preview.mention,
            entityType: preview.entityType,
            target: reference,
          });
        else if (preview.binding)
          void onSubmit(
            target.action === "correct"
              ? {
                  ...base,
                  action: "correct",
                  binding: {
                    objectId: preview.binding.id,
                    revision: preview.binding.revision,
                  },
                  target: reference,
                }
              : {
                  ...base,
                  action: "revoke",
                  binding: {
                    objectId: preview.binding.id,
                    revision: preview.binding.revision,
                  },
                },
          );
      }}
    >
      <span className="native-eyebrow">选中原文 / 只决定这一处指代</span>
      <h3>
        {target.action === "bind"
          ? "核对这处原文指向谁"
          : target.action === "correct"
            ? "更正这一处的指代"
            : "撤销这一处的指代"}
      </h3>
      <p className="muted">
        保留原文和其他记录。这次核对不转移责任，也不合并人物或项目身份。
      </p>
      {target.action === "bind" && (
        <>
          <p>
            来源版本 {target.capture.revision} ·
            在下方选中原文片段，或查找后明确选择其中一处。
          </p>
          <div
            className="native-mention-original"
            tabIndex={0}
            onMouseUp={browserSelection}
            onKeyUp={browserSelection}
            aria-label="选取原文片段"
          >
            <span ref={original}>{target.capture.data.text}</span>
          </div>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onMouseDown={(e) => e.preventDefault()}
            onClick={browserSelection}
          >
            使用选中的原文
          </button>
          <label>
            查找原文片段
            <input
              value={query}
              maxLength={300}
              disabled={busy}
              onChange={(e) => {
                reset();
                setQuery(e.target.value);
                setChosen(null);
                setObject("");
                setSelectionError("");
              }}
              placeholder="输入原文中的名字或片段，再明确选择哪一处"
            />
          </label>
          {!!query.trim() && (
            <div
              className="native-mention-matches"
              aria-label="原文中的匹配位置"
            >
              {matches.matches.map((m, i) => (
                <button
                  type="button"
                  className="secondary"
                  key={m.textRange.start}
                  disabled={busy}
                  onClick={() => pick(m)}
                  aria-pressed={
                    chosen?.textRange.start === m.textRange.start &&
                    chosen.textRange.end === m.textRange.end
                  }
                >
                  <strong>第 {i + 1} 处</strong>
                  <span>
                    {target.capture.data.text.slice(
                      Math.max(0, m.textRange.start - 35),
                      m.textRange.start,
                    )}
                    <mark>{m.quote}</mark>
                    {target.capture.data.text.slice(
                      m.textRange.end,
                      m.textRange.end + 35,
                    )}
                  </span>
                </button>
              ))}
              {!matches.matches.length && (
                <p className="muted">
                  原文中没有完全一致的片段，请保留原始字句再查找。
                </p>
              )}
              {matches.truncated && (
                <p className="muted">
                  还有更多位置；当前仅列出前32处，请输入更完整的片段缩小范围。
                </p>
              )}
            </div>
          )}
          {chosen && (
            <p className="native-mention-chosen">
              已选原文：“{chosen.quote}” · 来源版本 {chosen.revision}
              ，只核对这一处。
            </p>
          )}
          {selectionError && <p role="alert">{selectionError}</p>}
          <label>
            片段提到的是
            <select
              value={entityType}
              disabled={busy}
              onChange={(e) => {
                reset();
                setEntityType(e.target.value as "person" | "project");
                setObject("");
              }}
            >
              <option value="person">人物</option>
              <option value="project">项目</option>
            </select>
          </label>
        </>
      )}
      {target.action !== "revoke" && (
        <label>
          明确选择{target.action === "correct" ? "新的" : ""}指代对象
          <select
            value={object}
            disabled={busy || (target.action === "bind" && !chosen)}
            onChange={(e) => {
              reset();
              setObject(e.target.value);
              if (!e.target.value) return;
              const r = options.find((x) => x.id === e.target.value);
              if (!r) return;
              const base = {
                  scope,
                  writeEpoch,
                  context: {
                    contextId: context.contextId,
                    freshnessToken: context.freshnessToken,
                  },
                },
                member = {
                  type: "member_ref" as const,
                  objectId: r.id,
                  revision: r.revision,
                };
              if (target.action === "bind" && chosen)
                void inspect({
                  ...base,
                  action: "bind",
                  mention: chosen,
                  entityType,
                  target: member,
                });
              else if (target.action === "correct")
                void inspect({
                  ...base,
                  action: "correct",
                  binding: {
                    objectId: target.binding.id,
                    revision: target.binding.revision,
                  },
                  target: member,
                });
            }}
          >
            <option value="">选择具体记录，不按名字默认配对</option>
            {options.map((r, i) => (
              <option
                key={r.id}
                value={r.id}
                disabled={
                  !context.selectedRefs.some(
                    (s) => s.objectId === r.id && s.revision === r.revision,
                  )
                }
              >
                记录 {i + 1} · {name(r)} · 版本 {r.revision}
                {!context.selectedRefs.some(
                  (s) => s.objectId === r.id && s.revision === r.revision,
                )
                  ? "（本次读取未覆盖）"
                  : ""}
              </option>
            ))}
          </select>
          <small>
            只列当前页同类型对象；没有合适对象时先取消并选择相应范围或页面，不自动认定唯一候选。
          </small>
        </label>
      )}
      {loading && <p aria-live="polite">正在核对准确位置和对象原文…</p>}
      {preview && (
        <>
          <div className="native-mention-preview">
            <span className="native-eyebrow">
              来源版本 {preview.source.revision} · 选中的具体位置
            </span>
            <blockquote>
              {preview.source.text.slice(
                0,
                preview.mention.textRange.start - preview.source.start,
              )}
              <mark>{preview.mention.quote}</mark>
              {preview.source.text.slice(
                preview.mention.textRange.end - preview.source.start,
              )}
            </blockquote>
          </div>
          {preview.binding && (
            <p>
              原指代记录版本 {preview.binding.revision} · 原对象：
              {preview.priorTarget
                ? name(preview.priorTarget)
                : name(preview.target)}
            </p>
          )}
          <div className="native-identity-sources">
            {preview.priorTarget && preview.action === "correct" && (
              <article>
                <h4>原对象：{name(preview.priorTarget)}</h4>
                {preview.priorTargetSources?.map((s, i) => (
                  <blockquote key={i}>
                    <small>原文版本 {s.revision}</small>
                    <p>{s.quote}</p>
                  </blockquote>
                ))}
              </article>
            )}
            <article>
              <h4>
                {preview.action === "revoke" ? "此处原来指向" : "明确指向"}：
                {name(preview.target)}
              </h4>
              {preview.targetSources.map((s, i) => (
                <blockquote key={i}>
                  <small>对象依据 · 原文版本 {s.revision}</small>
                  <p>{s.quote}</p>
                </blockquote>
              ))}
            </article>
          </div>
          {target.action === "revoke" && (
            <p>
              只撤销这一项指代。其他位置、原始对象和独立事实保留，也不会恢复此前的旧目标。
            </p>
          )}
          {preview.action !== target.action && (
            <p className="muted">
              先对照原文及原对象，再明确选择新的指代对象。
            </p>
          )}
          {preview.action === target.action && (
            <>
              <label>
                本人说明
                <textarea
                  rows={3}
                  maxLength={2000}
                  required
                  disabled={busy}
                  value={statement}
                  onChange={(e) => setStatement(e.target.value)}
                  placeholder="说明为何这一处指向该对象，或为何更正、撤销。"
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
                我确认核对的是高亮的这一处，按本人报告保存。
              </label>
            </>
          )}
        </>
      )}
      <div className="native-actions">
        <button className="primary" disabled={!ready}>
          {target.action === "revoke"
            ? "确认撤销这处指代"
            : target.action === "correct"
              ? "保存这处指代更正"
              : "保存这处指代"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          取消核对
        </button>
      </div>
    </form>
  );
}
