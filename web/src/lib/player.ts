import { analyse, type Reading } from "./analysis";
import catalogue from "./instruments.json";
import { CLAP, CRASH, HAT, HIGH_TOM, KICK, LOW_TOM, OPEN_HAT, SNARE, type Layer, type LayerKind, type Loop } from "./loop";
import { HIGH_SHELF_HZ, LOW_SHELF_HZ, masterMix, trackMix, type Mix } from "./mix";
import type { Readings } from "./mix-report";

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
const BUS_HEADROOM_DB = -5; // for up to three tracks
const MASTER_CEILING_DB = -3;
const SOFT_KNEE = 0.8; // the safety clipper is transparent below this level
const SOFT_RANGE = 0.17; // and rounds everything above it, so output can never reach 1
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

interface Strip {
  input: object;
  nodes: { dispose: () => void }[];
  fader: InstanceType<ToneModule["Gain"]>;
  apply: (mix: Mix) => void;
  meter?: InstanceType<ToneModule["Meter"]>;
}

function dbToGain(db: number): number {
  return 10 ** (db / 20);
}

/** Tracks add up by power, so each doubling of the count needs 3 dB more room. */
/** The audio-clock time of the sound leaving the speaker right now.
 *
 * getOutputTimestamp pairs the sample being played with the moment it was played, so it
 * needs no latency guess and moves smoothly between audio callbacks. Older browsers fall
 * back to the clock minus the reported latency. */
export function heardTime(audio: AudioContext, nowMs: number = performance.now()): number {
  const stamp = audio.getOutputTimestamp?.();
  if (stamp?.contextTime && stamp.performanceTime) {
    return stamp.contextTime + Math.max(0, nowMs - stamp.performanceTime) / 1000;
  }
  return audio.currentTime - heardLatency(audio);
}

/** Seconds from the audio clock to the speaker: buffering plus the device, Bluetooth included. */
export function heardLatency(audio: { baseLatency?: number; outputLatency?: number }): number {
  const total = (audio.baseLatency ?? 0) + (audio.outputLatency ?? 0);
  return Number.isFinite(total) && total > 0 ? Math.min(total, 1) : 0;
}

export function busHeadroomDb(tracks: number): number {
  return BUS_HEADROOM_DB - 10 * Math.log10(Math.max(1, tracks / 3));
}

/** The last stage before the speakers. The browser's limiter lets fast peaks through, and this cannot. */
export function softClip(sample: number): number {
  const level = Math.abs(sample);
  if (level <= SOFT_KNEE) return sample;
  return Math.sign(sample) * (SOFT_KNEE + SOFT_RANGE * Math.tanh((level - SOFT_KNEE) / SOFT_RANGE));
}

/** One channel strip: low cut, EQ, compressor, fader, pan, then sends taken after the fader. */
function channelStrip(Tone: ToneModule, wide: boolean, output: object, reverb?: object, delay?: object): Strip {
  const lowCut = new Tone.Filter({ type: "highpass", frequency: 20, rolloff: -24 });
  const low = new Tone.Filter({ type: "lowshelf", frequency: LOW_SHELF_HZ });
  const mid = new Tone.Filter({ type: "peaking", frequency: 1000, Q: 1 });
  const high = new Tone.Filter({ type: "highshelf", frequency: HIGH_SHELF_HZ });
  const compressor = new Tone.Compressor({ threshold: 0, ratio: 1, knee: 6, attack: 0.01, release: 0.15 });
  const fader = new Tone.Gain(1);
  const pan = new Tone.Panner(0).connect(output as never);
  const reverbSend = new Tone.Gain(0);
  const delaySend = new Tone.Gain(0);
  const nodes: Strip["nodes"] = [lowCut, low, mid, high, compressor, fader, pan, reverbSend, delaySend];
  lowCut.chain(low, mid, high, compressor, fader, pan);
  // Two statements on purpose: connect() returns the node it was called on, so chaining these
  // would wire the fader straight into the effect at full level and skip the send.
  fader.connect(reverbSend);
  fader.connect(delaySend);
  if (reverb) reverbSend.connect(reverb as never);
  if (delay) delaySend.connect(delay as never);

  let input: object = lowCut;
  if (wide) {
    const chorus = new Tone.Chorus({ frequency: 0.6, delayTime: 4, depth: 0.5, spread: 180, wet: 0.45 }).connect(lowCut).start();
    nodes.push(chorus);
    input = chorus;
  }
  const apply = (mix: Mix) => {
    lowCut.frequency.value = mix.lowCutHz;
    low.gain.value = mix.lowDb;
    mid.gain.value = mix.midDb;
    mid.frequency.value = mix.midHz;
    high.gain.value = mix.highDb;
    compressor.threshold.value = -36 * mix.comp;
    compressor.ratio.value = 1 + 5 * mix.comp;
    fader.gain.value = dbToGain(mix.gainDb); // browsers add a compressor's make-up gain themselves
    pan.pan.value = mix.pan;
    reverbSend.gain.value = mix.reverb;
    delaySend.gain.value = mix.delay;
  };
  return { input, nodes, fader, apply };
}

