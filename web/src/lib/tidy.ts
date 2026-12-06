import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { GRID, TONICS, type Note } from "./loop";
import { MODEL, PlanFailed, type PlanClient, type TokenUsage } from "./plan-claude";

/** How far Claude may move a note from what was heard. Past these it is inventing. */
export const TIDY_LIMITS = { semitonesFromSung: 2, beatsFromHeard: 0.5, keepAtLeast: 0.5 } as const;

const SYSTEM = `You tidy a hummed melody that a pitch tracker has turned into notes. The singer
hummed against a click at a known tempo. Your job is to return the line they meant, and nothing more.

You get, for each note: its index, start and length in beats (on a sixteenth-note grid), the semitone
it was snapped to, and the pitch the singer actually held as a fractional MIDI number, with how far
off it was. You also get the tempo, the loop length and the key the tracker chose.

What usually goes wrong, and what to do:
- Out of tune notes. Amateur singers drift. A note held 0.4 to 0.6 of a semitone from two candidates
  is a guess: pick the one that fits the key and the line. A note held within about 0.25 of an
  out-of-key semitone was probably meant, so keep it chromatic.
- A wrong key. If several held pitches sit well between scale notes, the tracker may have picked
  the wrong key. Judge the key from the whole line before deciding single notes.
- Timing. People land a sixteenth early or late. When a phrase repeats, or a note sits one sixteenth
  off a beat or half-beat that its neighbours fall on, move it onto that position. Keep syncopation
  that is consistent; do not straighten a rhythm that was clearly meant.
- Scoops and splits. A one-sixteenth note right before or after a longer note within two semitones is
  usually the voice sliding in or out. Merge it into the longer note by deleting it and extending
  the neighbour. Two touching notes on the same pitch with no clear re-attack may be one held note.

Rules you must follow, because anything else is rejected:
- Never add a note that is not in the input. Every note you return names the input note it came
  from in "from", and each input note can be used at most once.
- Stay within ${TIDY_LIMITS.semitonesFromSung} semitones of the pitch that was sung for that note,
  and within ${TIDY_LIMITS.beatsFromHeard} beats of where it started.
- Starts and lengths are multiples of 0.25 beats. Notes may not overlap. Everything stays inside the loop.
- Leave a note exactly as it is when nothing is wrong with it. Most notes need no change.

summary is shown to the singer: one short sentence saying what you fixed, or that it was already clean.`;

const TidyNoteSchema = z.object({
  from: z.number().int().describe("index of the input note this came from"),
  pitch: z.number().int(),
  start: z.number(),
  duration: z.number(),
});
export const TidyPlanSchema = z.object({ notes: z.array(TidyNoteSchema), summary: z.string() });
export type TidyPlan = z.infer<typeof TidyPlanSchema>;

export interface TidyInput {
  bpm: number;
  bars: number;
  key: { tonic: (typeof TONICS)[number]; mode: "major" | "minor" };
  notes: Note[];
  /** Fractional pitch held for each note, same register as notes. */
  sung: number[];
}

function name(pitch: number): string {
  return `${TONICS[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}

export function describeTake(input: TidyInput): string {
  const rows = input.notes.map((note, index) => {
    const sung = input.sung[index] ?? note.pitch;
    const cents = Math.round((sung - note.pitch) * 100);
    return `${index}: start ${note.start} length ${note.duration} snapped ${note.pitch} (${name(note.pitch)}) sung ${sung.toFixed(2)} (${cents >= 0 ? "+" : ""}${cents} cents)`;
  });
  return [
    `Tempo ${input.bpm} bpm, ${input.bars} bars (${input.bars * 4} beats), key chosen by the tracker: ${input.key.tonic} ${input.key.mode}.`,
    "Notes:",
    ...rows,
  ].join("\n");
}

const onGrid = (value: number) => Math.abs(value / GRID - Math.round(value / GRID)) < 1e-6;

/** All or nothing: returns the tidied notes, or throws when any note breaks a limit. */
export function applyTidy(input: TidyInput, plan: TidyPlan): Note[] {
  const used = new Set<number>();
  const limit = input.bars * 4;
  const notes = [...plan.notes].sort((a, b) => a.start - b.start);
  if (notes.length < Math.ceil(input.notes.length * TIDY_LIMITS.keepAtLeast)) throw new PlanFailed("The tidy dropped too many notes.");
  let end = 0;
  return notes.map((note) => {
    const source = input.notes[note.from];
    if (!source || used.has(note.from)) throw new PlanFailed(`The tidy referred to note ${note.from} twice or not at all.`);
    used.add(note.from);
    const sung = input.sung[note.from] ?? source.pitch;
    if (Math.abs(note.pitch - sung) > TIDY_LIMITS.semitonesFromSung + 0.5) throw new PlanFailed(`Note ${note.from} moved too far from what was sung.`);
    if (Math.abs(note.start - source.start) > TIDY_LIMITS.beatsFromHeard + 1e-6) throw new PlanFailed(`Note ${note.from} moved too far in time.`);
    if (!onGrid(note.start) || !onGrid(note.duration) || note.duration <= 0) throw new PlanFailed(`Note ${note.from} is off the grid.`);
    if (note.start < end - 1e-6 || note.start + note.duration > limit + 1e-6) throw new PlanFailed(`Note ${note.from} overlaps or leaves the loop.`);
    end = note.start + note.duration;
    return { pitch: note.pitch, start: note.start, duration: note.duration, velocity: source.velocity };
  });
}

export async function planTidy(
  input: TidyInput,
  client: PlanClient = new Anthropic() as unknown as PlanClient,
  model: string = MODEL,
): Promise<TidyPlan> {
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(TidyPlanSchema) },
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral", ttl: "1h" } }],
    messages: [{ role: "user", content: describeTake(input) }],
  } as never);
  const reply = (await stream.finalMessage()) as Awaited<ReturnType<ReturnType<PlanClient["beta"]["messages"]["stream"]>["finalMessage"]>> & { usage?: Partial<TokenUsage> };
  const { input_tokens = 0, output_tokens = 0, cache_read_input_tokens = 0 } = reply.usage ?? {};
  console.log(`Tidy tokens: ${cache_read_input_tokens} cached, ${input_tokens} new, ${output_tokens} out`);
  if (reply.stop_reason === "refusal") throw new PlanFailed("Claude declined to tidy this take.");
  if (reply.stop_reason === "max_tokens") throw new PlanFailed("The tidy ran too long.");
  const plan = TidyPlanSchema.safeParse(reply.parsed_output);
  if (!plan.success) throw new PlanFailed("The tidy came back unreadable.");
  return plan.data;
}
