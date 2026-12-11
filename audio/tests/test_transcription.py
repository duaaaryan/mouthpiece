"""Known-answer checks: small floors, so CI catches a broken pipeline, not a 1% drift.
The real accuracy numbers come from evals/transcription_eval.py."""

import numpy as np
import pytest
import synth
from transcription_eval import DRUMS, match

from mouthpiece_audio.drums import HAT, KICK, SNARE, classify_hit, transcribe_drums
from mouthpiece_audio.melody import (
    _monophonic,
    fit_singer_tempo,
    to_bass_register,
    to_melody_register,
    transcribe_melody,
)
from mouthpiece_audio.music import Key, Note


def score(seed, bpm=100.0):
    return synth.make_score(np.random.default_rng(seed), bpm)


@pytest.mark.parametrize("seed", [11, 12, 13])
def test_clean_hum_is_transcribed_exactly(seed):
    truth = score(seed)
    y = synth.render_hum(truth, synth.CLEAN, seed)
    result = transcribe_melody(y, 100.0, Key(**truth["key"]), 2)
    hits, total, found = match(
        [(n["pitch"], n["start"]) for n in truth["notes"]],
        [(n.pitch, n.start) for n in result.notes],
    )
    assert hits / total >= 0.9
    assert hits / found >= 0.9


def test_notes_are_on_grid_in_key_and_inside_the_loop():
    truth = score(14)
    key = Key(**truth["key"])
    result = transcribe_melody(synth.render_hum(truth, synth.TYPICAL, 14), 100.0, key, 2)
    assert result.notes
    for note in result.notes:
        assert note.pitch % 12 in key.pitch_classes()
        assert (note.start / 0.25).is_integer()
        assert note.start + note.duration <= 8


def test_notes_never_overlap():
    truth = score(15)
    notes = transcribe_melody(synth.render_hum(truth, synth.TYPICAL, 15), 100.0, None, 2).notes
    for first, second in zip(notes, notes[1:], strict=False):
        assert first.start + first.duration <= second.start


def test_silence_warns_instead_of_inventing_notes():
    result = transcribe_melody(np.zeros(22050), 100.0)
    assert result.notes == []
    assert result.warnings


def test_unknown_engine_is_rejected():
    with pytest.raises(ValueError):
        transcribe_melody(synth.render_hum(score(16), synth.CLEAN, 16), 100.0, engine="magic")


def test_monophonic_drops_harmonic_ghosts():
    events = [(0.0, 2.0, 69, 0.9), (0.1, 0.5, 81, 0.3)]
    assert [e[2] for e in _monophonic(events)] == [69]


def test_bass_register_moves_whole_octaves():
    notes = [Note(64, 0, 1, 0.8), Note(67, 1, 1, 0.8)]
    low = to_bass_register(notes)
    assert low[0].pitch == 40
    assert low[1].pitch - low[0].pitch == 3


@pytest.mark.parametrize(
    "make,expected", [(synth._kick, KICK), (synth._snare, SNARE), (synth._hat, HAT)]
)
def test_classifier_on_isolated_hits(make, expected):
    rng = np.random.default_rng(3)
    assert classify_hit(make(rng)[:1800]) == expected


def test_beatbox_known_answer():
    rng = np.random.default_rng(21)
    truth = synth.make_drum_score(rng, 100.0)
    result = transcribe_drums(synth.render_beatbox(truth, 15, 0.005, 21), 100.0, 2)
    hits, total, found = match(
        [(DRUMS[h["drum"]], h["start"]) for h in truth["hits"]],
        [(n.pitch, n.start) for n in result.notes],
    )
    assert hits / total >= 0.85
    assert hits / found >= 0.85


def test_beatbox_silence_warns():
    result = transcribe_drums(np.zeros(22050), 100.0)
    assert result.notes == []
    assert result.warnings


def test_singer_on_the_click_keeps_the_requested_tempo():
    onsets = np.array([0.0, 0.6, 1.2, 1.5, 2.1, 2.4, 3.0, 3.6])
    assert fit_singer_tempo(onsets, 100.0) == (100.0, 0.0)


def test_singer_faster_than_the_click_is_fitted():
    onsets = np.array([0.0, 0.6, 1.2, 1.5, 2.1, 2.4, 3.0, 3.6, 4.2, 4.8]) / 1.1
    fitted, _ = fit_singer_tempo(onsets, 100.0)
    assert fitted == pytest.approx(110.0, abs=1.0)


def test_too_few_onsets_are_left_alone():
    assert fit_singer_tempo(np.array([0.1, 0.7]), 100.0) == (100.0, 0.0)


def test_a_low_hum_moves_up_to_lead_register_keeping_its_shape():
    notes = [Note(44, 0, 1, 0.8), Note(49, 1, 1, 0.8), Note(51, 2, 1, 0.8)]
    moved, octaves = to_melody_register(notes)
    assert octaves == 2
    assert [n.pitch for n in moved] == [68, 73, 75]


