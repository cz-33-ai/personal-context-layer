"use client";
import { useEffect, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type {
  AcceptanceSupportChoice,
  AcceptanceSupportChoices,
  AcceptanceSupportOriginal,
} from "../shared/acceptance-support";
import {
  currentSupportChoices,
  supportChoiceKey,
} from "../shared/acceptance-support-review";
import type { ConsumeAcceptanceAmendment } from "../shared/acceptance-amendment-consumption";
import type { AmendmentStoreBinding } from "../shared/acceptance-amendment-store-client";
import type { AmendmentStoreLocator } from "../shared/acceptance-amendment-store-locator";
import type {
  AmendmentConsumptionResponse,
  AmendmentMaterialsResponse,
} from "../shared/acceptance-amendment-workbench";
import {
  amendmentFileBytes,
  matchedAmendmentOriginal,
  amendmentMatchesOriginal,
  matchedMaterials,
  matchedStoredMaterial,
  matchedConsumption,
  sendAmendmentStore,
  sendAmendmentConsumption,
  type AmendmentFile,
} from "../shared/acceptance-amendment-material-client";
import { workspaceApi, WorkspaceApiError } from "./workspace-api";
const base = "/v2/workspace/business-sources/";
function SignedComparison({ file }: { file: AmendmentFile }) {
  const p = file.material.payload,
    labels: Record<string, string> = {
      dueAt: "日期",
      deliverable: "交付物",
      completionCriterion: "完成标准",
    };
  const personLabel = (role: string) => {
    const effect = p.originalEffect as Record<string, unknown>,
      record = effect[
        role === "obligation_holder_consent" ? "member" : "authorizer"
      ] as { payload?: { label?: string; name?: string } };
    return (
      record?.payload?.label ||
      record?.payload?.name ||
      "材料所列准确人物（见完整原文）"
    );
  };
  return (
    <div className="source-card">
      <h4>材料声明的修订</h4>
      <p>
        生效：{p.effectiveAt} · 签发：{p.issuedAt} · 到期：{p.expiresAt}
      </p>
      <dl>
        {p.changes.map((c) => (
          <div key={c.field}>
            <dt>{labels[c.field]}</dt>
            <dd>
              原值：{String(c.expected ?? "未填写")} → 拟值：
              {String(c.proposed ?? "未填写")}
            </dd>
          </div>
        ))}
      </dl>
      <p>原责任与其他条款保持；仅签名材料中的同责任修订可应用。</p>
      {p.parties.map((x) => (
        <p key={x.role}>
          {x.role === "obligation_holder_consent"
            ? "承接责任人同意"
            : "条款修订授权"}{" "}
          · {personLabel(x.role)} · 同意时间：{x.consentedAt}
        </p>
      ))}
      <p className="muted">
        以上是材料声明，尚未证明当前身份、角色或同意。保存和应用各自重新核验。
      </p>
      <details open>
        <summary>完整修订签名原文与全部条款</summary>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {file.text}
        </pre>
      </details>
    </div>
  );
}
export default function NativeAcceptanceAmendment({
  target,
  context,
  binding,
  scope,
  busy,
  onCancel,
  onStorePending,
  onStoreSent,
  onStoreRejected,
  onConsumptionRejected,
  onConsumptionPending,
  onConsumptionLocated,
  onUncertain,
}: {
  target: MemoryRecord;
  context: PublishedContext;
  binding: AmendmentStoreBinding;
  scope: string;
  busy: boolean;
  onCancel: () => void;
  onStorePending: (locator: AmendmentStoreLocator) => unknown;
  onStoreSent: () => void;
  onStoreRejected: (locator: AmendmentStoreLocator, message: string) => void;
  onConsumptionRejected: (
    command: ConsumeAcceptanceAmendment,
    message: string,
  ) => void;
  onConsumptionPending: (command: ConsumeAcceptanceAmendment) => unknown;
  onConsumptionLocated: (
    result: AmendmentConsumptionResponse,
    command: ConsumeAcceptanceAmendment,
  ) => Promise<void>;
  onUncertain: () => void;
}) {
  const member =
    target.payload.kind === "future_item"
      ? target.payload.terms?.handoverBasis?.member
      : null;
  const input = member
    ? {
        scope,
        writeEpoch: binding.writeEpoch,
        target: { objectId: target.id, revision: target.revision },
        member,
        context: {
          contextId: context.contextId,
          freshnessToken: context.freshnessToken,
        },
      }
    : null;
  const [choices, setChoices] = useState<AcceptanceSupportChoice[]>([]),
    [selected, setSelected] = useState("");
  const [original, setOriginal] = useState<AcceptanceSupportOriginal | null>(
      null,
    ),
    [local, setLocal] = useState<AmendmentFile | null>(null);
  const [materials, setMaterials] = useState<AmendmentMaterialsResponse | null>(
      null,
    ),
    [storedChoice, setStoredChoice] = useState(""),
    [stored, setStored] = useState<AmendmentFile | null>(null);
  const [confirmed, setConfirmed] = useState(false),
    [until, setUntil] = useState(0),
    [clock, setClock] = useState(0),
    [originalUntil, setOriginalUntil] = useState(0),
    [pending, setPending] = useState(false),
    [message, setMessage] = useState("");
  const serial = useRef(0),
    abort = useRef<AbortController | null>(null),
    writing = useRef(false);
  useEffect(
    () => () => {
      ++serial.current;
      abort.current?.abort();
    },
    [],
  );
  const lastTime = useRef(0);
  const choice = choices.find((c) => supportChoiceKey(c) === selected),
    saved = materials?.materials.find((c) => c.sourceId === storedChoice);
  const deadline = Math.min(
    until,
    originalUntil,
    Date.parse(context.expiresAt),
    Date.parse(
      (stored ?? local)?.material.payload.expiresAt ?? context.expiresAt,
    ),
  );
  useEffect(() => {
    const timer = setInterval(() => {
      const n = Date.now();
      if ((lastTime.current && n < lastTime.current) || n >= deadline) {
        setConfirmed(false);
      }
      if (lastTime.current && n < lastTime.current) setUntil(0);
      lastTime.current = n;
      setClock(n);
    }, 200);
    return () => clearInterval(timer);
  }, [deadline]);
  const active = clock > 0 && clock < deadline;
  const consumptionReady =
    active &&
    !!stored &&
    Date.parse(stored.material.payload.effectiveAt) <= clock;
  function invalidate() {
    ++serial.current;
    abort.current?.abort();
    setConfirmed(false);
    setUntil(0);
    setMessage("");
  }
  function clearMaterial() {
    setOriginalUntil(0);
    setOriginal(null);
    setLocal(null);
    setStored(null);
    setMaterials(null);
    setStoredChoice("");
  }
  async function read(
    task: (signal: AbortSignal, id: number) => Promise<void>,
  ) {
    invalidate();
    const id = serial.current,
      controller = new AbortController();
    abort.current = controller;
    setPending(true);
    try {
      await task(
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        id,
      );
    } catch (e) {
      if (id === serial.current)
        setMessage(e instanceof Error ? e.message : "暂不能读取完整材料。");
    } finally {
      if (id === serial.current) setPending(false);
    }
  }
  function guard(id: number) {
    if (
      id !== serial.current ||
      Date.now() >= deadline ||
      Date.now() >= Date.parse(context.expiresAt)
    )
      throw Error("确认已到期，请重新读取完整材料。");
  }
  return (
    <section className="native-review">
      <h3>用签名材料修订已有承接</h3>
      <p>
        先选择准确承接并读取原始依据。保存材料后，重新读取事项与已存原文，再单独应用修订。
      </p>
      <button
        className="secondary"
        disabled={busy || pending || !input}
        onClick={() =>
          void read(async (signal, id) => {
            clearMaterial();
            setSelected("");
            setChoices([]);
            const r = await workspaceApi<AcceptanceSupportChoices>(
              base + "acceptance-support-effects",
              "POST",
              { input },
              signal,
            );
            if (id !== serial.current) return;
            if (!input || !currentSupportChoices(r, input))
              throw Error("承接清单不完整，请重新读取事项。");
            setChoices(r.effects);
          })
        }
      >
        读取完整承接清单
      </button>
      <label>
        选择要修订的承接
        <select
          value={selected}
          disabled={busy || pending}
          onChange={(e) => {
            invalidate();
            clearMaterial();
            setSelected(e.target.value);
          }}
        >
          <option value="">请选择，不会自动选定</option>
          {choices.map((c) => (
            <option key={supportChoiceKey(c)} value={supportChoiceKey(c)}>
              {c.subject} · 接受于 {c.acceptedAt}
            </option>
          ))}
        </select>
      </label>
      <button
        className="secondary"
        disabled={busy || pending || !choice}
        onClick={() =>
          void read(async (signal, id) => {
            clearMaterial();
            const started = Date.now();
            const r = await workspaceApi<AcceptanceSupportOriginal>(
              base + "acceptance-support-original",
              "POST",
              { input, future: choice!.future },
              signal,
            );
            if (id !== serial.current) return;
            if (
              !input ||
              !(await matchedAmendmentOriginal(r, binding, input, choice!))
            )
              throw Error("原接受材料与选择不一致。");
            if (id !== serial.current) return;
            setOriginal(r);
            setOriginalUntil(
              Math.min(started + 10000, Date.parse(context.expiresAt)),
            );
            setUntil(Math.min(started + 10000, Date.parse(context.expiresAt)));
          })
        }
      >
        读取完整原接受材料
      </button>
      {original && (
        <div className="source-card">
          <h4>原承接与历史依据</h4>
          <p>
            {original.comparison.future.payload.kind === "future_item"
              ? original.comparison.future.payload.subject
              : ""}
          </p>
          <details open>
            <summary>完整原签名、条款、人物与历史对象</summary>
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {JSON.stringify(
                {
                  ...original.comparison,
                  originalSignature: JSON.parse(
                    new TextDecoder().decode(
                      Uint8Array.from(
                        atob(original.comparison.originalBase64),
                        (c) => c.charCodeAt(0),
                      ),
                    ),
                  ),
                },
                null,
                2,
              )}
            </pre>
          </details>
        </div>
      )}
      {original && (
        <>
          <h4>保存新的签名材料</h4>
          <label>
            选择完整修订签名文件
            <input
              type="file"
              accept="application/json,.json"
              disabled={busy || pending}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                invalidate();
                setLocal(null);
                setStored(null);
                setConfirmed(false);
                if (!file) return;
                const id = serial.current,
                  started = Date.now();
                setPending(true);
                try {
                  if (file.size < 1 || file.size > 262144)
                    throw Error(
                      "材料须为完整的 256KiB 以内规范 UTF8 签名文件。",
                    );
                  const parsed = amendmentFileBytes(
                    new Uint8Array(await file.arrayBuffer()),
                  );
                  if (id !== serial.current) return;
                  if (!amendmentMatchesOriginal(parsed, binding, original))
                    throw Error("材料不属于所选承接，或原条款不一致。");
                  setLocal(parsed);
                  setUntil(
                    Math.min(started + 10000, Date.parse(context.expiresAt)),
                  );
                } catch (e) {
                  if (id === serial.current)
                    setMessage(
                      e instanceof Error ? e.message : "材料无法读取。",
                    );
                } finally {
                  if (id === serial.current) setPending(false);
                }
              }}
            />
          </label>
          <p className="muted">
            文件只在本页内存中处理，不保存到浏览器缓存。关闭面板后须重新选择。
          </p>
          {local && (
            <>
              <SignedComparison file={local} />
              <label>
                <input
                  type="checkbox"
                  checked={confirmed && active}
                  disabled={!active || busy || pending}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                我已核对完整原新材料，明确保存这份修订材料。
              </label>
              <button
                disabled={!confirmed || !active || busy || pending}
                onClick={async () => {
                  if (!input || !choice || !local || writing.current) return;
                  const id = serial.current,
                    controller = new AbortController();
                  abort.current = controller;
                  writing.current = true;
                  setPending(true);
                  let sent = false,
                    rejected = false,
                    pendingLocator: AmendmentStoreLocator | null = null;
                  try {
                    await sendAmendmentStore(
                      {
                        input,
                        future: choice.future,
                        effect: "store_same_holder_terms_amendment",
                        originalBase64: local.originalBase64,
                        idempotencyKey: crypto.randomUUID(),
                      },
                      (locator) => {
                        onStorePending(locator);
                        pendingLocator = locator;
                      },
                      () => guard(id),
                      async (command) => {
                        sent = true;
                        return workspaceApi(
                          base + "store-acceptance-amendment",
                          "POST",
                          command,
                          controller.signal,
                        );
                      },
                    );
                  } catch (e) {
                    if (
                      sent &&
                      pendingLocator &&
                      id === serial.current &&
                      e instanceof WorkspaceApiError &&
                      [400, 401, 403, 409, 413, 422].includes(e.status)
                    ) {
                      rejected = true;
                      onStoreRejected(pendingLocator, e.message);
                    }
                    if (!sent && id === serial.current)
                      setMessage(
                        e instanceof Error ? e.message : "未发送保存。",
                      );
                  } finally {
                    writing.current = false;
                    if (id === serial.current) {
                      setPending(false);
                      setConfirmed(false);
                    }
                    if (sent && !rejected && id === serial.current)
                      onStoreSent();
                  }
                }}
              >
                明确保存材料
              </button>
            </>
          )}
          <h4>使用已经保存的材料</h4>
          <p>已保存材料可在刷新或定位清除后重新进入，无需再保存一次。</p>
          <button
            className="secondary"
            disabled={busy || pending}
            onClick={() =>
              void read(async (signal, id) => {
                setLocal(null);
                setStored(null);
                setStoredChoice("");
                setMaterials(null);
                const r = await workspaceApi(
                  base + "acceptance-amendment-materials",
                  "POST",
                  { input, future: choice!.future },
                  signal,
                );
                if (id !== serial.current) return;
                const parsed = input
                  ? matchedMaterials(
                      r,
                      binding,
                      { input, future: choice!.future },
                      Date.now(),
                    )
                  : null;
                if (!parsed) throw Error("已存材料清单无法准确核对。");
                setMaterials(parsed);
                setUntil(Date.parse(parsed.validUntil));
              })
            }
          >
            查找已保存的完整材料
          </button>
          {materials && (
            <>
              <p>
                {materials.materialState === "absent"
                  ? "没有这项承接的已存材料。"
                  : materials.materialState === "deleted"
                    ? "材料已删除，历史不会恢复正文。"
                    : "请选择已保存材料，再主动读取完整原文。"}
              </p>
              <label>
                选择已保存材料
                <select
                  value={storedChoice}
                  disabled={busy || pending}
                  onChange={(e) => {
                    invalidate();
                    setStored(null);
                    setStoredChoice(e.target.value);
                  }}
                >
                  <option value="">请选择已保存材料</option>
                  {materials.materials.map((c) => (
                    <option key={c.sourceId} value={c.sourceId}>
                      签名修订材料 · 保存于 {c.storedVerifiedAt}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <button
            className="secondary"
            disabled={busy || pending || !saved}
            onClick={() =>
              void read(async (signal, id) => {
                setStored(null);
                const started = Date.now();
                const r = await workspaceApi(
                  base +
                    "acceptance-amendments/" +
                    encodeURIComponent(saved!.sourceId),
                  "GET",
                  undefined,
                  signal,
                );
                const file = await matchedStoredMaterial(
                  r,
                  binding,
                  original,
                  saved!,
                );
                if (id !== serial.current) return;
                if (!file) throw Error("已存原文与所选材料不一致。");
                setStored(file);
                setUntil(
                  Math.min(started + 10000, Date.parse(context.expiresAt)),
                );
              })
            }
          >
            读取所选已存完整原文
          </button>
          {stored && (
            <>
              <SignedComparison file={stored} />
              {Date.parse(stored.material.payload.effectiveAt) > clock && (
                <p>
                  材料声明的生效时间尚未到。请到时重新读取并核对，不会自动应用。
                </p>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={confirmed && active}
                  disabled={!consumptionReady || busy || pending}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                我已核对这份已存完整原文，明确应用其中的修订。
              </label>
              <button
                disabled={!confirmed || !consumptionReady || busy || pending}
                onClick={async () => {
                  if (!input || !choice || !saved || writing.current) return;
                  const command: ConsumeAcceptanceAmendment = {
                      input,
                      future: choice.future,
                      sourceId: saved.sourceId,
                      effect: "consume_same_holder_terms_amendment",
                      idempotencyKey: crypto.randomUUID(),
                    },
                    id = serial.current;
                  let sent = false;
                  const controller = new AbortController();
                  abort.current = controller;
                  writing.current = true;
                  setPending(true);
                  try {
                    const value = await sendAmendmentConsumption(
                      command,
                      onConsumptionPending,
                      () => guard(id),
                      async (c) => {
                        sent = true;
                        return workspaceApi(
                          base + "consume-acceptance-amendment",
                          "POST",
                          c,
                          controller.signal,
                        );
                      },
                    );
                    const result = await matchedConsumption(
                      value,
                      binding,
                      command,
                    );
                    if (!result || result.status === "history_not_found")
                      throw Error();
                    if (id !== serial.current) return;
                    await onConsumptionLocated(result, command);
                  } catch (e) {
                    if (
                      sent &&
                      id === serial.current &&
                      e instanceof WorkspaceApiError &&
                      [400, 401, 403, 409, 413, 422].includes(e.status)
                    )
                      onConsumptionRejected(command, e.message);
                    else if (sent && id === serial.current) onUncertain();
                    else if (id === serial.current)
                      setMessage(
                        e instanceof Error ? e.message : "未发送应用。",
                      );
                  } finally {
                    writing.current = false;
                    if (id === serial.current) {
                      setPending(false);
                      setConfirmed(false);
                    }
                  }
                }}
              >
                明确应用这份修订
              </button>
            </>
          )}
        </>
      )}
      {(local || stored) && !active && (
        <p role="status">
          本次确认已到期。请重新读取完整材料，当前条款尚未因此改变。
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <button
        className="secondary"
        onClick={() => {
          invalidate();
          onCancel();
        }}
      >
        取消并关闭
      </button>
    </section>
  );
}
export function NativeAmendmentConsumptionHistory({
  binding,
  command,
  onLocated,
}: {
  binding: AmendmentStoreBinding;
  command: ConsumeAcceptanceAmendment;
  onLocated: (
    r: AmendmentConsumptionResponse,
    c: ConsumeAcceptanceAmendment,
  ) => Promise<void>;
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
    <section className="native-review">
      <h3>核对这次修订应用的结果</h3>
      <p>这里只查询原命令历史，不会重新应用或换新命令。未找到仍可能在途。</p>
      <button
        className="secondary"
        disabled={pending}
        onClick={async () => {
          const id = ++serial.current,
            controller = new AbortController();
          abort.current = controller;
          setPending(true);
          try {
            const value = await workspaceApi(
                base + "acceptance-amendment-consumption-history",
                "POST",
                command,
                controller.signal,
              ),
              r = await matchedConsumption(value, binding, command);
            if (id !== serial.current) return;
            if (!r || r.status === "consumed") throw Error();
            if (r.status === "history_not_found") {
              setMessage(
                "暂未找到，原应用仍可能在途。定位已保留，请稍后只查询历史。",
              );
              return;
            }
            await onLocated(r, command);
          } catch {
            if (id === serial.current)
              setMessage(
                "暂不能确认原应用结果，定位已保留。查询失败不表示应用失败。",
              );
          } finally {
            if (id === serial.current) setPending(false);
          }
        }}
      >
        只查询本次修订应用历史
      </button>
      {message && <p>{message}</p>}
    </section>
  );
}
