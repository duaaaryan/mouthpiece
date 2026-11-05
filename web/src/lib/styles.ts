import type { LayerKind, Style } from "./loop";

// Sound palettes only. What gets played in a style is Claude's call.
export const STYLE_INSTRUMENTS: Record<Exclude<Style, "none">, Partial<Record<LayerKind, string>>> = {
  lofi: { melody: "rhodes", improv: "rhodes", chords: "rhodes", bass: "round" },
  house: { melody: "pluck", improv: "pluck", chords: "organ", bass: "saw" },
  pop: { melody: "bell", improv: "pluck", chords: "warm pad", bass: "round" },
  hiphop: { melody: "soft lead", improv: "bell", chords: "rhodes", bass: "sub" },
};
