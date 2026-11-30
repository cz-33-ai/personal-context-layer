import { AmendmentMaterialsService } from "./context-layer/acceptance-amendment-materials";
import { AmendedSupportWorkbenchService } from "./context-layer/acceptance-amendment-support-workbench";
import { AmendmentStoreLocatorService } from "./context-layer/acceptance-amendment-store-locator";
import { amendmentStoreLocatorSchema } from "../shared/acceptance-amendment-store-locator";
import {
  amendedSupportChoicesRequestSchema,
  amendedSupportOriginalRequestSchema,
} from "../shared/acceptance-amendment-support-workbench";
import { registerAmendedAcceptanceSupportSchema } from "../shared/acceptance-amendment-support";
import { AmendedAcceptanceSupportService } from "./context-layer/acceptance-amendment-supports";
import { consumeAcceptanceAmendmentSchema } from "../shared/acceptance-amendment-consumption";
import { AcceptanceAmendmentReviewService } from "./context-layer/acceptance-amendment-review";
import { storeAcceptanceAmendmentSchema } from "../shared/acceptance-amendment-store";
import { correctionMembersRequestSchema } from "../shared/acceptance-correction-workbench";
import { recordAcceptanceCorrectionSchema } from "../shared/acceptance-interpretation-correction";
import { acceptanceCorrectionReviewSchema } from "../shared/acceptance-correction";
import { registerAcceptanceSupportSchema } from "../shared/acceptance-support-command";
import { AcceptanceSupportService } from "./context-layer/acceptance-supports";
import { acceptanceSupportReviewSchema } from "./context-layer/acceptance-support-review";
import { previewStandardEffectSchema } from "./context-layer/standard-effect-preview";
import { consumeReleaseSchema } from "./context-layer/release-consumption";
import { consumeStandardDeclarationSchema } from "./context-layer/standard-declaration";
import { consumeAcceptanceSchema } from "./context-layer/handover-consumption";
import {
  HandoverQualificationService,
  qualifyHandoverSchema,
} from "./context-layer/handover-qualifications";
import { StandardSourceService } from "./context-layer/standard-sources";
import { assessConsumptionSchema } from "./context-layer/handover-consumption-policy";
import { BusinessSourceService } from "./context-layer/business-sources";
import { inspectHandoverSchema } from "./context-layer/future-handover";
import { configuredHandoverEvidenceProvider } from "./context-layer/handover-source";
import { getSessionActor, assertVerifiedActor, AuthError } from "./auth";
import { hash } from "./context-layer/common";
import { HandoverEvidenceService } from "./context-layer/handover-evidence";
import { z } from "zod";
import {
  InputWaitService,
  inputWaitReferenceSchema,
  textInputWaitCreateSchema,
} from "./context-layer/input-wait";
import { getTextProgress } from "./context-layer/text-worker";
import type { Actor } from "../shared/types";
import type { Database } from "./database";
import { DomainError } from "./core";
import {
  NativeWorkspaceService,
  requireWorkspaceOwner,
} from "./context-layer/workspace";
import { OutcomeService } from "./context-layer/outcomes";
import { CompletionService } from "./context-layer/completion";
import { requireOwnerRoute } from "./owner-routing";
import { authorizeScope, requireOperation } from "./context-layer/common";
import { MemoryService } from "./context-layer/memory";
import { StateService } from "./context-layer/state";
import { ContextService } from "./context-layer/context";

