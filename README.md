# Mouthpiece

Hum a melody, beatbox a rhythm or sing a bassline. Mouthpiece turns it into an editable loop that
Claude can improvise over and rework, then exports it as MIDI for your DAW.

```bash
make setup
cp web/.env.example web/.env.local   # add ANTHROPIC_API_KEY
make dev
```

Open http://localhost:3000. Run `make check` before committing.

Instrument samples come from FluidR3 (CC BY 3.0) and VCSL (CC0). See
`web/public/instruments/CREDITS.md`. Rerun `scripts/fetch_instruments.py` after changing
`web/src/lib/instruments.json`.

Status: alpha. See `CLAUDE.md` for how the repo is organised and `DESIGN.md` for the design standard.
