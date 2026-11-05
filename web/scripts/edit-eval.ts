// Runs evals/prompts.json through real Claude and scores it. Spends API credits.
// Run: pnpm eval:edits (needs ANTHROPIC_API_KEY)
import { readFileSync, writeFileSync } from "node:fs";
import { aiReady, editLoop } from "../src/lib/edit";
import { findLayer, musicalViolations, withLayer, emptyLoop, type LayerKind, type Loop } from "../src/lib/loop";
import { EditRejected } from "../src/lib/ops";

interface Case {
  prompt: string;
  expect: {
    ops?: string[];
    layers?: LayerKind[];
    bpm?: number;
    key?: string;
    style?: string;
    instrument?: string;
    changes?: string[];
    no_ops?: boolean;
    loop_unchanged_or_valid?: boolean;
  };
}

interface Row {
  prompt: string;
  ops: string[];
  clean: boolean;
  intent: boolean;
  ms: number;
  says: string;
}

const HUM = [[69, 0, 1], [72, 1, 0.5], [76, 1.5, 1.5], [74, 3, 0.5], [72, 3.5, 0.5], [71, 4, 1], [72, 5, 0.5], [69, 5.5, 1], [64, 6.5, 1.5]];

function loop(): Loop {
  const notes = HUM.map(([pitch, start, duration]) => ({ pitch, start, duration, velocity: 0.8 }));
  return withLayer({ ...emptyLoop(), bars: 2 }, "melody", notes);
}

function intentMet(before: Loop, after: Loop, ops: string[], expect: Case["expect"]): boolean {
  if (expect.no_ops) return ops.length === 0;
  if (expect.loop_unchanged_or_valid) return true;
  if (expect.ops && !expect.ops.some((op) => ops.includes(op))) return false;
  if (expect.bpm && after.bpm !== expect.bpm) return false;
  if (expect.key && `${after.key.tonic} ${after.key.mode}` !== expect.key) return false;
  if (expect.style && after.style !== expect.style) return false;
  if (expect.instrument && findLayer(after, "melody")?.instrument !== expect.instrument) return false;
  if (expect.changes && before.bpm === after.bpm && before.key.mode === after.key.mode) return false;
  for (const kind of expect.layers ?? []) {
    const changed = JSON.stringify(findLayer(before, kind)) !== JSON.stringify(findLayer(after, kind));
    if (!changed) return false;
  }
  return true;
}

async function main() {
  if (!aiReady()) throw new Error("Set ANTHROPIC_API_KEY first.");
  const cases = JSON.parse(readFileSync("../evals/prompts.json", "utf8")) as Case[];
  const rows: Row[] = [];
  for (const { prompt, expect } of cases) {
    const before = loop();
    const started = Date.now();
    try {
      const result = await editLoop(before, prompt);
      const ops = result.ops.map((op) => op.op);
      const clean = musicalViolations(result.loop).length === 0;
      rows.push({ prompt, ops, clean, intent: intentMet(before, result.loop, ops, expect), ms: Date.now() - started, says: result.explanation });
    } catch (error) {
      const safe = error instanceof EditRejected;
      rows.push({ prompt, ops: [], clean: true, intent: safe && Boolean(expect.loop_unchanged_or_valid), ms: Date.now() - started, says: (error as Error).message });
    }
    const last = rows.at(-1)!;
    console.log(`${last.intent ? "pass" : "FAIL"} ${last.clean ? "clean" : "DIRTY"} ${String(last.ms).padStart(6)}ms  ${prompt}  [${last.ops.join(", ")}]`);
  }
  const share = (test: (row: Row) => boolean) => rows.filter(test).length / rows.length;
  const summary = { prompts: rows.length, in_key_and_on_beat: share((r) => r.clean), intent_met: share((r) => r.intent), mean_ms: Math.round(rows.reduce((sum, r) => sum + r.ms, 0) / rows.length) };
  writeFileSync("../evals/out/edits.json", JSON.stringify({ summary, rows }, null, 2));
  console.log(summary);
}

void main();
