import { describe, expect, it } from "vitest";
import { findLayer, MAX_TRACKS, musicalViolations, resizeLoop, type Loop } from "@/lib/loop";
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
    const drums = [{ pitch: 36, start: 0, duration: 0.25, velocity: 1 }];
    const start = run(melodyLoop("major"), { op: "write_notes", layer: "drums", notes: drums });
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

  describe("resizing a loop", () => {
    it("repeats the loop when extending", () => {
      const start = melodyLoop();
      const longer = resizeLoop(start, 4);
      const notes = findLayer(longer, "melody")!.notes;
      expect(longer.bars).toBe(4);
      expect(notes).toHaveLength(start.layers[0].notes.length * 2);
      expect(notes[8].start).toBe(8);
      expect(musicalViolations(longer)).toEqual([]);
    });

    it("fills 16 bars from a 2-bar loop", () => {
      const longer = resizeLoop(melodyLoop(), 16);
      expect(longer.layers[0].notes).toHaveLength(64);
      expect(Math.max(...longer.layers[0].notes.map((n) => n.start))).toBeLessThan(64);
    });

    it("trims when shortening, keeping notes inside the loop", () => {
      const shorter = resizeLoop(melodyLoop(), 1);
      expect(shorter.layers[0].notes.map((n) => n.start)).toEqual([0, 1, 2, 3]);
      expect(musicalViolations(shorter)).toEqual([]);
    });
  });

  it("repeats a chord progression to fill the loop", () => {
    const loop = run({ ...melodyLoop(), bars: 4 }, { op: "add_chords", degrees: [0, 5] });
    expect(findLayer(loop, "chords")!.notes).toHaveLength(16);
    expect(musicalViolations(loop)).toEqual([]);
  });

  it("changes the sound palette for a style, leaving tempo and notes to Claude", () => {
    const start = melodyLoop();
    const loop = run(start, { op: "set_style", style: "lofi" });
    expect(loop.bpm).toBe(start.bpm);
    expect(findLayer(loop, "melody")!.instrument).toBe("rhodes");
    expect(findLayer(loop, "melody")!.notes).toEqual(findLayer(start, "melody")!.notes);
  });

  it("lets Claude pick a sound before writing the part", () => {
    const loop = run(melodyLoop(), { op: "set_instrument", layer: "chords", instrument: "organ" }, { op: "add_chords", degrees: [0] });
    expect(findLayer(loop, "chords")!.instrument).toBe("organ");
    expect(findLayer(loop, "chords")!.notes.length).toBeGreaterThan(0);
  });

  it("ignores an octave shift on a track that does not exist", () => {
    const start = melodyLoop();
    expect(run(start, { op: "shift_octave", layer: "bass", octaves: 1 }).layers).toEqual(start.layers);
  });

  describe("extra tracks", () => {
    const note = { pitch: 76, start: 0, duration: 1, velocity: 0.8 };

    it("lets Claude add a named track", () => {
      const loop = run(melodyLoop(), { op: "set_instrument", layer: "French Horns", instrument: "french horn" }, { op: "write_notes", layer: "french-horns", notes: [note] });
      const horns = findLayer(loop, "french-horns")!;
      expect(horns).toMatchObject({ kind: "part", name: "French Horns", instrument: "french horn" });
      expect(horns.notes).toHaveLength(1);
    });

    it("keeps several extra tracks apart, in key and between the main ones", () => {
      const loop = run(
        melodyLoop(),
        { op: "write_notes", layer: "drums", notes: [{ ...note, pitch: 36 }] },
        { op: "write_notes", layer: "horns", notes: [note] },
        { op: "write_notes", layer: "strings", notes: [{ ...note, pitch: 77 }] },
      );
      expect(loop.layers.map((l) => l.id)).toEqual(["melody", "horns", "strings", "drums"]);
      expect(musicalViolations(loop)).toEqual([]);
    });

    it("stops at the track limit", () => {
      let loop = melodyLoop();
      for (let i = 1; i < MAX_TRACKS; i += 1) loop = run(loop, { op: "write_notes", layer: `part ${i}`, notes: [note] });
      expect(loop.layers).toHaveLength(MAX_TRACKS);
      expect(() => applyOp(loop, { op: "write_notes", layer: "one more", notes: [note] })).toThrow(/at most/);
    });

    it("rejects a name with nothing usable in it", () => {
      expect(() => applyOp(melodyLoop(), { op: "write_notes", layer: "!!!", notes: [note] })).toThrow(/track name/);
    });

    it("does not treat drum notes as pitches to shift", () => {
      const start = run(melodyLoop(), { op: "write_notes", layer: "drums", notes: [{ ...note, pitch: 36 }] });
      expect(run(start, { op: "shift_octave", layer: "drums", octaves: 1 }).layers).toEqual(start.layers);
    });
  });

  describe("write_notes", () => {
    const note = (pitch: number, start: number, duration = 1, velocity = 0.8) => ({ pitch, start, duration, velocity });

    it("lets Claude write a new track", () => {
      const loop = run(melodyLoop(), { op: "write_notes", layer: "improv", notes: [note(76, 0.5), note(72, 2)] });
      expect(findLayer(loop, "improv")!.notes.map((n) => n.pitch)).toEqual([76, 72]);
      expect(musicalViolations(loop)).toEqual([]);
    });

    it("lands stray drafts in key and on the grid", () => {
      const loop = run(melodyLoop(), { op: "write_notes", layer: "improv", notes: [note(73, 0.31, 0.6)] });
      expect(findLayer(loop, "improv")!.notes).toEqual([{ pitch: 72, start: 0.25, duration: 0.5, velocity: 0.8 }]);
    });

    it("trims notes to the loop and drops ones past its end", () => {
      const loop = run(melodyLoop(), { op: "write_notes", layer: "improv", notes: [note(69, 7.5, 4), note(69, 8)] });
      expect(findLayer(loop, "improv")!.notes).toEqual([note(69, 7.5, 0.5)]);
    });

    it("removes duplicates", () => {
      const loop = run(melodyLoop(), { op: "write_notes", layer: "improv", notes: [note(69, 0), note(69, 0)] });
      expect(findLayer(loop, "improv")!.notes).toHaveLength(1);
    });

    it.each<[string, EditOp, RegExp]>([
      ["a fractional pitch", { op: "write_notes", layer: "improv", notes: [note(69.5, 0)] }, /invalid value/],
      ["an unplayable pitch", { op: "write_notes", layer: "improv", notes: [note(127, 0)] }, /playable range/],
      ["an unknown drum", { op: "write_notes", layer: "drums", notes: [note(60, 0)] }, /not in the drum kit/],
      ["too many notes", { op: "write_notes", layer: "improv", notes: Array.from({ length: 3000 }, (_, i) => note(69, i)) }, /limit/],
    ])("rejects %s", (_, op, message) => {
      expect(() => applyOp(melodyLoop(), op)).toThrow(message);
    });
  });

  it.each<[EditOp, RegExp]>([
    [{ op: "set_tempo", bpm: 9000 }, /Tempo/],
    [{ op: "transpose", semitones: 0.5 }, /whole number/],
    [{ op: "transpose", semitones: 40 }, /whole number/],
    [{ op: "set_instrument", layer: "melody", instrument: "kazoo" }, /not an instrument/],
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
    expect(() => applyPlan(melodyLoop(), [{ op: "add_samples" }])).toThrow(EditRejected);
  });

  it("rejects unknown fields rather than ignoring them", () => {
    expect(() => applyPlan(melodyLoop(), [{ op: "set_tempo", bpm: 90, notes: [] }])).toThrow(EditRejected);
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
    const names = ["set_tempo", "set_feel", "change_mode", "transpose", "shift_octave", "set_instrument", "set_style", "set_dynamics", "add_chords", "write_notes", "nope"];
    const fields = ["bpm", "feel", "mode", "semitones", "layer", "octaves", "instrument", "style", "factor", "degrees", "notes"];
    const values = [...junk, "half", "major", "minor", "melody", "bass", "rhodes", "lofi", 7, 120, 1, -12, [0, 4], [99], [{ pitch: 61, start: 0.1, duration: 1, velocity: 1 }], [{ pitch: NaN, start: 0, duration: 1, velocity: 1 }]];
    const valid = [
      { op: "set_feel", feel: "half" },
      { op: "transpose", semitones: 5 },
      { op: "change_mode", mode: "major" },
      { op: "write_notes", layer: "improv", notes: [{ pitch: 61, start: 0.1, duration: 1, velocity: 1 }] },
    ];
    let accepted = 0;
    for (let trial = 0; trial < 2000; trial += 1) {
      const ops = Array.from({ length: 1 + Math.floor(random() * 4) }, () => {
        if (random() < 0.4) return pick(valid);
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
