import { describe, expect, it } from "vitest";
import { chordName, chordNotes, chordTones, nameChord, romanName } from "@/lib/chords";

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
    expect(notes).toHaveLength(16);
    expect(notes[4].start).toBe(4);
    expect(notes[12].pitch % 12).toBe(7);
  });

  it("opens the voicing past an octave and keeps it a named triad", () => {
    for (const degree of [0, 1, 2, 3, 4, 5]) {
      const pitches = chordNotes(cMajor, [degree], 1).map((n) => n.pitch);
      expect(Math.max(...pitches) - Math.min(...pitches)).toBeGreaterThan(14);
      expect(nameChord(cMajor, pitches)).toBe(chordName(cMajor, degree));
    }
  });
});
