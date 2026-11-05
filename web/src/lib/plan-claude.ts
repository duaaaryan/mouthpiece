import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import catalogue from "./instruments.json";
import { INSTRUMENTS, MAX_TRACKS, pitchName, type Layer, type Loop } from "./loop";
import { EditPlanSchema, type EditPlan } from "./ops";
import { partialOps } from "./partial-json";

export const MODEL = "claude-opus-5-5";
const MAX_SEARCHES = 3;
const MAX_CONTINUES = 3;
const EFFORT = process.env.MOUTHPIECE_EDIT_EFFORT ?? "medium";

const SAMPLED: Record<string, { family: string; octaves: number[] }> = catalogue.sampled;

/** The whole palette by family with playable MIDI ranges, so sounds get used idiomatically. */
function palette(): string {
  return catalogue.families
    .map((family) => {
      const members = Object.entries(SAMPLED).filter(([, spec]) => spec.family === family);
      const names = members.map(([id, { octaves }]) => `${id} (${(octaves[0] + 1) * 12}-${(octaves[1] + 1) * 12 + 11})`);
      return `  ${family}: ${names.join(", ")}`;
    })
    .join("\n");
}

const SYSTEM = `You are the musical collaborator inside Mouthpiece. Producers hum an idea, and you
help them grow it into a loop. Treat their requests as a session musician would: listen to what is
already there, then play something that serves it.

You act through operations. Use write_notes whenever the request needs new musical material:
improvising, counter-melodies, basslines, drum patterns, fills, variations, rewriting a part. Write
real music. Give lines shape, leave space, answer the melody instead of doubling it, and vary the
repeats so four bars do not sound like one bar copied. The improv track is yours for improvised
lines. Do not touch the person's melody unless they ask you to change it.

You are not limited to melody, improv, chords, bass and drums. For a fuller arrangement add more
tracks by giving layer any short name, such as "horns", "strings" or "piano", in write_notes or
set_instrument. Each extra track has its own instrument, so a real band or orchestra can play at
once. A loop holds ${MAX_TRACKS} tracks. Layer sections with care: give each one its own register
and rhythm, and leave some tracks out of some bars so the arrangement can breathe.

write_notes facts:
- pitch is a MIDI note number. start and duration are in beats, on a sixteenth-note grid (0.25).
- The loop is bars x 4 beats long. velocity is 0.1 to 1, and it matters: accents make a groove.
- Drums use exactly 36 kick, 38 snare, 39 clap, 42 closed hat, 46 open hat, 45 low tom, 50 high tom
  and 49 crash. Use the whole kit: an open hat lifts a groove, toms make fills, a crash marks the top
  of a section.
- Good ranges: bass 28 to 52, chords 43 to 79 in open voicings, melody and improv 60 to 84.
- write_notes replaces that track. To change part of a track, send the whole track.
- Pitches are moved into the key and times onto the grid before they play, so stay in key.

You choose the instruments. Treat this like arranging for a session band: pick the sound each part
deserves, use set_instrument on any track without being asked, and set it before or after writing
the part. Blend timbres that sit well together and leave them room, such as a warm low part under a
clear lead. When asked for a variation or a different take, make it audibly different: give most
tracks a new sound, and rewrite parts so they suit those sounds, keeping the person's melody notes.

You have a web_search tool. Search first, before writing any notes, whenever a request names a genre,
artist, song, film, era, rhythm or technique, or asks you to look something up, even if you think you
already know it. Producers want the real details of that style, such as its tempo, groove,
instrumentation and harmony, so base your parts on what you find and mention one thing you learned in
your explanation. Skip searching for edits that name no style, such as a fill, a tempo change or a
new instrument. Capture a feel, and never reproduce a copyrighted melody, riff or bassline.

Other operations:
- add_chords takes one scale degree per bar, 0 for the tonic through 6, and repeats it to fill the
  loop. Choose the progression yourself by reading the melody. Check which chord tones each bar
  of melody leans on.
- change_mode, transpose, shift_octave, set_tempo, set_dynamics and set_instrument adjust what is there.
- set_feel half or double is for half-time and double-time.
- set_style changes the sound palette to lofi, house, pop or hiphop. It writes no notes, so pair it
  with set_tempo and write_notes when the style calls for a new groove.
- Instruments are real recordings, grouped below with their MIDI ranges. Stay inside a sound's range
  and play it the way that instrument is played. Strings and pads hold long notes and swell, so give
  them space. Horns and woodwinds breathe, so leave rests and keep phrases singable. Pianos, guitars
  and mallets decay, so they suit rhythmic parts. Mix families for colour, such as strings under a
  piano, or a horn line answering a guitar.
${palette()}
- Use these exact names. Which track takes which sound:
  melody: ${INSTRUMENTS.melody.join(", ")}
  improv: ${INSTRUMENTS.improv.join(", ")}
  chords: ${INSTRUMENTS.chords.join(", ")}
  bass: ${INSTRUMENTS.bass.join(", ")}
  drums: ${INSTRUMENTS.drums.join(", ")}
  extra tracks: any of the sounds above

Operations run in order, each on the result of the last. Use as few as the request needs. If it has nothing to do with this loop, return an empty
ops list and say what you can do. explanation is one short sentence, shown to the producer, about
the musical choice you made.`;

