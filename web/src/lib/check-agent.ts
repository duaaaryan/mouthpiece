import Anthropic, { toFile } from "@anthropic-ai/sdk";
import { GRID, TONICS, type Note } from "./loop";
import { MODEL, PlanFailed } from "./plan-claude";

/** Claude checks a take against the audio itself. It gets the recording and a code sandbox
 * (numpy and scipy, no internet), measures pitch and loudness, and corrects the draft notes.
 *
 * Measured on HumTrans real humming, lagged F1: 0.791 -> 0.838 on 10 tune-half clips (9 better,
 * none worse) and 0.785 -> 0.827 on 20 held-out clips (13 better, 2 worse), about $0.12 and
 * 30 s a take on Opus 5.5 at medium effort. A table of pitch numbers without tools scored 0.713. */

export interface CheckTake {
  audio: Blob;
  bpm: number;
  bars: number;
  key: { tonic: (typeof TONICS)[number]; mode: "major" | "minor" };
  /** Time from the click to the recording, which the transcriber already took off. */
  latencyMs: number;
  /** The transcriber's notes, as they stand in the loop. */
  notes: Note[];
}

export interface CheckResult {
  notes: Note[];
  summary: string;
  codeRuns: number;
}

const SYSTEM = `You are an expert music transcriber with a Python sandbox (numpy and scipy, no
internet). A person hummed, sang or whistled one line against a click. Write the notes they meant.

Work like an engineer: load the audio, look at it, measure. Track pitch frame by frame
(autocorrelation or YIN, voiced frames only), measure the loudness envelope, find where notes start
(a pitch move that settles, or a loudness dip and re-attack on the same pitch), and check the draft
note by note against what you measured. Held notes that wobble are one note. Slides into a note
belong to the note they settle on. Repeated notes with a dip between them are separate notes.
Choose the semitone that fits the key when a held pitch sits between two.

Times are in beats: beat = (seconds - latency) * bpm / 60, where latency is given in the request.
Snap starts and lengths to multiples of 0.25 beats. No overlaps. The draft was moved by whole
octaves for playback, so write every note in the same octaves the draft uses.

When you are done, end with ONE fenced json block and nothing after it:
{"notes": [{"pitch": 60, "start": 0.0, "duration": 1.0}, ...], "summary": "one short sentence for the singer"}`;

const MAX_TURNS = 8;

interface Block { type: string; text?: string }
interface Reply {
  content: Block[];
  stop_reason: string | null;
  container?: { id: string } | null;
}

/** Notes back from Claude, made safe for the loop: on the grid, in range, inside the loop,
 * one at a time. Throws when the answer cannot be a version of this take. */
export function settleNotes(take: Pick<CheckTake, "bars" | "notes">, raw: { pitch: number; start: number; duration: number }[]): Note[] {
  const limit = take.bars * 4;
  const pitches = take.notes.map((n) => n.pitch).sort((a, b) => a - b);
  const middle = pitches.at(Math.floor(pitches.length / 2)) ?? 60;
  const snapped = raw
    .map((n) => ({
      pitch: Math.round(n.pitch),
      start: Math.round(n.start / GRID) * GRID,
      duration: Math.max(GRID, Math.round(n.duration / GRID) * GRID),
    }))
    .filter((n) => Number.isFinite(n.pitch) && n.start >= 0 && n.start < limit)
    .sort((a, b) => a.start - b.start);
  if (snapped.length === 0) throw new PlanFailed("Claude found no notes in this take.");
  if (snapped.length > take.notes.length * 2 + 16) throw new PlanFailed("Claude heard far more notes than were sung.");
  if (snapped.some((n) => n.pitch < 0 || n.pitch > 127 || Math.abs(n.pitch - middle) > 19)) {
    throw new PlanFailed("Claude moved notes out of the take's range.");
  }
  const notes: Note[] = [];
  for (const n of snapped) {
    const last = notes.at(-1);
    if (last && last.start === n.start) continue; // two notes at one start: keep the first
    if (last && last.start + last.duration > n.start) last.duration = n.start - last.start;
    const near = take.notes.find((d) => d.start <= n.start && n.start < d.start + d.duration);
    notes.push({ ...n, duration: Math.min(n.duration, limit - n.start), velocity: near?.velocity ?? 0.8 });
  }
  return notes;
}

export async function checkTake(take: CheckTake, client: Anthropic = new Anthropic()): Promise<CheckResult> {
  const file = await client.files.upload({ file: await toFile(take.audio, "take.wav", { type: "audio/wav" }) });
  const draft = take.notes.map((n) => `${n.start} +${n.duration} ${n.pitch}`).join("\n");
  const messages: unknown[] = [{
    role: "user",
    content: [
      {
        type: "text",
        text: `The take is attached as take.wav. Tempo ${take.bpm} bpm, loop ${take.bars} bars (${take.bars * 4} beats), key ${take.key.tonic} ${take.key.mode}, latency ${(take.latencyMs / 1000).toFixed(3)} s.\n\nDraft notes (start beat, +length, MIDI pitch):\n${draft}`,
      },
      { type: "container_upload", file_id: file.id },
    ],
  }];
  let container: string | undefined;
  let text = "";
  let codeRuns = 0;
  try {
    for (let turn = 0; turn < MAX_TURNS; turn += 1) {
      const reply = (await client.messages.stream({
        model: MODEL,
        max_tokens: 32000,
        system: SYSTEM,
        messages,
        tools: [{ type: "code_execution_20250825", name: "code_execution" }],
        output_config: { effort: "medium" },
        ...(container ? { container } : {}),
      } as never).finalMessage()) as unknown as Reply;
      container = reply.container?.id ?? container;
      codeRuns += reply.content.filter((b) => b.type === "server_tool_use").length;
      text = reply.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      messages.push({ role: "assistant", content: reply.content });
      if (reply.stop_reason === "refusal") throw new PlanFailed("Claude declined to check this take.");
      if (reply.stop_reason === "pause_turn") continue;
      if (/```json/.test(text)) break;
      messages.push({ role: "user", content: "Give the final fenced json block now." });
    }
  } finally {
    await client.files.delete(file.id).catch(() => undefined);
  }
  const block = text.match(/```json\s*([\s\S]*?)```/);
  if (!block) throw new PlanFailed("Claude did not finish checking this take.");
  let parsed: { notes?: { pitch: number; start: number; duration: number }[]; summary?: string };
  try {
    parsed = JSON.parse(block[1]);
  } catch {
    throw new PlanFailed("Claude's notes came back unreadable.");
  }
  return { notes: settleNotes(take, parsed.notes ?? []), summary: parsed.summary ?? "", codeRuns };
}
