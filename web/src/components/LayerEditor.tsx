"use client";

import type { MouseEvent, RefObject } from "react";
import {
  HAT,
  INSTRUMENTS,
  KICK,
  pitchName,
  scaleClasses,
  SNARE,
  STEPS_PER_BAR,
  type Key,
  type Layer,
  type Note,
} from "@/lib/loop";

const LABELS = { melody: "Melody", chords: "Chords", bass: "Bass", drums: "Drums" };
const ROW_HEIGHT = 13;
const DRUM_ROWS: [number, string][] = [[HAT, "Hat"], [SNARE, "Snare"], [KICK, "Kick"]];

interface Props {
  layer: Layer;
  bars: number;
  musicalKey: Key;
  playhead: RefObject<HTMLDivElement[]>;
  onNotes: (notes: Note[]) => void;
  onInstrument: (instrument: string) => void;
  onMute: () => void;
  onRemove: () => void;
}

function range(notes: Note[]): number[] {
  if (notes.length === 0) return Array.from({ length: 13 }, (_, i) => 72 - i);
  const pitches = notes.map((n) => n.pitch);
  const low = Math.min(...pitches) - 2;
  const high = Math.max(...pitches) + 2;
  const padded = Math.max(0, 12 - (high - low));
  const top = high + Math.ceil(padded / 2);
  const bottom = low - Math.floor(padded / 2);
  return Array.from({ length: top - bottom + 1 }, (_, i) => top - i);
}

function PianoRoll({ layer, bars, musicalKey, playhead, onNotes }: Props) {
  const steps = bars * STEPS_PER_BAR;
  const rows = range(layer.notes);
  const classes = scaleClasses(musicalKey);

  const addNote = (event: MouseEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const step = Math.floor(((event.clientX - box.left) / box.width) * steps);
    const row = Math.floor((event.clientY - box.top) / ROW_HEIGHT);
    if (rows[row] === undefined) return;
    const note = { pitch: rows[row], start: step * 0.25, duration: 0.5, velocity: 0.8 };
    onNotes([...layer.notes, note].sort((a, b) => a.start - b.start));
  };

  return (
    <div className="roll">
      <div className="roll-keys" aria-hidden="true">
        {rows.map((pitch) => (
          <div key={pitch} className={pitch % 12 === 0 ? "roll-key root" : "roll-key"} style={{ height: ROW_HEIGHT }}>
            {pitch % 12 === 0 ? pitchName(pitch) : ""}
          </div>
        ))}
      </div>
      <div
        className="roll-grid"
        style={{ height: rows.length * ROW_HEIGHT, "--steps": steps, "--bars": bars } as React.CSSProperties}
        onClick={addNote}
        data-testid={`grid-${layer.kind}`}
      >
        {rows.map((pitch, index) =>
          classes.has(pitch % 12) ? (
            <div key={pitch} className="roll-row" style={{ top: index * ROW_HEIGHT, height: ROW_HEIGHT }} />
          ) : null,
        )}
        {layer.notes.map((note, index) => (
          <button
            key={`${note.pitch}-${note.start}-${index}`}
            className="note"
            data-testid="note"
            title={`${pitchName(note.pitch)}: click to remove`}
            aria-label={`Remove ${pitchName(note.pitch)} at beat ${note.start + 1}`}
            style={{
              top: rows.indexOf(note.pitch) * ROW_HEIGHT + 1,
              height: ROW_HEIGHT - 2,
              left: `${(note.start / (steps * 0.25)) * 100}%`,
              width: `${(note.duration / (steps * 0.25)) * 100}%`,
              opacity: 0.5 + note.velocity * 0.5,
            }}
            onClick={(event) => {
              event.stopPropagation();
              onNotes(layer.notes.filter((_, i) => i !== index));
            }}
          />
        ))}
        <div className="playhead" ref={(node) => { if (node) playhead.current?.push(node); }} />
      </div>
    </div>
  );
}

function DrumGrid({ layer, bars, playhead, onNotes }: Props) {
  const steps = bars * STEPS_PER_BAR;
  const toggle = (pitch: number, step: number) => {
    const start = step * 0.25;
    const hit = layer.notes.find((n) => n.pitch === pitch && n.start === start);
    onNotes(
      hit
        ? layer.notes.filter((n) => n !== hit)
        : [...layer.notes, { pitch, start, duration: 0.25, velocity: 0.85 }],
    );
  };
  return (
    <div className="drums">
      {DRUM_ROWS.map(([pitch, name]) => (
        <div className="drum-row" key={pitch}>
          <span className="drum-name">{name}</span>
          <div className="drum-cells" style={{ "--steps": steps } as React.CSSProperties}>
            {Array.from({ length: steps }, (_, step) => {
              const on = layer.notes.some((n) => n.pitch === pitch && n.start === step * 0.25);
              return (
                <button
                  key={step}
                  className={`cell${on ? " on" : ""}${step % 4 === 0 ? " beat" : ""}`}
                  data-testid={on ? "hit" : undefined}
                  aria-label={`${name}, step ${step + 1}, ${on ? "on" : "off"}`}
                  aria-pressed={on}
                  onClick={() => toggle(pitch, step)}
                />
              );
            })}
          </div>
        </div>
      ))}
      <div className="drum-playhead">
        <div className="playhead" ref={(node) => { if (node) playhead.current?.push(node); }} />
      </div>
    </div>
  );
}

export function LayerEditor(props: Props) {
  const { layer, onInstrument, onMute, onRemove } = props;
  return (
    <section className={`layer layer-${layer.kind}${layer.muted ? " muted" : ""}`} data-testid={`layer-${layer.kind}`}>
      <header className="layer-head">
        <h3>{LABELS[layer.kind]}</h3>
        <span className="count">{layer.notes.length} {layer.kind === "drums" ? "hits" : "notes"}</span>
        <span className="spacer" />
        {INSTRUMENTS[layer.kind].length > 1 && (
          <select aria-label={`${LABELS[layer.kind]} instrument`} value={layer.instrument} onChange={(e) => onInstrument(e.target.value)}>
            {INSTRUMENTS[layer.kind].map((name) => <option key={name}>{name}</option>)}
          </select>
        )}
        <button className="ghost" aria-pressed={layer.muted} onClick={onMute}>{layer.muted ? "Unmute" : "Mute"}</button>
        <button className="ghost" onClick={onRemove}>Remove</button>
      </header>
      {layer.kind === "drums" ? <DrumGrid {...props} /> : <PianoRoll {...props} />}
    </section>
  );
}
