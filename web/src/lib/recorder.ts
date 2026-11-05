import { encodeWav } from "./wav";

export interface TakeOptions {
  bpm: number;
  bars: number;
  countInBeats?: number;
  click?: boolean;
  onBeat?: (phase: "count" | "record", beat: number) => void;
  /** Input level from 0 to 1, about 60 times a second, so a dead mic is obvious. */
  onLevel?: (level: number) => void;
}

export interface Take {
  wav: Blob;
  latencyMs: number;
}

const TAIL_SECONDS = 0.15; // keeps the end of the last note

function scheduleClick(ctx: AudioContext, at: number, accent: boolean): void {
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.frequency.value = accent ? 1500 : 1000;
  gain.gain.setValueAtTime(accent ? 0.3 : 0.18, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + 0.05);
  oscillator.connect(gain).connect(ctx.destination);
  oscillator.start(at);
  oscillator.stop(at + 0.06);
}

function watchLevel(ctx: AudioContext, source: AudioNode, onLevel?: (level: number) => void) {
  if (!onLevel) return () => {};
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  let frame = requestAnimationFrame(function tick() {
    analyser.getFloatTimeDomainData(samples);
    onLevel(Math.min(1, Math.max(...samples.map(Math.abs)) * 1.4));
    frame = requestAnimationFrame(tick);
  });
  return () => cancelAnimationFrame(frame);
}

/** Records one take on the grid: a bar of clicks, then exactly `bars` of audio. */
export async function recordTake(options: TakeOptions): Promise<Take> {
  const { bpm, bars, countInBeats = 4, click = true, onBeat, onLevel } = options;
  const stream = await navigator.mediaDevices.getUserMedia({
    // Browser voice processing is built for calls and flattens pitch and transients.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const ctx = new AudioContext();
  try {
    await ctx.resume();
    await ctx.audioWorklet.addModule("/capture-worklet.js");
    const source = ctx.createMediaStreamSource(stream);
    const capture = new AudioWorkletNode(ctx, "mouthpiece-capture", { numberOfOutputs: 0 });
    const blocks: { frame: number; samples: Float32Array }[] = [];
    capture.port.onmessage = ({ data }) => blocks.push(data);
    source.connect(capture);
    const stopMeter = watchLevel(ctx, source, onLevel);

    const beatSeconds = 60 / bpm;
    const beats = bars * 4;
    const first = ctx.currentTime + 0.25;
    const takeStart = first + countInBeats * beatSeconds;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (let beat = 0; beat < countInBeats + beats; beat += 1) {
      const at = first + beat * beatSeconds;
      const counting = beat < countInBeats;
      if (counting || click) scheduleClick(ctx, at, beat % 4 === 0);
      const delay = Math.max(0, (at - ctx.currentTime) * 1000);
      timers.push(
        setTimeout(
          () => onBeat?.(counting ? "count" : "record", counting ? beat : beat - countInBeats),
          delay,
        ),
      );
    }

    const seconds = beats * beatSeconds + TAIL_SECONDS;
    await new Promise((resolve) => {
      timers.push(setTimeout(resolve, (takeStart + seconds - ctx.currentTime) * 1000 + 60));
    });
    stopMeter();
    source.disconnect();
    timers.forEach(clearTimeout);

    const startFrame = Math.round(takeStart * ctx.sampleRate);
    const length = Math.round(seconds * ctx.sampleRate);
    const take = new Float32Array(length);
    for (const { frame, samples } of blocks) {
      const offset = frame - startFrame;
      const from = Math.max(0, -offset);
      const to = Math.min(samples.length, length - offset);
      if (to > from) take.set(samples.subarray(from, to), offset + from);
    }
    const latencyMs = Math.round((ctx.baseLatency + (ctx.outputLatency ?? 0)) * 1000);
    return { wav: encodeWav(take, ctx.sampleRate), latencyMs };
  } finally {
    stream.getTracks().forEach((track) => track.stop());
    await ctx.close();
  }
}
