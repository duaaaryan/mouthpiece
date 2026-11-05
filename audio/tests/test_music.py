from mouthpiece_audio.music import (
    Key,
    Note,
    detect_key,
    infer_bars,
    parse_key,
    snap_float_pitch,
    snap_pitch,
    snap_to_grid,
)


def notes(*pitches):
    return [Note(p, i, 1.0, 0.8) for i, p in enumerate(pitches)]


def test_parse_key():
    assert parse_key("A minor") == Key("A", "minor")
    assert parse_key("auto") is None
    assert parse_key("H major") is None
    assert parse_key(None) is None


def test_detect_key_finds_the_scale_of_a_c_major_line():
    key = detect_key(notes(60, 62, 64, 65, 67, 69, 71, 72, 60))
    assert key.pitch_classes() == Key("C", "major").pitch_classes()


def test_detect_key_with_no_notes_is_c_major():
    assert detect_key([]) == Key("C", "major")


def test_snap_pitch_keeps_scale_tones_and_moves_others():
    c_major = Key("C", "major")
    assert snap_pitch(64, c_major) == 64
    assert snap_pitch(61, c_major) == 60


def test_snap_float_pitch_uses_the_fraction():
    c_major = Key("C", "major")
    assert snap_float_pitch(61.4, c_major) == 62
    assert snap_float_pitch(60.6, c_major) == 60


def test_snap_to_grid():
    assert snap_to_grid(0.13) == 0.25
    assert snap_to_grid(1.1) == 1.0


def test_infer_bars_picks_the_smallest_fit():
    assert infer_bars(3.5) == 1
    assert infer_bars(7.0) == 2
    assert infer_bars(30.0) == 8
    assert infer_bars(100.0) == 16
