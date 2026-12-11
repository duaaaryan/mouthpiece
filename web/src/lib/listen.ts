import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { GRID, TONICS, type Note } from "./loop";
import { MODEL, PlanFailed, type PlanClient, type TokenUsage } from "./plan-claude";

/** EXPERIMENT, not wired into the app. Claude reads the voice itself, step by step, and writes
 * the notes. The API takes no audio, so the voice arrives as the pitch, level and re-attacks a
 * tracker measured at every sixteenth.
 *
 * Measured on the HumTrans tune half (78 clips, Opus 5.5 low effort, about $1.40 a run), lagged
 * F1 against 0.755 for the transcriber alone: 0.710 without re-attack marks (it merged real
 * repeated notes), 0.713 with them (it split too eagerly). Run it with scripts/listen-eval.ts. */

/** One grid step of the voice: fractional MIDI pitch (null when nobody sang), level 0 to 1, and
 * whether the level dipped and came back there (a re-sung note). */
export type Step = [number | null, number, boolean?];

export interface Take {
  bpm: number;
  bars: number;
  key: { tonic: (typeof TONICS)[number]; mode: "major" | "minor" };
  /** What the transcriber made of it, as a starting point. */
  notes: Note[];
  /** The voice per sixteenth step, in the same register as notes. */
  contour: Step[];
}

/** A note must be heard to stand: voiced for this share of its span, within this many semitones. */
export const EVIDENCE = { voiced: 0.5, semitones: 1.0, maxNotesPerInput: 1.5 } as const;

const SYSTEM = `You transcribe a hummed melody. A singer hummed one line against a click at a known
tempo. You get what a pitch tracker measured at every sixteenth-note step: the pitch held (a
fractional MIDI number, "-" where nobody sang), the loudness from 0 to 9, and "*" where the loudness
dipped and came back: the singer re-attacked there, as in "da-da". You also get the notes an
automatic transcriber made from the same voice, which are a fair first draft with known faults.

Write the notes the singer meant: one note per sung note, on the sixteenth grid.

How to read the voice:
- A held note keeps roughly one pitch across steps, with wobble and vibrato up to about half a
  semitone. It is ONE note however much it wavers. The draft often chops held notes into repeats.
- A slide or scoop moves steadily through pitches for a step or two before it settles. The note is
  the pitch it settles on, starting where the slide starts. Do not write the pitches passed through.
- A new note starts where the pitch moves to a new level and stays, or at a "*" step: a re-attack on
  the same pitch is a new note, even with no change in pitch. Without a "*", the same pitch
  continuing is one note. Respect every "*": singers often repeat a note several times in a row.
- Steps marked "-" or with loudness 0 to 1 are silence or breath: no note there.
- Amateur singers drift flat or sharp. Choose the semitone that fits the key and the line when a held
  pitch sits between two. The key named is a guess; judge it from the whole line.
- A note may end before the next starts. Keep rests where the voice stopped.

Rules, because notes breaking them are rejected along with the whole answer: every note must sit
where the voice was sounding for at least half its length, within a semitone of what was sung there.
Starts and lengths are multiples of 0.25 beats. Notes may not overlap or leave the loop.

summary is shown to the singer: one short sentence on what you changed from the draft.`;

const NoteSchema = z.object({ pitch: z.number().int(), start: z.number(), duration: z.number() });
export const ListenSchema = z.object({ notes: z.array(NoteSchema), summary: z.string() });
export type Listening = z.infer<typeof ListenSchema>;

const fixed = (value: number | null) => (value === null ? "-" : value.toFixed(1));

export function describeVoice(take: Take): string {
  const steps = take.contour.map(([pitch, level, attack], index) => `${(index * GRID).toFixed(2)} ${fixed(pitch)} ${Math.round(level * 9)}${attack ? " *" : ""}`);
  const draft = take.notes.map((n) => `${n.start} +${n.duration} ${n.pitch}`);
  return [
    `Tempo ${take.bpm} bpm, ${take.bars} bars (${take.bars * 4} beats). Key guessed: ${take.key.tonic} ${take.key.mode}.`,
    "Voice, one line per sixteenth step: beat, pitch, loudness 0-9, * where it re-attacked",
    ...steps,
    "",
    "Draft notes: start beat, +length in beats, MIDI pitch",
    ...draft,
  ].join("\n");
}

const onGrid = (value: number) => Math.abs(value / GRID - Math.round(value / GRID)) < 1e-6;

/** All or nothing: returns the notes, or throws when any note lacks evidence in the voice. */
export function applyListening(take: Take, listening: Listening): Note[] {
  const limit = take.bars * 4;
  if (listening.notes.length > Math.ceil(take.notes.length * EVIDENCE.maxNotesPerInput) + 4) {
    throw new PlanFailed("Claude wrote far more notes than were sung.");
  }
  const notes = [...listening.notes].sort((a, b) => a.start - b.start);
  let end = 0;
  return notes.map((note) => {
    if (!onGrid(note.start) || !onGrid(note.duration) || note.duration <= 0) throw new PlanFailed("A note is off the grid.");
    if (note.start < end - 1e-6 || note.start + note.duration > limit + 1e-6) throw new PlanFailed("Notes overlap or leave the loop.");
    end = note.start + note.duration;
    const first = Math.round(note.start / GRID);
    const span = take.contour.slice(first, first + Math.round(note.duration / GRID));
    const sung = span.filter(([pitch, level]) => pitch !== null && level > 0.1).map(([pitch]) => pitch as number);
    if (span.length === 0 || sung.length / span.length < EVIDENCE.voiced) throw new PlanFailed(`Nothing was sung at beat ${note.start}.`);
    const middle = [...sung].sort((a, b) => a - b).at(Math.floor(sung.length / 2)) as number;
    if (Math.abs(middle - note.pitch) > EVIDENCE.semitones) throw new PlanFailed(`The note at beat ${note.start} is not the pitch that was sung.`);
    const near = take.notes.find((n) => n.start <= note.start && note.start < n.start + n.duration);
    return { pitch: note.pitch, start: note.start, duration: note.duration, velocity: near?.velocity ?? 0.8 };
  });
}

export async function listen(take: Take, client: PlanClient = new Anthropic() as unknown as PlanClient, model: string = MODEL): Promise<Listening> {
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 32000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(ListenSchema) },
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral", ttl: "1h" } }],
    messages: [{ role: "user", content: describeVoice(take) }],
  } as never);
  const reply = (await stream.finalMessage()) as Awaited<ReturnType<ReturnType<PlanClient["beta"]["messages"]["stream"]>["finalMessage"]>> & { usage?: Partial<TokenUsage> };
  const { input_tokens = 0, output_tokens = 0, cache_read_input_tokens = 0 } = reply.usage ?? {};
  console.log(`Listen tokens: ${cache_read_input_tokens} cached, ${input_tokens} new, ${output_tokens} out`);
  if (reply.stop_reason === "refusal") throw new PlanFailed("Claude declined to transcribe this take.");
  if (reply.stop_reason === "max_tokens") throw new PlanFailed("The transcription ran too long.");
  const parsed = ListenSchema.safeParse(reply.parsed_output);
  if (!parsed.success) throw new PlanFailed("Claude's notes came back unreadable.");
  return parsed.data;
}
