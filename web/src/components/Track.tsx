"use client";

import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { nameChord } from "@/lib/chords";
import {
  BEATS_PER_BAR,
  HAT,
  INSTRUMENTS,
  KICK,
  pitchName,
  scaleClasses,
  SNARE,
  STEPS_PER_BAR,
  type Key,
  type Layer,
  type LayerKind,
  type Note,
} from "@/lib/loop";

const NAMES: Record<LayerKind, string> = { melody: "Melody", improv: "Improv", chords: "Chords", bass: "Bass", drums: "Drums" };
const DRUM_ROWS: [number, string][] = [[HAT, "Hat"], [SNARE, "Snare"], [KICK, "Kick"]];

function pitchRows(notes: Note[]): number[] {
  if (notes.length === 0) return Array.from({ length: 13 }, (_, i) => 72 - i);
  const pitches = notes.map((n) => n.pitch);
  const low = Math.min(...pitches) - 1;
  const high = Math.max(...pitches) + 1;
  const missing = Math.max(0, 11 - (high - low));
  const top = high + Math.ceil(missing / 2);
  const bottom = low - Math.floor(missing / 2);
  return Array.from({ length: top - bottom + 1 }, (_, i) => top - i);
}

interface PianoProps {
  layer: Layer;
  rows: number[];
  bars: number;
  musicalKey: Key;
  onNotes: (notes: Note[]) => void;
}

function PianoLane({ layer, rows, bars, musicalKey, onNotes }: PianoProps) {
  const steps = bars * STEPS_PER_BAR;
  const beats = bars * BEATS_PER_BAR;
  const classes = scaleClasses(musicalKey);
  const rowShare = 100 / rows.length;

  const isChords = layer.kind === "chords";

  const addNote = (event: MouseEvent<HTMLDivElement>) => {
    if (isChords) return;
    const box = event.currentTarget.getBoundingClientRect();
    const step = Math.floor(((event.clientX - box.left) / box.width) * steps);
    const pitch = rows[Math.floor(((event.clientY - box.top) / box.height) * rows.length)];
    if (pitch === undefined) return;
    const note = { pitch, start: step * 0.25, duration: 0.5, velocity: 0.8 };
    onNotes([...layer.notes, note].sort((a, b) => a.start - b.start));
  };

  return (
    <div className="piano" onClick={addNote} data-testid={`grid-${layer.kind}`}>
      {rows.map((pitch, index) =>
        classes.has(pitch % 12) ? (
          <div key={pitch} className="in-key" style={{ top: `${index * rowShare}%`, height: `${rowShare}%` }} />
        ) : null,
      )}
      {layer.notes.map((note, index) => {
        const style = {
          top: `${rows.indexOf(note.pitch) * rowShare}%`,
          height: `${rowShare}%`,
          left: `${(note.start / beats) * 100}%`,
          width: `${(note.duration / beats) * 100}%`,
          opacity: 0.55 + note.velocity * 0.45,
        };
        return isChords ? (
          <div key={`${note.pitch}-${note.start}-${index}`} className="note" data-testid="note" style={style} />
        ) : (
          <button
            key={`${note.pitch}-${note.start}-${index}`}
            className="note"
            data-testid="note"
            title={`${pitchName(note.pitch)}, click to remove`}
            aria-label={`Remove ${pitchName(note.pitch)} at beat ${note.start + 1}`}
            style={style}
            onClick={(event) => {
              event.stopPropagation();
              onNotes(layer.notes.filter((_, i) => i !== index));
            }}
          />
        );
      })}
      {isChords &&
        Array.from({ length: bars }, (_, bar) => {
          const from = bar * BEATS_PER_BAR;
          const inBar = layer.notes.filter((n) => n.start >= from && n.start < from + BEATS_PER_BAR);
          if (inBar.length === 0) return null;
          const name = nameChord(musicalKey, inBar.map((n) => n.pitch));
          const left = `${(bar / bars) * 100}%`;
          return (
            <span key={bar}>
              {name && <span className="chord-name" style={{ left }}>{name}</span>}
              <button
                className="chord-bar"
                style={{ left, width: `${100 / bars}%` }}
                title="Click to remove this chord"
                aria-label={`Remove ${name ?? "chord"} in bar ${bar + 1}`}
                onClick={() => onNotes(layer.notes.filter((n) => !inBar.includes(n)))}
              />
            </span>
          );
        })}
    </div>
  );
}

