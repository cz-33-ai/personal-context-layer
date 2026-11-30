import { z } from "zod";
import {
  amendedSupportChoicesResponseSchema,
  amendedSupportOriginalResponseSchema,
  AMENDED_SUPPORT_CHOICES_BYTES,
  AMENDED_SUPPORT_ORIGINAL_BYTES,
  type AmendedSupportChoicesResponse,
  type AmendedSupportOriginalResponse,
} from "./acceptance-amendment-support-workbench";
import {
  registerAmendedAcceptanceSupportSchema,
  type RegisterAmendedAcceptanceSupport,
} from "./acceptance-amendment-support";

const command = registerAmendedAcceptanceSupportSchema;
export const amendedSupportClientBindingSchema = z.strictObject({
  ownerId: command.shape.future.shape.objectId,
  datasetId: command.shape.future.shape.objectId,
  writeEpoch: command.shape.input.shape.writeEpoch,
});
export type AmendedSupportClientBinding = z.infer<
  typeof amendedSupportClientBindingSchema
>;
const canonical = (v: unknown, locale: boolean): unknown => {
  if (Array.isArray(v)) return v.map((x) => canonical(x, locale));
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) =>
          locale ? a.localeCompare(b) : a < b ? -1 : a > b ? 1 : 0,
        )
        .map(([k, x]) => [k, canonical(x, locale)]),
    );
  return v;
};
export const sameAmendedValue = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a, true)) === JSON.stringify(canonical(b, true));
const bytes = (s: string) => new TextEncoder().encode(s).length;
async function sha(data: Uint8Array) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(data))),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
}
export const amendedSupportCommandHash = (
  v: RegisterAmendedAcceptanceSupport,
) =>
  sha(
    new TextEncoder().encode(JSON.stringify(canonical(command.parse(v), true))),
  );
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw Error("对照数据不完整。");
  return v as Record<string, unknown>;
};
const reference = (v: { id: string; revision: number }) => ({
  objectId: v.id,
  revision: v.revision,
});
export function amendedReadWindow(
  r: { checkedAt: string; validUntil: string },
  now: number,
) {
  const start = Date.parse(r.checkedAt),
    end = Date.parse(r.validUntil);
  return (
    Number.isFinite(now) &&
    start <= now &&
    now < end &&
    end > start &&
    end - start <= 10000
  );
}
function boundary(
  r: AmendedSupportChoicesResponse | AmendedSupportOriginalResponse,
  binding: AmendedSupportClientBinding,
  input: RegisterAmendedAcceptanceSupport["input"],
  now: number,
) {
  return (
    sameAmendedValue(
      { ownerId: r.ownerId, datasetId: r.datasetId, writeEpoch: r.writeEpoch },
      binding,
    ) &&
    input.writeEpoch === binding.writeEpoch &&
    sameAmendedValue(r.input, input) &&
    amendedReadWindow(r, now)
  );
}
export function currentAmendedChoices(
  value: unknown,
  binding: AmendedSupportClientBinding,
  input: RegisterAmendedAcceptanceSupport["input"],
  now: number,
): AmendedSupportChoicesResponse | null {
  const p = amendedSupportChoicesResponseSchema.safeParse(value);
  if (
    !p.success ||
    !boundary(p.data, binding, input, now) ||
    bytes(JSON.stringify(value)) > AMENDED_SUPPORT_CHOICES_BYTES
  )
    return null;
  const effects = p.data.effects;
  for (const key of ["future", "event", "sourceId", "historyKey"] as const)
    if (
      new Set(effects.map((x) => JSON.stringify(x[key]))).size !==
      effects.length
    )
      return null;
  if (
    effects.some(
      (x) =>
        x.event.revision !== 1 ||
        Date.parse(x.firstEvidenceWindow.validUntil) <=
          Date.parse(x.firstEvidenceWindow.observedAt),
    )
  )
    return null;
  return p.data;
}
export function amendedOriginalText(base64: string): string {
  const raw = atob(base64);
  if (raw.length > 262144 || btoa(raw) !== base64)
    throw Error("缺少完整签名正文。");
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(raw, (x) => x.charCodeAt(0)),
  );
}
/** Display correlation only. No browser check can grant current role or write authority. */
export async function currentAmendedOriginal(
  value: unknown,
  binding: AmendedSupportClientBinding,
  input: RegisterAmendedAcceptanceSupport["input"],
  choice: AmendedSupportChoicesResponse["effects"][number],
  now: number,
): Promise<AmendedSupportOriginalResponse | null> {
  try {
    const p = amendedSupportOriginalResponseSchema.safeParse(value);
    if (
      !p.success ||
      !boundary(p.data, binding, input, now) ||
      bytes(JSON.stringify(value)) > AMENDED_SUPPORT_ORIGINAL_BYTES
    )
      return null;
    const r = p.data,
      records = r.records;
    if (
      !sameAmendedValue(r.future, choice.future) ||
      !sameAmendedValue(r.event, choice.event) ||
      r.sourceId !== choice.sourceId ||
      r.historyKey !== choice.historyKey ||
      !sameAmendedValue(reference(records.future), r.future) ||
      !sameAmendedValue(reference(records.event), r.event) ||
      records.prior.id !== r.future.objectId ||
      records.prior.revision !== 1 ||
      !sameAmendedValue(reference(records.original), input.target) ||
      !sameAmendedValue(reference(records.member), input.member) ||
      Object.values(records).some((x) => x.scope !== input.scope)
    )
      return null;
    for (const signed of [r.originalAcceptance, r.amendment]) {
      const text = amendedOriginalText(signed.originalBase64);
      if ((await sha(new TextEncoder().encode(text))) !== signed.originalDigest)
        return null;
    }
    const amendment = object(
        JSON.parse(amendedOriginalText(r.amendment.originalBase64)),
      ),
      payload = object(amendment.payload),
      original = object(payload.originalEffect);
    if (
      payload.policyVersion !== "acceptance-terms-amendment-evidence-1" ||
      payload.effect !== "amend_same_holder_terms" ||
      payload.ownerId !== binding.ownerId ||
      payload.datasetId !== binding.datasetId ||
      payload.scope !== input.scope ||
      !sameAmendedValue(payload.future, reference(records.prior)) ||
      !sameAmendedValue(payload.successor, r.future) ||
      payload.effectiveAt !== choice.effectiveAt ||
      original.originalBase64 !== r.originalAcceptance.originalBase64 ||
      original.originalDigest !== r.originalAcceptance.originalDigest ||
      !sameAmendedValue(original.sources, r.sources)
    )
      return null;
    const historical = {
      original: records.original,
      event: records.acceptanceEvent,
      future: records.prior,
      member: records.member,
      originalResponsible: records.originalResponsible,
      differentDecision: records.differentDecision,
      authorizer: records.authorizer,
    };
    for (const [key, record] of Object.entries(historical)) {
      const { dependenciesValid, superseded, ...snapshot } = record;
      void dependenciesValid;
      void superseded;
      if (!sameAmendedValue(snapshot, original[key])) return null;
    }
    const evidence = object(records.event.sourceEvidence?.[0]);
    if (
      records.event.sourceEvidence?.length !== 1 ||
      evidence.kind !== "acceptance_amendment_source" ||
      evidence.sourceId !== r.sourceId ||
      evidence.historyKey !== r.historyKey ||
      evidence.originalDigest !== r.amendment.originalDigest ||
      evidence.payloadDigest !==
        (await sha(
          new TextEncoder().encode(JSON.stringify(canonical(payload, false))),
        )) ||
      !sameAmendedValue(evidence.target, input.target) ||
      !sameAmendedValue(evidence.member, input.member) ||
      evidence.observedAt !== choice.firstEvidenceWindow.observedAt ||
      evidence.validUntil !== choice.firstEvidenceWindow.validUntil
    )
      return null;
    const query = object(evidence.query);
    if (
      query.ownerId !== binding.ownerId ||
      query.datasetId !== binding.datasetId ||
      query.scope !== input.scope ||
      !sameAmendedValue(query.successor, r.future)
    )
      return null;
    const oldSource = object(records.acceptanceEvent.sourceEvidence?.[0]);
    if (
      oldSource.kind !== "business_source" ||
      oldSource.sourceId !== original.sourceId ||
      oldSource.originalDigest !== r.originalAcceptance.originalDigest ||
      oldSource.acceptedAt !== choice.acceptedAt
    )
      return null;
    const prior = object(records.prior.payload),
      future = object(records.future.payload),
      amendmentMeta = object(future.amendment),
      proposed = object(payload.proposedBusiness);
    if (
      prior.kind !== "future_item" ||
      future.kind !== "future_item" ||
      !sameAmendedValue(amendmentMeta.prior, reference(records.prior)) ||
      !sameAmendedValue(amendmentMeta.evidence, r.event) ||
      amendmentMeta.sourceId !== r.sourceId ||
      amendmentMeta.historyKey !== r.historyKey ||
      amendmentMeta.effectiveAt !== payload.effectiveAt ||
      amendmentMeta.independentBusinessFactVerification !== false ||
      proposed.subject !== prior.subject ||
      proposed.value !== prior.value ||
      !sameAmendedValue(future, {
        ...prior,
        dueAt: proposed.dueAt,
        terms: proposed.terms,
        amendment: amendmentMeta,
      })
    )
      return null;
    return r;
  } catch {
    return null;
  }
}
export const amendedSupportRegistrationResponseSchema = z.strictObject({
  ...amendedSupportClientBindingSchema.shape,
  policyVersion: z.literal("acceptance-amendment-support-1"),
  purpose: z.enum([
    "amended_effect_current_support_only",
    "history_locator_only",
  ]),
  status: z.enum([
    "registered",
    "history_found",
    "deleted",
    "history_not_found",
  ]),
  supportId: z.string().optional(),
  commandHash: z.string().regex(/^[a-f0-9]{64}$/),
  future: command.shape.future,
  sourceId: z.string().optional(),
  historyKey: z.string().optional(),
  eventId: z.string().optional(),
  registeredAt: z.iso.datetime({ offset: true }).optional(),
  validUntil: z.iso.datetime({ offset: true }).optional(),
  permission: z.literal("none"),
  canApply: z.literal(false),
  currentTermsInstalled: z.literal(false),
  qualificationRegistered: z.boolean(),
  requestStillMayBeInFlight: z.boolean(),
});
export type AmendedSupportRegistrationResponse = z.infer<
  typeof amendedSupportRegistrationResponseSchema
