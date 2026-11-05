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

export function chordNotes(key: Key, degrees: number[], bars: number): Note[] {
  return barsOf(degrees, bars).flatMap((degree, bar) => {
    let previous = 47;
    return chordTones(key, degree).map((pitchClass) => {
      let pitch = 48 + pitchClass;
      while (pitch <= previous) pitch += 12;
      previous = pitch;
      return { pitch, start: bar * BEATS_PER_BAR, duration: BEATS_PER_BAR, velocity: 0.55 };
    });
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
