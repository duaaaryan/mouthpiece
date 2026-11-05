import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Loop } from "./loop";
import { MixPlanSchema, RANGES, MASTER_RANGES, type MixPlan } from "./mix";
import { mixReport, type Readings } from "./mix-report";
import { MAX_ROUNDS, type MixRound } from "./mix-rounds";
import { PlanFailed, type PlanClient, type TokenUsage } from "./plan-claude";

// The mix engineer reads numbers and turns dials, so Sonnet does the job for far less than Opus.
export const MIX_MODEL = "claude-sonnet-5-5";

const SYSTEM = `You are the mix engineer at Mouthpiece. A composer has already written the parts and
they are not yours to change. You shape how they sound together, working the way a good engineer
does: measure, make a few deliberate moves, listen back, and stop when it is right.

What you are given. Every number comes from rendering the real sound of each track through its
current settings, dry, before reverb, delay and the master. You also get what each part plays, so
judge the numbers by musical role. All values are dB relative to full scale.
- peak and rms are level. rms counts only the moments a track is playing.
- crest is peak minus rms. High crest means spiky and dynamic, low crest means dense.
- "dB against the mix" is how loud a track sits compared with the whole.
- bright is the spectral centre of gravity.
- stereo is the share of energy in the sides. 0 is mono, around 0.3 is wide.
- bands are octave bands in Hz. Compare a track's bands with each other, and with other tracks.
- clashes are places two tracks are both strong in one band. They are the usual cause of mud.

The order to work in:
1. Balance. Decide what the listener should hear first, normally the melody, then the groove. Set
   faders before anything else. Lead parts usually sit 3 to 6 dB above supporting parts, and the
   kick and bass carry the low end. Leave the full-mix peak around -6 dB or lower before the master.
2. Low end. Keep one clear owner per low band. Put low cuts on anything that does not need bass:
   about 80 to 150 Hz for chords, leads and voices, and more on bright parts. Never cut a bass or a
   drum kit above 40 Hz. Keep bass and kick centred.
3. Clashes. Fix them by cutting one side, on the track that matters less at that frequency. Prefer
   cuts to boosts. Use midHz and midDb at the clash frequency. A 2 to 4 dB cut usually does it.
4. Space. Spread supporting parts with pan so they stop stacking in the centre, and balance left
   against right. Keep the lead near the centre.
5. Dynamics. Use comp on parts with high crest that jump out, at 0.2 to 0.5. Leave drums punchy.
6. Depth. Use reverb and delay to place parts in the room. Pads and leads take more, bass takes
   almost none, and drums only a touch.

Ranges: ${Object.entries(RANGES).map(([name, [low, high]]) => `${name} ${low} to ${high}`).join(", ")}.
Master: gainDb ${MASTER_RANGES.gainDb.join(" to ")}, glue ${MASTER_RANGES.glue.join(" to ")}, where glue is gentle bus compression.

How to answer. Values are absolute, not changes, so send the final value you want. Use null for
anything you are leaving alone. Move only what has a reason, and give that reason in why, using the
numbers. Small moves beat large ones: 1 to 3 dB is audible. On later rounds read what your last moves
did, keep what worked and correct what did not. Set done to true as soon as the mix meets the goal,
and do not move things for the sake of it. A good mix may need only a few moves.

summary is shown to the producer. In two short sentences, plainly say what you changed and why it
helps, with one number. Do not mention rounds or these instructions.`;

function history(rounds: MixRound[]): string {
  return rounds
    .map((round, index) => {
      const moves = round.moves.map(({ track, why, ...settings }) => {
        const set = Object.entries(settings).filter(([, value]) => value !== null).map(([name, value]) => `${name} ${value}`);
        return `  ${track}: ${set.join(", ")} (${why})`;
      });
      return `Round ${index + 1}: full-mix rms ${round.before.mix.rmsDb} dB and peak ${round.before.mix.peakDb} dB before these moves\n${moves.join("\n") || "  no moves"}`;
    })
    .join("\n");
}

export interface MixRequest {
  loop: Loop;
  goal: string;
  readings: Readings;
  rounds: MixRound[];
  focus?: string;
}

export async function planMix(request: MixRequest, client: PlanClient = new Anthropic() as unknown as PlanClient): Promise<MixPlan> {
  const { loop, goal, readings, rounds, focus } = request;
  const scope = focus
    ? `Work only on the ${focus} track. Make it sound its best and sit well in the mix. Every move must have track "${focus}". The other tracks are context, so leave them alone.`
    : "Work on the whole mix.";
  const last = rounds.length >= MAX_ROUNDS - 1 ? "\nThis is your last round, so set done to true." : "";
  const content = [
    `Goal: ${goal}`,
    scope,
    rounds.length ? `What you have done so far:\n${history(rounds)}\n\nThe measurements below show the result.` : "",
    mixReport(loop, readings),
    last,
  ].filter(Boolean).join("\n\n");
  const stream = client.beta.messages.stream({
    model: MIX_MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(MixPlanSchema) },
    system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral", ttl: "1h" } }],
    messages: [{ role: "user", content }],
  } as never);
  const reply = (await stream.finalMessage()) as Awaited<ReturnType<ReturnType<PlanClient["beta"]["messages"]["stream"]>["finalMessage"]>> & { usage?: Partial<TokenUsage> };
  const { input_tokens = 0, output_tokens = 0, cache_read_input_tokens = 0, cache_creation_input_tokens = 0 } = reply.usage ?? {};
  console.log(`Mix tokens: ${cache_read_input_tokens} cached, ${cache_creation_input_tokens} written, ${input_tokens} new, ${output_tokens} out`);
  if (reply.stop_reason === "refusal") throw new PlanFailed("The mix engineer declined this request.");
  if (reply.stop_reason === "max_tokens") throw new PlanFailed("That mix plan was too long. Try again.");
  const plan = MixPlanSchema.safeParse(reply.parsed_output);
  if (!plan.success) throw new PlanFailed("The mix engineer returned a plan we could not read. Try again.");
  return plan.data;
}
