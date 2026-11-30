"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RegisterAmendedAcceptanceSupport } from "../shared/acceptance-amendment-support";
import type {
  AmendedSupportChoicesResponse,
  AmendedSupportOriginalResponse,
} from "../shared/acceptance-amendment-support-workbench";
import {
  sameAmendedValue,
  currentAmendedChoices,
  currentAmendedOriginal,
  amendedOriginalText,
  amendedReadWindow,
  matchedAmendedRegistration,
  type AmendedSupportClientBinding,
  type AmendedSupportRegistrationResponse,
} from "../shared/acceptance-amendment-support-client";
import { workspaceApi as api, WorkspaceApiError } from "./workspace-api";
const base = "/v2/workspace/business-sources/";
export const amendedRegistrationRejected = (e: unknown) =>
  e instanceof WorkspaceApiError &&
  [400, 401, 403, 409, 413, 422].includes(e.status);
type Props = {
  binding: AmendedSupportClientBinding;
  input: RegisterAmendedAcceptanceSupport["input"];
  contextExpiresAt: string;
  busy: boolean;
  onCancel: () => void;
  onPending: (command: RegisterAmendedAcceptanceSupport) => void;
  onLocated: (
    result: AmendedSupportRegistrationResponse,
    command: RegisterAmendedAcceptanceSupport,
  ) => Promise<void>;
  onRejected: (
    command: RegisterAmendedAcceptanceSupport,
    message: string,
  ) => void;
};
const payload = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const text = (v: unknown) =>
  v === null || v === undefined || v === ""
    ? "未明确"
    : typeof v === "string"
      ? v
      : JSON.stringify(v);
