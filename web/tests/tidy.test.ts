import { describe, expect, it } from "vitest";
import { PlanFailed } from "@/lib/plan-claude";
import { applyTidy, describeTake, type TidyInput } from "@/lib/tidy";

const take: TidyInput = {
  bpm: 100,
  bars: 1,
  key: { tonic: "C", mode: "major" },
  notes: [
    { pitch: 60, start: 0, duration: 1, velocity: 0.8 },
    { pitch: 62, start: 1.25, duration: 0.25, velocity: 0.5 },
    { pitch: 64, start: 2, duration: 1, velocity: 0.9 },
  ],
  sung: [60.1, 62.4, 63.6],
};

describe("applyTidy", () => {
  it("accepts moves inside the limits and keeps each note's loudness", () => {
    const notes = applyTidy(take, {
      summary: "",
      notes: [
        { from: 0, pitch: 60, start: 0, duration: 1 },
        { from: 2, pitch: 64, start: 2, duration: 2 },
      ],
    });
    expect(notes).toEqual([
      { pitch: 60, start: 0, duration: 1, velocity: 0.8 },
      { pitch: 64, start: 2, duration: 2, velocity: 0.9 },
    ]);
  });

  it("rejects the whole tidy when one note breaks a limit", () => {
    const base = [
      { from: 0, pitch: 60, start: 0, duration: 1 },
      { from: 1, pitch: 62, start: 1.25, duration: 0.25 },
    ];
    const broken = [
      { from: 2, pitch: 69, start: 2, duration: 1 }, // far from what was sung
      { from: 2, pitch: 64, start: 3, duration: 1 }, // moved a beat
      { from: 2, pitch: 64, start: 2.1, duration: 1 }, // off the grid
      { from: 2, pitch: 64, start: 1.25, duration: 1 }, // overlaps
      { from: 2, pitch: 64, start: 2, duration: 3 }, // leaves the loop
      { from: 1, pitch: 62, start: 2, duration: 1 }, // the same note twice
      { from: 7, pitch: 64, start: 2, duration: 1 }, // a note that was never heard
    ];
    for (const note of broken) {
      expect(() => applyTidy(take, { summary: "", notes: [...base, note] })).toThrow(PlanFailed);
    }
  });

  it("refuses to throw most of the take away", () => {
    expect(() => applyTidy(take, { summary: "", notes: [{ from: 0, pitch: 60, start: 0, duration: 1 }] })).toThrow(PlanFailed);
  });
});

describe("describeTake", () => {
  it("shows Claude what was sung next to what was snapped", () => {
    const text = describeTake(take);
    expect(text).toContain("2: start 2 length 1 snapped 64 (E4) sung 63.60 (-40 cents)");
    expect(text).toContain("C major");
  });
});
