"""Scores melody transcription on real people humming, against the score they hummed.

HumTrans (Liu et al. 2023, arXiv:2309.09623, CC BY-NC 4.0): singers hummed along to each
melody in headphones, so the score MIDI is the answer, in time with the audio from zero.
Fetch the clips first with evals/fetch_humtrans.py.

A note is right when its pitch matches and it starts within one sixteenth of the score,
the same rule as transcription_eval.py. Two scores are kept:
  strict  against the score's own timing
  lagged  after one whole-clip shift of up to a beat, in sixteenths. People humming along
          to playback come in late by a fairly constant reaction time, and that is the
          dataset, not the transcriber. Per-note timing errors still count.
Octave is matched per clip, because singers pick their own octave and the app moves every
line to a lead register anyway. Songs are split in two halves: tune on "tune", report
"check", so a change cannot be fitted to the songs it is judged on.

Run: audio/.venv/bin/python evals/humtrans_eval.py [--half check] [--engines hybrid]
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "audio")]

from transcription_eval import TOLERANCE_BEATS, match, rates

DATA = HERE / "data" / "humtrans"
LAGS = np.arange(-1.0, 1.0001, 0.25)  # whole-clip shifts tried, in beats
ALLOWED_BARS = (1, 2, 4, 8, 16)


def clips(half: str) -> list[Path]:
    wavs = sorted((DATA / "wav").glob("*.wav"))
    songs = sorted({w.stem.split("_")[1] for w in wavs})
    keep = {"tune": set(songs[0::2]), "check": set(songs[1::2]), "all": set(songs)}[
        half
    ]
    return [w for w in wavs if w.stem.split("_")[1] in keep]


def answer(wav: Path) -> dict:
    import pretty_midi
    from mouthpiece_audio.music import TONICS, Key, Note, detect_key

    midi = pretty_midi.PrettyMIDI(str(next((DATA / "midi").rglob(f"{wav.stem}.mid"))))
    tempos = midi.get_tempo_changes()[1]
    bpm = float(tempos[0])
    beats = bpm / 60
    notes = sorted(
        (
            (n.pitch, n.start * beats, (n.end - n.start) * beats)
            for i in midi.instruments
            for n in i.notes
        ),
        key=lambda n: n[1],
    )
    if midi.key_signature_changes:
        number = midi.key_signature_changes[0].key_number
        key = Key(TONICS[number % 12], "major" if number < 12 else "minor")
    else:
        key = detect_key([Note(p, s, d, 1.0) for p, s, d in notes])
    length = max(s + d for _, s, d in notes) / 4
    bars = next((b for b in ALLOWED_BARS if b >= length - 0.05), 16)
    return {
        "bpm": bpm,
        "tempo_changes": len(tempos),
        "key": key,
        "bars": bars,
        "notes": notes,
    }


def score_clip(job: tuple[Path, str, str, dict | None]) -> dict:
    """Transcribes and scores one clip. A replacement scores notes made elsewhere instead,
    such as a tidy pass, against the same answer and rules."""
    from mouthpiece_audio.melody import SR, transcribe_melody
    from mouthpiece_audio.service import read_audio

    wav, engine, key_mode, replacement = job
    truth = answer(wav)
    take = None
    if replacement is None:
        y = read_audio(wav.read_bytes(), SR)
        key = truth["key"] if key_mode == "key given" else None
        result = transcribe_melody(y, truth["bpm"], key, truth["bars"], engine, contour=True)
        found = [(n.pitch, n.start) for n in result.notes]
        key_right = result.detected_key.pitch_classes() == truth["key"].pitch_classes()
        sung_bpm = result.sung_bpm
        take = {
            "bpm": truth["bpm"],
            "bars": truth["bars"],
            "key": result.key.to_dict(),
            "notes": [n.to_dict() for n in result.notes],
            "sung": result.sung,
            "contour": [list(step) for step in result.contour],
            "key_right": bool(key_right),
            "sung_bpm": sung_bpm,
        }
    else:
        found = [(n["pitch"], n["start"]) for n in replacement["notes"]]
        key_right = replacement.get("key_right", False)
        sung_bpm = replacement.get("sung_bpm", round(truth["bpm"], 1))
    limit = truth["bars"] * 4
    expected = [(p, s) for p, s, _ in truth["notes"] if s < limit]
    if found:
        octave = 12 * round(
            (np.median([p for p, _ in found]) - np.median([p for p, _ in expected]))
            / 12
        )
        expected = [(p + octave, s) for p, s in expected]
    lagged = max(
        (
            match(expected, [(p, s - lag) for p, s in found]) + (float(lag),)
            for lag in LAGS
        ),
        key=lambda row: (row[0], -abs(row[3])),
    )
    on_grid = sum(abs(s / 0.25 - round(s / 0.25)) < 0.05 for _, s in expected)
    return {
        "clip": wav.stem,
        "strict": match(expected, found),
        "lagged": lagged[:3],
        "lag": lagged[3],
        "on_grid": on_grid,
        "key_right": key_right,
        "sung_bpm": sung_bpm,
        "bpm": truth["bpm"],
        "take": take,
    }


def run(
    half: str,
    engines: list[str],
    key_modes: list[str],
    workers: int,
    replacements: dict | None = None,
    dump: Path | None = None,
) -> dict:
    report = {}
    chosen = clips(half)
    if replacements is not None:
        chosen = [wav for wav in chosen if wav.stem in replacements]
    for engine in engines:
        for key_mode in key_modes:
            jobs = [
                (wav, engine, key_mode, (replacements or {}).get(wav.stem))
                for wav in chosen
            ]
            with ProcessPoolExecutor(workers) as pool:
                rows = list(pool.map(score_clip, jobs))
            if dump is not None:
                dump.write_text(
                    json.dumps({r["clip"]: r["take"] for r in rows}, indent=1)
                )
            strict = np.sum([r["strict"] for r in rows], axis=0)
            lagged = np.sum([r["lagged"] for r in rows], axis=0)
            per_clip = [rates(*r["lagged"])["f1"] for r in rows]
            report[f"{engine} / {key_mode}"] = {
                "strict": rates(*strict),
                "lagged": rates(*lagged),
                "median_clip_f1": round(float(np.median(per_clip)), 3),
                "median_lag_beats": float(np.median([r["lag"] for r in rows])),
                "key_accuracy": round(
                    float(np.mean([r["key_right"] for r in rows])), 3
                ),
                "tempo_moved": int(
                    sum(r["sung_bpm"] != round(r["bpm"], 1) for r in rows)
                ),
                "worst": sorted(zip(per_clip, [r["clip"] for r in rows], strict=True))[
                    :5
                ],
            }
    on_grid = sum(r["on_grid"] for r in rows)
    truth_notes = sum(r["strict"][1] for r in rows)
    return {
        "half": half,
        "clips": len(chosen),
        "songs": len({w.stem.split("_")[1] for w in chosen}),
        "truth_notes_on_sixteenth_grid": round(on_grid / truth_notes, 3),
        "onset_tolerance_beats": TOLERANCE_BEATS,
        "results": report,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--half", default="check", choices=["tune", "check", "all"])
    parser.add_argument("--engines", default="hybrid")
    parser.add_argument("--keys", default="key detected,key given")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--out", default=None)
    parser.add_argument(
        "--dump", help="write each clip's transcription here, for a tidy pass"
    )
    parser.add_argument(
        "--replace", help="score these notes per clip instead of transcribing"
    )
    args = parser.parse_args()
    replacements = json.loads(Path(args.replace).read_text()) if args.replace else None
    results = run(
        args.half,
        args.engines.split(","),
        args.keys.split(","),
        args.workers,
        replacements,
        Path(args.dump) if args.dump else None,
    )
    out = Path(args.out or HERE / "out" / f"humtrans_{args.half}.json")
    out.write_text(json.dumps(results, indent=2))
    print(
        f"{results['clips']} clips, {results['songs']} songs, "
        f"{results['truth_notes_on_sixteenth_grid']:.0%} of score notes on the sixteenth grid"
    )
    for name, row in results["results"].items():
        strict, lagged = row["strict"], row["lagged"]
        print(
            f"{name:28} strict F1 {strict['f1']:.3f}  lagged P {lagged['precision']:.3f}"
            f" R {lagged['recall']:.3f} F1 {lagged['f1']:.3f}  median lag"
            f" {row['median_lag_beats']:+.2f}  key {row['key_accuracy']:.2f}"
            f"  tempo moved {row['tempo_moved']}"
        )
