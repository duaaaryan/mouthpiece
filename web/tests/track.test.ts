import { describe, expect, it } from "vitest";
import { movedNote } from "@/components/Track";

const note = { pitch: 62, start: 1, duration: 1, velocity: 0.8 };
const rows = [64, 63, 62, 61, 60];

describe("movedNote", () => {
  it("moves in time and pitch on the grid", () => {
    expect(movedNote(note, { resize: false, steps: 2, rows: 1 }, rows, 8)).toEqual({ ...note, start: 1.5, pitch: 61 });
  });

  it("stays inside the loop and on a visible row", () => {
    expect(movedNote(note, { resize: false, steps: -20, rows: -9 }, rows, 8)).toEqual({ ...note, start: 0, pitch: 64 });
    expect(movedNote(note, { resize: false, steps: 40, rows: 0 }, rows, 8).start).toBe(7);
  });

  it("resizes from the end, never shorter than a step or past the loop", () => {
    expect(movedNote(note, { resize: true, steps: 3, rows: 2 }, rows, 8)).toEqual({ ...note, duration: 1.75 });
    expect(movedNote(note, { resize: true, steps: -10, rows: 0 }, rows, 8).duration).toBe(0.25);
    expect(movedNote(note, { resize: true, steps: 99, rows: 0 }, rows, 8).duration).toBe(7);
  });
});
