import { z } from "zod";
import type { PreparedActivationInput } from "./activation";
const epoch = z.number().int().min(1).max(2147483645);
export const activationLocatorSchema = z.strictObject({
  preparationRunId: z.uuid(),
  restoreRunId: z.uuid(),
  writeEpoch: epoch,
  idempotencyKey: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  originalCommandHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ActivationLocator = z.infer<typeof activationLocatorSchema>;
export const activationCandidatesInput = z.strictObject({
  runId: z.uuid(),
  maintenance: z.strictObject({ token: z.uuid(), epoch }),
});
export const activationCandidatesSchema = z
  .strictObject({
    ownerId: z.uuid(),
    datasetId: z.literal("default"),
    writeEpoch: epoch,
    preparationRunId: z.uuid(),
    checkedAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    deploymentAvailable: z.boolean(),
    permission: z.literal("none"),
    canApply: z.literal(false),
    records: z
      .array(
        z.strictObject({
          runId: z.uuid(),
          status: z.enum([
            "verified_isolated",
            "lifecycle_pending",
            "rejected",
            "cancelled",
            "expired",
            "activated",
          ]),
          createdAt: z.iso.datetime(),
          expiresAt: z.iso.datetime(),
          counts: z.record(z.string(), z.number().int().nonnegative()),
        }),
      )
      .max(32),
  })
  .superRefine((v, c) => {
    if (new Set(v.records.map((r) => r.runId)).size !== v.records.length)
      c.addIssue({ code: "custom", message: "Duplicate restore" });
  });
export type ActivationCandidates = z.infer<typeof activationCandidatesSchema>;
export const activationReceiptSchema = z.strictObject({
  activationId: z.uuid(),
  preparationRunId: z.uuid(),
  restoreRunId: z.uuid(),
  status: z.literal("activated"),
  writeEpoch: z.number().int().min(2),
  repairPolicy: z.literal("forward_only"),
  trust: z.literal("same_instance_current_control"),
  duplicate: z.boolean(),
});
export const activationLocatedSchema = z.strictObject({
  purpose: z.literal("history_locator_only"),
  permission: z.literal("none"),
  canApply: z.literal(false),
  ownerId: z.uuid(),
  locator: activationLocatorSchema,
  status: z.enum(["activation_history_found", "activation_history_not_found"]),
  requestStillMayBeInFlight: z.boolean(),
  receipt: activationReceiptSchema.nullable(),
});
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
export const sameActivationLocator = (
  a: ActivationLocator,
  b: ActivationLocator,
) =>
  JSON.stringify(canonical(activationLocatorSchema.parse(a))) ===
  JSON.stringify(canonical(activationLocatorSchema.parse(b)));
/** The original maintenance credential exists only during this in-memory digest. */
export async function activationLocatorFromCommand(
  command: PreparedActivationInput,
): Promise<ActivationLocator> {
  const parsed = activationCandidatesInput.parse({
    runId: command.preparationRunId,
    maintenance: command.maintenance,
  });
  if (
    command.acknowledgement !== "unique_truth_forward_repair_only" ||
    Object.keys(command).sort().join() !==
      [
        "acknowledgement",
        "idempotencyKey",
        "maintenance",
        "preparationRunId",
        "restoreRunId",
      ].join()
  )
    throw Error("切换命令无法准确定位。");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(canonical(command))),
  );
  return activationLocatorSchema.parse({
    preparationRunId: parsed.runId,
    restoreRunId: command.restoreRunId,
    writeEpoch: parsed.maintenance.epoch,
    idempotencyKey: command.idempotencyKey,
    originalCommandHash: Array.from(new Uint8Array(digest), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join(""),
  });
}
export function matchedActivationHistory(
  value: unknown,
  ownerId: string,
  locator: ActivationLocator,
) {
  try {
    if (new TextEncoder().encode(JSON.stringify(value)).length > 8192)
      return null;
    const r = activationLocatedSchema.parse(value),
      l = activationLocatorSchema.parse(locator);
    if (r.ownerId !== ownerId || !sameActivationLocator(r.locator, l))
      return null;
    if (r.status === "activation_history_not_found")
      return !r.receipt && r.requestStillMayBeInFlight ? r : null;
    const receipt = r.receipt;
    return receipt &&
      !r.requestStillMayBeInFlight &&
      !receipt.duplicate &&
      receipt.preparationRunId === l.preparationRunId &&
      receipt.restoreRunId === l.restoreRunId &&
      receipt.writeEpoch === l.writeEpoch + 1
      ? r
      : null;
  } catch {
    return null;
  }
}
