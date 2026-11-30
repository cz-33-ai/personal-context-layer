"use client";
import { useEffect, useRef, useState } from "react";
import type { MemoryRecord } from "../shared/context-layer";
import {
  taskFieldLabels,
  type TaskField,
  type FutureTaskRequirement,
  type TaskAssessment,
} from "../shared/task-requirements";
export default function NativeTaskRequirements({
  target,
  busy,
  onCancel,
  onApply,
}: {
  target: MemoryRecord;
  busy: boolean;
  onCancel: () => void;
  onApply: (requirement: FutureTaskRequirement) => void;
}) {
  const [fields, setFields] = useState<TaskField[]>([]);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const timer = setTimeout(
      () =>
        form.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
      0,
    );
    return () => clearTimeout(timer);
  }, []);
  return (
    <form
      ref={form}
      className="native-task"
      onSubmit={(e) => {
        e.preventDefault();
        if (!fields.length || busy) return;
        onApply({
          target: { objectId: target.id, revision: target.revision },
          fields,
        });
      }}
    >
      <span className="native-eyebrow">为当前任务明确必要条件</span>
      <h3>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "所选事项"}
      </h3>
      <p className="muted">
        选择这次任务需要核验的条件。起草、调整计划和报告完成需要的条件可能不同；核验不会确认接手、同意、执行权限或完成。
      </p>
      {(Object.keys(taskFieldLabels) as TaskField[]).map((field) => (
        <label className="native-check" key={field}>
          <input
            type="checkbox"
            checked={fields.includes(field)}
            disabled={busy}
            onChange={(e) =>
              setFields(
                e.target.checked
                  ? [...fields, field]
                  : fields.filter((f) => f !== field),
              )
            }
          />
          {taskFieldLabels[field]}
        </label>
      ))}
      <div className="native-form-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
        <button
          type="submit"
          className="primary"
          disabled={busy || !fields.length}
        >
          按所选条件重新读取
        </button>
      </div>
    </form>
  );
}
export function NativeTaskAssessment({
  assessment,
  records,
}: {
  assessment: TaskAssessment;
  records: MemoryRecord[];
}) {
  const label = (target: FutureTaskRequirement["target"]) => {
    const r = records.find(
      (r) => r.id === target.objectId && r.revision === target.revision,
    );
    return r?.payload.kind === "future_item"
      ? r.payload.subject
      : "先前选定的事项（需明确重新选择）";
  };
  return (
    <div className="native-notice" role="status">
      <strong>
        {assessment.status === "meets_declared_requirements"
          ? "所选事项条件已具备"
          : assessment.status === "blocked"
            ? "本任务需要的条件仍有缺口"
            : "尚未指定需要核验的事项条件"}
      </strong>
      <p className="muted">
        这里只检查明确选择的字段，未证明整体任务充分，也不确认接手、同意、执行权限或完成。
      </p>
      {assessment.blockers.length > 0 && (
        <p>当前范围查询或正文覆盖不足，需取得完整材料后再核验。</p>
      )}
      {assessment.checks.map((c) => (
        <div key={c.target.objectId}>
          <b>{label(c.target)}</b>
          {c.missing.length ? (
            <ul>
              {c.missing.map((m) => (
                <li key={m.field}>
                  {m.field === "target"
                    ? m.reason === "content_unavailable"
                      ? "当前正文未覆盖这项，请取得完整材料后核验。"
                      : m.reason === "query_incomplete"
                        ? "范围查询尚不完整，暂不能核验此项。"
                        : "准确事项版本已退出或不可用，请明确选择当前事项。"
                    : `${taskFieldLabels[m.field]}：${m.reason === "self_authority_unavailable" ? "未具备本人单方资格。" : "仍未决。"}`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">所选字段已具备；未独立核验。</p>
          )}
        </div>
      ))}
    </div>
  );
}
