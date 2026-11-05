"""Renders the synthetic demo takes served by the web app's Use sample buttons.

Run: audio/.venv/bin/python evals/make_samples.py
"""

from pathlib import Path

import numpy as np
import soundfile as sf
import synth

OUT = Path(__file__).resolve().parent.parent / "web" / "public" / "samples"
BPM = 100.0
KEY = {"tonic": "A", "mode": "minor"}
HUM = [(69, 0, 1), (72, 1, 0.5), (76, 1.5, 1.5), (74, 3, 0.5), (72, 3.5, 0.5),
       (71, 4, 1), (72, 5, 0.5), (69, 5.5, 1), (64, 6.5, 1.5)]
BASS = [(57, 0, 1.5), (57, 1.5, 0.5), (60, 2, 2), (55, 4, 1.5), (55, 5.5, 0.5), (52, 6, 2)]
BEAT = {"kick": [0, 1.5, 2.5, 4, 5.5, 6.5], "snare": [1, 3, 5, 7],
        "hat": [0.5, 2, 3.5, 4.5, 6, 7.5]}


def score(notes):
    return {
        "bpm": BPM,
        "bars": 2,
        "key": KEY,
        "notes": [{"pitch": p, "start": s, "duration": d} for p, s, d in notes],
    }


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    sf.write(OUT / "hum.wav", synth.render_hum(score(HUM), synth.TYPICAL, 1), synth.SR)
    sf.write(OUT / "bass.wav", synth.render_hum(score(BASS), synth.TYPICAL, 2), synth.SR)
    hits = [{"drum": d, "start": float(s)} for d, starts in BEAT.items() for s in starts]
    drums = {"bpm": BPM, "bars": 2, "hits": sorted(hits, key=lambda h: h["start"])}
    y = synth.render_beatbox(drums, 20, 0.01, 3)
    sf.write(OUT / "beatbox.wav", y.astype(np.float32), synth.SR)
    print("wrote", sorted(p.name for p in OUT.glob("*.wav")))
