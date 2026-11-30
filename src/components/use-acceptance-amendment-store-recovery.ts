"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AmendmentStoreLocator } from "../shared/acceptance-amendment-store-locator";
import {
  sameStoreLocator,
  type AmendmentStoreBinding,
} from "../shared/acceptance-amendment-store-client";
import {
  readStoreLocatorRecovery,
  rememberStoreLocatorRecovery,
  forgetStoreLocatorRecovery,
} from "../shared/acceptance-amendment-store-recovery";
export function useAmendmentStoreRecovery({
  ownerId,
  datasetId,
  writeEpoch,
}: AmendmentStoreBinding) {
  const key = JSON.stringify([ownerId, datasetId, writeEpoch]);
  const [state, setState] = useState<{
    key: string;
    ready: boolean;
    locator: AmendmentStoreLocator | null;
    error: string;
  }>({ key, ready: false, locator: null, error: "" });
  const current = useRef({
    key,
    ready: false,
    locator: null as AmendmentStoreLocator | null,
  });
  const reload = useCallback(() => {
    try {
      const locator = readStoreLocatorRecovery(window.sessionStorage, {
        ownerId,
        datasetId,
        writeEpoch,
      });
      current.current = { key, ready: true, locator };
      setState({ key, ready: true, locator, error: "" });
    } catch {
      current.current.ready = false;
      setState((s) => ({
        ...s,
        ready: false,
        error: "本页材料保存定位无法读取，记录已保留，新保存已暂停。",
      }));
    }
  }, [ownerId, datasetId, writeEpoch, key]);
  useEffect(() => {
    const timer = setTimeout(reload, 0);
    return () => {
      clearTimeout(timer);
      current.current.ready = false;
    };
  }, [reload]);
  const remember = useCallback(
    (locator: AmendmentStoreLocator) => {
      if (current.current.key !== key || !current.current.ready)
        throw Error("本页定位尚未检查完成，未发送保存。");
      try {
        const saved = rememberStoreLocatorRecovery(
          window.sessionStorage,
          { ownerId, datasetId, writeEpoch },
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
          error: "原命令定位无法可靠保存，未发送保存。",
        }));
        throw Error("原命令定位无法可靠保存，未发送保存。");
      }
    },
    [ownerId, datasetId, writeEpoch, key],
  );
  const forget = useCallback(
    (locator: AmendmentStoreLocator) => {
      if (
        current.current.key !== key ||
        !current.current.locator ||
        !sameStoreLocator(current.current.locator, locator)
      )
        throw Error("待核对定位已变化，旧结果不能清除新记录。");
      try {
        forgetStoreLocatorRecovery(
          window.sessionStorage,
          { ownerId, datasetId, writeEpoch },
          locator,
        );
        current.current = { key, ready: true, locator: null };
        setState({ key, ready: true, locator: null, error: "" });
      } catch {
        current.current.ready = false;
        setState((s) => ({
          ...s,
          ready: false,
          error: "材料历史已核对，但本页定位尚未清除，新保存已暂停。",
        }));
        throw Error("本页定位尚未清除，新保存已暂停。");
      }
    },
    [ownerId, datasetId, writeEpoch, key],
  );
  const matches = useCallback(
    (locator: AmendmentStoreLocator) =>
      current.current.key === key &&
      !!current.current.locator &&
      sameStoreLocator(current.current.locator, locator),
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
