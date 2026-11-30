import { z } from "zod";
import type { TextUnderstanding } from "../../shared/text-understanding";
import { DomainError } from "../core";
const nonempty = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((s) => !!s.trim());
const evidence = z.strictObject({ quote: nonempty(12000) });
const field = z.strictObject({ text: nonempty(3000), evidence });
const future = z.strictObject({
  intent: z.enum(["arrangement", "change", "unclear"]),
  evidence,
  project: field.nullable(),
  responsible: field.nullable(),
  recipient: field.nullable(),
  deliverable: field.nullable(),
  completionCriterion: field.nullable(),
  deadline: field.nullable(),
  strength: z
    .strictObject({
      kind: z.enum(["intention", "plan", "commitment", "expectation"]),
      evidence,
    })
    .nullable(),
});
const observation = z.strictObject({
  kind: z.enum(["fact", "project_phase", "constraint", "open_loop"]),
  subject: nonempty(300),
  value: nonempty(3800),
  evidence,
  future: future.nullable(),
});
export const textUnderstandingSchema = z.strictObject({
  events: z
    .array(
      z.strictObject({
        title: nonempty(280),
        summary: nonempty(10000),
        evidence: z.array(evidence).min(1).max(8),
        observations: z.array(observation).max(12),
      }),
    )
    .max(16),
});
function fail(): never {
  throw new DomainError(
    400,
    "文字理解没有匹配当前原句，未提交判断。",
    "invalid_text_understanding",
  );
}
/** Text quotes have no invented speaker labels, media coordinates or alternate source IDs. */
export function validateTextUnderstanding(
  input: unknown,
  text: string,
): TextUnderstanding {
  const parsed = textUnderstandingSchema.safeParse(input);
  if (!parsed.success) fail();
  if (JSON.stringify(parsed.data).length > 120000) fail();
  for (const event of parsed.data.events) {
    if (
      new Set(event.evidence.map((e) => e.quote)).size !== event.evidence.length
    )
      fail();
    for (const e of event.evidence) if (!text.includes(e.quote)) fail();
    const check = (e: { quote: string }) => {
      if (
        !text.includes(e.quote) ||
        !event.evidence.some((p) => p.quote.includes(e.quote))
      )
        fail();
    };
    for (const o of event.observations) {
      check(o.evidence);
      const f = o.future;
      if (!f) continue;
      if (o.kind !== "open_loop") fail();
      check(f.evidence);
      // Field evidence must be covered by this judgment's quote as well as its parent event.
      const within = (e: { quote: string }) => {
        check(e);
        if (!o.evidence.quote.includes(e.quote)) fail();
      };
      within(f.evidence);
      for (const v of [
        f.project,
        f.responsible,
        f.recipient,
        f.deliverable,
        f.completionCriterion,
        f.deadline,
      ]) {
        if (!v) continue;
        within(v.evidence);
        if (!v.evidence.quote.includes(v.text)) fail();
        if (
          (v === f.project || v === f.responsible || v === f.recipient) &&
          v.text.length > 300
        )
          fail();
        if (v === f.deadline && v.text.length > 500) fail();
      }
      if (f.strength) within(f.strength.evidence);
    }
  }
  return parsed.data;
}
