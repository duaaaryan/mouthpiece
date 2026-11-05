"""Beatbox to kick, snare and hat hits: onset detection plus a small spectral classifier."""

from __future__ import annotations

from dataclasses import dataclass, field

import librosa
import numpy as np

from .music import GRID, Note, infer_bars, snap_to_grid

SR = 22050
HOP = 128
WINDOW_S = 0.09
MIN_RMS = 0.002
KICK, SNARE, HAT = 36, 38, 42


@dataclass
class DrumTranscription:
    notes: list[Note]
    bars: int
    warnings: list[str] = field(default_factory=list)


def band_shares(segment: np.ndarray) -> tuple[float, float]:
    """Share of energy below 300 Hz and above 5 kHz."""
    window = np.hanning(len(segment))
    spectrum = np.abs(np.fft.rfft(segment * window)) ** 2
    freqs = np.fft.rfftfreq(len(segment), 1 / SR)
    total = float(spectrum.sum()) or 1.0
    return float(spectrum[freqs < 300].sum() / total), float(spectrum[freqs > 5000].sum() / total)


def classify_hit(segment: np.ndarray) -> int:
    low, high = band_shares(segment)
    if low >= 0.45:
        return KICK
    if high >= 0.40:
        return HAT
    return SNARE


def onset_envelope(y: np.ndarray) -> np.ndarray:
    """Per-band flux, each band normalised. A kick only moves the bottom few mel bands,
    so averaging across all of them, as the default does, buries it."""
    mel = librosa.feature.melspectrogram(
        y=y, sr=SR, hop_length=HOP, n_fft=1024, n_mels=48, fmax=SR / 2
    )
    log_mel = librosa.power_to_db(mel, ref=np.max, top_db=60)
    flux = np.maximum(0.0, np.diff(log_mel, axis=1, prepend=log_mel[:, :1]))
    bands = (flux[:6].mean(axis=0), flux[6:24].mean(axis=0), flux[24:].mean(axis=0))
    return np.max([band / (band.max() or 1.0) for band in bands], axis=0)


def detect_onsets(y: np.ndarray) -> np.ndarray:
    frames = librosa.onset.onset_detect(
        onset_envelope=onset_envelope(y),
        sr=SR,
        hop_length=HOP,
        backtrack=False,
        pre_max=4,
        post_max=4,
        pre_avg=30,
        post_avg=10,
        delta=0.12,
        wait=12,
    )
    return librosa.frames_to_samples(frames, hop_length=HOP, n_fft=1024)


def transcribe_drums(
    y: np.ndarray, bpm: float, bars: int | None = None, latency_ms: float = 0.0
) -> DrumTranscription:
    if len(y) == 0 or float(np.sqrt(np.mean(y**2))) < MIN_RMS:
        return DrumTranscription([], bars or 2, ["No beatbox detected in this take."])

    peak = float(np.max(np.abs(y))) or 1.0
    y = y / peak
    onsets = detect_onsets(y)
    beats_per_second = bpm / 60
    window = int(WINDOW_S * SR)
    seen: dict[tuple[int, float], Note] = {}
    for index, sample in enumerate(onsets):
        following = onsets[index + 1] if index + 1 < len(onsets) else len(y)
        segment = y[sample : min(sample + window, following)]
        if len(segment) < 256:
            continue
        loudness = float(np.max(np.abs(segment)))
        if loudness < 0.04:
            continue
        drum = classify_hit(segment)
        seconds = max(0.0, sample / SR - latency_ms / 1000)
        start = snap_to_grid(seconds * beats_per_second)
        note = Note(drum, start, GRID, round(float(np.clip(loudness, 0.3, 1.0)), 3))
        if (drum, start) not in seen or seen[(drum, start)].velocity < note.velocity:
            seen[(drum, start)] = note

    notes = sorted(seen.values(), key=lambda n: (n.start, n.pitch))
    final_bars = bars or infer_bars(max((n.start + GRID for n in notes), default=0.0))
    notes = [n for n in notes if n.start < final_bars * 4]
    warnings = [] if notes else ["Heard sound but no clear hits. Try sharper consonants."]
    return DrumTranscription(notes, final_bars, warnings)
