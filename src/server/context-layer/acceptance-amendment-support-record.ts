import { z } from "zod";
import { DomainError } from "../core";
import { hash } from "./common";
import { registerAmendedAcceptanceSupportSchema } from "../../shared/acceptance-amendment-support";
import {
  validateAcceptanceAmendmentRecord,
  type AcceptanceAmendmentRecord,
} from "./acceptance-amendment-record";
import {
  readAcceptanceAmendmentMaterial,
  type AcceptanceAmendmentContext,
} from "./acceptance-amendment-material";
import { readHandoverBusinessReceipt } from "./handover-business-evidence";
import {
  amendmentControlQuery,
  amendmentControlKey,
  amendmentControlContent,
  amendmentControlVersion,
  readAmendmentControlEnvelope,
  amendmentSnapshot,
} from "./acceptance-amendment-controls";
import type { AmendmentEffectSource } from "./acceptance-amendment-evidence-schema";
const text = z.string().min(1).max(2048),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  time = z.iso.datetime({ offset: true }).max(40);
export const amendedSupportDataSchema = z.strictObject({
  policyVersion: z.literal("acceptance-amendment-support-1"),
  request: registerAmendedAcceptanceSupportSchema.extend({
    input: registerAmendedAcceptanceSupportSchema.shape.input.omit({
      context: true,
    }),
  }),
  commandDigest: digest,
  sourceId: text,
  historyKey: digest,
  eventId: text,
  originalDigest: digest,
  payloadDigest: digest,
  storedRecordDigest: digest,
  consumedRecordDigest: digest,
  connection: z.strictObject({
    connectionId: text,
    issuerId: text,
    baseUrl: text,
    controlPublicKey: text,
  }),
  rounds: z
    .array(
      z.strictObject({
        authority: z.string().min(1).max(87384),
        lifecycle: z.string().min(1).max(87384),
      }),
    )
    .length(2),
  startedAt: time,
  verifiedAt: time,
  registeredAt: time,
  validUntil: time,
  historicalContext: z.strictObject({
    scope: text,
    queryComplete: z.literal(true),
    selectedRefs: z
      .array(
        z.strictObject({
          objectId: text,
          revision: z.number().int().positive(),
        }),
      )
      .max(1000),
    asOf: time,
    expiresAt: time,
  }),
});
export type AmendedSupportData = z.infer<typeof amendedSupportDataSchema>;
export function amendedSupportBinding(
  binding: AcceptanceAmendmentContext,
  context: AmendedSupportData["historicalContext"],
): AcceptanceAmendmentContext {
  return {
    ...binding,
    context: {
      ...context,
      contextId: "amendment_support_history",
      freshnessToken: "historical_not_current",
      freshness: "current",
    },
    original: {
      ...binding.original,
      comparison: {
        ...binding.original.comparison,
        input: {
          ...binding.original.comparison.input,
          context: {
            contextId: "amendment_support_history",
            freshnessToken: "historical_not_current",
          },
        },
      },
    },
  };
}
/** Independent support protocol. Reuses signature verification without changing any saved consumption frame. */
export function validateAmendedSupportRecord(
  value: unknown,
  binding: AcceptanceAmendmentContext,
  raw: AcceptanceAmendmentRecord,
) {
  try {
    const encoded = JSON.stringify(value);
    if (Buffer.byteLength(encoded) > 1048576) throw Error();
    const d = amendedSupportDataSchema.parse(value),
      b = amendedSupportBinding(binding, d.historicalContext),
      payload = readAcceptanceAmendmentMaterial(
        Buffer.from(raw.originalBase64, "base64"),
      ).payload,
      query = amendmentControlQuery(payload),
      started = Date.parse(d.startedAt),
      verified = Date.parse(d.verifiedAt),
      registered = Date.parse(d.registeredAt),
      old = readHandoverBusinessReceipt(
        Buffer.from(b.original.comparison.originalBase64, "base64"),
      ).receipt.payload,
      first = d.rounds[0],
      roots = (["authority", "lifecycle"] as const).map(
        (plane) =>
          readAmendmentControlEnvelope(Buffer.from(first[plane], "base64"))
            .payload,
      ),
      until = Math.min(
        Date.parse(d.historicalContext.expiresAt),
        Date.parse(payload.expiresAt),
        Date.parse(old.expiresAt),
        ...roots.map((r) => Date.parse(r.expiresAt)),
      );
    if (
      registered < verified ||
      registered >= started + 10000 ||
      verified < started ||
      d.validUntil !== new Date(until).toISOString() ||
      registered >= until ||
      d.request.future.objectId !== query.future.objectId ||
      d.request.future.revision !== 2 ||
      d.request.input.scope !== query.scope ||
      hash(d.request.input.target) !==
        hash({
          objectId: b.original.comparison.original.id,
          revision: b.original.comparison.original.revision,
        }) ||
      hash(d.request.input.member) !==
        hash({
          objectId: b.original.comparison.member.id,
          revision: b.original.comparison.member.revision,
        }) ||
      d.originalDigest !== raw.originalDigest ||
      d.payloadDigest !== raw.payloadDigest
    )
      throw Error();
    // This temporary 10-second signature frame is never stored and cannot renew the original consumption.
    validateAcceptanceAmendmentRecord(
      {
        policyVersion: "acceptance-amendment-source-1",
        qualification: "snapshot_description_only",
        originalBase64: raw.originalBase64,
        originalDigest: d.originalDigest,
        payloadDigest: d.payloadDigest,
        connection: d.connection,
        rounds: d.rounds,
        startedAt: d.startedAt,
        verifiedAt: d.verifiedAt,
        validUntil: new Date(Math.min(started + 10000, until)).toISOString(),
        historicalContext: d.historicalContext,
      },
      b,
    );
    const anchor = hash({
      policyVersion: "acceptance-amendment-control-1",
      ...d.connection,
    });
    const controls = Object.fromEntries(
      (["authority", "lifecycle"] as const).map((plane) => {
        const root = readAmendmentControlEnvelope(
          Buffer.from(d.rounds[1][plane], "base64"),
        ).payload;
        return [
          plane,
          {
            key: amendmentControlKey(query),
            anchor,
            version: amendmentControlVersion(
              amendmentSnapshot(plane, root.data),
            ),
            digest: amendmentControlContent(
              amendmentSnapshot(plane, root.data),
            ),
            checkedAt: root.issuedAt,
            validUntil: root.expiresAt,
          },
        ];
      }),
    ) as AmendmentEffectSource["controls"];
    return { data: d, binding: b, query, controls };
  } catch {
    throw new DomainError(
      409,
      "修订后的新支撑记录不完整。",
      "amended_support_record_invalid",
    );
  }
}

/** The full command hash is kept, while the active Context credential is never copied into proof storage. */
export function amendedSupportCommandMetadata(
  command: import("../../shared/acceptance-amendment-support").RegisterAmendedAcceptanceSupport,
) {
  const { context: _context, ...input } = command.input;
  void _context;
  return { ...command, input };
}
