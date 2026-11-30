"use client";
import { createContext, useContext, useState, useRef, useEffect } from "react";
import { useActivationRecovery } from "./use-activation-recovery";
import { matchedActivationHistory } from "../shared/activation-workbench";
import type { WorkspaceRouteStatus } from "../shared/native-workspace";
import { workspaceApi } from "./workspace-api";
const Context = createContext<
  | (ReturnType<typeof useActivationRecovery> & {
      ownerId: string;
      route: WorkspaceRouteStatus;
    })
  | null
>(null);
export const useOwnerActivationRecovery = () => useContext(Context);
/** Mounted above both workspace routes. Initialization touches only session Storage. */
export function ActivationRecoveryProvider({
  ownerId,
  onRefresh,
  route,
  children,
}: {
  ownerId: string;
  route: WorkspaceRouteStatus;
  onRefresh: () => void;
  children?: React.ReactNode;
}) {
  const recovery = useActivationRecovery(ownerId);
  const [working, setWorking] = useState(false),
    [message, setMessage] = useState(""),
    [found, setFound] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function locate() {
    const locator = recovery.locator;
    if (!locator || working) return;
    const controller = new AbortController();
    request.current = controller;
    setWorking(true);
    setMessage("");
    try {
      const raw = await workspaceApi<unknown>(
        "/v2/portability/prepared-activation-locator",
        "POST",
        locator,
        controller.signal,
      );
      if (controller.signal.aborted || !recovery.matches(locator)) return;
      const result = matchedActivationHistory(raw, ownerId, locator);
      if (!result) throw Error("结果无法与原切换准确关联，定位已保留。");
      if (!result.receipt) {
        setMessage(
          "尚未找到切换记录，原请求仍可能在途。请保留定位，稍后再核对。",
        );
        return;
      }
      setFound(true);
      recovery.forget(locator);
      setMessage(
        "已核对：资料已正式切换。请读取新工作台，并重新读取最新事项供 AI 使用。",
      );
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(
          (error as Error).message + " 原定位保留，不会重新发送切换。",
        );
    } finally {
      if (!controller.signal.aborted) setWorking(false);
    }
  }
  return (
    <Context.Provider value={{ ...recovery, ownerId, route }}>
      {(recovery.locator || recovery.error || found) && (
        <section
          className="connection-card migration-card"
          aria-label="正式切换结果核对"
        >
          <h2>核对正式切换结果</h2>
          <p className="subtle-note">
            本页只保留结果定位。刷新或切换工作台后仍可核对；不会重新切换，也不会恢复旧
            AI 读取。
          </p>
          {recovery.error && <p role="alert">{recovery.error}</p>}
          {message && <p role="status">{message}</p>}
          <div className="migration-actions">
            {recovery.locator && (
              <button
                className="primary"
                disabled={working || !recovery.ready}
                onClick={() => void locate()}
              >
                {working ? "正在核对…" : "核对原切换结果"}
              </button>
            )}
            {(!recovery.ready || recovery.error) && (
              <button className="secondary" onClick={recovery.reload}>
                重新检查本页定位
              </button>
            )}
            {found && (
              <button className="primary" onClick={onRefresh}>
                读取新工作台
              </button>
            )}
          </div>
        </section>
      )}
      {children}
    </Context.Provider>
  );
}
