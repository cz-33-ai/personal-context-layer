import { z } from "zod";
import {
  storeAcceptanceAmendmentSchema,
  type StoreAcceptanceAmendment,
} from "./acceptance-amendment-store";
import {
  amendmentStoreLocatorSchema,
  amendmentStoreLocatorResponseSchema,
  type AmendmentStoreLocator,
} from "./acceptance-amendment-store-locator";
const id = amendmentStoreLocatorSchema.shape.future.shape.objectId;
export const amendmentStoreBindingSchema = z.strictObject({
  ownerId: id,
  datasetId: id,
  writeEpoch: amendmentStoreLocatorSchema.shape.writeEpoch,
});
export type AmendmentStoreBinding = z.infer<typeof amendmentStoreBindingSchema>;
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
const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a, true)) === JSON.stringify(canonical(b, true));
const sha = async (v: Uint8Array) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(v))),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
const jsonDigest = (v: unknown, locale = true) =>
  sha(new TextEncoder().encode(JSON.stringify(canonical(v, locale))));
export const sameStoreLocator = (
  a: AmendmentStoreLocator,
  b: AmendmentStoreLocator,
) =>
  same(
    amendmentStoreLocatorSchema.parse(a),
    amendmentStoreLocatorSchema.parse(b),
  );
/** Ephemeral bytes only. Returns no body, Context credential or current capability. */
export async function storeLocatorFromCommand(
  value: StoreAcceptanceAmendment,
): Promise<AmendmentStoreLocator> {
  try {
    const command = storeAcceptanceAmendmentSchema.parse(value);
    if (
      command.future.revision !== 1 ||
      new TextEncoder().encode(JSON.stringify(command)).length > 393216
    )
      throw Error();
    const decoded = atob(command.originalBase64);
    if (
      !decoded.length ||
      decoded.length > 262144 ||
      btoa(decoded) !== command.originalBase64
    )
      throw Error();
    const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0));
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return amendmentStoreLocatorSchema.parse({
      scope: command.input.scope,
      writeEpoch: command.input.writeEpoch,
      future: command.future,
      idempotencyKey: command.idempotencyKey,
      originalCommandHash: await jsonDigest(command),
      originalDigest: await sha(bytes),
    });
  } catch {
    throw Error("完整材料或原保存命令无法准确定位，未保存待核对记录。");
  }
}
/** Historical result correlation only. Expired stored windows never become current trust. */
export async function matchedStoreLocator(
  value: unknown,
  binding: AmendmentStoreBinding,
  locator: AmendmentStoreLocator,
) {
  try {
    const b = amendmentStoreBindingSchema.parse(binding),
      c = amendmentStoreLocatorSchema.parse(locator);
    if (
      c.writeEpoch !== b.writeEpoch ||
      new TextEncoder().encode(JSON.stringify(value)).length > 8192
    )
      return null;
    const parsed = amendmentStoreLocatorResponseSchema.safeParse(value);
    if (!parsed.success) return null;
    const r = parsed.data;
    if (
      !same(
        {
          ownerId: r.ownerId,
          datasetId: r.datasetId,
          writeEpoch: r.writeEpoch,
        },
        b,
      ) ||
      !same(r.locator, c)
    )
      return null;
    const window = Date.parse(r.validUntil) - Date.parse(r.checkedAt);
    if (window <= 0 || window > 10000) return null;
    if (r.status !== "history_not_found") {
      if (
        !z.uuid().safeParse(r.sourceId.slice("amsource_".length)).success ||
        r.historyKey !==
          (await jsonDigest(
            {
              policyVersion: "acceptance-amendment-material-history-1",
              scope: c.scope,
              futureId: c.future.objectId,
              successorRevision: 2,
            },
            false,
          ))
      )
        return null;
      if (r.status === "history_found") {
        const stored =
          Date.parse(r.storedValidUntil) - Date.parse(r.storedVerifiedAt);
        if (stored <= 0 || stored > 10000) return null;
      }
    }
    return r;
  } catch {
    return null;
  }
}
