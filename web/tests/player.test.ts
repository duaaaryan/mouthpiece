import { describe, expect, it } from "vitest";
import { foldIntoRange, noteSegments } from "@/lib/player";

describe("sampled voice planning", () => {
  it("starts a short note in the body of a slow-swelling recording", () => {
    expect(noteSegments(0.3, 0.7, true)[0].offset).toBe(0.7);
  });

  it("lets a long note swell in naturally", () => {
    expect(noteSegments(3, 0.7, true)[0].offset).toBe(0);
  });

  it("does not touch instruments that speak at once", () => {
    expect(noteSegments(0.2, 0, false)).toEqual([{ at: 0, offset: 0, length: 0.2 }]);
  });

  it("lets a piano ring out on one recording however long the note", () => {
    expect(noteSegments(8, 0, false)).toHaveLength(1);
  });

  it("holds a string chord past the end of the recording with overlapping segments", () => {
    const segments = noteSegments(9, 0.7, true);
    expect(segments.length).toBeGreaterThan(2);
    const last = segments.at(-1)!;
    expect(last.at + last.length).toBeCloseTo(9);
    segments.forEach((segment, i) => {
      if (i > 0) expect(segment.at).toBeCloseTo(segments[i - 1].at + segments[i - 1].length);
      expect(segment.offset + segment.length + 0.5).toBeLessThanOrEqual(3.1);
    });
  });

  it("folds notes into range by whole octaves", () => {
    expect(foldIntoRange(84, [2, 5])).toBe(72 + 12 - 12);
    expect(foldIntoRange(100, [2, 5])).toBe(76);
    expect(foldIntoRange(30, [2, 5])).toBe(42);
    expect(foldIntoRange(60, [2, 5])).toBe(60);
  });
});
