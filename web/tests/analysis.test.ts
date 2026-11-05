import { describe, expect, it } from "vitest";
import { analyse, BAND_HZ } from "@/lib/analysis";
import { findClashes } from "@/lib/mix-report";

const RATE = 44100;
const sine = (hz: number, seconds = 1, gain = 0.5) =>
  Float32Array.from({ length: RATE * seconds }, (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / RATE));

describe("audio analysis", () => {
  it("measures a sine's peak, rms and crest", () => {
    const tone = sine(1000);
    const reading = analyse(tone, tone, RATE);
    expect(reading.peakDb).toBeCloseTo(-6, 0);
    expect(reading.rmsDb).toBeCloseTo(-9, 0);
    expect(reading.crestDb).toBeCloseTo(3, 0);
  });

  it.each([63, 250, 1000, 4000])("puts a %i Hz tone in the right band", (hz) => {
    const tone = sine(hz);
    const { bandsDb } = analyse(tone, tone, RATE);
    expect(BAND_HZ[bandsDb.indexOf(Math.max(...bandsDb))]).toBe(hz);
  });

  it("reads the band level of a tone close to its true power", () => {
    const tone = sine(1000);
    const { bandsDb, rmsDb } = analyse(tone, tone, RATE);
    expect(Math.abs(bandsDb[5] - rmsDb)).toBeLessThan(2.5);
  });

  it("finds brightness", () => {
    const low = sine(200);
    const high = sine(5000);
    expect(analyse(high, high, RATE).centroidHz).toBeGreaterThan(analyse(low, low, RATE).centroidHz * 5);
  });

  it("tells mono from wide", () => {
    const a = sine(440);
    const b = a.map((x) => -x);
    expect(analyse(a, a, RATE).width).toBe(0);
    expect(analyse(a, b, RATE).width).toBe(1);
  });

  it("does not punish a sparse part for its silence", () => {
    const tone = sine(1000, 1);
    const sparse = new Float32Array(RATE * 4);
    sparse.set(tone);
    const full = analyse(tone, tone, RATE);
    const quiet = analyse(sparse, sparse, RATE);
    expect(Math.abs(quiet.rmsDb - full.rmsDb)).toBeLessThan(1);
    expect(quiet.activity).toBeLessThan(0.3);
  });

  it("copes with silence", () => {
    const silent = new Float32Array(RATE);
    expect(analyse(silent, silent, RATE).peakDb).toBe(-96);
  });
});

describe("finding clashes", () => {
  const reading = (bandsDb: number[]) => ({ peakDb: 0, rmsDb: 0, crestDb: 0, bandsDb, centroidHz: 0, width: 0, activity: 1 });
  const quiet = -90;
  const at = (band: number, db: number) => BAND_HZ.map((_, i) => (i === band ? db : quiet));

  it("finds two tracks strong in the same band", () => {
    const clashes = findClashes({ kick: reading(at(1, -10)), bass: reading(at(1, -12)) });
    expect(clashes).toEqual([{ a: "kick", b: "bass", hz: 63, aDb: -10, bDb: -12 }]);
  });

  it("ignores tracks living in different bands", () => {
    expect(findClashes({ kick: reading(at(1, -10)), hat: reading(at(8, -10)) })).toEqual([]);
  });

  it("ignores a band that is far below what a track is doing", () => {
    const pad = at(4, -10);
    pad[1] = -60;
    expect(findClashes({ pad: reading(pad), kick: reading(at(1, -62)) })).toEqual([]);
  });
});
