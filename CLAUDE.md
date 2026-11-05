# Mouthpiece

Hum, sing or beatbox a loop, shape it with Claude, export MIDI. Three parts share one format:

- `web/`: Next.js app, loop editor, playback, MIDI export, Claude edits. See `web/CLAUDE.md`.
- `audio/`: FastAPI service, voice to notes. See `audio/CLAUDE.md`.
- `evals/`: known-answer audio and prompt evals. See `evals/CLAUDE.md`.
- `shared/loop.schema.json`: the loop format. Changing it needs a human review.

Run `make setup` once, then `make check` before every commit. It runs lint, tests and the
browser suite. `make eval` scores transcription, and `make eval-edits` spends API credits.

UI work follows `DESIGN.md`. Its rules are enforced by tests, so do not weaken a test to pass.

Keep pull requests to one concern. A person reviews anything touching core audio or `shared/`.
