import type { TextRange } from "./mentions";
/** Coordinates always refer to the original capture, never a normalized display value. */
export function selectedText(text: string, start: number, end: number) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end <= start ||
    end > text.length ||
    end > 64000 ||
    end - start > 12000
  )
    return null;
  const split = (p: number) =>
    p > 0 &&
    p < text.length &&
    /[\uD800-\uDBFF]/.test(text[p - 1]) &&
    /[\uDC00-\uDFFF]/.test(text[p]);
  if (split(start) || split(end)) return null;
  const quote = text.slice(start, end);
  return quote.trim()
    ? { quote, textRange: { unit: "utf16", start, end } as TextRange }
    : null;
}
export function mentionOccurrences(text: string, quote: string) {
  const matches: { quote: string; textRange: TextRange }[] = [];
  if (!quote.trim() || quote.length > 12000)
    return { matches, truncated: false };
  let offset = 0;
  while (offset < text.length) {
    const start = text.indexOf(quote, offset);
    if (start < 0) break;
    const match = selectedText(text, start, start + quote.length);
    offset = start + 1;
    if (!match) continue;
    if (matches.length === 32) return { matches, truncated: true };
    matches.push(match);
  }
  return { matches, truncated: false };
}
export function mentionExcerpt(text: string, range: TextRange) {
  let start = Math.max(0, range.start - 100),
    end = Math.min(text.length, range.end + 100);
  if (
    start > 0 &&
    /[\uDC00-\uDFFF]/.test(text[start]) &&
    /[\uD800-\uDBFF]/.test(text[start - 1])
  )
    start--;
  if (
    end < text.length &&
    /[\uDC00-\uDFFF]/.test(text[end]) &&
    /[\uD800-\uDBFF]/.test(text[end - 1])
  )
    end++;
  return { start, end, text: text.slice(start, end) };
}
