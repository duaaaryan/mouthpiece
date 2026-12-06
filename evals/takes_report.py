"""Replays real takes saved by the audio service and checks the notes against the voice.

There is no known answer for a real take, so this measures agreement with the sung pitch:
  follow  share of sung time where the notes play within a semitone of the voice
  extra   share of note time where nobody was singing
  wrong   share of note time where the voice was a semitone or more away
It cannot tell a wrong rhythm from a right one, so read the plots as well.

Run: audio/.venv/bin/python evals/takes_report.py [--takes audio/.takes] [--plots]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import librosa
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "audio")]

from mouthpiece_audio import melody
from mouthpiece_audio.music import parse_key
from mouthpiece_audio.service import read_audio

TEST_SUITE_REPEATS = 3  # the browser tests send one fake-mic file over and over
BLIP_S = 0.12


def unique_takes(folder: Path) -> list[Path]:
    """One file per distinct recording, skipping the test suite's fake mic."""
    by_hash: dict[str, list[Path]] = {}
    for wav in sorted(folder.glob("*-melody.wav")):
        by_hash.setdefault(hashlib.md5(wav.read_bytes()).hexdigest(), []).append(wav)
    return [paths[0] for paths in by_hash.values() if len(paths) < TEST_SUITE_REPEATS]


def without_blips(voice: np.ndarray) -> np.ndarray:
    """Drops voiced runs shorter than BLIP_S. Click bleed and pitch-tracker noise land
    there, and nobody sings a note that short."""
    voice = voice.copy()
    shortest = int(BLIP_S * melody.SR / melody.HOP)
    voiced = ~np.isnan(voice)
    edges = np.flatnonzero(np.diff(np.r_[0, voiced.astype(int), 0]))
    for start, end in zip(edges[::2], edges[1::2], strict=True):
        if end - start < shortest:
            voice[start:end] = np.nan
    return voice


def note_track(notes, times: np.ndarray, bpm: float, offset_s: float) -> np.ndarray:
    """Pitch the transcription plays at each frame time, NaN where it plays nothing."""
    track = np.full(len(times), np.nan)
    seconds_per_beat = 60 / bpm
    for note in notes:
        first = note.start * seconds_per_beat + offset_s
        mask = (times >= first) & (times < first + note.duration * seconds_per_beat)
        track[mask] = note.pitch
    return track


def score_take(wav: Path, details: dict) -> dict:
    y = read_audio(wav.read_bytes(), melody.SR)
    bpm, key, bars = details["bpm"], parse_key(details.get("key")), details.get("bars")
    result = melody.transcribe_melody(y, bpm, key, bars)
    if not result.notes:
        return {"take": wav.stem, "notes": 0, "follow": 0.0, "extra": 0.0, "wrong": 0.0}

    peak = float(np.max(np.abs(y))) or 1.0
    y = y / peak * 0.9  # as transcribe_melody does, or the tempo fit differs
    track = melody._pitch_track(y)
    voice = track[0] if track is not None else np.full(1, np.nan)
    # Only count sound loud enough to be singing, by the app's own rule. Quiet voiced
    # sound in these takes is breath, mumbling and room hum.
    level = librosa.feature.rms(y=y, frame_length=1024, hop_length=melody.HOP)[0][
        : len(voice)
    ]
    floor = float(np.percentile(level, 95)) * melody.SILENCE_RATIO
    voice = without_blips(np.where(level >= floor, voice[: len(level)], np.nan))
    times = librosa.frames_to_time(
        np.arange(len(voice)), sr=melody.SR, hop_length=melody.HOP
    )
    onsets = np.array(
        [e[0] for e in melody._monophonic(melody._basic_pitch_events(y, bpm))]
    )
    grid_bpm, offset_s = melody.fit_singer_tempo(onsets, bpm)
    played = note_track(result.notes, times, grid_bpm, offset_s)

    # Octave choice is a separate decision, so compare pitch classes within the octave.
    gap = np.abs(((played - voice) + 6) % 12 - 6)
    sung, playing = ~np.isnan(voice), ~np.isnan(played)
    both = sung & playing
    close = both & (gap < 1.0)
    return {
        "take": wav.stem,
        "bpm": bpm,
        "sung_bpm": result.sung_bpm,
        "notes": len(result.notes),
        "follow": round(float(close.sum() / max(1, sung.sum())), 3),
        "extra": round(float((playing & ~sung).sum() / max(1, playing.sum())), 3),
        "wrong": round(float((both & ~close).sum() / max(1, playing.sum())), 3),
        "_plot": (times, voice, played, grid_bpm, offset_s),
    }


def plot(row: dict, folder: Path) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    times, voice, played, bpm, offset_s = row["_plot"]
    fig, ax = plt.subplots(figsize=(14, 4))
    for beat in np.arange(0, times[-1] * bpm / 60, 1):
        ax.axvline(beat * 60 / bpm + offset_s, color="#ddd", lw=0.6, zorder=0)
    shifted = played + 12 * np.round((np.nanmedian(voice) - np.nanmedian(played)) / 12)
    ax.plot(times, shifted, color="#1f77b4", lw=5, alpha=0.45, label="notes")
    ax.plot(times, voice, color="#d62728", lw=1, label="voice")
    ax.set_title(
        f"{row['take']}  follow {row['follow']}  extra {row['extra']}  wrong {row['wrong']}"
    )
    ax.set_xlabel("seconds")
    ax.set_ylabel("MIDI")
    ax.legend(loc="upper right")
    fig.tight_layout()
    fig.savefig(folder / f"{row['take']}.png", dpi=80)
    plt.close(fig)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--takes", default=str(HERE.parent / "audio" / ".takes"))
    parser.add_argument("--out", default=str(HERE / "out" / "takes"))
    parser.add_argument("--plots", action="store_true")
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    for wav in unique_takes(Path(args.takes)):
        details = json.loads(wav.with_suffix(".json").read_text())
        row = score_take(wav, details)
        if args.plots and "_plot" in row:
            plot(row, out)
        row.pop("_plot", None)
        rows.append(row)
        print(
            f"{row['take']:28} notes {row['notes']:3}  follow {row['follow']:.2f}"
            f"  extra {row['extra']:.2f}  wrong {row['wrong']:.2f}"
        )
    scored = [r for r in rows if r["notes"]]
    summary = {
        k: round(float(np.mean([r[k] for r in scored])), 3)
        for k in ("follow", "extra", "wrong")
    }
    print(f"{len(rows)} takes, mean {summary}")
    (out / "summary.json").write_text(
        json.dumps({"summary": summary, "takes": rows}, indent=2)
    )
