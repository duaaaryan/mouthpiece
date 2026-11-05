import { z } from "zod";
import catalogue from "./instruments.json";
import { findLayer, type Layer, type Loop } from "./loop";
import { MasterSchema, MixSchema, type Master, type Mix } from "./mix-schema";

export { MasterSchema, MixSchema, type Master, type Mix };

export const RANGES: Record<keyof Mix, [number, number]> = {
  gainDb: [-40, 6],
  pan: [-1, 1],
  lowCutHz: [20, 800],
  lowDb: [-12, 12],
  midDb: [-12, 12],
  midHz: [200, 6000],
  highDb: [-12, 12],
  comp: [0, 1],
  reverb: [0, 0.6],
  delay: [0, 0.5],
};
export const MASTER_RANGES: Record<keyof Master, [number, number]> = { gainDb: [-12, 6], glue: [0, 1] };

export const LOW_SHELF_HZ = 120;
export const HIGH_SHELF_HZ = 8000;
const PART_PANS = [-0.42, 0.42, -0.24, 0.24, -0.58, 0.58, -0.12];
const KIND_PAN: Partial<Record<Layer["kind"], number>> = { melody: -0.08, improv: 0.34 };
const SAMPLED: Record<string, { reverb?: number }> = catalogue.sampled;
export const DEFAULT_MASTER: Master = { gainDb: 0, glue: 0.35 };

/** A track's settings, filling in anything never touched. Extra tracks fan out across the stage. */
export function trackMix(loop: Pick<Loop, "layers">, layer: Layer): Mix {
  const parts = loop.layers.filter((l) => l.kind === "part");
  const pan = layer.kind === "part" ? PART_PANS[parts.indexOf(layer) % PART_PANS.length] : (KIND_PAN[layer.kind] ?? 0);
  return {
    gainDb: 0,
    pan,
    lowCutHz: 20,
    lowDb: 0,
    midDb: 0,
    midHz: 1000,
    highDb: 0,
    comp: 0,
    reverb: SAMPLED[layer.instrument]?.reverb ?? 0.08,
    delay: 0,
    ...layer.mix,
  };
}

export function masterMix(loop: Pick<Loop, "master">): Master {
  return { ...DEFAULT_MASTER, ...loop.master };
}

const clamp = (value: number, [low, high]: [number, number]) => Math.min(high, Math.max(low, value));

export function withTrackMix(loop: Loop, id: string, change: Partial<Mix>): Loop {
  const layer = findLayer(loop, id);
  if (!layer) return loop;
  const next = { ...trackMix(loop, layer), ...change };
  for (const name of Object.keys(RANGES) as (keyof Mix)[]) next[name] = clamp(next[name], RANGES[name]);
  return { ...loop, layers: loop.layers.map((l) => (l.id === id ? { ...l, mix: next } : l)) };
}

export function withMaster(loop: Loop, change: Partial<Master>): Loop {
  const next = { ...masterMix(loop), ...change };
  next.gainDb = clamp(next.gainDb, MASTER_RANGES.gainDb);
  next.glue = clamp(next.glue, MASTER_RANGES.glue);
  return { ...loop, master: next };
}

const nullable = z.number().nullable();

export const MixMoveSchema = z.strictObject({
  track: z.string(),
  gainDb: nullable,
  pan: nullable,
  lowCutHz: nullable,
  lowDb: nullable,
  midDb: nullable,
  midHz: nullable,
  highDb: nullable,
  comp: nullable,
  reverb: nullable,
  delay: nullable,
  why: z.string(),
});

export const MixPlanSchema = z.strictObject({
  moves: z.array(MixMoveSchema),
  masterGainDb: nullable,
  masterGlue: nullable,
  done: z.boolean(),
  summary: z.string(),
});

export type MixMove = z.infer<typeof MixMoveSchema>;
export type MixPlan = z.infer<typeof MixPlanSchema>;

/** The mix engineer's only way in. Values are absolute, kept in range, and notes are out of reach. */
export function applyMixPlan(loop: Loop, plan: MixPlan): Loop {
  let next = loop;
  for (const { track, why: _why, ...settings } of plan.moves) {
    const change = Object.fromEntries(Object.entries(settings).filter(([, value]) => value !== null && Number.isFinite(value)));
    next = withTrackMix(next, track, change);
  }
  const master: Partial<Master> = {};
  if (plan.masterGainDb !== null) master.gainDb = plan.masterGainDb;
  if (plan.masterGlue !== null) master.glue = plan.masterGlue;
  return Object.keys(master).length ? withMaster(next, master) : next;
}

/** Approximate EQ response in dB across a log axis, for the curve on each strip. */
export function eqCurve(mix: Mix, points = 48): { hz: number; db: number }[] {
  return Array.from({ length: points }, (_, index) => {
    const hz = 20 * 1000 ** (index / (points - 1));
    const octave = (from: number) => Math.log2(hz / from);
    const below = 1 / (1 + 2 ** (octave(LOW_SHELF_HZ) * 2));
    const above = 1 / (1 + 2 ** (-octave(HIGH_SHELF_HZ) * 2));
    const bell = Math.exp(-(octave(mix.midHz) ** 2) / 0.7);
    const cut = hz < mix.lowCutHz ? 24 * Math.log2(hz / mix.lowCutHz) : 0;
    return { hz, db: mix.lowDb * below + mix.highDb * above + mix.midDb * bell + cut };
  });
}
