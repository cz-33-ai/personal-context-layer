"use client";
import { useEffect, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type {
  FutureRequirementsReview,
  ReviewFutureRequirements,
} from "../shared/future-requirements";
import { workspaceApi as api } from "./workspace-api";
export default function NativeFutureRequirements({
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
  onSubmit: (input: ReviewFutureRequirements) => Promise<void>;
}) {
  const [preview, setPreview] = useState<FutureRequirementsReview | null>(null),
    [error, setError] = useState("");
  const [authority, setAuthority] = useState<
      "" | ReviewFutureRequirements["changeAuthority"]
    >(""),
    [evidence, setEvidence] = useState<
      "" | ReviewFutureRequirements["completionEvidence"]
    >(""),
    [statement, setStatement] = useState(""),
    [ack, setAck] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      try {
        const r = await api<FutureRequirementsReview>(
          "/v2/workspace/future-requirements/inspect",
          "POST",
          {
            scope,
            writeEpoch,
            target: { objectId: target.id, revision: target.revision },
            context: {
              contextId: context.contextId,
              freshnessToken: context.freshnessToken,
            },
          },
        );
        if (!alive) return;
        if (
          r.policyVersion !== "future-requirements-1" ||
          r.purpose !== "requirements" ||
          r.target.id !== target.id ||
          r.target.revision !== target.revision ||
          r.target.scope !== scope ||
          r.writeEpoch !== writeEpoch ||
          !r.sources.length
        )
          throw Error("声明材料不匹配，请重新读取。");
        setPreview(r);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "材料未能读取");
      }
    }, 0);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [target, context, scope, writeEpoch]);
  const ready =
    preview &&
    authority &&
    evidence &&
    statement.trim() &&
    ack &&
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
          scope,
          writeEpoch,
          target: { objectId: target.id, revision: target.revision },
          context: {
            contextId: context.contextId,
            freshnessToken: context.freshnessToken,
          },
          assessment: "clarify_requirements",
          reviewToken: preview.token,
          changeAuthority: authority,
          completionEvidence: evidence,
          statement,
          idempotencyKey: crypto.randomUUID(),
        });
      }}
    >
      <span className="native-eyebrow">本人声明要求 / 仍需实际证据</span>
      <h3>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "所选事项"}
      </h3>
      <p className="muted">
        对照原文，声明原安排变更和完成需要的证据。这不会确认对方已接手或同意、回执已取得，也不解除原责任或完成事项。
      </p>
      {!preview && !error && <p role="status">正在读取准确来源与完整依据…</p>}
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
        原安排的变更需要什么？
        <select
          value={authority}
          disabled={busy}
          onChange={(e) => {
            setAuthority(e.target.value as typeof authority);
            setAck(false);
          }}
        >
          <option value="">请明确选择</option>
          <option value="agreement_required">
            需要对方同意（尚未确认成立）
          </option>
          <option value="unresolved">仍需核对</option>
        </select>
      </label>
      <label>
        原完成标准需要什么证据？
        <select
          value={evidence}
          disabled={busy}
          onChange={(e) => {
            setEvidence(e.target.value as typeof evidence);
            setAck(false);
          }}
        >
          <option value="">请明确选择</option>
          <option value="verified_receipt">
            需要核验回执（尚未取得或核验）
          </option>
          <option value="unresolved">仍需核对</option>
        </select>
      </label>
      <label>
        你的声明说明
        <textarea
          value={statement}
          maxLength={2000}
          disabled={busy}
          placeholder="说明原要求的理解，不替对方确认同意或接手"
          onChange={(e) => {
            setStatement(e.target.value);
            setAck(false);
          }}
        />
      </label>
      <label className="native-check">
        <input
          type="checkbox"
          checked={ack}
          disabled={busy || !preview}
          onChange={(e) => setAck(e.target.checked)}
        />
        我声明的是需要什么证据，不是已经满足；责任、接手和完成仍按实际依据核实。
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
          保存外部要求声明
        </button>
      </div>
    </form>
  );
}
