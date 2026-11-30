"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type { InspectFutureHandover } from "../shared/future-handover";
import type {
  AcceptanceSupportChoices,
  AcceptanceSupportChoice,
  AcceptanceSupportReviewResult,
  AcceptanceSupportCommand,
  AcceptanceSupportRegistration,
  AcceptanceSupportOriginal,
} from "../shared/acceptance-support";
import {
  currentSupportChoices,
  currentSupportOriginal,
  currentAcceptanceSupportReview,
  supportChoiceKey,
  supportRegistrationLocated,
  supportRegistrationRejected,
} from "../shared/acceptance-support-review";
import { receiptOriginalText } from "../shared/handover-acceptance";
import { workspaceApi as api, WorkspaceApiError } from "./workspace-api";
function SupportTerms({ record }: { record: MemoryRecord }) {
  if (record.payload.kind !== "future_item" || !record.payload.terms)
    return null;
  const p = record.payload,
    t = p.terms!;
  return (
    <>
      <p>交付物：{t.deliverable || "未明确"}</p>
      <p>完成标准：{t.completionCriterion || "未明确"}</p>
      <p>到期时间：{p.dueAt || "未明确"}</p>
      <p>
        现实轮次：{t.occurrenceStatus === "unresolved" ? "未决" : t.occurrence}
      </p>
      <p>
        承诺性质：
        {
          {
            intention: "意向",
            plan: "计划",
            commitment: "承诺",
            expectation: "要求声明",
            unresolved: "未决",
          }[t.strength]
        }
      </p>
      <p>
        变更约定：
        {
          {
            self: "本人可调整",
            agreement_required: "需要另行同意",
            unresolved: "尚未明确",
          }[t.changeAuthority]
        }
      </p>
      <p>
        完成依据：
        {t.completionEvidence === "verified_receipt"
          ? "受信回执"
          : t.completionEvidence === "user_report"
            ? "本人报告"
            : "未决"}
      </p>
    </>
  );
}
export default function NativeAcceptanceSupport({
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
  onPending: (command: AcceptanceSupportCommand) => void;
  onLocated: (
    result: AcceptanceSupportRegistration,
    command: AcceptanceSupportCommand,
  ) => Promise<void>;
  onRejected: (command: AcceptanceSupportCommand, message: string) => void;
}) {
  const basis =
    target.payload.kind === "future_item"
      ? target.payload.terms?.handoverBasis
      : undefined;
  const input = useMemo<InspectFutureHandover | null>(
    () =>
      basis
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
        : null,
    [
      basis,
      scope,
      writeEpoch,
      target.id,
      target.revision,
      context.contextId,
      context.freshnessToken,
    ],
  );
  const [choices, setChoices] = useState<AcceptanceSupportChoice[] | null>(
      null,
    ),
    [selected, setSelected] = useState(""),
    [review, setReview] = useState<AcceptanceSupportReviewResult | null>(null),
    [raw, setRaw] = useState(""),
    [comparison, setComparison] = useState<
      AcceptanceSupportOriginal["comparison"] | null
    >(null),
    [ack, setAck] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const generation = useRef(0),
    controller = useRef<AbortController | null>(null),
    working = useRef(false),
    form = useRef<HTMLFormElement>(null);
  const discard = useCallback(() => {
    ++generation.current;
    controller.current?.abort();
  }, []);
  const invalidate = useCallback(() => {
    discard();
    setReview(null);
    setAck(false);
    setError("");
    setNotice("");
  }, [discard]);
  const load = useCallback(async () => {
    if (!input || busy || working.current) return;
    invalidate();
    setChoices(null);
    setSelected("");
    setComparison(null);
    setRaw("");
    working.current = true;
    setPending(true);
    const id = generation.current,
      abort = new AbortController();
    controller.current = abort;
    try {
      const r = await api<AcceptanceSupportChoices>(
        "/v2/workspace/business-sources/acceptance-support-effects",
        "POST",
        { input },
        abort.signal,
      );
      if (id !== generation.current) return;
      if (!currentSupportChoices(r, input))
        throw Error("已有承接清单不完整或当前读取已变化，请重新读取。");
      setChoices(r.effects);
    } catch (e) {
      if (id === generation.current)
        setError(e instanceof Error ? e.message : "未能读取已有承接。");
    } finally {
      working.current = false;
      setPending(false);
    }
  }, [input, busy, invalidate]);
  useEffect(() => {
    const timer = setTimeout(() => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      void load();
    }, 0);
    return () => {
      clearTimeout(timer);
      discard();
    };
  }, [load, discard]);
  const deadline = review?.validUntil ? Date.parse(review.validUntil) : null;
  useEffect(() => {
    if (deadline === null) return;
    const expire = () => {
      if (Date.now() >= deadline) {
        invalidate();
        setNotice("本次预览已到期，请重新核对。承诺与原始沿革保持不变。");
      }
    };
    const timer = setTimeout(expire, Math.max(0, deadline - Date.now()));
    window.addEventListener("focus", expire);
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", expire);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [deadline, invalidate]);
  const choice = choices?.find((c) => supportChoiceKey(c) === selected),
    p = review?.preview ?? comparison;
  const readOriginal = useCallback(async () => {
    if (!input || !choice || busy || working.current) return;
    invalidate();
    setComparison(null);
    setRaw("");
    working.current = true;
    setPending(true);
    const id = generation.current,
      abort = new AbortController();
    controller.current = abort;
    try {
      const r = await api<AcceptanceSupportOriginal>(
        "/v2/workspace/business-sources/acceptance-support-original",
        "POST",
        { input, future: choice.future },
        abort.signal,
      );
      if (id !== generation.current) return;
      if (!currentSupportOriginal(r, input, choice))
        throw Error("原文对照或选择已变化，请重新读取。");
      const text = receiptOriginalText(r.comparison.originalBase64);
      if (!text) throw Error("缺少完整原签名正文。");
      setComparison(r.comparison);
      setRaw(text);
    } catch (e) {
      if (id === generation.current)
        setError(e instanceof Error ? e.message : "原文对照未完成。");
    } finally {
      working.current = false;
      setPending(false);
    }
  }, [input, choice, busy, invalidate]);
  useEffect(() => {
    const timer = setTimeout(() => void readOriginal(), 0);
    return () => {
      clearTimeout(timer);
      discard();
    };
  }, [readOriginal, discard]);
  async function preview() {
    if (!input || !choice || busy || working.current) return;
    invalidate();
    working.current = true;
    setPending(true);
    const id = generation.current,
      abort = new AbortController();
    controller.current = abort;
    try {
      const r = await api<AcceptanceSupportReviewResult>(
        "/v2/workspace/business-sources/review-acceptance-support",
        "POST",
        {
          input,
          effect: "review_existing_acceptance_support",
          future: choice.future,
        },
        abort.signal,
      );
      if (id !== generation.current) return;
      if (
        !currentAcceptanceSupportReview(r, input, choice, Date.now()) ||
        !r.preview
      )
        throw Error(
          "当前依据不足、预览已到期或所选承接已变化，请重新读取后核对。",
        );
      const text = receiptOriginalText(r.preview.originalBase64);
      if (!text) throw Error("缺少完整原签名正文。");
      setRaw(text);
      setReview(r);
    } catch (e) {
      if (id === generation.current)
        setError(e instanceof Error ? e.message : "核对未完成。");
    } finally {
      working.current = false;
      setPending(false);
    }
  }
  return (
    <form
      ref={form}
      className="native-review native-acceptance"
      onSubmit={async (e) => {
        e.preventDefault();
        if (
          !input ||
          !choice ||
          !review ||
          !ack ||
          busy ||
          working.current ||
          !raw
        )
          return;
        if (
          !currentAcceptanceSupportReview(review, input, choice, Date.now())
        ) {
          invalidate();
          setNotice("预览已到期或选择已变化，请重新核对。");
          return;
        }
        const command: AcceptanceSupportCommand = {
          input,
          future: choice.future,
          effect: "register_existing_acceptance_support",
          idempotencyKey: crypto.randomUUID(),
        };
        // Keep this exact command outside this panel before any registration request can leave.
        try {
          onPending(command);
        } catch (e) {
          setError(
            e instanceof Error ? e.message : "本次命令未能保存，未发送登记。",
          );
          return;
        }
        discard();
        setReview(null);
        setAck(false);
        working.current = true;
        setPending(true);
        try {
          const r = await api<AcceptanceSupportRegistration>(
            "/v2/workspace/business-sources/register-acceptance-support",
            "POST",
            command,
          );
          if (supportRegistrationRejected(r)) {
            onRejected(
              command,
              "当前来源或条件未成立，本次未登记支撑。请重新读取后核对；原承诺与首次期限保持。",
            );
            return;
          }
          if (!supportRegistrationLocated(r))
            throw Error(
              "尚未确认登记结果。请在下方按原命令核对历史，系统不会自动再次登记。",
            );
          await onLocated(r, command);
        } catch (e) {
          if (
            e instanceof WorkspaceApiError &&
            [400, 401, 403, 409, 413, 422].includes(e.status)
          ) {
            onRejected(
              command,
              `本次登记已被拒绝：${e.message} 请重新读取后核对。`,
            );
            return;
          }
          setError(
            e instanceof Error
              ? e.message
              : "登记结果尚未确认，请核对本次历史。",
          );
        } finally {
          working.current = false;
          setPending(false);
        }
      }}
    >
      <span className="native-eyebrow">已有承接 · 当前支撑</span>
      <h3>重新核对已有承接</h3>
      <p>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "原事项"}
      </p>
      <p className="muted">
        承接沿革保留。只有重新核对来源后，才能为已有承接登记本次短期支撑；不会再创建一项义务。
      </p>
      <label>
        要核对的已有承接
        <select
          value={selected}
          disabled={busy || pending || !choices}
          onChange={(e) => {
            invalidate();
            setComparison(null);
            setRaw("");
            setSelected(e.target.value);
          }}
        >
          <option value="">请选择准确的承接记录</option>
          {choices?.map((c) => (
            <option key={supportChoiceKey(c)} value={supportChoiceKey(c)}>
              {c.subject} · 接受时间 {c.acceptedAt} · {c.future.objectId}
            </option>
          ))}
        </select>
      </label>
      {choices?.length === 0 && (
        <p role="status">
          当前原事项没有可完整对照的已有承接。请先核对原事项及来源；不能从名字或旧快照补选。
        </p>
      )}
      {choice && (
        <p role="status">
          {choice.support === "historical_effect_not_current"
            ? "历史已登记，当前支撑已到期或退出。"
            : choice.support === "first_window_current"
              ? "首次支撑窗口尚在，暂不登记新支撑。"
              : "已有独立当前支撑；再次登记会独立重核，并让旧资格退出。"}{" "}
          原责任是否另有解除须看最新原事项，本次不作解除判断。
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={busy || pending}
          onClick={() => void load()}
        >
          重新读取完整清单
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy || pending || !choice}
          onClick={() => void readOriginal()}
        >
          重新读取历史原文
        </button>
        <button
          type="button"
          disabled={
            busy ||
            pending ||
            !choice ||
            !comparison ||
            !raw ||
            choice.support === "first_window_current"
          }
          onClick={() => void preview()}
        >
          {pending ? "正在核对…" : "核对原文与当前来源"}
        </button>
      </div>
      {p && (
        <>
          <div className="native-acceptance-comparison">
            <section>
              <span className="native-eyebrow">原事项</span>
              <h4>
                {p.originalResponsible.payload.kind === "entity"
                  ? p.originalResponsible.payload.label
                  : "原责任主体"}
              </h4>
              <p>
                {p.original.payload.kind === "future_item"
                  ? p.original.payload.value
                  : ""}
              </p>
              <SupportTerms record={p.original} />
            </section>
            <section>
              <span className="native-eyebrow">已接受的独立义务</span>
              <h4>
                {p.member.payload.kind === "entity"
                  ? p.member.payload.label
                  : "准确接手成员"}
              </h4>
              <p>
                {p.future.payload.kind === "future_item"
                  ? p.future.payload.value
                  : ""}
              </p>
              <SupportTerms record={p.future} />
              <p>历史接受时间：{choice?.acceptedAt}</p>
              <p>报告有效时间：{choice?.effectiveAt}</p>
            </section>
          </div>
          <p>
            首次支撑：{choice?.firstEvidenceWindow.observedAt} 至{" "}
            {choice?.firstEvidenceWindow.validUntil}，原期限保持。
          </p>
          <details>
            <summary>完整原责任、条款与主体差异依据</summary>
            <pre className="source-quote native-receipt-original">
              {JSON.stringify(
                {
                  original: p.original,
                  future: p.future,
                  event: p.event,
                  member: p.member,
                  originalResponsible: p.originalResponsible,
                  differentDecision: p.differentDecision,
                },
                null,
                2,
              )}
            </pre>
          </details>
          <details open>
            <summary>完整原签名正文</summary>
            <pre className="source-quote native-receipt-original">{raw}</pre>
          </details>
          <details>
            <summary>全部原文依据</summary>
            {p.sources.map((s, i) => (
              <blockquote className="source-quote" key={i}>
                {s.quote}
                <small>
                  {s.captureId} · 版本 {s.revision}
                </small>
              </blockquote>
            ))}
          </details>
          <p className="muted">
            {review?.preview
              ? `当前预览截至 ${review.validUntil}，尚未登记。确认后会另一次完整核验。`
              : "这是历史原文对照，尚未核验当前来源，不能据此登记。读完后再核对当前来源。"}
            不解除或完成原事项，也不授予行动权限。
          </p>
          {review?.preview && (
            <label>
              <input
                type="checkbox"
                checked={ack}
                disabled={busy || pending}
                onChange={(e) => setAck(e.target.checked)}
              />
              为这一已有承接登记本次短期支撑
            </label>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="actions">
        <button
          type="submit"
          disabled={busy || pending || !review?.preview || !ack || !raw}
        >
          重新核验并登记本次支撑
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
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
export function NativeSupportRegistrationHistory({
  command,
  onLocated,
}: {
  command: AcceptanceSupportCommand;
  onLocated: (
    r: AcceptanceSupportRegistration,
    command: AcceptanceSupportCommand,
  ) => Promise<void>;
}) {
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState("");
  return (
    <section className="native-review" role="status">
      <h3>核对这次支撑登记的结果</h3>
      <p>
        正在登记或结果尚未确认。保留同一命令，只查询历史，不重新登记；请先完成本次核对再发起另一登记。
      </p>
      <button
        className="secondary"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            const r = await api<AcceptanceSupportRegistration>(
              "/v2/workspace/business-sources/acceptance-support-registration-history",
              "POST",
              command,
            );
            if (!supportRegistrationLocated(r)) {
              setMessage(
                "暂未定位到登记历史，原请求仍可能在途。请稍后再次只读核对，不会换新命令重试。",
              );
              return;
            }
            await onLocated(r, command);
          } catch (e) {
            setMessage(
              e instanceof Error ? e.message : "暂时不能核对，请保留本次命令。",
            );
          } finally {
            setPending(false);
          }
        }}
      >
        只查询本次登记历史
      </button>
      <p>{message}</p>
      <details>
        <summary>本次准确命令定位</summary>
        <p>
          范围 {command.input.scope} · {command.idempotencyKey} ·{" "}
          {command.future.objectId} · 版本 {command.future.revision}
        </p>
      </details>
    </section>
  );
}
