import { BAND_HZ, type Reading } from "./analysis";
import { masterMix, trackMix } from "./mix";
import { pitchName, type Layer, type Loop } from "./loop";

export interface Readings {
  stems: Record<string, Reading>;
  mix: Reading;
}

export interface Clash {
  a: string;
  b: string;
  hz: number;
  aDb: number;
  bDb: number;
}

const BAND_NAMES = ["sub", "bass", "bass", "low mid", "low mid", "mid", "mid", "presence", "air", "air"];
const CLOSE_DB = 6;
const MATTERS_DB = 24; // a band this far under a track's own peak band is not what you hear from it

/** Where two tracks are both strong in the same band. These are what blur a mix. */
export function findClashes(stems: Record<string, Reading>): Clash[] {
  const ids = Object.keys(stems);
  const clashes: (Clash & { score: number })[] = [];
  const top = (reading: Reading) => Math.max(...reading.bandsDb);
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const [a, b] = [stems[ids[i]], stems[ids[j]]];
      BAND_HZ.forEach((hz, band) => {
        const [aDb, bDb] = [a.bandsDb[band], b.bandsDb[band]];
        if (aDb < top(a) - MATTERS_DB || bDb < top(b) - MATTERS_DB) return;
        if (Math.abs(aDb - bDb) > CLOSE_DB) return;
        clashes.push({ a: ids[i], b: ids[j], hz, aDb, bDb, score: Math.min(aDb, bDb) });
      });
    }
  }
  return clashes.sort((x, y) => y.score - x.score).slice(0, 10).map(({ score: _score, ...clash }) => clash);
}

function partOf(layer: Layer, loop: Loop): string {
  const notes = layer.notes;
  const beats = loop.bars * 4;
  const perBar = (notes.length / loop.bars).toFixed(1);
  if (layer.kind === "drums") return `${perBar} hits per bar`;
  const pitches = notes.map((n) => n.pitch);
  const low = pitchName(Math.min(...pitches));
  const high = pitchName(Math.max(...pitches));
  const held = notes.reduce((sum, n) => sum + n.duration, 0) / beats;
  return `${low} to ${high}, ${perBar} notes per bar, sounding ${Math.round(Math.min(1, held) * 100)}% of the time`;
}

const row = (reading: Reading) =>
  `peak ${reading.peakDb} dB, rms ${reading.rmsDb} dB, crest ${reading.crestDb} dB, bright ${reading.centroidHz} Hz, stereo ${reading.width}, playing ${Math.round(reading.activity * 100)}%`;

const bands = (reading: Reading) => BAND_HZ.map((hz, i) => `${hz}:${reading.bandsDb[i]}`).join(" ");

/** Everything the mix engineer can know about the sound, as measured from a real render. */
export function mixReport(loop: Loop, readings: Readings): string {
  const sounding = loop.layers.filter((layer) => readings.stems[layer.id]);
  const master = masterMix(loop);
  const tracks = sounding.map((layer) => {
    const reading = readings.stems[layer.id];
    const mix = trackMix(loop, layer);
    const relative = (reading.rmsDb - readings.mix.rmsDb).toFixed(1);
    return [
      `${layer.id} (${layer.kind}, ${layer.instrument}, ${partOf(layer, loop)})`,
      `  measured: ${row(reading)}, ${relative} dB against the mix`,
      `  bands dB: ${bands(reading)}`,
      `  settings: gainDb ${mix.gainDb}, pan ${mix.pan}, lowCutHz ${mix.lowCutHz}, lowDb ${mix.lowDb}, midDb ${mix.midDb}, midHz ${mix.midHz}, highDb ${mix.highDb}, comp ${mix.comp}, reverb ${mix.reverb}, delay ${mix.delay}`,
    ].join("\n");
  });
  const clashes = findClashes(readings.stems).map(
    ({ a, b, hz, aDb, bDb }) => `${a} and ${b} at ${hz} Hz (${BAND_NAMES[BAND_HZ.indexOf(hz)]}): ${aDb} and ${bDb} dB`,
  );
  return [
    `Loop: ${loop.style === "none" ? "no set style" : loop.style}, ${loop.bpm} BPM, ${loop.key.tonic} ${loop.key.mode}, ${loop.bars} bars.`,
    `FULL MIX, dry before reverb, delay and master: ${row(readings.mix)}`,
    `  bands dB: ${bands(readings.mix)}`,
    `  master: gainDb ${master.gainDb}, glue ${master.glue}`,
    "TRACKS",
    ...tracks,
    "CLASHES, strongest first",
    ...(clashes.length ? clashes : ["none found"]),
  ].join("\n");
}