function Terms({
  record,
}: {
  record: AmendedSupportOriginalResponse["records"]["future"];
}) {
  const p = payload(record.payload),
    terms = payload(p.terms);
  const labels: Record<string, string> = {
    intention: "意向",
    plan: "计划",
    commitment: "承诺",
    expectation: "要求声明",
    unresolved: "未明确",
    self: "本人可调整",
    agreement_required: "需要另行同意",
    user_report: "本人报告",
    verified_receipt: "受信回执",
  };
  return (
    <dl className="native-amended-terms">
      {[
        ["到期时间", p.dueAt],
        ["交付物", terms.deliverable],
        ["完成标准", terms.completionCriterion],
        ["承诺性质", labels[String(terms.strength)] ?? terms.strength],
        [
          "变更约定",
          labels[String(terms.changeAuthority)] ?? terms.changeAuthority,
        ],
        [
          "完成依据",
          labels[String(terms.completionEvidence)] ?? terms.completionEvidence,
        ],
        [
          "现实轮次",
          terms.occurrenceStatus === "unresolved" ? "未明确" : terms.occurrence,
        ],
      ].map(([label, value]) => (
        <div key={String(label)}>
          <dt>{String(label)}</dt>
          <dd>{text(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
export default function NativeAmendedAcceptanceSupport({
  binding,
  input,
  contextExpiresAt,
  busy,
  onCancel,
  onPending,
  onLocated,
  onRejected,
}: Props) {
  const [choices, setChoices] = useState<AmendedSupportChoicesResponse | null>(
      null,
    ),
    [selected, setSelected] = useState("");
  const [original, setOriginal] =
      useState<AmendedSupportOriginalResponse | null>(null),
    [ack, setAck] = useState(false),
    [pending, setPending] = useState(false),
    [message, setMessage] = useState("");
  const serial = useRef(0),
    controller = useRef<AbortController | null>(null),
    working = useRef(false),
    alive = useRef(true);
  const choice = choices?.effects.find((x) => x.future.objectId === selected);
  const limit = Math.min(
    Date.parse(contextExpiresAt),
    original ? Date.parse(original.validUntil) : Infinity,
  );
  const [expired, setExpired] = useState(false);
  const discard = useCallback(() => {
    ++serial.current;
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
    const timer = setTimeout(
      () => {
        setAck(false);
        setExpired(true);
      },
      Math.max(0, limit - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [limit]);
  const invalidate = () => {
    ++serial.current;
    controller.current?.abort();
    working.current = false;
    setAck(false);
    setPending(false);
    setMessage("");
  };
  const start = () => {
    invalidate();
    working.current = true;
    setPending(true);
    const abort = new AbortController();
    controller.current = abort;
    return { id: serial.current, abort };
  };
  const current = (id: number) => alive.current && id === serial.current;
  const finish = (id: number) => {
    if (current(id)) {
      working.current = false;
      setPending(false);
    }
  };
  async function readChoices() {
    if (busy || working.current) return;
    const { id, abort } = start();
    setChoices(null);
    setSelected("");
    setOriginal(null);
    try {
      const r = currentAmendedChoices(
        await api(
          base + "amended-acceptance-support-effects",
          "POST",
          { input },
          abort.signal,
        ),
        binding,
        input,
        Date.now(),
      );
      if (!current(id)) return;
      if (!r) throw Error("事项清单不完整或读取已变化，请读取最新事项。");
      setChoices(r);
      setExpired(false);
      if (!r.effects.length) setMessage("当前没有可核对的修订后事项。");
    } catch (e) {
      if (current(id))
        setMessage(e instanceof Error ? e.message : "事项清单读取失败。");
    } finally {
      finish(id);
    }
  }
  async function readOriginal() {
    if (!choice || busy || working.current) return;
    const { id, abort } = start();
    setOriginal(null);
    try {
      const value = await api(
        base + "amended-acceptance-support-original",
        "POST",
        { input, future: choice.future },
        abort.signal,
      );
      const r = await currentAmendedOriginal(
        value,
        binding,
        input,
        choice,
        Date.now(),
      );
      if (!current(id)) return;
      if (
        !r ||
        !amendedReadWindow(r, Date.now()) ||
        Date.now() >= Date.parse(contextExpiresAt)
      )
        throw Error("完整原文、所选事项或读取期限已变化，请重新读取。");
      setOriginal(r);
      setExpired(false);
    } catch (e) {
      if (current(id))
        setMessage(e instanceof Error ? e.message : "完整原文读取失败。");
    } finally {
      finish(id);
    }
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (
      !choice ||
      !original ||
      !ack ||
      busy ||
      working.current ||
      expired ||
      Date.now() >= limit ||
      !amendedReadWindow(original, Date.now()) ||
      !sameAmendedValue(original.input, input) ||
      !sameAmendedValue(original.future, choice.future) ||
      !sameAmendedValue(
        {
          ownerId: original.ownerId,
          datasetId: original.datasetId,
          writeEpoch: original.writeEpoch,
        },
        binding,
      )
    ) {
      setAck(false);
      return;
    }
    const command: RegisterAmendedAcceptanceSupport = {
      input,
      future: choice.future,
      effect: "register_amended_acceptance_support",
      idempotencyKey: crypto.randomUUID(),
    };
    const { id } = start();
    try {
      // The parent stores and reads back this exact body before the request leaves.
      onPending(command);
    } catch (e) {
      if (current(id))
        setMessage(
          e instanceof Error ? e.message : "本次命令未能保存，未发送登记。",
        );
      finish(id);
      return;
    }
    try {
      const value = await api(
        base + "register-amended-acceptance-support",
        "POST",
        command,
      );
      const r = await matchedAmendedRegistration(
        value,
        binding,
        command,
        "register",
      );
      if (!current(id)) return;
      if (!r || r.status === "history_not_found")
        throw Error("尚未确认登记结果。请按原命令查询历史，不会自动再次登记。");
      await onLocated(r, command);
    } catch (e) {
      if (!current(id)) return;
      if (amendedRegistrationRejected(e)) {
        onRejected(
          command,
          `本次登记已被拒绝：${e instanceof Error ? e.message : "请读取最新事项。"}`,
        );
        return;
      }
      setMessage("登记结果尚未确认。原命令已保留，请只查询本次登记历史。");
    } finally {
      finish(id);
    }
  }
  return (
    <form
      className="native-review native-acceptance native-amended-support"
      onSubmit={(e) => void submit(e)}
    >
      <span className="native-eyebrow">修订后事项 / 当前依据</span>
      <h3>核对修订后事项的当前依据</h3>
      <p>
        先选择事项并查看两份完整签名，再明确登记。登记时系统会重新独立核验；本次对照不改变责任、条款或原始期限。
      </p>
      <button
        type="button"
        className="secondary"
        disabled={busy || pending}
        onClick={() => void readChoices()}
      >
        读取修订事项清单
      </button>
      {choices && choices.effects.length > 0 && (
        <label>
          选择要核对的事项
          <select
            value={selected}
            disabled={busy}
            onChange={(e) => {
              invalidate();
              setSelected(e.target.value);
              setOriginal(null);
              setExpired(false);
            }}
          >
            <option value="">请选择，不自动选取</option>
            {choices.effects.map((x, i) => (
              <option key={x.future.objectId} value={x.future.objectId}>
                {i + 1}. {x.subject} · 修订生效 {x.effectiveAt}
              </option>
            ))}
          </select>
        </label>
      )}
      {choice && (
        <>
          <p>
            原接受：{choice.acceptedAt} · 修订生效：{choice.effectiveAt}
          </p>
          <button
            type="button"
            className="secondary"
            disabled={busy || pending}
            onClick={() => void readOriginal()}
          >
            读取完整原接受与修订签名
          </button>
        </>
      )}
      {original && (
        <>
          <div className="native-acceptance-comparison">
            <section>
              <h4>修订前</h4>
              <Terms record={original.records.prior} />
            </section>
            <section>
              <h4>修订后</h4>
              <Terms record={original.records.future} />
            </section>
          </div>
          <p>
            承接人：{text(payload(original.records.member.payload).label)} ·
            修订授权人：
            {text(payload(original.records.authorizer.payload).label)}
          </p>
          <p>
            原事项与接受登记保留完整沿革；这里的历史对照不表示当前来源、身份或外部事实已独立核实。
          </p>
          <section>
            <h4>原接受完整签名正文</h4>
            <pre className="native-receipt-original">
              {amendedOriginalText(original.originalAcceptance.originalBase64)}
            </pre>
          </section>
          <section>
            <h4>修订完整签名正文</h4>
            <pre className="native-receipt-original">
              {amendedOriginalText(original.amendment.originalBase64)}
            </pre>
          </section>
          <details>
            <summary>九个历史对象与完整引文</summary>
            <pre className="native-receipt-original">
              {JSON.stringify(
                { records: original.records, sources: original.sources },
                null,
                2,
              )}
            </pre>
          </details>
          {expired && (
            <p role="status">
              本次对照读取已到期，历史正文保留。请重新读取后再确认。
            </p>
          )}
          <label>
            <input
              type="checkbox"
              checked={ack}
              disabled={expired || busy || pending}
              onChange={(e) => setAck(e.target.checked)}
            />
            我已查看两份完整签名和逐项对照，明确要求重新核对当前依据。
          </label>
          <button type="submit" disabled={!ack || expired || busy || pending}>
            独立核验并登记当前依据
          </button>
        </>
      )}
      {message && <p role="status">{message}</p>}
      <button
        type="button"
        className="secondary"
        onClick={() => {
          invalidate();
          onCancel();
        }}
      >
        取消核对
      </button>
    </form>
  );
}
export function NativeAmendedSupportHistory({
  binding,
  command,
  onLocated,
}: Pick<Props, "binding" | "onLocated"> & {
  command: RegisterAmendedAcceptanceSupport;
}) {
  const [pending, setPending] = useState(false),
    [message, setMessage] = useState("");
  const serial = useRef(0),
    abort = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      ++serial.current;
      abort.current?.abort();
    },
    [],
  );
  return (
    <section className="native-review" role="status">
      <h3>核对这次当前依据登记的结果</h3>
      <p>
        原命令已保留。这里只查询历史，不恢复旧确认、不重新登记；未找到仍可能在途。
      </p>
      <button
        type="button"
        className="secondary"
        disabled={pending}
        onClick={async () => {
          const id = ++serial.current;
          setPending(true);
          const controller = new AbortController();
          abort.current = controller;
          try {
            const value = await api(
              base + "amended-acceptance-support-history",
              "POST",
              command,
              controller.signal,
            );
            const r = await matchedAmendedRegistration(
              value,
              binding,
              command,
              "history",
            );
            if (id !== serial.current) return;
            if (!r)
              throw Error(
                "历史响应与原命令不一致，定位已保留，请稍后再次核对。",
              );
            if (r.status === "history_not_found") {
              setMessage(
                "暂未找到，原请求仍可能在途。请稍后只读核对，不会换新命令重试。",
              );
              return;
            }
            await onLocated(r, command);
          } catch (e) {
            if (id === serial.current)
              setMessage(
                `暂不能确认原登记结果，定位已保留。${e instanceof Error ? e.message : "请稍后再核对。"}`,
              );
          } finally {
            if (id === serial.current) setPending(false);
          }
        }}
      >
        只查询本次登记历史
      </button>
      <p>{message}</p>
      <details>
        <summary>本次命令定位明细</summary>
        <p>
          {command.input.scope} · {command.idempotencyKey} ·{" "}
          {command.future.objectId}
        </p>
      </details>
    </section>
  );
}
