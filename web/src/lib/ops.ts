import { z } from "zod";
import { chordNotes } from "./chords";
import {
  DRUM_PITCHES,
  findLayer,
  GRID,
  INSTRUMENTS,
  LoopSchema,
  MAX_TRACKS,
  MODES,
  musicalViolations,
  scaleClasses,
  scaleSteps,
  STYLES,
  TONICS,
  totalBeats,
  trackId,
  trackKind,
  withLayer,
  type Key,
  type Layer,
  type LayerKind,
  type Loop,
  type Note,
} from "./loop";
import { STYLE_INSTRUMENTS } from "./styles";

const MAX_NOTES = 2048;

// Claude composes through these. Ranges are checked in applyOp so a bad value can be named.
export const EditOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("set_tempo"), bpm: z.number() }),
  z.strictObject({ op: z.literal("set_feel"), feel: z.enum(["half", "double"]) }),
  z.strictObject({ op: z.literal("change_mode"), mode: z.enum(MODES) }),
  z.strictObject({ op: z.literal("transpose"), semitones: z.number() }),
  z.strictObject({ op: z.literal("shift_octave"), layer: z.string(), octaves: z.number() }),
  z.strictObject({ op: z.literal("set_instrument"), layer: z.string(), instrument: z.string() }),
  z.strictObject({ op: z.literal("set_style"), style: z.enum(STYLES) }),
  z.strictObject({ op: z.literal("set_dynamics"), factor: z.number() }),
  z.strictObject({ op: z.literal("add_chords"), degrees: z.array(z.number()) }),
  z.strictObject({
    op: z.literal("write_notes"),
    layer: z.string(),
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
    if (kind === "drums" && !DRUM_PITCHES.includes(pitch)) {
      throw new EditRejected(`Pitch ${pitch} is not in the drum kit. Use ${DRUM_PITCHES.join(", ")}.`);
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

/** Resolves a track named in an edit, and checks there is room if it would be new. */
function target(loop: Loop, ref: string): string {
  const id = trackId(ref);
  if (!id) throw new EditRejected(`"${ref}" is not a usable track name.`);
  if (!findLayer(loop, id) && loop.layers.length >= MAX_TRACKS) {
    throw new EditRejected(`A loop holds ${MAX_TRACKS} tracks at most. Reuse or clear one.`);
  }
  return id;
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
      const id = trackId(op.layer);
      const layer = findLayer(loop, id);
      if (!layer || layer.kind === "drums") return loop;
      const notes = layer.notes.map((n) => ({ ...n, pitch: n.pitch + 12 * op.octaves }));
      return withLayer(loop, id, notes);
    }
    case "set_instrument": {
      const id = target(loop, op.layer);
      if (!INSTRUMENTS[trackKind(id)].includes(op.instrument)) {
        throw new EditRejected(`${op.instrument} is not an instrument for ${op.layer}.`);
      }
      // Claude may pick a sound before writing the part, so this can come first.
      const existing = findLayer(loop, id);
      return withLayer(loop, id, existing?.notes ?? [], op.instrument, existing ? undefined : op.layer);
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
    case "write_notes": {
      const id = target(loop, op.layer);
      const name = findLayer(loop, id) ? undefined : op.layer;
      return withLayer(loop, id, fitNotes(loop, trackKind(id), op.notes), undefined, name);
    }
  }
}

type DraftNote = Record<keyof Note, unknown>;

function isWholeNote(note: unknown): note is Note {
  const { pitch, start, duration, velocity } = (note ?? {}) as DraftNote;
  return [pitch, start, duration, velocity].every((value) => typeof value === "number");
}

/**
 * What the loop looks like so far while a plan is still arriving. Unfinished or unsafe steps are
 * skipped, because this is only a preview: nothing is kept until applyPlan accepts the whole plan.
 */
export function previewPlan(loop: Loop, rawOps: unknown[]): Loop {
  let next = loop;
  for (const raw of rawOps) {
    const draft = raw as { op?: string; notes?: unknown };
    const whole = draft.op === "write_notes" && Array.isArray(draft.notes)
      ? { ...draft, notes: draft.notes.filter(isWholeNote) }
      : raw;
    const parsed = EditOpSchema.safeParse(whole);
    if (!parsed.success) continue;
    try {
      next = applyOp(next, parsed.data);
    } catch (error) {
      if (!(error instanceof EditRejected)) throw error;
    }
  }
  return next;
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
