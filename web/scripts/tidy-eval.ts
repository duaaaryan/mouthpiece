// Runs Claude's tidy pass over transcriptions dumped by evals/humtrans_eval.py --dump, and
// writes notes for --replace, so the tidy is scored on real humming. Spends API credits.
// Run: pnpm exec tsx --env-file=.env scripts/tidy-eval.ts <dump.json> <out.json> [limit] [model]
import { readFileSync, writeFileSync } from "node:fs";
import type { Note } from "../src/lib/loop";
import { MODEL } from "../src/lib/plan-claude";
import { applyTidy, planTidy, type TidyInput } from "../src/lib/tidy";

type Take = TidyInput & { key_right: boolean; sung_bpm: number };

const [dumpPath, outPath, limitArg, modelArg] = process.argv.slice(2);
const dump = JSON.parse(readFileSync(dumpPath, "utf8")) as Record<string, Take>;
const clips = Object.keys(dump).slice(0, limitArg ? Number(limitArg) : undefined);
const model = modelArg ?? MODEL;
const out: Record<string, { notes: Note[]; key_right: boolean; sung_bpm: number; summary: string; outcome: string }> = {};
let next = 0;

async function worker() {
  while (next < clips.length) {
    const clip = clips[next++];
    const take = dump[clip];
    const started = Date.now();
    let notes = take.notes;
    let summary = "";
    let outcome = "kept";
    try {
      const plan = await planTidy(take, undefined, model);
      notes = applyTidy(take, plan);
      summary = plan.summary;
      outcome = "tidied";
    } catch (error) {
      outcome = `rejected: ${error instanceof Error ? error.message : String(error)}`;
    }
    out[clip] = { notes, key_right: take.key_right, sung_bpm: take.sung_bpm, summary, outcome };
    console.log(`${clip} ${take.notes.length} -> ${notes.length} notes, ${((Date.now() - started) / 1000).toFixed(1)} s, ${outcome}. ${summary}`);
  }
}

Promise.all(Array.from({ length: 4 }, worker)).then(() => {
  writeFileSync(outPath, JSON.stringify(out, null, 1));
  const rejected = Object.values(out).filter((row) => row.outcome.startsWith("rejected")).length;
  console.log(`${clips.length} clips with ${model}, ${rejected} rejected and left as transcribed.`);
});
