import type { LayerKind, Style } from "./loop";

// Sound palettes only. What gets played in a style is Claude's call.
export const STYLE_INSTRUMENTS: Record<Exclude<Style, "none">, Partial<Record<LayerKind, string>>> = {
  lofi: { melody: "rhodes", improv: "vibes", chords: "rhodes", bass: "upright", drums: "acoustic kit" },
  house: { melody: "pluck", improv: "saw lead", chords: "organ", bass: "saw", drums: "electronic kit" },
  pop: { melody: "piano", improv: "nylon guitar", chords: "strings", bass: "round", drums: "acoustic kit" },
  hiphop: { melody: "rhodes", improv: "sax", chords: "piano", bass: "sub", drums: "electronic kit" },
};
