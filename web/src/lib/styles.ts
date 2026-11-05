import { HAT, KICK, SNARE, STEPS_PER_BAR, type Layer, type LayerKind, type Note, type Style } from "./loop";

interface Preset {
  bpm: number;
  instruments: Partial<Record<LayerKind, string>>;
  kick: string;
  snare: string;
  hat: string;
}

// One bar of sixteenths: x plays, - rests.
export const STYLE_PRESETS: Record<Exclude<Style, "none">, Preset> = {
  lofi: {
    bpm: 78,
    instruments: { melody: "rhodes", chords: "rhodes", bass: "round" },
    kick: "x-----x---x-----",
    snare: "----x-------x---",
    hat: "x-x-x-x-x-x-x-x-",
  },
  house: {
    bpm: 124,
    instruments: { melody: "pluck", chords: "organ", bass: "saw" },
    kick: "x---x---x---x---",
    snare: "----x-------x---",
    hat: "--x---x---x---x-",
  },
  pop: {
    bpm: 112,
    instruments: { melody: "bell", chords: "warm pad", bass: "round" },
    kick: "x-----x-x-------",
    snare: "----x-------x---",
    hat: "x-x-x-x-x-x-x-x-",
  },
  hiphop: {
    bpm: 88,
    instruments: { melody: "soft lead", chords: "rhodes", bass: "sub" },
    kick: "x--x------x-----",
    snare: "----x-------x---",
    hat: "x-x-x-x-x-xxx-x-",
  },
};

export function drumPattern(style: Style, bars: number): Note[] {
  const preset = STYLE_PRESETS[style === "none" ? "pop" : style];
  const rows: [string, number, number][] = [
    [preset.kick, KICK, 0.95],
    [preset.snare, SNARE, 0.85],
    [preset.hat, HAT, 0.55],
  ];
  const notes: Note[] = [];
  for (let bar = 0; bar < bars; bar += 1) {
    for (const [pattern, pitch, velocity] of rows) {
      for (let step = 0; step < STEPS_PER_BAR; step += 1) {
        if (pattern[step] === "x") {
          notes.push({ pitch, start: bar * 4 + step * 0.25, duration: 0.25, velocity });
        }
      }
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

export function restyle(layer: Layer, style: Exclude<Style, "none">): Layer {
  return { ...layer, instrument: STYLE_PRESETS[style].instruments[layer.kind] ?? layer.instrument };
}
