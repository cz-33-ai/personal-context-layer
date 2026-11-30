"use client";
import { useEffect, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type {
  FutureFieldReview,
  ReviewFutureFields,
} from "../shared/future-fields";
import { workspaceApi as api } from "./workspace-api";
export default function NativeFutureFields({
  target,
  context,
  scope,
  writeEpoch,
  busy,
  onCancel,
  onInvalid,
  onSubmit,
}: {
  target: MemoryRecord;
  context: PublishedContext;
  scope: string;
  writeEpoch: number;
  busy: boolean;
  onCancel: () => void;
  onInvalid: (message: string) => void;
  onSubmit: (input: ReviewFutureFields) => Promise<void>;
}) {
  const terms =
    target.payload.kind === "future_item" ? target.payload.terms : null;
  const [preview, setPreview] = useState<FutureFieldReview | null>(null);
  const [error, setError] = useState("");
  const [occurrence, setOccurrence] = useState<
    "" | ReviewFutureFields["occurrence"]
  >("");
  const [strength, setStrength] = useState<ReviewFutureFields["strength"]>(
    terms?.strength ?? "unresolved",
  );
  const [authority, setAuthority] = useState<
    ReviewFutureFields["changeAuthority"]
  >(terms?.changeAuthority ?? "unresolved");
  const [criterion, setCriterion] = useState(terms?.completionCriterion ?? "");
  const [evidence, setEvidence] = useState<
    ReviewFutureFields["completionEvidence"]
  >(terms?.completionEvidence ?? "unresolved");
  const [statement, setStatement] = useState(""),
    [acknowledged, setAcknowledged] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      try {
        const result = await api<FutureFieldReview>(
          "/v2/workspace/future-fields/inspect",
          "POST",
          {
            scope,
            writeEpoch,
            context: {
              contextId: context.contextId,
              freshnessToken: context.freshnessToken,
            },
            target: { objectId: target.id, revision: target.revision },
          },
        );
        if (!alive) return;
        if (
          result.purpose !== "existing_fields" ||
          result.policyVersion !== "future-owner-review-1" ||
          result.writeEpoch !== writeEpoch ||
          result.target.id !== target.id ||
          result.target.revision !== target.revision ||
          result.target.scope !== scope ||
          !result.sources.length
        )
          throw Error("核对材料不匹配，请重新读取。");
        setPreview(result);
      } catch (e) {
        if (alive)
          setError(e instanceof Error ? e.message : "核对材料未能读取。");
      }
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [target, context, scope, writeEpoch]);
  const personal =
    !terms?.responsible.basis &&
    terms?.responsible.attribution === "self" &&
    occurrence === "this_item" &&
    ["plan", "intention"].includes(strength);
  const invalid =
    (authority === "self" && !personal) ||
    (evidence === "user_report" &&
      (!personal || authority !== "self" || !criterion.trim()));
  const ready =
    preview &&
    occurrence &&
    statement.trim() &&
    acknowledged &&
    !invalid &&
    !busy &&
    !error;
  return (
    <form
      ref={form}
      className="native-task native-future-review"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        void onSubmit({
          assessment: "clarify_interpretation",
          scope,
          writeEpoch,
          target: { objectId: target.id, revision: target.revision },
          context: {
            contextId: context.contextId,
            freshnessToken: context.freshnessToken,
          },
          reviewToken: preview.token,
          occurrence,
          strength,
          changeAuthority: authority,
          completionCriterion: criterion.trim() || null,
          completionEvidence: evidence,
          statement,
          idempotencyKey: crypto.randomUUID(),
        });
      }}
    >
      <span className="native-eyebrow">核对已有记录 / 保留责任依据</span>
      <h3>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "当前事项"}
      </h3>
      <p className="muted">
        这里更正原记录的理解。责任人物、原文指代、完整组和日期保持原有依据；新的约定、接手、同意或完成须另行核实。
      </p>
      {!preview && !error && <p role="status">正在读取当前来源与完整依据…</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            type="button"
            className="secondary"
            onClick={() => onInvalid(error)}
          >
            重新读取当前约束
          </button>
        </p>
      )}
      {preview && (
        <details open>
          <summary>对照原文（同一来源版本不算独立证据）</summary>
          {preview.sources.map((s, i) => (
            <blockquote key={i}>
              <p>{s.quote}</p>
              <small>
                来源 {s.captureId} · 版本 {s.revision}
              </small>
            </blockquote>
          ))}
        </details>
      )}
      <label>
        这一项对应哪一轮？
        <select
          value={occurrence}
          disabled={busy}
          onChange={(e) => {
            setOccurrence(e.target.value as typeof occurrence);
            setAcknowledged(false);
          }}
        >
          <option value="">请明确选择</option>
          <option value="this_item">我报告：此项对应当前这一轮</option>
          <option value="unresolved">现实轮次仍未决</option>
        </select>
      </label>
      <small>这份报告只绑定所选事项，不把其他来源或相似事项合为同一轮。</small>
      <label>
        原表达的强度
        <select
          value={strength}
          disabled={busy}
          onChange={(e) => {
            setStrength(e.target.value as typeof strength);
            setAcknowledged(false);
          }}
        >
          <option value="unresolved">仍未决</option>
          <option value="intention">意向</option>
          <option value="plan">计划</option>
          <option value="commitment">承诺</option>
          <option value="expectation">期待</option>
        </select>
      </label>
      <label>
        原约定的完成标准
        <textarea
          value={criterion}
          maxLength={4000}
          disabled={busy}
          onChange={(e) => {
            setCriterion(e.target.value);
            setAcknowledged(false);
          }}
          placeholder="澄清原来要求达到的结果；不知道可留空"
        />
      </label>
      <label>
        原记录的变更权威
        <select
          value={authority}
          disabled={
            busy ||
            Boolean(terms?.responsible.basis || terms?.requirementsBasis)
          }
          onChange={(e) => {
            setAuthority(e.target.value as typeof authority);
            setAcknowledged(false);
          }}
        >
          <option value="unresolved">仍未决</option>
          <option value="agreement_required">需要同意（尚未确认同意）</option>
          <option value="self" disabled={!personal}>
            本人个人计划可单方调整
          </option>
        </select>
      </label>
      <label>
        完成需要什么证据？
        <select
          value={evidence}
          disabled={
            busy ||
            Boolean(terms?.responsible.basis || terms?.requirementsBasis)
          }
          onChange={(e) => {
            setEvidence(e.target.value as typeof evidence);
            setAcknowledged(false);
          }}
        >
          <option value="unresolved">仍未决</option>
          <option value="verified_receipt">需要核验回执（尚未取得）</option>
          <option
            value="user_report"
            disabled={!personal || authority !== "self" || !criterion.trim()}
          >
            本人报告（仅标准明确的个人计划）
          </option>
        </select>
      </label>
      {terms?.requirementsBasis ? (
        <p className="muted">
          已绑定本人外部要求声明，修改请用“声明外部要求”；接手、同意和回执仍待核实。
        </p>
      ) : (
        terms?.responsible.basis && (
          <p className="muted">
            责任来自准确的来源人物或完整组；此入口保留权威和完成证据未决，不能替他们确认接手或同意。
          </p>
        )
      )}
      <label>
        你的核对说明
        <textarea
          value={statement}
          maxLength={2000}
          disabled={busy}
          onChange={(e) => {
            setStatement(e.target.value);
            setAcknowledged(false);
          }}
          placeholder="说明原记录哪里需要澄清"
        />
      </label>
      {invalid && (
        <p role="alert">
          单方调整与本人报告完成只适用于标准明确的本轮本人个人计划，请调整权威或证据要求。
        </p>
      )}
      <label className="native-check">
        <input
          type="checkbox"
          checked={acknowledged}
          disabled={busy || !preview}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
        我已对照原文，保存的是记录理解；不会表示接手、同意或完成。
      </label>
      <div className="native-form-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
        <button type="submit" className="primary" disabled={!ready}>
          保存字段核对
        </button>
      </div>
    </form>
  );
}
