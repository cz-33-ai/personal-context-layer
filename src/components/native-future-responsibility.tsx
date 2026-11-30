"use client";
import { sameGroupReference } from "../shared/identity";
import { useEffect, useRef, useState } from "react";
import type {
  EvidenceRef,
  MemoryRecord,
  PublishedContext,
} from "../shared/context-layer";
import type {
  FutureResponsibilityReview,
  ReviewFutureResponsibility,
} from "../shared/future-responsibility";
import { workspaceApi as api } from "./workspace-api";
const ref = (r: MemoryRecord) => ({ objectId: r.id, revision: r.revision });
const label = (r: MemoryRecord) =>
  r.payload.kind === "entity"
    ? r.payload.label
    : r.payload.kind === "event"
      ? r.payload.title
      : r.payload.subject;
export default function NativeFutureResponsibility({
  target,
  records,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
  onInvalid,
  onSubmit,
}: {
  target: MemoryRecord;
  records: MemoryRecord[];
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onInvalid: (message: string) => void;
  onSubmit: (input: ReviewFutureResponsibility) => Promise<void>;
}) {
  const [mentionId, setMentionId] = useState(""),
    [mode, setMode] = useState<"" | "member" | "group">(""),
    [groupId, setGroupId] = useState(""),
    [preview, setPreview] = useState<FutureResponsibilityReview | null>(null),
    [statement, setStatement] = useState(""),
    [acknowledged, setAcknowledged] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const covered = (r: { objectId: string; revision: number }) =>
    context.selectedRefs.some(
      (s) => s.objectId === r.objectId && s.revision === r.revision,
    );
  const candidates = records.filter(
    (r) =>
      r.scope === scope &&
      r.dependenciesValid &&
      !r.superseded &&
      covered(ref(r)) &&
      r.payload.kind === "mention_binding" &&
      r.payload.status === "active" &&
      r.payload.entityType === "person" &&
      covered(r.payload.target),
  );
  const selectedMention = candidates.find((r) => r.id === mentionId);
  const member =
    selectedMention?.payload.kind === "mention_binding"
      ? selectedMention.payload.target
      : null;
  const groups = records.filter(
    (r) =>
      r.scope === scope &&
      r.dependenciesValid &&
      !r.superseded &&
      covered(ref(r)) &&
      r.payload.kind === "group_use" &&
      r.payload.status === "active" &&
      member &&
      r.payload.reference.members.some(
        (m) => m.objectId === member.objectId && m.revision === member.revision,
      ) &&
      [...r.payload.reference.members, ...r.payload.reference.decisions].every(
        covered,
      ),
  );
  const selectedGroup = groups.find((r) => r.id === groupId);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (!selectedMention || !mode || (mode === "group" && !selectedGroup))
        return;
      setLoading(true);
      try {
        const result = await api<FutureResponsibilityReview>(
          "/v2/workspace/future-responsibility/inspect",
          "POST",
          {
            scope,
            writeEpoch,
            context: {
              contextId: context.contextId,
              freshnessToken: context.freshnessToken,
            },
            target: ref(target),
            mention: ref(selectedMention),
            ...(mode === "group" ? { groupUse: ref(selectedGroup!) } : {}),
          },
        );
        if (!alive) return;
        const binding =
          selectedMention.payload.kind === "mention_binding"
            ? selectedMention.payload
            : null;
        const group =
          selectedGroup?.payload.kind === "group_use"
            ? selectedGroup.payload
            : null;
        const expectedGroup = group?.reference;
        if (
          !binding ||
          result.policyVersion !== "future-responsibility-1" ||
          result.scope !== scope ||
          result.writeEpoch !== writeEpoch ||
          result.contextId !== context.contextId ||
          result.target.id !== target.id ||
          result.target.revision !== target.revision ||
          result.binding.id !== selectedMention.id ||
          result.binding.revision !== selectedMention.revision ||
          result.member.id !== binding.target.objectId ||
          result.member.revision !== binding.target.revision ||
          JSON.stringify(result.mention) !== JSON.stringify(binding.mention) ||
          result.source.captureId !== binding.mention.captureId ||
          result.source.revision !== binding.mention.revision ||
          result.source.text.slice(
            result.mention.textRange.start - result.source.start,
            result.mention.textRange.end - result.source.start,
          ) !== result.mention.quote ||
          (mode === "member" && result.group) ||
          (mode === "group" &&
            (!result.group ||
              result.group.use?.id !== selectedGroup?.id ||
              result.group.use?.revision !== selectedGroup?.revision ||
              !sameGroupReference(result.group.reference, expectedGroup) ||
              result.group.members.length !== expectedGroup?.members.length ||
              result.group.decisions.length !==
                expectedGroup.decisions.length ||
              [...result.group.members, ...result.group.decisions].some(
                (r, i) =>
                  r.id !==
                    [...expectedGroup.members, ...expectedGroup.decisions][i]
                      ?.objectId ||
                  r.revision !==
                    [...expectedGroup.members, ...expectedGroup.decisions][i]
                      ?.revision,
              )))
        )
          throw Error("原文、事项或完整组版本已变化，请重新读取。");
        setError("");
        setPreview(result);
      } catch (e) {
        if (alive) {
          setPreview(null);
          setError((e as Error).message);
        }
      } finally {
        if (alive) setLoading(false);
      }
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [
    selectedMention,
    selectedGroup,
    mode,
    scope,
    writeEpoch,
    context,
    target,
  ]);
  function resetPreview() {
    setPreview(null);
    setAcknowledged(false);
    setLoading(false);
    setError("");
  }
  const sources = preview
    ? [
        ...preview.memberSources,
        ...(preview.group?.sources.flatMap((s) => s.quotes) ?? []),
      ]
    : [];
  const sourceKeys = [
    ...new Set([
      ...(preview
        ? [`${preview.mention.captureId}@${preview.mention.revision}`]
        : []),
      ...sources.map((q) => `${q.captureId}@${q.revision}`),
    ]),
  ];
  const quotes = (values: EvidenceRef[]) =>
    values.map((q) => (
      <blockquote key={JSON.stringify(q)}>
        <p>{q.quote}</p>
        <small>
          来源 {sourceKeys.indexOf(`${q.captureId}@${q.revision}`) + 1} ·
          原文版本 {q.revision}
        </small>
      </blockquote>
    ));
  const ready =
    !!preview &&
    !!selectedMention &&
    !!mode &&
    !loading &&
    !busy &&
    acknowledged &&
    !!statement.trim();
  return (
    <form
      ref={form}
      className="native-task native-future-review native-responsibility-review"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || !preview || !selectedMention) return;
        void onSubmit({
          assessment: "clarify_interpretation",
          scope,
          writeEpoch,
          context: {
            contextId: context.contextId,
            freshnessToken: context.freshnessToken,
          },
          target: ref(target),
          mention: ref(selectedMention),
          ...(mode === "group" ? { groupUse: ref(selectedGroup!) } : {}),
          statement,
          idempotencyKey: crypto.randomUUID(),
        });
      }}
    >
      <span className="native-eyebrow">责任 / 原文对照</span>
      <h3>核对“{label(target)}”的责任理解</h3>
      <p className="muted">
        只更正这项记录中的责任解释。现实接手、原责任解除、本人身份、对方同意和完成情况仍需分别核实。
      </p>
      <p className="muted">
        只列出本页已读的依据，并非全范围清单。需要其他记录时，请取消并翻页后重新读取。
      </p>
      <label>
        这项原文里的哪一处人物提及？
        <select
          value={mentionId}
          disabled={busy}
          onChange={(e) => {
            resetPreview();
            setMentionId(e.target.value);
            setMode("");
            setGroupId("");
          }}
        >
          <option value="">明确选择已核对的原文指代</option>
          {candidates.map((r, i) => (
            <option key={r.id} value={r.id}>
              {r.payload.kind === "mention_binding"
                ? `提及 ${i + 1}：“${r.payload.mention.quote}” · 原文版本 ${r.payload.mention.revision} · 位置 ${r.payload.mention.textRange.start}–${r.payload.mention.textRange.end}`
                : ""}
            </option>
          ))}
        </select>
      </label>
      {!candidates.length && (
        <p className="muted">
          本页没有可用的人物指代。先在原文里选择准确位置并核对指代，再回来核对这项责任。
        </p>
      )}
      {selectedMention && (
        <label>
          此次责任解释指向什么？
          <select
            value={mode}
            disabled={busy}
            onChange={(e) => {
              resetPreview();
              setMode(e.target.value as typeof mode);
              setGroupId("");
            }}
          >
            <option value="">明确选择解释范围</option>
            <option value="member">这处指代的来源人物</option>
            <option value="group">已核对的完整组，成员归属仍未决</option>
          </select>
        </label>
      )}
      {mode === "group" && (
        <label>
          哪一条已核对的完整组使用？
          <select
            value={groupId}
            disabled={busy}
            onChange={(e) => {
              resetPreview();
              setGroupId(e.target.value);
            }}
          >
            <option value="">明确选择准确当前组使用</option>
            {groups.map((r, i) => (
              <option value={r.id} key={r.id}>
                {r.payload.kind === "group_use"
                  ? `组使用 ${i + 1} · ${r.payload.reference.members.length}条成员 / ${r.payload.reference.decisions.length}条支撑 · 版本${r.revision} · ${r.payload.value}`
                  : ""}
              </option>
            ))}
          </select>
          {!groups.length && (
            <span className="muted">
              本页没有覆盖该人物的完整活动组使用。先核对并登记准确完整组，再重新读取。
            </span>
          )}
        </label>
      )}
      {loading && <p role="status">正在核验事项、原文位置与准确依据…</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              onInvalid("请重新读取当前约束，再选择准确原文与责任依据。")
            }
          >
            重新读取后核对
          </button>
        </div>
      )}
      {preview && (
        <>
          <section className="native-responsibility-source">
            <h4>事项原文的准确位置</h4>
            <p className="muted">
              来源{" "}
              {sourceKeys.indexOf(
                `${preview.mention.captureId}@${preview.mention.revision}`,
              ) + 1}{" "}
              · 原文版本{preview.mention.revision}
            </p>
            <pre className="native-mention-excerpt">
              {preview.source.text.slice(
                0,
                preview.mention.textRange.start - preview.source.start,
              )}
              <mark>{preview.mention.quote}</mark>
              {preview.source.text.slice(
                preview.mention.textRange.end - preview.source.start,
              )}
            </pre>
            <details>
              <summary>查看原始定位</summary>
              <p>
                原文字符位置{preview.mention.textRange.start}–
                {preview.mention.textRange.end}
                （原始UTF-16，结束位置不包含在内），指代核对版本
                {preview.binding.revision}。
              </p>
            </details>
          </section>
          <section>
            <h4>这处指代的来源人物：{label(preview.member)}</h4>
            {quotes(preview.memberSources)}
          </section>
          {preview.group && (
            <section className="native-group-review">
              <h4>
                完整组：{preview.group.members.length}条成员 ·{" "}
                {preview.group.decisions.length}条支撑
              </h4>
              <p className="muted">
                组使用版本{preview.group.use?.revision}
                。相同来源编号仍是同一份依据；组级责任不会复制给成员。
              </p>
              <div className="native-review-grid native-identity-sources">
                {preview.group.members.map((r, i) => (
                  <article key={r.id}>
                    <span className="native-eyebrow">
                      成员记录{i + 1} · 版本{r.revision}
                    </span>
                    <h4>{label(r)}</h4>
                    {quotes(
                      preview.group!.sources.find(
                        (s) =>
                          s.target.objectId === r.id &&
                          s.target.revision === r.revision,
                      )?.quotes ?? [],
                    )}
                  </article>
                ))}
              </div>
              <details className="native-group-support" open>
                <summary>全部支撑决定与原文</summary>
                {preview.group.decisions.map((r, i) => (
                  <article key={r.id}>
                    <h4>
                      支撑决定{i + 1} · 版本{r.revision}
                    </h4>
                    <p>
                      {r.payload.kind === "identity_decision"
                        ? r.payload.value
                        : label(r)}
                    </p>
                    {quotes(
                      preview.group!.sources.find(
                        (s) =>
                          s.target.objectId === r.id &&
                          s.target.revision === r.revision,
                      )?.quotes ?? [],
                    )}
                  </article>
                ))}
              </details>
            </section>
          )}
          <p>
            <strong>
              保存后的责任解释：
              {mode === "group"
                ? "完整组，成员归属待核对"
                : "此处原文明确指代的来源人物，未确认本人身份"}
              。
            </strong>
            变更权威和完成证据仍待核实。
          </p>
          <label>
            本人说明
            <textarea
              value={statement}
              maxLength={2000}
              required
              disabled={busy}
              onChange={(e) => {
                setStatement(e.target.value);
                setAcknowledged(false);
              }}
            />
          </label>
          <label className="native-check">
            <input
              type="checkbox"
              checked={acknowledged}
              disabled={busy}
              onChange={(e) => setAcknowledged(e.target.checked)}
            />
            我已对照准确原文与以上完整依据，只纠正这项责任的记录理解。
          </label>
        </>
      )}
      <div className="native-form-actions">
        <button className="primary" type="submit" disabled={!ready}>
          保存责任理解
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
