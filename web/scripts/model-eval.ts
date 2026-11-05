// Compares models on capturing real songs' feel with original parts. Spends API credits.
// Reference tempo and key are published values, and no parts are compared with the recordings.
// Run: pnpm exec tsx --env-file=.env scripts/model-eval.ts
import { readFileSync, writeFileSync } from "node:fs";
import { editLoop } from "../src/lib/edit";
import { emptyLoop, musicalViolations } from "../src/lib/loop";

interface Song { song: string; bpm: number; key: string }
interface Row { model: string; song: string; ms: number; ok: boolean; tempoError: number; keyRight: boolean; tracks: number; notes: number; searches: number; cost: number; says: string }

const PRICES: Record<string, { in: number; out: number; read: number; write: number }> = {
  "claude-opus-5-5": { in: 4, out: 20, read: 0.2, write: 8 },
  "claude-sonnet-5-5": { in: 2, out: 10, read: 0.2, write: 4 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, read: 0.01, write: 0.2 },
};
const NOTE = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Relative keys share every note, so C major and A minor count as the same scale. */
function sameScale(a: string, b: string): boolean {
  const pitchClass = (name: string) => {
    const [tonic, mode] = name.split(" ");
    return (NOTE.indexOf(tonic) + (mode === "minor" ? 3 : 0)) % 12;
  };
  return pitchClass(a) === pitchClass(b);
}

async function run(model: string, { song, bpm, key }: Song): Promise<Row> {
  const started = Date.now();
  const instruction = `Write an original 2-bar loop in the style of ${song}. Match its tempo, key, groove and instrumentation as closely as you can, with your own parts.`;
  try {
    const { loop, usage, searches, explanation } = await editLoop({ ...emptyLoop(), bars: 2 }, instruction, { model });
    const price = PRICES[model];
    const cost = (usage.input_tokens * price.in + usage.output_tokens * price.out + usage.cache_read_input_tokens * price.read + usage.cache_creation_input_tokens * price.write) / 1e6 + searches.length * 0.01;
    return {
      model, song, ms: Date.now() - started, ok: musicalViolations(loop).length === 0,
      tempoError: Math.abs(loop.bpm - bpm) / bpm,
      keyRight: sameScale(`${loop.key.tonic} ${loop.key.mode}`, key),
      tracks: loop.layers.filter((l) => l.notes.length).length,
      notes: loop.layers.reduce((sum, l) => sum + l.notes.length, 0),
      searches: searches.length, cost, says: explanation.slice(0, 120),
    };
  } catch (error) {
    return { model, song, ms: Date.now() - started, ok: false, tempoError: 1, keyRight: false, tracks: 0, notes: 0, searches: 0, cost: 0, says: `ERROR ${(error as Error).message.slice(0, 110)}` };
  }
}

async function main() {
  const songs = JSON.parse(readFileSync("../evals/songs.json", "utf8")) as Song[];
  const queue = Object.keys(PRICES).flatMap((model) => songs.map((song) => ({ model, song })));
  const rows: Row[] = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const row = await run(job.model, job.song);
      rows.push(row);
      console.log(`${row.model.padEnd(18)} ${(row.ms / 1000).toFixed(0).padStart(3)}s tempo off ${(row.tempoError * 100).toFixed(0).padStart(3)}% key ${row.keyRight ? "yes" : "NO "} tracks ${row.tracks} search ${row.searches} $${row.cost.toFixed(3)} ${row.song.slice(0, 24)}${row.says.startsWith("ERROR") ? " " + row.says : ""}`);
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  const summary = Object.keys(PRICES).map((model) => {
    const mine = rows.filter((r) => r.model === model);
    const worked = mine.filter((r) => !r.says.startsWith("ERROR"));
    const mean = (pick: (r: Row) => number) => worked.reduce((sum, r) => sum + pick(r), 0) / (worked.length || 1);
    return {
      model, worked: `${worked.length}/${mine.length}`,
      tempoWithin5pct: worked.filter((r) => r.tempoError <= 0.05).length,
      keyRight: worked.filter((r) => r.keyRight).length,
      meanTempoError: +(mean((r) => r.tempoError) * 100).toFixed(1),
      meanTracks: +mean((r) => r.tracks).toFixed(1), meanSeconds: +(mean((r) => r.ms) / 1000).toFixed(1),
      meanCost: +mean((r) => r.cost).toFixed(3), searched: worked.filter((r) => r.searches > 0).length,
    };
  });
  writeFileSync("../evals/out/models.json", JSON.stringify({ summary, rows }, null, 2));
  console.log(JSON.stringify(summary, null, 1));
}

void main();
