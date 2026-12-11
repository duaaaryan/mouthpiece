import { describe, expect, it } from "vitest";
import { settleNotes } from "@/lib/check-agent";
import { PlanFailed } from "@/lib/plan-claude";

const take = {
  bars: 1 as const,
  notes: [
    { pitch: 64, start: 0, duration: 1, velocity: 0.9 },
    { pitch: 67, start: 2, duration: 1, velocity: 0.6 },
  ],
};

describe("settleNotes", () => {
  it("snaps to the grid, trims overlaps, keeps the loop and borrows loudness from the draft", () => {
    const notes = settleNotes(take, [
      { pitch: 64.2, start: 0.02, duration: 1.3 },
      { pitch: 65, start: 1.0, duration: 0.5 },
      { pitch: 67, start: 2.0, duration: 4 },
    ]);
    expect(notes).toEqual([
      { pitch: 64, start: 0, duration: 1, velocity: 0.9 },
      { pitch: 65, start: 1, duration: 0.5, velocity: 0.8 },
      { pitch: 67, start: 2, duration: 2, velocity: 0.6 },
    ]);
  });

  it("refuses an answer that cannot be this take", () => {
    expect(() => settleNotes(take, [])).toThrow(PlanFailed);
    expect(() => settleNotes(take, [{ pitch: 100, start: 0, duration: 1 }])).toThrow(PlanFailed);
    const flood = Array.from({ length: 40 }, (_, i) => ({ pitch: 64, start: i * 0.1, duration: 0.25 }));
    expect(() => settleNotes(take, flood)).toThrow(PlanFailed);
  });
});
