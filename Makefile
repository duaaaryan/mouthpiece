.PHONY: setup dev check check-audio check-web e2e eval eval-edits samples

setup:
	cd audio && uv venv --python 3.11 .venv && uv pip install --python .venv/bin/python -r requirements-dev.txt
	cd web && pnpm install && pnpm exec playwright install chromium

dev:
	cd audio && MOUTHPIECE_TAKES_DIR=.takes .venv/bin/uvicorn mouthpiece_audio.service:app --port 8000 &
	cd web && pnpm dev

check: check-audio check-web e2e

check-audio:
	cd audio && .venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/python -m pytest -q

check-web:
	cd web && pnpm typecheck && pnpm test && pnpm build

e2e:
	cd web && pnpm test:e2e

eval:
	audio/.venv/bin/python evals/transcription_eval.py
	audio/.venv/bin/python evals/realworld_eval.py

eval-edits:
	cd web && pnpm eval:edits

samples:
	audio/.venv/bin/python evals/make_samples.py
