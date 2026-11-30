"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MigrationWorkspaceStatus } from "../shared/legacy-migration";
import {
  activationCandidatesSchema,
  activationLocatorFromCommand,
  type ActivationCandidates,
} from "../shared/activation-workbench";
import { useOwnerActivationRecovery } from "./activation-recovery";
import { workspaceApi } from "./workspace-api";
export default function PreparedActivation({
  status,
}: {
  status: MigrationWorkspaceStatus;
}) {
  const recovery = useOwnerActivationRecovery();
  const ticket = status.maintenance,
    preparation = status.preparation;
  const basis = JSON.stringify([
    recovery?.ownerId,
    recovery?.route,
    status.backend,
    status.mode,
    status.writeEpoch,
    ticket,
    preparation?.runId,
    preparation?.status,
    preparation?.expiresAt,
  ]);
  const [state, setState] = useState<{
    basis: string;
    candidates: ActivationCandidates;
    deadline: number;
    started: number;
  } | null>(null);
  const [selected, setSelected] = useState(""),
    [confirmed, setConfirmed] = useState(false),
    [working, setWorking] = useState(false),
    [message, setMessage] = useState("");
  const request = useRef<AbortController | null>(null),
    current = useRef(basis);
  useEffect(() => {
    current.current = basis;
    return () => {
      current.current = "";
      request.current?.abort();
    };
  }, [basis]);
  const candidates = state?.basis === basis ? state.candidates : null;
  const candidate = candidates?.records.find((r) => r.runId === selected);
  const deadline = Math.min(
    state?.deadline ?? 0,
    candidate ? Date.parse(candidate.expiresAt) : Infinity,
  );
  const valid = !!candidates;
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(
      () => {
        setConfirmed(false);
        setState(null);
        setMessage("本次确认已到期，请重新读取完整恢复清单。");
      },
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [state, deadline]);
  async function load() {
    if (!ticket || !preparation || !recovery) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const started = Date.now();
    setWorking(true);
    setConfirmed(false);
    setSelected("");
    setState(null);
    setMessage("");
    try {
      const result = activationCandidatesSchema.parse(
        await workspaceApi(
          "/v2/portability/prepared-activation-candidates",
          "POST",
          { runId: preparation.runId, maintenance: ticket },
          controller.signal,
        ),
      );
      if (controller.signal.aborted || current.current !== basis) return;
      if (
        result.ownerId !== recovery.ownerId ||
        result.preparationRunId !== preparation.runId ||
        result.writeEpoch !== status.writeEpoch ||
        result.datasetId !== "default" ||
        new TextEncoder().encode(JSON.stringify(result)).length > 65536
      )
        throw Error("恢复清单与当前工作台不一致，请重新读取。");
      const limit = Math.min(
        started + 10000,
        Date.parse(result.expiresAt),
        Date.parse(result.checkedAt) + 10000,
      );
      if (Date.now() < started || Date.now() >= limit)
        throw Error("读取已到期，请重新核对。");
      setState({ basis, candidates: result, deadline: limit, started });
    } catch (error) {
      if (!controller.signal.aborted) setMessage((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setWorking(false);
    }
  }
  const activate = useCallback(async () => {
    if (
      !recovery ||
      !ticket ||
      !preparation ||
      !candidate ||
      candidate.status !== "verified_isolated" ||
      !valid ||
      !confirmed ||
      !candidates?.deploymentAvailable ||
      working ||
      recovery.locator ||
      !recovery.ready
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setWorking(true);
    setConfirmed(false);
    setMessage("");
    try {
      const command = {
        preparationRunId: preparation.runId,
        restoreRunId: candidate.runId,
        maintenance: { ...ticket },
        acknowledgement: "unique_truth_forward_repair_only" as const,
        idempotencyKey: crypto.randomUUID(),
      };
      const locator = await activationLocatorFromCommand(command);
      if (
        controller.signal.aborted ||
        current.current !== basis ||
        Date.now() >= deadline ||
        Date.now() < (state?.started ?? Infinity) ||
        Date.now() < Date.parse(candidates.checkedAt)
      )
        return;
      recovery.remember(locator);
      // The response alone never clears recovery: independently query the original locator.
      await workspaceApi(
        "/v2/portability/activate-prepared",
        "POST",
        command,
        controller.signal,
      );
      if (!controller.signal.aborted && current.current === basis)
        setMessage("切换请求已返回。请在上方核对原切换结果，再读取新工作台。");
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(
          (error as Error).message +
            " 若已留下定位，请在上方核对原结果，不要重新切换。",
        );
    } finally {
      if (!controller.signal.aborted) {
        setWorking(false);
        setState(null);
      }
    }
  }, [
    recovery,
    ticket,
    preparation,
    candidate,
    valid,
    confirmed,
    candidates,
    working,
    basis,
    deadline,
    state,
  ]);
  if (
    !recovery ||
    !ticket ||
    preparation?.status !== "prepared_isolated" ||
    status.backend !== "legacy" ||
    status.mode !== "maintenance" ||
    recovery.route.backend !== "legacy" ||
    recovery.route.mode !== "maintenance" ||
    recovery.route.datasetId !== "default" ||
    recovery.route.writeEpoch !== status.writeEpoch
  )
    return null;
  return (
    <div className="migration-confirm" aria-label="正式切换新版本">
      <h3>正式切换新工作台</h3>
      <p>
        完整备份核验后，明确选择本次恢复副本。正式切换会退出旧客户端授权和旧 AI
        读取；后续修复只能向前进行。
      </p>
      <button
        className="secondary"
        disabled={working || !!recovery.locator || !recovery.ready}
        onClick={() => void load()}
      >
        读取本次完整恢复清单
      </button>
      {candidates && (
        <>
          {!candidates.deploymentAvailable && (
            <p role="status">服务端尚未开放正式切换。请保留准备记录。</p>
          )}
          <label className="migration-delete-label">
            选择已核验的完整副本
            <select
              value={selected}
              disabled={working}
              onChange={(e) => {
                setSelected(e.target.value);
                setConfirmed(false);
              }}
            >
              <option value="">请选择，系统不会自动选择</option>
              {candidates.records.map((r, i) => (
                <option
                  key={r.runId}
                  value={r.runId}
                  disabled={r.status !== "verified_isolated"}
                >
                  副本 {i + 1} · {new Date(r.createdAt).toLocaleString("zh-CN")}{" "}
                  ·{" "}
                  {r.status === "verified_isolated"
                    ? "此前完整性已核验"
                    : "暂不可切换"}
                </option>
              ))}
            </select>
          </label>
          {!candidates.records.length && (
            <p>尚无本次准备的恢复副本，请先上传完整备份并核验恢复。</p>
          )}
          {candidate && (
            <div>
              <p>
                原资料：{preparation.report.captures} 份捕获、
                {preparation.report.objects} 个对象。所选副本共{" "}
                {Object.values(candidate.counts).reduce((a, b) => a + b, 0)}{" "}
                条归档记录。有效至{" "}
                {new Date(candidate.expiresAt).toLocaleString("zh-CN")}。
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={confirmed && valid}
                  disabled={
                    working || !valid || !candidates.deploymentAvailable
                  }
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                我已核对完整副本，理解旧连接退出与只能向前修复，确认正式切换。
              </label>
              <div className="migration-actions">
                <button
                  className="primary"
                  disabled={
                    working ||
                    !valid ||
                    !confirmed ||
                    !candidates.deploymentAvailable ||
                    !!recovery.locator ||
                    !recovery.ready
                  }
                  onClick={() => void activate()}
                >
                  正式切换这份副本
                </button>
              </div>
            </div>
          )}
        </>
      )}
      <button
        className="text-button"
        onClick={() => {
          request.current?.abort();
          setWorking(false);
          setState(null);
          setSelected("");
          setConfirmed(false);
          setMessage("已退出本次确认。已发送的请求仍需单独核对结果。");
        }}
      >
        取消本次确认
      </button>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
