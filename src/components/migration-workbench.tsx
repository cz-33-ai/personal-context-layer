"use client";
import PreparedActivation from "./prepared-activation";
import { useRef, useState } from "react";
import {
  Download,
  FileText,
  Loader2,
  PauseCircle,
  Play,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  LegacyMigrationReport,
  LegacyMigrationInspection,
  MigrationWorkspaceStatus,
  MigrationReadiness,
} from "@/shared/legacy-migration";
import type { RestoreInspection } from "@/shared/portability";
import { portableArchiveMaxBytes } from "@/shared/portable-archive";

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/migration/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || "操作未完成，请重试。");
  return value as T;
}
const scopeLabel = (scope: string) =>
  scope === "work"
    ? "工作"
    : scope === "personal"
      ? "私人"
      : scope.replace("project:", "项目 · ");
const disposition = {
  mapped: "已找到对应记录",
  preserved_pending: "保留，等待核对",
  excluded: "已删除，不恢复正文",
  conflict: "需要先修正",
};
export default function MigrationWorkbench({
  status,
  onChange,
}: {
  status: MigrationWorkspaceStatus | null;
  onChange: (next: MigrationWorkspaceStatus) => void;
}) {
  const [report, setReport] = useState<LegacyMigrationReport | null>(null),
    [working, setWorking] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [confirmStart, setConfirmStart] = useState(false);
  const [selected, setSelected] = useState("");
  // Keep the same request across an uncertain network result; the server owns all state.
  const [readiness, setReadiness] = useState<MigrationReadiness | null>(null);
  const [readinessBasis, setReadinessBasis] = useState("");
  const [reportRun, setReportRun] = useState<string | null>(null);
  const archiveInput = useRef<HTMLInputElement>(null);
  const pending = useRef<{ action: string; body: unknown } | null>(null);
  const paused = status?.mode === "maintenance",
    ticket = status?.maintenance;
  const preparation =
    status?.preparation?.status === "prepared_isolated"
      ? status.preparation
      : null;
  const displayed =
    (report && (!reportRun || preparation?.runId === reportRun)
      ? report
      : null) || preparation?.report;
  const choices = [
    ...(status?.sources ?? []).map((s) => ({ ...s, type: "source" as const })),
    ...(status?.items ?? []).map((s) => ({ ...s, type: "item" as const })),
  ];
  const target = choices.find((s) => `${s.type}:${s.id}` === selected);
  async function sync() {
    const next = await request<MigrationWorkspaceStatus>("status");
    onChange(next);
    return next;
  }
  async function act(action: string, fn: () => Promise<void>) {
    setReadiness(null);
    setWorking(action);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作未完成，请重试。");
      try {
        await sync();
      } catch {
        /* Keep the error and retry controls available. */
      }
    } finally {
      setWorking("");
    }
  }
  function input(action: string, create: () => unknown) {
    if (pending.current?.action !== action)
      pending.current = { action, body: create() };
    return pending.current.body;
  }
  function completed() {
    pending.current = null;
  }
  async function check() {
    const value = await request<LegacyMigrationReport>(
      "preview",
      paused ? { maintenance: ticket } : undefined,
    );
    setReportRun(null);
    setReport(value);
    setNotice("资料已逐条检查。结果对应本次检查时间。");
  }
  async function start() {
    if (!status) return;
    await request(
      "maintenance",
      input(`start:${status.writeEpoch}`, () => ({
        token: crypto.randomUUID(),
        epoch: status.writeEpoch,
      })),
    );
    completed();
    setConfirmStart(false);
    setReport(null);
    await sync();
    setNotice("已暂停工作台。可以核对资料，也可以随时恢复工作。");
  }
  async function prepare() {
    if (!ticket) return;
    const current = await request<LegacyMigrationReport>("preview", {
      maintenance: ticket,
    });
    setReport(current);
    if (current.status === "blocked") {
      setError("请先处理下方问题，再重新检查。");
      return;
    }
    const result = await request<LegacyMigrationInspection>("prepare", {
      maintenance: ticket,
      snapshotToken: current.snapshotToken,
    });
    await sync();
    setReportRun(result.status === "prepared_isolated" ? result.runId : null);
    setReport(result.status === "prepared_isolated" ? result.report : null);
    setNotice(
      result.status === "prepared_isolated"
        ? "检查副本已准备好，原工作台资料保持原样。"
        : "资料已有变化，请重新检查。",
    );
  }
  async function resume() {
    if (!ticket) return;
    await request("resume", ticket);
    completed();
    setReport(null);
    setSelected("");
    await sync();
    setNotice("已恢复工作。检查副本和旧下载凭据已撤销。");
  }
  async function remove() {
    if (!target || !ticket) return;
    await request(
      "delete",
      input(`delete:${selected}:${ticket.token}:${ticket.epoch}`, () => ({
        maintenance: ticket,
        entityType: target.type,
        entityId: target.id,
        idempotencyKey: crypto.randomUUID(),
      })),
    );
    completed();
    setSelected("");
    setReport(null);
    await sync();
    setNotice(
      "删除已保存，相关检查副本和下载凭据已撤销。旧备份不会重新带回这些资料。",
    );
  }
  async function download(inspection = false) {
    if (!ticket || !preparation) return;
    const response = await fetch(
      inspection ? "/api/migration/download" : "/api/migration/archive",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maintenance: ticket, runId: preparation.runId }),
      },
    );
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "下载未完成，请重新检查。");
    }
    const url = URL.createObjectURL(await response.blob()),
      link = document.createElement("a");
    link.href = url;
    link.download =
      response.headers
        .get("content-disposition")
        ?.match(/filename="([^"]+)"/)?.[1] ||
      (inspection ? "migration-inspection.json" : "context-backup.zip");
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(
      inspection
        ? "检查包已下载，仅供核对；请选择完整备份 ZIP 进行恢复核验。"
        : "完整备份已下载。选择这份 ZIP 文件，可核验是否能完整恢复；工作仍保持暂停。",
    );
  }
  async function restoreFile(file: File) {
    if (!ticket || !preparation) throw new Error("请先重新核对并准备副本。");
    if (file.size > portableArchiveMaxBytes)
      throw new Error("备份超过本次恢复容量，请使用 80 MB 范围内的完整包。");
    if (!file.name.toLowerCase().endsWith(".zip"))
      throw new Error("请选择刚下载的完整备份 ZIP；检查 JSON 不能恢复。");
    const response = await fetch("/api/migration/restore-archive", {
      method: "POST",
      headers: {
        "Content-Type": "application/zip",
        "X-Preparation-Run": preparation.runId,
        "X-Maintenance-Token": ticket.token,
        "X-Maintenance-Epoch": String(ticket.epoch),
      },
      body: file,
    });
    const result = (await response.json()) as RestoreInspection & {
      error?: string;
    };
    if (!response.ok)
      throw new Error(result.error || "恢复未完成，请重新下载当前备份后重试。");
    await sync();
    if (result.status !== "verified_isolated")
      throw new Error("这份备份已经失效或取消。请重新下载当前完整备份后核验。");
    const checked = await request<MigrationReadiness>("readiness", {
      maintenance: ticket,
      runId: preparation.runId,
    });
    setReadinessBasis(`${ticket.epoch}:${preparation.runId}`);
    setReadiness(checked);
    if (
      checked.status !== "review_ready" ||
      checked.checks.find((check) => check.key === "restore")?.status !==
        "passed"
    )
      throw new Error("资料或恢复状态已有变化，请重新核对并下载当前完整备份。");
    setNotice(
      "备份已恢复到独立副本，完整性核验通过。工作仍暂停，AI 不会读取这份副本。",
    );
  }
  const disabled = Boolean(working) || !status;
  return (
    <section
      className={`connection-card migration-card${paused ? " migration-paused" : ""}`}
      aria-labelledby="migration-title"
    >
      <div className="migration-heading">
        <div>
          <div className="eyebrow">REVIEW BEFORE YOU MOVE</div>
          <h2 id="migration-title">
            {paused ? "迁移核对进行中" : "切换新版本前，先核对资料"}
          </h2>
          <p className="subtle-note">
            {paused
              ? "工作台与 AI 读取已暂停。原资料仍在，删除会立即保存。"
              : "先查看每份资料的归宿，再决定是否暂停工作台进行核对。"}
          </p>
        </div>
        <span className={`migration-pill${paused ? " paused" : ""}`}>
          {paused ? <PauseCircle size={14} /> : <ShieldCheck size={14} />}{" "}
          {paused
            ? "工作已暂停"
            : status?.mode === "migrating"
              ? "正在迁移"
              : status?.backend === "pcl"
                ? "新版本账户"
                : "工作台正常"}
        </span>
      </div>
      {!status && (
        <div className="migration-actions">
          <button
            className="secondary"
            disabled={Boolean(working)}
            onClick={() =>
              void act("读取状态", async () => {
                await sync();
              })
            }
          >
            <RefreshCw size={16} /> 重新读取状态
          </button>
        </div>
      )}
      {error && (
        <p className="migration-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="migration-notice" role="status">
          {notice}
        </p>
      )}
      {working && (
        <p className="subtle-note" role="status">
          <Loader2 size={14} className="spin" /> 正在{working}…
        </p>
      )}
      {status?.backend === "legacy" && status.mode === "active" && (
        <div className="migration-actions">
          <button
            className="secondary"
            disabled={disabled}
            onClick={() => void act("检查", check)}
          >
            <RefreshCw size={16} />
            {displayed ? "重新检查" : "检查迁移准备"}
          </button>
          <button
            className="primary"
            disabled={disabled}
            onClick={() => setConfirmStart(true)}
          >
            <PauseCircle size={16} /> 暂停并开始核对
          </button>
        </div>
      )}
      {confirmStart && !paused && (
        <div className="migration-confirm" role="group" aria-label="开始核对">
          <h3>暂停后，AI 暂时无法读取资料</h3>
          <p>
            核对期间暂停新增、编辑和处理。你仍可以删除资料、下载检查包，或恢复工作。此操作不会正式切换新版本。
          </p>
          <div className="migration-actions">
            <button
              className="primary"
              disabled={disabled}
              onClick={() => void act("暂停工作", start)}
            >
              开始核对
            </button>
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => setConfirmStart(false)}
            >
              暂不开始
            </button>
          </div>
        </div>
      )}
      {paused && ticket && (
        <>
          <div className="migration-actions">
            <button
              className="primary"
              disabled={disabled}
              onClick={() => void act("准备检查副本", prepare)}
            >
              <ShieldCheck size={16} />
              {preparation ? "重新核对副本" : "核对并准备副本"}
            </button>
            <button
              className="secondary"
              disabled={disabled}
              onClick={() =>
                void act("重新读取", async () => {
                  setReport(null);
                  await sync();
                })
              }
            >
              <RefreshCw size={16} /> 重新读取状态
            </button>
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => void act("恢复工作", resume)}
            >
              <Play size={16} /> 恢复工作
            </button>
          </div>
          {preparation && (
            <div className="migration-package">
              <div>
                <FileText size={22} />
                <div>
                  <h3>检查副本已准备好</h3>
                  <p>
                    有效至{" "}
                    {new Date(preparation.expiresAt).toLocaleString("zh-CN")}
                    。下载完整备份并重新上传，核验原文、历史及删除限制是否能完整恢复。
                  </p>
                </div>
              </div>
              <div className="migration-actions">
                <button
                  className="secondary"
                  disabled={disabled}
                  onClick={() => void act("下载完整备份", () => download())}
                >
                  <Download size={16} /> 下载完整备份
                </button>
                <button
                  className="secondary"
                  disabled={disabled}
                  onClick={() => archiveInput.current?.click()}
                >
                  <Upload size={16} /> 选择备份并核验恢复
                </button>
                <input
                  ref={archiveInput}
                  type="file"
                  accept=".zip,application/zip"
                  aria-label="选择完整备份 ZIP"
                  hidden
                  disabled={disabled}
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = "";
                    if (file) void act("核验恢复", () => restoreFile(file));
                  }}
                />
                <button
                  className="secondary"
                  disabled={disabled}
                  onClick={() =>
                    void act("检查切换条件", async () => {
                      if (!ticket || !preparation) return;
                      const result = await request<MigrationReadiness>(
                        "readiness",
                        { maintenance: ticket, runId: preparation.runId },
                      );
                      await sync();
                      setReadinessBasis(`${ticket.epoch}:${preparation.runId}`);
                      setReadiness(result);
                    })
                  }
                >
                  检查切换条件
                </button>
                <button
                  className="text-button"
                  disabled={disabled}
                  onClick={() =>
                    void act("取消副本", async () => {
                      await request("cancel", { runId: preparation.runId });
                      setReport(null);
                      await sync();
                      setNotice(
                        "检查副本已取消，工作台仍暂停。你可以重新核对或恢复工作。",
                      );
                    })
                  }
                >
                  取消副本
                </button>
              </div>
            </div>
          )}
          {preparation && (
            <details className="migration-details">
              <summary>需要逐条检查文件内容？</summary>
              <p className="subtle-note">
                检查 JSON
                便于查看每条记录的归宿，仅供核对。恢复时请选择上方下载的完整备份
                ZIP。
              </p>
              <button
                className="secondary"
                disabled={disabled}
                onClick={() => void act("下载检查包", () => download(true))}
              >
                <FileText size={16} /> 下载检查 JSON
              </button>
            </details>
          )}
          <details className="migration-details">
            <summary>核对期间，删除不再需要的资料</summary>
            <p className="subtle-note">
              删除原始资料也会清除依赖它的条目。此操作会撤销检查副本，删除后可以重新核对。
            </p>
            <label className="migration-delete-label">
              选择要删除的记录
              <select
                value={selected}
                disabled={disabled}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">请选择一份资料或条目</option>
                {choices.map((c) => (
                  <option key={`${c.type}:${c.id}`} value={`${c.type}:${c.id}`}>
                    {c.type === "source" ? "原始资料" : "上下文条目"} ·{" "}
                    {c.label} · {scopeLabel(c.scope)}
                  </option>
                ))}
              </select>
            </label>
            {(status.moreSources || status.moreItems) && (
              <p className="subtle-note">
                每类显示前 100 条，删除后可重新读取其余记录。
              </p>
            )}
            {target && (
              <div className="migration-delete-confirm">
                <p>
                  将删除“{target.label}”。删除会立即保存，恢复工作不会撤销删除。
                </p>
                <button
                  className="danger-button"
                  disabled={disabled}
                  onClick={() => void act("保存删除", remove)}
                >
                  <Trash2 size={15} /> 确认删除这条记录
                </button>
              </div>
            )}
            {!choices.length && (
              <p className="subtle-note">目前没有可删除的原文或条目。</p>
            )}
          </details>
        </>
      )}
      {status && !working && (
        <PreparedActivation
          key={JSON.stringify([
            status.backend,
            status.mode,
            status.writeEpoch,
            status.maintenance,
            status.preparation?.runId,
            status.preparation?.expiresAt,
            selected,
          ])}
          status={status}
        />
      )}
      {displayed && (
        <div className="migration-result">
          <p className="migration-status">
            {displayed.status === "blocked"
              ? "还需要先处理以下问题"
              : "资料已逐条检查"}
            <span>
              检查时间 · {new Date(displayed.checkedAt).toLocaleString("zh-CN")}
            </span>
          </p>
          <div className="migration-stats">
            <div>
              <strong>{displayed.counts.context_sources ?? 0}</strong>
              <span>份原始资料</span>
            </div>
            <div>
              <strong>{displayed.counts.context_items ?? 0}</strong>
              <span>条上下文</span>
            </div>
            <div>
              <strong>{displayed.reviewRecords}</strong>
              <span>待核对记录</span>
            </div>
          </div>
          {!!displayed.blockers.length && (
            <ul className="migration-blockers">
              {displayed.blockers.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
          <p className="subtle-note">
            旧“已确认”“已完成”和日期会保留原标签，缺少新依据时仍须核对。
          </p>
          {!!displayed.details.length && (
            <details className="migration-details">
              <summary>查看记录与核对原因</summary>
              {displayed.details.map((entry, index) => (
                <article className="migration-row" key={index}>
                  <h3>{entry.label}</h3>
                  <span>
                    {entry.kind}
                    {entry.scope ? ` · ${scopeLabel(entry.scope)}` : ""} ·{" "}
                    {disposition[entry.disposition]}
                  </span>
                  <ul>
                    {entry.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                </article>
              ))}
              {!displayed.detailsComplete && (
                <p className="subtle-note">
                  这里只展开前 100 条，检查统计包含全部记录。
                </p>
              )}
            </details>
          )}
        </div>
      )}
      {readiness &&
        (readiness.status !== "review_ready" ||
          readinessBasis === `${status?.writeEpoch}:${preparation?.runId}`) && (
          <div className="migration-readiness" aria-live="polite">
            <h3>
              切换条件 ·{" "}
              {readiness.status === "review_ready"
                ? "资料已核对，正式切换需单独确认"
                : "请重新核对资料"}
            </h3>
            <p className="subtle-note">
              检查时间 · {new Date(readiness.checkedAt).toLocaleString("zh-CN")}
            </p>
            {readiness.checks.map((check) => (
              <div key={check.key}>
                <span
                  className={check.status === "passed" ? "ready" : "pending"}
                >
                  {check.status === "passed" ? "已核对" : "待完成"}
                </span>
                <div>
                  <strong>{check.label}</strong>
                  <p>{check.detail}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      <p className="migration-boundary">
        完整恢复核验后，可读取本次恢复清单。正式切换须由服务端开放并单独确认；切换后需要重新连接
        AI 并读取最新事项。
      </p>
    </section>
  );
}
