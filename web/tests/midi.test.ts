import { Midi } from "@tonejs/midi";
import { describe, expect, it } from "vitest";
import { applyPlan } from "@/lib/ops";
import { loopToMidi, midiFileName, sharpsInKey } from "@/lib/midi";
import { melodyLoop } from "./fixtures";

const full = () =>
  applyPlan(melodyLoop(), [
    { op: "add_chords", degrees: [0, 5] },
    { op: "write_notes", layer: "bass", notes: [{ pitch: 45, start: 0, duration: 2, velocity: 0.8 }] },
    { op: "write_notes", layer: "drums", notes: [{ pitch: 36, start: 0, duration: 0.25, velocity: 0.9 }] },
  ]).loop;

describe("MIDI export", () => {
  it("round-trips every note exactly", () => {
    const loop = full();
    const midi = new Midi(loopToMidi(loop));
    expect(midi.tracks.map((t) => t.name)).toEqual(["melody", "chords", "bass", "drums"]);
    loop.layers.forEach((layer, index) => {
      const notes = midi.tracks[index].notes;
      expect(notes).toHaveLength(layer.notes.length);
      const sorted = [...layer.notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
      const read = [...notes].sort((a, b) => a.ticks - b.ticks || a.midi - b.midi);
      sorted.forEach((note, i) => {
        expect(read[i].midi).toBe(note.pitch);
        expect(read[i].ticks).toBe(note.start * 480);
        expect(read[i].durationTicks).toBe(note.duration * 480);
      });
    });
  });

  it("writes tempo, key and time signature", () => {
    const midi = new Midi(loopToMidi({ ...full(), bpm: 123 }));
    expect(midi.header.tempos[0].bpm).toBeCloseTo(123, 1);
    expect(midi.header.timeSignatures[0].timeSignature).toEqual([4, 4]);
    expect(midi.header.keySignatures[0]).toMatchObject({ key: "C", scale: "minor" });
  });

  it.each([
    [{ tonic: "E", mode: "minor" }, 1, "G"],
    [{ tonic: "A#", mode: "major" }, -2, "Bb"],
    [{ tonic: "F#", mode: "minor" }, 3, "A"],
    [{ tonic: "D", mode: "major" }, 2, "D"],
    [{ tonic: "C", mode: "major" }, 0, "C"],
  ] as const)("writes %j with %i sharps", (key, sharps, name) => {
    expect(sharpsInKey(key)).toBe(sharps);
    const read = new Midi(loopToMidi({ ...full(), key })).header.keySignatures[0];
    expect(read).toMatchObject({ key: name, scale: key.mode });
  });

  it("puts drums on channel 10", () => {
    const midi = new Midi(loopToMidi(full()));
    expect(midi.tracks.at(-1)!.channel).toBe(9);
  });

  it("opens each sampled instrument on its General MIDI program", () => {
    const loop = full();
    loop.layers[0].instrument = "trumpet";
    loop.layers[2].instrument = "upright";
    const tracks = new Midi(loopToMidi(loop)).tracks;
    expect(tracks[0].instrument.number).toBe(56);
    expect(tracks[2].instrument.number).toBe(32);
  });

  it("names an extra track in the file", () => {
    const loop = applyPlan(full(), [{ op: "write_notes", layer: "Horns", notes: [{ pitch: 69, start: 0, duration: 1, velocity: 0.8 }] }]).loop;
    expect(new Midi(loopToMidi(loop)).tracks.map((t) => t.name)).toContain("Horns");
  });

  it("leaves muted layers out", () => {
    const loop = full();
    loop.layers[3].muted = true;
    expect(new Midi(loopToMidi(loop)).tracks).toHaveLength(3);
  });

  it("names the file safely", () => {
    expect(midiFileName({ ...full(), name: "Late/Night: Idea!" })).toBe("late-night-idea-100bpm.mid");
  });
});
