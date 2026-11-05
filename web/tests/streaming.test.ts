import { describe, expect, it } from "vitest";
import { findLayer } from "@/lib/loop";
import { previewPlan } from "@/lib/ops";
import { partialOps, readPartialJson } from "@/lib/partial-json";
import { melodyLoop } from "./fixtures";

describe("reading JSON that is still arriving", () => {
  const whole = '{"ops":[{"op":"write_notes","layer":"horns","notes":[{"pitch":76,"start":0.5,"duration":1,"velocity":0.8},{"pitch":74,"start":1,"duration":1,"velocity":0.7}]}],"explanation":"A, b \\"c\\"."}';

  it("never throws, at any cut point", () => {
    for (let end = 0; end <= whole.length; end += 1) expect(() => partialOps(whole.slice(0, end))).not.toThrow();
  });

  it("never reports a number that was still arriving", () => {
    const cut = whole.indexOf('"pitch":76') + '"pitch":7'.length;
    const ops = partialOps(whole.slice(0, cut)) as { notes?: { pitch?: number }[] }[];
    expect(ops[0]?.notes?.[0]?.pitch).toBeUndefined();
  });

  it("only ever grows", () => {
    let count = 0;
    for (let end = 0; end <= whole.length; end += 1) {
      const ops = partialOps(whole.slice(0, end)) as { notes?: unknown[] }[];
      const notes = ops[0]?.notes?.length ?? 0;
      expect(notes).toBeGreaterThanOrEqual(count);
      count = notes;
    }
    expect(count).toBe(2);
  });

  it("reads the finished text", () => {
    expect(readPartialJson(whole)).toEqual(JSON.parse(whole));
  });

  it("ignores commas and brackets inside strings", () => {
    expect(partialOps('{"ops":[{"op":"set_instrument","layer":"a,]b","instrument":"bell"},')).toHaveLength(1);
  });
});

describe("previewing a plan that is still arriving", () => {
  const whole = { pitch: 76, start: 0, duration: 1, velocity: 0.8 };

  it("shows the notes so far on a new track, keeping the loop untouched", () => {
    const start = melodyLoop();
    const snapshot = structuredClone(start);
    const preview = previewPlan(start, [{ op: "write_notes", layer: "horns", notes: [whole, { pitch: 77 }] }]);
    expect(findLayer(preview, "horns")!.notes).toHaveLength(1);
    expect(start).toEqual(snapshot);
  });

  it("keeps notes in key while previewing", () => {
    const preview = previewPlan(melodyLoop(), [{ op: "write_notes", layer: "horns", notes: [{ ...whole, pitch: 73 }] }]);
    expect(findLayer(preview, "horns")!.notes[0].pitch).toBe(72);
  });

  it("skips unfinished and unsafe steps instead of failing", () => {
    const preview = previewPlan(melodyLoop(), [{ op: "set_tempo" }, { op: "set_tempo", bpm: 9000 }, { op: "nope" }, { op: "set_feel", feel: "half" }]);
    expect(preview.bpm).toBe(50);
  });
});
