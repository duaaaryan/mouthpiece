import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { INSTRUMENTS, pitchName, type Layer, type Loop } from "./loop";
import { EditPlanSchema, type EditPlan } from "./ops";

export const MODEL = "claude-sonnet-5-5";
const EFFORT = process.env.MOUTHPIECE_EDIT_EFFORT ?? "medium";

const SYSTEM = `You are the musical collaborator inside Mouthpiece. Producers hum an idea, and you
help them grow it into a loop. Treat their requests as a session musician would: listen to what is
already there, then play something that serves it.

You act through operations. Use write_notes whenever the request needs new musical material:
improvising, counter-melodies, basslines, drum patterns, fills, variations, rewriting a part. Write
real music. Give lines shape, leave space, answer the melody instead of doubling it, and vary the
repeats so four bars do not sound like one bar copied. The improv track is yours for improvised
lines. Do not touch the person's melody unless they ask you to change it.

write_notes facts:
- pitch is a MIDI note number. start and duration are in beats, on a sixteenth-note grid (0.25).
- The loop is bars x 4 beats long. velocity is 0.1 to 1, and it matters: accents make a groove.
- Drums use exactly 36 kick, 38 snare and 42 closed hat.
- Good ranges: bass 28 to 52, chords 48 to 72, melody and improv 60 to 84.
- write_notes replaces that track. To change part of a track, send the whole track.
- Pitches are moved into the key and times onto the grid before they play, so stay in key.

Other operations:
- add_chords takes one scale degree per bar, 0 for the tonic through 6, and repeats it to fill the
  loop. Choose the progression yourself by reading the melody. Check which chord tones each bar
  of melody leans on.
- change_mode, transpose, shift_octave, set_tempo, set_dynamics and set_instrument adjust what is there.
- set_feel half or double is for half-time and double-time.
- set_style changes the sound palette to lofi, house, pop or hiphop. It writes no notes, so pair it
  with set_tempo and write_notes when the style calls for a new groove.
- Instruments: melody ${INSTRUMENTS.melody.join(", ")}; improv ${INSTRUMENTS.improv.join(", ")};
  chords ${INSTRUMENTS.chords.join(", ")}; bass ${INSTRUMENTS.bass.join(", ")}.

Operations run in order, each on the result of the last. Use as few as the request needs. If it has nothing to do with this loop, return an empty
ops list and say what you can do. explanation is one short sentence, shown to the producer, about
the musical choice you made.`;

function describeTrack(layer: Layer): string {
  const notes = layer.notes.map(
    (n) => `${n.pitch}(${pitchName(n.pitch)}) at ${n.start} for ${n.duration} v${n.velocity}`,
  );
  return `${layer.kind}, ${layer.instrument}${layer.muted ? ", muted" : ""}:\n${notes.join("\n") || "(empty)"}`;
}

export function describeLoop(loop: Loop): string {
  return [
    `Key ${loop.key.tonic} ${loop.key.mode}, ${loop.bpm} BPM, ${loop.bars} bars, style ${loop.style}.`,
    ...(loop.layers.length ? loop.layers.map(describeTrack) : ["No tracks yet."]),
  ].join("\n\n");
}

interface ParsedReply {
  stop_reason?: string | null;
  parsed_output?: unknown;
}

export interface PlanClient {
  beta: { messages: { parse: (params: never) => PromiseLike<ParsedReply> } };
}

export class PlanFailed extends Error {}

export async function planWithClaude(
  loop: Loop,
  instruction: string,
  client: PlanClient = new Anthropic() as unknown as PlanClient,
  rejection?: string,
): Promise<EditPlan> {
  const retry = rejection ? `\n\nYour last plan was rejected: ${rejection} Send a corrected plan.` : "";
  const params = {
    model: MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: EFFORT, format: betaZodOutputFormat(EditPlanSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: `${describeLoop(loop)}\n\nRequest: ${instruction}${retry}` }],
  };
  const reply = await client.beta.messages.parse(params as never);
  if (reply.stop_reason === "refusal") throw new PlanFailed("Claude declined this request.");
  if (reply.stop_reason === "max_tokens") throw new PlanFailed("That edit was too long. Try a smaller request.");
  const plan = EditPlanSchema.safeParse(reply.parsed_output);
  if (!plan.success) throw new PlanFailed("Claude returned an edit we could not read. Try again.");
  return plan.data;
}