function describeTrack(layer: Layer): string {
  const notes = layer.notes.map(
    (n) => `${n.pitch}(${pitchName(n.pitch)}) at ${n.start} for ${n.duration} v${n.velocity}`,
  );
  return `${layer.id}, ${layer.instrument}${layer.muted ? ", muted" : ""}:\n${notes.join("\n") || "(empty)"}`;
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
  content?: ReplyBlock[];
  usage?: Partial<TokenUsage>;
}

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

interface ReplyBlock {
  type: string;
  id?: string;
  name?: string;
  input?: { query?: string };
  tool_use_id?: string;
  content?: unknown;
}

interface StreamEvent {
  type: string;
  content_block?: { type: string; name?: string };
}

interface PlanStream {
  on: {
    (event: "text", listener: (delta: string, snapshot: string) => void): unknown;
    (event: "streamEvent", listener: (event: StreamEvent) => void): unknown;
  };
  finalMessage: () => PromiseLike<ParsedReply>;
}

export interface PlanClient {
  beta: { messages: { stream: (params: never) => PlanStream } };
}

export class PlanFailed extends Error {}

export interface PlanOptions {
  client?: PlanClient;
  rejection?: string;
  model?: string;
  onOps?: (ops: unknown[]) => void;
  onSearch?: () => void;
}

/** A note-by-note progress mark, so listeners only hear about real changes. */
function progress(ops: unknown[]): number {
  return ops.reduce<number>((total, op) => {
    const notes = (op as { notes?: unknown[] }).notes;
    return total + 1 + (Array.isArray(notes) ? notes.length : 0);
  }, 0);
}

/** Which searches returned results, read from the results themselves and not from Claude's words. */
function searchesIn(reply: ParsedReply): { found: string[]; failed: string[] } {
  const blocks = reply.content ?? [];
  const found: string[] = [];
  const failed: string[] = [];
  for (const block of blocks) {
    if (block.type !== "server_tool_use" || block.name !== "web_search") continue;
    const result = blocks.find((other) => other.type === "web_search_tool_result" && other.tool_use_id === block.id);
    const query = block.input?.query ?? "";
    if (Array.isArray(result?.content) && result.content.length > 0) found.push(query);
    else failed.push((result?.content as { error_code?: string } | undefined)?.error_code ?? "no_results");
  }
  return { found, failed };
}

export async function planWithClaude(
  loop: Loop,
  instruction: string,
  options: PlanOptions = {},
): Promise<EditPlan & { searches: string[]; searchFailures: string[]; usage: TokenUsage }> {
  const { client = new Anthropic() as unknown as PlanClient, rejection, model = MODEL, onOps, onSearch } = options;
  // Haiku has no server-side fallback and only the basic search tool.
  const haiku = model.includes("haiku");
  const search = haiku
    ? { type: "web_search_20250305", name: "web_search", max_uses: MAX_SEARCHES }
    : { type: "web_search_20260209", name: "web_search", max_uses: MAX_SEARCHES, allowed_callers: ["direct"] };
  const retry = rejection ? `\n\nYour last plan was rejected: ${rejection} Send a corrected plan.` : "";
  const messages: { role: string; content: unknown }[] = [
    { role: "user", content: `${describeLoop(loop)}\n\nRequest: ${instruction}${retry}` },
  ];
  const searches: string[] = [];
  const searchFailures: string[] = [];
  const usage: TokenUsage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

  for (let turn = 0; turn <= MAX_CONTINUES; turn += 1) {
    const params = {
      model,
      max_tokens: 64000,
      ...(haiku ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }),
      output_config: { effort: EFFORT, format: betaZodOutputFormat(EditPlanSchema) },
      // Results come straight to Claude. The default routes them through code Claude writes on the
      // spot, and at low effort a failed snippet reads as a failed search.
      tools: [search],
      // The loop and request change every time, so the cache point sits just before them. An hour
      // outlasts the gaps while someone listens or records, and each read restarts the timer.
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral", ttl: "1h" } }],
      messages,
    };
    const stream = client.beta.messages.stream(params as never);
    let seen = 0;
    stream.on("text", (_delta, snapshot) => {
      if (!onOps) return;
      const ops = partialOps(snapshot);
      const mark = progress(ops);
      if (mark > seen) {
        seen = mark;
        onOps(ops);
      }
    });
    stream.on("streamEvent", (event) => {
      if (event.type === "content_block_start" && event.content_block?.name === "web_search") onSearch?.();
    });
    const reply = await stream.finalMessage();
    for (const name of Object.keys(usage) as (keyof TokenUsage)[]) usage[name] += reply.usage?.[name] ?? 0;
    const { found, failed } = searchesIn(reply);
    searches.push(...found);
    searchFailures.push(...failed);
    if (reply.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: reply.content });
      continue;
    }
    if (reply.stop_reason === "refusal") throw new PlanFailed("Claude declined this request.");
    if (reply.stop_reason === "max_tokens") throw new PlanFailed("That edit was too long. Try a smaller request.");
    const plan = EditPlanSchema.safeParse(reply.parsed_output);
    if (!plan.success) throw new PlanFailed("Claude returned an edit we could not read. Try again.");
    return { ...plan.data, searches, searchFailures, usage };
  }
  throw new PlanFailed("Claude's research took too long. Try a narrower request.");
}
