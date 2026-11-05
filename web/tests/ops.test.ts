import { describe, expect, it } from "vitest";
import { findLayer, musicalViolations, type Loop } from "@/lib/loop";
import { applyOp, applyPlan, EditRejected, type EditOp } from "@/lib/ops";
import { melodyLoop } from "./fixtures";

const run = (loop: Loop, ...ops: EditOp[]) => applyPlan(loop, ops).loop;

describe("edit operations", () => {
  it("moves to the parallel minor by scale degree", () => {
    const loop = run(melodyLoop("major"), { op: "change_mode", mode: "minor" });
    expect(loop.key).toEqual({ tonic: "C", mode: "minor" });
    expect(findLayer(loop, "melody")!.notes.slice(0, 2).map((n) => n.pitch)).toEqual([60, 63]);
    expect(musicalViolations(loop)).toEqual([]);
  });

  it("is reversible between modes", () => {
    const start = melodyLoop("major");
    const back = run(start, { op: "change_mode", mode: "minor" }, { op: "change_mode", mode: "major" });
    expect(back.layers).toEqual(start.layers);
  });

  it("transposes notes and the key together, leaving drums alone", () => {
    const start = run(melodyLoop("major"), { op: "add_drums" });
    const loop = run(start, { op: "transpose", semitones: 2 });
    expect(loop.key.tonic).toBe("D");
    expect(findLayer(loop, "melody")!.notes[0].pitch).toBe(62);
    expect(findLayer(loop, "drums")!.notes).toEqual(findLayer(start, "drums")!.notes);
    expect(musicalViolations(loop)).toEqual([]);
  });

  it("half-time halves tempo without touching notes", () => {
    const start = melodyLoop();
    const loop = run(start, { op: "set_feel", feel: "half" });
    expect(loop.bpm).toBe(50);
    expect(loop.layers).toEqual(start.layers);
  });

  it("clamps double-time at the tempo ceiling", () => {
    const loop = run({ ...melodyLoop(), bpm: 200 }, { op: "set_feel", feel: "double" });
    expect(loop.bpm).toBe(240);
  });

  it("adds chords, bass and drums that obey the rules", () => {
    const loop = run(melodyLoop(), { op: "add_chords", degrees: null }, { op: "add_bass" }, { op: "add_drums" });
    expect(loop.layers.map((l) => l.kind)).toEqual(["melody", "chords", "bass", "drums"]);
    expect(musicalViolations(loop)).toEqual([]);
  });

  it("applies a style preset", () => {
    const loop = run(melodyLoop(), { op: "set_style", style: "lofi" });
    expect(loop.bpm).toBe(78);
    expect(findLayer(loop, "melody")!.instrument).toBe("rhodes");
  });

  it.each<[EditOp, RegExp]>([
    [{ op: "set_tempo", bpm: 9000 }, /Tempo/],
    [{ op: "transpose", semitones: 0.5 }, /whole number/],
    [{ op: "transpose", semitones: 40 }, /whole number/],
    [{ op: "set_instrument", layer: "melody", instrument: "kazoo" }, /not an instrument/],
    [{ op: "shift_octave", layer: "bass", octaves: 1 }, /no bass layer/],
    [{ op: "set_dynamics", factor: 50 }, /Dynamics/],
    [{ op: "add_chords", degrees: [] }, /at least one/],
    [{ op: "add_chords", degrees: [9] }, /Chord degree/],
  ])("rejects %j", (op, message) => {
    expect(() => applyOp(melodyLoop(), op)).toThrow(message);
  });
});

describe("applyPlan safety", () => {
  it("rejects operations outside the allowed list", () => {
    expect(() => applyPlan(melodyLoop(), [{ op: "delete_everything" }])).toThrow(EditRejected);
    expect(() => applyPlan(melodyLoop(), [{ op: "set_notes", notes: [{ pitch: 61 }] }])).toThrow(EditRejected);
  });

  it("rejects unknown fields rather than ignoring them", () => {
    expect(() => applyPlan(melodyLoop(), [{ op: "add_bass", notes: [] }])).toThrow(EditRejected);
  });

  it("is all or nothing: a later bad op leaves the original untouched", () => {
    const start = melodyLoop();
    const snapshot = structuredClone(start);
    expect(() =>
      applyPlan(start, [{ op: "transpose", semitones: 3 }, { op: "set_tempo", bpm: -1 }]),
    ).toThrow(EditRejected);
    expect(start).toEqual(snapshot);
  });

  it("does not punish hand-placed chromatic notes that were already there", () => {
    const start = melodyLoop();
    start.layers[0].notes.push({ pitch: 70, start: 0, duration: 1, velocity: 0.5 });
    expect(() => applyPlan(start, [{ op: "set_tempo", bpm: 90 }])).not.toThrow();
  });

  it("survives fuzzed plans: every outcome is a rejection or a loop that obeys the rules", () => {
    let seed = 42;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)];
    const junk = [0, -1, 0.5, 1e9, NaN, Infinity, null, "x", [], {}, undefined];
    const names = ["set_tempo", "set_feel", "change_mode", "transpose", "shift_octave", "set_instrument", "set_style", "set_dynamics", "add_chords", "add_bass", "add_drums", "nope"];
    const fields = ["bpm", "feel", "mode", "semitones", "layer", "octaves", "instrument", "style", "factor", "degrees"];
    const values = [...junk, "half", "major", "minor", "melody", "bass", "rhodes", "lofi", 7, 120, 1, -12, [0, 4], [99]];
    let accepted = 0;
    for (let trial = 0; trial < 2000; trial += 1) {
      const ops = Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
        const op: Record<string, unknown> = { op: pick(names) };
        for (let i = 0; i < Math.floor(random() * 3); i += 1) op[pick(fields)] = pick(values);
        return op;
      });
      const start = melodyLoop(pick(["major", "minor"]));
      const snapshot = structuredClone(start);
      try {
        const { loop } = applyPlan(start, ops);
        accepted += 1;
        expect(musicalViolations(loop)).toEqual([]);
      } catch (error) {
        expect(error).toBeInstanceOf(EditRejected);
      }
      expect(start).toEqual(snapshot);
    }
    expect(accepted).toBeGreaterThan(0);
  });
});
