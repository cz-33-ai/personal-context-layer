import { describe, it, expect } from "vitest";
import {
  selectedText,
  mentionOccurrences,
  mentionExcerpt,
} from "../src/shared/mention-selection";
describe("explicit original-text position selection", () => {
  it("keeps every duplicate position and never auto-selects a sole result", () => {
    const p = mentionOccurrences("甲小林；乙小林", "小林");
    expect(p.matches.map((x) => x.textRange.start)).toEqual([1, 5]);
    expect(p.truncated).toBe(false);
    expect(mentionOccurrences("小林", "小林").matches).toHaveLength(1);
  });
  it("keeps CRLF and supplementary Unicode offsets instead of normalized display coordinates", () => {
    const raw = "😀\r\n甲甲";
    expect(selectedText(raw, 5, 6)).toEqual({
      quote: "甲",
      textRange: { unit: "utf16", start: 5, end: 6 },
    });
    expect(selectedText(raw, 1, 2)).toBeNull();
    expect(
      mentionOccurrences(raw, "甲").matches.map((x) => x.textRange.start),
    ).toEqual([4, 5]);
  });
  it("does not trim quotes or overlook overlapping occurrences", () => {
    expect(selectedText(" x ", 0, 3)?.quote).toBe(" x ");
    expect(
      mentionOccurrences("aaaa", "aa").matches.map((x) => x.textRange.start),
    ).toEqual([0, 1, 2]);
    expect(selectedText(" \n", 0, 2)).toBeNull();
  });
  it("bounds large match lists and signals unlisted matches", () => {
    expect(mentionOccurrences("甲".repeat(32), "甲")).toMatchObject({
      truncated: false,
    });
    const p = mentionOccurrences("甲".repeat(33), "甲");
    expect(p.matches).toHaveLength(32);
    expect(p.truncated).toBe(true);
  });
  it("rejects invalid coordinate and excessive quote boundaries", () => {
    for (const [start, end] of [
      [-1, 1],
      [0, 12002],
      [1, 1],
      [0.5, 1],
      [0, 12001],
    ])
      expect(selectedText("a".repeat(12001), start, end)).toBeNull();
    expect(mentionOccurrences("text", "").matches).toEqual([]);
  });
  it("returns bounded raw context without splitting emoji at excerpt boundaries", () => {
    const raw =
      "a".repeat(99) +
      "😀" +
      "a".repeat(100) +
      "甲" +
      "a".repeat(99) +
      "😀" +
      "b".repeat(200);
    const e = mentionExcerpt(raw, { unit: "utf16", start: 201, end: 202 });
    expect(e.text).toBe(raw.slice(e.start, e.end));
    expect(e.end - e.start).toBeLessThanOrEqual(203);
    expect(e.text.slice(201 - e.start, 202 - e.start)).toBe("甲");
  });
});
