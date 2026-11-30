"use client";
import NativeAcceptanceAmendment, {
  NativeAmendmentConsumptionHistory,
} from "./native-acceptance-amendment";
import { useAmendmentConsumptionRecovery } from "./use-acceptance-amendment-consumption-recovery";
import type { ConsumeAcceptanceAmendment } from "../shared/acceptance-amendment-consumption";
import type { AmendmentConsumptionResponse } from "../shared/acceptance-amendment-workbench";
import NativeAmendedAcceptanceSupport, {
  NativeAmendedSupportHistory,
} from "./native-acceptance-amendment-support";
import NativeAmendmentStoreHistory from "./native-acceptance-amendment-store-history";
import { useAmendmentStoreRecovery } from "./use-acceptance-amendment-store-recovery";
import type {
  AmendmentStoreLocator,
  AmendmentStoreLocatorResponse,
} from "../shared/acceptance-amendment-store-locator";
import { useAmendedAcceptanceSupportRecovery } from "./use-acceptance-amendment-support-recovery";
import type { RegisterAmendedAcceptanceSupport } from "../shared/acceptance-amendment-support";
import type { AmendedSupportRegistrationResponse } from "../shared/acceptance-amendment-support-client";
import NativeAcceptanceCorrection, {
  NativeCorrectionHistory,
} from "./native-acceptance-correction";
import { useAcceptanceCorrectionRecovery } from "./use-acceptance-correction-recovery";
import type { RecordAcceptanceCorrection } from "../shared/acceptance-interpretation-correction";
import type { CorrectionLocated } from "../shared/acceptance-correction-workbench";
import { useAcceptanceSupportRecovery } from "./use-acceptance-support-recovery";
import NativeStandardEffect from "./native-standard-effect";
import NativeAcceptanceSupport, {
  NativeSupportRegistrationHistory,
} from "./native-acceptance-support";
import type {
  AcceptanceSupportCommand,
  AcceptanceSupportRegistration,
} from "../shared/acceptance-support";
import NativeHandoverAcceptance from "./native-handover-acceptance";
import NativeHandoverEvidence from "./native-handover-evidence";
import NativeFutureHandover from "./native-future-handover";
import NativeFutureRequirements from "./native-future-requirements";
import NativeTaskRequirements, {
  NativeTaskAssessment,
} from "./native-task-requirements";
import {
  taskFieldLabels,
  type FutureTaskRequirement,
} from "../shared/task-requirements";
import NativeFutureFields from "./native-future-fields";
import NativeFutureResponsibility from "./native-future-responsibility";
import NativeGroupUse from "./native-group-use";
import type { GroupUseChoice } from "../shared/group-use";
import NativeMentions, { type MentionEditorTarget } from "./native-mentions";
import NativeIdentityReview, { NativeIdentitySummary } from "./native-identity";
import NativeFutureDate from "./native-future-date";
import NativeFutureReview from "./native-future-review";
import type { FutureCandidateReview } from "../shared/future-review";
import type { TextProgress } from "../shared/text-understanding";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Orbit,
  FileText,
  Layers3,
  Plug,
  RefreshCw,
  LogOut,
  ArrowRight,
  Plus,
  Check,
  Trash2,
  Pencil,
  FileArchive,
  FileAudio,
} from "lucide-react";
import type {
  CaptureRecord,
  TextInputReference,
  InputWaitReference,
  InputWaitResult,
  ContextPreparationResult,
  PublishedContext,
  MemoryRecord,
} from "../shared/context-layer";
import type {
  NativeWorkspaceScopes,
  NativeWorkspaceSnapshot,
  WorkspaceRouteStatus,
} from "../shared/native-workspace";
import type { Grant } from "../shared/types";
import { workspaceApi as api } from "./workspace-api";
import type { WorkspaceUser } from "../shared/native-workspace";
import Link from "next/link";
import NativeBackups from "./native-backups";
import NativeAudio from "./native-audio";
const scopeLabel = (s: string) =>
  s === "work"
    ? "工作"
    : s === "personal"
      ? "个人"
      : s.replace(/^project:/, "项目 · ");
const title = (m: MemoryRecord) =>
  m.payload.kind === "event"
    ? m.payload.title
    : m.payload.kind === "entity"
      ? m.payload.label
      : m.payload.subject;
const decisionText = (value: string) =>
  value
    .replace(/^本人核对事项记录 mem_[\w-]+@\d+\n/, "本人对这项记录的核对：\n")
    .replace(/^本人登记事项日期 mem_[\w-]+@\d+\n/, "本人登记事项日期：\n");
const text = (m: MemoryRecord) =>
  m.payload.kind === "group_use"
    ? `${m.payload.status === "retired" ? "此组引用使用已退出，须重新核对。" : "仅为准确组引用的使用记录，不确认责任或本人身份。"}${m.payload.value}`
    : m.payload.kind === "identity_decision"
      ? `${m.payload.status === "revoked" ? "已撤销。" : "仅为本人身份报告，是否可分组须读取当前身份视图。"}${m.payload.value}`
      : m.payload.kind === "event"
        ? [
            "本人核对事项记录",
            "本人纠正日期理解",
            "本人调整计划日期",
            "本人提出新日期",
          ].includes(m.payload.title)
          ? decisionText(m.payload.text)
          : m.payload.text
        : m.payload.kind === "entity"
          ? "身份来自来源，尚不能按名字合并。"
          : m.payload.value;
