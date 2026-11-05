/** What a rendered track measures like. Pure maths, so it runs the same in tests and the browser. */

export const BAND_HZ = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const FFT_SIZE = 4096;
const FLOOR_DB = -96;

export interface Reading {
  peakDb: number;
  rmsDb: number;
  crestDb: number;
  bandsDb: number[];
  centroidHz: number;
  width: number;
  activity: number;
}

const toDb = (power: number) => (power > 0 ? Math.max(FLOOR_DB, 10 * Math.log10(power)) : FLOOR_DB);

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const step = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < size / 2; k += 1) {
        const cos = Math.cos(step * k);
        const sin = Math.sin(step * k);
        const a = start + k;
        const b = a + size / 2;
        const tre = re[b] * cos - im[b] * sin;
        const tim = re[b] * sin + im[b] * cos;
        re[b] = re[a] - tre;
        im[b] = im[a] - tim;
        re[a] += tre;
        im[a] += tim;
      }
    }
  }
}

/** Reads a stereo render. Loudness counts only the moments a track is playing, so sparse parts are fair. */
export function analyse(left: Float32Array, right: Float32Array, sampleRate: number): Reading {
  const length = left.length;
  let peak = 0;
  let mid = 0;
  let side = 0;
  const blockSize = Math.round(sampleRate * 0.05);
  const blocks: number[] = [];
  for (let start = 0; start < length; start += blockSize) {
    let sum = 0;
    const end = Math.min(length, start + blockSize);
    for (let i = start; i < end; i += 1) {
      const l = left[i];
      const r = right[i];
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      sum += (l * l + r * r) / 2;
      mid += ((l + r) / 2) ** 2;
      side += ((l - r) / 2) ** 2;
    }
    blocks.push(sum / (end - start));
  }
  const loudest = Math.max(0, ...blocks);
  const active = blocks.filter((power) => power > loudest * 0.001 && power > 1e-9);
  const rms = active.length ? active.reduce((a, b) => a + b, 0) / active.length : 0;

  const window = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE));
  const windowPower = window.reduce((sum, w) => sum + w * w, 0);
  const spectrum = new Float64Array(FFT_SIZE / 2);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  let frames = 0;
  for (let start = 0; start + FFT_SIZE <= length; start += FFT_SIZE / 2) {
    let energy = 0;
    for (let i = 0; i < FFT_SIZE; i += 1) {
      const sample = (left[start + i] + right[start + i]) / 2;
      energy += sample * sample;
      re[i] = sample * window[i];
      im[i] = 0;
    }
    if (energy / FFT_SIZE < 1e-9) continue;
    fft(re, im);
    for (let bin = 0; bin < FFT_SIZE / 2; bin += 1) spectrum[bin] += re[bin] * re[bin] + im[bin] * im[bin];
    frames += 1;
  }
  const hzPerBin = sampleRate / FFT_SIZE;
  const bands = new Array<number>(BAND_HZ.length).fill(0);
  let weighted = 0;
  let total = 0;
  for (let bin = 1; bin < FFT_SIZE / 2; bin += 1) {
    const hz = bin * hzPerBin;
    const power = (2 * spectrum[bin]) / (Math.max(1, frames) * windowPower * FFT_SIZE);
    const band = Math.min(BAND_HZ.length - 1, Math.max(0, Math.round(Math.log2(hz / BAND_HZ[0]))));
    bands[band] += power;
    weighted += hz * power;
    total += power;
  }
  const peakDb = peak > 0 ? 20 * Math.log10(peak) : FLOOR_DB;
  const rmsDb = toDb(rms);
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    peakDb: round(peakDb),
    rmsDb: round(rmsDb),
    crestDb: round(peakDb - rmsDb),
    bandsDb: bands.map((power) => round(toDb(power))),
    centroidHz: Math.round(total ? weighted / total : 0),
    width: mid + side > 0 ? Math.round((side / (mid + side)) * 100) / 100 : 0,
    activity: blocks.length ? Math.round((active.length / blocks.length) * 100) / 100 : 0,
  };
}
