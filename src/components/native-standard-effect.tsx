"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MemoryRecord, PublishedContext } from "../shared/context-layer";
import type { InspectFutureHandover } from "../shared/future-handover";
import type {
  StandardEffect,
  StandardEffectPreview,
  StandardEffectMaterialList,
  StandardEffectBusinessChoice,
  StandardEffectStandardChoice,
} from "../shared/standard-effect-preview";
import {
  currentStandardEffectReview,
  sameHandoverFrame,
  standardEffectExplanation,
} from "../shared/standard-effect-review";
import { receiptOriginalText } from "../shared/handover-acceptance";
import { workspaceApi as api } from "./workspace-api";
const person = (record: MemoryRecord | null) =>
  record?.payload.kind === "entity"
    ? record.payload.label
    : "按原事项完整责任条款";
type MaterialList<T> = StandardEffectMaterialList<T>;
export default function NativeStandardEffect({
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
    effect: StandardEffect,
    standardSourceId: string,
  ) => Promise<void>;
}) {
  const basis =
    target.payload.kind === "future_item"
      ? target.payload.terms?.handoverBasis
      : undefined;
  const input = useMemo<InspectFutureHandover | null>(
    () =>
      basis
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
        : null,
    [
      basis,
      scope,
      writeEpoch,
      target.id,
      target.revision,
      context.contextId,
      context.freshnessToken,
    ],
  );
  const [businesses, setBusinesses] = useState<
      StandardEffectBusinessChoice[] | null
    >(null),
    [standards, setStandards] = useState<StandardEffectStandardChoice[] | null>(
      null,
    ),
    [effect, setEffect] = useState<StandardEffect | "">(""),
    [source, setSource] = useState(""),
    [standard, setStandard] = useState(""),
    [businessText, setBusinessText] = useState(""),
    [standardText, setStandardText] = useState(""),
    [result, setResult] = useState<StandardEffectPreview | null>(null),
    [ack, setAck] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const generation = useRef(0),
    working = useRef(false),
    form = useRef<HTMLFormElement>(null);
  const discard = useCallback(() => {
    ++generation.current;
  }, []);
  function invalidate() {
    ++generation.current;
    setResult(null);
    setAck(false);
    setError("");
    setNotice("");
  }
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      if (!input) return;
      void api<MaterialList<StandardEffectBusinessChoice>>(
        "/v2/workspace/business-sources/standard-effect-sources",
        "POST",
        { input },
      )
        .then((r) => {
          if (!alive) return;
          if (!r.complete || !sameHandoverFrame(r.input, input))
            throw Error("读取已变化，请重新打开核对。");
          setBusinesses(r.materials);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    }, 0);
    return () => {
      alive = false;
      discard();
      clearTimeout(timer);
    };
  }, [input, discard]);
  useEffect(() => {
    if (!input || !source) return;
    let alive = true;
    const request = generation.current;
    void Promise.all([
      api<MaterialList<StandardEffectStandardChoice>>(
        `/v2/workspace/business-sources/${source}/standard-effect-standards`,
        "POST",
        { input },
      ),
      api<{ originalBase64: string }>(
        `/v2/workspace/business-sources/${source}`,
      ),
    ])
      .then(([list, raw]) => {
        if (!alive || request !== generation.current) return;
        if (!list.complete || !sameHandoverFrame(list.input, input))
          throw Error("标准清单已变化，请重新读取。");
        setBusinessText(receiptOriginalText(raw.originalBase64));
        setStandards(list.materials);
      })
      .catch((e) => {
        if (alive && request === generation.current) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [source, input, effect]);
  useEffect(() => {
    if (!standard) return;
    let alive = true;
    const request = generation.current;
    void api<{ originalBase64: string }>(
      `/v2/workspace/standard-sources/${standard}`,
    )
      .then((raw) => {
        if (alive && request === generation.current)
          setStandardText(receiptOriginalText(raw.originalBase64));
      })
      .catch((e) => {
        if (alive && request === generation.current) setError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [standard, input, effect]);
  const deadline = result?.validUntil ? Date.parse(result.validUntil) : null;
  useEffect(() => {
    if (deadline === null) return;
    const expire = () => {
      if (Date.now() >= deadline) {
        ++generation.current;
        setResult(null);
        setAck(false);
        setNotice("本次核验已到期。原文可继续查看，请重新核验后再确认。");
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
  const selection = standards?.find((s) => s.sourceId === standard),
    business = businesses?.find((s) => s.sourceId === source);
  const recorded =
    effect === "declare_original_release_standard" &&
    selection?.declarationRecorded;
  const reviewed = result?.preview;
  // The response and every submit are checked against the clock; expiry clears the review.
  const valid = !!(reviewed && result?.status === "reviewed" && !error);
  async function preview() {
    if (
      !input ||
      !effect ||
      !source ||
      !standard ||
      working.current ||
      busy ||
      recorded
    )
      return;
    invalidate();
    const request = generation.current;
    working.current = true;
    setPending(true);
    try {
      const response = await api<StandardEffectPreview>(
        `/v2/workspace/business-sources/${source}/preview-standard-effect`,
        "POST",
        { input, effect, standardSourceId: standard },
      );
      if (request !== generation.current) return;
      if (response.status !== "reviewed") {
        setNotice(standardEffectExplanation(response.reason));
        return;
      }
      if (
        !currentStandardEffectReview(
          response,
          input,
          effect,
          source,
          standard,
          Date.now(),
        ) ||
        !response.preview
      )
        throw Error("核验窗口已结束或选择已变化，请重新核验。");
      setBusinessText(
        receiptOriginalText(response.preview.business.originalBase64),
      );
      setStandardText(
        receiptOriginalText(response.preview.standard.originalBase64),
      );
      setResult(response);
    } catch (e) {
      if (request === generation.current)
        setError(e instanceof Error ? e.message : "核验未完成");
    } finally {
      working.current = false;
      setPending(false);
    }
  }
  async function saveStandard() {
    if (!input || !source || working.current || busy) return;
    invalidate();
    setStandard("");
    setStandardText("");
    const request = generation.current;
    working.current = true;
    setPending(true);
    try {
      const response = await api<{ status: string; reason?: string }>(
        `/v2/workspace/business-sources/${source}/standard-source`,
        "POST",
        { input },
      );
      if (request !== generation.current) return;
      if (!["stored", "already_stored"].includes(response.status)) {
        setNotice(standardEffectExplanation(response.reason));
        return;
      }
      const list = await api<MaterialList<StandardEffectStandardChoice>>(
        `/v2/workspace/business-sources/${source}/standard-effect-standards`,
        "POST",
        { input },
      );
      if (request !== generation.current) return;
      if (!list.complete || !sameHandoverFrame(list.input, input))
        throw Error("读取已变化，请重新读取后选择标准。");
      setStandards(list.materials);
      setNotice(
        "标准原文已保存或已有相同材料。请选择准确标准后核验；没有登记标准声明或责任解除。",
      );
    } catch (e) {
      if (request === generation.current)
        setError(e instanceof Error ? e.message : "标准原文未能读取");
    } finally {
      working.current = false;
      setPending(false);
    }
  }
  const terms =
    target.payload.kind === "future_item" ? target.payload.terms : undefined;
  return (
    <form
      ref={form}
      className="native-review-form native-standard-effect"
      onSubmit={async (e) => {
        e.preventDefault();
        if (
          !input ||
          !effect ||
          !result ||
          !ack ||
          working.current ||
          busy ||
          recorded ||
          !currentStandardEffectReview(
            result,
            input,
            effect,
            source,
            standard,
            Date.now(),
          )
        )
          return;
        working.current = true;
        setPending(true);
        setAck(false);
        try {
          await onSubmit(source, input, effect, standard);
        } catch (e) {
          invalidate();
          setError(
            e instanceof Error ? e.message : "保存未完成，请重新读取核对历史。",
          );
        } finally {
          working.current = false;
          setPending(false);
        }
      }}
    >
      <span className="native-eyebrow">标准与原责任 · 原文核对</span>
      <h3>
        {target.payload.kind === "future_item"
          ? target.payload.subject
          : "所选事项"}
      </h3>
      <p className="muted">
        分别登记标准声明或原责任解除。预览不改变事项，确认时会重新核验来源。
      </p>
      <label>
        本次要登记什么
        <select
          value={effect}
          disabled={busy || pending}
          onChange={(e) => {
            invalidate();
            setEffect(e.target.value as StandardEffect | "");
          }}
        >
          <option value="">请选择本次目的</option>
          <option value="declare_original_release_standard">
            登记标准声明 · 保留原义务
          </option>
          <option value="release_original_obligation">
            登记原责任解除 · 不表示完成
          </option>
        </select>
      </label>
      <label>
        业务材料
        <select
          value={source}
          disabled={busy || pending || !businesses || !effect}
          onChange={(e) => {
            invalidate();
            setSource(e.target.value);
            setStandard("");
            setStandards(null);
            setBusinessText("");
            setStandardText("");
          }}
        >
          <option value="">请选择这项准确版本的材料</option>
          {businesses?.map((s) => (
            <option key={s.sourceId} value={s.sourceId}>
              {s.issuerId} · {s.sourceId} · {s.effectiveAt}
            </option>
          ))}
        </select>
      </label>
      {businesses?.length === 0 && (
        <p>
          当前版本没有完整业务材料。可在接手工作台的“保存新的完整原始凭据”入口保存材料，再重新读取；保存原文不会登记接手或解除。
        </p>
      )}
      <label>
        对应标准
        <select
          value={standard}
          disabled={busy || pending || !standards || !effect}
          onChange={(e) => {
            invalidate();
            setStandard(e.target.value);
            setStandardText("");
          }}
        >
          <option value="">请选择准确标准，不默认使用最近一份</option>
          {standards?.map((s) => (
            <option key={s.sourceId} value={s.sourceId}>
              {s.issuerId} · 标准版本 {s.standardRevision} · {s.sourceId}
              {s.declarationRecorded ? " · 已有标准声明沿革" : ""}
            </option>
          ))}
        </select>
      </label>
      {standards?.length === 0 && (
        <p>
          所选材料尚无准确匹配的完整标准。需要由已配置的标准来源提供；不能用本人说明代替。
        </p>
      )}
      <button
        type="button"
        className="secondary"
        disabled={busy || pending || !source || !effect || !businessText}
        onClick={() => void saveStandard()}
      >
        读取并保存当前标准原文
      </button>
      <p className="muted">
        从已配置的标准来源读取完整原文，保存材料不会登记声明或解除，也不会延长已有材料的期限。
      </p>
      {recorded && (
        <p role="status">
          已有标准声明沿革，无需重复登记。声明不表示条件满足或原责任解除。
        </p>
      )}
      {effect === "release_original_obligation" &&
        business &&
        !business.hasReleaseClaim && (
          <p>这份业务材料没有解除声明。核验不会把接手或本人报告补成解除。</p>
        )}
      <div className="native-acceptance-comparison">
        <section>
          <span className="native-eyebrow">原事项</span>
          <h4>
            {reviewed ? person(reviewed.originalResponsible) : "沿用原责任"}
          </h4>
          <p>交付物：{terms?.deliverable || "未明确"}</p>
          <p>完成标准：{terms?.completionCriterion || "未明确"}</p>
          <p>解除条件：{basis?.releaseCondition || "未明确"}</p>
          <p>报告有效时间：{basis?.effectiveAt || "未明确"}</p>
        </section>
        <section>
          <span className="native-eyebrow">本次登记的含义</span>
          <h4>
            {effect === "release_original_obligation"
              ? "原责任解除"
              : effect
                ? "标准来源声明"
                : "先选择目的"}
          </h4>
          <p>
            {effect === "release_original_obligation"
              ? "只将准确原义务登记为已解除，完整保留旧版本与条款。不是完成或取消，不确认新人物接受。"
              : "只登记来源对标准的声明，原义务保留。不是条件已经满足或责任解除。"}
          </p>
          <p>另一主体的独立义务保持原有状态与支撑期限。</p>
        </section>
      </div>
      <div className="native-standard-originals">
        <details open>
          <summary>完整业务原签名正文</summary>
          {businessText ? (
            <pre className="source-quote native-receipt-original">
              {businessText}
            </pre>
          ) : (
            <p className="muted">选择业务材料后查看。</p>
          )}
        </details>
        <details open>
          <summary>完整标准原签名正文</summary>
          {standardText ? (
            <pre className="source-quote native-receipt-original">
              {standardText}
            </pre>
          ) : (
            <p className="muted">选择准确标准后查看。</p>
          )}
        </details>
      </div>
      <p className="muted">
        以上是保存的原始材料。只有本次独立核验通过后才能确认；未独立核实外部业务事实。
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button
        type="button"
        className="secondary"
        disabled={
          busy ||
          pending ||
          !effect ||
          !source ||
          !standard ||
          !businessText ||
          !standardText ||
          !!recorded
        }
        onClick={() => void preview()}
      >
        {pending ? "正在核验…" : "核验当前条件并对照"}
      </button>
      {reviewed && valid && (
        <>
          <dl className="native-standard-claims">
            <dt>标准声明者</dt>
            <dd>{reviewed.claims.declarerPrincipalId}</dd>
            <dt>解除主体</dt>
            <dd>{reviewed.claims.releasePrincipalId}</dd>
            <dt>标准原始声明时间</dt>
            <dd>{reviewed.claims.declaredAt}</dd>
            <dt>条件满足时间</dt>
            <dd>
              {reviewed.claims.satisfiedAt || "本次标准声明不表示条件满足"}
            </dd>
          </dl>
          <details open>
            <summary>全部条件锚点与原事项依据</summary>
            {reviewed.claims.conditionAnchors.map((a, i) => (
              <p key={i}>
                锚点 {i + 1} · {a.sourceId} · 版本 {a.revision} · {a.digest}
              </p>
            ))}
            <p className="muted">
              锚点摘要来自来源声明，不代表已独立取得或核实外部全文。
            </p>
            {reviewed.sources.map((s, i) => (
              <blockquote className="source-quote" key={i}>
                {s.quote}
                <small>
                  {" "}
                  · 来源 {s.captureId} · 版本 {s.revision}
                </small>
              </blockquote>
            ))}
          </details>
          <details>
            <summary>完整事项条款与准确版本</summary>
            <pre className="source-quote native-receipt-original">
              {JSON.stringify(reviewed.target, null, 2)}
            </pre>
            <p>
              所选人物：{person(reviewed.member)} · {reviewed.member.id} · 版本{" "}
              {reviewed.member.revision}
            </p>
            <pre className="source-quote native-receipt-original">
              {JSON.stringify(
                {
                  business: {
                    sourceId: reviewed.business.sourceId,
                    originalDigest: reviewed.business.originalDigest,
                    payloadDigest: reviewed.business.payloadDigest,
                  },
                  standard: { ...reviewed.standard, originalBase64: undefined },
                },
                null,
                2,
              )}
            </pre>
          </details>
          <label className="native-check">
            <input
              type="checkbox"
              checked={ack}
              disabled={pending || busy}
              onChange={(e) => setAck(e.target.checked)}
            />
            {effect === "release_original_obligation"
              ? "已核对两份完整原文及解除条件；确认登记原责任解除，不表示事项完成。"
              : "已核对两份完整原文；确认只登记标准声明，原义务保留。"}
          </label>
        </>
      )}
      <div className="native-actions">
        <button
          type="submit"
          disabled={!valid || !ack || busy || pending || !!recorded}
        >
          {pending
            ? "正在重新核验…"
            : effect === "release_original_obligation"
              ? "重新核验并登记解除"
              : "重新核验并登记标准声明"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            invalidate();
            onCancel();
          }}
        >
          取消核对
        </button>
      </div>
    </form>
  );
}
