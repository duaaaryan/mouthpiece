# Audio service

Commands, from this folder:
- Tests: `.venv/bin/python -m pytest -q`
- Lint: `.venv/bin/ruff check . && .venv/bin/ruff format --check .`
- Run: `.venv/bin/uvicorn mouthpiece_audio.service:app --port 8000`

`music.py` is pure theory, `melody.py` and `drums.py` do transcription, and `service.py` is HTTP
only. Python is 3.11, and `setuptools<81` is required by basic-pitch.

Do not tune thresholds against seeds 5000 and up. Those are held out; tune on 1000 and 7000.
Do not treat a synthetic score as proof of accuracy on people. Set `MOUTHPIECE_TAKES_DIR` to keep
real takes, and replay those.
