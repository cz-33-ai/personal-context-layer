import { z } from "zod";
import {
  amendmentMaterialEnvelopeSchema,
  amendmentStoredRecordSchema,
} from "./acceptance-amendment-material-wire";
import {
  amendmentMaterialsResponseSchema,
  amendmentConsumptionResponseSchema,
  type AmendmentMaterialChoice,
} from "./acceptance-amendment-workbench";
import {
  consumeAcceptanceAmendmentSchema,
  type ConsumeAcceptanceAmendment,
} from "./acceptance-amendment-consumption";
import {
  storeAcceptanceAmendmentSchema,
  type StoreAcceptanceAmendment,
} from "./acceptance-amendment-store";
import {
  storeLocatorFromCommand,
  type AmendmentStoreBinding,
} from "./acceptance-amendment-store-client";
import type { AmendmentStoreLocator } from "./acceptance-amendment-store-locator";
import type {
  AcceptanceSupportOriginal,
  AcceptanceSupportChoice,
} from "./acceptance-support";
import { currentSupportOriginal } from "./acceptance-support-review";
import {
  sameAmendedValue,
  amendedReadWindow,
} from "./acceptance-amendment-support-client";
export const sameConsumptionCommand = (
  a: ConsumeAcceptanceAmendment,
  b: ConsumeAcceptanceAmendment,
) =>
  sameAmendedValue(
    consumeAcceptanceAmendmentSchema.parse(a),
    consumeAcceptanceAmendmentSchema.parse(b),
  );
const canonical = (v: unknown, locale = false): unknown =>
  Array.isArray(v)
    ? v.map((x) => canonical(x, locale))
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) =>
              locale ? a.localeCompare(b) : a < b ? -1 : a > b ? 1 : 0,
            )
            .map(([k, x]) => [k, canonical(x, locale)]),
        )
      : v;
const sha = async (bytes: Uint8Array) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)),
    ),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
const hash = async (v: unknown, locale = false) =>
  sha(new TextEncoder().encode(JSON.stringify(canonical(v, locale))));
