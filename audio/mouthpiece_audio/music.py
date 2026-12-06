"""Key detection and grid/scale snapping. Pure functions, no audio."""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np

TONICS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJOR = (0, 2, 4, 5, 7, 9, 11)
MINOR = (0, 2, 3, 5, 7, 8, 10)
GRID = 0.25  # one sixteenth note, in beats
BEATS_PER_BAR = 4

# Krumhansl-Schmuckler key profiles
_MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
_MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


@dataclass(frozen=True)
class Note:
    pitch: int
    start: float  # beats
    duration: float  # beats
    velocity: float  # 0..1

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class Key:
    tonic: str
    mode: str

    def scale(self) -> tuple[int, ...]:
        return MAJOR if self.mode == "major" else MINOR

    def pitch_classes(self) -> set[int]:
        root = TONICS.index(self.tonic)
        return {(root + step) % 12 for step in self.scale()}

    def to_dict(self) -> dict:
        return asdict(self)


def parse_key(value: str | None) -> Key | None:
    """Parses 'A minor' style strings. 'auto', empty and unknown values give None."""
    if not value or value.strip().lower() == "auto":
        return None
    parts = value.strip().split()
    if len(parts) != 2:
        return None
    tonic, mode = parts[0].capitalize(), parts[1].lower()
    if tonic not in TONICS or mode not in ("major", "minor"):
        return None
    return Key(tonic, mode)


def detect_key(notes: list[Note]) -> Key:
    """Picks the scale that covers the most sung time, then breaks ties between the
    keys that share those notes with Krumhansl-Schmuckler. No notes gives C major."""
    weights = np.zeros(12)
    for note in notes:
        weights[note.pitch % 12] += note.duration
    if weights.sum() == 0:
        return Key("C", "major")
    best, best_score = Key("C", "major"), -np.inf
    for root in range(12):
        for mode, profile in (("major", _MAJOR_PROFILE), ("minor", _MINOR_PROFILE)):
            key = Key(TONICS[root], mode)
            coverage = sum(weights[pc] for pc in key.pitch_classes()) / weights.sum()
            correlation = np.corrcoef(weights, np.roll(profile, root))[0, 1]
            score = coverage + 0.1 * (correlation if np.isfinite(correlation) else 0.0)
            if score > best_score:
                best, best_score = key, float(score)
    return best


def detect_sung_key(sung: list[tuple[float, float]]) -> Key:
    """Key from fractional sung pitches and their lengths: the scale that needs the least
    correction to land every note on it. Rounding first throws away how far off a note
    was, so one flat note flips its pitch class and drags the key with it. Krumhansl-
    Schmuckler breaks near ties. Measured on real humming (HumTrans), key accuracy went
    from 0.55 to 0.62."""
    if not sung or sum(length for _, length in sung) <= 0:
        return Key("C", "major")
    pitches = np.array([pitch for pitch, _ in sung])
    lengths = np.array([length for _, length in sung])
    weights = np.zeros(12)
    for pitch, length in sung:
        weights[int(round(pitch)) % 12] += length
    best, best_score = Key("C", "major"), -np.inf
    for root in range(12):
        for mode, profile in (("major", _MAJOR_PROFILE), ("minor", _MINOR_PROFILE)):
            key = Key(TONICS[root], mode)
            snapped = np.array([snap_float_pitch(pitch, key) for pitch in pitches])
            correction = float(np.sum(lengths * np.abs(pitches - snapped)) / lengths.sum())
            correlation = np.corrcoef(weights, np.roll(profile, root))[0, 1]
            score = -correction + 0.1 * (correlation if np.isfinite(correlation) else 0.0)
            if score > best_score:
                best, best_score = key, float(score)
    return best


def snap_pitch(pitch: int, key: Key) -> int:
    """Moves a pitch to the nearest scale tone, preferring the lower one on a tie."""
    classes = key.pitch_classes()
    for distance in range(7):
        for candidate in (pitch - distance, pitch + distance):
            if candidate % 12 in classes:
                return candidate
    return pitch


def snap_float_pitch(pitch: float, key: Key) -> int:
    """Nearest scale tone to a fractional pitch."""
    classes = key.pitch_classes()
    low = int(np.floor(pitch)) - 3
    tones = [p for p in range(low, low + 8) if p % 12 in classes]
    return min(tones, key=lambda tone: (abs(tone - pitch), tone))


def snap_to_grid(beats: float, grid: float = GRID) -> float:
    return round(beats / grid) * grid


def infer_bars(last_beat: float) -> int:
    """Smallest supported loop length that holds the material."""
    for bars in (1, 2, 4, 8, 16):
        if last_beat <= bars * BEATS_PER_BAR + GRID:
            return bars
    return 16