function DrumLane({ layer, bars, onNotes }: Pick<PianoProps, "layer" | "bars" | "onNotes">) {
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
    <div className="drum-grid">
      {DRUM_ROWS.map(([pitch, name]) =>
        Array.from({ length: steps }, (_, step) => {
          const on = layer.notes.some((n) => n.pitch === pitch && n.start === step * 0.25);
          return (
            <button
              key={`${pitch}-${step}`}
              className="step"
              data-testid={on ? "hit" : undefined}
              data-on={on}
              data-beat={step % 4 === 0}
              aria-label={`${name}, step ${step + 1}, ${on ? "on" : "off"}`}
              aria-pressed={on}
              onClick={() => toggle(pitch, step)}
            />
          );
        }),
      )}
    </div>
  );
}

interface TrackProps {
  kind: LayerKind;
  layer?: Layer;
  bars: number;
  musicalKey: Key;
  empty: ReactNode;
  overlay: ReactNode;
  disabled: boolean;
  onRecord?: () => void;
  onNotes: (notes: Note[]) => void;
  onInstrument: (instrument: string) => void;
  onMute: () => void;
  onClear: () => void;
}

export function Track(props: TrackProps) {
  const { kind, layer, bars, musicalKey, empty, overlay, disabled, onRecord, onNotes, onInstrument, onMute, onClear } = props;
  const notes = layer?.notes ?? [];
  const rows = pitchRows(notes);
  const unit = kind === "drums" ? "hits" : "notes";

  return (
    <>
      <div className={`head head-${kind}`}>
        <div className="head-main">
          <div className="head-title">
            <h2>{NAMES[kind]}</h2>
            {layer && <span className="count">{notes.length} {unit}</span>}
          </div>
          <div className="head-controls">
            {onRecord && (
              <button
                className="rec"
                aria-label={layer ? `Record ${NAMES[kind]} again` : `Record ${NAMES[kind]}`}
                title="Record a new take"
                disabled={disabled}
                onClick={onRecord}
              />
            )}
            <button
              className="tiny"
              aria-label={`Mute ${NAMES[kind]}`}
              aria-pressed={layer?.muted ?? false}
              disabled={!layer}
              title="Mute"
              onClick={onMute}
            >
              M
            </button>
            {layer && (
              <button className="tiny" aria-label={`Clear ${NAMES[kind]}`} title="Clear this track" onClick={onClear}>
                Clear
              </button>
            )}
          </div>
          {layer && INSTRUMENTS[kind].length > 1 && (
            <select
              id={`instrument-${kind}`}
              aria-label={`${NAMES[kind]} instrument`}
              value={layer.instrument}
              onChange={(event) => onInstrument(event.target.value)}
            >
              {INSTRUMENTS[kind].map((name) => <option key={name}>{name}</option>)}
            </select>
          )}
        </div>
        <div className="gutter" aria-hidden="true">
          {kind === "drums"
            ? layer && DRUM_ROWS.map(([pitch, name]) => <span key={pitch} className="drum-label">{name}</span>)
            : layer && rows.map((pitch, index) =>
                pitch % 12 === 0 ? (
                  <span key={pitch} className="octave" style={{ top: `${((index + 0.5) / rows.length) * 100}%` }}>
                    {pitchName(pitch)}
                  </span>
                ) : null,
              )}
        </div>
      </div>
      <div
        className={`lane lane-${kind}`}
        data-testid={`track-${kind}`}
        data-muted={layer?.muted ?? false}
        style={{ "--track-rows": rows.length } as CSSProperties}
      >
        {layer ? (
          kind === "drums" ? (
            <DrumLane layer={layer} bars={bars} onNotes={onNotes} />
          ) : (
            <PianoLane layer={layer} rows={rows} bars={bars} musicalKey={musicalKey} onNotes={onNotes} />
          )
        ) : (
          empty
        )}
        {overlay}
      </div>
    </>
  );
}
