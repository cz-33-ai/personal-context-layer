import { z } from "zod";
import type { MemoryRecord } from "../../shared/context-layer";
import {
  taskFieldLabels,
  type TaskField,
  type TaskAssessment,
} from "../../shared/task-requirements";
const ref = z.strictObject({
  objectId: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:.-]+$/),
  revision: z.number().int().min(1).max(2147483647),
});
export const futureTaskRequirementsSchema = z
  .array(
    z.strictObject({
      target: ref,
      fields: z
        .array(
          z.enum(Object.keys(taskFieldLabels) as [TaskField, ...TaskField[]]),
        )
        .min(1)
        .max(9)
        .refine((fields) => new Set(fields).size === fields.length),
    }),
  )
  .min(1)
  .max(16)
  .refine(
    (items) =>
      new Set(items.map((i) => i.target.objectId)).size === items.length,
  );
export function missingTaskFields(
  record: MemoryRecord,
  fields: TaskField[],
): TaskAssessment["checks"][number]["missing"] {
  const payload = record.payload;
  if (
    !record.dependenciesValid ||
    record.superseded ||
    payload.kind !== "future_item" ||
    payload.status !== "open" ||
    !payload.terms
  )
    return [{ field: "target", reason: "target_unavailable" }];
  const terms = payload.terms;
  const member =
    terms.responsible.entity?.type === "member_ref" &&
    terms.responsible.attribution !== "unresolved";
  const round = terms.occurrenceStatus !== "unresolved";
  const personal = Boolean(
    member &&
    !terms.responsible.basis &&
    terms.responsible.attribution === "self" &&
    round &&
    ["plan", "intention"].includes(terms.strength) &&
    terms.changeAuthority === "self",
  );
  const met: Record<TaskField, boolean> = {
    responsibility: Boolean(member),
    occurrence: round,
    strength: terms.strength !== "unresolved",
    deadline: terms.time?.status === "resolved",
    completion_criterion: Boolean(terms.completionCriterion?.trim()),
    completion_evidence: Boolean(
      terms.completionEvidence && terms.completionEvidence !== "unresolved",
    ),
    change_authority: terms.changeAuthority !== "unresolved",
    self_change: personal,
    self_completion:
      personal &&
      Boolean(terms.completionCriterion?.trim()) &&
      terms.completionEvidence === "user_report",
  };
  return fields
    .filter((f) => !met[f])
    .map((field) => ({
      field,
      reason:
        field === "self_change" || field === "self_completion"
          ? "self_authority_unavailable"
          : "field_unresolved",
    }));
}
export const unassessedTask = (): TaskAssessment => ({
  policyVersion: "explicit-future-fields-1",
  status: "not_evaluated",
  permission: "none",
  blockers: [],
  checks: [],
});
export function boundTaskAssessment(
  assessment: TaskAssessment,
  complete: boolean,
  usable: boolean,
): TaskAssessment {
  const blockers: TaskAssessment["blockers"] = [
    ...(!complete ? ["query_incomplete" as const] : []),
    ...(!usable ? ["content_unavailable" as const] : []),
  ];
  return {
    ...assessment,
    checks: blockers.length
      ? assessment.checks.map((c) =>
          complete && c.missing.length
            ? c
            : {
                ...c,
                missing: [
                  {
                    field: "target" as const,
                    reason: complete
                      ? ("content_unavailable" as const)
                      : ("query_incomplete" as const),
                  },
                ],
              },
        )
      : assessment.checks,
    blockers,
    status:
      assessment.status === "not_evaluated"
        ? "not_evaluated"
        : blockers.length || assessment.checks.some((c) => c.missing.length)
          ? "blocked"
          : "meets_declared_requirements",
  };
}
