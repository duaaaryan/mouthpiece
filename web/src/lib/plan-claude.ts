import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { chordName, harmonize } from "./chords";
import { INSTRUMENTS, pitchName, type Loop } from "./loop";
import { EditPlanSchema, type EditPlan } from "./ops";

export const MODEL = "claude-opus-5-5";

const SYSTEM = `You edit short musical loops for producers. You never write notes. You choose
operations from the provided schema and the app applies them, so the result stays in key and on
the grid. Pick the fewest operations that do what the person asked.

Musical judgement:
- "sadder" or "darker" usually means change_mode to minor. If the loop is already minor, lower the
  tempo a little and soften the dynamics.
- "half-time" and "double-time" are set_feel.
- Styles are lofi, house, pop and hiphop. Use set_style, then add_drums if there are no drums.
- add_chords with degrees null fits chords to the melody. Pass degrees (0 is the tonic, 6 the
  seventh, one per bar) only when the person names a progression.
- Instruments: melody ${INSTRUMENTS.melody.join(", ")}; chords ${INSTRUMENTS.chords.join(", ")};
  bass ${INSTRUMENTS.bass.join(", ")}.

If the request cannot be done with these operations, return an empty ops list and use explanation
to say what you can do instead. Keep explanation to one short sentence.`;

export function describeLoop(loop: Loop): string {
  const layers = loop.layers.map((layer) => {
    const pitches = layer.notes.slice(0, 16).map((n) => pitchName(n.pitch));
    return `${layer.kind} (${layer.instrument}, ${layer.notes.length} notes): ${pitches.join(" ")}`;
  });
  return [
    `Key ${loop.key.tonic} ${loop.key.mode}, ${loop.bpm} BPM, ${loop.bars} bars, style ${loop.style}.`,
    `Chords that fit: ${harmonize(loop).map((d) => chordName(loop.key, d)).join(" ")}.`,
    ...(layers.length ? layers : ["No layers yet."]),
  ].join("\n");
}

export interface PlanClient {
  beta: { messages: { parse: (params: never) => PromiseLike<ParsedReply> } };
}

interface ParsedReply {
  stop_reason?: string | null;
  parsed_output?: unknown;
}

export class PlanFailed extends Error {}

export async function planWithClaude(
  loop: Loop,
  instruction: string,
  client: PlanClient = new Anthropic() as unknown as PlanClient,
): Promise<EditPlan> {
  const params = {
    model: MODEL,
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(EditPlanSchema) },
    system: SYSTEM,
    messages: [{ role: "user", content: `${describeLoop(loop)}\n\nRequest: ${instruction}` }],
  };
  const reply = await client.beta.messages.parse(params as never);
  if (reply.stop_reason === "refusal") throw new PlanFailed("Claude declined this request.");
  if (reply.stop_reason === "max_tokens") throw new PlanFailed("Claude's reply was cut off.");
  const plan = EditPlanSchema.safeParse(reply.parsed_output);
  if (!plan.success) throw new PlanFailed("Claude returned an edit we could not read.");
  return plan.data;
}
