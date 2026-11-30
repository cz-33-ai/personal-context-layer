"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RecordAcceptanceCorrection } from "../shared/acceptance-interpretation-correction";
import {
  readCorrectionRecovery,
  sameCorrectionRecoveryCommand,
  rememberCorrectionRecovery,
  forgetCorrectionRecovery,
  type CorrectionRecoveryBinding,
} from "../shared/acceptance-correction-recovery";
export function useAcceptanceCorrectionRecovery({
  ownerId,
  datasetId,
  writeEpoch,
}: CorrectionRecoveryBinding) {
  const [state, setState] = useState<{
    ready: boolean;
    command: RecordAcceptanceCorrection | null;
    error: string;
  }>({ ready: false, command: null, error: "" });
  const current = useRef<RecordAcceptanceCorrection | null>(null),
    ready = useRef(false);
  const reload = useCallback(() => {
    try {
      const command = readCorrectionRecovery(window.sessionStorage, {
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
            : "无法读取本页待核对记录，新保存更正报告已暂停。",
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
    (command: RecordAcceptanceCorrection) => {
      if (!ready.current)
        throw Error("本页待核对记录尚未读取完成，未发送保存更正报告。");
      try {
        const saved = rememberCorrectionRecovery(
          window.sessionStorage,
          { ownerId, datasetId, writeEpoch },
          command,
        );
        current.current = saved;
        setState({ ready: true, command: saved, error: "" });
      } catch (e) {
        ready.current = false;
        const error =
          e instanceof Error
            ? e.message
            : "无法保存本次命令，未发送保存更正报告。";
        setState((s) => ({ ...s, ready: false, error }));
        throw Error(error);
      }
    },
    [ownerId, datasetId, writeEpoch],
  );
  const forget = useCallback(
    (command: RecordAcceptanceCorrection) => {
      try {
        forgetCorrectionRecovery(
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
          e instanceof Error
            ? e.message
            : "本页定位尚未清除，新保存更正报告已暂停。";
        setState((s) => ({ ...s, ready: false, error }));
        throw Error(error);
      }
    },
    [ownerId, datasetId, writeEpoch],
  );
  const matches = useCallback(
    (command: RecordAcceptanceCorrection) =>
      !!current.current &&
      sameCorrectionRecoveryCommand(current.current, command),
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
