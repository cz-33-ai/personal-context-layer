"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  FileArchive,
  RefreshCw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import type { RestoreInspection } from "../shared/portability";
import { portableArchiveMaxBytes } from "../shared/portable-archive";
import { workspaceApi as api } from "./workspace-api";
type Listing = { records: RestoreInspection[]; hasMore: boolean };
const labels: Record<RestoreInspection["status"], string> = {
  verified_isolated: "隔离核验通过",
  lifecycle_pending: "等待来源控制核验",
  rejected: "检查已失效",
  cancelled: "已取消检查",
  expired: "检查已过期",
  activated: "已启用的资料",
};
async function checkResponse(response: Response) {
  if (!response.ok) {
    let message = "操作未完成，请重新检查。";
    try {
      message = (await response.json()).error || message;
    } catch {}
    throw new Error(message);
  }
}
export default function NativeBackups({
  writeEpoch,
  onRouteError,
}: {
  writeEpoch: number;
  onRouteError: () => Promise<void>;
}) {
  const [listing, setListing] = useState<Listing | null>(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [file, setFile] = useState<File | null>(null),
    [busy, setBusy] = useState(false),
    [downloadConsent, setDownloadConsent] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const tracked = useRef<{
    runId: string;
    status: RestoreInspection["status"];
  } | null>(null);
  const sequence = useRef(0),
    alive = useRef(true),
    working = useRef(false);
  const invalidate = useCallback(() => {
    ++sequence.current;
  }, []);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const result = await api<Listing>("/v2/portability/restores");
      if (!alive.current || request !== sequence.current) return;
      setListing(result);
      if (tracked.current) {
        const current = result.records.find(
          (r) => r.runId === tracked.current!.runId,
        );
        if (!current || current.status !== tracked.current.status) {
          tracked.current = null;
          setNotice(
            current
              ? `本次检查状态已变化：${labels[current.status]}。`
              : "上次检查未在当前清单中，请按最新记录核对。",
          );
        }
      }
      setError("");
    } catch (error) {
      if (alive.current && request === sequence.current) {
        setListing(null);
        setNotice("");
        setError((error as Error).message);
        void onRouteError();
      }
    }
  }, [onRouteError]);
  useEffect(() => {
    alive.current = true;
    const initial = setTimeout(() => void refresh(), 0);
    const visible = () => {
      if (document.visibilityState === "visible" && !working.current)
        void refresh();
    };
    const timer = setInterval(visible, 30000);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive.current = false;
      invalidate();
      clearTimeout(initial);
      clearInterval(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, invalidate]);
  async function perform(action: (request: number) => Promise<void>) {
    const request = ++sequence.current;
    working.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    tracked.current = null;
    setListing(null);
    try {
      await action(request);
    } catch (error) {
      if (alive.current && request === sequence.current) {
        setListing(null);
        setNotice("");
        setError((error as Error).message);
        void onRouteError();
      }
    } finally {
      if (alive.current) {
        working.current = false;
        setBusy(false);
      }
    }
  }
  async function currentRun(id: string, request: number) {
    const [listing, inspection] = await Promise.all([
      api<Listing>("/v2/portability/restores"),
      api<RestoreInspection>(`/v2/portability/restores/${id}`),
    ]);
    if (!alive.current || request !== sequence.current) return null;
    setListing({
      ...listing,
      records: listing.records.map((r) =>
        r.runId === inspection.runId ? inspection : r,
      ),
    });
    return inspection;
  }
  async function download(request: number) {
    const response = await fetch("/api/v2/portability/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ writeEpoch }),
    });
    await checkResponse(response);
    if (
      response.headers.get("content-type")?.split(";")[0] !== "application/zip"
    )
      throw Error("未收到完整备份文件，请重新下载。");
    const length = response.headers.get("content-length");
    if (
      length !== null &&
      (!/^[0-9]+$/.test(length) || Number(length) > portableArchiveMaxBytes)
    ) {
      await response.body?.cancel();
      throw Error("备份超过本次下载容量。");
    }
    const reader = response.body?.getReader();
    if (!reader) throw Error("未收到完整备份文件。");
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > portableArchiveMaxBytes) {
          await reader.cancel();
          throw Error("备份超过本次下载容量。");
        }
        chunks.push(new Uint8Array(part.value));
      }
    } finally {
      reader.releaseLock();
    }
    if (length !== null && Number(length) !== size)
      throw Error("备份接收不完整，请重新下载。");
    if (!alive.current || request !== sequence.current) return;
    const name =
      response.headers
        .get("content-disposition")
        ?.match(/filename="(context-backup-v2-[\w-]+\.zip)"/)?.[1] ||
      "context-backup-v2.zip";
    const url = URL.createObjectURL(
      new Blob(chunks, { type: "application/zip" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const latest = await api<Listing>("/v2/portability/restores");
    if (!alive.current || request !== sequence.current) return;
    setListing(latest);
    setNotice("完整备份已交给浏览器下载，请妥善保存文件。");
  }
  async function restore(request: number) {
    if (!file || file.size === 0 || file.size > portableArchiveMaxBytes)
      throw Error("请选择容量允许的完整 ZIP 备份。");
    const response = await fetch("/api/v2/portability/restore", {
      method: "POST",
      headers: {
        "Content-Type": "application/zip",
        "X-Workspace-Epoch": String(writeEpoch),
      },
      body: file,
    });
    await checkResponse(response);
    const result = (await response.json()) as RestoreInspection;
    const current = await currentRun(result.runId, request);
    if (!current) return;
    tracked.current = { runId: current.runId, status: current.status };
    setNotice(
      current.status === "verified_isolated"
        ? "完整包已通过本实例当前控制核验，仍是隔离副本。当前资料未被替换。"
        : current.status === "lifecycle_pending"
          ? "已保存待核验的隔离副本。缺少来源的最新控制记录，暂时不能使用。"
          : `本次结果：${labels[current.status]}。请使用当前有效的新备份重新核对。`,
    );
  }
  return (
    <div className="native-backups">
      <section className="native-task">
        <span className="native-eyebrow">你的资料 · 可以带走</span>
        <h2>保存完整备份</h2>
        <p>
          包含全部个人范围的原文、录音、事项、修改历史和删除记录。迁移过来的旧资料归档也会保留。
        </p>
        <label className="native-check">
          <input
            type="checkbox"
            checked={downloadConsent}
            onChange={(e) => setDownloadConsent(e.target.checked)}
            disabled={busy}
          />
          我了解备份包含个人正文，文件本身未加密，会妥善保存。
        </label>
        <button
          className="primary native-icon-button"
          disabled={busy || !downloadConsent}
          onClick={() => void perform(download)}
        >
          <Download size={16} />
          下载完整备份
        </button>
      </section>
      <section className="native-task">
        <span className="native-eyebrow">先核验 · 保留当前资料</span>
        <h2>检查一份备份</h2>
        <p>
          选择完整
          ZIP，在独立副本中核验。检查通过也不会覆盖当前资料；正式恢复启用仍需后续核验。
        </p>
        <label>
          完整备份文件
          <input
            ref={picker}
            hidden
            type="file"
            accept=".zip,application/zip"
            disabled={busy}
            onChange={(e) => {
              invalidate();
              setFile(e.target.files?.[0] ?? null);
              setNotice("");
              tracked.current = null;
              setError("");
            }}
          />
          <div className="native-file-choice">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              选择完整备份 ZIP
            </button>
            <span>{file?.name || "尚未选择文件"}</span>
          </div>
        </label>
        <p className="muted">
          本次最多约 80 MiB；压缩、加密和其它旧格式暂不支持。
        </p>
        <button
          className="secondary native-icon-button"
          disabled={busy || !file}
          onClick={() => void perform(restore)}
        >
          <Upload size={16} />
          {busy ? "正在处理…" : "上传并核验隔离副本"}
        </button>
      </section>
      {error && (
        <div className="native-notice error" role="alert">
          {error}
          <button disabled={busy} onClick={() => void refresh()}>
            重新检查
          </button>
        </div>
      )}
      {notice && (
        <div className="native-notice" role="status">
          {notice}
        </div>
      )}
      <section>
        <div className="native-section-title">
          <h2>隔离检查记录</h2>
          <button
            className="secondary native-icon-button"
            disabled={busy}
            onClick={() => void refresh()}
          >
            <RefreshCw size={16} />
            检查最新状态
          </button>
        </div>
        {!listing ? (
          <p className="muted">{busy ? "正在核对…" : "检查状态尚未加载。"}</p>
        ) : !listing.records.length ? (
          <div className="native-empty">
            <FileArchive size={24} />
            <p>还没有备份检查副本。</p>
          </div>
        ) : (
          listing.records.map((r) => (
            <article className="native-record" key={r.runId}>
              <span className="native-eyebrow">
                <ShieldCheck size={14} /> {labels[r.status]}
              </span>
              <h3>完整备份检查</h3>
              <p>
                本次记录{" "}
                {Object.values(r.counts).reduce((sum, n) => sum + n, 0)}{" "}
                条；核验期限至 {new Date(r.expiresAt).toLocaleString("zh-CN")}。
              </p>
              <p className="muted">
                {r.status === "verified_isolated"
                  ? "此副本未启用，Agent 不会读取它。"
                  : r.status === "lifecycle_pending"
                    ? "来源的最新删除和授权控制仍未核验。"
                    : "请根据最新结果重新导出或检查备份。"}
              </p>
              {!r.active &&
                ["verified_isolated", "lifecycle_pending"].includes(
                  r.status,
                ) && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void perform(async (request) => {
                        await api("/v2/portability/cancel", "POST", {
                          writeEpoch,
                          runId: r.runId,
                        });
                        const latest = await currentRun(r.runId, request);
                        if (latest)
                          setNotice(
                            latest.status === "cancelled"
                              ? "隔离检查已取消，当前资料保持原样。"
                              : `本次结果：${labels[latest.status]}。`,
                          );
                      })
                    }
                  >
                    取消这个隔离副本
                  </button>
                )}
            </article>
          ))
        )}
        {listing?.hasMore && (
          <p className="muted">
            这里只显示最近 20 次检查；没有把旧检查自动选为当前结果。
          </p>
        )}
      </section>
    </div>
  );
}
