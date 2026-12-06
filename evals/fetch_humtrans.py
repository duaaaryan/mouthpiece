"""Fetches a test subset of HumTrans: real people humming, with the score MIDI as answer.

HumTrans (Liu et al. 2023, arXiv:2309.09623), CC BY-NC 4.0, non-commercial use only.
https://huggingface.co/datasets/dadinghh2/HumTrans
The audio archive is 14.7 GB, so single clips are read out of it with HTTP range requests.
Nothing here is committed: evals/data/ is git-ignored.

Run: audio/.venv/bin/python evals/fetch_humtrans.py [--clips 150]
"""

from __future__ import annotations

import argparse
import json
import urllib.request
import zipfile
from collections import defaultdict
from itertools import zip_longest
from pathlib import Path

BASE = "https://huggingface.co/datasets/dadinghh2/HumTrans/resolve/main/"
HERE = Path(__file__).resolve().parent
OUT = HERE / "data" / "humtrans"


class RangeFile:
    """A read-only, seekable view of a remote file, fetched in ranges on demand."""

    def __init__(self, url: str):
        request = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(request) as response:  # follows the CDN redirect
            self.url = response.url
            self.size = int(response.headers["Content-Length"])
        self.position = 0

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.position

    def seek(self, offset: int, whence: int = 0) -> int:
        base = {0: 0, 1: self.position, 2: self.size}[whence]
        self.position = base + offset
        return self.position

    def read(self, size: int = -1) -> bytes:
        if size < 0:
            size = self.size - self.position
        if size == 0 or self.position >= self.size:
            return b""
        last = min(self.size, self.position + size) - 1
        request = urllib.request.Request(
            self.url, headers={"Range": f"bytes={self.position}-{last}"}
        )
        with urllib.request.urlopen(request) as response:
            data = response.read()
        self.position += len(data)
        return data


def fetch(name: str) -> Path:
    path = OUT / name
    if not path.exists():
        urllib.request.urlretrieve(BASE + name, path)
    return path


def pick(keys: list[str], clips: int) -> list[str]:
    """Round-robin over songs, then singers, so no song or voice dominates the score."""
    by_song: dict[str, dict[str, list[str]]] = defaultdict(lambda: defaultdict(list))
    for key in sorted(keys):
        singer, song = key.split("_")[:2]
        by_song[song][singer].append(key)
    queues = {
        song: [k for takes in zip_longest(*singers.values()) for k in takes if k]
        for song, singers in by_song.items()
    }
    chosen: list[str] = []
    while len(chosen) < clips and any(queues.values()):
        for song in sorted(queues):
            if queues[song] and len(chosen) < clips:
                chosen.append(queues[song].pop(0))
    return chosen


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--clips", type=int, default=150)
    args = parser.parse_args()
    (OUT / "wav").mkdir(parents=True, exist_ok=True)
    split = json.loads(fetch("train_valid_test_keys.json").read_text())
    with zipfile.ZipFile(fetch("all_midi.zip")) as archive:
        archive.extractall(OUT / "midi")
    wavs = zipfile.ZipFile(RangeFile(BASE + "all_wav.zip"))
    members = {Path(m).stem: m for m in wavs.namelist() if m.endswith(".wav")}
    test = [k for k in split["TEST"] if k in members]
    print(f"{len(test)} test clips in the archive")
    chosen = pick(test, args.clips)
    for stale in (OUT / "wav").glob("*.wav"):
        if stale.stem not in chosen:
            stale.unlink()
    for number, key in enumerate(chosen, 1):
        target = OUT / "wav" / f"{key}.wav"
        if not target.exists():
            target.write_bytes(wavs.read(members[key]))
        print(f"{number:4} {key}")