>;
export async function matchedAmendedRegistration(
  value: unknown,
  binding: AmendedSupportClientBinding,
  original: RegisterAmendedAcceptanceSupport,
  mode: "register" | "history",
) {
  const parsed = amendedSupportRegistrationResponseSchema.safeParse(value);
  if (!parsed.success) return null;
  const r = parsed.data;
  if (
    !sameAmendedValue(
      { ownerId: r.ownerId, datasetId: r.datasetId, writeEpoch: r.writeEpoch },
      binding,
    ) ||
    original.input.writeEpoch !== binding.writeEpoch ||
    r.commandHash !== (await amendedSupportCommandHash(original)) ||
    !sameAmendedValue(r.future, original.future) ||
    r.purpose !==
      (r.status === "registered"
        ? "amended_effect_current_support_only"
        : "history_locator_only") ||
    r.qualificationRegistered !== (r.status === "registered") ||
    r.requestStillMayBeInFlight !== (r.status === "history_not_found") ||
    (mode === "history" && r.status === "registered")
  )
    return null;
  if (r.status === "history_not_found")
    return !r.supportId &&
      !r.sourceId &&
      !r.historyKey &&
      !r.eventId &&
      !r.registeredAt &&
      !r.validUntil
      ? r
      : null;
  if (
    !/^amended_support_[0-9a-f-]{36}$/.test(r.supportId ?? "") ||
    !/^amsource_[0-9a-f-]{36}$/.test(r.sourceId ?? "") ||
    !/^[a-f0-9]{64}$/.test(r.historyKey ?? "") ||
    !/^mem_[0-9a-f-]{36}$/.test(r.eventId ?? "")
  )
    return null;
  if (r.status === "deleted")
    return !r.registeredAt && !r.validUntil ? r : null;
  const start = Date.parse(r.registeredAt ?? ""),
    end = Date.parse(r.validUntil ?? "");
  return Number.isFinite(start) && end > start && end - start <= 30000
    ? r
    : null;
}
