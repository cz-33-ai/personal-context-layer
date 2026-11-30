"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RegisterAmendedAcceptanceSupport as AcceptanceSupportCommand } from "../shared/acceptance-amendment-support";
import type { AmendedSupportClientBinding as SupportRecoveryBinding } from "../shared/acceptance-amendment-support-client";
import {
  readAmendedRecovery,
  sameAmendedRecoveryCommand,
  rememberAmendedRecovery,
  forgetAmendedRecovery,
} from "../shared/acceptance-amendment-support-recovery";
export function useAmendedAcceptanceSupportRecovery({
  ownerId,
  datasetId,
  writeEpoch,
}: SupportRecoveryBinding) {
  const [state, setState] = useState<{
    ready: boolean;
    command: AcceptanceSupportCommand | null;
    error: string;
  }>({ ready: false, command: null, error: "" });
  const current = useRef<AcceptanceSupportCommand | null>(null),
    ready = useRef(false);
  const reload = useCallback(() => {
    try {
      const command = readAmendedRecovery(window.sessionStorage, {
        ownerId,
        datasetId,
        writeEpoch,
      });
      current.current = command;
      ready.current = true;
      setState({ ready: true, command, error: "" });
    } catch (e) {
      ready.current = false;
      setState((s) => ({
        ...s,
        ready: false,
        error:
          e instanceof Error
            ? e.message
            : "无法读取本页待核对记录，新登记已暂停。",
      }));
    }
  }, [ownerId, datasetId, writeEpoch]);
  useEffect(() => {
    const timer = setTimeout(reload, 0);
    return () => {
      clearTimeout(timer);
      ready.current = false;
    };
  }, [reload]);
  const remember = useCallback(
    (command: AcceptanceSupportCommand) => {
      if (!ready.current)
        throw Error("本页待核对记录尚未读取完成，未发送登记。");
      try {
        const saved = rememberAmendedRecovery(
          window.sessionStorage,
          { ownerId, datasetId, writeEpoch },
          command,
        );
        current.current = saved;
        setState({ ready: true, command: saved, error: "" });
      } catch (e) {
        ready.current = false;
        const error =
          e instanceof Error ? e.message : "无法保存本次命令，未发送登记。";
        setState((s) => ({ ...s, ready: false, error }));
        throw Error(error);
      }
    },
    [ownerId, datasetId, writeEpoch],
  );
  const forget = useCallback(
    (command: AcceptanceSupportCommand) => {
      try {
        forgetAmendedRecovery(
          window.sessionStorage,
          { ownerId, datasetId, writeEpoch },
          command,
        );
        current.current = null;
        ready.current = true;
        setState({ ready: true, command: null, error: "" });
      } catch (e) {
        ready.current = false;
        const error =
          e instanceof Error ? e.message : "本页定位尚未清除，新登记已暂停。";
        setState((s) => ({ ...s, ready: false, error }));
        throw Error(error);
      }
    },
    [ownerId, datasetId, writeEpoch],
  );
  const matches = useCallback(
    (command: AcceptanceSupportCommand) =>
      !!current.current && sameAmendedRecoveryCommand(current.current, command),
    [],
  );
  return {
    ready: state.ready,
    command: state.command,
    error: state.error,
    reload,
    remember,
    forget,
    matches,
  };
}
