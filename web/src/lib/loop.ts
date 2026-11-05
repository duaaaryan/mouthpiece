import { z } from "zod";
import catalogue from "./instruments.json";
import { MasterSchema, MixSchema } from "./mix-schema";

export const TONICS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
export const MODES = ["major", "minor"] as const;
export const STYLES = ["none", "lofi", "house", "pop", "hiphop"] as const;
export const LAYER_KINDS = ["melody", "improv", "part", "chords", "bass", "drums"] as const;
export const MAIN_KINDS = ["melody", "improv", "chords", "bass", "drums"] as const;
export const MAX_TRACKS = 12;

export const GRID = 0.25;
export const BEATS_PER_BAR = 4;
export const STEPS_PER_BAR = 16;
export const KICK = 36;
export const SNARE = 38;
export const CLAP = 39;
export const HAT = 42;
export const LOW_TOM = 45;
export const OPEN_HAT = 46;
export const CRASH = 49;
export const HIGH_TOM = 50;
export const DRUM_PITCHES = [KICK, SNARE, CLAP, HAT, LOW_TOM, OPEN_HAT, CRASH, HIGH_TOM];

const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] } as const;

export const NoteSchema = z.strictObject({
  pitch: z.number().int().min(0).max(127),
  start: z.number().min(0),
  duration: z.number().positive(),
  velocity: z.number().min(0).max(1),
});

export const LayerSchema = z.strictObject({
  id: z.string(),
  name: z.string().optional(),
  kind: z.enum(LAYER_KINDS),
  instrument: z.string(),
  muted: z.boolean(),
  solo: z.boolean().optional(),
  mix: MixSchema.optional(),
  notes: z.array(NoteSchema),
});

export const LoopSchema = z.strictObject({
  id: z.string().optional(),
  createdAt: z.string().optional(),
  name: z.string(),
  bpm: z.number().min(40).max(240),
  bars: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(16)]),
  key: z.strictObject({ tonic: z.enum(TONICS), mode: z.enum(MODES) }),
  style: z.enum(STYLES),
  master: MasterSchema.optional(),
  layers: z.array(LayerSchema),
});

export type Note = z.infer<typeof NoteSchema>;
export type Layer = z.infer<typeof LayerSchema>;
export type Loop = z.infer<typeof LoopSchema>;
export type LayerKind = Layer["kind"];
export type Key = Loop["key"];
export type Style = Loop["style"];

export const INSTRUMENTS = catalogue.layers as Record<LayerKind, string[]>;

export const DEFAULT_INSTRUMENT = Object.fromEntries(
  LAYER_KINDS.map((kind) => [kind, INSTRUMENTS[kind][0]]),
) as Record<LayerKind, string>;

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

/** Shortening trims. Extending repeats the loop to fill the new bars, as a producer would. */
export function resizeLoop(loop: Loop, bars: Loop["bars"]): Loop {
  const oldEnd = totalBeats(loop);
  const end = bars * BEATS_PER_BAR;
  const repeats = Math.ceil(end / oldEnd);
  return {
    ...loop,
    bars,
    layers: loop.layers.map((layer) => ({
      ...layer,
      notes: Array.from({ length: repeats }, (_, repeat) =>
        layer.notes.map((note) => ({ ...note, start: note.start + repeat * oldEnd })),
      )
        .flat()
        .filter((note) => note.start < end)
        .map((note) => ({ ...note, duration: Math.min(note.duration, end - note.start) })),
    })),
  };
}

export function pitchName(pitch: number): string {
  return `${TONICS[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

function isMain(ref: string): ref is (typeof MAIN_KINDS)[number] {
  return (MAIN_KINDS as readonly string[]).includes(ref);
}

/** Main tracks go by their kind. Anything else names an extra track, as "French Horns" -> "french-horns". */
export function trackId(ref: string): string {
  return isMain(ref) ? ref : ref.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function trackKind(id: string): LayerKind {
  return isMain(id) ? id : "part";
}

export function findLayer(loop: Pick<Loop, "layers">, id: string): Layer | undefined {
  return loop.layers.find((layer) => layer.id === id);
}

/** Replaces that track, or adds it, keeping track order. */
export function withLayer(loop: Loop, id: string, notes: Note[], instrument?: string, name?: string): Loop {
  const existing = findLayer(loop, id);
  const kind = trackKind(id);
  const label = kind === "part" ? { name: name ?? existing?.name ?? id } : {};
  const layer: Layer = {
    id,
    ...label,
    kind,
    instrument: instrument ?? existing?.instrument ?? DEFAULT_INSTRUMENT[kind],
    muted: existing?.muted ?? false,
    ...(existing?.solo ? { solo: true } : {}),
    ...(existing?.mix ? { mix: existing.mix } : {}),
    notes,
  };
  const layers = existing
    ? loop.layers.map((other) => (other.id === id ? layer : other))
    : [...loop.layers, layer];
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
