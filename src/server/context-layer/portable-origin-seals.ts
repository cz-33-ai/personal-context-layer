import {
  createPublicKey,
  randomBytes,
  sign,
  verify,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import type { Database } from "../database";
import type { Actor } from "../../shared/types";
import { DomainError } from "../core";
import { requireOwnerRoute } from "../owner-routing";
import {
  activationAuthorization,
  activationState,
  assertActivationState,
  type ActivationAuthorizationOptions,
} from "./activation-authorization";
import { hash, lockOwner } from "./common";
import { PortabilityService } from "./portability";
import {
  originConnections,
  originSigner,
  readOriginRevocations,
  originRevocationSigningBytes,
  PortableOriginRevocationsService,
} from "./portable-origin-revocations";
import {
  originSealCommandSchema,
  originSealStatusInput,
  originSealQuerySchema,
  originSealPayloadSchema,
  originSealEnvelopeSchema,
  originSealStoredSchema,
  type OriginSealQuery,
  type OriginSealPayload,
  type OriginSealEnvelope,
  type OriginSealStored,
} from "../../shared/portable-origin-seals";
const fail = (code = "portable_seal_changed", status = 409): never => {
  throw new DomainError(
    status,
    "来源包的当前资格无法完整核对，请保留原命令。",
    code,
  );
};
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
const encode = (v: unknown) =>
  Buffer.from(JSON.stringify(canonical(v)), "utf8");
export const originSealSigningBytes = (payload: OriginSealPayload) =>
  Buffer.from(`pcl-portable-origin-package-seal-1\n${hash(payload)}`, "utf8");
export function readOriginSeal(base64: string): OriginSealEnvelope {
  try {
    const bytes = Buffer.from(base64, "base64");
    if (
      !bytes.length ||
      bytes.length > 262144 ||
      bytes.toString("base64") !== base64
    )
      throw Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      value: unknown = JSON.parse(text),
      stack: [unknown, number][] = [[value, 0]];
    while (stack.length) {
      const [v, n] = stack.pop()!;
      if (n > 32) throw Error();
      if (v && typeof v === "object")
        for (const c of Object.values(v)) stack.push([c, n + 1]);
    }
    if (encode(value).toString("utf8") !== text) throw Error();
    const result = originSealEnvelopeSchema.parse(value);
    if (
      Buffer.from(result.signature, "base64url").toString("base64url") !==
      result.signature
    )
      throw Error();
    return result;
  } catch {
    return fail("portable_seal_invalid", 400);
  }
}
const binding = (
  env: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>,
  ownerId: string,
  id: string,
) => {
  const c = originConnections(env).find(
    (x) => x.ownerId === ownerId && x.connectionId === id,
  );
  if (!c) return fail("portable_seal_configuration", 503);
  return c;
};
function endpoint(
  env: Readonly<Record<string, string | undefined>>,
  connectionId: string,
) {
  try {
    const raw = env.CONTEXT_LAYER_PORTABILITY_SEAL_SOURCES;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const list = z
      .array(
        z.strictObject({
          connectionId: originSealCommandSchema.shape.connectionId,
          url: z.string().max(2048),
          tokenEnv: z.string().regex(/^PCL_PORTABILITY_SEAL_TOKEN_[A-Z0-9_]+$/),
        }),
      )
      .max(16)
      .parse(JSON.parse(raw));
    if (new Set(list.map((x) => x.connectionId)).size !== list.length)
      throw Error();
    for (const entry of list) {
      const u = new URL(entry.url);
      if (
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash ||
        u.pathname !== "/api/portability/origin-package-seal"
      )
        throw Error();
    }
    const c = list.find((x) => x.connectionId === connectionId);
    if (!c) throw Error();
    const token = env[c.tokenEnv];
    if (
      !token ||
      token.length < 32 ||
      token.length > 1024 ||
      !/^[A-Za-z0-9_-]+$/.test(token)
    )
      throw Error();
    return { ...c, token };
  } catch {
    return fail("portable_seal_configuration", 503);
  }
}
export function originSealIssuer(
  request: Request,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  try {
    const raw = env.CONTEXT_LAYER_PORTABILITY_SEAL_ISSUERS;
    if (!raw || Buffer.byteLength(raw) > 32768) throw Error();
    const list = z
      .array(
        z.strictObject({
          ownerId: originSealCommandSchema.shape.connectionId,
          tokenEnv: z
            .string()
            .regex(/^PCL_PORTABILITY_SEAL_ISSUER_[A-Z0-9_]+$/),
        }),
      )
      .max(128)
      .parse(JSON.parse(raw));
    if (
      new Set(list.map((x) => x.ownerId)).size !== list.length ||
      new Set(list.map((x) => x.tokenEnv)).size !== list.length
    )
      throw Error();
    const supplied = request.headers
      .get("authorization")
      ?.match(/^Bearer ([A-Za-z0-9_-]{32,1024})$/)?.[1];
    if (!supplied) return fail("unauthenticated", 401);
    const secrets = list.map((x) => {
      const t = env[x.tokenEnv];
      if (!t || !/^[A-Za-z0-9_-]{32,1024}$/.test(t)) throw Error();
      return { ...x, token: t };
    });
    if (new Set(secrets.map((x) => hash(x.token))).size !== secrets.length)
      throw Error();
    const entry = secrets.find((x) =>
      timingSafeEqual(
        Buffer.from(hash(x.token), "hex"),
        Buffer.from(hash(supplied), "hex"),
      ),
    );
    if (!entry) return fail("unauthenticated", 401);
    return entry.ownerId;
  } catch (e) {
    if (e instanceof DomainError) throw e;
    return fail("portable_seal_configuration", 503);
  }
}
export async function requestPortableProof(
  url: string,
  token: string,
  query: unknown,
  signal: AbortSignal,
  transport: typeof fetch = fetch,
) {
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const operation = async () => {
    const r = await transport(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Origin: new URL(url).origin,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(query),
      signal,
    });
    signal.throwIfAborted();
    if (!r.ok || r.redirected || r.status !== 200)
      fail("portable_seal_unavailable", 503);
    const reader = r.body?.getReader();
    if (!reader) return fail("portable_seal_unavailable", 503);
    activeReader = reader;
    let total = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        signal.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        total += part.value.byteLength;
        if (total > 393216) fail("portable_seal_capacity", 413);
        chunks.push(part.value);
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
    const v = z
      .strictObject({ originalBase64: z.string().min(4).max(349528) })
      .parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            Buffer.concat(chunks),
          ),
        ),
      );
    return v.originalBase64;
  };
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        abort = () => {
          void activeReader?.cancel().catch(() => {});
          reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        };
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      }),
    ]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}
