"use client";
import { useState } from "react";
import type {
  MemoryRecord,
  ContextReadReference,
} from "../shared/context-layer";
import type { ChangeFutureDate } from "../shared/future-review";
export default function NativeFutureDate({
  target,
  context,
  writeEpoch,
  scope,
  busy,
  onCancel,
  onSubmit,
}: {
  target: MemoryRecord;
  context: ContextReadReference;
  writeEpoch: number;
  scope: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: ChangeFutureDate) => Promise<void>;
}) {
  const [mode, setMode] = useState<ChangeFutureDate["mode"] | "">(""),
    [date, setDate] = useState(""),
    [zone, setZone] = useState(""),
    [statement, setStatement] = useState(""),
    [acknowledged, setAcknowledged] = useState(false);
  const terms =
    target.payload.kind === "future_item" ? target.payload.terms : null;
  const personal =
    terms?.responsible.attribution === "self" &&
    terms.changeAuthority === "self" &&
    ["plan", "intention"].includes(terms.strength);
  const explanation = {
    source_correction:
      "保存新的日期理解，保留原文与更正历史。不会表示现实已经改期。",
    real_change: "更新同一轮个人计划，保留原日期历史。保存不会完成事项。",
    pending_agreement:
      "原约定继续有效，新日期只是一项待同意提议。此操作不会替你发送消息。",
  };
  return (
    <form
      className="native-task"
      onSubmit={(e) => {
        e.preventDefault();
        if (!mode || busy || !acknowledged) return;
        void onSubmit({
          scope,
          writeEpoch,
          target: { objectId: target.id, revision: target.revision },
          context,
          mode,
          deadline: { expression: date.trim(), timezone: zone },
          statement,
          idempotencyKey: crypto.randomUUID(),
        });
      }}
    >
      <span className="native-eyebrow">准确日期 / 明确变化</span>
      <h3>
        更正或调整日期：
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "当前事项"}
      </h3>
      <p>
        当前记录日期：{terms?.time?.localDate ?? "仍未确定"}
        。人物、轮次和其他条件保持原约定。
      </p>
      <label>
        这次是哪一种变化？
        <select
          required
          value={mode}
          disabled={busy}
          onChange={(e) => setMode(e.target.value as typeof mode)}
        >
          <option value="">请明确选择</option>
          <option value="source_correction">记录中的日期理解有误</option>
          {personal && (
            <option value="real_change">我调整这轮个人计划的日期</option>
          )}
          <option value="pending_agreement">提出新日期，等待对方同意</option>
        </select>
      </label>
      {mode && <p className="native-notice">{explanation[mode]}</p>}
      {!personal && (
        <p className="muted">
          当前条件不支持本人单方改期。如是现实变化，请保留原约定并提出待同意的新日期。
        </p>
      )}
      <div className="native-review-grid">
        <label>
          新日期
          <input
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
            disabled={busy}
            maxLength={30}
            placeholder="2026-10-26 或 2026-10-26 09:30"
            pattern="\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2})?"
          />
        </label>
        <label>
          新日期采用的时区
          <select
            required
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            disabled={busy}
          >
            <option value="">请选择；不按当前位置推断</option>
            <option value="+08:00">UTC+08:00</option>
            <option value="UTC">UTC</option>
            <option value="+09:00">UTC+09:00</option>
            <option value="-05:00">UTC-05:00（固定偏移）</option>
            <option value="-08:00">UTC-08:00（固定偏移）</option>
          </select>
        </label>
      </div>
      <label>
        变化说明
        <textarea
          required
          value={statement}
          onChange={(e) => setStatement(e.target.value)}
          disabled={busy}
          maxLength={2000}
          rows={3}
          placeholder="说明哪里理解错了，或为什么提出新日期。"
        />
      </label>
      <label className="native-check">
        <input
          type="checkbox"
          required
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
          disabled={busy}
        />
        我明确选择了变化性质；此记录不代替对方同意或事项完成。
      </label>
      <div className="native-actions">
        <button className="primary" disabled={busy || !mode || !acknowledged}>
          {mode === "pending_agreement" ? "保存待同意提议" : "保存日期记录"}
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