const invalid = (): never => {
  throw Error("完整材料与所选事项无法准确对照，请重新读取。");
};
export function amendmentFileBytes(bytes: Uint8Array) {
  try {
    if (
      !bytes.length ||
      bytes.length > 262144 ||
      (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191)
    )
      return invalid();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      parsed: unknown = JSON.parse(text),
      stack: [unknown, number][] = [[parsed, 0]];
    while (stack.length) {
      const [v, d] = stack.pop()!;
      if (d > 32) return invalid();
      if (v && typeof v === "object")
        for (const x of Object.values(v)) stack.push([x, d + 1]);
    }
    if (JSON.stringify(canonical(parsed)) !== text) return invalid();
    const material = amendmentMaterialEnvelopeSchema.parse(parsed);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { material, originalBase64: btoa(binary), text };
  } catch {
    return invalid();
  }
}
export type AmendmentFile = ReturnType<typeof amendmentFileBytes>;
/** Display comparison only. Signatures and current authority are rechecked independently by the server. */
export function amendmentMatchesOriginal(
  file: AmendmentFile,
  binding: AmendmentStoreBinding,
  original: AcceptanceSupportOriginal,
) {
  try {
    const p = file.material.payload,
      o = original.comparison,
      old = p.originalEffect as Record<string, unknown>;
    if (
      p.ownerId !== binding.ownerId ||
      p.datasetId !== binding.datasetId ||
      p.scope !== o.input.scope ||
      !sameAmendedValue(p.future, { objectId: o.future.id, revision: 1 }) ||
      o.future.revision !== 1 ||
      !sameAmendedValue(p.successor, { objectId: o.future.id, revision: 2 }) ||
      old.originalBase64 !== o.originalBase64 ||
      old.originalDigest !== o.originalDigest ||
      old.sourceId !== o.sourceId ||
      !sameAmendedValue(old.sources, o.sources)
    )
      return false;
    for (const key of [
      "original",
      "event",
      "future",
      "member",
      "originalResponsible",
      "differentDecision",
    ] as const) {
      const { superseded, dependenciesValid, ...snapshot } = o[key];
      void superseded;
      void dependenciesValid;
      if (!sameAmendedValue(snapshot, old[key])) return false;
    }
    const authorizer = old.authorizer as {
        id?: string;
        revision?: number;
        scope?: string;
        payload?: { kind?: string; entityType?: string };
      },
      holder = p.parties.find((x) => x.role === "obligation_holder_consent")!,
      authority = p.parties.find((x) => x.role === "authorize_terms_change")!;
    if (
      !authorizer ||
      authorizer.scope !== p.scope ||
      authorizer.payload?.kind !== "entity" ||
      authorizer.payload.entityType !== "person" ||
      !sameAmendedValue(authority.member, {
        objectId: authorizer.id,
        revision: authorizer.revision,
      }) ||
      (holder.principalId === authority.principalId) !==
        sameAmendedValue(holder.member, authority.member)
    )
      return false;
    for (const party of p.parties) {
      const proof = file.material.consentSignatures.find(
        (x) => x.role === party.role,
      );
      if (
        !proof ||
        proof.principalId !== party.principalId ||
        proof.keyId !== party.keyId ||
        !sameAmendedValue(proof.member, party.member)
      )
        return false;
    }
    if (o.future.payload.kind !== "future_item" || !o.future.payload.terms)
      return false;
    const f = o.future.payload,
      business = {
        subject: f.subject,
        value: f.value,
        dueAt: f.dueAt,
        terms: structuredClone(o.future.payload.terms),
      };
    const seen = new Set();
    for (const c of p.changes) {
      if (seen.has(c.field) || sameAmendedValue(c.expected, c.proposed))
        return false;
      seen.add(c.field);
      const expected =
        c.field === "dueAt"
          ? f.dueAt
          : o.future.payload.terms[
              c.field as "deliverable" | "completionCriterion"
            ];
      if (!sameAmendedValue(c.expected, expected)) return false;
      if (c.field === "dueAt") {
        if (
          typeof c.proposed !== "string" ||
          !z.iso.datetime({ offset: true }).safeParse(c.proposed).success ||
          (typeof c.expected === "string" &&
            Date.parse(c.expected) === Date.parse(c.proposed))
        )
          return false;
        business.dueAt = c.proposed;
        business.terms.time = null;
      } else if (c.field === "deliverable" || c.field === "completionCriterion")
        business.terms[c.field] = c.proposed;
      else return false;
    }
    return (
      sameAmendedValue(p.proposedBusiness, business) &&
      p.parties.some(
        (x) =>
          x.role === "obligation_holder_consent" &&
          sameAmendedValue(x.member, {
            objectId: o.member.id,
            revision: o.member.revision,
          }),
      )
    );
  } catch {
    return false;
  }
}
export function matchedMaterials(
  value: unknown,
  binding: AmendmentStoreBinding,
  request: {
    input: ConsumeAcceptanceAmendment["input"];
    future: ConsumeAcceptanceAmendment["future"];
  },
  now: number,
) {
  const parsed = amendmentMaterialsResponseSchema.safeParse(value);
  if (!parsed.success) return null;
  const r = parsed.data;
  if (
    new TextEncoder().encode(JSON.stringify(value)).length > 65536 ||
    !sameAmendedValue(
      { ownerId: r.ownerId, datasetId: r.datasetId, writeEpoch: r.writeEpoch },
      binding,
    ) ||
    !sameAmendedValue({ input: r.input, future: r.future }, request) ||
    !amendedReadWindow(r, now) ||
    r.materials.length > 1 ||
    new Set(r.materials.map((x) => x.sourceId)).size !== r.materials.length ||
    (r.materialState === "stored") !== (r.materials.length === 1)
  )
    return null;
  return r;
}
const storedGet = z.strictObject({
  policyVersion: z.literal("acceptance-amendment-storage-1"),
  purpose: z.literal("amendment_material_history_only"),
  status: z.literal("historical_material"),
  permission: z.literal("none"),
  canApply: z.literal(false),
  sourceId: consumeAcceptanceAmendmentSchema.shape.sourceId,
  qualificationRegistered: z.literal(false),
  effectWriteImplemented: z.literal(false),
  materialStored: z.literal(false),
  requestStillMayBeInFlight: z.literal(false),
  currentTrust: z.literal("pending"),
  data: amendmentStoredRecordSchema,
});
export async function matchedStoredMaterial(
  value: unknown,
  binding: AmendmentStoreBinding,
  original: AcceptanceSupportOriginal,
  choice: AmendmentMaterialChoice,
) {
  try {
    if (new TextEncoder().encode(JSON.stringify(value)).length > 1048576)
      return null;
    const r = storedGet.parse(value),
      d = r.data;
    if (
      r.sourceId !== choice.sourceId ||
      d.originalDigest !== choice.originalDigest ||
      d.payloadDigest !== choice.payloadDigest ||
      d.verifiedAt !== choice.storedVerifiedAt ||
      d.validUntil !== choice.storedValidUntil
    )
      return null;
    const bytes = Uint8Array.from(atob(d.originalBase64), (c) =>
        c.charCodeAt(0),
      ),
      file = amendmentFileBytes(bytes);
    if (
      file.originalBase64 !== d.originalBase64 ||
      (await sha(bytes)) !== choice.originalDigest ||
      (await hash(file.material.payload)) !== choice.payloadDigest ||
      !amendmentMatchesOriginal(file, binding, original)
    )
      return null;
    const p = file.material.payload;
    if (
      choice.historyKey !==
      (await hash({
        policyVersion: "acceptance-amendment-material-history-1",
        scope: p.scope,
        futureId: p.future.objectId,
        successorRevision: 2,
      }))
    )
      return null;
    return file;
  } catch {
    return null;
  }
}
export async function matchedConsumption(
  value: unknown,
  binding: AmendmentStoreBinding,
  command: ConsumeAcceptanceAmendment,
) {
  try {
    const c = consumeAcceptanceAmendmentSchema.parse(command),
      parsed = amendmentConsumptionResponseSchema.safeParse(value);
    if (
      !parsed.success ||
      new TextEncoder().encode(JSON.stringify(value)).length > 8192
    )
      return null;
    const r = parsed.data;
    if (
      !sameAmendedValue(
        {
          ownerId: r.ownerId,
          datasetId: r.datasetId,
          writeEpoch: r.writeEpoch,
        },
        binding,
      ) ||
      c.input.writeEpoch !== binding.writeEpoch ||
      r.commandHash !== (await hash(c, true)) ||
      !sameAmendedValue(r.commandFuture, c.future) ||
      r.commandSourceId !== c.sourceId
    )
      return null;
    if (
      r.status !== "history_not_found" &&
      (r.sourceId !== c.sourceId ||
        r.future.objectId !== c.future.objectId ||
        r.future.revision !== 2 ||
        r.evidence.revision !== 1)
    )
      return null;
    return r;
  } catch {
    return null;
  }
}
/** These are the only write dispatch gates. A failed durable exact readback never sends a write. */
export async function sendAmendmentStore(
  command: StoreAcceptanceAmendment,
  remember: (locator: AmendmentStoreLocator) => unknown,
  assertCurrent: () => void,
  send: (command: StoreAcceptanceAmendment) => Promise<unknown>,
) {
  const c = storeAcceptanceAmendmentSchema.parse(command),
    locator = await storeLocatorFromCommand(c);
  assertCurrent();
  remember(locator);
  assertCurrent();
  return { locator, response: await send(c) };
}
export async function sendAmendmentConsumption(
  command: ConsumeAcceptanceAmendment,
  remember: (command: ConsumeAcceptanceAmendment) => unknown,
  assertCurrent: () => void,
  send: (command: ConsumeAcceptanceAmendment) => Promise<unknown>,
) {
  const c = consumeAcceptanceAmendmentSchema.parse(command);
  assertCurrent();
  remember(c);
  assertCurrent();
  return send(c);
}