function makeVoice(Tone: ToneModule, layer: Layer, input: object): Voice {
  if (layer.kind === "drums") return layer.instrument === "electronic kit" ? electronicKit(Tone, input) : acousticKit(Tone, input);
  return sampledVoice(Tone, SAMPLED[layer.instrument] ? layer.instrument : "soft lead", input);
}

/** Renders one track through its strip, without room or master, so what is measured is that track. */
async function renderStem(Tone: ToneModule, loop: Loop, layer: Layer): Promise<{ left: Float32Array; right: Float32Array; rate: number }> {
  const beatSeconds = 60 / loop.bpm;
  const seconds = (loop.bars * 4 + 1) * beatSeconds;
  const buffer = await Tone.Offline(async () => {
    const strip = channelStrip(Tone, layer.kind === "chords", Tone.getDestination());
    strip.apply(trackMix(loop, layer));
    const voice = makeVoice(Tone, layer, strip.input);
    await Tone.loaded();
    for (const note of layer.notes) {
      voice.play(note.pitch, note.duration * beatSeconds * 0.97, note.start * beatSeconds, note.velocity);
    }
  }, seconds, 2, 44100);
  return { left: buffer.getChannelData(0), right: buffer.getChannelData(1), rate: buffer.sampleRate };
}

interface Channel {
  key: string;
  voice: Voice;
  strip: Strip;
}

/** Owns Tone.js. Loaded on first use, because browsers refuse audio before a gesture. */
export class Player {
  private Tone?: ToneModule;
  private bus?: object;
  private reverb?: object;
  private delay?: InstanceType<ToneModule["FeedbackDelay"]>;
  private glue?: InstanceType<ToneModule["Compressor"]>;
  private output?: InstanceType<ToneModule["Gain"]>;
  private headroom?: InstanceType<ToneModule["Gain"]>;
  private outputMeter?: InstanceType<ToneModule["Meter"]>;
  private parts: { dispose: () => void }[] = [];
  private channels = new Map<string, Channel>();
  private generation = 0;
  private scheduled = "";

