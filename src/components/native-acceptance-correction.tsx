"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type { InspectFutureHandover } from "../shared/future-handover";
import type {
  AcceptanceSupportChoices,
  AcceptanceSupportChoice,
  AcceptanceSupportOriginal,
} from "../shared/acceptance-support";
import {
  currentSupportChoices,
  currentSupportOriginal,
  supportChoiceKey,
} from "../shared/acceptance-support-review";
import type {
  AcceptanceCorrectionReview,
  AcceptanceCorrectionComparison,
} from "../shared/acceptance-correction";
import type { RecordAcceptanceCorrection } from "../shared/acceptance-interpretation-correction";
import {
  correctionDraft,
  correctionExpected,
  correctionLabels,
  currentCorrectionComparison,
  currentCorrectionMembers,
  correctionLocated,
  type CorrectionField,
  type CorrectionLocated,
} from "../shared/acceptance-correction-workbench";
import { receiptOriginalText } from "../shared/handover-acceptance";
import { workspaceApi as api, WorkspaceApiError } from "./workspace-api";
type Draft = Partial<Record<CorrectionField, { mode: string; value: string }>>;
const enums = {
  strength: {
    plan: "计划",
    intention: "意向",
    commitment: "承诺",
    expectation: "要求声明",
    unresolved: "未决",
  },
  changeAuthority: {
    self: "本人可调整",
    agreement_required: "需要另行同意",
    unresolved: "未决",
  },
  completionEvidence: {
    user_report: "本人报告",
    verified_receipt: "受信回执",
    unresolved: "未决",
  },
};
const show = (value: unknown): string =>
  value === null || value === undefined
    ? "未明确"
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
export default function NativeAcceptanceCorrection({
  target,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
  onPending,
  onLocated,
  onRejected,
}: {
  target: MemoryRecord;
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onPending: (command: RecordAcceptanceCorrection) => void;
  onLocated: (
    result: CorrectionLocated,
    command: RecordAcceptanceCorrection,
  ) => Promise<void>;
  onRejected: (command: RecordAcceptanceCorrection, message: string) => void;
}) {
  const basis =
    target.payload.kind === "future_item"
      ? target.payload.terms?.handoverBasis
      : null;
  const input: InspectFutureHandover | null = basis
    ? {
        scope,
        writeEpoch,
        target: { objectId: target.id, revision: target.revision },
        member: basis.member,
        context: {
          contextId: context.contextId,
          freshnessToken: context.freshnessToken,
        },
      }
    : null;
  const [choices, setChoices] = useState<AcceptanceSupportChoice[] | null>(
      null,
    ),
    [selected, setSelected] = useState(""),
    [original, setOriginal] = useState<AcceptanceSupportOriginal | null>(null),
    [members, setMembers] = useState<MemoryRecord[] | null>(null),
    [draft, setDraft] = useState<Draft>({}),
    [statement, setStatement] = useState(""),
    [review, setReview] = useState<{
      result: AcceptanceCorrectionComparison;
      request: AcceptanceCorrectionReview;
      started: number;
    } | null>(null),
    [ack, setAck] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const generation = useRef(0),
    controller = useRef<AbortController | null>(null),
    working = useRef(false),
    alive = useRef(true);
  const choice = choices?.find((c) => supportChoiceKey(c) === selected);
  function invalidate() {
    generation.current++;
    controller.current?.abort();
    setReview(null);
    setAck(false);
    setError("");
  }
  const discard = useCallback(() => {
    generation.current++;
    controller.current?.abort();
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      discard();
    };
  }, [discard]);
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => {
      generation.current++;
      controller.current?.abort();
      setReview(null);
      setAck(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [busy]);
  useEffect(() => {
    if (!review) return;
    const end = Math.min(review.started + 10000, Date.parse(context.expiresAt));
    const expire = () => {
      if (Date.now() >= end || Date.now() < review.started) {
        setReview(null);
        setAck(false);
        setError("本次对照已到期，请重新比较；原文沿革保留。");
      }
    };
    const timer = setTimeout(expire, Math.max(0, end - Date.now()));
    window.addEventListener("focus", expire);
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", expire);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [review, context.expiresAt]);
  async function read(kind: "list" | "original" | "members" | "review") {
    if (!input || busy || working.current || (kind !== "list" && !choice))
      return;
    invalidate();
    if (kind === "list") {
      setChoices(null);
      setSelected("");
      setOriginal(null);
      setMembers(null);
      setDraft({});
      setStatement("");
    }
    if (kind === "original") {
      setOriginal(null);
      setMembers(null);
      setDraft({});
      setStatement("");
    }
    if (kind === "members") setMembers(null);
    working.current = true;
    setPending(true);
    const id = generation.current,
      abort = new AbortController(),
      started = Date.now();
    controller.current = abort;
    try {
      if (kind === "list") {
        const r = await api<AcceptanceSupportChoices>(
          "/v2/workspace/business-sources/acceptance-support-effects",
          "POST",
          { input },
          abort.signal,
        );
        if (id !== generation.current || !alive.current) return;
        if (!currentSupportChoices(r, input))
          throw Error("承接清单不完整或读取已变化，请重新读取。");
        setChoices(r.effects);
      } else if (kind === "original") {
        const r = await api<AcceptanceSupportOriginal>(
          "/v2/workspace/business-sources/acceptance-support-original",
          "POST",
          { input, future: choice!.future },
          abort.signal,
        );
        if (id !== generation.current || !alive.current) return;
        if (
          !currentSupportOriginal(r, input, choice!) ||
          r.comparison.future.superseded ||
          r.comparison.event.superseded ||
          !receiptOriginalText(r.comparison.originalBase64)
        )
          throw Error("原文不完整或解释已退出，不能继续保存。");
        setOriginal(r);
      } else if (kind === "members") {
        const request = { input, future: choice!.future };
        const r = await api<unknown>(
          "/v2/workspace/business-sources/acceptance-correction-members",
          "POST",
          request,
          abort.signal,
        );
        if (id !== generation.current || !alive.current) return;
        if (!currentCorrectionMembers(r, request, context))
          throw Error("人物清单不完整或当前读取已变化。");
        setMembers(r.members);
      } else {
        if (!original) throw Error("请先读取完整原文。");
        const changes = Object.entries(draft).map(([key, d]) => {
          const field = key as CorrectionField;
          if (!d.mode || (d.mode !== "unknown" && !d.value.trim()))
            throw Error(
              `请明确填写${correctionLabels[field]}；未明确须主动选择。`,
            );
          const proposed =
            d.mode === "unknown"
              ? null
              : field === "responsible"
                ? JSON.parse(d.value)
                : d.value;
          return {
            field,
            expected: correctionExpected(original.comparison.future, field),
            proposed,
          };
        });
        const request = correctionDraft({
          input,
          future: choice!.future,
          intent: "record_interpretation",
          changes,
          statement,
        } as AcceptanceCorrectionReview);
        const r = await api<unknown>(
          "/v2/workspace/business-sources/review-acceptance-correction",
          "POST",
          request,
          abort.signal,
        );
        if (id !== generation.current || !alive.current) return;
        if (
          !currentCorrectionComparison(
            r,
            request,
            original,
            choice!,
            context,
            started,
            Date.now(),
          )
        )
          throw Error("对照已到期、原文或拟值不一致，请重新读取后比较。");
        setReview({ result: r, request, started });
      }
    } catch (e) {
      if (alive.current && id === generation.current)
        setError(e instanceof Error ? e.message : "核对未完成。");
    } finally {
      working.current = false;
      if (alive.current) setPending(false);
    }
  }
  const raw =
    original && receiptOriginalText(original.comparison.originalBase64);
  return (
    <form
      className="native-review native-acceptance native-correction"
      onSubmit={async (e) => {
        e.preventDefault();
        if (
          !review ||
          !original ||
          !choice ||
          !ack ||
          busy ||
          working.current ||
          !currentCorrectionComparison(
            review.result,
            review.request,
            original,
            choice,
            context,
            review.started,
            Date.now(),
          )
        ) {
          invalidate();
          return;
        }
        const command: RecordAcceptanceCorrection = {
          ...review.request,
          intent: "record_interpretation",
          idempotencyKey: crypto.randomUUID(),
        };
        try {
          onPending(command);
        } catch (e) {
          setError(
            e instanceof Error ? e.message : "无法保留原命令，未发送保存。",
          );
          return;
        }
        invalidate();
        working.current = true;
        setPending(true);
        try {
          const r = await api<unknown>(
            "/v2/workspace/business-sources/record-acceptance-correction",
            "POST",
            command,
          );
          if (!correctionLocated(r))
            throw Error(
              "保存结果尚未确认，请在下方只读核对原命令，不会自动再次保存。",
            );
          await onLocated(r, command);
        } catch (e) {
          if (
            e instanceof WorkspaceApiError &&
            [400, 401, 403, 409, 413, 422].includes(e.status)
          ) {
            onRejected(
              command,
              `本次保存被拒绝：${e.message} 请重新读取后核对。`,
            );
            return;
          }
          if (alive.current)
            setError(
              e instanceof Error
                ? e.message
                : "结果尚未确认，请保留原命令核对历史。",
            );
        } finally {
          working.current = false;
          if (alive.current) setPending(false);
        }
      }}
    >
      <span className="native-eyebrow">承接记录 · 本人理解</span>
      <h3>纠正承接记录的理解</h3>
      <p>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "原事项"}
      </p>
      <p className="muted">
        只记录你认为哪里理解有误，并让旧解释退出使用。原承诺沿革保留；这不表示另一方同意新条款，也不取消、解除或完成现实承诺。
      </p>
      <button
        type="button"
        className="secondary"
        disabled={busy || pending}
        onClick={() => void read("list")}
      >
        读取完整承接清单
      </button>
      <label>
        要纠正的准确承接
        <select
          value={selected}
          disabled={busy || pending || !choices}
          onChange={(e) => {
            invalidate();
            setSelected(e.target.value);
            setOriginal(null);
            setMembers(null);
            setDraft({});
            setStatement("");
          }}
        >
          <option value="">请选择承接记录</option>
          {choices?.map((c) => (
            <option key={supportChoiceKey(c)} value={supportChoiceKey(c)}>
              {c.subject} · {c.acceptedAt} · {c.future.objectId}
            </option>
          ))}
        </select>
      </label>
      {choices?.length === 0 && (
        <p role="status">没有可完整对照的承接，不能从名字或旧快照补选。</p>
      )}
      {choice && (
        <>
          <p>
            {choice.support === "first_window_current"
              ? "首次支撑窗口尚在"
              : choice.support === "independent_support_current"
                ? "已有独立当前支撑"
                : "历史已登记，当前支撑已到期或退出"}
            。保存本人更正不续期。
          </p>
          <button
            type="button"
            className="secondary"
            disabled={busy || pending}
            onClick={() => void read("original")}
          >
            读取完整原文与条款
          </button>
        </>
      )}
      {original && raw && (
        <>
          <div className="native-acceptance-comparison">
            <section>
              <span className="native-eyebrow">原事项</span>
              <p>
                {original.comparison.original.payload.kind === "future_item"
                  ? original.comparison.original.payload.value
                  : ""}
              </p>
              <p>
                原责任：
                {original.comparison.originalResponsible.payload.kind ===
                "entity"
                  ? original.comparison.originalResponsible.payload.label
                  : "准确原责任主体"}
              </p>
            </section>
            <section>
              <span className="native-eyebrow">已接受的独立义务</span>
              <p>
                {original.comparison.future.payload.kind === "future_item"
                  ? original.comparison.future.payload.value
                  : ""}
              </p>
              <p>
                接手成员：
                {original.comparison.member.payload.kind === "entity"
                  ? original.comparison.member.payload.label
                  : "准确成员"}
              </p>
              <p>
                接受时间：{choice?.acceptedAt}；报告有效时间：
                {choice?.effectiveAt}
              </p>
            </section>
          </div>
          <p>
            首次支撑：{choice?.firstEvidenceWindow.observedAt} 至{" "}
            {choice?.firstEvidenceWindow.validUntil}，保持原期限。
          </p>
          <details open>
            <summary>完整原签名正文</summary>
            <pre className="source-quote native-receipt-original">{raw}</pre>
          </details>
          <details>
            <summary>完整条款、主体差异与全部原文依据</summary>
            <pre className="source-quote native-receipt-original">
              {JSON.stringify(original.comparison, null, 2)}
            </pre>
            {original.comparison.sources.map((s, i) => (
              <blockquote className="source-quote" key={i}>
                {s.quote}
                <small>
                  {s.captureId} · 版本{s.revision}
                </small>
              </blockquote>
            ))}
          </details>
          <fieldset disabled={busy || pending}>
            <legend>选择需要纠正理解的字段</legend>
            {(Object.keys(correctionLabels) as CorrectionField[]).map(
              (field) => {
                const d = draft[field],
                  options = enums[field as keyof typeof enums];
                return (
                  <section className="native-correction-field" key={field}>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!d}
                        onChange={(e) => {
                          invalidate();
                          setDraft((prior) => {
                            const next = { ...prior };
                            if (e.target.checked)
                              next[field] = { mode: "", value: "" };
                            else delete next[field];
                            return next;
                          });
                        }}
                      />
                      {correctionLabels[field]}
                    </label>
                    {d && (
                      <div className="native-acceptance-comparison">
                        <section>
                          <span className="native-eyebrow">原记录</span>
                          <p>
                            {show(
                              correctionExpected(
                                original.comparison.future,
                                field,
                              ),
                            )}
                          </p>
                        </section>
                        <section>
                          <label>
                            本人认为应为
                            {field === "responsible" ? (
                              <>
                                <button
                                  type="button"
                                  className="secondary"
                                  onClick={() => void read("members")}
                                >
                                  读取本次覆盖的完整人物清单
                                </button>
                                <select
                                  value={d.value}
                                  disabled={!members}
                                  onChange={(e) => {
                                    invalidate();
                                    setDraft((prior) => ({
                                      ...prior,
                                      [field]: {
                                        mode: "value",
                                        value: e.target.value,
                                      },
                                    }));
                                  }}
                                >
                                  <option value="">请选择准确人物版本</option>
                                  {members?.map((m) => (
                                    <option
                                      key={m.id}
                                      value={JSON.stringify({
                                        objectId: m.id,
                                        revision: m.revision,
                                      })}
                                    >
                                      {m.payload.kind === "entity"
                                        ? m.payload.label
                                        : "人物"}{" "}
                                      · {m.id} · 版本{m.revision}
                                    </option>
                                  ))}
                                </select>
                              </>
                            ) : options ? (
                              <select
                                value={d.value}
                                onChange={(e) => {
                                  invalidate();
                                  setDraft((prior) => ({
                                    ...prior,
                                    [field]: {
                                      mode: "value",
                                      value: e.target.value,
                                    },
                                  }));
                                }}
                              >
                                <option value="">请选择理解</option>
                                {Object.entries(options).map(([key, label]) => (
                                  <option value={key} key={key}>
                                    {label}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <>
                                <select
                                  value={d.mode}
                                  onChange={(e) => {
                                    invalidate();
                                    setDraft((prior) => ({
                                      ...prior,
                                      [field]: {
                                        mode: e.target.value,
                                        value: "",
                                      },
                                    }));
                                  }}
                                >
                                  <option value="">请选择填写方式</option>
                                  <option value="value">填写准确值</option>
                                  <option value="unknown">
                                    本人认为未明确
                                  </option>
                                </select>
                                {d.mode === "value" && (
                                  <input
                                    maxLength={field === "dueAt" ? 64 : 4000}
                                    placeholder={
                                      field === "dueAt"
                                        ? "2026-12-21T12:00:00+08:00（须含时区）"
                                        : "填写本人理解"
                                    }
                                    value={d.value}
                                    onChange={(e) => {
                                      invalidate();
                                      setDraft((prior) => ({
                                        ...prior,
                                        [field]: {
                                          ...d,
                                          value: e.target.value,
                                        },
                                      }));
                                    }}
                                  />
                                )}
                              </>
                            )}
                          </label>
                        </section>
                      </div>
                    )}
                  </section>
                );
              },
            )}
            <label>
              本人说明
              <textarea
                maxLength={2000}
                value={statement}
                placeholder="具体说明原记录哪里理解有误"
                onChange={(e) => {
                  invalidate();
                  setStatement(e.target.value);
                }}
              />
            </label>
          </fieldset>
          <p className="muted">
            保存前，本次字段与本人说明会暂存在本标签页，以便结果未知时核对原命令。不会自动重发；关闭标签页或清理存储可能丢失定位，空记录不证明未保存。
          </p>
          <button
            type="button"
            disabled={
              busy || pending || !Object.keys(draft).length || !statement.trim()
            }
            onClick={() => void read("review")}
          >
            {pending ? "正在核对…" : "逐项比较本人理解"}
          </button>
        </>
      )}
      {review && (
        <section aria-label="本次完整逐项对照">
          <h4>原记录与本人理解</h4>
          {review.request.changes.map((c) => (
            <div key={c.field} className="native-acceptance-comparison">
              <section>
                <strong>{correctionLabels[c.field]} · 原记录</strong>
                <p>{show(c.expected)}</p>
              </section>
              <section>
                <strong>本人理解</strong>
                <p>{show(c.proposed)}</p>
              </section>
            </div>
          ))}
          <p>{review.request.statement}</p>
          <p>
            仅本地原始材料比较，未重新认证外部来源，尚未保存。对照最多保留10秒；确认后另一次完整核对并保存。
          </p>
          <label>
            <input
              type="checkbox"
              checked={ack}
              disabled={busy || pending}
              onChange={(e) => setAck(e.target.checked)}
            />
            我确认只保存本人理解更正，让旧解释退出；现实承诺沿革保留。
          </label>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button type="submit" disabled={busy || pending || !review || !ack}>
          核对并保存本人更正
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            invalidate();
            onCancel();
          }}
        >
          取消
        </button>
      </div>
    </form>
  );
}
export function NativeCorrectionHistory({
  command,
  onLocated,
}: {
  command: RecordAcceptanceCorrection;
  onLocated: (
    r: CorrectionLocated,
    c: RecordAcceptanceCorrection,
  ) => Promise<void>;
}) {
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState("");
  return (
    <section className="native-review" role="status">
      <h3>核对本人更正的保存结果</h3>
      <p>
        保留原完整命令，只查询历史，不重新保存。未找到仍可能在途；登录或读取变化不会证明原保存失败。
      </p>
      <button
        className="secondary"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            const r = await api<unknown>(
              "/v2/workspace/business-sources/acceptance-correction-history",
              "POST",
              command,
            );
            if (!correctionLocated(r, true)) {
              setMessage(
                "尚未准确定位，原命令已保留。稍后可再次只读核对，不会更换命令重写。",
              );
              return;
            }
            await onLocated(r, command);
          } catch (e) {
            setMessage(
              e instanceof Error
                ? `${e.message} 原命令已保留，请恢复原入口后再核对。`
                : "暂时无法核对，原命令已保留。",
            );
          } finally {
            setPending(false);
          }
        }}
      >
        只查询本次更正历史
      </button>
      <p>{message}</p>
      <details>
        <summary>准确命令定位</summary>
        <p>
          范围 {command.input.scope} · {command.future.objectId} · 版本{" "}
          {command.future.revision} · {command.idempotencyKey}
        </p>
      </details>
    </section>
  );
}
