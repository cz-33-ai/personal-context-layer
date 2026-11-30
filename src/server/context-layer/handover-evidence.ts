import { handoverReceiptEnvelopeSchema } from "../../shared/handover-receipt-file";
export { sourceReceiptSchema } from "../../shared/handover-receipt-file";
import { recordVerifiedHandoverReceipt } from "./handover-receipts";
import { AuthError } from "../auth";
import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type { Actor } from "../../shared/types";
import type { Database } from "../database";
import { DomainError } from "../core";
import type {
  CheckHandoverEvidence,
  HandoverSourceReceipt,
  HandoverEvidenceResult,
  HandoverReceiptRecordResult,
} from "../../shared/handover-evidence";
import { inspectHandoverSchema } from "./future-handover";
import { MemoryService } from "./memory";
import { hash, activeDatasetSql } from "./common";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  time = z.iso.datetime({ offset: true }),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  ref = inspectHandoverSchema.shape.target;
const checkSchema = inspectHandoverSchema.extend({
  receipt: handoverReceiptEnvelopeSchema,
});
export const authoritySchema = z.strictObject({
  policyVersion: z.literal("handover-source-authority-1"),
  ownerId: id,
  scope: inspectHandoverSchema.shape.scope,
  target: ref,
  issuerId: id,
  keyId: id,
  publicKey: z
    .string()
    .min(40)
    .max(2048)
    .regex(
      /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/,
    ),
  revision: z.number().int().min(1),
  validFrom: time,
  expiresAt: time,
  revoked: z.boolean(),
  bindings: z
    .array(
      z.discriminatedUnion("role", [
        z.strictObject({
          role: z.literal("accept_handover"),
          principalId: id,
          member: ref,
        }),
        z.strictObject({
          role: z.literal("release_original"),
          principalId: id,
          condition: z.string().min(1).max(1000),
        }),
      ]),
    )
    .min(1)
    .max(32),
});
export const lifecycleSchema = z.strictObject({
  ownerId: id,
  issuerId: id,
  receiptId: id,
  digest,
  sequence: z.number().int().min(1),
  checkedAt: time,
  validUntil: time,
  revoked: z.boolean(),
});
/** Server-injected trusted control provider. Never construct from Web/MCP/Portable input. */
export interface HandoverEvidenceProvider {
  authority(
    query: {
      ownerId: string;
      issuerId: string;
      keyId: string;
      scope: string;
      target: import("../../shared/context-layer").MemoryRef;
    },
    signal: AbortSignal,
  ): Promise<unknown>;
  lifecycle(
    query: { ownerId: string; issuerId: string; receiptId: string },
    signal: AbortSignal,
  ): Promise<unknown>;
}
export function handoverSigningBytes(payload: HandoverSourceReceipt): Buffer {
  return Buffer.from(`pcl-handover-receipt-1\n${hash(payload)}`, "utf8");
}
export function handoverTermsHash(terms: unknown): string {
  return hash({ policy: "handover-terms-1", terms });
}
const blocked = (
  reason: HandoverEvidenceResult["reason"],
): HandoverEvidenceResult => ({
  policyVersion: "handover-source-check-1",
  status: reason === "provider_unavailable" ? "unavailable" : "blocked",
  permission: "none",
  canApply: false,
  reason,
});
const ms = (value: string) => new Date(value).getTime();
/** Read-only observation; it is deliberately not a grant, journal record or apply token. */
export class HandoverEvidenceService {
  constructor(
    private db: Database,
    private provider: HandoverEvidenceProvider | null = null,
    private options: {
      now?: () => Date;
      timeoutMs?: number;
      reauthorize?: (db: Database, actor: Actor) => Promise<void>;
    } = {},
  ) {}
  private now() {
    return (this.options.now?.() ?? new Date()).getTime();
  }
  async check(
    actor: Actor,
    input: CheckHandoverEvidence,
  ): Promise<HandoverEvidenceResult> {
    return this.run(actor, input, false);
  }
  async record(
    actor: Actor,
    input: CheckHandoverEvidence,
  ): Promise<HandoverReceiptRecordResult> {
    return this.run(actor, input, true);
  }
  private async run(
    actor: Actor,
    input: CheckHandoverEvidence,
    recordReceipt: boolean,
  ): Promise<HandoverReceiptRecordResult> {
    await this.options.reauthorize?.(this.db, actor);
    // Reauthorize exact current data before any external lookup or unavailable response.
    const parsed = checkSchema.safeParse(input);
    if (
      !parsed.success ||
      Buffer.byteLength(JSON.stringify(input), "utf8") > 16384
    )
      throw new DomainError(
        400,
        "外部依据格式或容量不符合要求。",
        "invalid_handover_evidence",
      );
    const r = parsed.data;
    const { receipt, ...inspection } = r;
    const memory = new MemoryService(this.db),
      preview = await memory.inspectFutureHandover(
        actor,
        inspection,
        this.options,
      );
    if (
      preview.target.payload.kind !== "future_item" ||
      !preview.target.payload.terms?.handoverBasis
    )
      throw new DomainError(
        409,
        "请先明确报告当前事项的接手信息。",
        "handover_evidence_ineligible",
      );
    const terms = preview.target.payload.terms,
      basis = terms.handoverBasis!,
      payload = receipt.payload;
    if (
      payload.ownerId !== actor.ownerId ||
      payload.scope !== r.scope ||
      hash(payload.target) !== hash(r.target) ||
      payload.termsHash !== handoverTermsHash(terms) ||
      payload.effectiveAt !== basis.effectiveAt ||
      hash(basis.member) !== hash(r.member)
    )
      return blocked("binding_mismatch");
    if (!this.provider) return blocked("provider_unavailable");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => {
          controller.abort();
          reject(new Error("source_timeout"));
        },
        Math.min(10000, Math.max(1, this.options.timeoutMs ?? 10000)),
      );
    });
    try {
      return await Promise.race([
        this.checkWithProvider(
          actor,
          r,
          preview.token,
          controller.signal,
          recordReceipt,
        ),
        deadline,
      ]);
    } catch (e) {
      if (e instanceof DomainError || e instanceof AuthError) throw e;
      return blocked("lifecycle_unavailable");
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort();
    }
  }
  private async checkWithProvider(
    actor: Actor,
    r: CheckHandoverEvidence,
    token: string,
    signal: AbortSignal,
    recordReceipt: boolean,
  ): Promise<HandoverReceiptRecordResult> {
    const { receipt, ...inspection } = r;
    const p = receipt.payload,
      provider = this.provider!;
    const load = async () => {
      const values = await Promise.all([
        provider.authority(
          {
            ownerId: actor.ownerId,
            issuerId: p.issuerId,
            keyId: p.keyId,
            scope: r.scope,
            target: r.target,
          },
          signal,
        ),
        provider.lifecycle(
          {
            ownerId: actor.ownerId,
            issuerId: p.issuerId,
            receiptId: p.receiptId,
          },
          signal,
        ),
      ]).catch(() => null);
      signal.throwIfAborted();
      if (!values) return null;
      const a = authoritySchema.safeParse(values[0]),
        l = lifecycleSchema.safeParse(values[1]);
      return a.success && l.success
        ? { authority: a.data, lifecycle: l.data }
        : null;
    };
    const controls = await load();
    if (!controls) return blocked("lifecycle_unavailable");
    const a = controls.authority,
      l = controls.lifecycle,
      now = this.now();
    if (
      a.ownerId !== actor.ownerId ||
      a.scope !== r.scope ||
      hash(a.target) !== hash(r.target) ||
      a.issuerId !== p.issuerId ||
      a.keyId !== p.keyId ||
      a.revoked ||
      ms(a.validFrom) > now ||
      ms(a.expiresAt) <= now
    )
      return blocked("invalid_source");
    if (
      l.ownerId !== actor.ownerId ||
      l.issuerId !== p.issuerId ||
      l.receiptId !== p.receiptId ||
      l.digest !== hash(p) ||
      l.revoked ||
      ms(l.checkedAt) > now ||
      now - ms(l.checkedAt) > 30000 ||
      ms(l.validUntil) <= now ||
      ms(l.validUntil) - ms(l.checkedAt) > 30000
    )
      return blocked("lifecycle_unavailable");
    if (
      ms(p.issuedAt) > now ||
      ms(p.issuedAt) >= ms(p.expiresAt) ||
      ms(p.expiresAt) <= now ||
      ms(p.expiresAt) - ms(p.issuedAt) > 86400000
    )
      return blocked("invalid_source");
    try {
      const key = createPublicKey(a.publicKey),
        signature = Buffer.from(r.receipt.signature, "base64url");
      if (
        key.asymmetricKeyType !== "ed25519" ||
        signature.length !== 64 ||
        signature.toString("base64url") !== r.receipt.signature ||
        !verify(null, handoverSigningBytes(p), key, signature)
      )
        return blocked("invalid_signature");
    } catch {
      return blocked("invalid_signature");
    }
    const initial = await new MemoryService(this.db).inspectFutureHandover(
      actor,
      inspection,
      this.options,
    );
    if (initial.token !== token)
      throw new DomainError(
        409,
        "核验期间事项或来源已变化。",
        "handover_evidence_conflict",
      );
    if (
      initial.target.payload.kind !== "future_item" ||
      !initial.target.payload.terms?.handoverBasis
    )
      throw new DomainError(
        409,
        "接手报告已退出。",
        "handover_evidence_conflict",
      );
    const basis = initial.target.payload.terms.handoverBasis;
    if (
      p.acceptance &&
      (hash(p.acceptance.member) !== hash(r.member) ||
        !a.bindings.some(
          (b) =>
            b.role === "accept_handover" &&
            b.principalId === p.acceptance!.principalId &&
            hash(b.member) === hash(r.member),
        ))
    )
      return blocked("principal_not_authorized");
    if (
      p.originalRelease &&
      (!basis.releaseCondition ||
        p.originalRelease.condition !== basis.releaseCondition ||
        !a.bindings.some(
          (b) =>
            b.role === "release_original" &&
            b.principalId === p.originalRelease!.principalId &&
            b.condition === basis.releaseCondition,
        ))
    )
      return blocked("principal_not_authorized");
    const fresh = await load();
    if (
      !fresh ||
      hash(fresh.authority) !== hash(controls.authority) ||
      hash({ ...fresh.lifecycle, checkedAt: null, validUntil: null }) !==
        hash({ ...controls.lifecycle, checkedAt: null, validUntil: null })
    )
      return blocked("control_changed");
    return this.db.transaction(async (tx) => {
      signal.throwIfAborted();
      await this.options.reauthorize?.(tx, actor);
      const final = await new MemoryService(tx).inspectFutureHandover(
        actor,
        inspection,
        this.options,
      );
      signal.throwIfAborted();
      if (final.token !== token)
        throw new DomainError(
          409,
          "外部核验返回时读取已失效。",
          "handover_evidence_conflict",
        );
      const end = this.now(),
        expires = (
          await tx.query<{ expires_at: string | Date }>(
            `SELECT expires_at FROM pcl_context_reads WHERE owner_id=$1 AND dataset_id=${activeDatasetSql} AND id=$2`,
            [actor.ownerId, r.context.contextId],
          )
        ).rows[0]?.expires_at;
      const validUntil = Math.min(
        end + 30000,
        ms(p.expiresAt),
        ms(a.expiresAt),
        ms(l.validUntil),
        ms(fresh.lifecycle.validUntil),
        expires ? new Date(expires).getTime() : 0,
      );
      if (
        end >= validUntil ||
        ms(l.checkedAt) > end ||
        end - ms(l.checkedAt) > 30000 ||
        ms(fresh.lifecycle.checkedAt) < ms(l.checkedAt) ||
        ms(fresh.lifecycle.checkedAt) > end ||
        end - ms(fresh.lifecycle.checkedAt) > 30000 ||
        ms(fresh.lifecycle.validUntil) - ms(fresh.lifecycle.checkedAt) > 30000
      )
        return blocked("lifecycle_unavailable");
      const result: HandoverReceiptRecordResult = {
        policyVersion: "handover-source-check-1",
        status: "matched_source_claims",
        permission: "none",
        canApply: false,
        checks: {
          acceptance: p.acceptance ? "matched" : "missing",
          originalRelease: p.originalRelease ? "matched" : "missing",
          effectiveTime: ms(p.effectiveAt) > end ? "pending" : "reached",
        },
        validUntil: new Date(validUntil).toISOString(),
      };
      if (!recordReceipt) return result;
      const saved = await recordVerifiedHandoverReceipt(
        tx,
        r,
        a,
        fresh.lifecycle,
        result,
        new Date(end),
      );
      signal.throwIfAborted();
      await this.options.reauthorize?.(tx, actor);
      signal.throwIfAborted();
      if (
        saved.status === "matched_source_claims" &&
        this.now() >= ms(saved.record?.expiresAt ?? result.validUntil!)
      )
        throw new DomainError(
          409,
          "回执保存期间核验期限已结束，请重新读取。",
          "handover_receipt_expired",
        );
      return saved;
    });
  }
}
