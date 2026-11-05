import { z } from "zod";

export const TONICS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
export const MODES = ["major", "minor"] as const;
export const STYLES = ["none", "lofi", "house", "pop", "hiphop"] as const;
export const LAYER_KINDS = ["melody", "improv", "chords", "bass", "drums"] as const;

export const GRID = 0.25;
export const BEATS_PER_BAR = 4;
export const STEPS_PER_BAR = 16;
export const KICK = 36;
export const SNARE = 38;
export const HAT = 42;

const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] } as const;

export const NoteSchema = z.strictObject({
  pitch: z.number().int().min(0).max(127),
  start: z.number().min(0),
  duration: z.number().positive(),
  velocity: z.number().min(0).max(1),
});

export const LayerSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(LAYER_KINDS),
  instrument: z.string(),
  muted: z.boolean(),
  notes: z.array(NoteSchema),
});

export const LoopSchema = z.strictObject({
  id: z.string().optional(),
  createdAt: z.string().optional(),
  name: z.string(),
  bpm: z.number().min(40).max(240),
  bars: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]),
  key: z.strictObject({ tonic: z.enum(TONICS), mode: z.enum(MODES) }),
  style: z.enum(STYLES),
  layers: z.array(LayerSchema),
});

export type Note = z.infer<typeof NoteSchema>;
export type Layer = z.infer<typeof LayerSchema>;
export type Loop = z.infer<typeof LoopSchema>;
export type LayerKind = Layer["kind"];
export type Key = Loop["key"];
export type Style = Loop["style"];

export const DEFAULT_INSTRUMENT: Record<LayerKind, string> = {
  melody: "soft lead",
  improv: "bell",
  bass: "sub",
  chords: "warm pad",
  drums: "kit",
};

export const INSTRUMENTS: Record<LayerKind, string[]> = {
  melody: ["soft lead", "rhodes", "pluck", "bell"],
  improv: ["bell", "pluck", "rhodes", "soft lead"],
  bass: ["sub", "round", "saw"],
  chords: ["warm pad", "rhodes", "organ"],
  drums: ["kit"],
};

export function emptyLoop(): Loop {
  return {
    name: "Untitled loop",
    bpm: 100,
    bars: 4,
    key: { tonic: "A", mode: "minor" },
    style: "none",
    layers: [],
  };
}

export function totalBeats(loop: Pick<Loop, "bars">): number {
  return loop.bars * BEATS_PER_BAR;
}

export function scaleClasses(key: Key): Set<number> {
  const root = TONICS.indexOf(key.tonic);
  return new Set(SCALES[key.mode].map((step) => (root + step) % 12));
}

export function scaleSteps(mode: Key["mode"]): readonly number[] {
  return SCALES[mode];
}

export function pitchName(pitch: number): string {
  return `${TONICS[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

export function findLayer(loop: Loop, kind: LayerKind): Layer | undefined {
  return loop.layers.find((layer) => layer.kind === kind);
}

/** Replaces the layer of that kind, or adds it, keeping track order. */
export function withLayer(loop: Loop, kind: LayerKind, notes: Note[], instrument?: string): Loop {
  const existing = findLayer(loop, kind);
  const layer: Layer = {
    id: existing?.id ?? kind,
    kind,
    instrument: instrument ?? existing?.instrument ?? DEFAULT_INSTRUMENT[kind],
    muted: existing?.muted ?? false,
    notes,
  };
  const layers = [...loop.layers.filter((l) => l.kind !== kind), layer];
  layers.sort((a, b) => LAYER_KINDS.indexOf(a.kind) - LAYER_KINDS.indexOf(b.kind));
  return { ...loop, layers };
}

export interface Violation {
  layer: LayerKind;
  rule: "off-grid" | "out-of-key" | "outside-loop";
  pitch: number;
  start: number;
}

/** What "stays in key and on beat" means, in one place, for the API and the evals. */
export function musicalViolations(loop: Loop): Violation[] {
  const classes = scaleClasses(loop.key);
  const end = totalBeats(loop);
  const violations: Violation[] = [];
  for (const layer of loop.layers) {
    for (const { pitch, start, duration } of layer.notes) {
      const at = { layer: layer.kind, pitch, start };
      if (!Number.isInteger(start / GRID) || !Number.isInteger(duration / GRID)) {
        violations.push({ ...at, rule: "off-grid" });
      }
      if (layer.kind !== "drums" && !classes.has(pitch % 12)) {
        violations.push({ ...at, rule: "out-of-key" });
      }
      if (start + duration > end + 1e-9) {
        violations.push({ ...at, rule: "outside-loop" });
      }
    }
  }
  return violations;
}
