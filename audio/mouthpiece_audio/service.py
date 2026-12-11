"""FastAPI surface. One job per route; all music logic lives in the sibling modules."""

from __future__ import annotations

import io
import json
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile

from .drums import SR as DRUM_SR
from .drums import transcribe_drums
from .melody import (
    SR,
    load_basic_pitch_model,
    to_bass_register,
    to_melody_register,
    transcribe_melody,
)
from .music import parse_key

MAX_UPLOAD_BYTES = 25 * 1024 * 1024
ENGINES = ("hybrid", "basic-pitch", "pyin")


def read_audio(data: bytes, sr: int) -> np.ndarray:
    try:
        y, source_sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    except Exception as error:
        raise HTTPException(status_code=415, detail="Upload a WAV, FLAC or OGG file.") from error
    mono = y.mean(axis=1)
    return librosa.resample(mono, orig_sr=source_sr, target_sr=sr) if source_sr != sr else mono


def keep_take(route: str, data: bytes, details: dict) -> None:
    """With MOUTHPIECE_TAKES_DIR set, keeps real takes so failures can be replayed.

    This is local debugging for consenting testers, and stays off by default.
    """
    folder = os.environ.get("MOUTHPIECE_TAKES_DIR")
    if not folder:
        return
    path = Path(folder)
    path.mkdir(parents=True, exist_ok=True)
    stem = f"{time.strftime('%Y%m%d-%H%M%S')}-{route}"
    (path / f"{stem}.wav").write_bytes(data)
    (path / f"{stem}.json").write_text(json.dumps(details, indent=2))


def check_bpm(bpm: float) -> None:
    if not 40 <= bpm <= 240:
        raise HTTPException(status_code=422, detail="bpm must be between 40 and 240.")


def check_bars(bars: int | None) -> None:
    if bars is not None and bars not in (1, 2, 4, 8, 16):
        raise HTTPException(status_code=422, detail="bars must be 1, 2, 4, 8 or 16.")


@asynccontextmanager
async def lifespan(_: FastAPI):
    load_basic_pitch_model()  # about 9 s cold, so pay it before the first request
    yield


app = FastAPI(title="Mouthpiece audio service", version="0.1.0", lifespan=lifespan)


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "engines": list(ENGINES)}


@app.post("/transcribe/melody")
async def melody(
    audio: UploadFile = File(...),
    bpm: float = Form(...),
    key: str | None = Form(None),
    bars: int | None = Form(None),
    layer: str = Form("melody"),
    engine: str = Form("hybrid"),
    latency_ms: float = Form(0.0),
) -> dict:
    check_bpm(bpm)
    check_bars(bars)
    if engine not in ENGINES:
        raise HTTPException(status_code=422, detail=f"engine must be one of {ENGINES}.")
    data = await audio.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Audio is larger than 25 MB.")
    result = transcribe_melody(read_audio(data, SR), bpm, parse_key(key), bars, engine, latency_ms)
    octaves = 0
    if layer == "bass":
        notes = to_bass_register(result.notes)
    else:
        notes, octaves = to_melody_register(result.notes)
    # The register move shifts what was sung by the same amount as each note.
    moved = zip(result.sung, notes, result.notes, strict=True)
    sung = [pitch + (note.pitch - before.pitch) for pitch, note, before in moved]
    shift = notes[0].pitch - result.notes[0].pitch if notes else 0
    contour = [
        [None if p is None else round(p + shift, 2), level, attack]
        for p, level, attack in result.contour
    ]
    reply = {
        "notes": [n.to_dict() for n in notes],
        "sung": [round(s, 2) for s in sung],
        "contour": contour,
        "octaves_moved": octaves,
        "key": result.key.to_dict(),
        "detected_key": result.detected_key.to_dict(),
        "bars": result.bars,
        "engine": result.engine,
        "sung_bpm": result.sung_bpm,
        "warnings": result.warnings,
    }
    keep_take("melody", data, {"bpm": bpm, "key": key, "bars": bars, "reply": reply})
    return reply


@app.post("/transcribe/drums")
async def drums(
    audio: UploadFile = File(...),
    bpm: float = Form(...),
    bars: int | None = Form(None),
    latency_ms: float = Form(0.0),
) -> dict:
    check_bpm(bpm)
    check_bars(bars)
    data = await audio.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Audio is larger than 25 MB.")
    result = transcribe_drums(read_audio(data, DRUM_SR), bpm, bars, latency_ms)
    reply = {
        "notes": [n.to_dict() for n in result.notes],
        "bars": result.bars,
        "warnings": result.warnings,
    }
    keep_take("drums", data, {"bpm": bpm, "bars": bars, "reply": reply})
    return reply
