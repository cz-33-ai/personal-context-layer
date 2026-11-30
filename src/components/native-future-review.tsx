"use client";
import { useState } from "react";
import type {
  FutureCandidateReview,
  ReviewFutureCandidate,
} from "../shared/future-review";
import type { ContextReadReference } from "../shared/context-layer";
export default function NativeFutureReview({
  preview,
  context,
  busy,
  scope,
  onCancel,
  onSubmit,
}: {
  preview: FutureCandidateReview;
  context: ContextReadReference;
  busy: boolean;
  scope: string;
  onCancel: () => void;
  onSubmit: (input: ReviewFutureCandidate) => Promise<void>;
}) {
  const terms =
    preview.target.payload.kind === "future_item"
      ? preview.target.payload.terms
      : null;
  const [responsibility, setResponsibility] =
    useState<ReviewFutureCandidate["responsibility"]>("unresolved");
  const [occurrence, setOccurrence] =
    useState<ReviewFutureCandidate["occurrence"]>("unresolved");
  const [strength, setStrength] = useState<ReviewFutureCandidate["strength"]>(
    terms?.strength ?? "unresolved",
  );
  const [authority, setAuthority] =
    useState<ReviewFutureCandidate["changeAuthority"]>("unresolved");
  const [criterion, setCriterion] = useState(terms?.completionCriterion ?? "");
  const [evidence, setEvidence] =
    useState<ReviewFutureCandidate["completionEvidence"]>("unresolved");
  const [date, setDate] = useState(terms?.time?.localDate ?? "");
  const [zone, setZone] = useState(terms?.time?.timezone ?? "");
  const [statement, setStatement] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const personal =
    responsibility === "self" &&
    occurrence === "this_item" &&
    ["plan", "intention"].includes(strength);
  const invalidAuthority =
    (authority === "self" && !personal) ||
    (evidence === "user_report" &&
      (!personal || authority !== "self" || !criterion.trim()));
  return (
    <form
      className="native-task native-future-review"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !acknowledged || invalidAuthority) return;
        void onSubmit({
          assessment: "clarify_interpretation",
          scope,
          writeEpoch: preview.writeEpoch,
          target: {
            objectId: preview.target.id,
            revision: preview.target.revision,
          },
          reviewToken: preview.token,
          context,
          responsibility,
          occurrence,
          strength,
          changeAuthority: authority,
          completionCriterion: criterion.trim() || null,
          completionEvidence: evidence,
          deadline: date.trim()
            ? { expression: date.trim(), timezone: zone }
            : null,
          statement,
          idempotencyKey: crypto.randomUUID(),
        });
      }}
    >
      <span className="native-eyebrow">澄清记录 / 保留出处</span>
      <h3>
        核对：
        {preview.target.payload.kind === "future_item"
          ? preview.target.payload.subject
          : "当前事项"}
      </h3>
      <p className="muted">
        这里核对记录的理解。人物、日期和要求仍需你的明确表达；保存不会表示事项已完成或对方已接手。
      </p>
      <details>
        <summary>查看这次核对的原文依据</summary>
        {preview.sources.map((source, i) => (
          <blockquote key={i}>
            <p>{source.quote}</p>
            <small>来源版本 {source.revision}</small>
          </blockquote>
        ))}
      </details>
      <div className="native-review-grid">
        <label>
          责任指向谁？
          <select
            value={responsibility}
            disabled={busy}
            onChange={(e) =>
              setResponsibility(e.target.value as typeof responsibility)
            }
          >
            <option value="unresolved">仍不确定</option>
            <option value="self">是我本人</option>
            {terms?.responsible.entity && (
              <option value="source_person">
                原文中指定的人物（仅限此来源）
              </option>
            )}
          </select>
        </label>
        <label>
          明确日期（未知可留空）
          <input
            value={date}
            onChange={(e) => setDate(e.target.value)}
            disabled={busy}
            maxLength={30}
            placeholder="2026-10-19 或 2026-10-19 09:30"
            pattern="\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?"
          />
        </label>
        <label>
          该日期采用的时区
          <select
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            required={!!date.trim()}
            disabled={busy}
          >
            <option value="">请选择；不按当前位置推断</option>
            <option value="+08:00">UTC+08:00</option>
            <option value="UTC">UTC</option>
            <option value="+09:00">UTC+09:00</option>
            <option value="-05:00">UTC-05:00（固定偏移）</option>
            <option value="-08:00">UTC-08:00（固定偏移）</option>
            {zone &&
              !["+08:00", "UTC", "+09:00", "-05:00", "-08:00"].includes(
                zone,
              ) && <option value={zone}>{zone}（原记录偏移，需核对）</option>}
          </select>
        </label>
      </div>
      <details className="native-review-conditions">
        <summary>轮次、调整方式和完成要求</summary>
        <div className="native-review-grid">
          <label>
            这是哪一轮？
            <select
              value={occurrence}
              disabled={busy}
              onChange={(e) =>
                setOccurrence(e.target.value as typeof occurrence)
              }
            >
              <option value="unresolved">仍不能确定</option>
              <option value="this_item">明确是此项的当前这一轮</option>
            </select>
          </label>
          <label>
            这段表达意味着什么？
            <select
              value={strength}
              disabled={busy}
              onChange={(e) => setStrength(e.target.value as typeof strength)}
            >
              <option value="unresolved">仍待核对</option>
              <option value="plan">计划</option>
              <option value="intention">意愿</option>
              <option value="commitment">承诺表达</option>
              <option value="expectation">期待</option>
            </select>
          </label>
          <label>
            该安排如何调整？
            <select
              value={authority}
              disabled={busy}
              onChange={(e) => setAuthority(e.target.value as typeof authority)}
            >
              <option value="unresolved">还不确定</option>
              <option value="self">本人可单方调整的个人计划</option>
              <option value="agreement_required">需要对方同意</option>
            </select>
          </label>
          <label>
            完成时需要什么证据？
            <select
              value={evidence}
              disabled={busy}
              onChange={(e) => setEvidence(e.target.value as typeof evidence)}
            >
              <option value="unresolved">还需明确</option>
              <option value="user_report">本人报告（未独立核验）</option>
              <option value="verified_receipt">外部可核验回执</option>
            </select>
          </label>
        </div>
        <label>
          做到什么算完成？（未知可留空）
          <textarea
            rows={2}
            value={criterion}
            onChange={(e) => setCriterion(e.target.value)}
            disabled={busy}
            maxLength={4000}
          />
        </label>
        <p className="muted">
          本人单方调整或报告完成，需要明确的本轮个人计划；其余条件保持未知或等待对方同意。
        </p>
      </details>
      <label>
        核对说明
        <textarea
          rows={3}
          value={statement}
          onChange={(e) => setStatement(e.target.value)}
          disabled={busy}
          maxLength={2000}
          required
          placeholder="哪些理解需要纠正，哪些条件仍不确定？"
        />
      </label>
      <label className="native-check">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
          required
          disabled={busy}
        />
        此次核对记录的理解，不表示现实已经改期或对方接手。
      </label>
      {invalidAuthority && (
        <p role="alert" className="native-notice error">
          调整方式或完成证据不适用于当前责任、轮次或计划类型。请核对条件，或将仍不确定的字段保留为未知。
        </p>
      )}
      <div className="native-actions">
        <button
          className="primary"
          disabled={busy || !acknowledged || invalidAuthority}
        >
          保存核对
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
