import { handoverReleaseCriterionHash as handoverStandardCriterionHash } from "./handover-business-evidence";
import {
  releaseStandardQuerySchema,
  releaseStandardSchema,
  releaseStandardControlKey,
  type HandoverReleaseStandardProvider,
  type StandardOriginalMaterial,
} from "./handover-release-standard";
import {
  businessControlKey,
  businessAuthoritySchema,
  businessLifecycleSchema,
  businessAuthorityQuerySchema,
  businessLifecycleQuerySchema,
  type HandoverBusinessProvider,
} from "./handover-business-controls";
import {
  handoverControlKey,
  retireHandoverControlReceipts,
} from "./handover-receipts";
import { randomUUID, createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import {
  authoritySchema,
  lifecycleSchema,
  type HandoverEvidenceProvider,
} from "./handover-evidence";
import { hash } from "./common";
const id = z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  pem = z
    .string()
    .min(40)
    .max(2048)
    .regex(
      /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$/,
    ),
  date = z.iso.datetime({ offset: true });
const connectionSchema = z.strictObject({
  connectionId: id,
  issuerId: id,
  baseUrl: z.string().url().max(2000),
  controlPublicKey: pem,
  tokenEnv: z.string().regex(/^PCL_HANDOVER_TOKEN_[A-Z0-9_]{1,100}$/),
  ownerIds: z.array(id).min(1).max(128),
});
const connectionsSchema = z.array(connectionSchema).max(16);
export type HandoverSourceConnection = z.infer<typeof connectionSchema>;
const envelopeSchema = z.strictObject({
  payload: z.strictObject({
    policyVersion: z.literal("handover-source-control-1"),
    connectionId: id,
    issuerId: id,
    plane: z.enum(["authority", "lifecycle"]),
    query: z.record(z.string(), z.unknown()),
    challenge: id,
    issuedAt: date,
    expiresAt: date,
    data: z.unknown(),
  }),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
const businessEnvelopeSchema = envelopeSchema.extend({
  payload: envelopeSchema.shape.payload.extend({
    policyVersion: z.literal("handover-business-control-1"),
  }),
});
export const standardEnvelopeSchema = envelopeSchema.extend({
  payload: envelopeSchema.shape.payload.extend({
    policyVersion: z.literal("handover-release-standard-control-1"),
  }),
});
export function releaseStandardSigningBytes(payload: unknown): Buffer {
  return Buffer.from(
    `pcl-handover-release-standard-control-1\n${hash(payload)}`,
    "utf8",
  );
}
export function loadHandoverStandardSourceConnections(
  env: Readonly<Record<string, string | undefined>> = process.env,
): HandoverSourceConnection[] {
  return parseSourceConnections(env.CONTEXT_LAYER_HANDOVER_STANDARD_SOURCES);
}
export function businessControlSigningBytes(payload: unknown): Buffer {
  return Buffer.from(
    `pcl-handover-business-control-1\n${hash(payload)}`,
    "utf8",
  );
}
export function sourceControlSigningBytes(payload: unknown): Buffer {
  return Buffer.from(`pcl-handover-control-1\n${hash(payload)}`, "utf8");
}
function invalid(): never {
  throw new DomainError(
    503,
    "受信来源暂不可核验。",
    "handover_source_unavailable",
  );
}
export function loadHandoverSourceConnections(
  env: Readonly<Record<string, string | undefined>> = process.env,
): HandoverSourceConnection[] {
  return parseSourceConnections(env.CONTEXT_LAYER_HANDOVER_SOURCES);
}
export function loadHandoverBusinessSourceConnections(
  env: Readonly<Record<string, string | undefined>> = process.env,
): HandoverSourceConnection[] {
  return parseSourceConnections(env.CONTEXT_LAYER_HANDOVER_BUSINESS_SOURCES);
}
function parseSourceConnections(
  raw: string | undefined,
): HandoverSourceConnection[] {
  if (!raw?.trim()) return [];
  try {
    if (Buffer.byteLength(raw) > 262144) invalid();
    const result = connectionsSchema.parse(JSON.parse(raw)),
      issuers = new Set<string>();
    for (const source of result) {
      const url = new URL(source.baseUrl),
        key = createPublicKey(source.controlPublicKey);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !url.pathname.endsWith("/") ||
        key.asymmetricKeyType !== "ed25519" ||
        issuers.has(source.issuerId) ||
        new Set(source.ownerIds).size !== source.ownerIds.length
      )
        invalid();
      issuers.add(source.issuerId);
    }
    return result;
  } catch {
    throw new DomainError(
      503,
      "受信来源配置不可用，请检查服务端连接。",
      "handover_source_configuration",
    );
  }
}
interface Guard {
  ownerId: string;
  writeEpoch: number;
  reauthorize?: (db: Database) => Promise<void>;
}
interface Options {
  fetch?: typeof fetch;
  now?: () => Date;
  env?: Readonly<Record<string, string | undefined>>;
}
interface ControlRow {
  anchor_hash: string;
  version: number | string;
  content_hash: string;
  checked_at: Date | string;
  revoked: boolean;
  quarantined: boolean;
}
/** Authenticated external permission/lifecycle observations; never a second Memory store. */
class HttpHandoverControlTransport {
  constructor(
    private db: Database,
    private connections: HandoverSourceConnection[],
    private guard: Guard,
    private options: Options,
    private business: boolean,
    private standard = false,
  ) {}
  authority(
    query:
      | Parameters<HandoverEvidenceProvider["authority"]>[0]
      | Parameters<HandoverBusinessProvider["authority"]>[0],
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.request("authority", query, signal);
  }
  lifecycle(
    query:
      | Parameters<HandoverEvidenceProvider["lifecycle"]>[0]
      | Parameters<HandoverBusinessProvider["lifecycle"]>[0],
    signal: AbortSignal,
  ): Promise<unknown> {
    return this.request("lifecycle", query, signal);
  }
  private now() {
    return (this.options.now?.() ?? new Date()).getTime();
  }
  protected async request(
    plane: "authority" | "lifecycle",
    query:
      | Parameters<HandoverEvidenceProvider["authority"]>[0]
      | Parameters<HandoverEvidenceProvider["lifecycle"]>[0]
      | Parameters<HandoverBusinessProvider["authority"]>[0]
      | Parameters<HandoverBusinessProvider["lifecycle"]>[0],
    signal: AbortSignal,
    includeOriginal = false,
  ): Promise<unknown> {
    if (
      this.standard &&
      (plane !== "authority" ||
        !releaseStandardQuerySchema.safeParse(query).success)
    )
      invalid();
    if (
      this.business &&
      !this.standard &&
      !(
        plane === "authority"
          ? businessAuthorityQuerySchema
          : businessLifecycleQuerySchema
      ).safeParse(query).success
    )
      invalid();
    if (query.ownerId !== this.guard.ownerId) invalid();
    const source = this.connections.find(
      (s) =>
        s.issuerId === query.issuerId && s.ownerIds.includes(query.ownerId),
    );
    if (!source) invalid();
    const token = (this.options.env ?? process.env)[source.tokenEnv];
    if (!token || !/^[A-Za-z0-9._~+/-]{16,4096}=*$/.test(token)) invalid();
    signal.throwIfAborted();
    const challenge = randomUUID(),
      input = {
        connectionId: source.connectionId,
        issuerId: source.issuerId,
        plane,
        query,
        challenge,
      },
      url = new URL(
        this.standard
          ? "release-standard"
          : this.business
            ? `business-${plane}`
            : plane,
        source.baseUrl,
      );
    // Both endpoints are fixed and credentials never follow a redirect.
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
        body: JSON.stringify(input),
        redirect: "manual",
        cache: "no-store",
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (this.business) invalid();
      // The existing observation service maps transport errors to lifecycle_unavailable.
      throw error;
    }
    const length = response.headers.get("content-length");
    if (
      response.status !== 200 ||
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() !== "application/json" ||
      !response.body ||
      (length !== null && (!/^\d+$/.test(length) || Number(length) > 65536))
    ) {
      try {
        await response.body?.cancel();
      } catch (error) {
        if (!this.business) throw error;
      }
      invalid();
    }
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.length;
        if (bytes > 65536) invalid();
        chunks.push(chunk.value);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (this.business) invalid();
      throw error;
    } finally {
      await reader.cancel().catch(() => {});
    }
    signal.throwIfAborted();
    let signed:
      | z.infer<typeof envelopeSchema>
      | z.infer<typeof businessEnvelopeSchema>
      | z.infer<typeof standardEnvelopeSchema>;
    try {
      signed = (
        this.standard
          ? standardEnvelopeSchema
          : this.business
            ? businessEnvelopeSchema
            : envelopeSchema
      ).parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            Buffer.concat(chunks),
          ),
        ),
      );
    } catch {
      invalid();
    }
    const p = signed.payload,
      now = this.now(),
      start = new Date(p.issuedAt).getTime(),
      end = new Date(p.expiresAt).getTime();
    if (
      p.connectionId !== source.connectionId ||
      p.issuerId !== source.issuerId ||
      p.plane !== plane ||
      hash(p.query) !== hash(query) ||
      p.challenge !== challenge ||
      start > now ||
      end <= now ||
      end - start > 30000 ||
      end <= start
    )
      invalid();
    try {
      const signature = Buffer.from(signed.signature, "base64url");
      if (
        signature.length !== 64 ||
        signature.toString("base64url") !== signed.signature ||
        !verify(
          null,
          (this.standard
            ? releaseStandardSigningBytes
            : this.business
              ? businessControlSigningBytes
              : sourceControlSigningBytes)(p),
          createPublicKey(source.controlPublicKey),
          signature,
        )
      )
        invalid();
    } catch {
      invalid();
    }
    let snapshot:
      | z.infer<typeof authoritySchema>
      | z.infer<typeof lifecycleSchema>
      | z.infer<typeof businessAuthoritySchema>
      | z.infer<typeof businessLifecycleSchema>
      | z.infer<typeof releaseStandardSchema>;
    if (this.standard) {
      const parsed = releaseStandardSchema.safeParse(p.data);
      if (!parsed.success) invalid();
      const a = parsed.data;
      if (
        Object.keys(releaseStandardQuerySchema.shape).some(
          (key) => hash(Reflect.get(a, key)) !== hash(Reflect.get(query, key)),
        ) ||
        handoverStandardCriterionHash(a.criterion) !== a.releaseCriterionHash ||
        Date.parse(a.validFrom) > now ||
        Date.parse(a.expiresAt) <= now ||
        Date.parse(a.expiresAt) <= Date.parse(a.validFrom) ||
        a.checkedAt !== p.issuedAt ||
        a.validUntil !== p.expiresAt
      )
        invalid();
      snapshot = a;
    } else if (plane === "authority") {
      const parsed = (
        this.business ? businessAuthoritySchema : authoritySchema
      ).safeParse(p.data);
      if (!parsed.success || !("keyId" in query)) invalid();
      const a = parsed.data;
      let validBusinessKey = false;
      try {
        validBusinessKey =
          createPublicKey(a.publicKey).asymmetricKeyType === "ed25519";
      } catch (error) {
        if (this.business) invalid();
        throw error;
      }
      if (
        a.ownerId !== query.ownerId ||
        a.issuerId !== query.issuerId ||
        a.keyId !== query.keyId ||
        a.scope !== query.scope ||
        hash(a.target) !== hash(query.target) ||
        (this.business &&
          Object.keys(businessAuthorityQuerySchema.shape).some(
            (key) =>
              hash(Reflect.get(a, key)) !== hash(Reflect.get(query, key)),
          )) ||
        new Date(a.validFrom).getTime() > now ||
        new Date(a.expiresAt).getTime() <= now ||
        !validBusinessKey
      )
        invalid();
      snapshot = a;
    } else {
      const parsed = (
        this.business ? businessLifecycleSchema : lifecycleSchema
      ).safeParse(p.data);
      if (!parsed.success || !("receiptId" in query)) invalid();
      const l = parsed.data,
        t = new Date(l.checkedAt).getTime(),
        validUntil = new Date(l.validUntil).getTime();
      if (
        l.ownerId !== query.ownerId ||
        l.issuerId !== query.issuerId ||
        l.receiptId !== query.receiptId ||
        (this.business &&
          Reflect.get(l, "payloadDigest") !==
            Reflect.get(query, "payloadDigest")) ||
        t > now ||
        now - t > 30000 ||
        validUntil <= now ||
        validUntil - t > 30000 ||
        validUntil <= t
      )
        invalid();
      snapshot = l;
    }
    const anchorHash = hash({
      connectionId: source.connectionId,
      issuerId: source.issuerId,
      baseUrl: source.baseUrl,
      controlPublicKey: source.controlPublicKey,
      ...(this.standard
        ? { policy: "handover-release-standard-control-1" }
        : this.business
          ? { policy: "handover-business-control-1" }
          : {}),
    });
    const key = this.standard
      ? releaseStandardControlKey(releaseStandardQuerySchema.parse(query))
      : this.business
        ? businessControlKey(query)
        : handoverControlKey(query);
    const version =
        "revision" in snapshot ? snapshot.revision : snapshot.sequence,
      checkedAt = "checkedAt" in snapshot ? snapshot.checkedAt : p.issuedAt,
      contentHash = hash(
        "checkedAt" in snapshot
          ? { ...snapshot, checkedAt: null, validUntil: null }
          : snapshot,
      );
    const accepted = await this.db.transaction(async (tx) => {
      signal.throwIfAborted();
      await this.guard.reauthorize?.(tx);
      await requireOwnerRoute(
        tx,
        this.guard.ownerId,
        "pcl",
        this.guard.writeEpoch,
      );
      signal.throwIfAborted();
      const row = (
        await tx.query<ControlRow>(
          "SELECT anchor_hash,version,content_hash,checked_at,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4 FOR UPDATE",
          [query.ownerId, query.issuerId, plane, key],
        )
      ).rows[0];
      if (row) {
        if (row.anchor_hash !== anchorHash || row.quarantined || row.revoked) {
          if (row.anchor_hash !== anchorHash)
            await tx.query(
              "UPDATE pcl_handover_source_controls SET quarantined=true WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
              [query.ownerId, query.issuerId, plane, key],
            );
          await retireHandoverControlReceipts(
            tx,
            query.ownerId,
            query.issuerId,
            plane,
            key,
          );
          return false;
        }
        if (snapshot.revoked) {
          await retireHandoverControlReceipts(
            tx,
            query.ownerId,
            query.issuerId,
            plane,
            key,
          );
          await tx.query(
            `UPDATE pcl_handover_source_controls SET revoked=true,
             version=GREATEST(version,$5),
             content_hash=CASE WHEN version<=$5 THEN $6 ELSE content_hash END,
             snapshot=CASE WHEN version<=$5 THEN $7::jsonb ELSE snapshot END,
             checked_at=GREATEST(checked_at,$8::timestamptz)
             WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4`,
            [
              query.ownerId,
              query.issuerId,
              plane,
              key,
              version,
              contentHash,
              JSON.stringify(snapshot),
              checkedAt,
            ],
          );
          return false;
        }
        if (
          version < Number(row.version) ||
          new Date(checkedAt).getTime() < new Date(row.checked_at).getTime()
        )
          return false;
        if (
          version === Number(row.version) &&
          contentHash !== row.content_hash
        ) {
          await retireHandoverControlReceipts(
            tx,
            query.ownerId,
            query.issuerId,
            plane,
            key,
          );
          await tx.query(
            "UPDATE pcl_handover_source_controls SET quarantined=true WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
            [query.ownerId, query.issuerId, plane, key],
          );
          return false;
        }
      } else {
        const count = Number(
          (
            await tx.query<{ n: number | string }>(
              "SELECT count(*) AS n FROM pcl_handover_source_controls WHERE owner_id=$1",
              [query.ownerId],
            )
          ).rows[0].n,
        );
        if (count >= 4096) invalid();
      }
      if (
        row &&
        (version !== Number(row.version) || contentHash !== row.content_hash)
      )
        await retireHandoverControlReceipts(
          tx,
          query.ownerId,
          query.issuerId,
          plane,
          key,
        );
      if (this.now() >= end) invalid();
      signal.throwIfAborted();
      await tx.query(
        `INSERT INTO pcl_handover_source_controls(owner_id,issuer_id,plane,control_key,anchor_hash,version,content_hash,snapshot,checked_at,revoked) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) ON CONFLICT(owner_id,issuer_id,plane,control_key) DO UPDATE SET version=EXCLUDED.version,content_hash=EXCLUDED.content_hash,snapshot=EXCLUDED.snapshot,checked_at=EXCLUDED.checked_at`,
        [
          query.ownerId,
          query.issuerId,
          plane,
          key,
          anchorHash,
          version,
          contentHash,
          JSON.stringify(snapshot),
          checkedAt,
          snapshot.revoked,
        ],
      );
      if (this.standard) {
        await this.guard.reauthorize?.(tx);
        await requireOwnerRoute(
          tx,
          this.guard.ownerId,
          "pcl",
          this.guard.writeEpoch,
        );
      }
      signal.throwIfAborted();
      if (this.now() >= end) invalid();
      return !snapshot.revoked;
    });
    if (!accepted) invalid();
    if (includeOriginal) {
      if (!this.standard) invalid();
      return {
        originalBase64: Buffer.concat(chunks).toString("base64"),
        source: {
          connectionId: source.connectionId,
          issuerId: source.issuerId,
          baseUrl: source.baseUrl,
          controlPublicKey: source.controlPublicKey,
        },
      } satisfies StandardOriginalMaterial;
    }
    return structuredClone(snapshot);
  }
}
export class HttpHandoverEvidenceProvider
  extends HttpHandoverControlTransport
  implements HandoverEvidenceProvider
{
  constructor(
    db: Database,
    connections: HandoverSourceConnection[],
    guard: Guard,
    options: Options = {},
  ) {
    super(db, connections, guard, options, false);
  }
  override authority(
    query: Parameters<HandoverEvidenceProvider["authority"]>[0],
    signal: AbortSignal,
  ) {
    return super.authority(query, signal);
  }
  override lifecycle(
    query: Parameters<HandoverEvidenceProvider["lifecycle"]>[0],
    signal: AbortSignal,
  ) {
    return super.lifecycle(query, signal);
  }
}
export class HttpHandoverBusinessProvider
  extends HttpHandoverControlTransport
  implements HandoverBusinessProvider
{
  constructor(
    db: Database,
    connections: HandoverSourceConnection[],
    guard: Guard,
    options: Options = {},
  ) {
    super(db, connections, guard, options, true);
  }
  override authority(
    query: Parameters<HandoverBusinessProvider["authority"]>[0],
    signal: AbortSignal,
  ) {
    return super.authority(query, signal);
  }
  override lifecycle(
    query: Parameters<HandoverBusinessProvider["lifecycle"]>[0],
    signal: AbortSignal,
  ) {
    return super.lifecycle(query, signal);
  }
}
export function configuredHandoverBusinessProvider(
  db: Database,
  guard: Guard,
  options: Options = {},
): HandoverBusinessProvider | null {
  const connections = loadHandoverBusinessSourceConnections(options.env);
  return connections.length
    ? new HttpHandoverBusinessProvider(db, connections, guard, options)
    : null;
}
export function configuredHandoverEvidenceProvider(
  db: Database,
  guard: Guard,
  options: Options = {},
): HandoverEvidenceProvider | null {
  const connections = loadHandoverSourceConnections(options.env);
  return connections.length
    ? new HttpHandoverEvidenceProvider(db, connections, guard, options)
    : null;
}

export class HttpHandoverReleaseStandardProvider
  extends HttpHandoverControlTransport
  implements HandoverReleaseStandardProvider
{
  constructor(
    db: Database,
    connections: HandoverSourceConnection[],
    guard: Guard,
    options: Options = {},
  ) {
    super(db, connections, guard, options, true, true);
  }
  async material(
    query: Parameters<HandoverReleaseStandardProvider["declaration"]>[0],
    signal: AbortSignal,
  ): Promise<StandardOriginalMaterial> {
    return (await this.request(
      "authority",
      query,
      signal,
      true,
    )) as StandardOriginalMaterial;
  }
  declaration(
    query: Parameters<HandoverReleaseStandardProvider["declaration"]>[0],
    signal: AbortSignal,
  ) {
    return super.authority(query, signal);
  }
}
export function configuredHandoverReleaseStandardProvider(
  db: Database,
  guard: Guard,
  options: Options = {},
): HandoverReleaseStandardProvider | null {
  const connections = loadHandoverStandardSourceConnections(options.env);
  return connections.length
    ? new HttpHandoverReleaseStandardProvider(db, connections, guard, options)
    : null;
}
