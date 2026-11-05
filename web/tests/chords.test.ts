import { describe, expect, it } from "vitest";
import { chordName, chordNotes, chordTones, romanName } from "@/lib/chords";

const cMajor = { tonic: "C", mode: "major" } as const;
const aMinor = { tonic: "A", mode: "minor" } as const;

describe("chords", () => {
  it("builds diatonic triads", () => {
    expect(chordTones(cMajor, 0)).toEqual([0, 4, 7]);
    expect(chordName(cMajor, 4)).toBe("G");
    expect(chordName(aMinor, 0)).toBe("Am");
    expect(romanName(aMinor, 5)).toBe("VI");
  });

  it("voices one chord per bar, repeating the progression", () => {
    const notes = chordNotes(cMajor, [0, 4], 4);
    expect(notes).toHaveLength(12);
    expect(notes[3].start).toBe(4);
    expect(notes[9].pitch % 12).toBe(7);
  });
});
