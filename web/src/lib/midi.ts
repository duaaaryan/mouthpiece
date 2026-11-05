import { Midi } from "@tonejs/midi";
import catalogue from "./instruments.json";
import { TONICS, type Key, type Layer, type Loop } from "./loop";
import { trackMix } from "./mix";

const PPQ = 480;
const DRUM_CHANNEL = 9;

// Sharps (+) or flats (-) of the major key on each pitch class, C upward.
const SHARPS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
const KEY_SIGNATURE_META = [0xff, 0x59, 0x02];

/** A minor key shares its signature with its relative major, three semitones up. */
export function sharpsInKey(key: Key): number {
  const root = TONICS.indexOf(key.tonic);
  return SHARPS[key.mode === "minor" ? (root + 3) % 12 : root];
}

// @tonejs/midi 2.0.28 reads this byte correctly but encodes it as index + 7 instead of
// index - 7, which writes an impossible signature. So the bytes are corrected after encoding.
function writeKeySignature(bytes: Uint8Array, key: Key): Uint8Array {
  const at = bytes.findIndex((_, i) => KEY_SIGNATURE_META.every((b, j) => bytes[i + j] === b));
  if (at === -1) throw new Error("MIDI encoder did not write a key signature.");
  bytes[at + KEY_SIGNATURE_META.length] = sharpsInKey(key) & 0xff;
  return bytes;
}

const SAMPLED: Record<string, { program: number }> = catalogue.sampled;

function addLayer(midi: Midi, layer: Layer, loop: Loop): void {
  const track = midi.addTrack();
  track.name = layer.name ?? layer.kind;
  if (layer.kind === "drums") {
    track.channel = DRUM_CHANNEL;
  } else {
    track.instrument.number = SAMPLED[layer.instrument]?.program ?? 0;
  }
  // Fader and pan travel as controllers, so a DAW opens the track roughly balanced.
  const { gainDb, pan } = trackMix(loop, layer);
  track.addCC({ number: 7, ticks: 0, value: Math.min(1, 0.8 * 10 ** (gainDb / 40)) });
  track.addCC({ number: 10, ticks: 0, value: (pan + 1) / 2 });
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
    key: "C",
    scale: loop.key.mode,
  });
  midi.header.update();
  loop.layers.filter((layer) => !layer.muted).forEach((layer) => addLayer(midi, layer, loop));
  return writeKeySignature(midi.toArray(), loop.key);
}

export function midiFileName(loop: Loop): string {
  const slug = loop.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${slug || "loop"}-${loop.bpm}bpm.mid`;
}