  private async ready(): Promise<ToneModule> {
    if (!this.Tone) {
      const Tone = await import("tone");
      // Playback latency is invisible here, and a bigger buffer stops the dropouts that sound like clipping.
      Tone.setContext(new Tone.Context({ latencyHint: "playback", lookAhead: 0.2 }));
      await Tone.start();
      const safety = new Tone.WaveShaper(softClip, 4096).toDestination();
      safety.oversample = "2x";
      const limiter = new Tone.Limiter(MASTER_CEILING_DB).connect(safety);
      this.outputMeter = new Tone.Meter({ smoothing: 0.7 });
      safety.connect(this.outputMeter);
      this.output = new Tone.Gain(1).connect(limiter);
      this.glue = new Tone.Compressor({ threshold: -16, ratio: 2.5, knee: 6, attack: 0.02, release: 0.2 }).connect(this.output);
      this.headroom = new Tone.Gain(dbToGain(BUS_HEADROOM_DB)).connect(this.glue);
      this.reverb = new Tone.Reverb({ decay: 2.2, preDelay: 0.02, wet: 1 }).connect(this.headroom);
      this.delay = new Tone.FeedbackDelay({ delayTime: 0.3, feedback: 0.32, wet: 1 }).connect(this.headroom);
      this.bus = this.headroom;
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

  /** Beats into the loop at the moment the listener hears, for the playhead.
   *
   * transport.ticks reads the scheduling clock, which runs lookAhead (0.2 s) early, and the
   * output device adds its own delay on top, so the line led the sound by a quarter second
   * or more. The audio clock minus the output latency is what is reaching the ears now. */
  position(): number | null {
    if (!this.Tone || !this.isPlaying()) return null;
    const transport = this.Tone.getTransport();
    const audio = this.Tone.getContext().rawContext as AudioContext;
    return Math.max(0, transport.getTicksAtTime(heardTime(audio))) / transport.PPQ;
  }

  /** Moves faders and EQ straight away, with no gap in the audio. */
  applyMix(loop: Loop): void {
    if (!this.Tone || !this.glue || !this.output || !this.delay) return;
    for (const layer of loop.layers) this.channels.get(layer.id)?.strip.apply(trackMix(loop, layer));
    const master = masterMix(loop);
    const sounding = loop.layers.filter((layer) => layer.notes.length > 0 && !layer.muted).length;
    if (this.headroom) this.headroom.gain.value = dbToGain(busHeadroomDb(sounding));
    this.output.gain.value = dbToGain(master.gainDb);
    this.glue.threshold.value = -6 - 24 * master.glue;
    this.glue.ratio.value = 1 + 3 * master.glue;
    this.delay.delayTime.value = (60 / loop.bpm) * 0.75;
  }

  /** Live levels in dB, for the meters. */
  levels(): Record<string, number> {
    const levels: Record<string, number> = {};
    if (!this.isPlaying()) return levels;
    this.channels.forEach((channel, id) => {
      const value = channel.strip.meter?.getValue();
      if (typeof value === "number") levels[id] = value;
    });
    const out = this.outputMeter?.getValue();
    if (typeof out === "number") levels.master = out;
    return levels;
  }

  /** Renders each track and measures it, so the mix engineer works from the real sound. */
  async measure(loop: Loop): Promise<Readings> {
    const Tone = await this.ready();
    const wasPlaying = this.isPlaying();
    if (wasPlaying) this.stop();
    const anySolo = loop.layers.some((l) => l.solo);
    const sounding = loop.layers.filter((l) => l.notes.length > 0 && !l.muted && (!anySolo || l.solo));
    const stems: Record<string, Reading> = {};
    let sumLeft: Float32Array | undefined;
    let sumRight: Float32Array | undefined;
    let rate = 44100;
    for (const layer of sounding) {
      const stem = await renderStem(Tone, loop, layer);
      stems[layer.id] = analyse(stem.left, stem.right, stem.rate);
      rate = stem.rate;
      sumLeft ??= new Float32Array(stem.left.length);
      sumRight ??= new Float32Array(stem.right.length);
      for (let i = 0; i < stem.left.length; i += 1) {
        sumLeft[i] += stem.left[i];
        sumRight[i] += stem.right[i];
      }
    }
    const empty = new Float32Array(1);
    return { stems, mix: analyse(sumLeft ?? empty, sumRight ?? empty, rate) };
  }

  update(loop: Loop): void {
    if (!this.isPlaying()) return;
    const notes = JSON.stringify(loop.layers.map((l) => [l.id, l.instrument, l.muted, l.solo, l.notes]));
    if (notes === this.scheduled) {
      this.applyMix(loop);
      return;
    }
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
        channel.strip.nodes.forEach((node) => node.dispose());
        this.channels.delete(id);
      }
    }
    for (const layer of loop.layers) {
      if (this.channels.has(layer.id)) continue;
      const strip = channelStrip(Tone, WIDE_TRACKS.includes(layer.kind), this.bus as object, this.reverb, this.delay);
      strip.meter = new Tone.Meter({ smoothing: 0.7 });
      strip.fader.connect(strip.meter);
      strip.nodes.push(strip.meter);
      this.channels.set(layer.id, { key: `${layer.id}|${layer.instrument}`, voice: makeVoice(Tone, layer, strip.input), strip });
    }
    this.applyMix(loop);
    await Tone.loaded();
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
    this.scheduled = JSON.stringify(loop.layers.map((l) => [l.id, l.instrument, l.muted, l.solo, l.notes]));
    const anySolo = loop.layers.some((l) => l.solo);
    for (const layer of loop.layers.filter((l) => !l.muted && (!anySolo || l.solo))) {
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
