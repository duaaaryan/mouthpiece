import { Midi } from "@tonejs/midi";
import { TONICS, type Key, type Layer, type Loop } from "./loop";

const PPQ = 480;
const DRUM_CHANNEL = 9;

// By pitch class. A MIDI key signature is a count of sharps or flats plus a major/minor flag,
// and @tonejs/midi spells that count as the major key that has it.
const SIGNATURE = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

export function keySignatureName(key: Key): string {
  const root = TONICS.indexOf(key.tonic);
  return SIGNATURE[key.mode === "minor" ? (root + 3) % 12 : root];
}

// General MIDI programs, so a DAW opens each track on something close to what we played.
const PROGRAMS: Record<string, number> = {
  "soft lead": 80,
  rhodes: 4,
  pluck: 45,
  bell: 14,
  sub: 38,
  round: 33,
  saw: 87,
  "warm pad": 89,
  organ: 16,
};

function addLayer(midi: Midi, layer: Layer): void {
  const track = midi.addTrack();
  track.name = layer.kind;
  if (layer.kind === "drums") {
    track.channel = DRUM_CHANNEL;
  } else {
    track.instrument.number = PROGRAMS[layer.instrument] ?? 0;
  }
  for (const note of layer.notes) {
    track.addNote({
      midi: note.pitch,
      ticks: Math.round(note.start * PPQ),
      durationTicks: Math.round(note.duration * PPQ),
      velocity: note.velocity,
    });
  }
}

export function loopToMidi(loop: Loop): Uint8Array {
  const midi = new Midi();
  midi.name = loop.name;
  midi.header.setTempo(loop.bpm);
  midi.header.timeSignatures.push({ ticks: 0, timeSignature: [4, 4] });
  midi.header.keySignatures.push({
    ticks: 0,
    key: keySignatureName(loop.key),
    scale: loop.key.mode,
  });
  midi.header.update();
  loop.layers.filter((layer) => !layer.muted).forEach((layer) => addLayer(midi, layer));
  return midi.toArray();
}

export function midiFileName(loop: Loop): string {
  const slug = loop.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug || "loop"}-${loop.bpm}bpm.mid`;
}
