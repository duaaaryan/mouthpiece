import catalogue from "./instruments.json";
import { CLAP, CRASH, HAT, HIGH_TOM, KICK, LOW_TOM, OPEN_HAT, SNARE, type Layer, type LayerKind, type Loop } from "./loop";

type ToneModule = typeof import("tone");
type Sampled = { release: number; reverb: number; octaves: number[]; strum?: number; swell: number; sustained: boolean };
interface Voice {
  play: (pitch: number, seconds: number, time: number, velocity: number) => void;
  strum: number;
  silence: (time: number) => void;
  dispose: () => void;
}

const SAMPLED: Record<string, Sampled> = catalogue.sampled;
const ANCHORS = ["C", "Eb", "Gb", "A"];
const TRACK_PAN: Record<LayerKind, number> = { melody: -0.08, improv: 0.34, part: 0, chords: 0, bass: 0, drums: 0 };
const PART_PANS = [-0.42, 0.42, -0.24, 0.24, -0.58, 0.58, -0.12]; // extra tracks fan out across the stage
const WIDE_TRACKS: LayerKind[] = ["chords"]; // a mono sample has no width, so a chorus adds it

const SAMPLE_SECONDS = 2.8; // recordings run 3.1 s, less room for notes pitched up from an anchor
const CROSSFADE = 0.5;
const SEGMENT = SAMPLE_SECONDS - CROSSFADE;
const SHORT_NOTE_SWELLS = 2; // shorter than two swells, a note would never reach full voice

function midiOf(name: string, octave: number): number {
  return (octave + 1) * 12 + [0, 3, 6, 9][ANCHORS.indexOf(name)];
}

/** Drops or lifts a line by octaves into what the recording covers, so it never turns to chipmunk. */
export function foldIntoRange(pitch: number, octaves: number[]): number {
  const lowest = (octaves[0] + 1) * 12;
  const highest = (octaves[1] + 1) * 12 + 11;
  let folded = pitch;
  while (folded > highest) folded -= 12;
  while (folded < lowest) folded += 12;
  return folded;
}

/** Plan for one note: where in the recording each overlapping segment starts and how long it runs. */
export function noteSegments(seconds: number, swell: number, sustained: boolean) {
  const first = seconds < SHORT_NOTE_SWELLS * swell ? swell : 0;
  if (!sustained || first + seconds <= SEGMENT) return [{ at: 0, offset: first, length: seconds }];
  const body = Math.max(swell, 0.5);
  const segments = [{ at: 0, offset: first, length: SEGMENT - first }];
  let at = SEGMENT - first;
  while (at < seconds) {
    const length = Math.min(SAMPLE_SECONDS - body - CROSSFADE, seconds - at);
    segments.push({ at, offset: body, length }); // starts as the last one begins to fade
    at += length;
  }
  return segments;
}

/** Plays recordings directly, because a stock sampler cannot skip a slow swell or hold past the sample. */
function sampledVoice(Tone: ToneModule, id: string, output: object): Voice {
  const spec = SAMPLED[id];
  const folder = `/instruments/${id.replace(/ /g, "-")}`;
  const anchors = new Map<number, InstanceType<typeof Tone.ToneAudioBuffer>>();
  for (let octave = spec.octaves[0]; octave <= spec.octaves[1]; octave += 1) {
    for (const name of ANCHORS) {
      anchors.set(midiOf(name, octave), new Tone.ToneAudioBuffer(`${folder}/${name}${octave}.mp3`));
    }
  }
  const pitches = [...anchors.keys()];
  const sounding = new Set<InstanceType<typeof Tone.ToneBufferSource>>();

  return {
    strum: spec.strum ?? 0,
    play: (rawPitch, seconds, time, velocity) => {
      const pitch = foldIntoRange(rawPitch, spec.octaves);
      const anchor = pitches.reduce((best, p) => (Math.abs(p - pitch) < Math.abs(best - pitch) ? p : best));
      const segments = noteSegments(seconds, spec.swell, spec.sustained);
      segments.forEach(({ at, offset, length }, index) => {
        const source = new Tone.ToneBufferSource({
          url: anchors.get(anchor),
          playbackRate: 2 ** ((pitch - anchor) / 12),
          fadeIn: index > 0 ? CROSSFADE : offset > 0 ? 0.015 : 0.002,
          fadeOut: index < segments.length - 1 ? CROSSFADE : spec.release,
          curve: "linear",
        }).connect(output as never);
        sounding.add(source);
        source.onended = () => sounding.delete(source);
        source.start(time + at, offset, undefined, velocity);
        source.stop(time + at + length);
      });
    },
    silence: (time) => {
      for (const source of sounding) {
        source.fadeOut = 0.05;
        source.stop(time);
      }
    },
    dispose: () => {
      sounding.forEach((source) => source.dispose());
      anchors.forEach((buffer) => buffer.dispose());
    },
  };
}

