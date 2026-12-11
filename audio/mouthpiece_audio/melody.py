"""Hum or sung line to grid-aligned, in-key notes.

Three engines share one output path:
  basic-pitch  Spotify's model, then a monophonic cleanup pass.
  pyin         Frame-level f0, voted per sixteenth note, split on energy dips.
  hybrid       Basic Pitch's note boundaries with pYIN's fractional pitch, and pYIN's own
               notes wherever Basic Pitch heard nothing. It was trained on instruments
               and skips real voices, above all whistles and low hums.
"""

from __future__ import annotations

import contextlib
import io
import os
import tempfile
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from functools import lru_cache

import librosa
import numpy as np
import soundfile as sf

from .music import GRID, Key, Note, detect_sung_key, infer_bars, snap_float_pitch, snap_to_grid

SR = 22050
HOP = 256
FMIN = 65.0  # C2, a low male hum
FMAX = 2100.0  # about C7, because people whistle ideas as well as hum them
MIN_RMS = 0.002  # below this the take is treated as silence
OCTAVE_GHOSTS = {12, 19, 24}  # harmonics the polyphonic model reports as notes
SAME_NOTE_SEMITONES = 0.75  # vibrato and drift inside this stay one note
MIN_ONSETS_TO_FIT = 5
SILENCE_RATIO = 0.12  # below this share of the take's loud level, nobody is singing
LEAD_CENTRE = 67  # G4, where a lead line sits whatever range it was sung in
ON_TIME_LOCKING = 0.35  # at or above this, the singer followed the click
FIT_MARGIN = 0.4
DIP_RATIO = 0.45  # level this far below its surroundings counts as a new attack
STEADY_SEMITONES = 0.3  # spread of a held pitch; glides and vibrato swing wider
MAX_SPLIT_SEMITONES = 7  # a bigger jump inside one held note is pYIN losing the octave


@dataclass(frozen=True)
class RawNote:
    """A note before the scale snap. Pitch stays fractional so a flat singer is not
    rounded onto the wrong semitone before we know the key."""

    pitch: float
    start: float
    duration: float
    velocity: float


@dataclass
class Transcription:
    notes: list[Note]
    key: Key
    detected_key: Key
    bars: int
    engine: str
    warnings: list[str] = field(default_factory=list)
    sung_bpm: float | None = None
    # Fractional pitch the singer held for each note, before the scale snap, in step with
    # notes. A tidy pass needs it to tell a flat note from a meant one.
    sung: list[float] = field(default_factory=list)
    # The voice per sixteenth step, (pitch or None, level 0..1, re-attack), in the notes'
    # register. Only filled when asked for: it costs a second pitch-tracking pass.
    contour: list[tuple[float | None, float, bool]] = field(default_factory=list)


@lru_cache(maxsize=1)
def load_basic_pitch_model():
    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import Model

    return Model(ICASSP_2022_MODEL_PATH)


def _basic_pitch_events(y: np.ndarray, bpm: float) -> list[tuple[float, float, int, float]]:
    from basic_pitch.inference import predict

    min_note_ms = max(58.0, 60_000 / bpm / 4 * 0.6)
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "take.wav")
        sf.write(path, y, SR)
        with contextlib.redirect_stdout(io.StringIO()):  # the library prints per call
            _, _, events = predict(
                path,
                load_basic_pitch_model(),
                onset_threshold=0.5,
                frame_threshold=0.3,
                minimum_note_length=min_note_ms,
                minimum_frequency=FMIN,
                maximum_frequency=FMAX,
                melodia_trick=True,
            )
    return [(float(e[0]), float(e[1]), int(e[2]), float(e[3])) for e in events]


