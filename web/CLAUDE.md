# Web app

Commands, from this folder:
- Types and unit tests: `pnpm typecheck && pnpm test`
- Browser tests: `pnpm test:e2e`, which needs a current `pnpm build`
- Claude eval: `pnpm eval:edits`, which spends API credits

`lib/ops.ts` is the safety boundary. Claude only reaches a loop through `applyPlan`, which is all
or nothing. Keep musical judgement in Claude's prompt in `lib/plan-claude.ts`, not in code here:
no keyword rules, canned patterns or chord pickers.

Do not edit `@tonejs/midi` workarounds in `lib/midi.ts` without checking exports with pretty_midi.
`lib/instruments.json` is the single list of sounds. The player, MIDI export and Claude's prompt all
read it, and `scripts/fetch_instruments.py` fills in each sound's measured `swell` and `sustained`.

UI work follows `../DESIGN.md`, and `tests/design.test.ts` enforces it.
