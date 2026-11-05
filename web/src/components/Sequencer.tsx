import type { CSSProperties } from "react";

const STEPS = 16;

/** The loading state: one bar of steps chasing at the loop's own tempo. */
export function Sequencer({ bpm }: { bpm: number }) {
  const bar = (60 / bpm) * 4;
  return (
    <span className="sequencer" aria-hidden="true" style={{ "--bar": `${bar}s` } as CSSProperties}>
      {Array.from({ length: STEPS }, (_, step) => (
        <i key={step} style={{ animationDelay: `${(step / STEPS - 1) * bar}s` }} />
      ))}
    </span>
  );
}