const KIT = Object.values(catalogue.kit);
const KIT_FILES: Record<number, string> = {
  [KICK]: "kick", [SNARE]: "snare", [CLAP]: "clap", [HAT]: "hat",
  [OPEN_HAT]: "open-hat", [LOW_TOM]: "low-tom", [HIGH_TOM]: "high-tom", [CRASH]: "crash",
};
const LOUD = 0.65; // velocity where the harder recorded hit takes over

/** Real drum recordings, each panned where it sits on a kit, with two strengths of hit. */
function acousticKit(Tone: ToneModule, output: object): Voice {
  const nodes: { dispose: () => void }[] = [];
  const hits = new Map<number, { buffers: InstanceType<typeof Tone.ToneAudioBuffer>[]; pan: InstanceType<typeof Tone.Panner> }>();
  for (const drum of KIT) {
    const pan = new Tone.Panner(drum.pan).connect(output as never);
    const buffers = drum.files.map((_, index) => new Tone.ToneAudioBuffer(`/instruments/kit/${KIT_FILES[drum.pitch]}-${index}.mp3`));
    hits.set(drum.pitch, { buffers, pan });
    nodes.push(pan, ...buffers);
  }
  let openHat: InstanceType<typeof Tone.ToneBufferSource> | null = null;
  return {
    strum: 0,
    play: (pitch, _seconds, time, velocity) => {
      const hit = hits.get(pitch);
      if (!hit) return;
      const buffer = hit.buffers[velocity >= LOUD && hit.buffers.length > 1 ? 1 : 0];
      const source = new Tone.ToneBufferSource(buffer).connect(hit.pan);
      if (pitch === HAT && openHat) openHat.stop(time); // a real hat closes on itself
      source.start(time, 0, undefined, velocity);
      if (pitch === OPEN_HAT) openHat = source;
    },
    silence: () => {},
    dispose: () => nodes.forEach((node) => node.dispose()),
  };
}

function electronicKit(Tone: ToneModule, output: object): Voice {
  const out = output as never;
  const kick = new Tone.MembraneSynth({ pitchDecay: 0.05, octaves: 7, envelope: { attack: 0.001, decay: 0.4, sustain: 0, release: 0.1 } }).connect(out);
  const tom = new Tone.MembraneSynth({ pitchDecay: 0.03, octaves: 3, envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.1 } }).connect(out);
  const snareFilter = new Tone.Filter(2400, "bandpass").connect(out);
  const noise = (decay: number, node: object) =>
    new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay, sustain: 0 } }).connect(node as never);
  const snare = noise(0.17, snareFilter);
  const clap = noise(0.12, snareFilter);
  const hatFilter = new Tone.Filter(8500, "highpass").connect(out);
  const hat = noise(0.04, hatFilter);
  const open = noise(0.3, hatFilter);
  const crash = noise(1.3, hatFilter);
  kick.volume.value = -3;
  tom.volume.value = -8;
  snare.volume.value = -6;
  clap.volume.value = -9;
  hat.volume.value = -14;
  open.volume.value = -14;
  crash.volume.value = -18;
  return {
    strum: 0,
    play: (pitch, _seconds, time, velocity) => {
      if (pitch === KICK) kick.triggerAttackRelease("C1", 0.3, time, velocity);
      else if (pitch === SNARE) snare.triggerAttackRelease(0.17, time, velocity);
      else if (pitch === CLAP) clap.triggerAttackRelease(0.12, time, velocity);
      else if (pitch === HAT) hat.triggerAttackRelease(0.05, time, velocity);
      else if (pitch === OPEN_HAT) open.triggerAttackRelease(0.3, time, velocity);
      else if (pitch === CRASH) crash.triggerAttackRelease(1.2, time, velocity);
      else if (pitch === LOW_TOM) tom.triggerAttackRelease("G1", 0.25, time, velocity);
      else if (pitch === HIGH_TOM) tom.triggerAttackRelease("C2", 0.2, time, velocity);
    },
    silence: () => {},
    dispose: () => [kick, tom, snare, clap, hat, open, crash, snareFilter, hatFilter].forEach((node) => node.dispose()),
  };
}

interface Channel {
  key: string;
  voice: Voice;
  nodes: { dispose: () => void }[];
}

/** Owns Tone.js. Loaded on first use, because browsers refuse audio before a gesture. */
export class Player {
  private Tone?: ToneModule;
  private bus?: object;
  private reverb?: object;
  private parts: { dispose: () => void }[] = [];
  private channels = new Map<string, Channel>();
  private generation = 0;

