import io

import numpy as np
import pytest
import soundfile as sf
import synth
from fastapi.testclient import TestClient

from mouthpiece_audio.service import app


@pytest.fixture(scope="module")
def client():
    with TestClient(app) as test_client:
        yield test_client


def wav(y, sr=synth.SR):
    buffer = io.BytesIO()
    sf.write(buffer, y, sr, format="WAV")
    buffer.seek(0)
    return {"audio": ("take.wav", buffer, "audio/wav")}


def hum():
    truth = synth.make_score(np.random.default_rng(31), 100.0)
    return truth, synth.render_hum(truth, synth.CLEAN, 31)


def test_health(client):
    assert client.get("/health").json()["status"] == "ok"


def test_melody_route_returns_the_shared_shape(client):
    truth, y = hum()
    body = client.post(
        "/transcribe/melody",
        files=wav(y),
        data={"bpm": 100, "key": f"{truth['key']['tonic']} {truth['key']['mode']}", "bars": 2},
    ).json()
    assert body["key"] == truth["key"]
    assert body["bars"] == 2
    assert set(body["notes"][0]) == {"pitch", "start", "duration", "velocity"}


def test_browser_sample_rate_is_resampled(client):
    _, y = hum()
    resampled = np.interp(np.arange(0, len(y), 22050 / 48000), np.arange(len(y)), y)
    response = client.post(
        "/transcribe/melody", files=wav(resampled.astype(np.float32), 48000), data={"bpm": 100}
    )
    assert response.status_code == 200
    assert response.json()["notes"]


def test_bass_layer_lands_in_bass_register(client):
    _, y = hum()
    body = client.post(
        "/transcribe/melody", files=wav(y), data={"bpm": 100, "layer": "bass"}
    ).json()
    assert max(n["pitch"] for n in body["notes"]) < 60


def test_drums_route(client):
    truth = synth.make_drum_score(np.random.default_rng(32), 100.0)
    body = client.post(
        "/transcribe/drums",
        files=wav(synth.render_beatbox(truth, 0, 0, 32)),
        data={"bpm": 100, "bars": 2},
    ).json()
    assert {n["pitch"] for n in body["notes"]} == {36, 38, 42}


@pytest.mark.parametrize(
    "data,status",
    [({"bpm": 500}, 422), ({"bpm": 100, "bars": 3}, 422), ({"bpm": 100, "engine": "magic"}, 422)],
)
def test_bad_parameters_are_rejected(client, data, status):
    _, y = hum()
    assert client.post("/transcribe/melody", files=wav(y), data=data).status_code == status


def test_non_audio_upload_is_rejected(client):
    files = {"audio": ("x.txt", io.BytesIO(b"not audio"), "text/plain")}
    assert client.post("/transcribe/drums", files=files, data={"bpm": 100}).status_code == 415


def test_takes_are_kept_only_when_asked(client, tmp_path, monkeypatch):
    _, y = hum()
    client.post("/transcribe/melody", files=wav(y), data={"bpm": 100})
    assert list(tmp_path.iterdir()) == []
    monkeypatch.setenv("MOUTHPIECE_TAKES_DIR", str(tmp_path))
    client.post("/transcribe/melody", files=wav(y), data={"bpm": 100})
    assert sorted(p.suffix for p in tmp_path.iterdir()) == [".json", ".wav"]


def test_melody_reply_carries_the_sung_pitch_of_each_note(client):
    import io as _io

    import numpy as np
    import soundfile as sf
    import synth

    score = synth.make_score(np.random.default_rng(21), 100.0)
    buffer = _io.BytesIO()
    sf.write(buffer, synth.render_hum(score, synth.TYPICAL, 21), synth.SR, format="WAV")
    reply = client.post(
        "/transcribe/melody",
        files={"audio": ("take.wav", buffer.getvalue(), "audio/wav")},
        data={"bpm": "100", "bars": "2"},
    ).json()
    assert len(reply["sung"]) == len(reply["notes"])
    for note, sung in zip(reply["notes"], reply["sung"], strict=True):
        assert abs(note["pitch"] - sung) < 1.5  # snapped near what was sung, same register