interface Options extends ActivationAuthorizationOptions {
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
}
/** Separate source signature and target registration; neither activates restored truth. */
export class PortableOriginSealsService {
  constructor(
    private db: Database,
    private options: Options = {},
  ) {}
  private env() {
    return this.options.env ?? process.env;
  }
  private now() {
    return this.options.now?.() ?? new Date();
  }
  async issue(actor: Actor, value: unknown, signal?: AbortSignal) {
    const query = originSealQuerySchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal),
      key = originSigner(this.env(), actor.ownerId);
    if (query.sourceOwnerId !== actor.ownerId) fail("portable_seal_query", 400);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId);
      const source = await new PortabilityService(tx, {
        now: () => this.now(),
      }).sourceSealPackage(actor, query.packageId, query.digest);
      if (
        source.sourceInstance !== query.sourceInstance ||
        source.sourcePortabilityId !== query.sourcePortabilityId
      )
        fail("portable_seal_query", 400);
      const negative = await new PortableOriginRevocationsService(tx, {
        ...this.options,
        reauthorize: async (d) => gate.auth(d),
      }).issue(actor, { writeEpoch: source.sourceWriteEpoch }, signal);
      const n = readOriginRevocations(negative.originalBase64).payload;
      if (
        n.revokedPackages.some(
          (r) => r.packageId === query.packageId || r.digest === query.digest,
        )
      )
        fail("portable_origin_revoked");
      const issued = this.now().getTime(),
        payload = originSealPayloadSchema.parse({
          policyVersion: "portable-origin-package-seal-1",
          query,
          sourceDatasetId: source.sourceDatasetId,
          sourceWriteEpoch: source.sourceWriteEpoch,
          basisHash: source.basisHash,
          contentBasis: source.contentBasis,
          lifecycleRevision: source.lifecycleRevision,
          revision: n.revision,
          issuedAt: new Date(issued).toISOString(),
          expiresAt: new Date(
            Math.min(
              issued + 30000,
              Date.parse(n.expiresAt),
              Date.parse(source.receiptExpiresAt),
            ),
          ).toISOString(),
          revocationsBase64: negative.originalBase64,
        });
      const originalBase64 = encode({
        payload,
        signature: sign(null, originSealSigningBytes(payload), key).toString(
          "base64url",
        ),
      }).toString("base64");
      readOriginSeal(originalBase64);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        source.sourceWriteEpoch,
        source.sourceDatasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      if (
        hash(
          createPublicKey(originSigner(this.env(), actor.ownerId)).export({
            type: "spki",
            format: "pem",
          }),
        ) !== hash(createPublicKey(key).export({ type: "spki", format: "pem" }))
      )
        fail("portable_seal_configuration", 503);
      gate.check();
      if (this.now().getTime() >= Date.parse(payload.expiresAt)) fail();
      return { originalBase64 };
    });
  }
  private checked(
    raw: string,
    query: OriginSealQuery,
    c: ReturnType<typeof binding>,
    at: number,
  ) {
    const proof = readOriginSeal(raw),
      p = proof.payload,
      n = readOriginRevocations(p.revocationsBase64);
    if (
      hash(p.query) !== hash(query) ||
      p.query.sourceOwnerId !== c.sourceOwnerId ||
      p.query.sourceInstance !== c.sourceInstance ||
      p.query.sourcePortabilityId !== c.sourcePortabilityId ||
      p.revision !== n.payload.revision ||
      p.query.sourceInstance !== n.payload.sourceInstance ||
      p.query.sourcePortabilityId !== n.payload.sourcePortabilityId ||
      p.query.sourceOwnerId !== n.payload.sourceOwnerId ||
      Date.parse(p.issuedAt) > at ||
      Date.parse(p.expiresAt) <= at ||
      Date.parse(p.expiresAt) <= Date.parse(p.issuedAt) ||
      Date.parse(p.expiresAt) - Date.parse(p.issuedAt) > 30000 ||
      Date.parse(n.payload.issuedAt) > Date.parse(p.issuedAt) ||
      Date.parse(n.payload.expiresAt) <= Date.parse(n.payload.issuedAt) ||
      Date.parse(n.payload.expiresAt) - Date.parse(n.payload.issuedAt) >
        30000 ||
      Date.parse(n.payload.expiresAt) < Date.parse(p.expiresAt) ||
      n.payload.revokedPackages.some(
        (r) => r.packageId === query.packageId || r.digest === query.digest,
      ) ||
      !verify(
        null,
        originSealSigningBytes(p),
        createPublicKey(c.publicKey),
        Buffer.from(proof.signature, "base64url"),
      ) ||
      !verify(
        null,
        originRevocationSigningBytes(n.payload),
        createPublicKey(c.publicKey),
        Buffer.from(n.signature, "base64url"),
      )
    )
      fail("portable_seal_signature", 400);
    return proof;
  }
  private remote(
    url: string,
    token: string,
    query: OriginSealQuery,
    signal: AbortSignal,
  ) {
    return requestPortableProof(
      url,
      token,
      query,
      signal,
      this.options.fetch ?? fetch,
    );
  }
  private key(command: unknown) {
    return hash({ policy: "portable-origin-package-command-1", command });
  }
  private async rows(tx: Database, ownerId: string) {
    const rows = (
      await tx.query<{
        command_key: string;
        input_hash: string;
        restore_run_id: string;
        data: unknown;
      }>(
        "SELECT * FROM pcl_portability_origin_seals WHERE owner_id=$1 ORDER BY command_key LIMIT 129",
        [ownerId],
      )
    ).rows;
    if (rows.length > 128) fail("portable_seal_capacity", 413);
    return rows;
  }
  private historyResult(
    actor: Actor,
    c: z.infer<typeof originSealCommandSchema>,
    row?: Awaited<ReturnType<PortableOriginSealsService["rows"]>>[number],
  ) {
    if (
      row &&
      (row.input_hash !== hash(c) || row.restore_run_id !== c.restoreRunId)
    )
      fail("portable_seal_command_conflict");
    if (row) {
      const d = row.data as Record<string, unknown>;
      if (d.policyVersion === "portable-origin-package-qualification-1") {
        const s = originSealStoredSchema.parse(d);
        if (
          s.ownerId !== actor.ownerId ||
          hash(s.command) !== hash(c) ||
          s.commandHash !== hash(c)
        )
          fail();
      } else {
        const s = reservationSchema.parse(d);
        if (
          s.ownerId !== actor.ownerId ||
          hash(s.command) !== hash(c) ||
          s.commandHash !== hash(c)
        )
          fail();
      }
    }
    return {
      purpose: "history_locator_only" as const,
      permission: "none" as const,
      canApply: false as const,
      currentTrust: "pending" as const,
      activationAvailable: false as const,
      ownerId: actor.ownerId,
      commandHash: hash(c),
      restoreRunId: c.restoreRunId,
      status: !row
        ? "history_not_found"
        : (row.data as Record<string, unknown>).policyVersion ===
            "portable-origin-package-qualification-1"
          ? "history_found"
          : "history_reserved",
      requestStillMayBeInFlight:
        !row ||
        (row.data as Record<string, unknown>).policyVersion !==
          "portable-origin-package-qualification-1",
    };
  }
  async history(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = originSealCommandSchema.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId),
        rows = await this.rows(tx, actor.ownerId),
        row = rows.find((r) => r.command_key === this.key(c.idempotencyKey));
      const result = this.historyResult(actor, c, row);
      await gate.auth(tx);
      await lockOwner(tx, actor.ownerId);
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      return result;
    });
  }
  async register(actor: Actor, value: unknown, outer?: AbortSignal) {
    const c = originSealCommandSchema.parse(value),
      gate = activationAuthorization(actor, this.options, outer),
      signal = AbortSignal.any([
        ...(outer ? [outer] : []),
        AbortSignal.timeout(10000),
      ]),
      started = this.now().getTime();
    await gate.auth(this.db);
    const commandKey = this.key(c.idempotencyKey),
      negativeIds = [`${hash(c)}:0`, `${hash(c)}:1`],
      negativeKeys = negativeIds.map((key) =>
        hash({ policy: "portable-origin-command-1", key }),
      );
    const initial = await this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
      );
      await gate.auth(tx);
      const rows = await this.rows(tx, actor.ownerId),
        prior = rows.find((r) => r.command_key === commandKey);
      if (prior) return { history: this.historyResult(actor, c, prior) };
      if (rows.length >= 128) fail("portable_seal_capacity", 413);
      const connection = binding(this.env(), actor.ownerId, c.connectionId),
        source = endpoint(this.env(), c.connectionId);
      const restored = await new PortabilityService(tx, {
          now: () => this.now(),
        }).restoredSealPackage(actor, c.restoreRunId),
        run = restored.run;
      if (
        connection.sourceInstance !== run.source_instance ||
        connection.sourcePortabilityId !== run.source_portability_id
      )
        fail("portable_seal_query", 400);
      const negativeRows = (
        await tx.query<{ command_key: string }>(
          "SELECT command_key FROM pcl_portability_origin_commands WHERE owner_id=$1 LIMIT 129",
          [actor.ownerId],
        )
      ).rows;
      const controlRows = (
        await tx.query<{
          source_instance: string;
          source_portability_id: string;
        }>(
          "SELECT source_instance,source_portability_id FROM pcl_portability_origin_controls WHERE owner_id=$1 LIMIT 129",
          [actor.ownerId],
        )
      ).rows;
      if (
        negativeRows.length > 126 ||
        negativeRows.some((r) => negativeKeys.includes(r.command_key)) ||
        controlRows.length > 128 ||
        (controlRows.length === 128 &&
          !controlRows.some(
            (r) =>
              r.source_instance === connection.sourceInstance &&
              r.source_portability_id === connection.sourcePortabilityId,
          ))
      )
        fail("portable_seal_capacity", 413);
      const reservation = reservationSchema.parse({
        policyVersion: "portable-origin-package-reservation-1",
        ownerId: actor.ownerId,
        datasetId: route.datasetId,
        command: c,
        commandHash: hash(c),
        startedAt: this.now().toISOString(),
      });
      const inserted = (
        await tx.query<{ row: unknown }>(
          "INSERT INTO pcl_portability_origin_seals(owner_id,command_key,input_hash,restore_run_id,data) VALUES($1,$2,$3,$4,$5::jsonb) RETURNING to_jsonb(pcl_portability_origin_seals) AS row",
          [
            actor.ownerId,
            commandKey,
            hash(c),
            c.restoreRunId,
            JSON.stringify(reservation),
          ],
        )
      ).rows[0]?.row;
      if (!inserted) fail();
      const before = await activationState(tx, actor.ownerId);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      const exactReservation = (await this.rows(tx, actor.ownerId)).find(
        (r) => r.command_key === commandKey,
      );
      if (!exactReservation || hash(exactReservation) !== hash(inserted))
        fail();
      gate.check();
      const excluded = {
        sourceInstance: connection.sourceInstance,
        sourcePortabilityId: connection.sourcePortabilityId,
        negativeKeys,
        commandKey,
      };
      return {
        connection,
        source,
        restored,
        datasetId: route.datasetId,
        reservation: inserted,
        excluded,
        basis: await sealState(tx, actor.ownerId, excluded),
      };
    });
    if ("history" in initial) {
      if (!initial.history) return fail();
      return initial.history;
    }
    const { connection, source, restored, datasetId, excluded } = initial,
      raws: string[] = [],
      proofs: OriginSealEnvelope[] = [];
    for (let i = 0; i < 2; i++) {
      gate.check();
      const query = originSealQuerySchema.parse({
        challenge: randomBytes(32).toString("base64url"),
        targetOwnerId: actor.ownerId,
        targetDatasetId: datasetId,
        targetWriteEpoch: c.writeEpoch,
        restoreRunId: c.restoreRunId,
        sourceOwnerId: connection.sourceOwnerId,
        sourceInstance: connection.sourceInstance,
        sourcePortabilityId: connection.sourcePortabilityId,
        packageId: restored.run.source_package_id,
        digest: restored.run.digest,
      });
      const raw = await this.remote(source.url, source.token, query, signal);
      gate.check();
      const proof = this.checked(raw, query, connection, this.now().getTime());
      const negative = await new PortableOriginRevocationsService(this.db, {
        ...this.options,
        reauthorize: async (tx) => gate.auth(tx),
      }).receive(
        actor,
        {
          writeEpoch: c.writeEpoch,
          connectionId: c.connectionId,
          originalBase64: proof.payload.revocationsBase64,
          idempotencyKey: negativeIds[i],
        },
        signal,
      );
      if (negative.status !== "received") fail("portable_seal_quarantined");
      if (proof.payload.contentBasis !== restored.contentBasis)
        fail("portable_seal_content_mismatch");
      if (i) {
        const a = proofs[0].payload,
          b = proof.payload;
        if (
          a.query.challenge === b.query.challenge ||
          a.revision !== b.revision ||
          a.basisHash !== b.basisHash ||
          a.contentBasis !== b.contentBasis ||
          a.sourceDatasetId !== b.sourceDatasetId ||
          a.sourceWriteEpoch !== b.sourceWriteEpoch ||
          a.lifecycleRevision !== b.lifecycleRevision ||
          Date.parse(b.issuedAt) < Date.parse(a.issuedAt) ||
          Date.parse(b.expiresAt) < Date.parse(a.expiresAt) ||
          hash(
            readOriginRevocations(a.revocationsBase64).payload.revokedPackages,
          ) !==
            hash(
              readOriginRevocations(b.revocationsBase64).payload
                .revokedPackages,
            )
        )
          fail("portable_seal_round_changed");
      }
      raws.push(raw);
      proofs.push(proof);
    }
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        datasetId,
      );
      gate.check();
      if (initial.basis !== (await sealState(tx, actor.ownerId, excluded)))
        fail();
      const actual = await new PortabilityService(tx, {
        now: () => this.now(),
      }).restoredSealPackage(actor, c.restoreRunId);
      if (
        actual.runHash !== restored.runHash ||
        actual.contentBasis !== restored.contentBasis
      )
        fail();
      const control = await sealControl(
        tx,
        actor.ownerId,
        connection.sourceInstance,
        connection.sourcePortabilityId,
      );
      if (
        !control ||
        hash(control) !==
          hash(
            expectedOriginControl(
              actor.ownerId,
              connection,
              readOriginRevocations(proofs[1].payload.revocationsBase64)
                .payload,
            ),
          ) ||
        control.status !== "observed" ||
        Number(control.revision) !== proofs[0].payload.revision
      )
        fail();
      const row = (await this.rows(tx, actor.ownerId)).find(
        (r) => r.command_key === commandKey,
      );
      if (!row || hash(row) !== hash(initial.reservation)) fail();
      if (
        hash(binding(this.env(), actor.ownerId, c.connectionId)) !==
          hash(connection) ||
        hash(endpoint(this.env(), c.connectionId)) !== hash(source)
      )
        fail("portable_seal_configuration", 503);
      const stored = originSealStoredSchema.parse({
        policyVersion: "portable-origin-package-qualification-1",
        ownerId: actor.ownerId,
        datasetId,
        command: c,
        commandHash: hash(c),
        registeredAt: this.now().toISOString(),
        validUntil: new Date(
          Math.min(
            Date.parse(proofs[0].payload.expiresAt),
            Date.parse(proofs[1].payload.expiresAt),
            Date.parse(String(actual.run.expires_at)),
          ),
        ).toISOString(),
        runHash: actual.runHash,
        contentBasis: actual.contentBasis,
        connectionHash: hash({ connection, source }),
        controlHash: hash(control),
        proofs: raws,
      });
      if (
        this.now().getTime() >= Date.parse(stored.validUntil) ||
        this.now().getTime() >= started + 10000
      )
        fail();
      const written = (
        await tx.query<{ row: unknown }>(
          "UPDATE pcl_portability_origin_seals SET data=$3::jsonb WHERE owner_id=$1 AND command_key=$2 RETURNING to_jsonb(pcl_portability_origin_seals) AS row",
          [actor.ownerId, commandKey, JSON.stringify(stored)],
        )
      ).rows[0]?.row;
      if (
        !written ||
        hash(written) !==
          hash({
            ...(initial.reservation as Record<string, unknown>),
            data: stored,
          })
      )
        fail();
      const before = await activationState(tx, actor.ownerId);
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      if (initial.basis !== (await sealState(tx, actor.ownerId, excluded)))
        fail();
      const final = (
        await tx.query<{ row: unknown }>(
          "SELECT to_jsonb(q) AS row FROM pcl_portability_origin_seals q WHERE owner_id=$1 AND command_key=$2",
          [actor.ownerId, commandKey],
        )
      ).rows;
      if (final.length !== 1 || hash(final[0].row) !== hash(written)) fail();
      // These exact dependencies were intentionally excluded from the network basis only.
      // Re-read them after the write and final owner callback as well.
      if (
        hash(
          await sealControl(
            tx,
            actor.ownerId,
            connection.sourceInstance,
            connection.sourcePortabilityId,
          ),
        ) !== stored.controlHash
      )
        fail();
      if (
        hash({
          connection: binding(this.env(), actor.ownerId, c.connectionId),
          source: endpoint(this.env(), c.connectionId),
        }) !== stored.connectionHash
      )
        fail("portable_seal_configuration", 503);
      const finalContent = await new PortabilityService(tx, {
        now: () => this.now(),
      }).restoredSealPackage(actor, c.restoreRunId);
      if (
        finalContent.runHash !== stored.runHash ||
        finalContent.contentBasis !== stored.contentBasis
      )
        fail();
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      if (this.now().getTime() >= Date.parse(stored.validUntil)) fail();
      return {
        purpose: "source_package_current_only",
        permission: "none",
        canApply: false,
        activationAvailable: false,
        currentTrust: "pending",
        ownerId: actor.ownerId,
        commandHash: hash(c),
        restoreRunId: c.restoreRunId,
        validUntil: stored.validUntil,
        qualificationRegistered: true,
      };
    });
  }
  async status(actor: Actor, value: unknown, signal?: AbortSignal) {
    const c = originSealStatusInput.parse(value),
      gate = activationAuthorization(actor, this.options, signal);
    await gate.auth(this.db);
    return this.db.transaction(async (tx) => {
      await lockOwner(tx, actor.ownerId);
      const route = await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
      );
      await gate.auth(tx);
      const before = await activationState(tx, actor.ownerId);
      const records = (await this.rows(tx, actor.ownerId)).filter(
          (r) => r.restore_run_id === c.restoreRunId,
        ),
        current: OriginSealStored[] = [];
      for (const row of records) {
        if (
          (row.data as Record<string, unknown>).policyVersion !==
          "portable-origin-package-qualification-1"
        )
          continue;
        const s = originSealStoredSchema.parse(row.data);
        if (
          row.input_hash !== hash(s.command) ||
          row.command_key !== this.key(s.command.idempotencyKey) ||
          s.commandHash !== hash(s.command) ||
          s.ownerId !== actor.ownerId ||
          s.command.restoreRunId !== c.restoreRunId
        )
          fail();
        if (
          s.datasetId !== route.datasetId ||
          s.command.writeEpoch !== c.writeEpoch ||
          this.now().getTime() >= Date.parse(s.validUntil)
        )
          continue;
        try {
          const connection = binding(
            this.env(),
            actor.ownerId,
            s.command.connectionId,
          );
          if (
            hash({
              connection,
              source: endpoint(this.env(), s.command.connectionId),
            }) !== s.connectionHash
          )
            continue;
          const actual = await new PortabilityService(tx, {
            now: () => this.now(),
          }).restoredSealPackage(actor, c.restoreRunId);
          if (
            actual.run.source_instance !== connection.sourceInstance ||
            actual.run.source_portability_id !==
              connection.sourcePortabilityId ||
            actual.runHash !== s.runHash ||
            actual.contentBasis !== s.contentBasis
          )
            continue;
          const control = await sealControl(
            tx,
            actor.ownerId,
            connection.sourceInstance,
            connection.sourcePortabilityId,
          );
          if (
            !control ||
            control.status !== "observed" ||
            hash(control) !== s.controlHash
          )
            continue;
          const proofs = s.proofs.map((raw) => {
            const p = readOriginSeal(raw);
            return this.checked(
              raw,
              p.payload.query,
              connection,
              this.now().getTime(),
            );
          });
          for (const { payload: p } of proofs)
            if (
              p.query.targetOwnerId !== actor.ownerId ||
              p.query.targetDatasetId !== s.datasetId ||
              p.query.targetWriteEpoch !== c.writeEpoch ||
              p.query.restoreRunId !== c.restoreRunId ||
              p.query.packageId !== actual.run.source_package_id ||
              p.query.digest !== actual.run.digest ||
              p.contentBasis !== actual.contentBasis ||
              p.revision !== Number(control.revision)
            )
              fail();
          const a = proofs[0].payload,
            b = proofs[1].payload;
          if (
            hash(control) !==
            hash(
              expectedOriginControl(
                actor.ownerId,
                connection,
                readOriginRevocations(b.revocationsBase64).payload,
              ),
            )
          )
            fail();
          if (
            a.query.challenge === b.query.challenge ||
            a.basisHash !== b.basisHash ||
            a.revision !== b.revision ||
            a.sourceDatasetId !== b.sourceDatasetId ||
            a.sourceWriteEpoch !== b.sourceWriteEpoch ||
            a.lifecycleRevision !== b.lifecycleRevision ||
            hash(
              readOriginRevocations(a.revocationsBase64).payload
                .revokedPackages,
            ) !==
              hash(
                readOriginRevocations(b.revocationsBase64).payload
                  .revokedPackages,
              ) ||
            Date.parse(b.issuedAt) < Date.parse(a.issuedAt) ||
            Date.parse(b.expiresAt) < Date.parse(a.expiresAt) ||
            Date.parse(s.validUntil) !==
              Math.min(
                Date.parse(a.expiresAt),
                Date.parse(b.expiresAt),
                Date.parse(String(actual.run.expires_at)),
              )
          )
            fail();
          current.push(s);
        } catch (e) {
          if (!(e instanceof DomainError)) throw e;
        }
      }
      if (current.length > 1) fail("portable_seal_multiple_current");
      await gate.auth(tx);
      await requireOwnerRoute(
        tx,
        actor.ownerId,
        "pcl",
        c.writeEpoch,
        route.datasetId,
      );
      assertActivationState(before, await activationState(tx, actor.ownerId));
      gate.check();
      if (
        current[0] &&
        this.now().getTime() >= Date.parse(current[0].validUntil)
      )
        fail();
      return {
        purpose: "source_package_current_only",
        permission: "none",
        canApply: false,
        activationAvailable: false,
        currentTrust: "pending",
        ownerId: actor.ownerId,
        restoreRunId: c.restoreRunId,
        sourcePackageCurrent: current.length === 1,
        validUntil: current[0]?.validUntil ?? null,
      };
    });
  }
}
const reservationSchema = z.strictObject({
  policyVersion: z.literal("portable-origin-package-reservation-1"),
  ownerId: originSealCommandSchema.shape.connectionId,
  datasetId: originSealCommandSchema.shape.connectionId,
  command: originSealCommandSchema,
  commandHash: z.string().regex(/^[a-f0-9]{64}$/),
  startedAt: z.iso.datetime(),
});
async function sealControl(
  tx: Database,
  ownerId: string,
  instance: string,
  portabilityId: string,
) {
  const rows = (
    await tx.query<{ row: Record<string, unknown> }>(
      "SELECT to_jsonb(c) AS row FROM pcl_portability_origin_controls c WHERE owner_id=$1 AND source_instance=$2 AND source_portability_id=$3",
      [ownerId, instance, portabilityId],
    )
  ).rows;
  if (rows.length > 1) fail();
  return rows[0]?.row;
}
/** Full SQL precision across network, except the exact two authenticated negative observations and own prepared row. */
async function sealState(
  tx: Database,
  ownerId: string,
  exclude: {
    sourceInstance: string;
    sourcePortabilityId: string;
    negativeKeys: string[];
    commandKey: string;
  },
) {
  const tables = (
    await tx.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='owner_id' ORDER BY table_name",
    )
  ).rows;
  const state: Record<string, string[]> = {};
  let bytes = 0;
  for (const { table_name: table } of tables) {
    if (!/^[a-z][a-z0-9_]*$/.test(table)) fail();
    const rows = (
      await tx.query<{ row: Record<string, unknown> }>(
        `SELECT to_jsonb(a) AS row FROM ${table} a WHERE owner_id=$1 LIMIT 4097`,
        [ownerId],
      )
    ).rows.map((r) => r.row);
    bytes += Buffer.byteLength(JSON.stringify(rows));
    if (rows.length > 4096 || bytes > 8388608)
      fail("portable_seal_capacity", 413);
    state[table] = rows
      .filter(
        (r) =>
          !(
            table === "pcl_portability_origin_controls" &&
            r.source_instance === exclude.sourceInstance &&
            r.source_portability_id === exclude.sourcePortabilityId
          ) &&
          !(
            table === "pcl_portability_origin_commands" &&
            exclude.negativeKeys.includes(String(r.command_key))
          ) &&
          !(
            table === "pcl_portability_origin_seals" &&
            r.command_key === exclude.commandKey
          ),
      )
      .map((r) => hash(r))
      .sort();
  }
  for (const [name, sql] of [
    ["users", "SELECT to_jsonb(a) AS row FROM users a WHERE id=$1 LIMIT 4097"],
    [
      "sessions",
      "SELECT to_jsonb(a) AS row FROM sessions a WHERE user_id=$1 LIMIT 4097",
    ],
    [
      "tokens",
      "SELECT to_jsonb(a) AS row FROM oauth_tokens a JOIN oauth_grants g ON a.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
    ],
    [
      "codes",
      "SELECT to_jsonb(a) AS row FROM oauth_codes a JOIN oauth_grants g ON a.grant_id=g.id WHERE g.owner_id=$1 LIMIT 4097",
    ],
  ]) {
    const rows = (await tx.query<{ row: unknown }>(sql, [ownerId])).rows;
    bytes += Buffer.byteLength(JSON.stringify(rows));
    if (rows.length > 4096 || bytes > 8388608)
      fail("portable_seal_capacity", 413);
    state[name] = rows.map((r) => hash(r.row)).sort();
  }
  return hash(state);
}

export function expectedOriginControl(
  ownerId: string,
  connection: ReturnType<typeof binding>,
  p: ReturnType<typeof readOriginRevocations>["payload"],
) {
  return {
    owner_id: ownerId,
    source_instance: connection.sourceInstance,
    source_portability_id: connection.sourcePortabilityId,
    anchor_hash: hash({
      policy: "portable-origin-anchor-1",
      sourceInstance: connection.sourceInstance,
      sourcePortabilityId: connection.sourcePortabilityId,
      sourceOwnerId: connection.sourceOwnerId,
      publicKey: connection.publicKey,
    }),
    revision: p.revision,
    content_hash: hash({
      sourceInstance: p.sourceInstance,
      sourcePortabilityId: p.sourcePortabilityId,
      sourceOwnerId: p.sourceOwnerId,
      revokedPackages: p.revokedPackages,
    }),
    status: "observed",
    data: {
      sourceOwnerId: p.sourceOwnerId,
      revokedPackages: p.revokedPackages,
      observedAt: p.issuedAt,
    },
  };
}
