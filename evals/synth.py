"""Known-answer audio. Every clip is rendered from a score, so the right answer is exact.

These are synthetic stand-ins for humans. They prove the pipeline, they do not prove the
success metrics in the spec, which need real recordings.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.signal import butter, sosfilt

SR = 22050
TONICS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
SCALES = {"major": (0, 2, 4, 5, 7, 9, 11), "minor": (0, 2, 3, 5, 7, 8, 10)}


@dataclass(frozen=True)
class Voice:
    """How sloppy the imaginary singer is."""

    detune_cents: float  # random per-note pitch error
    timing_ms: float  # random per-note timing error
    vibrato_cents: float
    scoop_cents: float  # slide up into each note
    breath: float  # noise level relative to the voice
    tuning_cents: float = 0.0  # whole-take offset, like a singer drifting flat


CLEAN = Voice(0, 0, 0, 0, 0.0)
TYPICAL = Voice(18, 25, 25, 80, 0.015)
SLOPPY = Voice(32, 45, 40, 140, 0.04, tuning_cents=-30)
VOICES = {"clean": CLEAN, "typical": TYPICAL, "sloppy": SLOPPY}


def make_score(rng: np.random.Generator, bpm: float, bars: int = 2):
    """A singable random line: stepwise motion, in key, with rests."""
    tonic, mode = rng.integers(12), str(rng.choice(["major", "minor"]))
    scale = SCALES[mode]
    degrees = [12 * octave + step for octave in range(3) for step in scale]
    pitches = sorted(48 + tonic + d for d in degrees if 48 <= 48 + tonic + d <= 76)
    position = int(rng.integers(3, len(pitches) - 3))
    notes, beat, total = [], 0.0, bars * 4.0
    while beat < total - 0.25:
        duration = float(rng.choice([0.5, 1.0, 1.5, 2.0], p=[0.45, 0.35, 0.1, 0.1]))
        duration = min(duration, total - beat)
        position = int(np.clip(position + rng.choice([-2, -1, 0, 1, 2]), 0, len(pitches) - 1))
        notes.append({"pitch": int(pitches[position]), "start": beat, "duration": duration})
        beat += duration + float(rng.choice([0.0, 0.25, 0.5], p=[0.7, 0.2, 0.1]))
    return {"bpm": bpm, "bars": bars, "key": {"tonic": TONICS[tonic], "mode": mode}, "notes": notes}


def _hum_note(rng, pitch: float, seconds: float, voice: Voice) -> np.ndarray:
    n = int(seconds * SR)
    t = np.arange(n) / SR
    detune = rng.normal(0, voice.detune_cents) if voice.detune_cents else 0.0
    cents = detune + voice.tuning_cents + voice.vibrato_cents * np.sin(2 * np.pi * 5.5 * t)
    if voice.scoop_cents:
        cents = cents - voice.scoop_cents * np.exp(-t / 0.035)
    freq = 440.0 * 2 ** ((pitch - 69 + cents / 100) / 12)
    phase = 2 * np.pi * np.cumsum(freq) / SR
    y = sum(np.sin(k * phase) / k**1.6 for k in range(1, 9))
    attack = np.minimum(t / 0.03, 1.0)
    release = np.minimum((seconds - t) / 0.05, 1.0)
    return y * attack * release


def render_hum(score: dict, voice: Voice, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    seconds_per_beat = 60 / score["bpm"]
    length = int((score["bars"] * 4 * seconds_per_beat + 0.5) * SR)
    y = np.zeros(length)
    for note in score["notes"]:
        jitter = rng.normal(0, voice.timing_ms / 1000) if voice.timing_ms else 0.0
        start = max(0.0, note["start"] * seconds_per_beat + jitter)
        # Singers leave small gaps, which is what makes repeated notes audible.
        seconds = max(0.08, note["duration"] * seconds_per_beat - 0.04)
        rendered = _hum_note(rng, note["pitch"], seconds, voice) * rng.uniform(0.7, 1.0)
        first = int(start * SR)
        last = min(length, first + len(rendered))
        y[first:last] += rendered[: last - first]
    # A closed-mouth hum is mostly low harmonics.
    y = sosfilt(butter(2, 1800, "low", fs=SR, output="sos"), y)
    if voice.breath:
        y = y + rng.normal(0, voice.breath, length)
    return (y / np.max(np.abs(y)) * 0.8).astype(np.float32)


def render_whistle(score: dict, seed: int) -> np.ndarray:
    """A pure high tone with breath, unlike a hum, which is mostly harmonics."""
    rng = np.random.default_rng(seed)
    seconds_per_beat = 60 / score["bpm"]
    length = int((score["bars"] * 4 * seconds_per_beat + 0.5) * SR)
    y = np.zeros(length)
    for note in score["notes"]:
        seconds = note["duration"] * seconds_per_beat - 0.05
        n = int(seconds * SR)
        t = np.arange(n) / SR
        freq = 440.0 * 2 ** ((note["pitch"] - 69 + 0.15 * np.sin(2 * np.pi * 5 * t)) / 12)
        tone = np.sin(2 * np.pi * np.cumsum(freq) / SR) * np.minimum(t / 0.02, 1) * np.minimum((seconds - t) / 0.03, 1)
        first = int(note["start"] * seconds_per_beat * SR)
        y[first : first + n] += tone
    y = y + rng.normal(0, 0.01, length)
    return (y / np.max(np.abs(y)) * 0.8).astype(np.float32)


def make_drum_score(rng: np.random.Generator, bpm: float, bars: int = 2):
    hits = []
    for bar in range(bars):
        base = bar * 4.0
        kicks = [0.0, 2.0] + ([float(rng.choice([1.5, 2.5, 3.5]))] if rng.random() < 0.7 else [])
        for k in kicks:
            hits.append({"drum": "kick", "start": base + k})
        for s in (1.0, 3.0):
            hits.append({"drum": "snare", "start": base + s})
        for h in (0.5, 1.5, 2.5, 3.5):
            if rng.random() < 0.8 and h not in kicks:
                hits.append({"drum": "hat", "start": base + h})
    return {"bpm": bpm, "bars": bars, "hits": sorted(hits, key=lambda h: h["start"])}


def _kick(rng) -> np.ndarray:
    n = int(0.13 * SR)
    t = np.arange(n) / SR
    freq = 55 + rng.uniform(70, 130) * np.exp(-t / 0.025)
    return np.sin(2 * np.pi * np.cumsum(freq) / SR) * np.exp(-t / 0.05)


def _snare(rng) -> np.ndarray:
    n = int(0.16 * SR)
    t = np.arange(n) / SR
    band = butter(2, [rng.uniform(900, 1400), rng.uniform(3200, 4500)], "band", fs=SR, output="sos")
    noise = sosfilt(band, rng.normal(0, 1, n)) * 3.0
    body = 0.3 * np.sin(2 * np.pi * rng.uniform(320, 420) * t)
    return (noise + body) * np.exp(-t / 0.05)


def _hat(rng) -> np.ndarray:
    n = int(0.06 * SR)
    t = np.arange(n) / SR
    high = butter(4, rng.uniform(6000, 7500), "high", fs=SR, output="sos")
    return sosfilt(high, rng.normal(0, 1, n)) * np.exp(-t / 0.018) * 2.0


def render_beatbox(score: dict, timing_ms: float, noise: float, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    seconds_per_beat = 60 / score["bpm"]
    length = int((score["bars"] * 4 * seconds_per_beat + 0.5) * SR)
    y = np.zeros(length)
    voices = {"kick": _kick, "snare": _snare, "hat": _hat}
    for hit in score["hits"]:
        jitter = rng.normal(0, timing_ms / 1000) if timing_ms else 0.0
        first = max(0, int((hit["start"] * seconds_per_beat + jitter) * SR))
        rendered = voices[hit["drum"]](rng) * rng.uniform(0.6, 1.0)
        last = min(length, first + len(rendered))
        y[first:last] += rendered[: last - first]
    if noise:
        y = y + rng.normal(0, noise, length)
    return (y / np.max(np.abs(y)) * 0.8).astype(np.float32)
