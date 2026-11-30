"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivationRecoveryProvider } from "./activation-recovery";
import Workspace from "./workspace";
import NativeWorkspace from "./native-workspace";
import type { WorkspaceRouteStatus } from "../shared/native-workspace";
import { workspaceApi } from "./workspace-api";
import type { WorkspaceUser } from "../shared/native-workspace";
export default function WorkspaceRouter() {
  const [current, setCurrent] = useState<{
    user: WorkspaceUser | null;
    route: WorkspaceRouteStatus | null;
  } | null>(null);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const { user } = await workspaceApi<{ user: WorkspaceUser | null }>(
        "/me",
      );
      const route =
        user &&
        !(user.emailVerified === false && process.env.NODE_ENV === "production")
          ? await workspaceApi<WorkspaceRouteStatus>("/workspace/status")
          : null;
      if (request !== sequence.current) return;
      setCurrent({ user, route });
      setError("");
    } catch (error) {
      if (request === sequence.current) {
        setCurrent(null);
        setError((error as Error).message);
      }
    }
  }, []);
  const invalidate = useCallback(() => {
    ++sequence.current;
  }, []);
  useEffect(() => {
    const initial = setTimeout(() => void refresh(), 0);
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = setInterval(visible, 10000);
    window.addEventListener("focus", visible);
    window.addEventListener("workspace-session-change", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      invalidate();
      clearTimeout(initial);
      clearInterval(timer);
      window.removeEventListener("focus", visible);
      window.removeEventListener("workspace-session-change", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, invalidate]);
  if (error || !current)
    return (
      <main className="native-gate">
        <h1>Personal Context</h1>
        <p role="status">{error || "正在读取你的工作台…"}</p>
        {error && (
          <button className="primary" onClick={() => void refresh()}>
            重新读取
          </button>
        )}
      </main>
    );
  const content =
    current.user && current.route?.backend === "pcl" ? (
      <NativeWorkspace
        key={JSON.stringify([
          current.user.id,
          current.route.datasetId,
          current.route.writeEpoch,
          current.route.mode,
        ])}
        user={current.user}
        route={current.route}
        onRouteChange={refresh}
      />
    ) : (
      <Workspace />
    );
  return current.user && current.route ? (
    <ActivationRecoveryProvider
      key={current.user.id}
      ownerId={current.user.id}
      route={current.route}
      onRefresh={refresh}
    >
      {content}
    </ActivationRecoveryProvider>
  ) : (
    content
  );
}
