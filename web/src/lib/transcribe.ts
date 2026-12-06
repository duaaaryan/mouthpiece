import type { Key, LayerKind, Note } from "./loop";

export interface TranscribeReply {
  notes: Note[];
  /** Fractional pitch held for each melodic note, for the tidy pass. */
  sung?: number[];
  bars: 1 | 2 | 4 | 8 | 16;
  key?: Key;
  detected_key?: Key;
  octaves_moved?: number;
  warnings: string[];
}

interface TranscribeOptions {
  kind: LayerKind;
  audio: Blob;
  bpm: number;
  bars: number;
  key?: Key | null;
  latencyMs?: number;
}

export async function transcribe(options: TranscribeOptions): Promise<TranscribeReply> {
  const { kind, audio, bpm, bars, key, latencyMs = 0 } = options;
  const form = new FormData();
  form.append("audio", audio, "take.wav");
  form.append("bpm", String(bpm));
  form.append("bars", String(bars));
  form.append("latency_ms", String(latencyMs));
  if (kind !== "drums") {
    form.append("layer", kind);
    if (key) form.append("key", `${key.tonic} ${key.mode}`);
  }
  const route = kind === "drums" ? "drums" : "melody";
  const response = await fetch(`/audio/transcribe/${route}`, { method: "POST", body: form });
  if (!response.ok) {
    if (response.status >= 500) throw new Error("The audio service is not running.");
    const { detail } = await response.json().catch(() => ({ detail: "Transcription failed." }));
    throw new Error(String(detail));
  }
  return response.json();
}
