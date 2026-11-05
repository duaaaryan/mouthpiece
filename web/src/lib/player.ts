import type { Layer, Loop } from "./loop";
import { HAT, KICK, SNARE } from "./loop";

type ToneModule = typeof import("tone");
type Voice = { play: (pitch: number, seconds: number, time: number, velocity: number) => void; dispose: () => void };

function melodicVoice(Tone: ToneModule, instrument: string, output: AudioNodeLike): Voice {
  const poly = (synth: typeof Tone.Synth | typeof Tone.FMSynth, options: object, volume: number) => {
    const node = new Tone.PolySynth(synth as typeof Tone.Synth, options).connect(output as never);
    node.volume.value = volume;
    return node;
  };
  const mono = (type: "sine" | "triangle" | "sawtooth", cutoff: number, volume: number) => {
    const filter = new Tone.Filter(cutoff, "lowpass").connect(output as never);
    const node = new Tone.MonoSynth({
      oscillator: { type },
      envelope: { attack: 0.01, decay: 0.2, sustain: 0.7, release: 0.15 },
      filterEnvelope: { attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.2, baseFrequency: cutoff / 2, octaves: 1.5 },
    }).connect(filter);
    node.volume.value = volume;
    return { node, dispose: () => { node.dispose(); filter.dispose(); } };
  };
  const wrap = (node: { triggerAttackRelease: (...args: never[]) => unknown; dispose: () => unknown }, extra?: () => void): Voice => ({
    play: (pitch, seconds, time, velocity) =>
      (node.triggerAttackRelease as (f: number, d: number, t: number, v: number) => void)(
        Tone.Frequency(pitch, "midi").toFrequency(), seconds, time, velocity,
      ),
    dispose: () => { node.dispose(); extra?.(); },
  });

  switch (instrument) {
    case "rhodes":
      return wrap(poly(Tone.FMSynth, {
        harmonicity: 3.01, modulationIndex: 6,
        envelope: { attack: 0.005, decay: 1.1, sustain: 0.25, release: 0.7 },
        modulationEnvelope: { attack: 0.005, decay: 0.4, sustain: 0.1, release: 0.4 },
      }, -8));
    case "pluck":
      return wrap(poly(Tone.Synth, {
        oscillator: { type: "fatsawtooth", count: 2, spread: 14 },
        envelope: { attack: 0.003, decay: 0.22, sustain: 0.05, release: 0.2 },
      }, -14));
    case "bell":
      return wrap(poly(Tone.FMSynth, {
        harmonicity: 5.01, modulationIndex: 10,
        envelope: { attack: 0.002, decay: 0.9, sustain: 0.05, release: 0.9 },
      }, -12));
    case "warm pad":
      return wrap(poly(Tone.Synth, {
        oscillator: { type: "fatsawtooth", count: 3, spread: 22 },
        envelope: { attack: 0.25, decay: 0.3, sustain: 0.7, release: 0.8 },
      }, -22));
    case "organ":
      return wrap(poly(Tone.Synth, {
        oscillator: { type: "custom", partials: [1, 0.6, 0.35, 0.2] },
        envelope: { attack: 0.01, decay: 0.05, sustain: 0.9, release: 0.1 },
      }, -16));
    case "sub": {
      const { node, dispose } = mono("sine", 500, -5);
      return { ...wrap(node), dispose };
    }
    case "round": {
      const { node, dispose } = mono("triangle", 900, -6);
      return { ...wrap(node), dispose };
    }
    case "saw": {
      const { node, dispose } = mono("sawtooth", 700, -13);
      return { ...wrap(node), dispose };
    }
    default:
      return wrap(poly(Tone.Synth, {
        oscillator: { type: "triangle" },
        envelope: { attack: 0.02, decay: 0.2, sustain: 0.6, release: 0.35 },
      }, -8));
  }
}

function drumVoice(Tone: ToneModule, output: AudioNodeLike): Voice {
  const kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 6, envelope: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.1 } }).connect(output as never);
  kick.volume.value = -4;
  const snareTone = new Tone.Filter(2200, "bandpass").connect(output as never);
  const snare = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.16, sustain: 0 } }).connect(snareTone);
  snare.volume.value = -6;
  const hatTone = new Tone.Filter(8000, "highpass").connect(output as never);
  const hat = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.045, sustain: 0 } }).connect(hatTone);
  hat.volume.value = -12;
  return {
    play: (pitch, _seconds, time, velocity) => {
      if (pitch === KICK) kick.triggerAttackRelease("C1", 0.2, time, velocity);
      else if (pitch === SNARE) snare.triggerAttackRelease(0.16, time, velocity);
      else if (pitch === HAT) hat.triggerAttackRelease(0.05, time, velocity);
    },
    dispose: () => { kick.dispose(); snare.dispose(); hat.dispose(); snareTone.dispose(); hatTone.dispose(); },
  };
}

type AudioNodeLike = object;

/** Owns Tone.js. Loaded on first use, because browsers refuse audio before a gesture. */
export class Player {
  private Tone?: ToneModule;
  private output?: AudioNodeLike;
  private parts: { dispose: () => void }[] = [];
  private voices: Voice[] = [];

  private async ready(): Promise<ToneModule> {
    if (!this.Tone) {
      const Tone = await import("tone");
      await Tone.start();
      const limiter = new Tone.Limiter(-1).toDestination();
      const reverb = new Tone.Reverb({ decay: 1.6, wet: 0.14 }).connect(limiter);
      this.output = reverb;
      this.Tone = Tone;
    }
    return this.Tone;
  }

  async play(loop: Loop): Promise<void> {
    const Tone = await this.ready();
    this.schedule(loop);
    const transport = Tone.getTransport();
    transport.stop();
    transport.position = 0;
    transport.start("+0.05");
  }

  stop(): void {
    this.Tone?.getTransport().stop();
    this.clear();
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
    if (this.isPlaying()) this.schedule(loop);
  }

  private clear(): void {
    this.parts.forEach((part) => part.dispose());
    this.voices.forEach((voice) => voice.dispose());
    this.parts = [];
    this.voices = [];
  }

  private schedule(loop: Loop): void {
    const Tone = this.Tone as ToneModule;
    this.clear();
    const transport = Tone.getTransport();
    transport.bpm.value = loop.bpm;
    transport.loop = true;
    transport.loopStart = 0;
    transport.loopEnd = `${loop.bars}m`;
    const beatSeconds = 60 / loop.bpm;
    for (const layer of loop.layers.filter((l: Layer) => !l.muted)) {
      const voice = layer.kind === "drums"
        ? drumVoice(Tone, this.output as AudioNodeLike)
        : melodicVoice(Tone, layer.instrument, this.output as AudioNodeLike);
      this.voices.push(voice);
      const events = layer.notes.map((note) => ({
        time: `${Math.round(note.start * transport.PPQ)}i`,
        note,
      }));
      const part = new Tone.Part((time, { note }) => {
        voice.play(note.pitch, note.duration * beatSeconds * 0.95, time, note.velocity);
      }, events);
      part.start(0);
      this.parts.push(part);
    }
  }
}
