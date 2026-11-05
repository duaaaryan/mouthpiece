"""Downloads the sample library into web/public/instruments. Safe to rerun.

Sources are listed in web/public/instruments/CREDITS.md.
Run: audio/.venv/bin/python scripts/fetch_instruments.py
"""

from __future__ import annotations

import io
import json
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
CATALOGUE = json.loads((ROOT / "web/src/lib/instruments.json").read_text())
OUT = ROOT / "web/public/instruments"
FLUID = "https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM"
VCSL = "https://raw.githubusercontent.com/sgossner/VCSL/master"
NAMES = ["C", "Eb", "Gb", "A"]  # four anchors per octave, flats as the source spells them
KIT_RATE = 44100


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read()


def fetch_note(job: tuple[str, str, str]) -> str | None:
    source, name, target = job
    path = Path(target)
    if path.exists():
        return None
    try:
        data = fetch(f"{FLUID}/{source}-mp3/{name}.mp3")
    except Exception as error:
        return f"{source}/{name}: {error}"
    if data[:3] != b"ID3" and data[:2] not in (b"\xff\xfb", b"\xff\xf3", b"\xff\xf2"):
        return f"{source}/{name}: not an MP3"
    path.write_bytes(data)
    return None


def fit_hit(data: bytes, seconds: float) -> tuple[np.ndarray, int]:
    y, rate = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
    mono = y.mean(axis=1)
    start = max(0, int(np.argmax(np.abs(mono) > 0.02 * np.abs(mono).max())) - 16)
    mono = mono[start : start + int(seconds * rate)]
    fade = min(len(mono), int(0.05 * rate))
    mono[-fade:] *= np.linspace(1, 0, fade)
    return mono / np.abs(mono).max() * 0.9, rate


def fetch_kit() -> None:
    for name, drum in CATALOGUE["kit"].items():
        for index, relative in enumerate(drum["files"]):
            target = OUT / "kit" / f"{name.replace(' ', '-')}-{index}.mp3"
            if target.exists():
                continue
            url = f"{VCSL}/{urllib.parse.quote(relative)}"
            y, rate = fit_hit(fetch(url), drum["seconds"])
            sf.write(target, y, rate, format="MP3")


def measure(folder: Path, spec: dict) -> dict:
    """How a recording really behaves, read from its middle note."""
    low, high = spec["octaves"]
    y, rate = sf.read(folder / f"C{(low + high) // 2 + 1 if high - low > 1 else low}.mp3", always_2d=True)
    level = np.abs(y.mean(axis=1))
    window = int(0.05 * rate)
    envelope = np.convolve(level, np.ones(window) / window, "same")
    peak = float(envelope.max())
    swell = int(np.argmax(envelope > 0.6 * peak)) / rate
    end = float(envelope[-int(0.1 * rate) :].mean()) / peak
    return {"swell": round(swell if swell > 0.1 else 0.0, 3), "sustained": end > 0.15}


def main() -> None:
    jobs = []
    for instrument, spec in CATALOGUE["sampled"].items():
        folder = OUT / instrument.replace(" ", "-")
        folder.mkdir(parents=True, exist_ok=True)
        low, high = spec["octaves"]
        for octave in range(low, high + 1):
            for name in NAMES:
                jobs.append((spec["source"], f"{name}{octave}", str(folder / f"{name}{octave}.mp3")))
    with ThreadPoolExecutor(max_workers=4) as pool:
        failures = [f for f in pool.map(fetch_note, jobs) if f]
    (OUT / "kit").mkdir(parents=True, exist_ok=True)
    fetch_kit()
    if not failures:
        for instrument, spec in CATALOGUE["sampled"].items():
            spec.update(measure(OUT / instrument.replace(" ", "-"), spec))
        (ROOT / "web/src/lib/instruments.json").write_text(json.dumps(CATALOGUE, indent=2) + "\n")
    size = sum(p.stat().st_size for p in OUT.rglob("*.mp3"))
    print(f"{len(jobs)} notes, {len(failures)} failed, {size / 1e6:.1f} MB")
    for failure in failures[:10]:
        print(failure)
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
