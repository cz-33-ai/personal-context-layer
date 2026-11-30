"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type {
  FutureHandoverReview,
  InspectFutureHandover,
} from "../shared/future-handover";
import {
  acceptanceExplanation,
  originalReceiptBase64,
  receiptOriginalText,
  type AcceptancePreview,
  type AcceptanceSourceList,
} from "../shared/handover-acceptance";
import { workspaceApi as api } from "./workspace-api";
const label = (m: MemoryRecord | undefined) =>
  m?.payload.kind === "entity" ? m.payload.label : "准确来源人物";
export default function NativeHandoverAcceptance({
  target,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
  onSubmit,
}: {
  target: MemoryRecord;
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (
    sourceId: string,
    input: InspectFutureHandover,
    idempotencyKey: string,
  ) => Promise<void>;
}) {
  const form = useRef<HTMLFormElement>(null),
    generation = useRef(0),
    working = useRef(false),
    commandKey = useRef("");
  const [list, setList] = useState<AcceptanceSourceList | null>(null),
    [local, setLocal] = useState<FutureHandoverReview | null>(null),
    [selected, setSelected] = useState(""),
    [original, setOriginal] = useState(""),
    [paste, setPaste] = useState(""),
    [result, setResult] = useState<AcceptancePreview | null>(null),
    [ack, setAck] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const basis =
    target.payload.kind === "future_item"
      ? target.payload.terms?.handoverBasis
      : undefined;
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
  const frameKey = `${scope}:${target.id}:${target.revision}:${basis?.member.objectId}:${basis?.member.revision}:${context.contextId}:${writeEpoch}`;
  const invalidate = useCallback(() => {
    ++generation.current;
  }, []);
  function clearReview() {
    ++generation.current;
    setResult(null);
    setAck(false);
    setError("");
    setNotice("");
    commandKey.current = crypto.randomUUID();
  }
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (!basis) return;
      const frame = {
        scope,
        writeEpoch,
        target: { objectId: target.id, revision: target.revision },
        member: basis.member,
        context: {
          contextId: context.contextId,
          freshnessToken: context.freshnessToken,
        },
      };
      try {
        const [l, p] = await Promise.all([
          api<AcceptanceSourceList>(
            "/v2/workspace/business-sources/acceptance-sources",
            "POST",
            { input: frame },
          ),
          api<FutureHandoverReview>(
            "/v2/workspace/future-handover/inspect",
            "POST",
            frame,
          ),
        ]);
        if (!alive) return;
        if (
          !l.complete ||
          l.contextId !== context.contextId ||
          l.writeEpoch !== writeEpoch ||
          l.scope !== scope ||
          l.target.objectId !== target.id ||
          l.target.revision !== target.revision ||
          l.member.objectId !== basis.member.objectId ||
          l.member.revision !== basis.member.revision
        )
          throw Error("来源清单已变化，请重新读取。");
        setList(l);
        setLocal(p);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "来源未能读取");
      }
    }, 0);
    return () => {
      alive = false;
      invalidate();
      clearTimeout(timer);
    };
  }, [basis, target, context, scope, writeEpoch, invalidate]);
  useEffect(() => {
    if (!selected) return;
    let alive = true;
    const request = generation.current;
    void api<{ originalBase64: string }>(
      `/v2/workspace/business-sources/${selected}`,
    )
      .then((r) => {
        if (alive && generation.current === request)
          setOriginal(receiptOriginalText(r.originalBase64));
      })
      .catch((e) => {
        if (alive && generation.current === request) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [selected, frameKey]);
  const deadline = result?.validUntil ? Date.parse(result.validUntil) : null;
  useEffect(() => {
    if (deadline === null) return;
    const expire = () => {
      if (Date.now() >= deadline) {
        ++generation.current;
        setResult(null);
        setAck(false);
        setNotice(
          "本次核验窗口已结束，原文仍可查看。请重新核验后再确认；原义务保留。",
        );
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
  }, [deadline]);
  const choice = list?.sources.find((s) => s.sourceId === selected),
    reviewed = result?.status === "reviewed" ? result.preview : undefined;
  const ready =
    input &&
    selected &&
    reviewed &&
    ack &&
    deadline !== null &&
    !busy &&
    !pending &&
    !error;
  async function check() {
    if (!input || !selected || working.current || busy) return;
    clearReview();
    const request = generation.current;
    working.current = true;
    setPending(true);
    try {
      const r = await api<AcceptancePreview>(
        `/v2/workspace/business-sources/${selected}/preview-acceptance`,
        "POST",
        { input },
      );
      if (request !== generation.current) return;
      if (r.status !== "reviewed") {
        setNotice(acceptanceExplanation(r.reason));
        return;
      }
      const p = r.preview;
      if (
        !p ||
        !r.validUntil ||
        Date.parse(r.validUntil) <= Date.now() ||
        p.sourceId !== selected ||
        p.input.context.contextId !== context.contextId ||
        p.input.writeEpoch !== writeEpoch ||
        p.target.id !== target.id ||
        p.target.revision !== target.revision ||
        p.member.id !== input.member.objectId ||
        p.member.revision !== input.member.revision ||
        !p.sources.length
      )
        throw Error("当前核验已结束或版本不一致，请重新读取。");
      setResult(r);
    } catch (e) {
      if (request === generation.current)
        setError(e instanceof Error ? e.message : "当前核验未完成");
    } finally {
      working.current = false;
      setPending(false);
    }
  }
  async function saveOriginal() {
    if (!input || working.current || busy) return;
    clearReview();
    setSelected("");
    setOriginal("");
    working.current = true;
    setPending(true);
    const request = generation.current;
    try {
      const r = await api<{ status: string; reason?: string }>(
        "/v2/workspace/business-sources",
        "POST",
        { input, originalBase64: originalReceiptBase64(paste) },
      );
      if (request !== generation.current) return;
      if (!["stored", "already_stored"].includes(r.status)) {
        setNotice(acceptanceExplanation(r.reason));
        return;
      }
      const l = await api<AcceptanceSourceList>(
        "/v2/workspace/business-sources/acceptance-sources",
        "POST",
        { input },
      );
      if (request !== generation.current) return;
      setList(l);
      setNotice(
        "完整原始凭据已保存。请明确选择该凭据并查看原文，再核验当前条件；尚未登记接手。",
      );
    } catch (e) {
      if (request === generation.current)
        setError(e instanceof Error ? e.message : "凭据未能保存");
    } finally {
      working.current = false;
      setPending(false);
    }
  }
  const t =
    target.payload.kind === "future_item" ? target.payload.terms : undefined;
  return (
    <form
      ref={form}
      className="native-task native-future-review native-acceptance"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && input) void onSubmit(selected, input, commandKey.current);
      }}
    >
      <span className="native-eyebrow">准确来源 / 独立新义务</span>
      <h3>登记来源声明的接手</h3>
      <p>
        这次只增加独立新义务，原责任仍保留。不会解除或完成原事项，也不替整个组承诺。
      </p>
      <div className="native-acceptance-comparison">
        <section>
          <span className="native-eyebrow">原义务 · 保留</span>
          <h4>
            {target.payload.kind === "future_item"
              ? target.payload.subject
              : "所选事项"}
          </h4>
          <p>
            原责任：
            {reviewed
              ? label(reviewed.originalResponsible)
              : "沿用当前事项的准确责任记录"}
          </p>
          <p>原标准：{t?.completionCriterion || "仍未明确"}</p>
        </section>
        <section>
          <span className="native-eyebrow">将新增 · 独立义务</span>
          <h4>{local ? label(local.member) : "报告指定的准确人物"}</h4>
          <p>交付物：{t?.deliverable || "仍未明确"}</p>
          <p>有效时间：{basis?.effectiveAt || "仍未明确"}</p>
          <p>日期和标准沿用原事项；变更权威及完成证据仍待核对。</p>
        </section>
      </div>
      <label>
        选择这项准确版本的完整凭据
        <select
          value={selected}
          disabled={pending || busy || !list}
          onChange={(e) => {
            clearReview();
            setSelected(e.target.value);
            setOriginal("");
          }}
        >
          <option value="">请选择凭据，不默认使用第一份或最近一份</option>
          {list?.sources.map((s, i) => (
            <option key={s.sourceId} value={s.sourceId}>
              凭据 {i + 1} · {s.issuerId} ·{" "}
              {new Date(s.effectiveAt).toLocaleString("zh-CN")}{" "}
              {s.status === "consumed" || s.status === "related_history"
                ? "· 已有承接沿革"
                : ""}
            </option>
          ))}
        </select>
      </label>
      {list && !list.sources.length && (
        <p className="muted">
          这项准确版本尚无完整业务凭据，可在下方保存来源提供的原始凭据。
        </p>
      )}
      {original && (
        <details open>
          <summary>先对照完整原签名凭据（历史材料，不授当前资格）</summary>
          <pre className="source-quote native-receipt-original">{original}</pre>
        </details>
      )}
      {local && (
        <details>
          <summary>事项与拟接手人物的原文</summary>
          {local.sources.map((s, i) => (
            <div className="source-quote" key={i}>
              <p>{s.quote}</p>
              <small>
                版本 {s.revision}
                {s.textRange
                  ? ` · 原始位置 ${s.textRange.start}–${s.textRange.end}`
                  : ""}
              </small>
            </div>
          ))}
        </details>
      )}
      <details
        onToggle={() => {
          setAck(false);
        }}
      >
        <summary>保存新的完整原始凭据</summary>
        <p className="muted">
          主动粘贴来源提供的整份业务凭据，最多16
          KiB。保存原文不会登记接手或安装来源信任。
        </p>
        <label>
          完整业务凭据
          <textarea
            value={paste}
            maxLength={32768}
            disabled={pending || busy}
            onChange={(e) => {
              clearReview();
              setSelected("");
              setOriginal("");
              setPaste(e.target.value);
            }}
          />
        </label>
        <button
          type="button"
          className="secondary"
          disabled={!paste.trim() || pending || busy}
          onClick={() => void saveOriginal()}
        >
          保存完整凭据
        </button>
      </details>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button
        type="button"
        className="secondary"
        disabled={
          !selected ||
          !original ||
          !input ||
          pending ||
          busy ||
          choice?.status === "consumed" ||
          choice?.status === "related_history"
        }
        onClick={() => void check()}
      >
        {pending ? "正在核验当前条件…" : "核验当前接手条件"}
      </button>
      {(choice?.status === "consumed" ||
        choice?.status === "related_history") && (
        <p>
          这份凭据已登记接手。当前支撑过期不表示现实承诺取消，不会重复生成义务。
        </p>
      )}
      {reviewed && (
        <>
          <p role="status">
            当前来源已声明准确人物接受独立新义务；原义务完整保留。未独立核实外部业务事实。
          </p>
          <details open>
            <summary>完整不同主体依据与原文对照</summary>
            {reviewed.sources.map((s, i) => (
              <div className="source-quote" key={i}>
                <p>{s.quote}</p>
                <small>
                  来源版本 {s.revision}
                  {s.textRange
                    ? ` · 原始位置 ${s.textRange.start}–${s.textRange.end}`
                    : ""}
                </small>
              </div>
            ))}
          </details>
          <details>
            <summary>准确版本与来源核验细节</summary>
            <p>
              范围 {scope} · 写入版本 {writeEpoch} · 读取 {context.contextId}
            </p>
            <p>
              原事项 {target.id} · 版本 {target.revision}
            </p>
            <p>
              拟接手人物 {reviewed.member.id} · 版本 {reviewed.member.revision}
            </p>
            <p>
              不同主体决定 {reviewed.differentDecision.id} · 版本{" "}
              {reviewed.differentDecision.revision}
            </p>
            <p>
              来源 {reviewed.issuerId} · 来源内接手主体 {reviewed.principalId}
            </p>
            <p>原字节摘要 {reviewed.originalDigest}</p>
            <p>
              本次核验截止{" "}
              {new Date(result!.validUntil!).toLocaleString("zh-CN")}
            </p>
          </details>
        </>
      )}
      <label className="checkbox">
        <input
          type="checkbox"
          checked={ack}
          disabled={!reviewed || pending || busy}
          onChange={(e) => setAck(e.target.checked)}
        />
        我已对照准确原文和不同主体依据，只登记独立新义务；原责任保留。
      </label>
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={pending || busy}
          onClick={onCancel}
        >
          取消
        </button>
        <button disabled={!ready}>确认登记独立新义务</button>
      </div>
      <p className="muted">
        确认时会独立重新核验。登记后的当前来源支撑有短有效窗口，之后需另行核对，不自动取消现实承诺。
      </p>
    </form>
  );
}
