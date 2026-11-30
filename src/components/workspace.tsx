"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Orbit,
  Layers3,
  FileText,
  Plug,
  Settings2,
  Plus,
  Search,
  Upload,
  Check,
  X,
  ChevronRight,
  Clock3,
  Link2,
  Download,
  Copy,
  LogOut,
  Trash2,
  ShieldCheck,
  Sparkles,
  CircleHelp,
  Loader2,
  Pencil,
  RefreshCw,
  ExternalLink,
  CheckCheck,
  LockKeyhole,
} from "lucide-react";
import type {
  ContextItem,
  Dashboard,
  Grant,
  ItemKind,
  Source,
  ItemStatus,
} from "@/shared/types";

import MigrationWorkbench from "./migration-workbench";
import type { MigrationWorkspaceStatus } from "@/shared/legacy-migration";

type User = {
  id: string;
  name: string;
  email: string;
  emailVerified?: boolean;
};
type View = "context" | "sources" | "connections" | "settings";
const kindLabels: Record<ItemKind, string> = {
  preference: "个人偏好",
  fact: "事实",
  project: "项目与目标",
  relationship: "人物关系",
  commitment: "待办与承诺",
  episode: "经历",
};
const scopeLabel = (scope: string) =>
  scope === "personal"
    ? "私人"
    : scope === "work"
      ? "工作"
      : scope.replace("project:", "项目 · ");
function ScopePicker({
  value,
  onChange,
  label = "范围",
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
}) {
  return (
    <>
      <label>
        {label}
        <select
          value={value.startsWith("project:") ? "project" : value}
          onChange={(e) =>
            onChange(e.target.value === "project" ? "project:" : e.target.value)
          }
        >
          <option value="work">工作</option>
          <option value="personal">私人</option>
          <option value="project">指定项目</option>
        </select>
      </label>
      {value.startsWith("project:") && (
        <label>
          项目名称
          <input
            required
            maxLength={80}
            placeholder="例如：新产品研发"
            value={value.slice(8)}
            onChange={(e) => onChange(`project:${e.target.value}`)}
          />
        </label>
      )}
    </>
  );
}
const statusLabel = (status: string) =>
  ({
    active: "当前有效",
    open: "待完成",
    done: "已完成",
    cancelled: "已取消",
    released: "原责任已解除",
    superseded: "已更新",
    disputed: "待核对",
  })[status] || status;
