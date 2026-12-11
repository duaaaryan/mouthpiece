import { describe, expect, it } from "vitest";
import { applyListening, describeVoice, type Take } from "@/lib/listen";
import { PlanFailed } from "@/lib/plan-claude";

const take: Take = {
  bpm: 100,
  bars: 1,
  key: { tonic: "C", mode: "major" },
  notes: [{ pitch: 60, start: 0, duration: 1, velocity: 0.7 }],
  contour: [[60.1, 0.8, true], [60, 0.8], [59.9, 0.7], [60, 0.7], [null, 0], [null, 0], [64, 0.9, true], [64.2, 0.9], ...Array(8).fill([null, 0])],
};

describe("applyListening", () => {
  it("accepts notes the voice supports, including one the draft missed", () => {
    const notes = applyListening(take, { summary: "", notes: [{ pitch: 60, start: 0, duration: 1 }, { pitch: 64, start: 1.5, duration: 0.5 }] });
    expect(notes.map((n) => n.pitch)).toEqual([60, 64]);
  });

  it("rejects a note where nobody sang or at a pitch that was not sung", () => {
    expect(() => applyListening(take, { summary: "", notes: [{ pitch: 60, start: 1, duration: 0.5 }] })).toThrow(PlanFailed);
    expect(() => applyListening(take, { summary: "", notes: [{ pitch: 62, start: 0, duration: 1 }] })).toThrow(PlanFailed);
  });
});

describe("describeVoice", () => {
  it("marks re-attacks and silence for Claude", () => {
    const text = describeVoice(take);
    expect(text).toContain("0.00 60.1 7 *");
    expect(text).toContain("1.00 - 0");
  });
});
