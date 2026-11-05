# Evals

From the repo root:
- `audio/.venv/bin/python evals/transcription_eval.py`: held-out melody and drum scores
- `audio/.venv/bin/python evals/realworld_eval.py`: scores under real-room conditions
- `make eval-edits`: `prompts.json` through real Claude, which spends API credits

Everything synthetic here ranks changes. It does not measure accuracy on human voices, and reports
must say so. Do not edit `prompts.json` expectations to make a run pass.
