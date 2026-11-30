"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileAudio, RefreshCw, Upload, Pencil, Trash2 } from "lucide-react";
import type { AudioJob, AudioProgress } from "../shared/audio";
import {
  nativeAudioLimits,
  type NativeAudioDetail,
  type NativeAudioList,
  type NativeAudioHistory,
} from "../shared/native-audio";
import { workspaceApi as api } from "./workspace-api";
const labels: Record<AudioProgress["status"], string> = {
  saved: "已保存，等待处理",
  processing: "正在处理",
  deferred: "等待处理额度",
  retry_scheduled: "已安排重试",
  processed: "已处理，判断待核对",
  no_memory: "已处理，未形成事项",
  no_usable_audio: "没有可用语音",
  failed: "处理未完成",
  withdrawn: "转录已撤回",
};
const time = (ms: number) =>
  `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
type History = { records: NativeAudioHistory[]; nextBefore: number | null };
export default function NativeAudio({
  scope,
  writeEpoch,
  onRouteError,
  onChanged,
  initialAudioId,
}: {
  scope: string;
  writeEpoch: number;
  onRouteError: () => Promise<void>;
  onChanged: () => void;
  initialAudioId?: string | null;
}) {
  const [listing, setListing] = useState<NativeAudioList | null>(null),
    [detail, setDetail] = useState<NativeAudioDetail | null>(null),
    [history, setHistory] = useState<History | null>(null);
  const [file, setFile] = useState<File | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<AudioJob | null>(null),
    [texts, setTexts] = useState<string[]>([]),
    [deleting, setDeleting] = useState<AudioJob | null>(null);
  const [laterPage, setLaterPage] = useState(false);
  const [anchor, setAnchor] = useState(""),
    [timezone, setTimezone] = useState("");
  const picker = useRef<HTMLInputElement>(null),
    selected = useRef<string | null>(initialAudioId ?? null),
    current = useRef<NativeAudioDetail | null>(null),
    sequence = useRef(0),
    alive = useRef(true),
    working = useRef(false),
    cursor = useRef<string | null>(null);
  const uploadKey = useRef<string | null>(null);
  const clear = useCallback(() => {
    selected.current = null;
    current.current = null;
    setDetail(null);
    setHistory(null);
    setEditing(null);
    setDeleting(null);
  }, []);
  const refresh = useCallback(async () => {
    const token = ++sequence.current;
    working.current = true;
    try {
      const query = new URLSearchParams({
        scope,
        ...(cursor.current ? { after: cursor.current } : {}),
      });
      const rows = await api<NativeAudioList>(`/v2/audio?${query}`);
      const next = selected.current
        ? await api<NativeAudioDetail>(`/v2/audio/${selected.current}`)
        : null;
      if (!alive.current || token !== sequence.current) return;
      if (
        current.current &&
        next &&
        current.current.audio.revision !== next.audio.revision
      ) {
        setEditing(null);
        setDeleting(null);
        setHistory(null);
        onChanged();
        setNotice("转录已有新版本，旧核对已退出，请查看当前原句。");
      }
      current.current = next;
      setListing(rows);
      setDetail(next);
      setError("");
    } catch (e) {
      if (alive.current && token === sequence.current) {
        clear();
        setListing(null);
        setError((e as Error).message);
        void onRouteError();
      }
    } finally {
      if (token === sequence.current) working.current = false;
    }
  }, [scope, clear, onRouteError, onChanged]);
  const invalidate = useCallback(() => {
    ++sequence.current;
  }, []);
  useEffect(() => {
    alive.current = true;
    const initial = setTimeout(() => void refresh(), 0);
    const visible = () => {
      if (document.visibilityState === "visible" && !working.current)
        void refresh();
    };
    const interval = setInterval(visible, 30000);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive.current = false;
      invalidate();
      clearTimeout(initial);
      clearInterval(interval);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, invalidate]);
  async function perform(action: () => Promise<void>) {
    if (working.current) return;
    const token = ++sequence.current;
    working.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      if (!alive.current || token !== sequence.current) return;
      await refresh();
    } catch (e) {
      if (alive.current && token === sequence.current) {
        clear();
        setListing(null);
        setError((e as Error).message);
        void onRouteError();
      }
    } finally {
      if (alive.current) {
        working.current = false;
        setBusy(false);
      }
    }
  }
  async function upload() {
    if (!file) return;
    if (!file.size || file.size > nativeAudioLimits.fileBytes)
      throw Error("请选择非空、小于 25 MB 的录音。");
    if (
      anchor &&
      !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(anchor.trim())
    )
      throw Error(
        "录制时间须包含时区偏移，例如 2026-10-12T09:00:00+08:00；不确定时请留空。",
      );
    const query = new URLSearchParams({
      scope,
      filename: file.name,
      ...(anchor.trim() ? { occurredAt: anchor.trim() } : {}),
      ...(timezone.trim() ? { sourceTimezone: timezone.trim() } : {}),
    });
    uploadKey.current ??= crypto.randomUUID();
    const response = await fetch(`/api/v2/audio?${query}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Workspace-Epoch": String(writeEpoch),
        "Idempotency-Key": uploadKey.current,
      },
      body: file,
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "录音上传未完成。");
    if (!alive.current) return;
    selected.current = (result as AudioJob).id;
    current.current = null;
    cursor.current = null;
    setLaterPage(false);
    setFile(null);
    uploadKey.current = null;
    if (picker.current) picker.current.value = "";
    setNotice("原音已保存。后台处理结果仍需核对。");
    onChanged();
  }
  async function inspect(id: string) {
    const data = await api<NativeAudioDetail>(`/v2/audio/${id}`);
    if (!alive.current) return;
    clear();
    selected.current = id;
    current.current = data;
    setDetail(data);
  }
  return (
    <section className="native-audio-panel">
      <section className="native-task">
        <span className="native-eyebrow">原音 → 转录 → 待核对判断</span>
        <h2>把讨论留下来</h2>
        <p className="muted">
          支持小于 25 MB
          的短录音。说话人标签与模型判断不会自动成为已确认的身份、日期或责任。长录音的完整覆盖仍待交付。
        </p>
        {listing && (
          <p className="native-audio-capacity">
            已保存 {listing.count} / {nativeAudioLimits.files} 份 ·{" "}
            {(listing.usedBytes / 1024 / 1024).toFixed(1)} / 64 MiB{" "}
            <span>
              {listing.processingConfigured
                ? "处理服务已配置，等待后台执行"
                : "自动处理尚未配置，上传后将保持等待"}
            </span>
          </p>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void perform(upload);
          }}
        >
          <input
            ref={picker}
            type="file"
            hidden
            accept=".flac,.mp3,.mp4,.mpeg,.mpga,.m4a,.ogg,.wav,.webm"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              uploadKey.current = null;
            }}
          />
          <div className="native-archive-picker">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              <FileAudio size={17} />
              选择录音
            </button>
            <span>{file?.name || "尚未选择文件"}</span>
          </div>
          <details className="native-audio-anchor">
            <summary>补充真实录制时间（可留空）</summary>
            <p className="muted">
              仅在原录音时间已知时填写。上传时间不能用于猜测“明天”的日期。
            </p>
            <label>
              录制时间（含时区）
              <input
                value={anchor}
                disabled={busy}
                placeholder="2026-10-12T09:00:00+08:00"
                onChange={(e) => {
                  setAnchor(e.target.value);
                  uploadKey.current = null;
                }}
              />
            </label>
            <label>
              来源时区
              <input
                value={timezone}
                disabled={busy}
                placeholder="Asia/Shanghai"
                onChange={(e) => {
                  setTimezone(e.target.value);
                  uploadKey.current = null;
                }}
              />
            </label>
          </details>
          <button
            className="primary native-icon-button"
            disabled={busy || !file}
          >
            <Upload size={16} />
            {busy ? "正在保存…" : "保存录音"}
          </button>
        </form>
      </section>
      {error && (
        <p className="native-alert" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="native-notice" role="status">
          {notice}
        </p>
      )}
      <div className="native-audio-layout">
        <section aria-label="录音列表">
          <div className="native-section-title">
            <h2>这个范围的录音</h2>
            <button
              className="secondary"
              disabled={busy}
              onClick={() => void refresh()}
            >
              <RefreshCw size={15} />
              刷新
            </button>
          </div>
          {listing?.records.map((a) => (
            <button
              className={`native-audio-row ${detail?.audio.id === a.id ? "selected" : ""}`}
              key={a.id}
              disabled={busy}
              onClick={() => void perform(() => inspect(a.id))}
            >
              <FileAudio size={19} />
              <span>
                <strong>{a.filename}</strong>
                <small>
                  版本 {a.revision} · {labels[a.progress.status]}
                </small>
              </span>
            </button>
          ))}
          {listing && !listing.records.length && (
            <p className="native-empty">
              还没有录音。保存后可在这里查看处理进度和原句。
            </p>
          )}
          {laterPage && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                cursor.current = null;
                setLaterPage(false);
                clear();
                void refresh();
              }}
            >
              回到第一页
            </button>
          )}
          {listing?.nextAfter && (
            <button
              className="secondary"
              disabled={busy}
              onClick={() => {
                cursor.current = listing.nextAfter;
                setLaterPage(true);
                clear();
                void refresh();
              }}
            >
              下一页录音
            </button>
          )}
        </section>
        {detail && (
          <article
            className="native-record native-audio-detail"
            key={`${detail.audio.id}:${detail.audio.revision}`}
          >
            <span className="native-eyebrow">
              版本 {detail.audio.revision} ·{" "}
              {detail.audio.transcriptOrigin === "user"
                ? "本人更正的转录"
                : detail.audio.transcript
                  ? "模型转录"
                  : "等待转录"}
            </span>
            <h2>{detail.audio.filename}</h2>
            <p className="native-audio-status">
              {labels[detail.progress.status]}
            </p>
            {detail.progress.resumeAt && (
              <p>
                预计可继续处理：
                {new Date(detail.progress.resumeAt).toLocaleString("zh-CN")}
              </p>
            )}
            {detail.progress.reason && (
              <p className="muted">
                {detail.progress.reason === "audio_budget_paused"
                  ? "本期处理额度已用完，后台会按额度窗口继续。"
                  : "处理未能完成，请保留原音并联系服务维护者检查。"}
              </p>
            )}
            <audio
              key={`${detail.audio.id}:${detail.audio.revision}`}
              controls
              preload="none"
              src={`/api/v2/audio/${detail.audio.id}/media?revision=${detail.audio.revision}`}
              aria-label="播放当前原音"
            />
            <p className="muted">
              录制时间：{detail.audio.occurredAt || "未知"} · 来源时区：
              {detail.audio.sourceTimezone || "未知"}
            </p>
            <div className="native-record-actions">
              <button
                className="secondary"
                disabled={busy || !detail.audio.transcript?.segments.length}
                onClick={() => {
                  setEditing(detail.audio);
                  setTexts(
                    detail.audio.transcript!.segments.map((s) => s.text),
                  );
                  setDeleting(null);
                }}
              >
                <Pencil size={15} />
                更正转录
              </button>
              <button
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setDeleting(detail.audio);
                  setEditing(null);
                }}
              >
                <Trash2 size={15} />
                删除整份录音
              </button>
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    const h = await api<History>(
                      `/v2/audio/${detail.audio.id}/history`,
                    );
                    if (alive.current) setHistory(h);
                  })
                }
              >
                版本记录
              </button>
            </div>
            {editing ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void perform(async () => {
                    const a = editing;
                    onChanged();
                    await api(`/v2/audio/${a.id}/transcript`, "PATCH", {
                      writeEpoch,
                      baseRevision: a.revision,
                      idempotencyKey: crypto.randomUUID(),
                      segments: a.transcript!.segments.map((s, i) => ({
                        ...s,
                        text: texts[i],
                      })),
                    });
                    if (alive.current) {
                      setEditing(null);
                      setHistory(null);
                      setNotice("原句已更正，旧判断已退出，等待重新理解。");
                    }
                  });
                }}
              >
                <p>仅更正原句。人物身份和事项责任需要另行核对。</p>
                {editing.transcript!.segments.map((s, i) => (
                  <label key={i}>
                    {time(s.startMs)}–{time(s.endMs)} ·{" "}
                    {s.speakerLabel || "未知说话人"}
                    <textarea
                      required
                      maxLength={12000}
                      value={texts[i] ?? ""}
                      disabled={busy}
                      onChange={(e) =>
                        setTexts((prev) =>
                          prev.map((t, n) => (n === i ? e.target.value : t)),
                        )
                      }
                    />
                  </label>
                ))}
                <button
                  className="primary"
                  disabled={busy || texts.some((t) => !t.trim())}
                >
                  保存更正
                </button>
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => setEditing(null)}
                >
                  取消
                </button>
              </form>
            ) : (
              detail.audio.transcript?.segments.map((s, i) => (
                <div className="native-audio-segment" key={i}>
                  <small>
                    {time(s.startMs)}–{time(s.endMs)} ·{" "}
                    {s.speakerLabel || "未知说话人"}
                  </small>
                  <p>{s.text}</p>
                </div>
              ))
            )}
            {!detail.audio.transcript && (
              <p className="native-empty">
                尚无可用转录。刷新只查看进度，不会发起模型调用。
              </p>
            )}
            {detail.audio.understanding && (
              <p className="muted">
                本次处理形成 {detail.audio.memoryIds.length}{" "}
                条关联记录。请到“当前事项”查看判断和未决条件。
              </p>
            )}
            {deleting && (
              <div className="native-delete" role="alert">
                <p>
                  确认删除“{deleting.filename}”版本 {deleting.revision}{" "}
                  的整份原音、全部转录和受控关联资料？删除不可撤回。
                </p>
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      onChanged();
                      await api(`/v2/audio/${deleting.id}`, "DELETE", {
                        writeEpoch,
                        baseRevision: deleting.revision,
                      });
                      if (alive.current) {
                        clear();
                        setNotice("原音及受控关联资料已删除。");
                      }
                    })
                  }
                >
                  确认删除整份
                </button>
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => setDeleting(null)}
                >
                  取消
                </button>
              </div>
            )}
            {history && (
              <details open className="native-audio-history">
                <summary>历史版本摘要</summary>
                <p className="muted">
                  历史用于查看修订沿革；当前事项只使用最新有效依据。
                </p>
                {history.records.map((v) => (
                  <p key={v.revision}>
                    版本 {v.revision} ·{" "}
                    {v.transcriptOrigin === "user"
                      ? "本人更正"
                      : v.status === "completed"
                        ? "模型处理"
                        : "处理记录"}{" "}
                    · {new Date(v.recordedAt).toLocaleString("zh-CN")}
                  </p>
                ))}
                {history.nextBefore && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        const h = await api<History>(
                          `/v2/audio/${detail.audio.id}/history?before=${history.nextBefore}`,
                        );
                        if (alive.current) setHistory(h);
                      })
                    }
                  >
                    更早版本
                  </button>
                )}
              </details>
            )}
          </article>
        )}
      </div>
    </section>
  );
}
