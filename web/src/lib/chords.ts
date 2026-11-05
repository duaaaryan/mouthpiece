import { BEATS_PER_BAR, scaleSteps, TONICS, type Key, type Note } from "./loop";

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];

export function chordTones(key: Key, degree: number): number[] {
  const steps = scaleSteps(key.mode);
  const root = TONICS.indexOf(key.tonic);
  return [0, 2, 4].map((offset) => {
    const index = degree + offset;
    return (root + steps[index % 7] + 12 * Math.floor(index / 7)) % 12;
  });
}

export function chordName(key: Key, degree: number): string {
  const [a, b] = chordTones(key, degree);
  const minor = (b - a + 12) % 12 === 3;
  return `${TONICS[a]}${minor ? "m" : ""}`;
}

export function romanName(key: Key, degree: number): string {
  const [a, b] = chordTones(key, degree);
  const minor = (b - a + 12) % 12 === 3;
  return minor ? ROMAN[degree].toLowerCase() : ROMAN[degree];
}

function barsOf(degrees: number[], bars: number): number[] {
  return Array.from({ length: bars }, (_, bar) => degrees[bar % degrees.length]);
}

/**
 * Open voicing: root low, fifth, then the third and root an octave up. Close triads in one
 * octave sound like a keyboard preset, and this spreads the harmony across the stereo field.
 */
export function chordNotes(key: Key, degrees: number[], bars: number): Note[] {
  return barsOf(degrees, bars).flatMap((degree, bar) => {
    const [rootClass, thirdClass, fifthClass] = chordTones(key, degree);
    const root = 43 + ((rootClass - 7 + 12) % 12);
    const above = (pitchClass: number, floor: number) => floor + ((pitchClass - floor + 120) % 12);
    const fifth = above(fifthClass, root + 1);
    const third = above(thirdClass, fifth + 1);
    const top = above(rootClass, third + 1);
    return [root, fifth, third, top].map((pitch, index) => ({
      pitch,
      start: bar * BEATS_PER_BAR,
      duration: BEATS_PER_BAR,
      velocity: [0.62, 0.54, 0.56, 0.5][index],
    }));
  });
}

/** Names a bar of chord notes, so edited voicings still read as chords. Null if it is not a triad. */
export function nameChord(key: Key, pitches: number[]): string | null {
  const classes = new Set(pitches.map((pitch) => pitch % 12));
  for (let degree = 0; degree < 7; degree += 1) {
    const tones = chordTones(key, degree);
    if (classes.size === 3 && tones.every((tone) => classes.has(tone))) return chordName(key, degree);
  }
  return null;
}
