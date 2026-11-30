"use client";
import { useEffect, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type {
  FutureHandoverReview,
  ReviewFutureHandover,
} from "../shared/future-handover";
import { workspaceApi as api } from "./workspace-api";
export default function NativeFutureHandover({
  target,
  records,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
  onSubmit,
}: {
  target: MemoryRecord;
  records: MemoryRecord[];
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: ReviewFutureHandover) => Promise<void>;
}) {
  const form = useRef<HTMLFormElement>(null),
    [member, setMember] = useState(""),
    [preview, setPreview] = useState<FutureHandoverReview | null>(null),
    [error, setError] = useState(""),
    [effectiveAt, setEffectiveAt] = useState(""),
    [acceptance, setAcceptance] = useState<
      "" | ReviewFutureHandover["acceptance"]
    >(""),
    [originalRelease, setRelease] = useState<
      "" | ReviewFutureHandover["originalRelease"]
    >(""),
    [releaseCondition, setCondition] = useState(""),
    [statement, setStatement] = useState(""),
    [ack, setAck] = useState(false);
  const choices = records.filter(
    (m) =>
      m.payload.kind === "entity" &&
      m.payload.entityType === "person" &&
      m.scope === scope &&
      !m.superseded &&
      m.dependenciesValid &&
      context.selectedRefs.some(
        (r) => r.objectId === m.id && r.revision === m.revision,
      ),
  );
  const chosen = choices.find((m) => `${m.id}@${m.revision}` === member);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (!chosen) return;
      try {
        const p = await api<FutureHandoverReview>(
          "/v2/workspace/future-handover/inspect",
          "POST",
          {
            scope,
            writeEpoch,
            target: { objectId: target.id, revision: target.revision },
            member: { objectId: chosen.id, revision: chosen.revision },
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
          p.member.id !== chosen.id ||
          p.member.revision !== chosen.revision ||
          p.writeEpoch !== writeEpoch ||
          !p.sources.length
        )
          throw Error("接手报告材料不匹配，请重新读取。");
        setPreview(p);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "依据未能读取");
      }
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [target, chosen, context, scope, writeEpoch]);
  const validTime =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      effectiveAt,
    ) && Number.isFinite(Date.parse(effectiveAt));
  const ready =
    chosen &&
    preview &&
    validTime &&
    acceptance &&
    originalRelease &&
    (originalRelease !== "reported_released" || releaseCondition.trim()) &&
    statement.trim() &&
    ack &&
    !error &&
    !busy;
  return (
    <form
      ref={form}
      className="native-task native-future-review"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        void onSubmit({
          scope,
          writeEpoch,
          target: { objectId: target.id, revision: target.revision },
          member: { objectId: chosen.id, revision: chosen.revision },
          context: {
            contextId: context.contextId,
            freshnessToken: context.freshnessToken,
          },
          assessment: "report_handover",
          reviewToken: preview.token,
          effectiveAt,
          acceptance,
          originalRelease,
          releaseCondition: releaseCondition.trim() || null,
          statement,
          idempotencyKey: crypto.randomUUID(),
        });
      }}
    >
      <span className="native-eyebrow">现实变化报告 / 原责任保留</span>
      <h3>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "所选事项"}
      </h3>
      <p className="muted">
        报告拟接手人物、有效时间和原责任解除条件。本人报告尚未独立核实，不替对方承诺；保存不会转移或解除原责任、完成事项。
      </p>
      <label>
        拟接手的准确来源人物
        <select
          value={member}
          disabled={busy}
          onChange={(e) => {
            setMember(e.target.value);
            setPreview(null);
            setError("");
            setAck(false);
          }}
        >
          <option value="">请选择具体人物，不按名字默认配对</option>
          {choices.map((m) => (
            <option key={m.id} value={`${m.id}@${m.revision}`}>
              {m.payload.kind === "entity" ? m.payload.label : ""} · {m.id} ·
              版本{m.revision}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">
        只列当前页且本次读取覆盖的来源人物；未找到时请换页并重新读取，不以同名或组代表代替。
      </p>
      {error && <p role="alert">{error}</p>}
      {chosen && !preview && !error && (
        <p role="status">正在读取双方完整原文依据…</p>
      )}
      {preview && (
        <details open>
          <summary>对照事项与拟接手人物原文</summary>
          {preview.sources.map((r, i) => (
            <div
              key={`${r.captureId}:${r.revision}:${i}`}
              className="source-quote"
            >
              <p>{r.quote}</p>
              <small>
                来源 {r.captureId} · 版本 {r.revision}
              </small>
            </div>
          ))}
        </details>
      )}
      <label>
        报告生效时间（含时区）
        <input
          value={effectiveAt}
          placeholder="2026-10-13T18:00:00+08:00"
          onChange={(e) => {
            setEffectiveAt(e.target.value);
            setAck(false);
          }}
        />
      </label>
      <label>
        拟接手状态
        <select
          value={acceptance}
          onChange={(e) => {
            setAcceptance(e.target.value as typeof acceptance);
            setAck(false);
          }}
        >
          <option value="">请明确选择</option>
          <option value="reported_accepted">
            我报告已接手（尚未独立核实）
          </option>
          <option value="unresolved">仍未决</option>
        </select>
      </label>
      <label>
        原责任解除状态
        <select
          value={originalRelease}
          onChange={(e) => {
            setRelease(e.target.value as typeof originalRelease);
            setAck(false);
          }}
        >
          <option value="">请明确选择</option>
          <option value="reported_released">
            我报告已解除（须填写条件，尚未核实）
          </option>
          <option value="unresolved">仍未决</option>
        </select>
      </label>
      <label>
        原责任解除条件
        <textarea
          value={releaseCondition}
          maxLength={1000}
          onChange={(e) => {
            setCondition(e.target.value);
            setAck(false);
          }}
        />
      </label>
      <label>
        你的接手报告说明
        <textarea
          value={statement}
          maxLength={2000}
          onChange={(e) => {
            setStatement(e.target.value);
            setAck(false);
          }}
        />
      </label>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={ack}
          disabled={!preview || busy}
          onChange={(e) => setAck(e.target.checked)}
        />
        我报告的是当前这一项、这一轮和所选人物；未核实转移，原责任继续保留。
      </label>
      <div className="actions">
        <button type="button" className="secondary" onClick={onCancel}>
          取消
        </button>
        <button disabled={!ready}>保存接手报告</button>
      </div>
    </form>
  );
}
