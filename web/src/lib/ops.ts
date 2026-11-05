import { z } from "zod";
import { chordNotes } from "./chords";
import {
  findLayer,
  GRID,
  HAT,
  INSTRUMENTS,
  KICK,
  LAYER_KINDS,
  LoopSchema,
  MODES,
  musicalViolations,
  scaleClasses,
  scaleSteps,
  SNARE,
  STYLES,
  TONICS,
  totalBeats,
  withLayer,
  type Key,
  type Layer,
  type LayerKind,
  type Loop,
  type Note,
} from "./loop";
import { STYLE_INSTRUMENTS } from "./styles";

const Pitched = z.enum(["melody", "improv", "bass", "chords"]);
const MAX_NOTES = 256;

// Claude composes through these. Ranges are checked in applyOp so a bad value can be named.
export const EditOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set_tempo"), bpm: z.number() }),
  z.strictObject({ op: z.literal("set_feel"), feel: z.enum(["half", "double"]) }),
  z.strictObject({ op: z.literal("change_mode"), mode: z.enum(MODES) }),
  z.strictObject({ op: z.literal("transpose"), semitones: z.number() }),
  z.strictObject({ op: z.literal("shift_octave"), layer: Pitched, octaves: z.number() }),
  z.strictObject({ op: z.literal("set_instrument"), layer: z.enum(LAYER_KINDS), instrument: z.string() }),
  z.strictObject({ op: z.literal("set_style"), style: z.enum(STYLES) }),
  z.strictObject({ op: z.literal("set_dynamics"), factor: z.number() }),
  z.strictObject({ op: z.literal("add_chords"), degrees: z.array(z.number()) }),
  z.strictObject({
    op: z.literal("write_notes"),
    layer: z.enum(LAYER_KINDS),
    notes: z.array(
      z.strictObject({
        pitch: z.number(),
        start: z.number(),
        duration: z.number(),
        velocity: z.number(),
      }),
    ),
  }),
]);

export const EditPlanSchema = z.strictObject({
  ops: z.array(EditOpSchema),
  explanation: z.string(),
});

export type EditOp = z.infer<typeof EditOpSchema>;
export type EditPlan = z.infer<typeof EditPlanSchema>;

export class EditRejected extends Error {}

const clampTempo = (bpm: number) => Math.min(240, Math.max(40, Math.round(bpm)));

function mapNotes(loop: Loop, map: (layer: Layer) => Layer): Loop {
  return { ...loop, layers: loop.layers.map(map) };
}

function melodic(layer: Layer): boolean {
  return layer.kind !== "drums";
}

/** Moves each pitch to the same scale degree in the parallel mode. C major to C minor. */
function changeMode(loop: Loop, mode: Key["mode"]): Loop {
  if (loop.key.mode === mode) return loop;
  const root = TONICS.indexOf(loop.key.tonic);
  const from = scaleSteps(loop.key.mode);
  const to = scaleSteps(mode);
  return {
    ...mapNotes(loop, (layer) =>
      melodic(layer)
        ? {
            ...layer,
            notes: layer.notes.map((note) => {
              const relative = (note.pitch - root + 120) % 12;
              const degree = from.indexOf(relative);
              return degree === -1 ? note : { ...note, pitch: note.pitch + to[degree] - from[degree] };
            }),
          }
        : layer,
    ),
    key: { ...loop.key, mode },
  };
}

function transpose(loop: Loop, semitones: number): Loop {
  const moved = mapNotes(loop, (layer) =>
    melodic(layer)
      ? { ...layer, notes: layer.notes.map((n) => ({ ...n, pitch: n.pitch + semitones })) }
      : layer,
  );
  const tonic = TONICS[(TONICS.indexOf(loop.key.tonic) + semitones + 120) % 12];
  return { ...moved, key: { ...loop.key, tonic } };
}

function setStyle(loop: Loop, style: Loop["style"]): Loop {
  if (style === "none") return { ...loop, style };
  const palette = STYLE_INSTRUMENTS[style];
  return {
    ...mapNotes(loop, (layer) => ({ ...layer, instrument: palette[layer.kind] ?? layer.instrument })),
    style,
  };
}

function nearestScaleTone(pitch: number, key: Key): number {
  const classes = scaleClasses(key);
  for (let distance = 0; distance < 7; distance += 1) {
    if (classes.has((pitch - distance + 120) % 12)) return pitch - distance;
    if (classes.has((pitch + distance) % 12)) return pitch + distance;
  }
  return pitch;
}

const toGrid = (beats: number) => Math.round(beats / GRID) * GRID;

/**
 * Claude's notes are a draft: timing lands on the grid and pitches land in key, the same way
 * a sung take does. Values that make no musical sense reject the whole edit.
 */