const kindLabel = {
  group_use: "组引用使用记录",
  mention_binding: "这一处的指代记录",
  identity_decision: "身份核对记录",
  event: "讨论记录",
  entity: "人物 / 项目",
  assertion: "当前判断",
  future_change: "待确认变更",
  future_item: "事项",
};
function textProgressLabel(
  progress: TextProgress | undefined,
  configured: boolean,
) {
  if (!progress) return "原文已保留，尚无整理结果。";
  const labels = {
    saved: configured ? "已保存，等待整理。" : "已保存，自动整理尚未启用。",
    processing: "正在提取候选；原文仍可更正。",
    processed: "已提取候选；人物、日期和责任仍待核对。",
    no_memory: "已整理，暂未得到可用候选；可补充原文。",
    deferred: "本月文字处理额度已用完，下月恢复；原文已保留。",
    retry_scheduled: "处理暂未完成，系统将有限重试；原文已保留。",
    failed: "整理失败，原文已保留；可更正或补充内容。",
  };
  return labels[progress.status];
}
interface TextChoice {
  source: TextInputReference;
  preview: string;
  currentRevision: number | null;
  verified: boolean;
}
function waitLabel(wait: InputWaitResult | null, configured: boolean) {
  if (!wait) return "读取时将等待这版原文整理完成。";
  if (wait.status === "expired") return "等待已过期，请明确重新等待当前版本。";
  if (wait.status === "superseded")
    return "原文已更正；本次任务仍要求旧版，请明确采用新版。";
  if (wait.status === "blocked")
    return "指定原文暂不可用，请检查来源或补充内容后重新选择。";
  if (wait.status === "ready")
    return wait.progress.some((p) => p.result === "no_memory")
      ? "原文已整理，但没有可用候选；读取时仍会提示缺口。"
      : "原文已整理，可以读取当前约束；人物、日期和责任仍需核对。";
  const progress = wait.progress[0];
  if (progress?.resumeAt)
    return `处理暂缓，预计 ${new Date(progress.resumeAt).toLocaleString("zh-CN")} 恢复；原文已保留。`;
  return configured
    ? "正在等待这版原文整理完成；稍后检查即可。"
    : "已固定这版原文，自动整理尚未启用；启用前不会发布本次上下文。";
}
export default function NativeWorkspace({
  user,
  route,
  onRouteChange,
}: {
  user: WorkspaceUser;
  route: WorkspaceRouteStatus;
  onRouteChange: () => Promise<void>;
}) {
  const [view, setView] = useState<
    "context" | "sources" | "connections" | "backups" | "audio"
  >("context");
  const [audioTarget, setAudioTarget] = useState<string | null>(null);
  const [scope, setScope] = useState("work"),
    [scopeDraft, setScopeDraft] = useState("work");
  const [scopes, setScopes] = useState<NativeWorkspaceScopes>({
    scopes: [],
    complete: true,
  });
  const [snapshot, setSnapshot] = useState<NativeWorkspaceSnapshot | null>(
    null,
  );
  const [mentionTarget, setMentionTarget] =
    useState<MentionEditorTarget | null>(null);
  const [identityTarget, setIdentityTarget] = useState<MemoryRecord | null>(
    null,
  );
  const [groupTarget, setGroupTarget] = useState<GroupUseChoice | null>(null);
  const [responsibilityTarget, setResponsibilityTarget] =
    useState<MemoryRecord | null>(null);
  const [requiredFuture, setRequiredFuture] = useState<FutureTaskRequirement[]>(
    [],
  );
  const [requirementTarget, setRequirementTarget] =
    useState<MemoryRecord | null>(null);
  const [handoverTarget, setHandoverTarget] = useState<MemoryRecord | null>(
    null,
  );
  const [evidenceTarget, setEvidenceTarget] = useState<MemoryRecord | null>(
    null,
  );
  const [standardTarget, setStandardTarget] = useState<MemoryRecord | null>(
    null,
  );
  const [supportTarget, setSupportTarget] = useState<MemoryRecord | null>(null);
  const [amendedSupportTarget, setAmendedSupportTarget] =
    useState<MemoryRecord | null>(null);
  const amendedBinding = {
    ownerId: user.id,
    datasetId: route.datasetId,
    writeEpoch: route.writeEpoch,
  };
  const amendedRecoveryStore =
    useAmendedAcceptanceSupportRecovery(amendedBinding);
  const amendedRecovery = amendedRecoveryStore.command;
  const materialRecoveryStore = useAmendmentStoreRecovery(amendedBinding);
  const materialRecovery = materialRecoveryStore.locator;
  const [materialTarget, setMaterialTarget] = useState<MemoryRecord | null>(
    null,
  );
  const consumptionRecoveryStore =
    useAmendmentConsumptionRecovery(amendedBinding);
  const consumptionRecovery = consumptionRecoveryStore.command;

  const [correctionTarget, setCorrectionTarget] = useState<MemoryRecord | null>(
    null,
  );
  const correctionRecoveryStore = useAcceptanceCorrectionRecovery({
    ownerId: user.id,
    datasetId: route.datasetId,
    writeEpoch: route.writeEpoch,
  });
  const correctionRecovery = correctionRecoveryStore.command;

  const supportRecoveryStore = useAcceptanceSupportRecovery({
    ownerId: user.id,
    datasetId: route.datasetId,
    writeEpoch: route.writeEpoch,
  });
  const supportRecovery = supportRecoveryStore.command;
  const [acceptanceTarget, setAcceptanceTarget] = useState<MemoryRecord | null>(
    null,
  );
  const [requirementsTarget, setRequirementsTarget] =
    useState<MemoryRecord | null>(null);
  const [fieldTarget, setFieldTarget] = useState<MemoryRecord | null>(null);
  const [dateTarget, setDateTarget] = useState<MemoryRecord | null>(null);
  const [futureReview, setFutureReview] =
    useState<FutureCandidateReview | null>(null);
  const [context, setContext] = useState<PublishedContext | null>(null);
  const [task, setTask] = useState("继续完成当前事项");
  const [readBudget, setReadBudget] = useState(8000);
  const [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<CaptureRecord | null>(null),
    [editText, setEditText] = useState("");
  const [deleting, setDeleting] = useState<CaptureRecord | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [review, setReview] = useState<{
      id: string;
      decision: "accept_artifact" | "request_changes";
    } | null>(null),
    [reviewNote, setReviewNote] = useState("");
  const [completion, setCompletion] = useState<MemoryRecord | null>(null),
    [statement, setStatement] = useState(""),
    [fulfilled, setFulfilled] = useState(false);
  const generation = useRef(0),
    loading = useRef(false),
    alive = useRef(true);
  const [choice, setChoice] = useState<TextChoice | null>(null);
  const [inputWait, setInputWait] = useState<InputWaitResult | null>(null);
  const chosen = useRef<TextChoice | null>(null);
  const latestCapture = useRef<CaptureRecord | null>(null);
  const waitReference = useRef<InputWaitReference | null>(null);
  const updateChoice = useCallback((value: TextChoice | null) => {
    chosen.current = value;
    setChoice(value);
  }, []);
  const published = useRef<PublishedContext | null>(null);
  const invalidate = useCallback(() => {
    ++generation.current;
  }, []);
  const resetContext = useCallback(() => {
    published.current = null;
    setContext(null);
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setFieldTarget(null);
    setReview(null);
    setCompletion(null);
    setFulfilled(false);
  }, []);
  const invalidIdentity = useCallback(
    (message: string) => {
      resetContext();
      setError(message);
      void onRouteChange();
    },
    [resetContext, onRouteChange],
  );
  function openIdentity(item: MemoryRecord) {
    if (
      !context?.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再核对或撤销这项身份关系。");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setCompletion(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setFieldTarget(null);
    setIdentityTarget(item);
  }
  function openGroup(target: GroupUseChoice) {
    const required =
      target.action === "register"
        ? [...target.reference.members, ...target.reference.decisions]
        : [target.use];
    if (
      !context ||
      context.scope !== scope ||
      (target.action === "register" && target.reference.scope !== scope) ||
      required.some(
        (r) =>
          !context.selectedRefs.some(
            (s) => s.objectId === r.objectId && s.revision === r.revision,
          ),
      )
    ) {
      setNotice("先读取覆盖完整组的当前约束，再对照或撤销组使用。");
      return;
    }
    setIdentityTarget(null);
    setMentionTarget(null);
    setDateTarget(null);
    setFutureReview(null);
    setCompletion(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setFieldTarget(null);
    setGroupTarget(target);
  }
  function openHandover(item: MemoryRecord) {
    if (
      !context ||
      context.scope !== scope ||
      !context.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再对照原文报告现实接手。");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setCompletion(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setFieldTarget(null);
    setRequirementsTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setHandoverTarget(item);
  }
  function openEvidence(item: MemoryRecord) {
    if (
      !context ||
      context.scope !== scope ||
      !context.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再核对这一项的接手凭据。");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setCompletion(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setFieldTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setEvidenceTarget(item);
  }
  function openAcceptance(item: MemoryRecord) {
    if (
      !context ||
      context.scope !== scope ||
      !context.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再对照这一项的准确来源接手。");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setCompletion(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setFieldTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setAcceptanceTarget(item);
  }
  function openRequirements(item: MemoryRecord) {
    if (
      !context ||
      context.scope !== scope ||
      !context.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再对照原文声明证据要求。");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setCompletion(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setFieldTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setRequirementsTarget(item);
  }
  function openFields(item: MemoryRecord) {
    if (
      !context ||
      context.scope !== scope ||
      !context.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再核对现有事项字段。");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setCompletion(null);
    setResponsibilityTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setFieldTarget(item);
  }
  function openResponsibility(item: MemoryRecord) {
    if (
      !context ||
      context.scope !== scope ||
      !context.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再对照原文核对这项责任。");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setMentionTarget(null);
    setGroupTarget(null);
    setCompletion(null);
    setRequirementTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setFieldTarget(null);
    setResponsibilityTarget(item);
  }
  function openMention(target: MentionEditorTarget) {
    if (
      !context ||
      (target.action !== "bind" &&
        !context.selectedRefs.some(
          (r) =>
            r.objectId === target.binding.id &&
            r.revision === target.binding.revision,
        ))
    ) {
      setNotice("先读取当前约束，再核对这处原文指代。");
      setView("context");
      return;
    }
    setFutureReview(null);
    setDateTarget(null);
    setIdentityTarget(null);
    setCompletion(null);
    setEditing(null);
    setDeleting(null);
    setGroupTarget(null);
    setResponsibilityTarget(null);
    setRequirementTarget(null);
    setRequirementsTarget(null);
    setHandoverTarget(null);
    setEvidenceTarget(null);
    setAcceptanceTarget(null);
    setStandardTarget(null);
    setSupportTarget(null);
    setAmendedSupportTarget(null);
    setMaterialTarget(null);
    setCorrectionTarget(null);
    setFieldTarget(null);
    setMentionTarget(target);
  }
  const clear = useCallback(() => {
    setSnapshot(null);
    if (chosen.current)
      updateChoice({ ...chosen.current, preview: "", verified: false });
    latestCapture.current = null;
    setInputWait(null);
    resetContext();
    setEditing(null);
    setDeleting(null);
    setReview(null);
    setCompletion(null);
    setFulfilled(false);
  }, [resetContext, updateChoice]);
  const verifyChoice = useCallback(
    async (request: number) => {
      const selection = chosen.current;
      if (!selection) return true;
      try {
        const data = await api<{ writeEpoch: number; capture: CaptureRecord }>(
          `/v2/workspace/captures/${selection.source.captureId}`,
        );
        if (!alive.current || request !== generation.current) return false;
        if (
          data.writeEpoch !== route.writeEpoch ||
          data.capture.data.scope !== scope ||
          data.capture.audioOrigin ||
          data.capture.data.sourceLocator
        )
          throw Error("来源已不可用");
        latestCapture.current = data.capture;
        const current = data.capture.revision === selection.source.revision;
        updateChoice({
          ...selection,
          currentRevision: data.capture.revision,
          preview: current ? data.capture.data.text.slice(0, 100) : "",
          verified: true,
        });
        if (!current) resetContext();
        return current;
      } catch {
        if (alive.current && request === generation.current) {
          latestCapture.current = null;
          updateChoice({
            ...selection,
            preview: "",
            currentRevision: null,
            verified: false,
          });
          resetContext();
        }
        return false;
      }
    },
    [scope, route.writeEpoch, updateChoice, resetContext],
  );
  const refresh = useCallback(
    async (captureAfter?: string, memoryAfter?: string) => {
      if (captureAfter || memoryAfter) {
        setGroupTarget(null);
        setResponsibilityTarget(null);
        setRequirementTarget(null);
        setRequirementsTarget(null);
        setHandoverTarget(null);
        setEvidenceTarget(null);
        setAcceptanceTarget(null);
        setStandardTarget(null);
        setSupportTarget(null);
        setAmendedSupportTarget(null);
        setMaterialTarget(null);
        setCorrectionTarget(null);
        setFieldTarget(null);
      }
      const request = ++generation.current;
      if (route.mode !== "active") return;
      loading.current = true;
      try {
        const query = new URLSearchParams({
          scope,
          ...(captureAfter ? { captureAfter } : {}),
          ...(memoryAfter ? { memoryAfter } : {}),
        });
        const [data, inventory, connections] = await Promise.all([
          api<NativeWorkspaceSnapshot>(`/v2/workspace?${query}`),
          api<NativeWorkspaceScopes>("/v2/workspace/scopes"),
          api<Grant[]>("/connections"),
        ]);
        if (!alive.current || request !== generation.current) return;
        if (data.writeEpoch !== route.writeEpoch) {
          clear();
          await onRouteChange();
          return;
        }
        setSnapshot(data);
        setScopes(inventory);
        setGrants(connections);
        setError("");
        await verifyChoice(request);
        if (!alive.current || request !== generation.current) return;
        if (chosen.current && waitReference.current) {
          const waiting = await api<InputWaitResult>(
            "/v2/workspace/input-waits/inspect",
            "POST",
            {
              writeEpoch: route.writeEpoch,
              input: waitReference.current,
            },
          );
          if (!alive.current || request !== generation.current) return;
          setInputWait(waiting);
          if (waiting.status !== "ready") resetContext();
          if (waiting.status === "superseded" || waiting.status === "blocked")
            await verifyChoice(request);
        }
        if (published.current) {
          const publication = published.current;
          const validation = await api<{ status: string }>(
            "/v2/context/validate",
            "POST",
            {
              contextId: publication.contextId,
              freshnessToken: publication.freshnessToken,
            },
          );
          if (!alive.current || request !== generation.current) return;
          if (validation.status !== "current") {
            resetContext();
            setNotice("上下文已变化或过期，请重新读取后核对。");
          }
        }
      } catch (error) {
        if (alive.current && request === generation.current) {
          clear();
          setGrants([]);
          setError((error as Error).message);
          void onRouteChange();
        }
      } finally {
        if (request === generation.current) loading.current = false;
      }
    },
    [
      scope,
      route.mode,
      route.writeEpoch,
      clear,
      resetContext,
      onRouteChange,
      verifyChoice,
    ],
  );
  useEffect(() => {
    alive.current = true;
    const initial = setTimeout(() => void refresh(), 0);
    const visible = () => {
      if (document.visibilityState === "visible" && !loading.current)
        void refresh();
    };
    const timer = setInterval(visible, 30000);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      alive.current = false;
      invalidate();
      clearTimeout(initial);
      clearInterval(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh, invalidate]);
  useEffect(() => {
    if (!context) return;
    const timer = setTimeout(
      () => {
        resetContext();
        setNotice("本次读取已过期，请重新读取当前约束。");
      },
      Math.max(0, new Date(context.expiresAt).getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [context, resetContext]);
  async function act(action: () => Promise<unknown>, success: string) {
    const request = ++generation.current;
    loading.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    resetContext();
    if (chosen.current)
      updateChoice({ ...chosen.current, preview: "", verified: false });
    latestCapture.current = null;
    setInputWait(null);
    try {
      await action();
      if (!alive.current || request !== generation.current) return;
      clear();
      setNotice(success);
      await refresh();
    } catch (error) {
      if (alive.current && request === generation.current) {
        clear();
        setError((error as Error).message);
        void onRouteChange();
      }
    } finally {
      if (alive.current) {
        setBusy(false);
        loading.current = false;
      }
    }
  }
  async function amendedLocated(
    result: AmendedSupportRegistrationResponse,
    command: RegisterAmendedAcceptanceSupport,
  ) {
    if (!alive.current || !amendedRecoveryStore.matches(command)) return;
    try {
      amendedRecoveryStore.forget(command);
    } catch (e) {
      resetContext();
      setError(
        e instanceof Error ? e.message : "已定位结果，但本页定位尚未清除。",
      );
      return;
    }
    await act(
      async () => {},
      result.status === "deleted"
        ? "已定位到本次登记的删除沿革。旧读取已退出，请读取最新事项；历史不恢复当前依据。"
        : "已定位本次登记。旧读取已退出，请明确读取最新事项；登记历史不代表当前依据仍有效，责任与原始期限保持。",
    );
  }
  async function consumptionLocated(
    result: AmendmentConsumptionResponse,
    command: ConsumeAcceptanceAmendment,
  ) {
    if (
      !alive.current ||
      result.status === "history_not_found" ||
      !consumptionRecoveryStore.matches(command)
    )
      return;
    try {
      consumptionRecoveryStore.forget(command);
    } catch {
      resetContext();
      setError("应用历史已核对，但本页定位尚未清除，新应用已暂停。");
      return;
    }
    await act(
      async () => {},
      result.status === "deleted"
        ? "已核对修订应用的删除沿革。旧读取已退出，请读取最新事项。"
        : "修订应用结果已核对。旧读取已退出，请明确读取最新事项；原版本仅保留为历史，不恢复旧日期。",
    );
  }
  async function materialLocated(
    result: AmendmentStoreLocatorResponse,
    locator: AmendmentStoreLocator,
  ) {
    if (
      !alive.current ||
      result.status === "history_not_found" ||
      !materialRecoveryStore.matches(locator)
    )
      return;
    try {
      materialRecoveryStore.forget(locator);
    } catch {
      resetContext();
      setError("材料历史已核对，但本页定位尚未清除，新保存已暂停。");
      return;
    }
    await act(
      async () => {},
      result.status === "deleted"
        ? "已定位到这次材料保存的删除沿革。旧读取已退出；历史不恢复材料或当前依据。"
        : "材料保存记录已核对。旧读取已退出，请读取最新事项；历史不表示新条款已安装，使用材料仍须另行完整读取与明确核验。",
    );
  }
  async function supportLocated(
    result: AcceptanceSupportRegistration,
    command: AcceptanceSupportCommand,
  ) {
    if (!supportRecoveryStore.matches(command)) return;
    try {
      supportRecoveryStore.forget(command);
    } catch (e) {
      resetContext();
      setError(
        e instanceof Error
          ? e.message
          : "已定位结果，但本页待核对记录尚未清除。",
      );
      return;
    }
    await act(
      async () => {},
      `已定位本次支撑登记（${result.supportId}）。旧读取已退出，请明确重新读取；历史登记不代表当前窗口仍有效，承诺与原始期限保持。`,
    );
  }
  async function correctionLocatedResult(
    result: CorrectionLocated,
    command: RecordAcceptanceCorrection,
  ) {
    if (!correctionRecoveryStore.matches(command)) return;
    try {
      correctionRecoveryStore.forget(command);
    } catch (e) {
      resetContext();
      setError(
        e instanceof Error ? e.message : "已定位结果，但本页原命令尚未清除。",
      );
      return;
    }
    await act(
      async () => {},
      result.status === "history_deleted"
        ? "本人报告已删除，仅保留定位；旧解释不会复活。请明确重新读取。"
        : "已定位本人更正报告。旧解释已退出，请明确重新读取后续接；这不表示新条款获同意或现实承诺已解除。",
    );
  }
  async function prepare(budget = readBudget, requirements = requiredFuture) {
    setReadBudget(budget);
    const request = ++generation.current;
    loading.current = true;
    setBusy(true);
    resetContext();
    setReview(null);
    setCompletion(null);
    setNotice("");
    setError("");
    try {
      if (!(await verifyChoice(request))) {
        if (alive.current && request === generation.current)
          setNotice("指定原文已更正或无法核验，请检查原文要求后再读取。");
        return;
      }
      if (!alive.current || request !== generation.current) return;
      if (chosen.current) {
        if (!waitReference.current) {
          const created = await api<{ reference: InputWaitReference }>(
            "/v2/workspace/text-waits",
            "POST",
            {
              writeEpoch: route.writeEpoch,
              input: { scope, inputs: [chosen.current.source] },
            },
          );
          if (!alive.current || request !== generation.current) return;
          waitReference.current = created.reference;
        }
        const waiting = await api<InputWaitResult>(
          "/v2/workspace/input-waits/inspect",
          "POST",
          {
            writeEpoch: route.writeEpoch,
            input: waitReference.current,
          },
        );
        if (!alive.current || request !== generation.current) return;
        setInputWait(waiting);
      }
      const result = await api<ContextPreparationResult>(
        "/v2/context/prepare",
        "POST",
        {
          ...(requirements.length ? { requiredFuture: requirements } : {}),
          scope,
          task,
          budget,
          ...(chosen.current ? { requiredInputs: waitReference.current } : {}),
        },
      );
      if (!alive.current || request !== generation.current) return;
      if (result.status === "prepared") {
        published.current = result.context;
        setContext(result.context);
      } else {
        if ("inputWait" in result) {
          setInputWait(result.inputWait);
          if (
            result.inputWait.status === "superseded" ||
            result.inputWait.status === "blocked"
          )
            await verifyChoice(request);
          if (!alive.current || request !== generation.current) return;
        }
        setNotice("当前指定输入还不可用，请检查下方原文要求。");
      }
    } catch (error) {
      if (alive.current && request === generation.current) {
        clear();
        setError((error as Error).message);
        void onRouteChange();
      }
    } finally {
      if (alive.current) {
        setBusy(false);
        loading.current = false;
      }
    }
  }
  const audioChanged = useCallback(() => {
    clear();
    void refresh();
  }, [clear, refresh]);
  const envelope = (input: unknown) => ({
    writeEpoch: route.writeEpoch,
    input,
  });
  const contextRef = () =>
    context
      ? { contextId: context.contextId, freshnessToken: context.freshnessToken }
      : null;
  async function openFutureReview(item: MemoryRecord) {
    const publication = published.current;
    if (
      !publication ||
      !publication.selectedRefs.some(
        (r) => r.objectId === item.id && r.revision === item.revision,
      )
    ) {
      setNotice("先读取当前约束，再核对这项。");
      return;
    }
    const request = ++generation.current;
    loading.current = true;
    setBusy(true);
    setError("");
    setFutureReview(null);
    try {
      const preview = await api<FutureCandidateReview>(
        "/v2/workspace/future-review/inspect",
        "POST",
        {
          writeEpoch: route.writeEpoch,
          input: {
            scope,
            target: { objectId: item.id, revision: item.revision },
          },
        },
      );
      if (!alive.current || request !== generation.current) return;
      setDateTarget(null);
      setIdentityTarget(null);
      setMentionTarget(null);
      setGroupTarget(null);
      setResponsibilityTarget(null);
      setRequirementTarget(null);
      setRequirementsTarget(null);
      setHandoverTarget(null);
      setEvidenceTarget(null);
      setAcceptanceTarget(null);
      setStandardTarget(null);
      setSupportTarget(null);
      setAmendedSupportTarget(null);
      setMaterialTarget(null);
      setCorrectionTarget(null);
      setFieldTarget(null);
      setCompletion(null);
      setFutureReview(preview);
    } catch (error) {
      if (alive.current && request === generation.current) {
        resetContext();
        setError((error as Error).message);
        void onRouteChange();
      }
    } finally {
      if (alive.current) setBusy(false);
      if (request === generation.current) loading.current = false;
    }
  }
  function chooseText(capture: CaptureRecord) {
    invalidate();
    resetContext();
    latestCapture.current = capture;
    updateChoice({
      source: { captureId: capture.id, revision: capture.revision },
      currentRevision: capture.revision,
      verified: true,
      preview: capture.data.text.slice(0, 100),
    });
    waitReference.current = null;
    setInputWait(null);
    setView("context");
    setError("");
    setNotice("");
  }
  function removeChoice() {
    invalidate();
    updateChoice(null);
    latestCapture.current = null;
    waitReference.current = null;
    setInputWait(null);
    resetContext();
  }
  async function copyTask() {
    const request = ++generation.current;
    loading.current = true;
    setBusy(true);
    setError("");
    try {
      if (!(await verifyChoice(request)) || !waitReference.current)
        throw Error("请先核验当前原文并建立等待。");
      if (!alive.current || request !== generation.current) return;
      const waiting = await api<InputWaitResult>(
        "/v2/workspace/input-waits/inspect",
        "POST",
        {
          writeEpoch: route.writeEpoch,
          input: waitReference.current,
        },
      );
      if (!alive.current || request !== generation.current) return;
      setInputWait(waiting);
      if (waiting.status !== "ready") resetContext();
      if (waiting.status === "superseded" || waiting.status === "blocked")
        await verifyChoice(request);
      if (!alive.current || request !== generation.current) return;
      if (waiting.status !== "processing" && waiting.status !== "ready")
        throw Error("请先处理原文要求，再复制任务。");
      await navigator.clipboard.writeText(
        `请使用已获授权的 Personal Context 新版连接执行以下任务。先调用 prepare_task_context，未就绪时等待并检查同一输入；使用前 validate_task_context，变更后 continue_task_context。不要绕过输入要求。\n${JSON.stringify({ scope, task, budget: readBudget, ...(requiredFuture.length ? { requiredFuture } : {}), requiredInputs: waitReference.current }, null, 2)}`,
      );
      if (alive.current && request === generation.current)
        setNotice("任务及原文要求已复制，可粘贴给已获授权的 Agent。");
    } catch (error) {
      if (alive.current && request === generation.current)
        setError((error as Error).message);
    } finally {
      if (alive.current) setBusy(false);
      if (request === generation.current) loading.current = false;
    }
  }
  function changeScope() {
    setReadBudget(8000);
    setRequiredFuture([]);
    setRequirementTarget(null);
    ++generation.current;
    removeChoice();
    clear();
    setDraft("");
    setNotice("");
    setError("");
    setAudioTarget(null);
    setScope(scopeDraft.trim());
  }
  const currentItems =
    snapshot?.memories.records.filter(
      (m) => m.dependenciesValid && !m.superseded,
    ) ?? [];
  const mentionEditor = mentionTarget &&
    context &&
    (mentionTarget.action === "bind"
      ? snapshot?.captures.records.some(
          (c) =>
            c.id === mentionTarget.capture.id &&
            c.revision === mentionTarget.capture.revision,
        )
      : currentItems.some(
          (m) =>
            m.id === mentionTarget.binding.id &&
            m.revision === mentionTarget.binding.revision,
        )) && (
      <NativeMentions
        key={`${mentionTarget.action}:${mentionTarget.action === "bind" ? mentionTarget.capture.id + ":" + mentionTarget.capture.revision : mentionTarget.binding.id + ":" + mentionTarget.binding.revision}:${context.contextId}:${scope}:${route.writeEpoch}:${snapshot?.captures.records[0]?.id ?? ""}:${snapshot?.memories.records[0]?.id ?? ""}`}
        target={mentionTarget}
        candidates={currentItems}
        context={context}
        scope={scope}
        writeEpoch={route.writeEpoch}
        busy={busy}
        onCancel={() => setMentionTarget(null)}
        onInvalid={invalidIdentity}
        onSubmit={async (input) => {
          await act(
            () => api("/v2/workspace/mentions", "POST", input),
            input.action === "revoke"
              ? "这处指代已撤销，旧读取已退出；请重新读取。"
              : input.action === "correct"
                ? "这处指代已更正，旧判断已退出；请重新读取。"
                : "这一处的指代已保存；请重新读取当前约束。",
          );
        }}
      />
    );
  return (
    <div className="native-shell">
      <aside className="native-rail">
        <Link className="native-brand" href="/">
          <Orbit size={28} />
          <span>
            Personal
            <br />
            Context
          </span>
        </Link>
        <nav aria-label="工作台">
          {[
            ["context", "当前事项", Layers3],
            ["sources", "讨论原文", FileText],
            ["audio", "讨论录音", FileAudio],
            ["connections", "Agent 连接", Plug],
            ["backups", "备份与恢复", FileArchive],
          ].map(([id, label, Icon]) => {
            const Glyph = Icon as typeof Orbit;
            return (
              <button
                key={id as string}
                className={view === id ? "active" : ""}
                onClick={() => {
                  setMentionTarget(null);
                  setGroupTarget(null);
                  setResponsibilityTarget(null);
                  setRequirementTarget(null);
                  setRequirementsTarget(null);
                  setHandoverTarget(null);
                  setEvidenceTarget(null);
                  setAcceptanceTarget(null);
                  setStandardTarget(null);
                  setSupportTarget(null);
                  setAmendedSupportTarget(null);
                  setMaterialTarget(null);
                  setCorrectionTarget(null);
                  setFieldTarget(null);
                  setView(id as typeof view);
                }}
              >
                <Glyph size={19} />
                {label as string}
              </button>
            );
          })}
        </nav>
        <div className="native-account">
          <strong>{user.name || "我的工作台"}</strong>
          <span>{user.email}</span>
          <button
            onClick={() =>
              void act(async () => {
                await api("/auth/logout", "POST");
                await onRouteChange();
              }, "已退出登录。")
            }
          >
            {" "}
            <LogOut size={16} />
            退出登录
          </button>
        </div>
      </aside>
      <main className="native-main">
        <header className="native-heading">
          <div>
            <span className="native-eyebrow">你的持续上下文</span>
            <h1>
              {view === "context"
                ? "从最新约束继续"
                : view === "sources"
                  ? "让原文保持准确"
                  : view === "audio"
                    ? "从原音核对讨论"
                    : view === "connections"
                      ? "谁能读取你的上下文"
                      : "把完整资料带走"}
            </h1>
          </div>
          <button
            className="secondary native-icon-button"
            disabled={busy}
            onClick={() => void refresh()}
          >
            <RefreshCw size={16} />
            刷新
          </button>
        </header>
        {view !== "backups" && (
          <>
            <form
              className="native-scope"
              onSubmit={(e) => {
                e.preventDefault();
                changeScope();
              }}
            >
              <label htmlFor="native-scope-input">当前范围</label>
              <input
                id="native-scope-input"
                list="native-scopes"
                value={scopeDraft}
                onChange={(e) => setScopeDraft(e.target.value)}
                maxLength={160}
                required
                disabled={busy}
              />
              <datalist id="native-scopes">
                {[...new Set(["work", "personal", ...scopes.scopes])].map(
                  (s) => (
                    <option key={s} value={s}>
                      {scopeLabel(s)}
                    </option>
                  ),
                )}
              </datalist>
              <button className="secondary" disabled={busy}>
                切换范围
              </button>
              <span>{scopeLabel(scope)}</span>
            </form>
          </>
        )}
        {!scopes.complete && (
          <p className="muted">
            范围列表只显示前 100 个；可以输入准确的项目范围。
          </p>
        )}
        {error && (
          <div className="native-notice error" role="alert">
            {error}
            <button disabled={busy} onClick={() => void refresh()}>
              重新读取
            </button>
          </div>
        )}
        {!correctionRecoveryStore.ready && (
          <div className="native-notice" role="status">
            <p>
              {correctionRecoveryStore.error ||
                "正在检查本页更正待核对命令，暂不开放新更正保存。"}
            </p>
            {correctionRecoveryStore.error && (
              <button
                className="secondary"
                onClick={correctionRecoveryStore.reload}
              >
                重新检查更正记录
              </button>
            )}
          </div>
        )}
        {correctionRecovery && (
          <NativeCorrectionHistory
            key={correctionRecovery.idempotencyKey}
            command={correctionRecovery}
            onLocated={correctionLocatedResult}
          />
        )}
        {!consumptionRecoveryStore.ready && (
          <section className="native-review">
            <p>
              {consumptionRecoveryStore.error ||
                "正在检查本页修订应用定位，新应用暂不可用。"}
            </p>
            {consumptionRecoveryStore.error && (
              <button
                className="secondary"
                onClick={consumptionRecoveryStore.reload}
              >
                重新检查本页应用定位
              </button>
            )}
          </section>
        )}
        {consumptionRecovery && (
          <NativeAmendmentConsumptionHistory
            key={JSON.stringify(consumptionRecovery)}
            binding={amendedBinding}
            command={consumptionRecovery}
            onLocated={consumptionLocated}
          />
        )}
        {!materialRecoveryStore.ready && (
          <div className="native-notice" role="status">
            <p>
              {materialRecoveryStore.error ||
                "正在检查本页材料保存的待核对定位。"}
            </p>
            {materialRecoveryStore.error && (
              <button
                className="secondary"
                onClick={materialRecoveryStore.reload}
              >
                重新检查材料保存定位
              </button>
            )}
          </div>
        )}
        {materialRecovery && (
          <NativeAmendmentStoreHistory
            key={JSON.stringify(materialRecovery)}
            binding={amendedBinding}
            locator={materialRecovery}
            onLocated={materialLocated}
          />
        )}
        {!amendedRecoveryStore.ready && (
          <div className="native-notice" role="status">
            <p>
              {amendedRecoveryStore.error ||
                "正在检查本页修订事项的待核对记录。"}
            </p>
            {amendedRecoveryStore.error && (
              <button
                className="secondary"
                onClick={amendedRecoveryStore.reload}
              >
                重新检查修订事项记录
              </button>
            )}
          </div>
        )}
        {amendedRecovery && (
          <NativeAmendedSupportHistory
            key={JSON.stringify(amendedRecovery)}
            binding={amendedBinding}
            command={amendedRecovery}
            onLocated={amendedLocated}
          />
        )}
        {!supportRecoveryStore.ready && (
          <div className="native-notice" role="status">
            <p>
              {supportRecoveryStore.error ||
                "正在检查本页待核对记录，新支撑登记暂未开放。"}
            </p>
            {supportRecoveryStore.error && (
              <button
                className="secondary"
                onClick={supportRecoveryStore.reload}
              >
                重新检查本页记录
              </button>
            )}
          </div>
        )}
        {supportRecovery && (
          <NativeSupportRegistrationHistory
            key={supportRecovery.idempotencyKey}
            command={supportRecovery}
            onLocated={supportLocated}
          />
        )}
        {notice && (
          <div className="native-notice" role="status">
            {notice}
          </div>
        )}
        {route.mode !== "active" ? (
          <section className="native-empty">
            <h2>个人数据正在维护</h2>
            <p>维护完成后再继续读取或提交。</p>
            <button className="secondary" onClick={() => void onRouteChange()}>
              检查最新状态
            </button>
          </section>
        ) : (
          <>
            {view === "context" && (
              <>
                <section id="native-current-task" className="native-task">
                  <span className="native-eyebrow">01 / 当前任务</span>
                  {requiredFuture.length > 0 && (
                    <details open>
                      <summary>
                        本任务已选择 {requiredFuture.length}{" "}
                        项条件要求（准确版本保留）
                      </summary>
                      {requiredFuture.map((r) => {
                        const item = snapshot?.memories.records.find(
                          (m) =>
                            m.id === r.target.objectId &&
                            m.revision === r.target.revision,
                        );
                        return (
                          <p key={r.target.objectId}>
                            {item?.payload.kind === "future_item"
                              ? item.payload.subject
                              : "先前选定的事项"}{" "}
                            ·{" "}
                            {r.fields.map((f) => taskFieldLabels[f]).join("、")}{" "}
                            <button
                              type="button"
                              className="secondary"
                              disabled={busy}
                              onClick={() => {
                                setRequiredFuture(
                                  requiredFuture.filter(
                                    (x) =>
                                      x.target.objectId !== r.target.objectId,
                                  ),
                                );
                                resetContext();
                              }}
                            >
                              移除本项要求
                            </button>
                          </p>
                        );
                      })}
                    </details>
                  )}

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void prepare();
                    }}
                  >
                    <label>
                      这次要做什么？
                      <input
                        value={task}
                        onChange={(e) => {
                          setTask(e.target.value);
                          setReadBudget(8000);
                          setRequiredFuture([]);
                          setRequirementTarget(null);
                          resetContext();
                          setReview(null);
                          setCompletion(null);
                        }}
                        maxLength={2000}
                        required
                        disabled={busy}
                      />
                    </label>
                    <button
                      className="primary native-icon-button"
                      disabled={busy || !snapshot}
                    >
                      {choice && inputWait
                        ? "检查并读取当前约束"
                        : "读取当前约束"}
                      <ArrowRight size={16} />
                    </button>
                  </form>
                  {choice && (
                    <div
                      className="native-publication native-text-requirement"
                      aria-live="polite"
                    >
                      <span className="native-eyebrow">
                        本次指定原文 · 版本 {choice.source.revision}
                      </span>
                      {choice.preview && (
                        <p>
                          {choice.preview}
                          {choice.preview.length === 100 ? "…" : ""}
                        </p>
                      )}
                      <p>
                        {!choice.verified
                          ? "原文尚未核验或已不可用；请重新核验、选择其他原文，或明确移除此要求。"
                          : choice.currentRevision !== choice.source.revision
                            ? `原文已更正为版本 ${choice.currentRevision}，本次任务仍要求版本 ${choice.source.revision}。`
                            : waitLabel(
                                inputWait,
                                snapshot?.textProcessingConfigured ?? false,
                              )}
                      </p>
                      <div className="native-actions">
                        {choice.verified &&
                          choice.currentRevision !== choice.source.revision && (
                            <button
                              className="primary"
                              disabled={busy}
                              onClick={() => {
                                if (latestCapture.current)
                                  chooseText(latestCapture.current);
                              }}
                            >
                              使用新版原文
                            </button>
                          )}
                        {inputWait?.status === "expired" &&
                          choice.verified &&
                          choice.currentRevision === choice.source.revision && (
                            <button
                              className="secondary"
                              disabled={busy}
                              onClick={() => {
                                if (latestCapture.current)
                                  chooseText(latestCapture.current);
                              }}
                            >
                              重新等待当前版本
                            </button>
                          )}
                        {!choice.verified && (
                          <button
                            className="secondary"
                            disabled={busy}
                            onClick={() => void refresh()}
                          >
                            重新核验
                          </button>
                        )}
                        {choice.verified &&
                          choice.currentRevision === choice.source.revision &&
                          (inputWait?.status === "ready" ||
                            inputWait?.status === "processing") && (
                            <button
                              className="secondary"
                              disabled={busy}
                              onClick={() => void copyTask()}
                            >
                              复制给 Agent
                            </button>
                          )}
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() => setView("sources")}
                        >
                          选择其他原文
                        </button>
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={removeChoice}
                        >
                          移除此要求
                        </button>
                      </div>
                    </div>
                  )}
                  {context?.taskAssessment && (
                    <NativeTaskAssessment
                      assessment={context.taskAssessment}
                      records={snapshot?.memories.records ?? []}
                    />
                  )}
                  {context && (
                    <div className="native-publication">
                      <div className="native-pills">
                        <span>
                          {context.coverage === "ready"
                            ? "范围材料可用"
                            : "仍有信息缺口"}
                        </span>
                        <span>
                          有效至{" "}
                          {new Date(context.expiresAt).toLocaleTimeString(
                            "zh-CN",
                          )}
                        </span>
                      </div>
                      <p className="muted">
                        这里核对本范围材料；任务是否充分仍需根据下方缺口判断。
                      </p>
                      <p>
                        本次读取覆盖 {context.selectedRefs.length}{" "}
                        条资料与事项。
                      </p>
                      {context.coverage === "insufficient_budget" &&
                        context.budgetRequirement && (
                          <div className="native-budget-help">
                            <p>必要依据较多，当前没有可用正文。</p>
                            {context.budgetRequirement.estimatedMinimum <=
                              40000 && readBudget < 40000 ? (
                              <button
                                className="secondary"
                                disabled={busy}
                                onClick={() => void prepare(40000)}
                              >
                                扩大容量并重读
                              </button>
                            ) : (
                              <p className="muted">
                                请选择更具体的项目范围，再读取当前约束。
                              </p>
                            )}
                          </div>
                        )}
                      <details>
                        <summary>查看 Agent 读取内容</summary>
                        <pre>{context.content}</pre>
                      </details>
                      {context.unknowns.length > 0 && (
                        <ul>
                          {context.unknowns.map((s, i) => (
                            <li key={i}>{s}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </section>
                <section>
                  {snapshot &&
                    (snapshot.state.unknowns.length > 0 ||
                      snapshot.state.omittedCount > 0) && (
                      <details className="native-state">
                        <summary>当前状态仍有待核对的信息</summary>
                        {snapshot.state.unknowns.map((u, i) => (
                          <p key={i}>{u}</p>
                        ))}
                        {snapshot.state.omittedCount > 0 && (
                          <p>
                            状态投影还有 {snapshot.state.omittedCount}{" "}
                            条未展示。
                          </p>
                        )}
                      </details>
                    )}
                  {snapshot?.state.identity && (
                    <NativeIdentitySummary
                      view={snapshot.state.identity}
                      records={currentItems}
                      busy={busy}
                      onGroup={(reference) =>
                        openGroup({ action: "register", reference })
                      }
                    />
                  )}
                  <div className="native-section-title">
                    <h2>当前事项与判断</h2>
                    <span>当前页 · {currentItems.length} 条可用</span>
                  </div>
                  {!snapshot ? (
                    <p className="muted">正在读取…</p>
                  ) : !currentItems.length ? (
                    <div className="native-empty">
                      <h3>还没有可用的事项</h3>
                      <p>
                        可以先保存讨论原文。原文需要理解和证据核对后才能形成事项。
                      </p>
                      <button
                        className="secondary"
                        onClick={() => setView("sources")}
                      >
                        保存讨论原文
                      </button>
                    </div>
                  ) : (
                    <div className="native-records">
                      {currentItems.map((m) => (
                        <article className="native-record" key={m.id}>
                          <span className="native-eyebrow">
                            {kindLabel[m.payload.kind]} · 版本 {m.revision}
                          </span>
                          <h3>{title(m)}</h3>
                          <p>{text(m)}</p>
                          {m.payload.kind === "group_use" &&
                            m.payload.status === "active" && (
                              <button
                                className="secondary"
                                disabled={busy}
                                onClick={() =>
                                  openGroup({
                                    action: "withdraw",
                                    use: {
                                      objectId: m.id,
                                      revision: m.revision,
                                    },
                                  })
                                }
                              >
                                核对这条组使用的撤销
                              </button>
                            )}
                          {m.payload.kind === "entity" && (
                            <button
                              className="secondary"
                              disabled={busy}
                              onClick={() => openIdentity(m)}
                            >
                              核对身份
                            </button>
                          )}
                          {m.payload.kind === "mention_binding" &&
                            m.payload.status === "active" && (
                              <div className="native-actions">
                                <button
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() =>
                                    openMention({
                                      action: "correct",
                                      binding: m,
                                    })
                                  }
                                >
                                  更正这处指代
                                </button>
                                <button
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() =>
                                    openMention({
                                      action: "revoke",
                                      binding: m,
                                    })
                                  }
                                >
                                  撤销这处指代
                                </button>
                              </div>
                            )}
                          {m.payload.kind === "mention_binding" && (
                            <p className="muted">
                              {m.payload.status === "revoked"
                                ? "已撤销，不能继续用作指代"
                                : "本人登记，仅对选中的这处原文有效"}
                              {" · "}原文版本 {m.payload.mention.revision}：
                              {m.payload.mention.quote}
                              {" · "}不确认责任或身份组。
                            </p>
                          )}
                          {m.payload.kind === "identity_decision" && (
                            <p className="muted">
                              关系：
                              {m.payload.relation === "same_as"
                                ? "本人认为相同"
                                : "本人认为不同"}{" "}
                              ·{" "}
                              {m.payload.status === "revoked"
                                ? "已撤销"
                                : "需按当前身份关系判断可用性"}
                            </p>
                          )}
                          {m.payload.kind === "identity_decision" &&
                            m.payload.status === "active" && (
                              <button
                                className="secondary"
                                disabled={busy}
                                onClick={() => openIdentity(m)}
                              >
                                撤销这项身份决定
                              </button>
                            )}
                          {m.payload.kind === "event" && (
                            <p className="muted">
                              历史表达，不能代替当前事项。
                            </p>
                          )}
                          {m.payload.kind === "future_item" &&
                            m.payload.status === "released" &&
                            m.payload.release && (
                              <div className="native-acceptance-history">
                                <p>
                                  <strong>
                                    原责任已解除 · 不是事项完成或取消
                                  </strong>
                                </p>
                                <p>
                                  {m.dependenciesValid
                                    ? "当前来源支撑有效；未独立核实外部业务事实。"
                                    : "解除沿革已登记，当前来源支撑存在缺口；不重新开放旧义务。"}
                                </p>
                                <p>
                                  原事项版本{" "}
                                  {m.payload.release.original.revision} ·
                                  有效时间 {m.payload.release.effectiveAt}
                                </p>
                                <p>
                                  条件满足时间 {m.payload.release.satisfiedAt} ·
                                  解除声明 {m.payload.release.evidence.objectId}{" "}
                                  · 版本 {m.payload.release.evidence.revision}
                                </p>
                                <p>另一主体的独立义务不因此取消或续期。</p>
                              </div>
                            )}
                          {m.payload.kind === "future_item" &&
                            m.payload.acceptance && (
                              <div className="native-acceptance-history">
                                <p>
                                  <strong>
                                    独立承接沿革 · 登记时原义务保留
                                  </strong>
                                </p>
                                <p>
                                  {m.dependenciesValid
                                    ? "接受登记时保留原义务，当前原义务请看最新事项及解除沿革；未独立核实外部业务事实。"
                                    : "历史接手曾登记，当前来源或对象支撑已退出；不表示现实承诺取消。"}
                                </p>
                                <details>
                                  <summary>准确原义务与依据版本</summary>
                                  <p>
                                    原事项{" "}
                                    {m.payload.acceptance.original.objectId} ·
                                    版本{" "}
                                    {m.payload.acceptance.original.revision}
                                  </p>
                                  <p>
                                    来源声明{" "}
                                    {m.payload.acceptance.evidence.objectId} ·
                                    版本{" "}
                                    {m.payload.acceptance.evidence.revision}
                                  </p>
                                </details>
                              </div>
                            )}
                          {m.payload.kind === "future_item" && (
                            <div className="native-terms">
                              <span>
                                {m.payload.status === "done"
                                  ? "本人报告完成"
                                  : m.payload.status === "cancelled"
                                    ? "已取消"
                                    : m.payload.status === "released"
                                      ? "原责任已解除（非完成）"
                                      : "待完成"}
                              </span>
                              <span>
                                日期：
                                {m.payload.terms?.time?.localDate || "待核对"}
                              </span>
                              <span>
                                责任：
                                {m.payload.terms?.responsible.attribution ===
                                "self"
                                  ? "本人"
                                  : m.payload.terms?.responsible.basis?.group
                                    ? "完整组，成员归属待核对"
                                    : m.payload.terms?.responsible
                                          .attribution === "unresolved"
                                      ? "来源人物候选，仍待核对"
                                      : m.payload.terms?.responsible.entity
                                        ? "来源中的指定人物"
                                        : "待核对"}
                              </span>
                              <p>
                                完成标准：
                                {m.payload.terms?.completionCriterion ||
                                  "待明确"}
                              </p>
                              {m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms &&
                                m.payload.terms.occurrenceStatus !==
                                  "unresolved" && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => {
                                      if (
                                        !context?.selectedRefs.some(
                                          (ref) =>
                                            ref.objectId === m.id &&
                                            ref.revision === m.revision,
                                        )
                                      ) {
                                        setNotice(
                                          "先读取当前约束，再更正或调整日期。",
                                        );
                                        return;
                                      }
                                      setFutureReview(null);
                                      setIdentityTarget(null);
                                      setMentionTarget(null);
                                      setGroupTarget(null);
                                      setResponsibilityTarget(null);
                                      setRequirementTarget(null);
                                      setRequirementsTarget(null);
                                      setHandoverTarget(null);
                                      setEvidenceTarget(null);
                                      setAcceptanceTarget(null);
                                      setStandardTarget(null);
                                      setSupportTarget(null);
                                      setAmendedSupportTarget(null);
                                      setMaterialTarget(null);
                                      setCorrectionTarget(null);
                                      setFieldTarget(null);
                                      setCompletion(null);
                                      setDateTarget(m);
                                    }}
                                  >
                                    更正 / 调整日期
                                  </button>
                                )}
                              {m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => {
                                      resetContext();
                                      setRequirementTarget(m);
                                    }}
                                  >
                                    核验本任务条件
                                  </button>
                                )}
                              {m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => openResponsibility(m)}
                                  >
                                    核对责任
                                  </button>
                                )}
                              {m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms?.occurrenceStatus ===
                                  "unresolved" &&
                                !m.payload.terms.responsible.basis &&
                                m.payload.terms.responsible.attribution ===
                                  "unresolved" &&
                                m.payload.terms.changeAuthority ===
                                  "unresolved" && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => void openFutureReview(m)}
                                  >
                                    核对这项
                                  </button>
                                )}
                              {m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms &&
                                (m.payload.terms.responsible.basis ||
                                  m.payload.terms.occurrenceStatus !==
                                    "unresolved" ||
                                  m.payload.terms.responsible.attribution !==
                                    "unresolved" ||
                                  m.payload.terms.changeAuthority !==
                                    "unresolved") && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => openFields(m)}
                                  >
                                    核对本轮与标准
                                  </button>
                                )}
                              {m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms &&
                                m.payload.terms.responsible.attribution !==
                                  "self" &&
                                (m.payload.terms.responsible.basis ||
                                  m.payload.terms.requirementsBasis ||
                                  m.payload.terms.occurrenceStatus !==
                                    "unresolved" ||
                                  m.payload.terms.responsible.attribution !==
                                    "unresolved" ||
                                  m.payload.terms.changeAuthority !==
                                    "unresolved") && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => openRequirements(m)}
                                  >
                                    声明外部要求
                                  </button>
                                )}
                              {m.payload.terms &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms.occurrenceStatus !==
                                  "unresolved" && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => openHandover(m)}
                                  >
                                    报告现实接手
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => openEvidence(m)}
                                  >
                                    核对接手凭据
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                !m.payload.acceptance && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => openAcceptance(m)}
                                  >
                                    登记来源接手
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance && (
                                  <button
                                    className="secondary"
                                    disabled={busy}
                                    onClick={() => {
                                      openAcceptance(m);
                                      if (
                                        context?.scope === scope &&
                                        context.selectedRefs.some(
                                          (r) =>
                                            r.objectId === m.id &&
                                            r.revision === m.revision,
                                        )
                                      ) {
                                        setAcceptanceTarget(null);
                                        setStandardTarget(m);
                                      }
                                    }}
                                  >
                                    核对标准与原责任解除
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance && (
                                  <button
                                    className="secondary"
                                    disabled={
                                      busy ||
                                      !!correctionRecovery ||
                                      !correctionRecoveryStore.ready
                                    }
                                    onClick={() => {
                                      openAcceptance(m);
                                      if (
                                        context?.scope === scope &&
                                        context.selectedRefs.some(
                                          (r) =>
                                            r.objectId === m.id &&
                                            r.revision === m.revision,
                                        )
                                      ) {
                                        setAcceptanceTarget(null);
                                        setCorrectionTarget(m);
                                      }
                                    }}
                                  >
                                    纠正承接记录的理解
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance && (
                                  <button
                                    className="secondary"
                                    disabled={
                                      busy ||
                                      !!materialRecovery ||
                                      !!consumptionRecovery ||
                                      !materialRecoveryStore.ready ||
                                      !consumptionRecoveryStore.ready
                                    }
                                    onClick={() => {
                                      openAcceptance(m);
                                      if (
                                        context?.scope === scope &&
                                        context.selectedRefs.some(
                                          (r) =>
                                            r.objectId === m.id &&
                                            r.revision === m.revision,
                                        )
                                      ) {
                                        setAcceptanceTarget(null);
                                        setMaterialTarget(m);
                                      }
                                    }}
                                  >
                                    用签名材料修订已有承接
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance && (
                                  <button
                                    className="secondary"
                                    disabled={
                                      busy ||
                                      !!supportRecovery ||
                                      !supportRecoveryStore.ready
                                    }
                                    onClick={() => {
                                      openAcceptance(m);
                                      if (
                                        context?.scope === scope &&
                                        context.selectedRefs.some(
                                          (r) =>
                                            r.objectId === m.id &&
                                            r.revision === m.revision,
                                        )
                                      ) {
                                        setAcceptanceTarget(null);
                                        setSupportTarget(m);
                                      }
                                    }}
                                  >
                                    重新核对已有承接
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis &&
                                m.payload.status === "open" &&
                                !m.payload.acceptance && (
                                  <button
                                    className="secondary"
                                    disabled={
                                      busy ||
                                      !!amendedRecovery ||
                                      !amendedRecoveryStore.ready
                                    }
                                    onClick={() => {
                                      openAcceptance(m);
                                      if (
                                        context?.scope === scope &&
                                        context.selectedRefs.some(
                                          (r) =>
                                            r.objectId === m.id &&
                                            r.revision === m.revision,
                                        )
                                      ) {
                                        setAcceptanceTarget(null);
                                        setSupportTarget(null);
                                        setAmendedSupportTarget(m);
                                      }
                                    }}
                                  >
                                    核对修订后事项的当前依据
                                  </button>
                                )}
                              {m.payload.terms?.handoverBasis && (
                                <div className="muted">
                                  <p>
                                    {m.payload.status === "released"
                                      ? "以下本人报告仅保留为历史沿革；当前原义务请看上方解除记录与支撑状态。"
                                      : "本人报告拟接手与解除条件，尚未独立核实；原责任保留。"}
                                  </p>
                                  <p>
                                    拟接手来源人物：
                                    {(() => {
                                      const ref =
                                        m.payload.kind === "future_item"
                                          ? m.payload.terms?.handoverBasis
                                              ?.member
                                          : undefined;
                                      const person = ref
                                        ? snapshot?.memories.records.find(
                                            (r) =>
                                              r.id === ref.objectId &&
                                              r.revision === ref.revision,
                                          )
                                        : undefined;
                                      return person?.payload.kind === "entity"
                                        ? person.payload.label
                                        : "对应人物来源待读取";
                                    })()}
                                  </p>
                                  <p>
                                    报告有效时间：
                                    {m.payload.terms.handoverBasis.effectiveAt}
                                  </p>
                                  <p>
                                    接手：
                                    {m.payload.terms.handoverBasis
                                      .acceptance === "reported_accepted"
                                      ? "本人报告已接手，尚未核实"
                                      : "仍未决"}
                                    ；原责任解除：
                                    {m.payload.terms.handoverBasis
                                      .originalRelease === "reported_released"
                                      ? "本人报告已解除，尚未核实"
                                      : "仍未决"}
                                  </p>
                                  {m.payload.terms.handoverBasis
                                    .releaseCondition && (
                                    <p>
                                      解除条件：
                                      {
                                        m.payload.terms.handoverBasis
                                          .releaseCondition
                                      }
                                    </p>
                                  )}
                                </div>
                              )}
                              {m.payload.terms?.requirementsBasis && (
                                <p className="muted">
                                  本人声明证据要求；接手、同意、回执和原责任解除仍待核实。
                                </p>
                              )}
                              {m.payload.status === "open" &&
                                !m.payload.acceptance &&
                                m.payload.terms?.completionEvidence ===
                                  "user_report" &&
                                m.payload.terms.responsible.attribution ===
                                  "self" && (
                                  <button
                                    className="secondary"
                                    disabled={
                                      busy ||
                                      !context ||
                                      !context.selectedRefs.some(
                                        (r) =>
                                          r.objectId === m.id &&
                                          r.revision === m.revision,
                                      )
                                    }
                                    onClick={() => {
                                      setDateTarget(null);
                                      setFutureReview(null);
                                      setGroupTarget(null);
                                      setResponsibilityTarget(null);
                                      setRequirementTarget(null);
                                      setRequirementsTarget(null);
                                      setHandoverTarget(null);
                                      setEvidenceTarget(null);
                                      setAcceptanceTarget(null);
                                      setStandardTarget(null);
                                      setSupportTarget(null);
                                      setAmendedSupportTarget(null);
                                      setMaterialTarget(null);
                                      setCorrectionTarget(null);
                                      setFieldTarget(null);
                                      setCompletion(m);
                                      setStatement("");
                                      setFulfilled(false);
                                    }}
                                  >
                                    报告整项完成
                                  </button>
                                )}
                            </div>
                          )}
                          <details>
                            <summary>查看依据</summary>
                            {m.sourceRefs.map((r, i) => (
                              <p key={i}>
                                {r.quote}{" "}
                                <small>（来源版本 {r.revision}）</small>
                              </p>
                            ))}
                            <small>
                              {m.sourceRefs.length
                                ? ""
                                : "该记录没有直接原文引用。"}
                            </small>
                          </details>
                        </article>
                      ))}
                    </div>
                  )}
                  {snapshot?.memories.nextAfter && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        void refresh(undefined, snapshot.memories.nextAfter!)
                      }
                    >
                      下一页事项
                    </button>
                  )}
                  {snapshot &&
                    snapshot.memories.records.length > currentItems.length && (
                      <p className="muted">
                        本页{" "}
                        {snapshot.memories.records.length - currentItems.length}{" "}
                        条旧依据已退出当前判断。
                      </p>
                    )}
                  {mentionTarget?.action !== "bind" && mentionEditor}
                  {requirementTarget && (
                    <NativeTaskRequirements
                      key={`${requirementTarget.id}:${requirementTarget.revision}:${scope}`}
                      target={requirementTarget}
                      busy={busy}
                      onCancel={() => setRequirementTarget(null)}
                      onApply={(requirement) => {
                        const rest = requiredFuture.filter(
                          (r) =>
                            r.target.objectId !== requirement.target.objectId,
                        );
                        if (rest.length >= 16) {
                          setError("本次最多选择16项，请先移除其他任务条件。");
                          return;
                        }
                        const next = [...rest, requirement];
                        setRequiredFuture(next);
                        document
                          .getElementById("native-current-task")
                          ?.scrollIntoView({
                            behavior: "smooth",
                            block: "start",
                          });
                        void prepare(readBudget, next);
                      }}
                    />
                  )}
                  {correctionTarget && context && (
                    <NativeAcceptanceCorrection
                      key={`${correctionTarget.id}:${correctionTarget.revision}:${context.contextId}:${context.freshnessToken}:${scope}:${route.writeEpoch}`}
                      target={correctionTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={
                        busy ||
                        !!correctionRecovery ||
                        !correctionRecoveryStore.ready
                      }
                      onCancel={() => setCorrectionTarget(null)}
                      onPending={correctionRecoveryStore.remember}
                      onLocated={correctionLocatedResult}
                      onRejected={(command, message) => {
                        if (!correctionRecoveryStore.matches(command)) return;
                        try {
                          correctionRecoveryStore.forget(command);
                        } catch (e) {
                          resetContext();
                          setError(
                            e instanceof Error
                              ? e.message
                              : "保存被拒绝，但本页原命令尚未清除。",
                          );
                          return;
                        }
                        resetContext();
                        setNotice("");
                        setError(message);
                      }}
                    />
                  )}
                  {amendedSupportTarget?.payload.kind === "future_item" &&
                    amendedSupportTarget.payload.terms?.handoverBasis &&
                    context &&
                    route.mode === "active" && (
                      <NativeAmendedAcceptanceSupport
                        key={`${user.id}:${route.datasetId}:${route.writeEpoch}:${route.mode}:${context.contextId}:${context.freshnessToken}:${scope}:${amendedSupportTarget.id}:${amendedSupportTarget.revision}:${context.expiresAt}:${JSON.stringify(amendedSupportTarget.payload.terms.handoverBasis.member)}`}
                        binding={amendedBinding}
                        input={{
                          scope,
                          writeEpoch: route.writeEpoch,
                          target: {
                            objectId: amendedSupportTarget.id,
                            revision: amendedSupportTarget.revision,
                          },
                          member:
                            amendedSupportTarget.payload.terms.handoverBasis
                              .member,
                          context: {
                            contextId: context.contextId,
                            freshnessToken: context.freshnessToken,
                          },
                        }}
                        contextExpiresAt={context.expiresAt}
                        busy={
                          busy ||
                          !!amendedRecovery ||
                          !amendedRecoveryStore.ready
                        }
                        onCancel={() => setAmendedSupportTarget(null)}
                        onPending={amendedRecoveryStore.remember}
                        onLocated={amendedLocated}
                        onRejected={(command, message) => {
                          if (!amendedRecoveryStore.matches(command)) return;
                          try {
                            amendedRecoveryStore.forget(command);
                          } catch (e) {
                            resetContext();
                            setError(
                              e instanceof Error
                                ? e.message
                                : "拒绝已确认，但本页定位尚未清除。",
                            );
                            return;
                          }
                          resetContext();
                          setNotice("");
                          setError(message);
                        }}
                      />
                    )}
                  {materialTarget && context && route.mode === "active" && (
                    <NativeAcceptanceAmendment
                      key={`${user.id}:${route.datasetId}:${route.writeEpoch}:${scope}:${context.contextId}:${context.freshnessToken}:${context.expiresAt}:${materialTarget.id}:${materialTarget.revision}:${JSON.stringify(materialTarget.payload.kind === "future_item" ? materialTarget.payload.terms?.handoverBasis?.member : null)}`}
                      target={materialTarget}
                      context={context}
                      scope={scope}
                      binding={amendedBinding}
                      busy={
                        busy ||
                        !!materialRecovery ||
                        !!consumptionRecovery ||
                        !materialRecoveryStore.ready ||
                        !consumptionRecoveryStore.ready
                      }
                      onCancel={() => setMaterialTarget(null)}
                      onStorePending={materialRecoveryStore.remember}
                      onStoreRejected={(locator, message) => {
                        if (!materialRecoveryStore.matches(locator)) return;
                        try {
                          materialRecoveryStore.forget(locator);
                        } catch {
                          resetContext();
                          setError(
                            "拒绝已确认，但保存定位尚未清除，新保存已暂停。",
                          );
                          return;
                        }
                        resetContext();
                        setError(message);
                      }}
                      onConsumptionRejected={(command, message) => {
                        if (!consumptionRecoveryStore.matches(command)) return;
                        try {
                          consumptionRecoveryStore.forget(command);
                        } catch {
                          resetContext();
                          setError(
                            "拒绝已确认，但应用定位尚未清除，新应用已暂停。",
                          );
                          return;
                        }
                        resetContext();
                        setError(message);
                      }}
                      onStoreSent={() => {
                        resetContext();
                        setNotice(
                          "已发送材料保存，结果定位已保留。请主动核对保存历史，再读取最新事项与已存原文；保存不表示修订已应用。",
                        );
                      }}
                      onConsumptionPending={consumptionRecoveryStore.remember}
                      onConsumptionLocated={consumptionLocated}
                      onUncertain={() => {
                        resetContext();
                        setNotice(
                          "暂不能确认这次修订应用的结果，原命令已保留。请只查询应用历史，不会自动重发或换新命令。",
                        );
                      }}
                    />
                  )}
                  {supportTarget && context && (
                    <NativeAcceptanceSupport
                      key={`${supportTarget.id}:${supportTarget.revision}:${context.contextId}:${context.freshnessToken}:${scope}:${route.writeEpoch}`}
                      target={supportTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={
                        busy || !!supportRecovery || !supportRecoveryStore.ready
                      }
                      onCancel={() => setSupportTarget(null)}
                      onPending={(command) => {
                        supportRecoveryStore.remember(command);
                      }}
                      onLocated={supportLocated}
                      onRejected={(command, message) => {
                        if (!supportRecoveryStore.matches(command)) return;
                        try {
                          supportRecoveryStore.forget(command);
                        } catch (e) {
                          resetContext();
                          setError(
                            e instanceof Error
                              ? e.message
                              : "本次已拒绝，但本页定位尚未清除。",
                          );
                          return;
                        }
                        resetContext();
                        setNotice("");
                        setError(message);
                      }}
                    />
                  )}
                  {standardTarget && context && (
                    <NativeStandardEffect
                      key={`${standardTarget.id}:${standardTarget.revision}:${context.contextId}:${context.freshnessToken}:${scope}:${route.writeEpoch}`}
                      target={standardTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setStandardTarget(null)}
                      onSubmit={async (
                        sourceId,
                        input,
                        effect,
                        standardSourceId,
                      ) => {
                        await act(
                          async () => {
                            const response = await api<{
                              status: string;
                              reason?: string;
                            }>(
                              `/v2/workspace/business-sources/${sourceId}/${effect === "release_original_obligation" ? "consume-release" : "consume-standard-declaration"}`,
                              "POST",
                              { input, effect, standardSourceId },
                            );
                            if (
                              !["committed", "already_committed"].includes(
                                response.status,
                              )
                            )
                              throw Error(
                                "当前条件未成立，请重新读取并核对历史。没有凭预览改变原义务。",
                              );
                          },
                          effect === "release_original_obligation"
                            ? "已登记原责任解除，旧读取已退出。不是完成或取消；另一主体独立义务保留，请重新读取最新沿革与支撑状态。"
                            : "已登记标准来源声明，原义务保留。旧读取已退出，请重新读取；声明不表示条件满足或责任解除。",
                        );
                      }}
                    />
                  )}
                  {acceptanceTarget && context && (
                    <NativeHandoverAcceptance
                      key={`${acceptanceTarget.id}:${acceptanceTarget.revision}:${context.contextId}:${scope}:${route.writeEpoch}`}
                      target={acceptanceTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setAcceptanceTarget(null)}
                      onSubmit={async (sourceId, input, idempotencyKey) => {
                        await act(async () => {
                          const r = await api<{
                            status: string;
                            reason?: string;
                          }>(
                            `/v2/workspace/business-sources/${sourceId}/consume-acceptance`,
                            "POST",
                            {
                              input,
                              effect: "accept_new_obligation",
                              idempotencyKey,
                            },
                          );
                          if (
                            !["committed", "already_committed"].includes(
                              r.status,
                            )
                          )
                            throw Error(
                              "当前接手条件未成立，请重新读取并核验。原义务保留。",
                            );
                        }, "独立新义务已登记，原义务完整保留；旧读取已退出，请重新读取。没有解除或完成原事项。");
                      }}
                    />
                  )}
                  {evidenceTarget && context && (
                    <NativeHandoverEvidence
                      key={`${evidenceTarget.id}:${evidenceTarget.revision}:${context.contextId}:${scope}:${route.writeEpoch}:${snapshot?.memories.records[0]?.id ?? ""}`}
                      target={evidenceTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setEvidenceTarget(null)}
                    />
                  )}
                  {handoverTarget && context && (
                    <NativeFutureHandover
                      key={`${handoverTarget.id}:${handoverTarget.revision}:${context.contextId}:${scope}:${route.writeEpoch}:${snapshot?.memories.records[0]?.id ?? ""}`}
                      target={handoverTarget}
                      records={snapshot?.memories.records ?? []}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setHandoverTarget(null)}
                      onSubmit={async (input) => {
                        await act(
                          () =>
                            api("/v2/workspace/future-handover", "POST", input),
                          "接手报告已保存，旧读取已退出；需重新读取。转移尚未核实，原责任保留。",
                        );
                      }}
                    />
                  )}
                  {requirementsTarget && context && (
                    <NativeFutureRequirements
                      key={`${requirementsTarget.id}:${requirementsTarget.revision}:${context.contextId}:${scope}:${route.writeEpoch}:${snapshot?.memories.records[0]?.id ?? ""}`}
                      target={requirementsTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setRequirementsTarget(null)}
                      onInvalid={invalidIdentity}
                      onSubmit={async (input) => {
                        await act(
                          () =>
                            api(
                              "/v2/workspace/future-requirements",
                              "POST",
                              input,
                            ),
                          "外部要求声明已保存，旧读取已退出；需重新读取。接手、同意与完成仍待核实。",
                        );
                      }}
                    />
                  )}
                  {fieldTarget && context && route && (
                    <NativeFutureFields
                      key={`${fieldTarget.id}:${fieldTarget.revision}:${context.contextId}:${scope}:${route.writeEpoch}:${snapshot?.memories.records[0]?.id ?? ""}`}
                      target={fieldTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setFieldTarget(null)}
                      onInvalid={invalidIdentity}
                      onSubmit={async (input) => {
                        await act(
                          () =>
                            api("/v2/workspace/future-fields", "POST", input),
                          "事项字段记录已更正，旧读取已退出；请重新读取。接手、同意与完成仍待核实。",
                        );
                      }}
                    />
                  )}
                  {responsibilityTarget &&
                    context &&
                    context.scope === scope &&
                    snapshot && (
                      <NativeFutureResponsibility
                        key={`${responsibilityTarget.id}:${responsibilityTarget.revision}:${context.contextId}:${scope}:${route.writeEpoch}:${snapshot.memories.records[0]?.id ?? ""}`}
                        target={responsibilityTarget}
                        records={snapshot.memories.records}
                        context={context}
                        scope={scope}
                        writeEpoch={route.writeEpoch}
                        busy={busy}
                        onCancel={() => setResponsibilityTarget(null)}
                        onInvalid={invalidIdentity}
                        onSubmit={async (input) => {
                          await act(
                            () =>
                              api(
                                "/v2/workspace/future-responsibility",
                                "POST",
                                input,
                              ),
                            "责任记录已更正，旧读取已退出；请重新读取。现实接手、同意与完成仍待核实。",
                          );
                        }}
                      />
                    )}
                  {groupTarget && context && context.scope === scope && (
                    <NativeGroupUse
                      key={`${JSON.stringify(groupTarget)}:${context.contextId}:${scope}:${route.writeEpoch}:${snapshot?.memories.records[0]?.id ?? ""}`}
                      target={groupTarget}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setGroupTarget(null)}
                      onInvalid={invalidIdentity}
                      onChoose={openGroup}
                      onSubmit={async (input) => {
                        await act(
                          () => api("/v2/workspace/group-uses", "POST", input),
                          input.action === "withdraw"
                            ? "指定组使用已撤销，旧判断已退出；请重新读取当前约束。"
                            : "准确完整组使用已登记；请重新读取。责任与完成条件仍需逐项核对。",
                        );
                      }}
                    />
                  )}
                  {identityTarget && context && (
                    <NativeIdentityReview
                      key={`${identityTarget.id}:${identityTarget.revision}:${context.contextId}:${snapshot?.memories.records[0]?.id ?? ""}`}
                      target={identityTarget}
                      candidates={currentItems}
                      context={context}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      onCancel={() => setIdentityTarget(null)}
                      onInvalid={invalidIdentity}
                      onSubmit={async (input) => {
                        await act(
                          () => api("/v2/workspace/identity", "POST", input),
                          input.action === "revoke"
                            ? "指定身份决定已撤销，旧读取已退出；请重新读取当前约束。"
                            : "本人身份核对已保存，旧读取已退出；请重新读取当前身份约束。",
                        );
                      }}
                    />
                  )}
                  {dateTarget && context && (
                    <NativeFutureDate
                      key={`${dateTarget.id}:${dateTarget.revision}:${context.contextId}`}
                      target={dateTarget}
                      scope={scope}
                      writeEpoch={route.writeEpoch}
                      busy={busy}
                      context={{
                        contextId: context.contextId,
                        freshnessToken: context.freshnessToken,
                      }}
                      onCancel={() => setDateTarget(null)}
                      onSubmit={async (input) => {
                        await act(
                          () => api("/v2/workspace/future-date", "POST", input),
                          input.mode === "pending_agreement"
                            ? "新日期已保存为待同意提议，原约定继续有效；请重新读取。"
                            : "日期记录已保存，旧读取已退出；请重新读取最新约束。",
                        );
                      }}
                    />
                  )}
                  {futureReview && context && (
                    <NativeFutureReview
                      key={futureReview.token}
                      preview={futureReview}
                      scope={scope}
                      context={{
                        contextId: context.contextId,
                        freshnessToken: context.freshnessToken,
                      }}
                      busy={busy}
                      onCancel={() => setFutureReview(null)}
                      onSubmit={async (input) => {
                        await act(
                          () =>
                            api("/v2/workspace/future-review", "POST", input),
                          "已保存本人核对记录，旧解释已退出；请重新读取最新约束。",
                        );
                      }}
                    />
                  )}
                  {completion &&
                    context &&
                    completion.payload.kind === "future_item" && (
                      <form
                        className="native-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const target = completion;
                          const criterion =
                            completion.payload.kind === "future_item"
                              ? completion.payload.terms!.completionCriterion!
                              : "";
                          void act(
                            () =>
                              api(
                                "/v2/workspace/completion",
                                "POST",
                                envelope({
                                  assessment: "criterion_fulfilled",
                                  scope,
                                  context: contextRef(),
                                  target: {
                                    objectId: target.id,
                                    revision: target.revision,
                                  },
                                  criterion,
                                  statement,
                                  operationId: crypto.randomUUID(),
                                  idempotencyKey: crypto.randomUUID(),
                                }),
                              ),
                            "已记录本人报告完成；证据尚未独立核验。",
                          );
                        }}
                      >
                        <h3>报告完成：{title(completion)}</h3>
                        <p>{completion.payload.terms?.completionCriterion}</p>
                        <label>
                          结果说明
                          <textarea
                            value={statement}
                            onChange={(e) => setStatement(e.target.value)}
                            maxLength={4000}
                            required
                            disabled={busy}
                          />
                        </label>
                        <label className="native-check">
                          <input
                            type="checkbox"
                            checked={fulfilled}
                            onChange={(e) => setFulfilled(e.target.checked)}
                            required
                            disabled={busy}
                          />
                          我确认已满足上面的整项标准，按本人报告记录。
                        </label>
                        <button
                          className="primary"
                          disabled={busy || !fulfilled}
                        >
                          确认报告完成
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setCompletion(null)}
                        >
                          取消
                        </button>
                      </form>
                    )}
                </section>
                <section>
                  <div className="native-section-title">
                    <h2>成果待核对</h2>
                    <span>按当前读取的事项核验</span>
                  </div>
                  {!context ? (
                    <p className="muted">
                      先读取当前约束，核对成果与最新事项是否一致。
                    </p>
                  ) : !context.outcomes.length ? (
                    <p className="muted">当前读取中还没有成果草稿。</p>
                  ) : (
                    context.outcomes.map((o) => (
                      <article className="native-record" key={o.outcomeId}>
                        <span className="native-eyebrow">
                          {o.attribution === "agent_generated"
                            ? "Agent 草稿"
                            : "本人草稿"}{" "}
                          ·{" "}
                          {o.validity === "current"
                            ? o.reviewDecision
                              ? "已核对"
                              : "待核对"
                            : o.validity === "target_completed"
                              ? "对应事项已完成"
                              : "依据已变化"}
                        </span>
                        {o.artifact ? (
                          <>
                            <h3>{o.artifact.title}</h3>
                            <pre>{o.artifact.text}</pre>
                            <p>核对标准：{o.completionCriterion}</p>
                            {o.reviewNote && <p>核对说明：{o.reviewNote}</p>}
                            {!o.reviewDecision && (
                              <div className="native-actions">
                                <button
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() => {
                                    setReview({
                                      id: o.outcomeId,
                                      decision: "accept_artifact",
                                    });
                                    setReviewNote("");
                                  }}
                                >
                                  接受草稿
                                </button>
                                <button
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() => {
                                    setReview({
                                      id: o.outcomeId,
                                      decision: "request_changes",
                                    });
                                    setReviewNote("");
                                  }}
                                >
                                  要求修改
                                </button>
                              </div>
                            )}
                          </>
                        ) : (
                          <p>
                            旧成果不再展示可用于当前任务的正文，请 Agent
                            根据新约束重新准备。
                          </p>
                        )}
                        {review?.id === o.outcomeId && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              void act(
                                () =>
                                  api(
                                    "/v2/workspace/outcomes/review",
                                    "POST",
                                    envelope({
                                      scope,
                                      outcomeId: o.outcomeId,
                                      baseRevision: o.revision,
                                      context: contextRef(),
                                      decision: review.decision,
                                      note: reviewNote,
                                      idempotencyKey: crypto.randomUUID(),
                                    }),
                                  ),
                                "核对已保存。接受草稿不代表整项完成。",
                              );
                            }}
                          >
                            <label>
                              核对说明
                              <textarea
                                value={reviewNote}
                                onChange={(e) => setReviewNote(e.target.value)}
                                maxLength={4000}
                                required
                                disabled={busy}
                              />
                            </label>
                            <p className="muted">
                              接受草稿只记录成果核对，整项完成需另行报告。
                            </p>
                            <button className="primary" disabled={busy}>
                              {review.decision === "accept_artifact"
                                ? "确认接受草稿"
                                : "提交修改要求"}
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => setReview(null)}
                            >
                              取消
                            </button>
                          </form>
                        )}
                      </article>
                    ))
                  )}
                </section>
              </>
            )}
            {view === "sources" && (
              <>
                <section className="native-task">
                  <span className="native-eyebrow">保存证据 / 保留未知</span>
                  <h2>保存一段讨论原文</h2>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void act(
                        async () => {
                          await api(
                            "/v2/workspace/captures",
                            "POST",
                            envelope({
                              streamId: `web:${crypto.randomUUID()}`,
                              sequence: 0,
                              scope,
                              text: draft,
                              occurredAt: null,
                              speaker: "unknown",
                              idempotencyKey: crypto.randomUUID(),
                            }),
                          );
                          if (alive.current) setDraft("");
                        },
                        snapshot?.textProcessingConfigured
                          ? "原文已保存，正在排队整理；提取的候选仍需核对。"
                          : "原文已保存；自动整理尚未启用，可先更正原文。",
                      );
                    }}
                  >
                    <label>
                      讨论内容
                      <textarea
                        rows={5}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder="粘贴讨论内容，保留谁说了什么和原始日期表达。"
                        maxLength={64000}
                        required
                        disabled={busy}
                      />
                    </label>
                    <button
                      className="primary native-icon-button"
                      disabled={busy || !snapshot}
                    >
                      <Plus size={16} />
                      保存原文
                    </button>
                    <p className="muted">
                      发生时间和说话人暂记为未知。保存本身不形成确认事实。
                    </p>
                  </form>
                </section>
                <div className="native-section-title">
                  <h2>本范围的来源</h2>
                  <span>
                    当前页 · {snapshot?.captures.records.length ?? 0} 条
                  </span>
                </div>
                {snapshot?.captures.records.map((c) => (
                  <article className="native-record" key={c.id}>
                    <span className="native-eyebrow">
                      {c.audioOrigin
                        ? "音频转录"
                        : c.ownerDecision
                          ? "本人核对记录"
                          : "讨论原文"}{" "}
                      · 版本 {c.revision}
                    </span>
                    {!c.audioOrigin &&
                      !c.data.sourceLocator &&
                      !c.ownerDecision && (
                        <p className="muted" aria-live="polite">
                          {textProgressLabel(
                            snapshot.textProgress.find(
                              (p) =>
                                p.captureId === c.id &&
                                p.revision === c.revision,
                            ),
                            snapshot.textProcessingConfigured,
                          )}
                        </p>
                      )}
                    {editing?.id === c.id ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void act(
                            () =>
                              api(`/v2/workspace/captures/${c.id}`, "PATCH", {
                                writeEpoch: route.writeEpoch,
                                baseRevision: editing.revision,
                                text: editText,
                                idempotencyKey: crypto.randomUUID(),
                              }),
                            "来源已更正，旧依据已立即退出。",
                          );
                        }}
                      >
                        <label>
                          更正原文
                          <textarea
                            autoFocus
                            rows={5}
                            value={editText}
                            onChange={(e) => setEditText(e.target.value)}
                            maxLength={64000}
                            required
                            disabled={busy}
                          />
                        </label>
                        <button className="primary" disabled={busy}>
                          保存更正
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => setEditing(null)}
                        >
                          取消
                        </button>
                      </form>
                    ) : (
                      <pre>
                        {c.ownerDecision
                          ? decisionText(c.data.text)
                          : c.data.text}
                      </pre>
                    )}
                    {!c.ownerDecision && !editing && (
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          openMention({ action: "bind", capture: c })
                        }
                      >
                        核对这处指代
                      </button>
                    )}
                    {mentionTarget?.action === "bind" &&
                      mentionTarget.capture.id === c.id &&
                      mentionEditor}
                    {!c.audioOrigin && !editing && (
                      <div className="native-actions">
                        {!c.data.sourceLocator &&
                          snapshot.textProgress.some(
                            (p) =>
                              p.captureId === c.id && p.revision === c.revision,
                          ) && (
                            <button
                              className="primary"
                              disabled={busy}
                              onClick={() => chooseText(c)}
                            >
                              用于这次任务
                            </button>
                          )}
                        <button
                          className="secondary native-icon-button"
                          disabled={busy}
                          onClick={() => {
                            setMentionTarget(null);
                            setGroupTarget(null);
                            setResponsibilityTarget(null);
                            setRequirementTarget(null);
                            setRequirementsTarget(null);
                            setHandoverTarget(null);
                            setEvidenceTarget(null);
                            setAcceptanceTarget(null);
                            setStandardTarget(null);
                            setSupportTarget(null);
                            setAmendedSupportTarget(null);
                            setMaterialTarget(null);
                            setCorrectionTarget(null);
                            setFieldTarget(null);
                            setEditing(c);
                            setEditText(c.data.text);
                            setDeleting(null);
                          }}
                        >
                          <Pencil size={15} />
                          更正原文
                        </button>
                        <button
                          className="text-danger native-icon-button"
                          disabled={busy}
                          onClick={() => {
                            setMentionTarget(null);
                            setGroupTarget(null);
                            setResponsibilityTarget(null);
                            setRequirementTarget(null);
                            setRequirementsTarget(null);
                            setHandoverTarget(null);
                            setEvidenceTarget(null);
                            setAcceptanceTarget(null);
                            setStandardTarget(null);
                            setSupportTarget(null);
                            setAmendedSupportTarget(null);
                            setMaterialTarget(null);
                            setCorrectionTarget(null);
                            setFieldTarget(null);
                            setDeleting(c);
                          }}
                        >
                          <Trash2 size={15} />
                          删除来源
                        </button>
                      </div>
                    )}
                    {c.audioOrigin && (
                      <div>
                        <p className="muted">
                          需通过整份音频修订或删除；片段不能单独更改。
                        </p>
                        <button
                          className="secondary native-icon-button"
                          disabled={busy}
                          onClick={() => {
                            setAudioTarget(c.audioOrigin!.audioId);
                            setView("audio");
                          }}
                        >
                          <FileAudio size={16} />
                          打开这份录音
                        </button>
                      </div>
                    )}
                    {deleting?.id === c.id && (
                      <div className="native-delete" role="alert">
                        <p>
                          删除这段原文及其受控副本，相关判断和成果将撤销。此操作不可撤回。
                        </p>
                        <button
                          className="danger"
                          disabled={busy}
                          onClick={() =>
                            void act(
                              () =>
                                api(
                                  `/v2/workspace/captures/${c.id}`,
                                  "DELETE",
                                  {
                                    writeEpoch: route.writeEpoch,
                                    baseRevision: deleting.revision,
                                    idempotencyKey: crypto.randomUUID(),
                                  },
                                ),
                              "来源和相关受控正文已删除。",
                            )
                          }
                        >
                          确认删除
                        </button>
                        <button
                          className="secondary"
                          onClick={() => setDeleting(null)}
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </article>
                ))}
                {snapshot && !snapshot.captures.records.length && (
                  <p className="native-empty">这个范围还没有来源。</p>
                )}
                {snapshot?.captures.nextAfter && (
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => void refresh(snapshot.captures.nextAfter!)}
                  >
                    下一页来源
                  </button>
                )}
              </>
            )}
            {view === "audio" && (
              <NativeAudio
                key={`${scope}:${route.writeEpoch}:${audioTarget ?? ""}`}
                initialAudioId={audioTarget}
                scope={scope}
                writeEpoch={route.writeEpoch}
                onRouteError={onRouteChange}
                onChanged={audioChanged}
              />
            )}
            {view === "backups" && (
              <NativeBackups
                key={`${scope}:${route.writeEpoch}`}
                writeEpoch={route.writeEpoch}
                onRouteError={onRouteChange}
              />
            )}
            {view === "connections" && (
              <section className="native-task">
                <h2>获准的 Agent</h2>
                <p className="muted">
                  新版本连接使用 /mcp/v2，范围和草稿权限由你在同意页选择。
                </p>
                {grants
                  .filter((g) => !g.revokedAt)
                  .map((g) => (
                    <article className="native-record" key={g.id}>
                      <span className="native-eyebrow">
                        {g.dataContract === "pcl-v2"
                          ? "新版本连接"
                          : "原工作台连接"}
                      </span>
                      <h3>{g.clientName}</h3>
                      <p>{g.scopes.map(scopeLabel).join(" · ")}</p>
                      <button
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          void act(
                            () => api(`/connections/${g.id}`, "DELETE"),
                            "连接已撤销，Agent 不能继续读取或提交。",
                          )
                        }
                      >
                        撤销连接
                      </button>
                    </article>
                  ))}
                {!grants.some((g) => !g.revokedAt) && (
                  <p>尚无可用连接。由 Agent 客户端发起连接后，在同意页授权。</p>
                )}
              </section>
            )}
          </>
        )}
        <footer className="native-footer">
          <Check size={15} />
          更正后旧依据退出；成果始终按最新约束核对。
        </footer>
      </main>
    </div>
  );
}
