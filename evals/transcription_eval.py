"""Scores both melody engines and the drum classifier on known-answer audio.

Run: audio/.venv/bin/python evals/transcription_eval.py [--clips 30]
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "audio")]

import synth  # noqa: E402
from mouthpiece_audio.drums import HAT, KICK, SNARE, transcribe_drums  # noqa: E402
from mouthpiece_audio.melody import transcribe_melody  # noqa: E402
from mouthpiece_audio.music import Key  # noqa: E402

DRUMS = {"kick": KICK, "snare": SNARE, "hat": HAT}
TOLERANCE_BEATS = 0.25  # one sixteenth, the spec's grid


def match(truth: list[tuple[int, float]], found: list[tuple[int, float]]) -> tuple[int, int, int]:
    """One-to-one matching on identical pitch and start within tolerance."""
    remaining = list(found)
    hits = 0
    for pitch, start in truth:
        candidates = [
            f for f in remaining if f[0] == pitch and abs(f[1] - start) <= TOLERANCE_BEATS
        ]
        if candidates:
            remaining.remove(min(candidates, key=lambda f: abs(f[1] - start)))
            hits += 1
    return hits, len(truth), len(found)


def rates(hits: int, truth: int, found: int) -> dict:
    hits, truth, found = int(hits), int(truth), int(found)
    precision = hits / found if found else 0.0
    recall = hits / truth if truth else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "correct": hits,
        "truth": truth,
        "found": found,
        "precision": round(precision, 3),
        "recall": round(recall, 3),
        "f1": round(f1, 3),
    }


def melody_eval(clips: int, seed_base: int) -> dict:
    report = {}
    for voice_name, voice in synth.VOICES.items():
        for engine in ("hybrid", "basic-pitch", "pyin"):
            for key_mode in ("key given", "key detected"):
                totals = np.zeros(3, dtype=int)
                keys_right, seconds = 0, 0.0
                for seed in range(clips):
                    rng = np.random.default_rng(seed_base + seed)
                    bpm = float(rng.choice([80, 90, 100, 110, 120]))
                    score = synth.make_score(rng, bpm)
                    y = synth.render_hum(score, voice, seed)
                    true_key = Key(score["key"]["tonic"], score["key"]["mode"])
                    started = time.perf_counter()
                    result = transcribe_melody(
                        y, bpm, true_key if key_mode == "key given" else None, 2, engine
                    )
                    seconds += time.perf_counter() - started
                    truth = [(n["pitch"], n["start"]) for n in score["notes"]]
                    totals += match(truth, [(n.pitch, n.start) for n in result.notes])
                    keys_right += result.detected_key.pitch_classes() == true_key.pitch_classes()
                row = rates(*totals)
                row["key_accuracy"] = round(keys_right / clips, 3)
                row["seconds_per_clip"] = round(seconds / clips, 3)
                report[f"{voice_name} / {engine} / {key_mode}"] = row
    return report


def drum_eval(clips: int, seed_base: int) -> dict:
    report = {}
    for name, timing, noise in (("clean", 0, 0.0), ("typical", 20, 0.01), ("sloppy", 40, 0.03)):
        totals = np.zeros(3, dtype=int)
        per_drum = {d: np.zeros(3, dtype=int) for d in DRUMS}
        for seed in range(clips):
            rng = np.random.default_rng(seed_base + 500 + seed)
            bpm = float(rng.choice([80, 90, 100, 110, 120]))
            score = synth.make_drum_score(rng, bpm)
            y = synth.render_beatbox(score, timing, noise, seed)
            result = transcribe_drums(y, bpm, 2)
            truth = [(DRUMS[h["drum"]], h["start"]) for h in score["hits"]]
            found = [(n.pitch, n.start) for n in result.notes]
            totals += match(truth, found)
            for drum, midi in DRUMS.items():
                per_drum[drum] += match(
                    [t for t in truth if t[0] == midi], [f for f in found if f[0] == midi]
                )
        report[name] = rates(*totals) | {d: rates(*per_drum[d]) for d in DRUMS}
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--clips", type=int, default=30)
    parser.add_argument("--seed-base", type=int, default=5000, help="1000 tunes, 5000 is held out")
    parser.add_argument("--out", default=str(HERE / "out" / "transcription.json"))
    args = parser.parse_args()
    results = {
        "clips": args.clips,
        "seed_base": args.seed_base,
        "melody": melody_eval(args.clips, args.seed_base),
        "drums": drum_eval(args.clips, args.seed_base),
    }
    Path(args.out).write_text(json.dumps(results, indent=2))
    for name, row in results["melody"].items():
        print(f"{name:42} P {row['precision']:.3f} R {row['recall']:.3f} F1 {row['f1']:.3f}"
              f"  key {row['key_accuracy']:.2f}  {row['seconds_per_clip']:.2f}s")
    for name, row in results["drums"].items():
        drums = " ".join(f"{d} {row[d]['f1']:.3f}" for d in DRUMS)
        print(f"drums {name:10} P {row['precision']:.3f} R {row['recall']:.3f} F1 {row['f1']:.3f}  {drums}")
