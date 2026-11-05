import {
  BEATS_PER_BAR,
  findLayer,
  scaleSteps,
  TONICS,
  type Key,
  type Loop,
  type Note,
} from "./loop";

const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII"];
const FALLBACK: Record<Key["mode"], number[]> = {
  major: [0, 4, 5, 3],
  minor: [0, 5, 2, 6],
};

export function chordTones(key: Key, degree: number): number[] {
  const steps = scaleSteps(key.mode);
  const root = TONICS.indexOf(key.tonic);
  return [0, 2, 4].map((offset) => {
    const index = degree + offset;
    return (root + steps[index % 7] + 12 * Math.floor(index / 7)) % 12;
  });
}

function isDiminished(key: Key, degree: number): boolean {
  const [a, , c] = chordTones(key, degree);
  return (c - a + 12) % 12 === 6;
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

/** One diatonic triad per bar, picked by how much of that bar's melody it contains. */
export function harmonize(loop: Pick<Loop, "bars" | "key" | "layers">): number[] {
  const melody = findLayer(loop as Loop, "melody")?.notes ?? [];
  const progression: number[] = [];
  for (let bar = 0; bar < loop.bars; bar += 1) {
    const from = bar * BEATS_PER_BAR;
    const inBar = melody.filter((n) => n.start < from + BEATS_PER_BAR && n.start + n.duration > from);
    if (inBar.length === 0) {
      progression.push(FALLBACK[loop.key.mode][bar % 4]);
      continue;
    }
    let best = 0;
    let bestScore = -Infinity;
    for (let degree = 0; degree < 7; degree += 1) {
      if (isDiminished(loop.key, degree)) continue;
      const tones = new Set(chordTones(loop.key, degree));
      let score = bar === 0 && degree === 0 ? 0.5 : 0;
      for (const note of inBar) {
        score += tones.has(note.pitch % 12) ? note.duration : -0.25 * note.duration;
      }
      if (bar > 0 && degree === progression[bar - 1]) score -= 0.75;
      if (score > bestScore) {
        best = degree;
        bestScore = score;
      }
    }
    progression.push(best);
  }
  return progression;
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

export function bassNotes(key: Key, degrees: number[], bars: number): Note[] {
  return barsOf(degrees, bars).flatMap((degree, bar) => {
    const root = 36 + chordTones(key, degree)[0];
    return [0, 2.5].map((beat, index) => ({
      pitch: root,
      start: bar * BEATS_PER_BAR + beat,
      duration: index === 0 ? 2 : 1.5,
      velocity: 0.8,
    }));
  });
}
