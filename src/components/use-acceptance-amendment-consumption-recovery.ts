"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ConsumeAcceptanceAmendment } from "../shared/acceptance-amendment-consumption";
import { type AmendmentStoreBinding } from "../shared/acceptance-amendment-store-client";
import { sameConsumptionCommand } from "../shared/acceptance-amendment-material-client";
import {
  readConsumptionRecovery,
  rememberConsumptionRecovery,
  forgetConsumptionRecovery,
} from "../shared/acceptance-amendment-consumption-recovery";
export function useAmendmentConsumptionRecovery({
  ownerId,
  datasetId,
  writeEpoch,
}: AmendmentStoreBinding) {
  const key = JSON.stringify([ownerId, datasetId, writeEpoch]);
  const [state, setState] = useState<{
    key: string;
    ready: boolean;
    command: ConsumeAcceptanceAmendment | null;
    error: string;
  }>({ key, ready: false, command: null, error: "" });
  const current = useRef({
    key,
    ready: false,
    command: null as ConsumeAcceptanceAmendment | null,
  });
  const reload = useCallback(() => {
    try {
      const command = readConsumptionRecovery(window.sessionStorage, {
        ownerId,
        datasetId,
        writeEpoch,
      });
      current.current = { key, ready: true, command };
      setState({ key, ready: true, command, error: "" });
    } catch {
      current.current.ready = false;
      setState((s) => ({
        ...s,
        ready: false,
        error: "本页修订应用定位无法读取，记录已保留，新应用已暂停。",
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
    (command: ConsumeAcceptanceAmendment) => {
      if (current.current.key !== key || !current.current.ready)
        throw Error("本页定位尚未检查完成，未发送应用。");
      try {
        const saved = rememberConsumptionRecovery(
          window.sessionStorage,
          { ownerId, datasetId, writeEpoch },
          command,
        );
        current.current = { key, ready: true, command: saved };
        setState({ key, ready: true, command: saved, error: "" });
        return saved;
      } catch {
        current.current.ready = false;
        setState((s) => ({
          ...s,
          ready: false,
          error: "原命令定位无法可靠保存，未发送应用。",
        }));
        throw Error("原命令定位无法可靠保存，未发送应用。");
      }
    },
    [ownerId, datasetId, writeEpoch, key],
  );
  const forget = useCallback(
    (command: ConsumeAcceptanceAmendment) => {
      if (
        current.current.key !== key ||
        !current.current.command ||
        !sameConsumptionCommand(current.current.command, command)
      )
        throw Error("待核对定位已变化，旧结果不能清除新记录。");
      try {
        forgetConsumptionRecovery(
          window.sessionStorage,
          { ownerId, datasetId, writeEpoch },
          command,
        );
        current.current = { key, ready: true, command: null };
        setState({ key, ready: true, command: null, error: "" });
      } catch {
        current.current.ready = false;
        setState((s) => ({
          ...s,
          ready: false,
          error: "材料历史已核对，但本页定位尚未清除，新应用已暂停。",
        }));
        throw Error("本页定位尚未清除，新应用已暂停。");
      }
    },
    [ownerId, datasetId, writeEpoch, key],
  );
  const matches = useCallback(
    (command: ConsumeAcceptanceAmendment) =>
      current.current.key === key &&
      !!current.current.command &&
      sameConsumptionCommand(current.current.command, command),
    [key],
  );
  return {
    ready: state.key === key && state.ready,
    command: state.key === key ? state.command : null,
    error: state.key === key ? state.error : "",
    reload,
    remember,
    forget,
    matches,
  };
}