def test_a_whistle_moves_down_to_lead_register():
    moved, octaves = to_melody_register([Note(90, 0, 1, 0.8), Note(88, 1, 1, 0.8)])
    assert octaves == -2
    assert moved[0].pitch == 66


def test_a_line_already_in_register_stays_put():
    notes = [Note(69, 0, 1, 0.8)]
    assert to_melody_register(notes) == (notes, 0)


def test_whistle_range_is_heard():
    truth = {
        "bpm": 100.0,
        "bars": 1,
        "key": {"tonic": "A", "mode": "major"},
        "notes": [
            {"pitch": p, "start": float(i), "duration": 1.0} for i, p in enumerate([85, 88, 90, 93])
        ],
    }
    y = synth.render_whistle(truth, seed=1)
    result = transcribe_melody(y, 100.0, Key("A", "major"), 1)
    assert [n.pitch for n in result.notes] == [85, 88, 90, 93]


def test_silence_before_the_voice_makes_no_notes():
    truth = score(17)
    y = synth.render_hum(truth, synth.TYPICAL, 17)
    rng = np.random.default_rng(1)
    lead = rng.normal(0, 0.004, 22050 * 2).astype(np.float32)
    result = transcribe_melody(np.concatenate([lead, y]), 100.0, None, 4)
    assert min(n.start for n in result.notes) >= 3.0


def test_a_held_note_splits_where_the_voice_settles_elsewhere():
    from mouthpiece_audio.melody import RawNote, _split_where_voice_moves

    held = RawNote(pitch=49.0, start=0.0, duration=2.0, velocity=0.8)
    steps = np.array([49.0, 49.1, 48.9, 49.0, 51.0, 51.1, 50.9, 49.0])  # rises to 51 and back
    pieces = _split_where_voice_moves(held, steps)
    assert [round(p.pitch) for p in pieces] == [49, 51, 49]
    assert sum(p.duration for p in pieces) == pytest.approx(2.0)


def test_a_glide_and_vibrato_stay_one_note():
    from mouthpiece_audio.melody import RawNote, _split_where_voice_moves

    held = RawNote(pitch=49.0, start=0.0, duration=2.0, velocity=0.8)
    glide = np.array([49.0, 49.6, 50.2, 50.8, 51.4, 52.0, 52.6, 53.2])
    vibrato = np.array([49.0, 49.8, 48.2, 49.8, 48.2, 49.8, 48.2, 49.0])
    assert len(_split_where_voice_moves(held, glide)) == 1
    assert len(_split_where_voice_moves(held, vibrato)) == 1


def test_an_octave_jump_inside_a_note_is_not_a_new_note():
    from mouthpiece_audio.melody import RawNote, _split_where_voice_moves

    held = RawNote(pitch=49.0, start=0.0, duration=1.0, velocity=0.8)
    assert len(_split_where_voice_moves(held, np.array([49.0, 61.0, 61.0, 49.0]))) == 1


def test_a_steady_one_step_note_fills_a_gap_but_a_glide_step_does_not():
    from mouthpiece_audio.melody import GRID, RawNote, _fill_gaps

    quick = RawNote(pitch=84.0, start=1.0, duration=GRID, velocity=0.8)
    assert len(_fill_gaps([], [quick], lambda start, duration: True)) == 1
    assert len(_fill_gaps([], [quick], lambda start, duration: False)) == 0


def test_a_wobbling_held_note_is_one_note_not_a_stutter():
    from mouthpiece_audio.melody import RawNote, _bridge_held_gaps

    pieces = [
        RawNote(54.0, 0.5, 0.5, 0.8),
        RawNote(53.9, 1.25, 0.5, 0.8),
        RawNote(53.6, 2.0, 0.5, 0.8),
    ]
    voice = np.full(12, 53.9)
    joined = _bridge_held_gaps(pieces, np.zeros(13, dtype=bool), voice)
    assert len(joined) == 1
    assert (joined[0].start, joined[0].duration) == (0.5, 2.0)


def test_a_resung_note_or_a_silent_gap_stays_apart():
    from mouthpiece_audio.melody import RawNote, _bridge_held_gaps

    pieces = [RawNote(54.0, 0.5, 0.5, 0.8), RawNote(54.0, 1.25, 0.5, 0.8)]
    voice = np.full(12, 54.0)
    resung = np.zeros(13, dtype=bool)
    resung[5] = True  # the level dipped and came back at the second note
    assert len(_bridge_held_gaps(pieces, resung, voice)) == 2
    silent = voice.copy()
    silent[4] = np.nan  # nobody sang in the gap
    assert len(_bridge_held_gaps(pieces, np.zeros(13, dtype=bool), silent)) == 2
