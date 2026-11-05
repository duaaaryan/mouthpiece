"""Scores the default engine under conditions that break takes in real rooms.

Still synthetic: this ranks failure modes, it does not replace recordings of people.
Run: audio/.venv/bin/python evals/realworld_eval.py [--clips 20] [--seed-base 7000]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "audio")]

import synth  # noqa: E402
from mouthpiece_audio.melody import transcribe_melody  # noqa: E402
from transcription_eval import match, rates  # noqa: E402


def click_bleed(y, bpm, level=0.5, hz=1000):
    out, n = y.copy(), int(0.06 * synth.SR)
    t = np.arange(n) / synth.SR
    click = np.sin(2 * np.pi * hz * t) * np.exp(-t / 0.015) * level
    for beat in range(int(len(y) / synth.SR * bpm / 60) + 1):
        first = int(beat * 60 / bpm * synth.SR)
        if first + n < len(out):
            out[first : first + n] += click
    return out


CONDITIONS = {
    "on the click": lambda y, bpm, rng: (y, bpm),
    "click bleeding into the mic": lambda y, bpm, rng: (click_bleed(y, bpm), bpm),
    "quiet mic and room noise": lambda y, bpm, rng: (
        (y * 0.05 + rng.normal(0, 0.002, len(y))).astype(np.float32),
        bpm,
    ),
    "120 ms behind the click": lambda y, bpm, rng: (
        np.concatenate([np.zeros(int(0.12 * synth.SR), np.float32), y])[: len(y)],
        bpm,
    ),
    "6% faster than the click": lambda y, bpm, rng: (y, bpm / 1.06),
    "12% faster than the click": lambda y, bpm, rng: (y, bpm / 1.12),
    "12% slower than the click": lambda y, bpm, rng: (y, bpm * 1.12),
}


def score(condition, clips: int, seed_base: int) -> dict:
    totals = np.zeros(3, dtype=int)
    for seed in range(clips):
        rng = np.random.default_rng(seed_base + seed)
        bpm = float(rng.choice([80, 90, 100, 110, 120]))
        truth = synth.make_score(rng, bpm)
        y, asked_bpm = condition(synth.render_hum(truth, synth.TYPICAL, seed), bpm, rng)
        result = transcribe_melody(y, asked_bpm, None, 2)
        totals += match(
            [(n["pitch"], n["start"]) for n in truth["notes"]],
            [(n.pitch, n.start) for n in result.notes],
        )
    return rates(*totals)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--clips", type=int, default=20)
    parser.add_argument("--seed-base", type=int, default=7000)
    parser.add_argument("--out", default=str(HERE / "out" / "realworld.json"))
    args = parser.parse_args()
    report = {name: score(fn, args.clips, args.seed_base) for name, fn in CONDITIONS.items()}
    Path(args.out).write_text(json.dumps(report, indent=2))
    for name, row in report.items():
        print(f"{name:32} P {row['precision']:.3f} R {row['recall']:.3f} F1 {row['f1']:.3f}")