  private async ready(): Promise<ToneModule> {
    if (!this.Tone) {
      const Tone = await import("tone");
      await Tone.start();
      const limiter = new Tone.Limiter(-1).toDestination();
      const glue = new Tone.Compressor({ threshold: -16, ratio: 2.5, attack: 0.02, release: 0.2 }).connect(limiter);
      this.reverb = new Tone.Reverb({ decay: 2.2, preDelay: 0.02, wet: 1 }).connect(glue);
      this.bus = glue;
      this.Tone = Tone;
    }
    return this.Tone;
  }

  async play(loop: Loop): Promise<void> {
    const Tone = await this.ready();
    await this.prepare(loop);
    this.schedule(loop);
    const transport = Tone.getTransport();
    transport.stop();
    transport.position = 0;
    transport.start("+0.05");
  }

  stop(): void {
    this.Tone?.getTransport().stop();
    this.clearParts();
    const now = this.Tone?.now() ?? 0;
    this.channels.forEach((channel) => channel.voice.silence(now));
  }

  isPlaying(): boolean {
    return this.Tone?.getTransport().state === "started";
  }

  /** Beats into the loop, for the playhead. */
  position(): number | null {
    if (!this.Tone || !this.isPlaying()) return null;
    const transport = this.Tone.getTransport();
    return transport.ticks / transport.PPQ;
  }

  update(loop: Loop): void {
    if (!this.isPlaying()) return;
    this.generation += 1;
    const current = this.generation;
    void this.prepare(loop).then(() => {
      if (current === this.generation && this.isPlaying()) this.schedule(loop);
    });
  }

  private clearParts(): void {
    this.parts.forEach((part) => part.dispose());
    this.parts = [];
  }

  /** Builds or swaps each track's chain, and waits until its samples are decoded. */
  private async prepare(loop: Loop): Promise<void> {
    const Tone = this.Tone as ToneModule;
    for (const [id, channel] of this.channels) {
      if (!loop.layers.some((l) => l.id === id && `${id}|${l.instrument}` === channel.key)) {
        channel.voice.dispose();
        channel.nodes.forEach((node) => node.dispose());
        this.channels.delete(id);
      }
    }
    const parts = loop.layers.filter((l) => l.kind === "part");
    for (const layer of loop.layers) {
      if (this.channels.has(layer.id)) continue;
      const pan = layer.kind === "part" ? PART_PANS[parts.indexOf(layer) % PART_PANS.length] : TRACK_PAN[layer.kind];
      this.channels.set(layer.id, this.channel(Tone, layer, pan));
    }
    await Tone.loaded();
  }

  private channel(Tone: ToneModule, layer: Layer, position: number): Channel {
    const nodes: { dispose: () => void }[] = [];
    const pan = new Tone.Panner(position).connect(this.bus as never);
    nodes.push(pan);
    let input: object = pan;
    if (WIDE_TRACKS.includes(layer.kind)) {
      const chorus = new Tone.Chorus({ frequency: 0.6, delayTime: 4, depth: 0.5, spread: 180, wet: 0.45 }).connect(pan).start();
      nodes.push(chorus);
      input = chorus;
    }
    const send = new Tone.Gain(SAMPLED[layer.instrument]?.reverb ?? 0.08).connect(this.reverb as never);
    nodes.push(send);
    const key = `${layer.id}|${layer.instrument}`;
    if (layer.kind === "drums") {
      const voice = layer.instrument === "electronic kit" ? electronicKit(Tone, input) : acousticKit(Tone, input);
      (input as InstanceType<typeof Tone.Panner>).connect(send);
      return { key, voice, nodes };
    }
    const fan = new Tone.Gain(1);
    fan.connect(input as never);
    fan.connect(send);
    nodes.push(fan);
    const instrument = SAMPLED[layer.instrument] ? layer.instrument : "soft lead";
    return { key, voice: sampledVoice(Tone, instrument, fan), nodes };
  }

  private schedule(loop: Loop): void {
    const Tone = this.Tone as ToneModule;
    this.clearParts();
    const transport = Tone.getTransport();
    transport.bpm.value = loop.bpm;
    transport.loop = true;
    transport.loopStart = 0;
    transport.loopEnd = `${loop.bars}m`;
    const beatSeconds = 60 / loop.bpm;
    for (const layer of loop.layers.filter((l) => !l.muted)) {
      const voice = this.channels.get(layer.id)?.voice;
      if (!voice) continue;
      const seen = new Map<number, number>();
      const ordered = [...layer.notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
      const events = ordered.map((note) => {
        const index = seen.get(note.start) ?? 0;
        seen.set(note.start, index + 1);
        return { time: `${Math.round(note.start * transport.PPQ)}i`, note, strum: index * voice.strum };
      });
      const part = new Tone.Part((time, { note, strum }) => {
        voice.play(note.pitch, note.duration * beatSeconds * 0.97, time + strum, note.velocity);
      }, events);
      part.start(0);
      this.parts.push(part);
    }
  }
}