def _monophonic(
    events: list[tuple[float, float, int, float]],
) -> list[tuple[float, float, int, float]]:
    """Keeps one note at a time: strongest wins, harmonic ghosts go first."""
    ranked = sorted(events, key=lambda e: e[3] * (e[1] - e[0]), reverse=True)
    kept: list[tuple[float, float, int, float]] = []
    for start, end, pitch, amp in ranked:
        overlaps = [k for k in kept if start < k[1] and end > k[0]]
        if any(abs(pitch - k[2]) in OCTAVE_GHOSTS for k in overlaps):
            continue
        for k_start, k_end, _, _ in overlaps:
            if k_start <= start < k_end:
                start = k_end
            if k_start < end <= k_end:
                end = k_start
        if end - start > 0.04:
            kept.append((start, end, pitch, amp))
    return sorted(kept)


def fit_singer_tempo(onsets: np.ndarray, bpm: float) -> tuple[float, float]:
    """Finds the tempo and offset the singer really used, near the one they were asked for.

    Nobody humming an idea locks to a click, and a 12% miss lands every note on the wrong
    sixteenth. Each candidate is scored by how tightly onsets gather on one sixteenth-note
    phase. The requested tempo wins unless it clearly fails, so on-time singers stay put.
    """
    if len(onsets) < MIN_ONSETS_TO_FIT:
        return bpm, 0.0

    def locking(candidate: float) -> complex:
        period = 15 / candidate  # sixteenth note
        return complex(np.mean(np.exp(2j * np.pi * onsets / period)))

    if abs(locking(bpm)) >= ON_TIME_LOCKING:
        return bpm, 0.0
    candidates = bpm * np.arange(0.8, 1.2505, 0.0025)
    strengths = np.array([abs(locking(c)) for c in candidates])
    best = float(candidates[int(np.argmax(strengths))])
    if strengths.max() < abs(locking(bpm)) + FIT_MARGIN:
        return bpm, 0.0
    period = 15 / best
    offset = (np.angle(locking(best)) / (2 * np.pi) % 1) * period
    # Choose the phase nearest to zero, so a late singer is not read as an early one.
    return best, float(offset - period if offset > period / 2 else offset)


def _basic_pitch_notes(y: np.ndarray, bpm: float, latency_s: float) -> list[RawNote]:
    beats = bpm / 60
    notes = []
    for start, end, pitch, amp in _monophonic(_basic_pitch_events(y, bpm)):
        notes.append(
            RawNote(
                pitch=float(pitch),
                start=snap_to_grid(max(0.0, start - latency_s) * beats),
                duration=max(GRID, snap_to_grid((end - start) * beats)),
                velocity=round(float(np.clip(amp + 0.3, 0.3, 1.0)), 3),
            )
        )
    rms = librosa.feature.rms(y=y, frame_length=512, hop_length=HOP)[0]
    times = librosa.frames_to_time(np.arange(len(rms)), sr=SR, hop_length=HOP) - latency_s
    step_seconds = 60 / bpm * GRID
    return _merge_fragments(
        _resolve_overlaps(notes),
        _energy_breaks(rms, times, step_seconds, int(times.max() / step_seconds) + 1),
    )


def _drop_silence(
    notes: list[RawNote], y: np.ndarray, bpm: float, latency_s: float
) -> list[RawNote]:
    """Peak normalising lifts room noise, so anything far below the singing goes."""
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=HOP)[0]
    times = librosa.frames_to_time(np.arange(len(rms)), sr=SR, hop_length=HOP) - latency_s
    floor = float(np.percentile(rms, 95)) * SILENCE_RATIO
    seconds_per_beat = 60 / bpm
    kept = []
    for note in notes:
        first = note.start * seconds_per_beat
        span = rms[(times >= first) & (times < first + note.duration * seconds_per_beat)]
        if len(span) and float(np.median(span)) >= floor:
            kept.append(note)
    return kept


def _tuning_offset(midi: np.ndarray) -> float:
    """Whole-take offset in semitones. A circular mean, because offsets near +/-0.5 wrap."""
    fractions = midi[~np.isnan(midi)]
    angles = 2 * np.pi * (fractions - np.round(fractions))
    return float(np.angle(np.mean(np.exp(1j * angles))) / (2 * np.pi))


