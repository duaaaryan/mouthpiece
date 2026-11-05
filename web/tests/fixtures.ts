import { emptyLoop, withLayer, type Loop } from "@/lib/loop";

export function melodyLoop(mode: "major" | "minor" = "minor"): Loop {
  const pitches = mode === "minor" ? [69, 72, 76, 74, 72, 71, 69, 64] : [60, 64, 67, 69, 67, 65, 64, 60];
  const notes = pitches.map((pitch, index) => ({ pitch, start: index, duration: 1, velocity: 0.8 }));
  const key = mode === "minor" ? ({ tonic: "A", mode } as const) : ({ tonic: "C", mode } as const);
  return withLayer({ ...emptyLoop(), bars: 2, key }, "melody", notes);
}
