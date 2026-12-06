# Evals

From the repo root:
- `audio/.venv/bin/python evals/transcription_eval.py`: held-out melody and drum scores
- `audio/.venv/bin/python evals/realworld_eval.py`: scores under real-room conditions
- `audio/.venv/bin/python evals/fetch_humtrans.py`, then `evals/humtrans_eval.py`: real people
  humming, scored against the score they hummed along to (HumTrans, CC BY-NC 4.0, kept in
  git-ignored `evals/data/`)
- `audio/.venv/bin/python evals/takes_report.py --plots`: replays takes saved in `audio/.takes`
- `make eval-edits`: `prompts.json` through real Claude, which spends API credits

Everything synthetic here ranks changes. It does not measure accuracy on human voices, and reports
must say so. Do not edit `prompts.json` expectations to make a run pass.

HumTrans is the human check. Tune on `--half tune` and report `--half check`, which shares no
songs with it. Lead with the lagged F1: singers following playback come in about a sixteenth
late, so the strict score mostly measures reaction time. Some singers drift a semitone or beats
off the score, so a clip near zero can be the singer and not the transcriber: plot it first.
Saved takes have no known answer, so `takes_report.py` cannot judge rhythm.
