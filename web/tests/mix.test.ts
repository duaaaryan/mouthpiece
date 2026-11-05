import { Midi } from "@tonejs/midi";
import { describe, expect, it } from "vitest";
import { analyse } from "@/lib/analysis";
import { applyPlan } from "@/lib/ops";
import { findLayer, withLayer } from "@/lib/loop";
import { loopToMidi } from "@/lib/midi";
import { applyMixPlan, eqCurve, MixPlanSchema, trackMix, withMaster, withTrackMix, type MixMove } from "@/lib/mix";
import { mixReport } from "@/lib/mix-report";
import { melodyLoop } from "./fixtures";

const move = (track: string, change: Partial<MixMove>): MixMove => ({
  track, gainDb: null, pan: null, lowCutHz: null, lowDb: null, midDb: null, midHz: null, highDb: null, comp: null, reverb: null, delay: null, why: "test", ...change,
});
const plan = (moves: MixMove[], master: { masterGainDb?: number; masterGlue?: number } = {}) => ({
  moves, masterGainDb: master.masterGainDb ?? null, masterGlue: master.masterGlue ?? null, done: true, summary: "ok",
});

describe("mix settings", () => {
  it("fills in defaults for an untouched track", () => {
    const loop = melodyLoop();
    expect(trackMix(loop, loop.layers[0])).toMatchObject({ gainDb: 0, lowCutHz: 20, comp: 0 });
  });

  it("keeps values in range", () => {
    const loop = withTrackMix(melodyLoop(), "melody", { gainDb: 90, pan: -5, lowCutHz: 5 });
    expect(loop.layers[0].mix).toMatchObject({ gainDb: 6, pan: -1, lowCutHz: 20 });
    expect(withMaster(loop, { glue: 9 }).master?.glue).toBe(1);
  });

  it("keeps a track's mix when Claude rewrites its notes", () => {
    const start = withTrackMix(melodyLoop(), "melody", { gainDb: -3 });
    const next = withLayer(start, "melody", []);
    expect(findLayer(next, "melody")!.mix?.gainDb).toBe(-3);
    const edited = applyPlan(start, [{ op: "transpose", semitones: 2 }]).loop;
    expect(edited.layers[0].mix?.gainDb).toBe(-3);
  });

  it("draws a low cut and a boost in the EQ curve", () => {
    const base = trackMix(melodyLoop(), melodyLoop().layers[0]);
    const curve = eqCurve({ ...base, lowCutHz: 200, midDb: 6, midHz: 1000 });
    const near = (hz: number) => curve.reduce((a, b) => (Math.abs(b.hz - hz) < Math.abs(a.hz - hz) ? b : a)).db;
    expect(near(40)).toBeLessThan(-30);
    expect(near(1000)).toBeGreaterThan(5);
  });
});

describe("the mix engineer's reach", () => {
  it("applies only what it set", () => {
    const loop = applyMixPlan(melodyLoop(), plan([move("melody", { lowCutHz: 120, comp: 0.4 })], { masterGlue: 0.6 }));
    expect(loop.layers[0].mix).toMatchObject({ lowCutHz: 120, comp: 0.4, gainDb: 0 });
    expect(loop.master?.glue).toBe(0.6);
  });

  it("can never change a note", () => {
    const start = melodyLoop();
    const loop = applyMixPlan(start, plan([move("melody", { gainDb: -6, pan: 1 }), move("ghost", { gainDb: 3 })]));
    expect(loop.layers[0].notes).toEqual(start.layers[0].notes);
    expect(loop.layers.map((l) => l.id)).toEqual(["melody"]);
    expect(loop.bpm).toBe(start.bpm);
  });

  it("clamps wild values and ignores non-numbers", () => {
    const loop = applyMixPlan(melodyLoop(), plan([move("melody", { gainDb: 500, midDb: Number.NaN })]));
    expect(loop.layers[0].mix).toMatchObject({ gainDb: 6, midDb: 0 });
  });

  it("uses a schema with no way to send notes", () => {
    expect(MixPlanSchema.safeParse({ ...plan([]), notes: [] }).success).toBe(false);
  });
});

describe("the report the mix engineer reads", () => {
  const tone = Float32Array.from({ length: 44100 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 500 * i) / 44100));
  const reading = analyse(tone, tone, 44100);

  it("gives role, register, measurements, settings and clashes", () => {
    const loop = withLayer(melodyLoop(), "strings", [{ pitch: 69, start: 0, duration: 8, velocity: 0.6 }], "strings");
    const report = mixReport(loop, { stems: { melody: reading, strings: reading }, mix: reading });
    expect(report).toContain("melody (melody, voices, E4 to E5");
    expect(report).toContain("crest");
    expect(report).toContain("bands dB: 31:");
    expect(report).toContain("lowCutHz 20");
    expect(report).toContain("melody and strings at 500 Hz");
  });
});

describe("exporting the mix", () => {
  it("writes fader and pan into the MIDI file", () => {
    const loop = withTrackMix(melodyLoop(), "melody", { pan: 1, gainDb: 0 });
    const track = new Midi(loopToMidi(loop)).tracks[0];
    expect(track.controlChanges[10][0].value).toBeCloseTo(1, 1);
    expect(track.controlChanges[7][0].value).toBeCloseTo(0.8, 1);
  });
});
