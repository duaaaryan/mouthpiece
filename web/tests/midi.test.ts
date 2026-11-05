import { Midi } from "@tonejs/midi";
import { describe, expect, it } from "vitest";
import { applyPlan } from "@/lib/ops";
import { keySignatureName, loopToMidi, midiFileName } from "@/lib/midi";
import { melodyLoop } from "./fixtures";

const full = () =>
  applyPlan(melodyLoop(), [{ op: "add_chords", degrees: null }, { op: "add_bass" }, { op: "add_drums" }]).loop;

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
    [{ tonic: "E", mode: "minor" }, "G"],
    [{ tonic: "A#", mode: "major" }, "Bb"],
    [{ tonic: "F#", mode: "minor" }, "A"],
    [{ tonic: "D", mode: "major" }, "D"],
  ] as const)("writes the signature of %j as %s sharps or flats", (key, name) => {
    expect(keySignatureName(key)).toBe(name);
    expect(new Midi(loopToMidi({ ...full(), key })).header.keySignatures[0].key).toBe(name);
  });

  it("puts drums on channel 10", () => {
    const midi = new Midi(loopToMidi(full()));
    expect(midi.tracks.at(-1)!.channel).toBe(9);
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
