import { describe, expect, it } from "vitest";
import { chordName, chordTones, harmonize, romanName } from "@/lib/chords";
import { emptyLoop, withLayer } from "@/lib/loop";

const cMajor = { tonic: "C", mode: "major" } as const;
const aMinor = { tonic: "A", mode: "minor" } as const;

describe("chords", () => {
  it("builds diatonic triads", () => {
    expect(chordTones(cMajor, 0)).toEqual([0, 4, 7]);
    expect(chordName(cMajor, 4)).toBe("G");
    expect(chordName(aMinor, 0)).toBe("Am");
    expect(romanName(aMinor, 5)).toBe("VI");
  });

  it("picks the chord that contains the melody", () => {
    const notes = [67, 71, 74, 71].map((pitch, i) => ({ pitch, start: 4 + i, duration: 1, velocity: 0.8 }));
    const loop = withLayer({ ...emptyLoop(), key: cMajor }, "melody", [
      { pitch: 60, start: 0, duration: 4, velocity: 0.8 },
      ...notes,
    ]);
    expect(harmonize(loop)).toEqual([0, 4]);
  });

  it("uses a stock progression with no melody", () => {
    expect(harmonize({ ...emptyLoop(), key: cMajor, bars: 4 })).toEqual([0, 4, 5, 3]);
  });

  it("never picks a diminished chord", () => {
    const notes = [71, 74, 77].map((pitch, i) => ({ pitch, start: i, duration: 1, velocity: 0.8 }));
    const loop = withLayer({ ...emptyLoop(), key: cMajor, bars: 1 }, "melody", notes);
    expect(harmonize(loop)).not.toContain(6);
  });
});
