import { findLayer, INSTRUMENTS, TONICS, type LayerKind, type Loop } from "./loop";
import type { EditOp, EditPlan } from "./ops";

const WORD_NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5 };
const INTERVALS: Record<string, number> = { third: 4, fourth: 5, fifth: 7, octave: 12 };

function amount(word: string): number {
  return WORD_NUMBERS[word] ?? Number(word);
}

/**
 * The offline planner: keyword rules behind the same op list Claude uses. It runs when no
 * ANTHROPIC_API_KEY is set, so the app and its tests work without network or spend.
 */
export function planWithRules(loop: Loop, instruction: string): EditPlan {
  const text = instruction.toLowerCase();
  const ops: EditOp[] = [];
  const notes: string[] = [];
  const add = (note: string, ...next: EditOp[]) => {
    ops.push(...next);
    notes.push(note);
  };

  const bpm = text.match(/(\d{2,4})\s*bpm/) ?? text.match(/tempo (?:to|at) (\d{2,4})/);
  if (bpm) add(`Set tempo to ${bpm[1]} BPM`, { op: "set_tempo", bpm: Number(bpm[1]) });

  if (/half[- ]?time/.test(text)) add("Half-time feel", { op: "set_feel", feel: "half" });
  if (/double[- ]?time/.test(text)) add("Double-time feel", { op: "set_feel", feel: "double" });

  if (/\b(sad|sadder|dark|darker|melanchol|moody|gloomy|minor)/.test(text)) {
    if (loop.key.mode === "major") {
      add("Moved to the parallel minor", { op: "change_mode", mode: "minor" });
    } else {
      add("Already minor, so slowed it and softened it", 
        { op: "set_tempo", bpm: Math.max(40, loop.bpm - 8) },
        { op: "set_dynamics", factor: 0.85 });
    }
  }
  if (/\b(happy|happier|bright|brighter|uplifting|cheerful|major)\b/.test(text)) {
    if (loop.key.mode === "minor") add("Moved to the parallel major", { op: "change_mode", mode: "major" });
    else add("Already major, so lifted the tempo", { op: "set_tempo", bpm: Math.min(240, loop.bpm + 6) });
  }

  if (!bpm && /\b(faster|speed (it )?up|quicker)\b/.test(text)) {
    add("Sped up", { op: "set_tempo", bpm: Math.min(240, Math.round(loop.bpm * 1.1)) });
  }
  if (!bpm && /\b(slower|slow (it )?down)\b/.test(text)) {
    add("Slowed down", { op: "set_tempo", bpm: Math.max(40, Math.round(loop.bpm * 0.9)) });
  }

  const interval = text.match(/\b(up|down) (?:a |an )?(third|fourth|fifth|octave)\b/);
  const steps = text.match(/\b(up|down) (\d+|a|an|one|two|three|four|five) (semitone|half ?step|whole ?step|step)s?\b/);
  if (interval) {
    const size = INTERVALS[interval[2]] * (interval[1] === "up" ? 1 : -1);
    add(`Transposed ${interval[1]} a ${interval[2]}`, { op: "transpose", semitones: size });
  } else if (steps) {
    const unit = steps[3].startsWith("whole") ? 2 : 1;
    const size = amount(steps[2]) * unit * (steps[1] === "up" ? 1 : -1);
    add(`Transposed ${size > 0 ? "+" : ""}${size}`, { op: "transpose", semitones: size });
  }
  const target = text.match(/\b(?:to|in|into) (?:the key of )?([a-g])(#|♯|b|♭)?(?: (major|minor))?\b/i);
  if (target && (target[2] || target[3] || /\bkey\b|transpose/.test(text))) {
    const base = TONICS.indexOf(target[1].toUpperCase() as (typeof TONICS)[number]);
    const shift = target[2] === "#" || target[2] === "♯" ? 1 : target[2] ? -1 : 0;
    const distance = ((base + shift - TONICS.indexOf(loop.key.tonic) + 18) % 12) - 6;
    add(`Moved to ${target[1].toUpperCase()}${target[2] ?? ""}`, { op: "transpose", semitones: distance });
    if (target[3] && target[3] !== loop.key.mode) {
      ops.push({ op: "change_mode", mode: target[3] as "major" | "minor" });
    }
  }

  if (/lo-?fi/.test(text)) add("Lo-fi treatment", { op: "set_style", style: "lofi" }, { op: "add_drums" });
  if (/\bhouse\b/.test(text)) add("House treatment", { op: "set_style", style: "house" }, { op: "add_drums" });
  if (/\bpop\b/.test(text)) add("Pop treatment", { op: "set_style", style: "pop" }, { op: "add_drums" });
  if (/hip[- ]?hop|\bboom[- ]?bap\b|\btrap\b/.test(text)) {
    add("Hip-hop treatment", { op: "set_style", style: "hiphop" }, { op: "add_drums" });
  }

  if (/\b(add|give|put|with|need|want)\b.*\b(chords?|harmony|harmonies|harmonize)\b|\bharmoni[sz]e\b/.test(text)) {
    add("Added chords that fit the melody", { op: "add_chords", degrees: null });
  }
  if (/\b(add|give|put|with|need|want)\b.*\bbass/.test(text)) add("Added a bassline", { op: "add_bass" });
  if (/\b(add|give|put|with|need|want)\b.*\b(drums?|beat)\b/.test(text)) add("Added drums", { op: "add_drums" });

  if (/\b(softer|quieter|gentler)\b/.test(text)) add("Softer", { op: "set_dynamics", factor: 0.75 });
  if (/\b(louder|harder|punchier)\b/.test(text)) add("Louder", { op: "set_dynamics", factor: 1.25 });

  const octave = text.match(/\b(melody|bass|chords?)\b.*\b(up|down|higher|lower)\b(?: an?| one)? octave|\b(higher|lower)\b/);
  if (octave && !interval && findLayer(loop, "melody") && /\b(higher|lower)\b/.test(text)) {
    const up = /\bhigher\b/.test(text);
    const kind: LayerKind = /\bbass\b/.test(text) && findLayer(loop, "bass") ? "bass" : "melody";
    add(`Moved the ${kind} ${up ? "up" : "down"} an octave`, { op: "shift_octave", layer: kind, octaves: up ? 1 : -1 });
  }

  for (const kind of ["melody", "chords", "bass"] as const) {
    for (const instrument of INSTRUMENTS[kind]) {
      const named = instrument.split(" ").pop() as string;
      const asked = new RegExp(`\\b(use|play|on|with|as|to|try) (?:a |an |the )?(?:[a-z]+ )?${named}\\b`).test(text);
      const mentionsLayer = text.includes(kind) || kind === "melody";
      if (asked && mentionsLayer && findLayer(loop, kind) && !ops.some((o) => o.op === "set_instrument")) {
        add(`Switched ${kind} to ${instrument}`, { op: "set_instrument", layer: kind, instrument });
      }
    }
  }

  return {
    ops,
    explanation: notes.length ? notes.join(". ") : "I can change mood, tempo, key, instruments and style, or add chords, bass and drums.",
  };
}