/** Original signed bytes are checked before rendering, never promoted to current authority. */
export async function matchedAmendmentOriginal(
  value: unknown,
  binding: AmendmentStoreBinding,
  input: ConsumeAcceptanceAmendment["input"],
  choice: AcceptanceSupportChoice,
) {
  try {
    const r = value as AcceptanceSupportOriginal;
    if (
      new TextEncoder().encode(JSON.stringify(value)).length > 262144 ||
      !currentSupportOriginal(r, input, choice) ||
      input.writeEpoch !== binding.writeEpoch
    )
      return null;
    const o = r.comparison,
      raw = atob(o.originalBase64);
    if (!raw.length || raw.length > 16384 || btoa(raw) !== o.originalBase64)
      return null;
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0)),
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      parsed = JSON.parse(text) as {
        payload?: {
          ownerId?: string;
          scope?: string;
          target?: unknown;
          member?: unknown;
        };
      };
    if (
      (await sha(bytes)) !== o.originalDigest ||
      parsed.payload?.ownerId !== binding.ownerId ||
      parsed.payload.scope !== input.scope ||
      !sameAmendedValue(parsed.payload.target, input.target) ||
      !sameAmendedValue(parsed.payload.member, input.member)
    )
      return null;
    if (
      [
        o.original,
        o.future,
        o.event,
        o.member,
        o.differentDecision,
        o.originalResponsible,
      ].some((m) => m.scope !== input.scope)
    )
      return null;
    return r;
  } catch {
    return null;
  }
}
