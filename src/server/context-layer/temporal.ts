import type { TimeInput, TimeInterpretation } from "../../shared/context-layer";
import { DomainError } from "../core";

export function fixedOffsetMinutes(zone: string | null): number | null {
  if (zone === "Z" || zone === "UTC") return 0;
  const match = zone?.match(/^([+-])(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3]);
  if (hours > 14 || minutes > 59 || (hours === 14 && minutes !== 0))
    return null;
  return (match[1] === "+" ? 1 : -1) * (hours * 60 + minutes);
}

/** Deliberately bounded grammar: source time, never processing time, anchors relative dates. */
export function interpretTime(
  input: TimeInput,
  anchorTime: string | null = null,
): TimeInterpretation {
  const result: TimeInterpretation = {
    ...input,
    policyVersion: "fixed-offset-1",
    status: "unresolved",
    precision: "unknown",
    localDate: null,
    instant: null,
    reasons: [],
  };
  const unresolved = (reason: string) => ({ ...result, reasons: [reason] });
  const expression = input.expression.trim();
  if (
    !expression ||
    expression.length > 500 ||
    !input.source.quote.includes(input.expression)
  )
    throw new DomainError(
      400,
      "时间表达必须来自引用原句。",
      "invalid_time_evidence",
    );
  // A literal offset overrides missing contextual timezone; contradictory explicit zones are rejected.
  const absolute = expression.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})?)?$/,
  );
  const explicitZone = absolute?.[6];
  const zone = explicitZone ?? input.timezone;
  const offset = fixedOffsetMinutes(zone);
  if (offset === null)
    return unresolved("缺少可用的固定时区偏移；命名时区与 DST 待实现。");
  if (
    explicitZone &&
    input.timezone &&
    fixedOffsetMinutes(input.timezone) !== offset
  )
    throw new DomainError(
      400,
      "表达内偏移与来源时区冲突。",
      "timezone_conflict",
    );
  let localDate: string;
  let hour: string | undefined;
  let minute: string | undefined;
  if (absolute) {
    localDate = `${absolute[1]}-${absolute[2]}-${absolute[3]}`;
    hour = absolute[4];
    minute = absolute[5];
    const date = new Date(`${localDate}T00:00:00Z`);
    if (
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== localDate ||
      (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59))
    )
      throw new DomainError(
        400,
        "时间表达包含非法日期或时刻。",
        "invalid_calendar_time",
      );
  } else {
    const relative = expression.match(
      /^(今天|明天|后天|本周[一二三四五六日天]|下周[一二三四五六日天])(?:[ T](\d{2}):(\d{2}))?$/,
    );
    if (!relative)
      return unresolved("表达缺少年份、明确周次或不在当前解析语法内。");
    if (
      !input.anchor ||
      !anchorTime ||
      !Number.isFinite(Date.parse(anchorTime))
    )
      return unresolved("相对日期缺少有来源的事件时间锚点。");
    const local = new Date(Date.parse(anchorTime) + offset * 60_000);
    let days =
      relative[1] === "今天"
        ? 0
        : relative[1] === "明天"
          ? 1
          : relative[1] === "后天"
            ? 2
            : null;
    if (days === null) {
      const day = "一二三四五六日天".indexOf(relative[1].slice(-1));
      const target = Math.min(day, 6);
      const current = (local.getUTCDay() + 6) % 7;
      days = target - current + (relative[1].startsWith("下周") ? 7 : 0);
    }
    local.setUTCDate(local.getUTCDate() + days);
    localDate = local.toISOString().slice(0, 10);
    hour = relative[2];
    minute = relative[3];
    if (hour !== undefined && (Number(hour) > 23 || Number(minute) > 59))
      throw new DomainError(
        400,
        "时间表达包含非法时刻。",
        "invalid_calendar_time",
      );
  }
  const instant =
    hour === undefined
      ? null
      : new Date(
          Date.parse(`${localDate}T${hour}:${minute}:00Z`) - offset * 60_000,
        ).toISOString();
  return {
    ...result,
    status: "resolved",
    precision: instant ? "minute" : "date",
    localDate,
    instant,
    reasons: [
      absolute
        ? "完整年月日；保留原表达精度。"
        : "由版本化事件时间和固定偏移解释相对日期。",
    ],
  };
}

export function dateOverdue(
  time: TimeInterpretation | null,
  now: Date,
): boolean {
  if (!time || time.status !== "resolved") return false;
  if (time.instant) return Date.parse(time.instant) < now.getTime();
  const offset = fixedOffsetMinutes(time.timezone);
  return (
    offset !== null &&
    Boolean(
      time.localDate &&
      new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 10) >
        time.localDate,
    )
  );
}
