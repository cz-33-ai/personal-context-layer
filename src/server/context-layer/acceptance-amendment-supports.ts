import { randomUUID } from "node:crypto";
import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import type { MemoryRecord } from "../../shared/context-layer";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import { hash, lockOwner, authorizeScope, requireOperation } from "./common";
import {
  registerAmendedAcceptanceSupportSchema,
  type RegisterAmendedAcceptanceSupport,
} from "../../shared/acceptance-amendment-support";
import { ContextService } from "./context";
import { MemoryService } from "./memory";
import {
  loadAmendmentCurrentBasis,
  type AmendmentEffectRow,
} from "./acceptance-amendment-current";
import {
  amendmentWriteState,
  amendmentStateDigest,
  expectedAmendmentRetirement,
} from "./acceptance-amendment-write-state";
import {
  HttpAcceptanceAmendmentProvider,
  loadAmendmentSourceConnections,
} from "./acceptance-amendment-source";
import {
  amendedSupportRows,
  amendedSupportKey,
  amendmentSupportHistorySets,
  currentAmendedAcceptanceSupport,
  type AmendedSupportRow,
} from "./acceptance-amendment-support-current";
import {
  amendedSupportDataSchema,
  amendedSupportCommandMetadata,
  amendedSupportBinding,
  validateAmendedSupportRecord,
  type AmendedSupportData,
} from "./acceptance-amendment-support-record";
import {
  amendmentControlQuery,
  amendmentControlKey,
  amendmentControlContent,
  amendmentControlVersion,
  readAmendmentControlEnvelope,
  verifyAmendmentControl,
} from "./acceptance-amendment-controls";
import {
  prepareAcceptanceAmendmentMaterial,
  readAcceptanceAmendmentMaterial,
  type AmendmentVerificationKeys,
} from "./acceptance-amendment-material";
import { amendmentEffectSourceSchema } from "./acceptance-amendment-evidence-schema";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
const fail = (code: string): never => {
  throw new DomainError(409, "修订后事项或支撑依据已变化，请重新核对。", code);
};
interface Options {
  now?: () => Date;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  reauthorize?: (tx: Database, actor: Actor) => Promise<void>;
}
const result = (
  status: string,
  command: RegisterAmendedAcceptanceSupport,
  row: AmendedSupportRow | undefined,
  binding: { ownerId: string; datasetId: string; writeEpoch: number },
) => ({
  ...binding,
  policyVersion: "acceptance-amendment-support-1" as const,
  purpose:
    status === "registered"
      ? "amended_effect_current_support_only"
      : "history_locator_only",
  status,
  supportId: row?.id,
  commandHash: hash(command),
  future: command.future,
  sourceId: row?.source_id,
  historyKey: row?.history_key,
  eventId: row?.event_id,
  ...(row?.data && row.status !== "deleted"
    ? { registeredAt: row.data.registeredAt, validUntil: row.data.validUntil }
    : {}),
  permission: "none" as const,
  canApply: false as const,
  currentTermsInstalled: false,
  qualificationRegistered: status === "registered",
  requestStillMayBeInFlight: status === "history_not_found",
});
export class AmendedAcceptanceSupportService {
  constructor(
    private db: Database,
    private options: Options = {},
  ) {}
  private owner(actor: Actor) {
    requireOperation(actor, "manage");
    requireOperation(actor, "read");
    if (
      actor.clientId ||
      actor.grantId ||
      !actor.scopes.some((s) => s === "all" || s === "*")
    )
      throw new DomainError(403, "请通过本人工作台登记。", "operation_denied");
    if (!this.options.reauthorize)
      throw new DomainError(
        503,
        "无法核对本人会话。",
        "amended_support_session_unavailable",
      );
  }
  async history(
    actor: Actor,
    value: RegisterAmendedAcceptanceSupport,
    outer?: AbortSignal,
  ) {
    const command = registerAmendedAcceptanceSupportSchema.parse(value);
    this.owner(actor);
    const started = (this.options.now?.() ?? new Date()).getTime(),
      signal = AbortSignal.any([
        ...(outer ? [outer] : []),
        AbortSignal.timeout(10000),
      ]);
    let last = started;
    const check = () => {
      signal.throwIfAborted();
      const n = (this.options.now?.() ?? new Date()).getTime();
      if (!Number.isFinite(n) || n < last || n >= started + 10000)
        fail("amended_support_late");
      last = n;
    };
    return this.db.transaction(async (tx) => {
      await this.options.reauthorize!(tx, actor);
      check();
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
      );
      await authorizeScope(tx, actor, command.input.scope, "manage");
      const read = async () => {
        const rows = await amendedSupportRows(tx, actor.ownerId),
          row = rows.find(
            (r) => r.command_key === amendedSupportKey(command.idempotencyKey),
          );
        if (
          row &&
          (row.input_hash !== hash(command) ||
            row.dataset_id !== route.datasetId ||
            row.scope !== command.input.scope ||
            row.future_id !== command.future.objectId ||
            row.status === "preparing")
        )
          fail("amended_support_command_conflict");
        if (
          row?.status !== "deleted" &&
          row &&
          (!row.data ||
            row.data.commandDigest !== hash(command) ||
            hash(row.data.request) !==
              hash(amendedSupportCommandMetadata(command)) ||
            row.event_id !== row.data.eventId ||
            row.source_id !== row.data.sourceId ||
            row.history_key !== row.data.historyKey ||
            row.original_digest !== row.data.originalDigest ||
            row.payload_digest !== row.data.payloadDigest)
        )
          fail("amended_support_history_invalid");
        if (row?.data) amendedSupportDataSchema.parse(row.data);
        const snapshots =
          row && row.status !== "deleted"
            ? (
                await tx.query<{ snapshot: MemoryRecord }>(
                  "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND ((object_id=$3 AND revision IN (1,2)) OR (object_id=$4 AND revision=1)) ORDER BY object_id,revision",
                  [actor.ownerId, route.datasetId, row.future_id, row.event_id],
                )
              ).rows.map((r) => r.snapshot)
            : [];
        if (row?.data) {
          const d = row.data,
            prior = snapshots.find(
              (r) => r?.id === row.future_id && r.revision === 1,
            ),
            future = snapshots.find(
              (r) => r?.id === row.future_id && r.revision === 2,
            ),
            event = snapshots.find(
              (r) => r?.id === row.event_id && r.revision === 1,
            ),
            parsed = amendmentEffectSourceSchema.safeParse(
              event?.sourceEvidence?.[0],
            );
          if (
            snapshots.length !== 3 ||
            !prior ||
            !future ||
            !event ||
            !parsed.success ||
            snapshots.some((r) => r.scope !== command.input.scope) ||
            future.payload?.kind !== "future_item" ||
            !future.payload.amendment ||
            hash(future.payload.amendment.evidence) !==
              hash({ objectId: row.event_id, revision: 1 }) ||
            hash(future.payload.amendment.prior) !==
              hash({ objectId: row.future_id, revision: 1 }) ||
            future.payload.amendment.sourceId !== row.source_id ||
            future.payload.amendment.historyKey !== row.history_key
          )
            fail("amended_support_history_invalid");
          if (!parsed.success) return fail("amended_support_history_invalid");
          const source = parsed.data,
            anchor = hash({
              policyVersion: "acceptance-amendment-control-1",
              ...d.connection,
            });
          if (
            d.connection.issuerId !== source.issuerId ||
            source.query.issuerId !== source.issuerId ||
            source.controls.authority.anchor !== anchor ||
            source.controls.lifecycle.anchor !== anchor ||
            source.query.ownerId !== actor.ownerId ||
            source.query.datasetId !== route.datasetId ||
            source.query.scope !== command.input.scope ||
            hash(source.query.successor) !== hash(command.future) ||
            source.sourceId !== row.source_id ||
            source.historyKey !== row.history_key ||
            source.originalDigest !== row.original_digest ||
            source.payloadDigest !== row.payload_digest ||
            hash(source.target) !== hash(command.input.target) ||
            hash(source.member) !== hash(command.input.member) ||
            row.history_key !==
              hash({
                policyVersion: "acceptance-amendment-material-history-1",
                scope: command.input.scope,
                futureId: row.future_id,
                successorRevision: 2,
              })
          )
            fail("amended_support_history_invalid");
          try {
            const challenges = new Set<string>();
            for (const round of d.rounds)
              for (const plane of ["authority", "lifecycle"] as const) {
                const raw = Buffer.from(round[plane], "base64"),
                  envelope = readAmendmentControlEnvelope(raw);
                if (challenges.has(envelope.payload.challenge))
                  fail("amended_support_history_invalid");
                challenges.add(envelope.payload.challenge);
                verifyAmendmentControl(
                  raw,
                  {
                    connectionId: d.connection.connectionId,
                    issuerId: d.connection.issuerId,
                    plane,
                    query: source.query,
                    challenge: envelope.payload.challenge,
                  },
                  d.connection.controlPublicKey,
                  new Date(d.verifiedAt),
                );
              }
          } catch {
            fail("amended_support_history_invalid");
          }
        }
        return { rows, row, snapshots };
      };
      const original = await read(),
        { row } = original;
      const digest = hash(original);
      await this.options.reauthorize!(tx, actor);
      check();
      if (hash(await read()) !== digest)
        fail("amended_support_history_changed");
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
        route.datasetId,
      );
      check();
      if (hash(await read()) !== digest)
        fail("amended_support_history_changed");
      check();
      return result(
        !row
          ? "history_not_found"
          : row.status === "deleted"
            ? "deleted"
            : "history_found",
        command,
        row,
        {
          ownerId: actor.ownerId,
          datasetId: route.datasetId,
          writeEpoch: command.input.writeEpoch,
        },
      );
    });
  }
  async register(
    actor: Actor,
    value: RegisterAmendedAcceptanceSupport,
    outer?: AbortSignal,
  ) {
    const command = registerAmendedAcceptanceSupportSchema.parse(value);
    this.owner(actor);
    const now = () => this.options.now?.() ?? new Date(),
      started = now().getTime(),
      signal = AbortSignal.any([
        ...(outer ? [outer] : []),
        AbortSignal.timeout(10000),
      ]);
    let operationUntil = started + 10000,
      supportUntil = Infinity;
    let last = started;
    const check = () => {
      signal.throwIfAborted();
      const n = now().getTime();
      if (
        !Number.isFinite(n) ||
        n < last ||
        n >= operationUntil ||
        n >= supportUntil
      )
        fail("amended_support_late");
      last = n;
    };
    const auth = async (tx: Database) => {
      await this.options.reauthorize!(tx, actor);
      check();
    };
    const prior = await this.history(actor, command, signal);
    check();
    if (prior.status !== "history_not_found") return prior;
    const load = async (tx: Database) => {
      await auth(tx);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
      );
      await lockOwner(tx, actor.ownerId);
      await authorizeScope(tx, actor, command.input.scope, "manage");
      const all = await amendmentSupportHistorySets(tx, actor.ownerId),
        supports = await amendedSupportRows(tx, actor.ownerId);
      if (
        (
          await new ContextService(tx, { now }).validate(
            actor,
            command.input.context,
          )
        ).status !== "current"
      )
        fail("amended_support_context");
      const context = (
        await tx.query<{
          scope: string;
          created_at: Date | string;
          expires_at: Date | string;
          manifest: {
            queryComplete: boolean;
            selectedRefs: { objectId: string; revision: number }[];
          };
        }>(
          "SELECT scope,created_at,expires_at,manifest FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=$2 AND id=$3 AND token_hash=$4",
          [
            actor.ownerId,
            route.datasetId,
            command.input.context.contextId,
            hash(command.input.context.freshnessToken),
          ],
        )
      ).rows[0];
      if (
        !context ||
        context.scope !== command.input.scope ||
        !context.manifest.queryComplete
      )
        return fail("amended_support_context");
      operationUntil = Math.min(
        operationUntil,
        new Date(context.expires_at).getTime(),
      );
      supportUntil = Math.min(
        supportUntil,
        new Date(context.expires_at).getTime(),
      );
      check();
      const future = await new MemoryService(tx, { now }).getMemory(
        actor,
        command.future.objectId,
      );
      if (
        future.superseded ||
        future.revision !== 2 ||
        future.scope !== command.input.scope ||
        future.payload.kind !== "future_item" ||
        !future.payload.amendment
      )
        return fail("amended_support_future");
      const a = future.payload.amendment,
        rows = (
          await tx.query<AmendmentEffectRow & { dataset_id: string }>(
            "SELECT * FROM pcl_acceptance_amendment_effects WHERE owner_id=$1 AND dataset_id=$2 AND id=$3",
            [actor.ownerId, route.datasetId, a.evidence.objectId],
          )
        ).rows;
      const row = rows[0],
        source = (
          await tx.query<{ snapshot: MemoryRecord }>(
            "SELECT snapshot FROM pcl_object_versions WHERE owner_id=$1 AND dataset_id=$2 AND object_id=$3 AND revision=1",
            [actor.ownerId, route.datasetId, a.evidence.objectId],
          )
        ).rows[0]?.snapshot.sourceEvidence?.[0];
      if (
        rows.length !== 1 ||
        !row ||
        !source ||
        source.kind !== "acceptance_amendment_source" ||
        row.future_id !== future.id ||
        row.source_id !== a.sourceId ||
        row.history_key !== a.historyKey ||
        hash(command.input.target) !== hash(source.target) ||
        hash(command.input.member) !== hash(source.member) ||
        now().getTime() < Date.parse(source.validUntil)
      )
        return fail("amended_support_origin");
      const basis = await loadAmendmentCurrentBasis(
        tx,
        actor.ownerId,
        command.input.scope,
        source,
        now(),
        {
          observedAt: now().toISOString(),
          validUntil: new Date(now().getTime() + 1).toISOString(),
        },
      );
      if (!basis) return fail("amended_support_origin");
      const binding = basis.binding,
        original = binding.original.comparison;
      const required = [
        ...basis.event.derivedFrom,
        {
          objectId: original.originalResponsible.id,
          revision: original.originalResponsible.revision,
        },
      ];
      for (const ref of required) {
        const m = await new MemoryService(tx, { now }).getMemory(
          actor,
          ref.objectId,
        );
        if (
          m.superseded ||
          !m.dependenciesValid ||
          m.revision !== ref.revision ||
          m.scope !== command.input.scope ||
          !context.manifest.selectedRefs.some((r) => hash(r) === hash(ref))
        )
          fail("amended_support_dependencies");
      }
      const boundary = {
          scope: context.scope,
          queryComplete: true as const,
          selectedRefs: context.manifest.selectedRefs,
          asOf: new Date(context.created_at).toISOString(),
          expiresAt: new Date(context.expires_at).toISOString(),
        },
        currentBinding = amendedSupportBinding(binding, boundary),
        payload = readAcceptanceAmendmentMaterial(
          Buffer.from(basis.raw.data.originalBase64, "base64"),
        ).payload;
      const old = readHandoverBusinessReceipt(
        Buffer.from(original.originalBase64, "base64"),
      ).receipt.payload;
      supportUntil = Math.min(
        supportUntil,
        Date.parse(old.expiresAt),
        Date.parse(payload.expiresAt),
      );
      operationUntil = Math.min(operationUntil, supportUntil);
      check();
      const state = await amendmentWriteState(
          tx,
          actor.ownerId,
          route.datasetId,
          command.input.scope,
          command.input.context.contextId,
        ),
        key = amendmentControlKey(amendmentControlQuery(payload)),
        stable = {
          ...state,
          pcl_handover_source_controls:
            state.pcl_handover_source_controls.filter(
              (r) =>
                !(
                  r.issuer_id === payload.issuerId &&
                  r.control_key === key &&
                  (r.plane === "authority" || r.plane === "lifecycle")
                ),
            ),
        };
      return {
        route,
        basis,
        source,
        binding: currentBinding,
        boundary,
        payload,
        state,
        all,
        supports,
        fingerprint: hash({
          state: amendmentStateDigest(stable),
          all,
          supports,
        }),
      };
    };
    const first = await this.db.transaction(load),
      connections = loadAmendmentSourceConnections(this.options.env),
      connection = connections.find(
        (c) =>
          c.issuerId === first.payload.issuerId &&
          c.ownerIds.includes(actor.ownerId),
      );
    if (!connection)
      throw new DomainError(
        503,
        "修订受信来源未配置。",
        "acceptance_amendment_source_unavailable",
      );
    const provider = new HttpAcceptanceAmendmentProvider(
        this.db,
        connections,
        {
          ownerId: actor.ownerId,
          datasetId: first.route.datasetId,
          writeEpoch: command.input.writeEpoch,
          reauthorize: auth,
        },
        { now, env: this.options.env, fetch: this.options.fetch },
      ),
      query = amendmentControlQuery(first.payload),
      rounds = [] as {
        authority: Awaited<ReturnType<typeof provider.authority>>;
        lifecycle: Awaited<ReturnType<typeof provider.lifecycle>>;
      }[];
    for (let i = 0; i < 2; i++) {
      check();
      const authority = await provider.authority(query, signal);
      check();
      const lifecycle = await provider.lifecycle(query, signal);
      check();
      const round = { authority, lifecycle };
      if (i === 0)
        supportUntil = Math.min(
          supportUntil,
          Date.parse(authority.control.validUntil),
          Date.parse(lifecycle.control.validUntil),
        );
      else
        for (const plane of ["authority", "lifecycle"] as const) {
          const a = rounds[0][plane].snapshot,
            b = round[plane].snapshot;
          if (
            amendmentControlVersion(a) !== amendmentControlVersion(b) ||
            amendmentControlContent(a) !== amendmentControlContent(b) ||
            Date.parse(b.checkedAt) < Date.parse(a.checkedAt) ||
            Date.parse(b.validUntil) < Date.parse(a.validUntil)
          )
            fail("amended_support_controls_changed");
        }
      rounds.push(round);
      const a = authority.snapshot;
      if (!("bindings" in a)) return fail("amended_support_controls_changed");
      const keys: AmendmentVerificationKeys = {
        policyVersion: "acceptance-amendment-verification-keys-1",
        issuerId: query.issuerId,
        keyId: query.keyId,
        publicKey: a.publicKey,
        parties: [
          ...new Map(
            a.bindings.map((b) => [
              hash({
                principalId: b.principalId,
                keyId: b.keyId,
                member: b.member,
              }),
              {
                principalId: b.principalId,
                keyId: b.keyId,
                member: b.member,
                publicKey: b.publicKey,
              },
            ]),
          ).values(),
        ],
      };
      await this.db.transaction(async (tx) => {
        const current = await load(tx);
        if (current.fingerprint !== first.fingerprint)
          fail("amended_support_origin_changed");
        prepareAcceptanceAmendmentMaterial(
          Buffer.from(current.basis.raw.data.originalBase64, "base64"),
          current.binding,
          keys,
          now(),
        );
      });
    }
    return this.db.transaction(async (tx) => {
      const current = await load(tx);
      if (current.fingerprint !== first.fingerprint)
        fail("amended_support_origin_changed");
      const count = (
        await tx.query<{ n: number | string }>(
          "SELECT ((SELECT count(*) FROM pcl_acceptance_supports WHERE owner_id=$1)+(SELECT count(*) FROM pcl_handover_qualifications WHERE owner_id=$1)+(SELECT count(*) FROM pcl_amended_acceptance_supports WHERE owner_id=$1)) AS n",
          [actor.ownerId],
        )
      ).rows[0].n;
      if (Number(count) >= 1024) fail("amended_support_limit");
      if (
        current.supports.some(
          (r) => r.command_key === amendedSupportKey(command.idempotencyKey),
        ) ||
        current.supports.filter(
          (r) =>
            r.status === "registered" &&
            r.future_id === command.future.objectId,
        ).length > 1
      )
        fail("amended_support_command_conflict");
      const {
        tokenEnv: _token,
        ownerIds: _owners,
        ...publicConnection
      } = connection;
      void _token;
      void _owners;
      const at = now().toISOString(),
        data: AmendedSupportData = {
          policyVersion: "acceptance-amendment-support-1",
          request: amendedSupportCommandMetadata(command),
          commandDigest: hash(command),
          sourceId: current.basis.raw.id,
          historyKey: current.basis.row.history_key,
          eventId: current.basis.event.id,
          originalDigest: current.basis.raw.data.originalDigest,
          payloadDigest: current.basis.raw.data.payloadDigest,
          storedRecordDigest: hash(current.basis.raw.data),
          consumedRecordDigest: hash(current.basis.row.data),
          connection: publicConnection,
          rounds: rounds.map((r) => ({
            authority: r.authority.originalBase64,
            lifecycle: r.lifecycle.originalBase64,
          })),
          startedAt: new Date(started).toISOString(),
          verifiedAt: at,
          registeredAt: at,
          validUntil: new Date(supportUntil).toISOString(),
          historicalContext: current.boundary,
        };
      validateAmendedSupportRecord(
        data,
        current.binding,
        current.basis.raw.data,
      );
      const id = "amended_support_" + randomUUID();
      await tx.query(
        "INSERT INTO pcl_amended_acceptance_supports(owner_id,dataset_id,id,scope,command_key,input_hash,source_id,history_key,event_id,future_id,original_digest,payload_digest,status,data) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'preparing',$13::jsonb)",
        [
          actor.ownerId,
          current.route.datasetId,
          id,
          command.input.scope,
          amendedSupportKey(command.idempotencyKey),
          hash(command),
          data.sourceId,
          data.historyKey,
          data.eventId,
          command.future.objectId,
          data.originalDigest,
          data.payloadDigest,
          JSON.stringify(data),
        ],
      );
      await new MemoryService(tx, { now }).publishAuthenticatedAmendmentSupport(
        actor,
        command,
        id,
      );
      await tx.query(
        "UPDATE pcl_amended_acceptance_supports SET status='registered' WHERE owner_id=$1 AND id=$2 AND status='preparing'",
        [actor.ownerId, id],
      );
      const expected = expectedAmendmentRetirement(current.state),
        newRow = (await amendedSupportRows(tx, actor.ownerId)).find(
          (r) => r.id === id,
        )!;
      expected.pcl_amended_acceptance_supports.push(
        newRow as unknown as Record<string, unknown>,
      );
      const expectedOwner = current.supports.map((r) =>
        r.dataset_id === current.route.datasetId &&
        r.scope === command.input.scope &&
        r.status === "registered"
          ? { ...r, status: "retired" as const }
          : r,
      );
      expectedOwner.push(newRow);
      const finish = async () => {
        if (
          !(await currentAmendedAcceptanceSupport(
            tx,
            actor.ownerId,
            command.input.scope,
            current.source,
            now(),
          ))
        )
          fail("amended_support_write_changed");
        if (
          amendmentStateDigest(
            await amendmentWriteState(
              tx,
              actor.ownerId,
              current.route.datasetId,
              command.input.scope,
              command.input.context.contextId,
            ),
          ) !== amendmentStateDigest(expected) ||
          hash(await amendmentSupportHistorySets(tx, actor.ownerId)) !==
            hash(current.all) ||
          hash(await amendedSupportRows(tx, actor.ownerId)) !==
            hash(expectedOwner.sort((a, b) => a.id.localeCompare(b.id)))
        )
          fail("amended_support_write_changed");
        check();
      };
      await auth(tx);
      await finish();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        command.input.writeEpoch,
        current.route.datasetId,
      );
      check();
      await finish();
      return {
        ...result("registered", command, newRow, {
          ownerId: actor.ownerId,
          datasetId: current.route.datasetId,
          writeEpoch: command.input.writeEpoch,
        }),
        registeredAt: data.registeredAt,
        validUntil: data.validUntil,
      };
    });
  }
}