const identifier = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const epoch = z.number().int().min(1).max(2147483646);
const pageQuery = z.strictObject({
  scope: z.string().min(1).max(160),
  captureAfter: identifier.optional(),
  memoryAfter: identifier.optional(),
});
const envelope = z.strictObject({
  writeEpoch: epoch,
  input: z.record(z.string(), z.unknown()),
});
const editCapture = z.strictObject({
  writeEpoch: epoch,
  baseRevision: z.number().int().min(1),
  text: z.string().trim().min(1).max(64000),
  idempotencyKey: identifier,
});
const deleteCapture = editCapture.omit({ text: true });
const readQuery = z.strictObject({ scope: z.string().min(1).max(160) });
async function businessSourceBody(
  request: Request,
  maxBytes = 32768,
): Promise<Record<string, unknown>> {
  if (!request.body)
    throw new DomainError(
      400,
      "业务来源请求不符合要求。",
      "invalid_business_source",
    );
  const reader = request.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > maxBytes)
        throw new DomainError(
          413,
          "业务来源请求超过容量。",
          "business_source_limit",
        );
      chunks.push(part.value);
    }
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw Error();
    return value;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    throw new DomainError(
      400,
      "业务来源请求不符合要求。",
      "invalid_business_source",
    );
  } finally {
    await reader.cancel().catch(() => {});
  }
}
/** Owner-session v2 adapter. No activation, model call, or old OAuth grant reuse. */
export async function handleContextLayerApi(
  request: Request,
  path: string,
  db: Database,
  actor: Actor,
  readBody: () => Promise<Record<string, unknown>>,
): Promise<unknown> {
  if (actor.clientId || actor.grantId)
    throw new DomainError(
      403,
      "此接口仅供本人工作台使用，Agent 请使用新版本连接。",
      "operation_denied",
    );
  requireOperation(actor, "read");
  requireWorkspaceOwner(actor);
  const workspace = new NativeWorkspaceService(db);
  if (request.method === "GET" && path === "/v2/workspace/status")
    return workspace.status(actor);
  // Read the bounded request body before holding the owner route lock.
  const data =
    (["POST", "PATCH", "DELETE"].includes(request.method) &&
      path.startsWith("/v2/workspace/")) ||
    (request.method === "POST" &&
      [
        "/v2/captures",
        "/v2/context/prepare",
        "/v2/context/validate",
        "/v2/context/continue",
      ].includes(path))
      ? path.startsWith("/v2/workspace/business-sources")
        ? await businessSourceBody(
            request,
            [
              "/v2/workspace/business-sources/store-acceptance-amendment",
              "/v2/workspace/business-sources/acceptance-amendment-history",
            ].includes(path)
              ? 393216
              : 32768,
          )
        : await readBody()
      : {};
  if (path.startsWith("/v2/workspace/handover-qualifications/")) {
    const reauthorize = async (tx: Database, current: Actor) => {
      const live = await getSessionActor(tx, request);
      if (!live || hash(live) !== hash(current))
        throw new AuthError("请重新登录。", 401);
      await assertVerifiedActor(tx, live);
    };
    await reauthorize(db, actor);
    if (request.method !== "GET")
      throw new DomainError(405, "此资格操作不支持。", "method_not_allowed");
    return new HandoverQualificationService(db, { reauthorize }).get(
      actor,
      path.slice("/v2/workspace/handover-qualifications/".length),
    );
  }
  if (path.startsWith("/v2/workspace/standard-sources/")) {
    const reauthorize = async (tx: Database, current: Actor) => {
      const live = await getSessionActor(tx, request);
      if (!live || hash(live) !== hash(current))
        throw new AuthError("请重新登录。", 401);
      await assertVerifiedActor(tx, live);
    };
    await reauthorize(db, actor);
    const sources = new StandardSourceService(db, { reauthorize });
    const id = path.slice("/v2/workspace/standard-sources/".length);
    if (request.method === "GET") {
      const { original, ...metadata } = await sources.get(actor, id);
      return {
        ...metadata,
        originalBase64: Buffer.from(original).toString("base64"),
      };
    }
    if (request.method === "DELETE") {
      const parsed = z.strictObject({ writeEpoch: epoch }).parse(data);
      return sources.delete(actor, id, parsed.writeEpoch);
    }
    throw new DomainError(405, "此标准来源操作不支持。", "method_not_allowed");
  }
  if (
    path === "/v2/workspace/business-sources" ||
    path.startsWith("/v2/workspace/business-sources/")
  ) {
    const reauthorize = async (tx: Database, current: Actor) => {
      const live = await getSessionActor(tx, request);
      if (!live || hash(live) !== hash(current))
        throw new AuthError("请重新登录。", 401);
      await assertVerifiedActor(tx, live);
    };
    await reauthorize(db, actor);
    const sources = new BusinessSourceService(db, { reauthorize });
    const amendments = new AcceptanceAmendmentReviewService(db, {
      reauthorize,
    });
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/acceptance-amendment-materials"
    )
      return new AmendmentMaterialsService(db, { reauthorize }).list(
        actor,
        data,
        request.signal,
      );
    if (
      request.method === "POST" &&
      path ===
        "/v2/workspace/business-sources/acceptance-amendment-store-locator"
    )
      return new AmendmentStoreLocatorService(db, { reauthorize }).locate(
        actor,
        amendmentStoreLocatorSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path ===
        "/v2/workspace/business-sources/amended-acceptance-support-effects"
    )
      return new AmendedSupportWorkbenchService(db, { reauthorize }).choices(
        actor,
        amendedSupportChoicesRequestSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path ===
        "/v2/workspace/business-sources/amended-acceptance-support-original"
    )
      return new AmendedSupportWorkbenchService(db, { reauthorize }).original(
        actor,
        amendedSupportOriginalRequestSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path ===
        "/v2/workspace/business-sources/register-amended-acceptance-support"
    )
      return new AmendedAcceptanceSupportService(db, { reauthorize }).register(
        actor,
        registerAmendedAcceptanceSupportSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path ===
        "/v2/workspace/business-sources/amended-acceptance-support-history"
    )
      return new AmendedAcceptanceSupportService(db, { reauthorize }).history(
        actor,
        registerAmendedAcceptanceSupportSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/consume-acceptance-amendment"
    )
      return amendments.consume(
        actor,
        consumeAcceptanceAmendmentSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path ===
        "/v2/workspace/business-sources/acceptance-amendment-consumption-history"
    )
      return amendments.consumptionHistory(
        actor,
        consumeAcceptanceAmendmentSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/store-acceptance-amendment"
    )
      return amendments.store(
        actor,
        storeAcceptanceAmendmentSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/acceptance-amendment-history"
    )
      return amendments.history(
        actor,
        storeAcceptanceAmendmentSchema.parse(data),
        request.signal,
      );
    if (
      path.startsWith("/v2/workspace/business-sources/acceptance-amendments/")
    ) {
      const id = path.slice(
        "/v2/workspace/business-sources/acceptance-amendments/".length,
      );
      if (request.method === "GET")
        return amendments.get(actor, id, request.signal);
      if (request.method === "DELETE")
        return amendments.delete(
          actor,
          id,
          z.strictObject({ writeEpoch: epoch }).parse(data).writeEpoch,
          request.signal,
        );
      throw new DomainError(
        405,
        "此修订材料操作不支持。",
        "method_not_allowed",
      );
    }

    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources"
    ) {
      const parsed = z
        .strictObject({
          input: inspectHandoverSchema,
          originalBase64: z.string().min(1).max(21848),
        })
        .parse(data);
      const bytes = Buffer.from(parsed.originalBase64, "base64");
      if (
        bytes.toString("base64") !== parsed.originalBase64 ||
        bytes.byteLength > 16384 ||
        Buffer.byteLength(JSON.stringify(data)) > 32768
      )
        throw new DomainError(
          400,
          "业务来源格式或容量不符合要求。",
          "invalid_business_source",
        );
      return sources.save(actor, parsed.input, bytes, request.signal);
    }
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/acceptance-sources"
    ) {
      return sources.acceptanceSources(
        actor,
        z.strictObject({ input: inspectHandoverSchema }).parse(data).input,
      );
    }
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/standard-effect-sources"
    ) {
      return sources.standardEffectSources(
        actor,
        z.strictObject({ input: inspectHandoverSchema }).parse(data).input,
        request.signal,
      );
    }
    if (
      request.method === "POST" &&
      path.endsWith("/standard-effect-standards")
    ) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/standard-effect-standards".length,
      );
      return sources.standardEffectStandards(
        actor,
        id,
        z.strictObject({ input: inspectHandoverSchema }).parse(data).input,
        request.signal,
      );
    }
    if (
      request.method === "POST" &&
      path.endsWith("/preview-standard-effect")
    ) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/preview-standard-effect".length,
      );
      return sources.previewStandardEffect(
        actor,
        id,
        previewStandardEffectSchema.parse(data),
        request.signal,
      );
    }
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/record-acceptance-correction"
    )
      return sources.recordAcceptanceCorrection(
        actor,
        recordAcceptanceCorrectionSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/acceptance-correction-history"
    )
      return sources.acceptanceCorrectionHistory(
        actor,
        recordAcceptanceCorrectionSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/acceptance-correction-members"
    )
      return sources.acceptanceCorrectionMembers(
        actor,
        correctionMembersRequestSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/review-acceptance-correction"
    )
      return sources.reviewAcceptanceCorrection(
        actor,
        acceptanceCorrectionReviewSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/acceptance-support-original"
    ) {
      const body = z
        .strictObject({
          input: inspectHandoverSchema,
          future: inspectHandoverSchema.shape.target,
        })
        .parse(data);
      return sources.acceptanceSupportOriginal(
        actor,
        { ...body, effect: "review_existing_acceptance_support" },
        request.signal,
      );
    }
    if (
      request.method === "POST" &&
      path ===
        "/v2/workspace/business-sources/acceptance-support-registration-history"
    )
      return sources.acceptanceSupportRegistrationHistory(
        actor,
        registerAcceptanceSupportSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/acceptance-support-effects"
    )
      return sources.acceptanceSupportEffects(
        actor,
        z.strictObject({ input: inspectHandoverSchema }).parse(data).input,
        request.signal,
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/register-acceptance-support"
    )
      return sources.registerAcceptanceSupport(
        actor,
        registerAcceptanceSupportSchema.parse(data),
        request.signal,
      );
    if (
      request.method === "GET" &&
      path.startsWith("/v2/workspace/business-sources/acceptance-supports/")
    )
      return new AcceptanceSupportService(db, {
        reauthorize: async (tx, current) => {
          const live = await getSessionActor(tx, request);
          if (!live || hash(live) !== hash(current))
            throw new AuthError("请重新登录。", 401);
          await assertVerifiedActor(tx, live);
        },
      }).get(
        actor,
        path.slice(
          "/v2/workspace/business-sources/acceptance-supports/".length,
        ),
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/business-sources/review-acceptance-support"
    ) {
      return sources.reviewAcceptanceSupport(
        actor,
        acceptanceSupportReviewSchema.parse(data),
        request.signal,
      );
    }
    if (request.method === "POST" && path.endsWith("/preview-acceptance")) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/preview-acceptance".length,
      );
      return sources.previewAcceptance(
        actor,
        id,
        z.strictObject({ input: inspectHandoverSchema }).parse(data).input,
        request.signal,
      );
    }
    if (
      request.method === "POST" &&
      path.endsWith("/consume-standard-declaration")
    ) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/consume-standard-declaration".length,
      );
      return sources.consumeStandardDeclaration(
        actor,
        id,
        consumeStandardDeclarationSchema.parse(data),
        request.signal,
      );
    }
    if (request.method === "POST" && path.endsWith("/consume-release")) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/consume-release".length,
      );
      return sources.consumeRelease(
        actor,
        id,
        consumeReleaseSchema.parse(data),
        request.signal,
      );
    }
    if (request.method === "POST" && path.endsWith("/consume-acceptance")) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/consume-acceptance".length,
      );
      return sources.consumeAcceptance(
        actor,
        id,
        consumeAcceptanceSchema.parse(data),
        request.signal,
      );
    }
    if (request.method === "POST" && path.endsWith("/qualify")) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/qualify".length,
      );
      return sources.qualify(
        actor,
        id,
        qualifyHandoverSchema.parse(data),
        request.signal,
      );
    }
    if (request.method === "POST" && path.endsWith("/standard-source")) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/standard-source".length,
      );
      const parsed = z
        .strictObject({ input: inspectHandoverSchema })
        .parse(data);
      return sources.saveStandard(actor, id, parsed.input, request.signal);
    }
    if (request.method === "POST" && path.endsWith("/assess-consumption")) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/assess-consumption".length,
      );
      const parsed = assessConsumptionSchema.parse(data);
      return sources.assessConsumption(
        actor,
        id,
        parsed.input,
        parsed.effects,
        request.signal,
      );
    }
    if (request.method === "POST" && path.endsWith("/check")) {
      const id = path.slice(
        "/v2/workspace/business-sources/".length,
        -"/check".length,
      );
      const parsed = z
        .strictObject({ input: inspectHandoverSchema })
        .parse(data);
      return sources.checkCurrent(actor, id, parsed.input, request.signal);
    }
    const id = path.slice("/v2/workspace/business-sources/".length);
    if (request.method === "GET") {
      const stored = await sources.get(actor, id);
      const { original, ...metadata } = stored;
      return {
        ...metadata,
        originalBase64: Buffer.from(original).toString("base64"),
      };
    }
    if (request.method === "DELETE") {
      const parsed = z.strictObject({ writeEpoch: epoch }).parse(data);
      return sources.delete(actor, id, parsed.writeEpoch);
    }
    throw new DomainError(405, "此业务来源操作不支持。", "method_not_allowed");
  }
  if (
    request.method === "POST" &&
    [
      "/v2/workspace/handover-evidence/check",
      "/v2/workspace/handover-evidence/record",
    ].includes(path)
  ) {
    const reauthorize = async (tx: Database, current: Actor) => {
      const live = await getSessionActor(tx, request);
      if (!live || hash(live) !== hash(current))
        throw new AuthError("请重新登录。", 401);
      await assertVerifiedActor(tx, live);
    };
    const provider = configuredHandoverEvidenceProvider(db, {
      ownerId: actor.ownerId,
      writeEpoch: typeof data.writeEpoch === "number" ? data.writeEpoch : 0,
      reauthorize: (tx) => reauthorize(tx, actor),
    });
    const evidence = new HandoverEvidenceService(db, provider, { reauthorize });
    return evidence[path.endsWith("/record") ? "record" : "check"](
      actor,
      data as unknown as Parameters<HandoverEvidenceService["check"]>[1],
    );
  }
  return db.transaction(async (tx) => {
    await requireOwnerRoute(tx, actor.ownerId, "pcl");
    const memory = new MemoryService(tx);
    if (
      request.method === "POST" &&
      [
        "/v2/workspace/text-waits",
        "/v2/workspace/input-waits/inspect",
      ].includes(path)
    ) {
      const requestInput = z
        .strictObject({
          writeEpoch: epoch,
          input:
            path === "/v2/workspace/text-waits"
              ? textInputWaitCreateSchema
              : inputWaitReferenceSchema,
        })
        .parse(data);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        requestInput.writeEpoch,
      );
      const waits = new InputWaitService(tx);
      return path === "/v2/workspace/text-waits"
        ? waits.createText(
            actor,
            requestInput.input as Parameters<InputWaitService["createText"]>[1],
          )
        : waits.inspect(
            actor,
            requestInput.input as Parameters<InputWaitService["inspect"]>[1],
          );
    }

    if (
      request.method === "POST" &&
      path === "/v2/workspace/future-review/inspect"
    ) {
      const requestInput = envelope.parse(data);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        requestInput.writeEpoch,
      );
      return memory.inspectFutureCandidate(
        actor,
        requestInput.input as Parameters<
          MemoryService["inspectFutureCandidate"]
        >[1],
      );
    }
    if (
      request.method === "POST" &&
      path === "/v2/workspace/future-responsibility/inspect"
    )
      return memory.inspectFutureResponsibility(
        actor,
        data as unknown as Parameters<
          MemoryService["inspectFutureResponsibility"]
        >[1],
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/future-responsibility"
    )
      return memory.reviewFutureResponsibility(
        actor,
        data as unknown as Parameters<
          MemoryService["reviewFutureResponsibility"]
        >[1],
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/future-fields/inspect"
    )
      return memory.inspectFutureFields(
        actor,
        data as unknown as Parameters<MemoryService["inspectFutureFields"]>[1],
      );
    if (request.method === "POST" && path === "/v2/workspace/future-fields")
      return memory.reviewFutureFields(
        actor,
        data as unknown as Parameters<MemoryService["reviewFutureFields"]>[1],
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/future-requirements/inspect"
    )
      return memory.inspectFutureRequirements(
        actor,
        data as unknown as Parameters<
          MemoryService["inspectFutureRequirements"]
        >[1],
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/future-requirements"
    )
      return memory.reviewFutureRequirements(
        actor,
        data as unknown as Parameters<
          MemoryService["reviewFutureRequirements"]
        >[1],
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/future-handover/inspect"
    )
      return memory.inspectFutureHandover(
        actor,
        data as unknown as Parameters<
          MemoryService["inspectFutureHandover"]
        >[1],
      );
    if (request.method === "POST" && path === "/v2/workspace/future-handover")
      return memory.reportFutureHandover(
        actor,
        data as unknown as Parameters<MemoryService["reportFutureHandover"]>[1],
      );
    if (request.method === "POST" && path === "/v2/workspace/future-review") {
      return memory.reviewFutureCandidate(
        actor,
        data as unknown as Parameters<
          MemoryService["reviewFutureCandidate"]
        >[1],
      );
    }

    if (request.method === "POST" && path === "/v2/workspace/mentions/inspect")
      return memory.inspectMentionBinding(
        actor,
        data as unknown as Parameters<
          MemoryService["inspectMentionBinding"]
        >[1],
      );
    if (request.method === "POST" && path === "/v2/workspace/mentions")
      return memory.recordMentionBinding(
        actor,
        data as unknown as Parameters<MemoryService["recordMentionBinding"]>[1],
      );
    if (
      request.method === "POST" &&
      path === "/v2/workspace/group-uses/inspect"
    )
      return memory.inspectGroupUse(
        actor,
        data as unknown as Parameters<MemoryService["inspectGroupUse"]>[1],
      );
    if (request.method === "POST" && path === "/v2/workspace/group-uses")
      return memory.recordGroupUse(
        actor,
        data as unknown as Parameters<MemoryService["recordGroupUse"]>[1],
      );
    if (request.method === "POST" && path === "/v2/workspace/identity/inspect")
      return memory.inspectIdentityDecision(
        actor,
        data as unknown as Parameters<
          MemoryService["inspectIdentityDecision"]
        >[1],
      );
    if (request.method === "GET" && path === "/v2/workspace/identity") {
      const params = new URL(request.url).searchParams;
      if ([...params.keys()].some((k) => params.getAll(k).length !== 1))
        throw new DomainError(400, "身份读取范围不能重复。", "invalid_query");
      const query = readQuery.parse(Object.fromEntries(params));
      return memory.getIdentityView(actor, query.scope);
    }
    if (request.method === "POST" && path === "/v2/workspace/identity")
      return memory.recordIdentityDecision(
        actor,
        data as unknown as Parameters<
          MemoryService["recordIdentityDecision"]
        >[1],
      );
    if (request.method === "POST" && path === "/v2/workspace/future-date") {
      return memory.changeFutureDate(
        actor,
        data as unknown as Parameters<MemoryService["changeFutureDate"]>[1],
      );
    }
    if (request.method === "GET" && path === "/v2/workspace/scopes")
      return new NativeWorkspaceService(tx).scopes(actor);
    if (request.method === "GET" && path === "/v2/workspace") {
      const query = new URL(request.url).searchParams;
      if ([...query.keys()].some((key) => query.getAll(key).length !== 1))
        throw new DomainError(400, "分页条件不能重复。", "invalid_query");
      const page = pageQuery.parse(Object.fromEntries(query));
      return new NativeWorkspaceService(tx).snapshot(
        actor,
        page.scope,
        page.captureAfter,
        page.memoryAfter,
      );
    }
    const progressMatch = path.match(
      /^\/v2\/workspace\/captures\/([\w:.-]+)\/progress$/,
    );
    if (progressMatch && request.method === "GET") {
      if (new URL(request.url).search)
        throw new DomainError(
          400,
          "当前文字进度不接受额外查询条件。",
          "invalid_query",
        );
      const route = await requireOwnerRoute(tx, actor.ownerId, "pcl");
      return {
        writeEpoch: route.writeEpoch,
        configured:
          process.env.CONTEXT_LAYER_TEXT_ENABLED === "true" &&
          !!process.env.OPENAI_API_KEY?.trim(),
        progress: await getTextProgress(
          tx,
          actor,
          identifier.parse(progressMatch[1]),
        ),
      };
    }
    const match = path.match(/^\/v2\/workspace\/captures\/([\w:.-]+)$/);
    if (match && request.method === "GET") {
      if (new URL(request.url).search)
        throw new DomainError(
          400,
          "准确来源不接受额外查询条件。",
          "invalid_query",
        );
      const route = await requireOwnerRoute(tx, actor.ownerId, "pcl");
      return {
        writeEpoch: route.writeEpoch,
        capture: await memory.getCapture(actor, identifier.parse(match[1])),
      };
    }
    if (match && ["PATCH", "DELETE"].includes(request.method)) {
      const input = (
        request.method === "PATCH" ? editCapture : deleteCapture
      ).parse(data);
      await requireOwnerRoute(tx, actor.ownerId, "pcl", input.writeEpoch);
      if (request.method === "DELETE")
        return memory.deleteCapture(
          actor,
          identifier.parse(match[1]),
          input.idempotencyKey,
          { baseRevision: input.baseRevision, denyAudio: true },
        );
      const capture = await memory.getCapture(
        actor,
        identifier.parse(match[1]),
      );
      if (capture.audioOrigin)
        throw new DomainError(
          409,
          "请通过整份音频管理此来源。",
          "audio_capture_managed",
        );
      return memory.ingestCapture(actor, {
        ...capture.data,
        captureId: capture.id,
        baseRevision: input.baseRevision,
        text: (input as z.infer<typeof editCapture>).text,
        idempotencyKey: input.idempotencyKey,
      });
    }
    if (
      request.method === "POST" &&
      [
        "/v2/workspace/captures",
        "/v2/workspace/outcomes/review",
        "/v2/workspace/completion",
      ].includes(path)
    ) {
      const input = envelope.parse(data);
      await requireOwnerRoute(tx, actor.ownerId, "pcl", input.writeEpoch);
      if (path === "/v2/workspace/captures")
        return memory.ingestCapture(
          actor,
          input.input as unknown as Parameters<
            MemoryService["ingestCapture"]
          >[1],
        );
      if (path === "/v2/workspace/outcomes/review")
        return new OutcomeService(tx).review(
          actor,
          input.input as unknown as Parameters<OutcomeService["review"]>[1],
        );
      return new CompletionService(tx).report(
        actor,
        input.input as unknown as Parameters<CompletionService["report"]>[1],
      );
    }
    const context = new ContextService(tx);
    if (
      request.method === "GET" &&
      ["/v2/memory", "/v2/state"].includes(path)
    ) {
      const query = new URL(request.url).searchParams;
      if (query.getAll("scope").length !== 1)
        throw new DomainError(400, "请指定一个访问范围。", "invalid_scope");
      const { scope } = readQuery.parse(Object.fromEntries(query));
      await authorizeScope(tx, actor, scope);
      return path === "/v2/memory"
        ? memory.listMemory(actor, scope)
        : new StateService(tx).getState(actor, scope);
    }
    if (request.method === "POST") {
      if (path === "/v2/captures")
        return memory.ingestCapture(
          actor,
          data as unknown as Parameters<MemoryService["ingestCapture"]>[1],
        );
      if (path === "/v2/context/prepare")
        return context.prepare(
          actor,
          data as unknown as Parameters<ContextService["prepare"]>[1],
        );
      if (path === "/v2/context/validate")
        return context.validate(
          actor,
          data as unknown as Parameters<ContextService["validate"]>[1],
        );
      if (path === "/v2/context/continue")
        return context.continue(
          actor,
          data as unknown as Parameters<ContextService["continue"]>[1],
        );
    }
    throw new DomainError(404, "找不到此新版本接口。", "not_found");
  });
}
