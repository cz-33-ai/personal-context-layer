"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type { FutureHandoverReview } from "../shared/future-handover";
import type {
  CheckHandoverEvidence,
  HandoverReceiptRecordResult,
} from "../shared/handover-evidence";
import {
  parseHandoverReceiptText,
  handoverEvidenceExplanation,
  handoverEvidenceDeadline,
} from "../shared/handover-receipt-file";
import { workspaceApi as api } from "./workspace-api";
export default function NativeHandoverEvidence({
  target,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
}: {
  target: MemoryRecord;
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
}) {
  const form = useRef<HTMLFormElement>(null),
    input = useRef<HTMLInputElement>(null),
    generation = useRef(0),
    working = useRef(false);
  const [preview, setPreview] = useState<FutureHandoverReview | null>(null),
    [receipt, setReceipt] = useState<CheckHandoverEvidence["receipt"] | null>(
      null,
    ),
    [filename, setFilename] = useState("");
  const [pasteMode, setPasteMode] = useState(false),
    [pasteText, setPasteText] = useState("");
  const [result, setResult] = useState<HandoverReceiptRecordResult | null>(
      null,
    ),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [ack, setAck] = useState(false),
    [pending, setPending] = useState(false);
  const invalidate = useCallback(() => {
    ++generation.current;
  }, []);
  const basis =
    target.payload.kind === "future_item"
      ? target.payload.terms?.handoverBasis
      : undefined;
  const frame = {
    scope,
    writeEpoch,
    target: { objectId: target.id, revision: target.revision },
    member: basis?.member,
    context: {
      contextId: context.contextId,
      freshnessToken: context.freshnessToken,
    },
  };
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (!basis) {
        setError("这项事项尚没有明确的接手报告。请先保存报告，再重新读取。");
        return;
      }
      try {
        const p = await api<FutureHandoverReview>(
          "/v2/workspace/future-handover/inspect",
          "POST",
          {
            scope,
            writeEpoch,
            target: { objectId: target.id, revision: target.revision },
            member: basis.member,
            context: {
              contextId: context.contextId,
              freshnessToken: context.freshnessToken,
            },
          },
        );
        if (!alive) return;
        if (
          p.policyVersion !== "future-handover-report-1" ||
          p.purpose !== "handover" ||
          p.target.id !== target.id ||
          p.target.revision !== target.revision ||
          p.member.id !== basis.member.objectId ||
          p.member.revision !== basis.member.revision ||
          p.writeEpoch !== writeEpoch ||
          !p.sources.length
        )
          throw Error("接手报告与当前来源不一致，请重新读取。");
        setPreview(p);
      } catch (e) {
        if (alive)
          setError(
            e instanceof Error ? e.message : "当前来源未能读取，请重试。",
          );
      }
    }, 0);
    return () => {
      alive = false;
      invalidate();
      clearTimeout(timer);
    };
  }, [basis, target, context, scope, writeEpoch, invalidate]);
  const deadline = handoverEvidenceDeadline(result);
  useEffect(() => {
    if (deadline === null) return;
    const expire = () => {
      if (Date.now() < deadline) return;
      invalidate();
      setResult(null);
      setAck(false);
      setNotice(
        "本次观察期限已结束。请获取当前凭据，再重新核验；原责任仍保留。",
      );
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
  function checkBinding(r: CheckHandoverEvidence["receipt"]) {
    if (
      r.payload.scope !== scope ||
      r.payload.target.objectId !== target.id ||
      r.payload.target.revision !== target.revision ||
      r.payload.effectiveAt !== basis?.effectiveAt ||
      (r.payload.acceptance &&
        (r.payload.acceptance.member.objectId !== basis?.member.objectId ||
          r.payload.acceptance.member.revision !== basis?.member.revision)) ||
      (r.payload.originalRelease &&
        r.payload.originalRelease.condition !== basis?.releaseCondition)
    )
      throw Error(
        "这份凭据不属于当前事项、报告人物或解除条件。请选择对应的来源凭据。",
      );
  }
  function clearEvidence() {
    invalidate();
    setReceipt(null);
    setResult(null);
    setAck(false);
    setError("");
    setNotice("");
    setFilename("");
    if (input.current) input.current.value = "";
  }
  function loadPaste() {
    clearEvidence();
    try {
      const r = parseHandoverReceiptText(pasteText);
      checkBinding(r);
      setReceipt(r);
      setFilename("来自来源服务的粘贴凭据");
      setPasteText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "凭据未能载入，请重新获取。");
    }
  }
  async function load(file: File | undefined) {
    const current = ++generation.current;
    setReceipt(null);
    setResult(null);
    setAck(false);
    setError("");
    setNotice("");
    setFilename("");
    if (!file) return;
    try {
      if (file.size > 16384)
        throw Error(
          "凭据文件超过可核验容量。请向来源服务获取完整的小文件，不要截取内容。",
        );
      const bytes = await file.arrayBuffer();
      if (current !== generation.current) return;
      const r = parseHandoverReceiptText(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      checkBinding(r);
      setReceipt(r);
      setFilename(file.name.slice(0, 180));
    } catch (e) {
      if (current !== generation.current) return;
      setError(
        e instanceof Error ? e.message : "文件未能读取，请选择原始签名凭据。",
      );
      if (input.current) input.current.value = "";
    }
  }
  async function run(record: boolean) {
    if (!preview || !receipt || !basis || working.current || busy) return;
    if (
      record &&
      (!ack ||
        result?.status !== "matched_source_claims" ||
        deadline === null ||
        Date.now() >= deadline)
    )
      return;
    working.current = true;
    setPending(true);
    setResult(null);
    setError("");
    setNotice("");
    setAck(false);
    const current = ++generation.current;
    try {
      const response = await api<HandoverReceiptRecordResult>(
        `/v2/workspace/handover-evidence/${record ? "record" : "check"}`,
        "POST",
        { ...frame, receipt },
      );
      if (current !== generation.current) return;
      if (
        response.policyVersion !== "handover-source-check-1" ||
        response.permission !== "none" ||
        response.canApply !== false
      )
        throw Error("核验结果不符合当前操作，请重新读取。");
      if (
        response.status === "matched_source_claims" &&
        (!response.checks ||
          handoverEvidenceDeadline(response) === null ||
          Date.now() >= handoverEvidenceDeadline(response)!)
      )
        throw Error("核验返回时观察期限已结束，请重新核验。");
      if (
        response.record &&
        (response.record.policyVersion !== "handover-receipt-observation-1" ||
          response.record.purpose !== "authentication_observation_only" ||
          response.record.issuerId !== receipt.payload.issuerId ||
          response.record.receiptId !== receipt.payload.receiptId)
      )
        throw Error("登记回执与所选凭据不匹配，请重新读取。");
      if (
        record &&
        response.status === "matched_source_claims" &&
        !response.record
      )
        throw Error("尚未取得观察登记回执，请重新读取。");
      setResult(response);
    } catch (e) {
      if (current === generation.current) {
        setResult(null);
        setError(
          e instanceof Error ? e.message : "本次核验未能完成，请重新读取。",
        );
      }
    } finally {
      working.current = false;
      if (current === generation.current) setPending(false);
    }
  }
  const matching =
    result?.status === "matched_source_claims" && deadline !== null;
  return (
    <form
      ref={form}
      className="native-task native-future-review native-handover-evidence"
      onSubmit={(e) => {
        e.preventDefault();
        void run(false);
      }}
    >
      <span className="native-eyebrow">接手凭据 / 原责任保留</span>
      <h3>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "当前事项"}
      </h3>
      <p className="muted">
        对照来源服务的签名凭据，分别核验接手与原责任解除的声明。核验和登记都不会转移、解除或完成事项。
      </p>
      <div className="native-evidence-summary">
        <div>
          <span>报告所指人物</span>
          <strong>
            {preview?.member.payload.kind === "entity"
              ? preview.member.payload.label
              : "正在对照人物来源…"}
          </strong>
          <small>仅限这份报告所指的来源人物</small>
        </div>
        <div>
          <span>报告有效时间</span>
          <strong>
            {basis?.effectiveAt
              ? new Date(basis.effectiveAt).toLocaleString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  hour12: false,
                })
              : "尚未明确"}
          </strong>
          <small>北京时间；时间到来不自动转移责任</small>
        </div>
      </div>
      {basis?.releaseCondition && (
        <p>报告中的解除条件：{basis.releaseCondition}</p>
      )}
      {preview && (
        <details>
          <summary>查看事项与人物的完整来源对照</summary>
          {preview.sources.map((source, index) => (
            <div
              className="source-quote"
              key={`${source.captureId}:${source.revision}:${index}`}
            >
              <p>{source.quote}</p>
              <small>
                来源 {index + 1} · 版本 {source.revision}
              </small>
            </div>
          ))}
        </details>
      )}
      {!preview && !error && <p role="status">正在读取完整来源依据…</p>}
      {pasteMode ? (
        <>
          <label>
            粘贴来源给出的整份凭据
            <textarea
              value={pasteText}
              maxLength={16384}
              disabled={!preview || busy || pending}
              placeholder="粘贴来源服务提供的完整签名凭据，无需逐项填写。"
              onChange={(e) => {
                clearEvidence();
                setPasteText(e.target.value);
              }}
            />
          </label>
          <button
            type="button"
            className="secondary"
            disabled={!preview || !pasteText.trim() || busy || pending}
            onClick={loadPaste}
          >
            载入凭据
          </button>
        </>
      ) : (
        <label>
          来源服务给出的签名凭据文件
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            disabled={!preview || busy || pending}
            onChange={(e) => void load(e.target.files?.[0])}
          />
        </label>
      )}
      <button
        type="button"
        className="text-button"
        disabled={busy || pending}
        onClick={() => {
          clearEvidence();
          setPasteText("");
          setPasteMode(!pasteMode);
        }}
      >
        {pasteMode ? "改用凭据文件" : "文件选择不可用？粘贴凭据"}
      </button>
      {filename && (
        <p className="muted">
          已选择：{filename}。凭据仅供本次核验，不自动加入资料。
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {result && result.status !== "matched_source_claims" && (
        <div className="native-evidence-blocked" role="status">
          <strong>本次尚未通过</strong>
          <p>{handoverEvidenceExplanation(result.reason)}</p>
        </div>
      )}
      {matching && (
        <div className="native-evidence-result" role="status">
          <p>
            <strong>来源声明与当前报告匹配</strong>
            <span className="muted"> · 仅核验依据，原责任保留</span>
          </p>
          <div className="native-evidence-summary">
            <div>
              <span>接手声明</span>
              <strong>
                {result.checks?.acceptance === "matched"
                  ? "已匹配来源声明"
                  : "未提供接手依据"}
              </strong>
            </div>
            <div>
              <span>原责任解除声明</span>
              <strong>
                {result.checks?.originalRelease === "matched"
                  ? "已匹配来源声明"
                  : "未提供解除依据"}
              </strong>
            </div>
          </div>
          <p>
            有效时间：
            {result.checks?.effectiveTime === "reached"
              ? "报告时间已到"
              : "报告时间尚未到"}
            。这不是独立业务事实核实，也不是执行许可。
          </p>
          <p className="muted">
            本次观察截至{" "}
            {new Date(deadline).toLocaleTimeString("zh-CN", {
              timeZone: "Asia/Shanghai",
              hour12: false,
            })}
            （北京时间）；之后需重新核验。
          </p>
          {result.record ? (
            <p>
              <strong>
                {result.record.status === "already_recorded"
                  ? "已有这份观察记录，期限未延长"
                  : "已登记这次观察"}
              </strong>
              。原事项与原责任保持。
            </p>
          ) : (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={ack}
                disabled={busy || pending}
                onChange={(e) => setAck(e.target.checked)}
              />
              我只登记本次来源核验观察；不据此转移、解除或完成事项。
            </label>
          )}
        </div>
      )}
      <div className="actions">
        <button
          type="button"
          className="secondary"
          disabled={pending}
          onClick={onCancel}
        >
          取消
        </button>
        <button disabled={!preview || !receipt || busy || pending}>
          {pending ? "正在核验…" : "核对凭据"}
        </button>
        {matching && !result.record && (
          <button
            type="button"
            disabled={!ack || busy || pending}
            onClick={() => void run(true)}
          >
            登记这次核验
          </button>
        )}
      </div>
    </form>
  );
}