function fitNotes(loop: Loop, kind: LayerKind, drafts: Note[]): Note[] {
  if (drafts.length > MAX_NOTES) throw new EditRejected(`That edit wrote ${drafts.length} notes, over the ${MAX_NOTES} limit.`);
  const end = totalBeats(loop);
  const seen = new Set<string>();
  const notes: Note[] = [];
  for (const draft of drafts) {
    const { pitch, start, duration, velocity } = draft;
    if (![pitch, start, duration, velocity].every(Number.isFinite) || !Number.isInteger(pitch)) {
      throw new EditRejected("That edit wrote a note with an invalid value.");
    }
    if (pitch < 12 || pitch > 115) throw new EditRejected(`Pitch ${pitch} is outside the playable range.`);
    if (kind === "drums" && ![KICK, SNARE, HAT].includes(pitch)) {
      throw new EditRejected(`Pitch ${pitch} is not a kick, snare or hat.`);
    }
    const at = toGrid(start);
    if (at < 0 || at >= end) continue;
    const fitted = {
      pitch: kind === "drums" ? pitch : nearestScaleTone(pitch, loop.key),
      start: at,
      duration: Math.min(Math.max(GRID, toGrid(duration)), end - at),
      velocity: Math.min(1, Math.max(0.1, velocity)),
    };
    const id = `${fitted.pitch}@${fitted.start}`;
    if (!seen.has(id)) notes.push(fitted);
    seen.add(id);
  }
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

function needInteger(value: number, low: number, high: number, label: string): void {
  if (!Number.isInteger(value) || value < low || value > high) {
    throw new EditRejected(`${label} must be a whole number from ${low} to ${high}, got ${value}.`);
  }
}

export function applyOp(loop: Loop, op: EditOp): Loop {
  switch (op.op) {
    case "set_tempo":
      if (!(op.bpm >= 40 && op.bpm <= 240)) {
        throw new EditRejected(`Tempo must be from 40 to 240 BPM, got ${op.bpm}.`);
      }
      return { ...loop, bpm: Math.round(op.bpm) };
    case "set_feel":
      // Changing tempo rather than note positions keeps every note on the grid.
      return { ...loop, bpm: clampTempo(op.feel === "half" ? loop.bpm / 2 : loop.bpm * 2) };
    case "change_mode":
      return changeMode(loop, op.mode);
    case "transpose":
      needInteger(op.semitones, -12, 12, "Transpose");
      return transpose(loop, op.semitones);
    case "shift_octave": {
      needInteger(op.octaves, -2, 2, "Octave shift");
      const layer = findLayer(loop, op.layer);
      if (!layer) throw new EditRejected(`There is no ${op.layer} layer yet.`);
      const notes = layer.notes.map((n) => ({ ...n, pitch: n.pitch + 12 * op.octaves }));
      return withLayer(loop, op.layer, notes);
    }
    case "set_instrument": {
      if (!INSTRUMENTS[op.layer].includes(op.instrument)) {
        throw new EditRejected(`${op.instrument} is not an instrument for ${op.layer}.`);
      }
      const layer = findLayer(loop, op.layer);
      if (!layer) throw new EditRejected(`There is no ${op.layer} layer yet.`);
      return withLayer(loop, op.layer, layer.notes, op.instrument);
    }
    case "set_style":
      return setStyle(loop, op.style);
    case "set_dynamics":
      if (!(op.factor >= 0.25 && op.factor <= 2)) {
        throw new EditRejected(`Dynamics factor must be from 0.25 to 2, got ${op.factor}.`);
      }
      return mapNotes(loop, (layer) => ({
        ...layer,
        notes: layer.notes.map((n) => ({
          ...n,
          velocity: Math.min(1, Math.round(n.velocity * op.factor * 1000) / 1000),
        })),
      }));
    case "add_chords": {
      if (op.degrees.length === 0) throw new EditRejected("A chord progression needs at least one chord.");
      op.degrees.forEach((degree) => needInteger(degree, 0, 6, "Chord degree"));
      return withLayer(loop, "chords", chordNotes(loop.key, op.degrees, loop.bars));
    }
    case "write_notes":
      return withLayer(loop, op.layer, fitNotes(loop, op.layer, op.notes));
  }
}

/** All or nothing. Throws EditRejected and leaves the input loop untouched on any failure. */
export function applyPlan(loop: Loop, rawOps: unknown): { loop: Loop; ops: EditOp[] } {
  const parsed = z.array(EditOpSchema).safeParse(rawOps);
  if (!parsed.success) {
    throw new EditRejected(`The edit used an operation we do not allow: ${parsed.error.issues[0]?.message}`);
  }
  const next = parsed.data.reduce(applyOp, structuredClone(loop));

  const shape = LoopSchema.safeParse(next);
  if (!shape.success) {
    throw new EditRejected(`The edit produced an invalid loop: ${shape.error.issues[0]?.message}`);
  }
  // Hand-placed chromatic notes are allowed, so compare against the starting point.
  const before = musicalViolations(loop).length;
  const after = musicalViolations(shape.data);
  if (after.length > before) {
    const first = after[0];
    throw new EditRejected(`The edit broke a rule: ${first.rule} in ${first.layer}.`);
  }
  return { loop: shape.data, ops: parsed.data };
}
