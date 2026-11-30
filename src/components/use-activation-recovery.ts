"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  sameActivationLocator,
  type ActivationLocator,
} from "../shared/activation-workbench";
import {
  readActivationRecovery,
  rememberActivationRecovery,
  forgetActivationRecovery,
} from "../shared/activation-recovery";
export function useActivationRecovery(ownerId: string) {
  const key = JSON.stringify([ownerId]);
  const [state, setState] = useState<{
    key: string;
    ready: boolean;
    locator: ActivationLocator | null;
    error: string;
  }>({ key, ready: false, locator: null, error: "" });
  const current = useRef({
    key,
    ready: false,
    locator: null as ActivationLocator | null,
  });
  const reload = useCallback(() => {
    try {
      const locator = readActivationRecovery(window.sessionStorage, {
        ownerId,
      });
      current.current = { key, ready: true, locator };
      setState({ key, ready: true, locator, error: "" });
    } catch {
      current.current.ready = false;
      setState((s) => ({
        ...s,
        ready: false,
        error: "本页正式切换定位无法读取，记录已保留，新切换已暂停。",
      }));
    }
  }, [ownerId, key]);
  useEffect(() => {
    const timer = setTimeout(reload, 0);
    return () => {
      clearTimeout(timer);
      current.current.ready = false;
    };
  }, [reload]);
  const remember = useCallback(
    (locator: ActivationLocator) => {
      if (current.current.key !== key || !current.current.ready)
        throw Error("本页定位尚未检查完成，未发送切换。");
      try {
        const saved = rememberActivationRecovery(
          window.sessionStorage,
          { ownerId },
          locator,
        );
        current.current = { key, ready: true, locator: saved };
        setState({ key, ready: true, locator: saved, error: "" });
        return saved;
      } catch {
        current.current.ready = false;
        setState((s) => ({
          ...s,
          ready: false,
          error: "原命令定位无法可靠保存，未发送切换。",
        }));
        throw Error("原命令定位无法可靠保存，未发送切换。");
      }
    },
    [ownerId, key],
  );
  const forget = useCallback(
    (locator: ActivationLocator) => {
      if (
        current.current.key !== key ||
        !current.current.locator ||
        !sameActivationLocator(current.current.locator, locator)
      )
        throw Error("待核对定位已变化，旧结果不能清除新记录。");
      try {
        forgetActivationRecovery(window.sessionStorage, { ownerId }, locator);
        current.current = { key, ready: true, locator: null };
        setState({ key, ready: true, locator: null, error: "" });
      } catch {
        current.current.ready = false;
        setState((s) => ({
          ...s,
          ready: false,
          error: "切换历史已核对，但本页定位尚未清除，新切换已暂停。",
        }));
        throw Error("本页定位尚未清除，新切换已暂停。");
      }
    },
    [ownerId, key],
  );
  const matches = useCallback(
    (locator: ActivationLocator) =>
      current.current.key === key &&
      !!current.current.locator &&
      sameActivationLocator(current.current.locator, locator),
    [key],
  );
  return {
    ready: state.key === key && state.ready,
    locator: state.key === key ? state.locator : null,
    error: state.key === key ? state.error : "",
    reload,
    remember,
    forget,
    matches,
  };
}
