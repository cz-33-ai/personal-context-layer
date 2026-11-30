import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import { requireOwnerRoute } from "../owner-routing";
import { acceptanceAmendmentDigest as digest } from "./acceptance-amendment-material";
import {
  amendmentControlQuerySchema,
  amendmentControlKey,
  amendmentControlContent,
  amendmentControlVersion,
  amendmentSnapshot,
  amendmentPublicKey,
  amendmentUnavailable,
  verifyAmendmentControl,
  type AmendmentControlQuery,
  type AmendmentControlPlane,
} from "./acceptance-amendment-controls";
const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[\w:.-]+$/);
const connectionSchema = z.strictObject({
  connectionId: id,
  issuerId: id,
  baseUrl: z.string().url().max(2000),
  controlPublicKey: z.string().min(40).max(2048),
  tokenEnv: z.string().regex(/^PCL_AMENDMENT_TOKEN_[A-Z0-9_]{1,100}$/),
  ownerIds: z.array(id).min(1).max(128),
});
export type AmendmentSourceConnection = z.infer<typeof connectionSchema>;
function connections(value: unknown) {
  try {
    const parsed = z.array(connectionSchema).max(16).parse(value),
      issuers = new Set<string>(),
      ids = new Set<string>();
    for (const s of parsed) {
      const url = new URL(s.baseUrl);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !url.pathname.endsWith("/") ||
        issuers.has(s.issuerId) ||
        ids.has(s.connectionId) ||
        new Set(s.ownerIds).size !== s.ownerIds.length
      )
        return amendmentUnavailable();
      amendmentPublicKey(s.controlPublicKey);
      issuers.add(s.issuerId);
      ids.add(s.connectionId);
    }
    return parsed;
  } catch {
    return amendmentUnavailable();
  }
}
export function loadAmendmentSourceConnections(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const raw = env.CONTEXT_LAYER_ACCEPTANCE_AMENDMENT_SOURCES;
  if (!raw?.trim()) return [];
  if (Buffer.byteLength(raw) > 262144) return amendmentUnavailable();
  try {
    return connections(JSON.parse(raw));
  } catch {
    return amendmentUnavailable();
  }
}
interface Guard {
  ownerId: string;
  datasetId: string;
  writeEpoch: number;
  reauthorize: (db: Database) => Promise<void>;
}
interface Options {
  fetch?: typeof fetch;
  now?: () => Date;
  env?: Readonly<Record<string, string | undefined>>;
}
interface ControlRow {
  anchor_hash: string;
  version: string | number;
  content_hash: string;
  snapshot: unknown;
  checked_at: Date | string;
  revoked: boolean;
  quarantined: boolean;
}
/** Independent amendment-only transport. No configured singleton or public consumer is installed. */
export class HttpAcceptanceAmendmentProvider {
  private sources: AmendmentSourceConnection[];
  private guard: Guard;
  private options: Options;
  constructor(
    private db: Database,
    sources: AmendmentSourceConnection[],
    guard: Guard,
    options: Options = {},
  ) {
    this.sources = connections(sources);
    this.guard = { ...guard };
    if (typeof guard.reauthorize !== "function") amendmentUnavailable();
    this.options = { ...options, env: { ...(options.env ?? process.env) } };
  }
  authority(query: AmendmentControlQuery, signal: AbortSignal) {
    return this.request("authority", query, signal);
  }
  lifecycle(query: AmendmentControlQuery, signal: AbortSignal) {
    return this.request("lifecycle", query, signal);
  }
  private now() {
    return (this.options.now?.() ?? new Date()).getTime();
  }
  private async request(
    plane: AmendmentControlPlane,
    input: AmendmentControlQuery,
    outer: AbortSignal,
  ) {
    const query = amendmentControlQuerySchema.parse(input),
      started = this.now();
    if (
      query.ownerId !== this.guard.ownerId ||
      query.datasetId !== this.guard.datasetId ||
      !Number.isFinite(started) ||
      Date.parse(query.issuedAt) > started ||
      query.parties.some(
        (p) =>
          Date.parse(p.consentedAt) > Date.parse(query.issuedAt) ||
          Date.parse(p.consentedAt) > Date.parse(query.effectiveAt),
      ) ||
      query.future.revision !== 1 ||
      query.successor.objectId !== query.future.objectId ||
      query.successor.revision !== 2
    )
      return amendmentUnavailable();
    const source = this.sources.find(
      (s) =>
        s.issuerId === query.issuerId && s.ownerIds.includes(query.ownerId),
    );
    const token = source && this.options.env?.[source.tokenEnv];
    if (!source || !token || !/^[A-Za-z0-9._~+/-]{16,4096}=*$/.test(token))
      return amendmentUnavailable();
    const signal = AbortSignal.any([outer, AbortSignal.timeout(10000)]);
    let deadline = started + 10000;
    const wait = <T>(operation: Promise<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        operation.then(
          (value) => {
            signal.removeEventListener("abort", abort);
            resolve(value);
          },
          (error) => {
            signal.removeEventListener("abort", abort);
            reject(error);
          },
        );
        if (signal.aborted) abort();
      });
    const check = () => {
      signal.throwIfAborted();
      const at = this.now();
      if (!Number.isFinite(at) || at < started || at >= deadline)
        return amendmentUnavailable();
    };
    const route = async (tx: Database) => {
      check();
      await this.guard.reauthorize(tx);
      await requireOwnerRoute(
        tx,
        query.ownerId,
        "pcl",
        this.guard.writeEpoch,
        query.datasetId,
      );
      check();
    };
    await this.db.transaction(route);
    const request = {
      connectionId: source.connectionId,
      issuerId: source.issuerId,
      plane,
      query,
      challenge: randomUUID(),
    };
    let raw: Uint8Array;
    try {
      check();
      const response = await wait(
        (this.options.fetch ?? fetch)(
          new URL(`amendment-${plane}`, source.baseUrl),
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
            },
            body: JSON.stringify(request),
            redirect: "manual",
            cache: "no-store",
            signal,
          },
        ),
      );
      const length = response.headers.get("content-length");
      if (
        response.status !== 200 ||
        !response.body ||
        response.headers
          .get("content-type")
          ?.split(";")[0]
          .trim()
          .toLowerCase() !== "application/json" ||
        (length !== null && (!/^\d+$/.test(length) || Number(length) > 65536))
      ) {
        if (response.body) await wait(response.body.cancel()).catch(() => {});
        return amendmentUnavailable();
      }
      const reader = response.body.getReader(),
        chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          check();
          const chunk = await wait(reader.read());
          check();
          if (chunk.done) break;
          bytes += chunk.value.length;
          if (bytes > 65536) return amendmentUnavailable();
          chunks.push(chunk.value);
        }
      } finally {
        await wait(reader.cancel()).catch(() => {});
      }
      raw = new Uint8Array(Buffer.concat(chunks));
    } catch {
      signal.throwIfAborted();
      return amendmentUnavailable();
    }
    check();
    const verified = verifyAmendmentControl(
        raw,
        request,
        source.controlPublicKey,
        new Date(this.now()),
      ),
      snapshot = verified.snapshot,
      key = amendmentControlKey(query),
      version = amendmentControlVersion(snapshot),
      content = amendmentControlContent(snapshot),
      anchor = digest({
        policyVersion: "acceptance-amendment-control-1",
        connectionId: source.connectionId,
        issuerId: source.issuerId,
        baseUrl: source.baseUrl,
        controlPublicKey: source.controlPublicKey,
      });
    deadline = Math.min(deadline, Date.parse(verified.validUntil));
    const accepted = await this.db.transaction(async (tx) => {
      await route(tx);
      const params = [query.ownerId, query.issuerId, plane, key];
      const read = async () =>
        (
          await tx.query<ControlRow>(
            "SELECT anchor_hash,version,content_hash,snapshot,checked_at,revoked,quarantined FROM pcl_handover_source_controls WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4 FOR UPDATE",
            params,
          )
        ).rows[0];
      const old = await read();
      const update = async (sql: string, extra: unknown[] = []) =>
        tx.query(sql, [...params, ...extra]);
      let allow = !snapshot.revoked;
      let expected: ControlRow = old
        ? structuredClone(old)
        : {
            anchor_hash: anchor,
            version,
            content_hash: content,
            snapshot: structuredClone(snapshot),
            checked_at: snapshot.checkedAt,
            revoked: snapshot.revoked,
            quarantined: false,
          };
      const replacement = () => {
        expected = {
          ...expected,
          version,
          content_hash: content,
          snapshot: structuredClone(snapshot),
          checked_at: snapshot.checkedAt,
        };
      };
      if (old) {
        const prior = amendmentSnapshot(plane, old.snapshot);
        if (
          amendmentControlKey(prior.query) !== key ||
          prior.query.ownerId !== query.ownerId ||
          prior.query.issuerId !== query.issuerId ||
          amendmentControlContent(prior) !== old.content_hash ||
          (old.revoked
            ? amendmentControlVersion(prior) > Number(old.version)
            : amendmentControlVersion(prior) !== Number(old.version)) ||
          Date.parse(prior.checkedAt) !== new Date(old.checked_at).getTime()
        )
          return amendmentUnavailable();
        if (old.anchor_hash !== anchor || old.quarantined || old.revoked) {
          allow = false;
          if (old.anchor_hash !== anchor) {
            expected.quarantined = true;
            await update(
              "UPDATE pcl_handover_source_controls SET quarantined=true WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
            );
          }
        } else if (snapshot.revoked) {
          expected.revoked = true;
          if (
            version >= Number(old.version) &&
            Date.parse(snapshot.checkedAt) >= new Date(old.checked_at).getTime()
          ) {
            replacement();
            await update(
              "UPDATE pcl_handover_source_controls SET revoked=true,version=$5,content_hash=$6,snapshot=$7::jsonb,checked_at=$8 WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
              [version, content, JSON.stringify(snapshot), snapshot.checkedAt],
            );
          } else {
            expected.version = Math.max(version, Number(old.version));
            await update(
              "UPDATE pcl_handover_source_controls SET revoked=true,version=GREATEST(version,$5) WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
              [version],
            );
          }
        } else if (
          version < Number(old.version) ||
          Date.parse(snapshot.checkedAt) < new Date(old.checked_at).getTime()
        ) {
          allow = false;
        } else if (
          version === Number(old.version) &&
          content !== old.content_hash
        ) {
          allow = false;
          expected.quarantined = true;
          await update(
            "UPDATE pcl_handover_source_controls SET quarantined=true WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
          );
        } else {
          replacement();
          await update(
            "UPDATE pcl_handover_source_controls SET version=$5,content_hash=$6,snapshot=$7::jsonb,checked_at=$8 WHERE owner_id=$1 AND issuer_id=$2 AND plane=$3 AND control_key=$4",
            [version, content, JSON.stringify(snapshot), snapshot.checkedAt],
          );
        }
      } else {
        const n = Number(
          (
            await tx.query<{ n: string | number }>(
              "SELECT count(*) AS n FROM pcl_handover_source_controls WHERE owner_id=$1",
              [query.ownerId],
            )
          ).rows[0].n,
        );
        if (n >= 4096) return amendmentUnavailable();
        await tx.query(
          "INSERT INTO pcl_handover_source_controls(owner_id,issuer_id,plane,control_key,anchor_hash,version,content_hash,snapshot,checked_at,revoked) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)",
          [
            ...params,
            anchor,
            version,
            content,
            JSON.stringify(snapshot),
            snapshot.checkedAt,
            snapshot.revoked,
          ],
        );
      }
      check();
      await this.guard.reauthorize(tx);
      await requireOwnerRoute(
        tx,
        query.ownerId,
        "pcl",
        this.guard.writeEpoch,
        query.datasetId,
      );
      check();
      const final = await read();
      check();
      if (
        !expected ||
        !final ||
        digest({
          ...expected,
          version: Number(expected.version),
          checked_at: new Date(expected.checked_at).toISOString(),
        }) !==
          digest({
            ...final,
            version: Number(final.version),
            checked_at: new Date(final.checked_at).toISOString(),
          })
      )
        return amendmentUnavailable();
      return allow;
    });
    if (!accepted) return amendmentUnavailable();
    check();
    return {
      policyVersion: "acceptance-amendment-control-observation-1" as const,
      purpose: "current_control_observation_only" as const,
      permission: "none" as const,
      canApply: false as const,
      rootAuthentication: "signature_verified" as const,
      sourceAuthentication: "not_checked" as const,
      currentDependencies: "not_checked" as const,
      qualificationRegistered: false as const,
      effectWriteImplemented: false as const,
      originalBase64: Buffer.from(raw).toString("base64"),
      snapshot: structuredClone(snapshot),
      control: {
        key,
        anchor,
        version,
        digest: content,
        checkedAt: snapshot.checkedAt,
        validUntil: verified.validUntil,
      },
    };
  }
}