const when = (value: string) =>
  new Date(value).toLocaleDateString("zh-CN", {
    month: "short",
    day: "numeric",
  });
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers:
      body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "操作未完成，请重试");
  if (["/auth/login", "/auth/register", "/auth/logout"].includes(path))
    window.dispatchEvent(new Event("workspace-session-change"));
  return data as T;
}
function saveFile(name: string, content: string, type = "application/json") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
      if (event.key === "Tab") {
        const elements = container.current?.querySelectorAll<HTMLElement>(
          "button,input,select,textarea,a[href]",
        );
        if (!elements?.length) return;
        const first = elements[0],
          last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    container.current
      ?.querySelector<HTMLElement>("input,textarea,button")
      ?.focus();
    return () => {
      document.removeEventListener("keydown", handler);
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={container}
      >
        <div className="modal-heading">
          <h2>{title}</h2>
          <button className="icon-button" onClick={onClose} aria-label="关闭">
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null),
    [checking, setChecking] = useState(true),
    [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [view, setView] = useState<View>("context"),
    [scope, setScope] = useState("all"),
    [includeHistory, setIncludeHistory] = useState(false),
    [query, setQuery] = useState(""),
    [grants, setGrants] = useState<Grant[]>([]);
  const [toast, setToast] = useState(""),
    [busy, setBusy] = useState(false),
    [showImport, setShowImport] = useState(false),
    [showItem, setShowItem] = useState(false),
    [editing, setEditing] = useState<ContextItem | null>(null),
    [source, setSource] = useState<Source | null>(null);
  const [showPack, setShowPack] = useState(false),
    [task, setTask] = useState(""),
    [pack, setPack] = useState("");
  const [migration, setMigration] = useState<MigrationWorkspaceStatus | null>(
    null,
  );
  const refreshSequence = useRef(0);
  const suspended =
    migration?.mode !== "active" || migration?.backend !== "legacy";
  const applyMigration = useCallback((next: MigrationWorkspaceStatus) => {
    ++refreshSequence.current;
    setMigration(next);
    if (next.mode !== "active" || next.backend !== "legacy") {
      setDashboard(null);
      setSource(null);
      setShowImport(false);
      setShowItem(false);
      setEditing(null);
      setShowPack(false);
      setPack("");
      setView((current) => (current === "settings" ? current : "connections"));
    }
  }, []);
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    try {
      const state = await api<MigrationWorkspaceStatus>("/migration/status");
      if (sequence !== refreshSequence.current) return;
      setMigration(state);
      const paused = state.mode !== "active" || state.backend !== "legacy";
      if (paused) {
        setDashboard(null);
        setSource(null);
        setShowImport(false);
        setShowItem(false);
        setEditing(null);
        setShowPack(false);
        setPack("");
        setView((current) =>
          current === "settings" ? current : "connections",
        );
      }
      const [data, connections] = await Promise.all([
        paused ? Promise.resolve(null) : api<Dashboard>("/dashboard"),
        api<Grant[]>("/connections"),
      ]);
      if (sequence !== refreshSequence.current) return;
      setDashboard(data);
      setGrants(connections);
    } catch (error) {
      if (sequence === refreshSequence.current) {
        setToast((error as Error).message);
        setView((current) =>
          current === "settings" ? current : "connections",
        );
      }
    }
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    let active = true;
    api<{ user: User | null }>("/me")
      .then((result) => {
        if (active) setUser(result.user);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (
      user &&
      !(user.emailVerified === false && process.env.NODE_ENV === "production")
    ) {
      const timer = setTimeout(() => void refresh(), 0);
      const url = new URL(window.location.href);
      const next = url.searchParams.get("returnTo");
      if (next?.startsWith("/oauth/authorize?") && !next.startsWith("//"))
        router.push(next);
      return () => clearTimeout(timer);
    }
  }, [user, refresh, router]);
  useEffect(() => {
    if (
      !user ||
      suspended ||
      !dashboard?.jobs.some((job) =>
        ["queued", "processing"].includes(job.status),
      )
    )
      return;
    const timer = setInterval(() => {
      void api("/jobs/process", "POST", {})
        .then(refresh)
        .catch((error) => setToast(error.message));
    }, 2500);
    return () => clearInterval(timer);
  }, [user, dashboard?.jobs, refresh, suspended]);
  useEffect(() => {
    if (!user || !migration || migration.mode === "active") return;
    const timer = setInterval(() => void refresh(), 10000);
    return () => clearInterval(timer);
  }, [user, migration, refresh]);
  const act = async (fn: () => Promise<void>, refreshAfter = true) => {
    setBusy(true);
    try {
      await fn();
      if (refreshAfter) await refresh();
    } catch (error) {
      setToast((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const items = dashboard?.items || [],
    pending =
      dashboard?.proposals.filter((item) =>
        ["pending_review", "pending"].includes(item.status),
      ) || [];
  const current = items.filter(
    (item) =>
      ["active", "open"].includes(item.status) &&
      (!item.validFrom || new Date(item.validFrom) <= new Date()) &&
      (!item.validUntil || new Date(item.validUntil) > new Date()),
  );
  const filtered = (includeHistory ? items : current).filter(
    (item) =>
      (scope === "all" || item.scope === scope) &&
      (!query ||
        `${item.subject} ${item.value}`
          .toLowerCase()
          .includes(query.toLowerCase())),
  );
  const groups = (
    [
      "project",
      "commitment",
      "preference",
      "relationship",
      "fact",
      "episode",
    ] as ItemKind[]
  )
    .map((kind) => ({
      kind,
      items: filtered.filter((item) => item.kind === kind),
    }))
    .filter((group) => group.items.length);
  const logout = () =>
    act(async () => {
      await api("/auth/logout", "POST", {});
      setUser(null);
      setDashboard(null);
    });
  const verificationRequired =
    user?.emailVerified === false && process.env.NODE_ENV === "production";
  if (checking)
    return (
      <div className="loading-screen">
        <Orbit size={32} />
        <span>正在打开你的空间</span>
      </div>
    );
  if (!user) return <Auth onAuth={setUser} />;
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <Orbit size={25} />
          </span>
          <span>
            context<span className="brand-dot">.</span>
          </span>
        </div>
        <div className="workspace-label">
          <span>个人空间</span>
          <span className="small-chip">BETA</span>
        </div>
        <nav aria-label="主导航">
          {(
            [
              { id: "context", icon: Layers3, label: "当前上下文" },
              { id: "sources", icon: FileText, label: "资料与核对" },
              { id: "connections", icon: Plug, label: "连接与迁移" },
              { id: "settings", icon: Settings2, label: "账户设置" },
            ] as const
          ).map((entry) => (
            <button
              key={entry.id}
              className={`nav-item ${view === entry.id ? "selected" : ""}`}
              disabled={suspended && ["context", "sources"].includes(entry.id)}
              title={
                suspended && ["context", "sources"].includes(entry.id)
                  ? "恢复工作后可以打开"
                  : undefined
              }
              onClick={() => {
                setView(entry.id);
                setQuery("");
              }}
            >
              <entry.icon size={19} />
              <span>{entry.label}</span>
              {entry.id === "sources" && pending.length > 0 && (
                <span className="nav-badge">{pending.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-divider" />
        <div className="sidebar-section-title">我的项目</div>
        {current
          .filter((item) => item.kind === "project")
          .slice(0, 5)
          .map((item) => (
            <button
              key={item.id}
              className="project-link"
              onClick={() => {
                setView("context");
                setScope("all");
                setQuery(item.subject);
              }}
            >
              <span className="project-marker" />
              <span className="project-label" title={item.subject}>
                {item.subject}
              </span>
            </button>
          ))}
        {!current.some((item) => item.kind === "project") && (
          <p className="sidebar-muted">导入资料后，项目会出现在这里。</p>
        )}
        <div className="sidebar-bottom">
          <div className="ownership-note">
            <ShieldCheck size={19} />
            <div>
              你的上下文，由你掌握<small>随时查看、修改与带走</small>
            </div>
          </div>
          <div className="user-row">
            <span className="avatar">
              {user.name.slice(0, 1).toUpperCase()}
            </span>
            <div>
              <strong>{user.name}</strong>
              <small>{user.email}</small>
            </div>
            <button
              onClick={logout}
              className="icon-button"
              aria-label="退出登录"
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <div className="breadcrumb">
            个人空间 <ChevronRight size={14} />{" "}
            <span>
              {
                {
                  context: "当前上下文",
                  sources: "资料与核对",
                  connections: "连接与迁移",
                  settings: "账户设置",
                }[view]
              }
            </span>
          </div>
          <div className="topbar-actions">
            <span className="revision">
              {!migration
                ? "正在读取状态"
                : migration.mode !== "active"
                  ? "工作已暂停"
                  : `版本 ${dashboard?.revision || 0}`}
            </span>
            <button
              className="secondary small"
              disabled={busy || suspended}
              onClick={() => setShowImport(true)}
            >
              <Upload size={16} /> 导入资料
            </button>
          </div>
        </header>
        <main>
          {user.emailVerified === false && (
            <div className="verification-banner">
              <div>
                <strong>验证你的邮箱</strong>
                <p>
                  验证后可在云端保存资料和授权 AI 客户端。开发预览可先试用。
                </p>
              </div>
              <button
                className="secondary small"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const result = await api<{ message: string }>(
                      "/auth/email/verification",
                      "POST",
                      {},
                    );
                    setToast(result.message);
                  }, false)
                }
              >
                发送验证邮件
              </button>
              <button
                className="text-button"
                onClick={() =>
                  act(async () => {
                    const result = await api<{ user: User }>("/me");
                    setUser(result.user);
                  })
                }
              >
                我已验证，刷新
              </button>
            </div>
          )}
          {verificationRequired && view !== "settings" ? (
            <div className="empty">
              <ShieldCheck size={30} />
              <h2>先验证邮箱，建立你的个人空间</h2>
              <p>点击上方发送验证邮件，再打开邮件中的链接。</p>
            </div>
          ) : (
            <>
              {view === "context" && !suspended && (
                <>
                  <div className="page-heading">
                    <div>
                      <div className="eyebrow">YOUR CURRENT CONTEXT</div>
                      <h1>现在，正在做什么</h1>
                      <p>把当前的重点带给每一个 AI，让工作接着往下走。</p>
                    </div>
                    <button
                      className="primary"
                      onClick={() => {
                        setPack("");
                        setShowPack(true);
                      }}
                    >
                      <Layers3 size={17} /> 生成任务上下文
                    </button>
                  </div>
                  <div className="overview-strip">
                    <div>
                      <span>当前有效</span>
                      <strong>
                        {current.length}
                        <small>条上下文</small>
                      </strong>
                    </div>
                    <div>
                      <span>进行中的项目</span>
                      <strong>
                        {
                          current.filter((item) => item.kind === "project")
                            .length
                        }
                        <small>个项目</small>
                      </strong>
                    </div>
                    <div>
                      <span>未完成的承诺</span>
                      <strong>
                        {
                          current.filter((item) => item.kind === "commitment")
                            .length
                        }
                        <small>项待办</small>
                      </strong>
                    </div>
                    <div>
                      <span>已连接的 AI</span>
                      <strong>
                        {grants.filter((grant) => !grant.revokedAt).length}
                        <small>个客户端</small>
                      </strong>
                    </div>
                  </div>
                  <div className="content-grid">
                    <section>
                      <div className="list-toolbar">
                        <div className="segmented">
                          {[
                            { id: "all", label: "全部" },
                            { id: "work", label: "工作" },
                            { id: "personal", label: "私人" },
                          ].map((option) => (
                            <button
                              key={option.id}
                              onClick={() => setScope(option.id)}
                              className={scope === option.id ? "active" : ""}
                            >
                              {option.label}
                            </button>
                          ))}
                        </div>
                        <div className="search-input">
                          <Search size={16} />
                          <input
                            aria-label="搜索上下文"
                            placeholder="搜索上下文"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                          />
                        </div>
                        <button
                          className="icon-button add-button"
                          aria-label="新增上下文"
                          onClick={() => {
                            setEditing(null);
                            setShowItem(true);
                          }}
                        >
                          <Plus size={20} />
                        </button>
                      </div>
                      <div className="history-control">
                        <span>
                          {includeHistory
                            ? "包含已完成、已取消与尚未生效的记录"
                            : "仅显示当前有效状态"}
                        </span>
                        <button
                          className="text-button"
                          onClick={() => setIncludeHistory(!includeHistory)}
                        >
                          {includeHistory ? "返回当前" : "查看全部历史"}
                        </button>
                      </div>
                      {!dashboard ? (
                        <div className="empty">
                          <Loader2 className="spin" />
                          <p>正在读取上下文</p>
                        </div>
                      ) : !groups.length ? (
                        <div className="empty context-empty">
                          <span className="empty-icon">
                            <Layers3 size={30} />
                          </span>
                          <h2>
                            {items.length
                              ? "这里还没有符合条件的上下文"
                              : "从一份资料开始"}
                          </h2>
                          <p>
                            {items.length
                              ? "试试其他范围，或查看资料中待核对的信息。"
                              : "添加项目记录、会议纪要或对话结论。我们会整理出当前重点，供你核对。"}
                          </p>
                          <button
                            className="primary"
                            onClick={() => setShowImport(true)}
                          >
                            <Plus size={16} /> 添加第一份资料
                          </button>
                          <button
                            className="text-button"
                            onClick={() =>
                              act(async () => {
                                await api("/import", "POST", {
                                  title: "试用示例 · 产品讨论",
                                  scope: "work",
                                  content:
                                    "这是一份虚构的产品讨论示例。\n项目：Personal Context 云端产品。当前目标是让用户在不同 AI 工具之间继续同一项工作。\n偏好：产品界面使用简体中文，反馈要简短清晰。\n承诺：本周完成两个 AI 客户端的上下文接入验证。",
                                });
                                await api("/jobs/process", "POST", {});
                                setView("sources");
                                setToast("示例已导入，请核对提取的上下文");
                              })
                            }
                          >
                            先试一份虚构示例
                          </button>
                        </div>
                      ) : (
                        groups.map((group) => (
                          <div className="context-group" key={group.kind}>
                            <div className="section-heading">
                              <h2>{kindLabels[group.kind]}</h2>
                              <span>{group.items.length}</span>
                            </div>
                            <div className="context-list">
                              {group.items.map((item) => (
                                <article className="context-card" key={item.id}>
                                  <div className="context-card-top">
                                    <span
                                      className={`kind-symbol ${item.kind}`}
                                    >
                                      {item.kind === "commitment" ? (
                                        <Clock3 size={17} />
                                      ) : item.kind === "project" ? (
                                        <Layers3 size={17} />
                                      ) : (
                                        <Sparkles size={16} />
                                      )}
                                    </span>
                                    <h3>{item.subject}</h3>
                                    <span
                                      className={`scope-chip ${item.scope === "personal" ? "private" : ""}`}
                                    >
                                      {item.scope === "personal" && (
                                        <LockKeyhole size={11} />
                                      )}{" "}
                                      {scopeLabel(item.scope)}
                                    </span>
                                  </div>
                                  <p className="context-value">{item.value}</p>
                                  {includeHistory && (
                                    <p className="item-lifecycle">
                                      {statusLabel(item.status)}
                                      {item.validFrom
                                        ? ` · 生效 ${item.validFrom.slice(0, 10)}`
                                        : ""}
                                      {item.validUntil
                                        ? ` · 截止 ${item.validUntil.slice(0, 10)}`
                                        : ""}
                                    </p>
                                  )}
                                  <div className="context-card-bottom">
                                    <button
                                      className="source-link"
                                      onClick={() => {
                                        const found = dashboard?.sources.find(
                                          (source) =>
                                            item.sourceIds.includes(source.id),
                                        );
                                        if (found) setSource(found);
                                        else {
                                          setEditing(item);
                                          setShowItem(true);
                                        }
                                      }}
                                    >
                                      <Link2 size={13} />
                                      {item.sourceIds.length
                                        ? "查看来源"
                                        : "本人确认"}
                                    </button>
                                    <span>更新于 {when(item.updatedAt)}</span>
                                    <button
                                      className="icon-button"
                                      aria-label={`编辑 ${item.subject}`}
                                      onClick={() => {
                                        setEditing(item);
                                        setShowItem(true);
                                      }}
                                    >
                                      <Pencil size={14} />
                                    </button>
                                    {item.kind === "commitment" &&
                                      ["active", "open"].includes(
                                        item.status,
                                      ) && (
                                        <button
                                          className="complete-button"
                                          onClick={() =>
                                            act(async () => {
                                              await api(
                                                `/items/${item.id}`,
                                                "PATCH",
                                                {
                                                  status: "done",
                                                  baseRevision: item.revision,
                                                },
                                              );
                                              setToast(
                                                "已标记完成，当前待办已更新",
                                              );
                                            })
                                          }
                                        >
                                          <Check size={14} /> 完成
                                        </button>
                                      )}
                                  </div>
                                </article>
                              ))}
                            </div>
                          </div>
                        ))
                      )}
                    </section>
                    <aside className="right-rail">
                      <div className="rail-card ink-card">
                        <span className="rail-kicker">CONTINUITY</span>
                        <h2>
                          换个 AI，
                          <br />
                          继续这件事。
                        </h2>
                        <p>为当前任务选出相关背景，带走决定与下一步。</p>
                        <button
                          onClick={() => {
                            setPack("");
                            setShowPack(true);
                          }}
                        >
                          生成上下文 <Layers3 size={16} />
                        </button>
                      </div>
                      <div className="rail-card">
                        <div className="rail-card-title">
                          <CircleHelp size={17} />
                          <h3>系统如何记住你</h3>
                        </div>
                        <p>
                          资料保留证据，当前状态跟随变化。每次提供给 AI
                          的内容，都按任务和授权范围筛选。
                        </p>
                        <div className="rail-rule" />
                        <div className="mode-label">
                          {dashboard?.extractionMode === "OPENAI"
                            ? "AI 提取已启用"
                            : "规则提取模式"}
                        </div>
                        <small>新资料的提取结果会先交给你核对。</small>
                      </div>
                      {pending.length > 0 && (
                        <button
                          className="review-callout"
                          onClick={() => setView("sources")}
                        >
                          <span>
                            <strong>{pending.length} 条信息等待核对</strong>
                            <small>确认后会进入当前上下文</small>
                          </span>
                          <ChevronRight size={18} />
                        </button>
                      )}
                    </aside>
                  </div>
                </>
              )}
              {view === "sources" && !suspended && (
                <>
                  <div className="page-heading">
                    <div>
                      <div className="eyebrow">EVIDENCE & UPDATES</div>
                      <h1>资料与核对</h1>
                      <p>记住有依据的信息，保持当前状态准确。</p>
                    </div>
                    <button
                      className="primary"
                      onClick={() => setShowImport(true)}
                    >
                      <Plus size={17} /> 添加资料
                    </button>
                  </div>
                  <section className="review-section">
                    <div className="section-heading">
                      <h2>等待核对</h2>
                      <span>{pending.length}</span>
                    </div>
                    {!pending.length ? (
                      <div className="quiet-empty">
                        <CheckCheck size={20} /> 目前没有需要核对的新信息
                      </div>
                    ) : (
                      pending.map((proposal) => (
                        <article className="proposal-card" key={proposal.id}>
                          <div>
                            <div className="proposal-meta">
                              <span className="tag pending">待确认</span>
                              <span>
                                {kindLabels[
                                  proposal.payload.kind as ItemKind
                                ] || "状态更新"}
                              </span>
                            </div>
                            <h3>
                              {String(proposal.payload.subject || "上下文变更")}
                            </h3>
                            <p>
                              {String(
                                proposal.payload.value ||
                                  proposal.payload.status ||
                                  "",
                              )}
                            </p>
                            {Boolean(proposal.payload.evidenceQuote) && (
                              <blockquote>
                                {String(proposal.payload.evidenceQuote)}
                              </blockquote>
                            )}
                            {proposal.reason && (
                              <small>{proposal.reason}</small>
                            )}
                          </div>
                          <div className="proposal-actions">
                            <button
                              className="secondary small"
                              disabled={busy}
                              onClick={() =>
                                act(async () => {
                                  await api(
                                    `/proposals/${proposal.id}/review`,
                                    "POST",
                                    { accept: false },
                                  );
                                })
                              }
                            >
                              忽略
                            </button>
                            <button
                              className="primary small"
                              disabled={busy}
                              onClick={() =>
                                act(async () => {
                                  await api(
                                    `/proposals/${proposal.id}/review`,
                                    "POST",
                                    { accept: true },
                                  );
                                  setToast("已确认，当前上下文已更新");
                                })
                              }
                            >
                              <Check size={15} /> 确认
                            </button>
                          </div>
                        </article>
                      ))
                    )}
                  </section>
                  <div className="section-heading">
                    <h2>原始资料</h2>
                    <span>{dashboard?.sources.length || 0}</span>
                  </div>
                  <div className="sources-list">
                    {dashboard?.sources.map((item) => {
                      const job = dashboard.jobs.find(
                        (job) => job.sourceId === item.id,
                      );
                      return (
                        <article className="source-row" key={item.id}>
                          <span className="file-symbol">
                            <FileText size={23} />
                          </span>
                          <button
                            className="source-title"
                            onClick={() => setSource(item)}
                          >
                            <strong>{item.title}</strong>
                            <span>
                              {scopeLabel(item.scope)} · {when(item.capturedAt)}{" "}
                              · {item.content.length} 字
                            </span>
                          </button>
                          <span
                            className={`tag ${job?.status === "failed" ? "danger" : ""}`}
                          >
                            {(
                              {
                                queued: "排队中",
                                processing: "整理中",
                                ready: "已整理",
                                completed: "已整理",
                                failed: "整理失败",
                              } as Record<string, string>
                            )[job?.status || ""] || "已保存"}
                          </span>
                          {job?.status === "failed" && (
                            <button
                              className="icon-button"
                              aria-label="重试整理"
                              onClick={() =>
                                act(async () => {
                                  await api(
                                    `/jobs/${job.id}/retry`,
                                    "POST",
                                    {},
                                  );
                                  await api("/jobs/process", "POST", {});
                                })
                              }
                            >
                              <RefreshCw size={17} />
                            </button>
                          )}
                          <button
                            className="icon-button"
                            aria-label={`删除 ${item.title}`}
                            onClick={() => {
                              if (
                                window.confirm("删除这份资料及依赖它的上下文？")
                              )
                                void act(async () => {
                                  await api(
                                    `/sources/${item.id}`,
                                    "DELETE",
                                    {},
                                  );
                                  setToast("资料及相关上下文已删除");
                                });
                            }}
                          >
                            <Trash2 size={16} />
                          </button>
                        </article>
                      );
                    })}
                    {!dashboard?.sources.length && (
                      <div className="empty">
                        <FileText size={30} />
                        <p>还没有资料。添加一份记录，开始建立你的上下文。</p>
                      </div>
                    )}
                  </div>
                </>
              )}
              {view === "connections" && (
                <Connections
                  revision={dashboard?.revision ?? 0}
                  migration={migration}
                  onMigrationChange={(next) => {
                    applyMigration(next);
                    void refresh();
                  }}
                  grants={grants}
                  onRevoke={(id) =>
                    act(async () => {
                      await api(`/connections/${id}`, "DELETE", {});
                      setToast("访问已撤销");
                    })
                  }
                  onRestore={(bundle) =>
                    act(async () => {
                      const result = await api<Record<string, unknown>>(
                        "/restore",
                        "POST",
                        { bundle },
                      );
                      setToast(
                        `已恢复 ${result.sources} 份资料、${result.items} 条上下文。${Number(result.reviewConflicts) > 0 ? `${result.reviewConflicts} 条版本冲突等待核对。` : Number(result.conflicts) > 0 ? "冲突记录已跳过，现有状态没有覆盖。" : "已有和已删除的记录不会重复导入。"}`,
                      );
                    })
                  }
                  busy={busy}
                />
              )}
              {view === "settings" && (
                <>
                  <div className="page-heading">
                    <div>
                      <div className="eyebrow">YOUR ACCOUNT</div>
                      <h1>账户设置</h1>
                      <p>管理你的数据和访问权限。</p>
                    </div>
                  </div>
                  <div className="settings-card">
                    <h2>个人账户</h2>
                    <dl>
                      <dt>名称</dt>
                      <dd>{user.name}</dd>
                      <dt>邮箱</dt>
                      <dd>{user.email}</dd>
                      <dt>邮箱状态</dt>
                      <dd>{user.emailVerified ? "已验证" : "待验证"}</dd>
                      <dt>提取方式</dt>
                      <dd>
                        {dashboard?.extractionMode === "OPENAI"
                          ? "云端 AI 提取"
                          : "规则提取 · 所有结果需核对"}
                      </dd>
                      <dt>本期处理用量</dt>
                      <dd>
                        {dashboard?.usage.used || 0} /{" "}
                        {dashboard?.usage.limit || 0}
                      </dd>
                    </dl>
                  </div>
                  <div className="settings-card">
                    <h2>数据与模型处理</h2>
                    <p>
                      你主动导入的资料保存在账户中。启用云端 AI
                      提取时，资料文本会发送至模型服务商。你可随时导出数据或撤销客户端访问。
                    </p>
                    <button
                      className="secondary"
                      onClick={() => setView("connections")}
                    >
                      管理连接与导出
                    </button>
                  </div>
                  <div className="settings-card danger-zone">
                    <h2>删除账户</h2>
                    <p>
                      此操作会退出登录，撤销所有客户端授权，并删除本服务中的资料与上下文。
                    </p>
                    <button
                      className="danger-button"
                      onClick={() => {
                        if (
                          window.prompt("请输入 DELETE 确认删除账户") !==
                          "DELETE"
                        )
                          return;
                        void act(async () => {
                          await api("/account", "DELETE", {});
                          setUser(null);
                          setDashboard(null);
                        });
                      }}
                    >
                      删除账户和数据
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </main>
        <footer className="app-footer">
          <span>CONTEXT IS YOURS.</span>
          <span>每条记忆有来源，每次更新可核对。</span>
        </footer>
      </div>
      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button
            className="icon-button"
            onClick={() => setToast("")}
            aria-label="关闭通知"
          >
            <X size={17} />
          </button>
        </div>
      )}
      {showImport && !suspended && (
        <ImportModal
          onClose={() => setShowImport(false)}
          onSubmit={(input) =>
            act(async () => {
              await api("/import", "POST", input);
              setShowImport(false);
              setView("sources");
              setToast("资料已保存，正在整理");
              void api("/jobs/process", "POST", {})
                .then(refresh)
                .catch((error) => setToast(error.message));
            })
          }
          busy={busy}
        />
      )}
      {showItem && !suspended && (
        <ItemModal
          item={editing}
          busy={busy}
          onClose={() => setShowItem(false)}
          onSubmit={(input) =>
            act(async () => {
              if (editing)
                await api(`/items/${editing.id}`, "PATCH", {
                  ...input,
                  baseRevision: editing.revision,
                });
              else await api("/items", "POST", input);
              setShowItem(false);
              setToast("上下文已保存");
            })
          }
          onDelete={
            editing
              ? () =>
                  act(async () => {
                    await api(`/items/${editing.id}`, "DELETE", {});
                    setShowItem(false);
                    setToast("上下文已删除");
                  })
              : undefined
          }
        />
      )}
      {source && !suspended && (
        <Modal title={source.title} onClose={() => setSource(null)}>
          <div className="source-detail-meta">
            <span className="scope-chip">{scopeLabel(source.scope)}</span>
            <span>{when(source.capturedAt)}</span>
          </div>
          <pre className="source-content">{source.content}</pre>
        </Modal>
      )}
      {showPack && !suspended && (
        <Modal title="为任务生成上下文" onClose={() => setShowPack(false)}>
          <p className="form-intro">
            描述你要继续的工作，我们会从当前状态中选出相关信息。
          </p>
          <label>
            这次要做什么
            <input
              placeholder="例如：继续设计 Personal Context 产品的接入流程"
              value={task}
              onChange={(e) => setTask(e.target.value)}
            />
          </label>
          <label>
            允许使用的范围
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="all">所有本人 context</option>
              <option value="work">工作</option>
              <option value="personal">私人</option>
              {[
                ...new Set(
                  items
                    .map((item) => item.scope)
                    .concat(
                      (dashboard?.sources || []).map((source) => source.scope),
                    ),
                ),
              ]
                .filter((value) => value.startsWith("project:"))
                .map((value) => (
                  <option key={value} value={value}>
                    {scopeLabel(value)}
                  </option>
                ))}
            </select>
          </label>
          <button
            className="primary full"
            disabled={busy || !task.trim()}
            onClick={() =>
              act(async () => {
                const result = await api<{ content: string }>(
                  "/context",
                  "POST",
                  { task, requestedScope: scope, budget: 2000 },
                );
                setPack(result.content);
              })
            }
          >
            {busy ? (
              <Loader2 className="spin" size={17} />
            ) : (
              <Sparkles size={17} />
            )}{" "}
            生成
          </button>
          {pack && (
            <div className="pack-result">
              <pre>{pack}</pre>
              <div className="pack-actions">
                <button
                  className="secondary small"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(pack)
                      .then(() => setToast("上下文已复制"));
                  }}
                >
                  <Copy size={15} /> 复制
                </button>
                <button
                  className="secondary small"
                  onClick={() => saveFile("CONTEXT.md", pack, "text/markdown")}
                >
                  <Download size={15} /> 下载 Markdown
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

function Auth({ onAuth }: { onAuth: (user: User) => void }) {
  const [mode, setMode] = useState<"register" | "login">("register"),
    [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <div className="auth-page">
      <div className="auth-art">
        <div className="brand">
          <span className="brand-mark">
            <Orbit size={26} />
          </span>
          <span>
            context<span className="brand-dot">.</span>
          </span>
        </div>
        <div className="auth-statement">
          <div className="eyebrow">PERSONAL CONTEXT, EVERYWHERE.</div>
          <h1>
            你知道的，
            <br />
            不必每次重说。
          </h1>
          <p>
            整理你的项目、偏好与承诺。
            <br />
            换一个 AI，继续同一件事。
          </p>
          <div className="auth-flow">
            <span>
              <FileText size={21} /> 你的经历
            </span>
            <i />
            <span>
              <Orbit size={23} /> 你的上下文
            </span>
            <i />
            <span>
              <Plug size={21} /> 每一个 AI
            </span>
          </div>
        </div>
        <div className="auth-bottom">
          <ShieldCheck size={16} /> 随时查看、纠正与完整导出
        </div>
      </div>
      <div className="auth-form-side">
        <form
          className="auth-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const result = await api<{ user: User }>(
                `/auth/${mode}`,
                "POST",
                { name, email, password },
              );
              onAuth(result.user);
            } catch (error) {
              setError((error as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <span className="auth-label">YOUR OWN SPACE</span>
          <h2>{mode === "register" ? "建立你的个人空间" : "欢迎回来"}</h2>
          <p>
            {mode === "register"
              ? "从一份资料开始，让上下文持续积累。"
              : "打开你的上下文，接着工作。"}
          </p>
          {mode === "register" && (
            <label>
              怎么称呼你
              <input
                name="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="你的名字"
                autoComplete="name"
                required
                maxLength={80}
              />
            </label>
          )}
          <label>
            邮箱
            <input
              name="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              required
            />
          </label>
          <label>
            密码
            <input
              name="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="至少 12 位"
              autoComplete={
                mode === "register" ? "new-password" : "current-password"
              }
              minLength={mode === "register" ? 12 : 1}
              maxLength={256}
              required
            />
          </label>
          {error && (
            <div className="form-error" role="alert">
              {error}
            </div>
          )}
          <button className="primary full" disabled={busy}>
            {busy ? <Loader2 className="spin" size={17} /> : null}
            {mode === "register" ? "创建个人空间" : "登录"}
          </button>
          <div className="auth-switch">
            {mode === "register" ? "已经有账户？" : "还没有账户？"}
            <button
              type="button"
              onClick={() => {
                setMode(mode === "register" ? "login" : "register");
                setError("");
              }}
            >
              {mode === "register" ? "登录" : "创建账户"}
            </button>
          </div>
          {mode === "login" && (
            <Link className="text-link" href="/account/forgot">
              忘记密码？
            </Link>
          )}
        </form>
        <div className="auth-form-footer">
          个人数据独立保存 · 导入前由你选择范围
        </div>
      </div>
    </div>
  );
}

function ImportModal({
  onClose,
  onSubmit,
  busy,
}: {
  onClose: () => void;
  onSubmit: (input: {
    title: string;
    content: string;
    scope: string;
  }) => Promise<void>;
  busy: boolean;
}) {
  const [title, setTitle] = useState(""),
    [content, setContent] = useState(""),
    [scope, setScope] = useState("work"),
    [error, setError] = useState("");
  return (
    <Modal title="添加一份资料" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSubmit({ title, content, scope });
        }}
      >
        <p className="form-intro">
          粘贴记录，或上传文本与 Markdown。提取出的信息会先交给你核对。
        </p>
        <label className="upload-zone">
          <Upload size={23} />
          <span>选择 .txt 或 .md 文件</span>
          <input
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              if (file.size > 200000) {
                setError("资料最大为 200 KB，请分段导入");
                return;
              }
              setContent(await file.text());
              setTitle(file.name.replace(/\.(md|txt)$/i, ""));
              setError("");
            }}
          />
        </label>
        <label>
          资料名称
          <input
            placeholder="例如：产品会议 · 10 月 1 日"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={200}
          />
        </label>
        <label>
          内容
          <textarea
            rows={8}
            placeholder="记录中有哪些决定、偏好、项目进展或未完成承诺？"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            required
            maxLength={100000}
          />
        </label>
        <ScopePicker label="保存范围" value={scope} onChange={setScope} />
        {error && <p className="form-error">{error}</p>}
        <button className="primary full" disabled={busy || !content.trim()}>
          {busy ? <Loader2 className="spin" size={16} /> : <Upload size={16} />}{" "}
          保存并整理
        </button>
      </form>
    </Modal>
  );
}
function ItemModal({
  item,
  onClose,
  onSubmit,
  onDelete,
  busy,
}: {
  item: ContextItem | null;
  onClose: () => void;
  onSubmit: (input: Record<string, unknown>) => Promise<void>;
  onDelete?: () => Promise<void>;
  busy: boolean;
}) {
  const [kind, setKind] = useState<ItemKind>(item?.kind || "fact"),
    [subject, setSubject] = useState(item?.subject || ""),
    [value, setValue] = useState(item?.value || ""),
    [scope, setScope] = useState(item?.scope || "work"),
    [status, setStatus] = useState<ItemStatus>(item?.status || "active"),
    [validFrom, setValidFrom] = useState(item?.validFrom?.slice(0, 10) || ""),
    [validUntil, setValidUntil] = useState(
      item?.validUntil?.slice(0, 10) || "",
    );
  return (
    <Modal title={item ? "查看与修改上下文" : "新增上下文"} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void onSubmit({
            kind,
            subject,
            value,
            scope,
            status:
              kind === "commitment" && status === "active" ? "open" : status,
            evidenceKind: "user_confirmed",
            validFrom: validFrom || null,
            validUntil: validUntil || null,
          });
        }}
      >
        <label>
          类别
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as ItemKind)}
          >
            {Object.entries(kindLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          主题
          <input
            required
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            maxLength={200}
          />
        </label>
        <label>
          信息内容
          <textarea
            required
            rows={5}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            maxLength={10000}
          />
        </label>
        <div className="form-row">
          <ScopePicker value={scope} onChange={setScope} />
          <label>
            状态
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as ItemStatus)}
            >
              {[
                "active",
                "open",
                "done",
                "cancelled",
                "disputed",
                "superseded",
              ].map((value) => (
                <option key={value} value={value}>
                  {statusLabel(value)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <details className="validity-options">
          <summary>设置有效期（可选）</summary>
          <div className="form-row">
            <label>
              生效日期
              <input
                type="date"
                value={validFrom}
                onChange={(e) => setValidFrom(e.target.value)}
              />
            </label>
            <label>
              截止日期
              <input
                type="date"
                value={validUntil}
                onChange={(e) => setValidUntil(e.target.value)}
              />
            </label>
          </div>
          <p className="subtle-note">
            从生效日期起使用；到截止日期零时停止进入任务上下文。
          </p>
        </details>
        {item?.evidenceQuote && (
          <blockquote className="evidence-quote">
            原文：{item.evidenceQuote}
          </blockquote>
        )}
        <div className="modal-actions">
          {onDelete && (
            <button
              type="button"
              className="danger-button"
              onClick={() => {
                if (window.confirm("删除这条上下文？")) void onDelete();
              }}
            >
              删除
            </button>
          )}
          <button className="primary" disabled={busy}>
            <Check size={16} /> 保存确认
          </button>
        </div>
      </form>
    </Modal>
  );
}
function Connections({
  revision,
  migration,
  onMigrationChange,
  grants,
  onRevoke,
  onRestore,
  busy,
}: {
  revision: number;
  migration: MigrationWorkspaceStatus | null;
  onMigrationChange: (next: MigrationWorkspaceStatus) => void;
  grants: Grant[];
  onRevoke: (id: string) => Promise<void>;
  onRestore: (bundle: unknown) => Promise<void>;
  busy: boolean;
}) {
  const paused =
    migration?.mode !== "active" || migration?.backend !== "legacy";
  const [client, setClient] = useState("codex"),
    [origin, setOrigin] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setOrigin(window.location.origin), 0);
    return () => clearTimeout(timer);
  }, []);
  const config =
    client === "codex"
      ? `[mcp_servers.personal_context]\nurl = "${origin}/mcp"`
      : `claude mcp add --transport http personal-context ${origin}/mcp`;
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">CONNECT & TAKE IT WITH YOU</div>
          <h1>连接与迁移</h1>
          <p>连接常用 AI、备份工作台，检查新版本的迁移准备。</p>
        </div>
      </div>
      <div className="connection-layout">
        <section className="connection-card">
          <div className="section-heading">
            <h2>连接一个 AI</h2>
            <Plug size={21} />
          </div>
          <div className="client-options">
            {["codex", "claude"].map((value) => (
              <button
                key={value}
                className={client === value ? "active" : ""}
                onClick={() => setClient(value)}
              >
                {value === "codex" ? "Codex" : "Claude Code"}
              </button>
            ))}
          </div>
          <ol className="connect-steps">
            <li>在客户端添加下面的 MCP 服务。</li>
            <li>按客户端提示打开浏览器，登录并选择允许访问的范围。</li>
            <li>发起一次“获取我的当前项目上下文”，检查实际返回的信息。</li>
          </ol>
          <div className="code-box">
            <code>{config}</code>
            <button
              className="icon-button"
              aria-label="复制连接配置"
              onClick={() => {
                void navigator.clipboard.writeText(config);
              }}
            >
              <Copy size={16} />
            </button>
          </div>
          <p className="subtle-note">
            客户端支持情况会影响配置方式。下方显示授权记录与实际调用时间。
          </p>
          <Link
            className="text-link"
            href="/docs/integrations"
            target="_blank"
            rel="noreferrer"
          >
            查看接入说明 <ExternalLink size={14} />
          </Link>
        </section>
        <section className="connection-card export-card">
          <span className="export-symbol">
            <Download size={28} />
          </span>
          <h2>导出当前工作台</h2>
          <p>
            包含当前工作台的原文、条目与修改历史。下载仍为旧格式，不含新版本录音及其处理结果；恢复时需要核对冲突。
          </p>
          <a
            className="primary download-link"
            href={paused ? undefined : "/api/export"}
            aria-disabled={paused}
            download
          >
            <Download size={16} /> 下载工作台备份
          </a>
          <label className="restore-link">
            <Upload size={15} /> 恢复工作台备份
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy || paused}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > 5_000_000) {
                  window.alert("迁移包最大为 5 MB");
                  return;
                }
                try {
                  await onRestore(JSON.parse(await file.text()));
                } catch {
                  window.alert("无法读取迁移包，请确认文件格式");
                }
                e.target.value = "";
              }}
            />
          </label>
        </section>
      </div>
      <MigrationWorkbench
        key={revision}
        status={migration}
        onChange={onMigrationChange}
      />
      <div className="section-heading">
        <h2>已授权的客户端</h2>
        <span>{grants.filter((grant) => !grant.revokedAt).length}</span>
      </div>
      <div className="connections-list">
        {grants
          .filter((grant) => !grant.revokedAt)
          .map((grant) => (
            <article className="grant-row" key={grant.id}>
              <span className="file-symbol">
                <Plug size={22} />
              </span>
              <div>
                <h3>{grant.clientName}</h3>
                <p>
                  {grant.dataContract === "pcl-v2"
                    ? "新版本连接"
                    : "原工作台连接"}{" "}
                  · {grant.scopes.map(scopeLabel).join("、")} ·{" "}
                  {grant.lastUsedAt
                    ? `最近调用 ${when(grant.lastUsedAt)}`
                    : "已授权，尚未调用"}
                </p>
              </div>
              <button
                className="secondary small"
                disabled={busy}
                onClick={() => void onRevoke(grant.id)}
              >
                撤销访问
              </button>
            </article>
          ))}
        {!grants.some((grant) => !grant.revokedAt) && (
          <div className="quiet-empty">
            <Plug size={21} /> 还没有客户端授权。先连接你常用的一个 AI。
          </div>
        )}
      </div>
    </>
  );
}