def _pitch_track(y: np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
    """Tuned fractional MIDI per frame (NaN when unvoiced) and frame level."""
    f0, voiced, _ = librosa.pyin(y, fmin=FMIN, fmax=FMAX, sr=SR, frame_length=2048, hop_length=HOP)
    rms = librosa.feature.rms(y=y, frame_length=512, hop_length=HOP)[0]
    frames = min(len(f0), len(rms))
    f0, voiced, rms = f0[:frames], voiced[:frames], rms[:frames]
    if not voiced.any():
        return None
    midi = librosa.hz_to_midi(np.where(voiced, f0, np.nan))
    return midi - _tuning_offset(midi), rms


def _hybrid_notes(y: np.ndarray, bpm: float, latency_s: float) -> list[RawNote]:
    """Basic Pitch decides where notes are, pYIN decides how high they are. The model
    only reports whole semitones, which is where detuned singers go wrong. It also holds
    one pitch across a long note where the voice clearly moved, so a held note is split
    wherever pYIN hears the voice settle on another pitch."""
    notes = _basic_pitch_notes(y, bpm, latency_s)
    track = _pitch_track(y)
    if track is None:
        return notes
    midi, rms = track
    seconds_per_beat = 60 / bpm
    times = librosa.frames_to_time(np.arange(len(midi)), sr=SR, hop_length=HOP) - latency_s

    def sung(start: float, duration: float) -> np.ndarray:
        first = start * seconds_per_beat
        return midi[(times >= first) & (times < first + duration * seconds_per_beat)]

    def steady(start: float, duration: float) -> bool:
        frames = sung(start, duration)
        held = frames[~np.isnan(frames)]
        return len(held) >= 0.8 * len(frames) > 0 and float(np.std(held)) <= STEADY_SEMITONES

    voice = _pyin_notes(y, bpm, latency_s, track)
    step_pitch = _step_pitches(midi, times, seconds_per_beat * GRID)
    tuned = []
    for piece in (p for note in notes for p in _split_where_voice_moves(note, step_pitch)):
        frames = sung(piece.start, piece.duration)
        frames = frames[~np.isnan(frames)]
        near = frames[np.abs(frames - piece.pitch) <= 1.5] if len(frames) else frames
        tuned.append(replace(piece, pitch=float(np.median(near))) if len(near) else piece)

    step_seconds = seconds_per_beat * GRID
    breaks = _energy_breaks(rms, times, step_seconds, int(times.max() / step_seconds) + 1)
    # Joining comes before the silence check, so a fading tail stays with its note.
    filled = _fill_gaps(tuned, voice, steady)
    return _merge_fragments(_bridge_held_gaps(filled, breaks, step_pitch), breaks)


def _bridge_held_gaps(
    notes: list[RawNote], breaks: np.ndarray, step_pitch: np.ndarray
) -> list[RawNote]:
    """Closes a gap of up to one step between two pieces of the same held note.

    Basic Pitch hears a hum that wobbles between two semitones as a run of short events,
    so one held note played back as a stutter. A gap closes only when the voice kept
    sounding through it near that pitch and did not dip, because a dip is a re-sung note.
    """
    joined: list[RawNote] = []
    for note in notes:
        last = joined[-1] if joined else None
        if last is not None:
            end = last.start + last.duration
            gap_steps = range(int(round(end / GRID)), int(round(note.start / GRID)))
            same = abs(note.pitch - last.pitch) <= SAME_NOTE_SEMITONES
            held = all(
                step < len(step_pitch)
                and not np.isnan(step_pitch[step])
                and abs(step_pitch[step] - last.pitch) <= 1.0
                for step in gap_steps
            )
            resung = any(
                step < len(breaks) and breaks[step]
                for step in range(gap_steps.start, gap_steps.stop + 1)
            )
            if 0 < note.start - end <= GRID + 1e-9 and same and held and not resung:
                whole = note.start + note.duration - last.start
                pitch = (last.pitch * last.duration + note.pitch * note.duration) / (
                    last.duration + note.duration
                )
                joined[-1] = replace(last, pitch=pitch, duration=whole)
                continue
        joined.append(note)
    return joined


def _step_pitches(midi: np.ndarray, times: np.ndarray, step_seconds: float) -> np.ndarray:
    """Median sung pitch per grid step, NaN where the voice is mostly silent."""
    index = np.floor(times / step_seconds).astype(int)
    steps = np.full(max(0, int(index.max()) + 1), np.nan)
    for step in range(len(steps)):
        frames = midi[index == step]
        if len(frames) and np.mean(~np.isnan(frames)) >= 0.6:
            steps[step] = float(np.nanmedian(frames))
    return steps


def _split_where_voice_moves(note: RawNote, step_pitch: np.ndarray) -> list[RawNote]:
    """Cuts a held note where the voice settled on another pitch for at least two steps.

    Settled means the run's steps span no more than STEADY_SEMITONES, so glides and
    vibrato stay one note. A jump past MAX_SPLIT_SEMITONES is the tracker
    losing the octave, not a new note, so it is ignored too.
    """
    end = note.start + note.duration
    first, last = int(round(note.start / GRID)), int(round(end / GRID))
    cuts, run = [], []

    def close() -> None:
        if len(run) >= 2:
            centre = float(np.median(step_pitch[run]))
            if SAME_NOTE_SEMITONES < abs(centre - note.pitch) <= MAX_SPLIT_SEMITONES:
                cuts.append(
                    replace(note, pitch=centre, start=run[0] * GRID, duration=len(run) * GRID)
                )
        run.clear()

    for step in range(first, min(last, len(step_pitch))):
        value = step_pitch[step]
        if np.isnan(value):
            close()
            continue
        held = step_pitch[[*run, step]]
        if run and np.ptp(held) > STEADY_SEMITONES:
            close()
        run.append(step)
    close()
    if not cuts:
        return [note]
    pieces, position = [], note.start
    for cut in sorted(cuts, key=lambda c: c.start):
        if cut.start - position >= GRID - 1e-9:
            pieces.append(replace(note, start=position, duration=cut.start - position))
        elif pieces:  # too short to stand alone, so it belongs to what came before
            pieces[-1] = replace(pieces[-1], duration=cut.start - pieces[-1].start)
        else:
            cut = replace(cut, start=position, duration=cut.start + cut.duration - position)
        pieces.append(replace(cut, velocity=note.velocity))
        position = cut.start + cut.duration
    if end - position >= GRID - 1e-9:
        pieces.append(replace(note, start=position, duration=end - position))
    else:
        pieces[-1] = replace(pieces[-1], duration=end - pieces[-1].start)
    return pieces


def _fill_gaps(
    notes: list[RawNote], voice: list[RawNote], steady: Callable[[float, float], bool]
) -> list[RawNote]:
    """Adds pYIN notes that sit in time no existing note covers, trimmed to fit.

    Two steps is the usual minimum, but a one-step note counts when its pitch holds still:
    quick whistled notes are real, while one step of a glide never holds still.
    """
    filled = list(notes)
    for candidate in voice:
        start, end = candidate.start, candidate.start + candidate.duration
        overlapping = [n for n in filled if n.start < end and n.start + n.duration > start]
        for other in overlapping:
            other_end = other.start + other.duration
            if other.start <= start:
                start = max(start, other_end)
            if other_end >= end:
                end = min(end, other.start)
        long_enough = end - start >= 2 * GRID - 1e-9 or (
            end - start >= GRID - 1e-9 and steady(start, end - start)
        )
        if long_enough and not any(
            n.start < end and n.start + n.duration > start for n in overlapping
        ):
            filled.append(replace(candidate, start=start, duration=end - start))
    return sorted(filled, key=lambda n: n.start)


def _pyin_notes(
    y: np.ndarray, bpm: float, latency_s: float, track: tuple | None = None
) -> list[RawNote]:
    track = track or _pitch_track(y)
    if track is None:
        return []
    midi, rms = track
    frames = len(midi)

    step_seconds = 60 / bpm * GRID
    times = librosa.frames_to_time(np.arange(frames), sr=SR, hop_length=HOP) - latency_s
    index = np.floor(times / step_seconds + 0.5).astype(int)
    steps = int(index.max()) + 1
    pitch_per_step = np.full(steps, np.nan)
    energy_per_step = np.zeros(steps)
    for step in range(steps):
        mask = index == step
        if mask.any():
            energy_per_step[step] = float(rms[mask].mean())
            if np.mean(~np.isnan(midi[mask])) >= 0.4:
                pitch_per_step[step] = float(np.nanmedian(midi[mask]))

    peak = float(energy_per_step.max()) or 1.0
    breaks = _energy_breaks(rms, times, step_seconds, steps)
    notes: list[RawNote] = []
    current: list[int] = []

    def close(end_step: int) -> None:
        notes.append(
            RawNote(
                pitch=float(np.median(pitch_per_step[current])),
                start=current[0] * GRID,
                duration=(end_step - current[0]) * GRID,
                velocity=round(float(np.clip(energy_per_step[current].max() / peak, 0.35, 1.0)), 3),
            )
        )
        current.clear()

    for step, value in enumerate(pitch_per_step):
        if current:
            centre = float(np.median(pitch_per_step[current]))
            moved = np.isnan(value) or abs(value - centre) > SAME_NOTE_SEMITONES
            if moved or breaks[step]:
                close(step)
        if not np.isnan(value):
            current.append(step)
    if current:
        close(steps)
    return _merge_fragments(notes, breaks)


def _energy_breaks(
    rms: np.ndarray, times: np.ndarray, step_seconds: float, steps: int
) -> np.ndarray:
    """True at a grid line where the voice dips and comes back: a re-sung note.

    Vibrato bends pitch but barely moves level, so this tells repeats from wobble.
    """
    breaks = np.zeros(steps + 1, dtype=bool)
    for step in range(1, steps):
        line = step * step_seconds
        near = rms[np.abs(times - line) <= step_seconds / 2]
        around = rms[np.abs(times - line) <= step_seconds * 1.5]
        if len(near) and len(around):
            breaks[step] = float(near.min()) < DIP_RATIO * float(np.median(around))
    return breaks


def _merge_fragments(notes: list[RawNote], breaks: np.ndarray) -> list[RawNote]:
    """Joins what is really one sung note: touching same-pitch pieces, and one-step scoops."""
    merged: list[RawNote] = []
    for note in notes:
        step = int(round(note.start / GRID))
        if merged and step < len(breaks) and breaks[step]:
            merged.append(note)
            continue
        last = merged[-1] if merged else None
        touching = last is not None and last.start + last.duration >= note.start
        close_pitch = last is not None and abs(last.pitch - note.pitch) <= 2
        if touching and abs(last.pitch - note.pitch) <= SAME_NOTE_SEMITONES:
            whole = last.duration + note.duration
            pitch = (last.pitch * last.duration + note.pitch * note.duration) / whole
            merged[-1] = replace(last, pitch=pitch, duration=whole)
        elif touching and close_pitch and last.duration <= GRID:
            merged[-1] = replace(note, start=last.start, duration=last.duration + note.duration)
        elif touching and close_pitch and note.duration <= GRID:
            merged[-1] = replace(last, duration=last.duration + note.duration)
        else:
            merged.append(note)
    return merged


def _resolve_overlaps(notes: list[RawNote]) -> list[RawNote]:
    ordered = sorted(notes, key=lambda n: (n.start, -n.duration))
    resolved: list[RawNote] = []
    for note in ordered:
        if resolved and note.start <= resolved[-1].start:
            continue
        if resolved and resolved[-1].start + resolved[-1].duration > note.start:
            last = resolved[-1]
            resolved[-1] = replace(last, duration=note.start - last.start)
        resolved.append(note)
    return resolved


def voice_contour(
    y: np.ndarray, bpm: float, latency_s: float, steps: int
) -> list[tuple[float | None, float, bool]]:
    """Median sung pitch, loudness and whether the voice re-attacked, per grid step, for a
    reader of the voice itself. A re-attack is a level dip that comes back, the same test
    the transcriber uses, so a wobbling held hum does not count but a re-sung 'da' does."""
    track = _pitch_track(y)
    if track is None:
        return [(None, 0.0, False)] * steps
    midi, rms = track
    step_seconds = 60 / bpm * GRID
    times = librosa.frames_to_time(np.arange(len(midi)), sr=SR, hop_length=HOP) - latency_s
    index = np.floor(times / step_seconds).astype(int)
    loud = float(np.percentile(rms, 95)) or 1.0
    attacks = _energy_breaks(rms, times, step_seconds, steps)
    contour: list[tuple[float | None, float, bool]] = []
    for step in range(steps):
        frames = index == step
        pitches = midi[frames]
        level = round(float(np.clip(rms[frames].mean() / loud, 0, 1)), 2) if frames.any() else 0.0
        voiced = len(pitches) and np.mean(~np.isnan(pitches)) >= 0.5
        pitch = round(float(np.nanmedian(pitches)), 2) if voiced else None
        contour.append((pitch, level, bool(attacks[step])))
    return contour


def transcribe_melody(
    y: np.ndarray,
    bpm: float,
    key: Key | None = None,
    bars: int | None = None,
    engine: str = "hybrid",
    latency_ms: float = 0.0,
    contour: bool = False,
) -> Transcription:
    warnings: list[str] = []
    if len(y) == 0 or float(np.sqrt(np.mean(y**2))) < MIN_RMS:
        fallback = key or Key("C", "major")
        return Transcription(
            [], fallback, fallback, bars or 2, engine, ["No voice detected in this take."]
        )

    peak = float(np.max(np.abs(y)))
    if peak > 0:
        y = y / peak * 0.9
    if engine not in ("basic-pitch", "pyin", "hybrid"):
        raise ValueError(f"unknown engine: {engine}")
    onsets = np.array([e[0] for e in _monophonic(_basic_pitch_events(y, bpm))])
    grid_bpm, offset_s = fit_singer_tempo(onsets, bpm)
    latency_s = latency_ms / 1000 + offset_s
    bpm = grid_bpm
    if engine == "basic-pitch":
        raw = _basic_pitch_notes(y, bpm, latency_s)
    elif engine == "pyin":
        raw = _pyin_notes(y, bpm, latency_s)
    else:
        raw = _hybrid_notes(y, bpm, latency_s)
    raw = _drop_silence(raw, y, bpm, latency_s)
    if not raw:
        warnings.append("Heard sound but no clear pitch. Try humming a little louder.")

    detected = detect_sung_key([(n.pitch, n.duration) for n in raw])
    final_key = key or detected
    held = _resolve_overlaps(raw)
    notes = [
        Note(snap_float_pitch(n.pitch, final_key), n.start, n.duration, n.velocity) for n in held
    ]
    last = max((n.start + n.duration for n in notes), default=0.0)
    final_bars = bars or infer_bars(last)
    limit = final_bars * 4
    kept = [(n, r.pitch) for n, r in zip(notes, held, strict=True) if n.start < limit]
    clipped = [replace(n, duration=min(n.duration, limit - n.start)) for n, _ in kept]
    sung = [round(pitch, 2) for _, pitch in kept]
    voice = voice_contour(y, bpm, latency_s, limit * 4) if contour else []
    return Transcription(
        clipped, final_key, detected, final_bars, engine, warnings, round(grid_bpm, 1), sung, voice
    )


def to_melody_register(notes: list[Note]) -> tuple[list[Note], int]:
    """A low hum on a lead synth is mud, and a whistle is piercing, so whole octaves move
    the line to where a lead sits. The tune itself does not change. Returns the octaves moved."""
    if not notes:
        return notes, 0
    centre = float(np.median([n.pitch for n in notes]))
    octaves = int(round((LEAD_CENTRE - centre) / 12))
    return [replace(n, pitch=n.pitch + 12 * octaves) for n in notes], octaves


def to_bass_register(notes: list[Note]) -> list[Note]:
    """Sung basslines arrive an octave or two high, so drop them into E1..G3."""
    if not notes:
        return notes
    centre = float(np.median([n.pitch for n in notes]))
    shift = 0
    while centre + shift > 48:
        shift -= 12
    return [replace(n, pitch=max(28, n.pitch + shift)) for n in notes]
