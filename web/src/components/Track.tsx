"use client";

import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { nameChord } from "@/lib/chords";
import { RANGES } from "@/lib/mix";
import catalogue from "@/lib/instruments.json";
import {
  BEATS_PER_BAR,
  CLAP,
  CRASH,
  HAT,
  HIGH_TOM,
  INSTRUMENTS,
  KICK,
  LOW_TOM,
  OPEN_HAT,
  pitchName,
  scaleClasses,
  SNARE,
  STEPS_PER_BAR,
  type Key,
  type Layer,
  type LayerKind,
  type Note,
} from "@/lib/loop";

const NAMES: Record<LayerKind, string> = { melody: "Melody", improv: "Improv", part: "Track", chords: "Chords", bass: "Bass", drums: "Drums" };
const DRUM_ROWS: [number, string][] = [
  [CRASH, "Crash"], [OPEN_HAT, "Open"], [HAT, "Hat"], [CLAP, "Clap"],
  [SNARE, "Snare"], [HIGH_TOM, "Hi tom"], [LOW_TOM, "Lo tom"], [KICK, "Kick"],
];
const LABELS: Record<string, { label: string; family: string }> = catalogue.sampled;

function instrumentLabel(id: string): string {
  return LABELS[id]?.label ?? `${id[0].toUpperCase()}${id.slice(1)}`;
}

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
          <div key={`${note.pitch}-${note.start}`} className="note" data-testid="note" style={style} />
        ) : (
          <button
            key={`${note.pitch}-${note.start}`}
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
  id: string;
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
  onRename?: (name: string) => void;
  volume: number;
  onVolumeBegin: () => void;
  onVolume: (db: number) => void;
}

export function Track(props: TrackProps) {
  const { id, kind, layer, bars, musicalKey, empty, overlay, disabled, onRecord, onNotes, onInstrument, onMute, onClear, onRename, volume, onVolumeBegin, onVolume } = props;
  const notes = layer?.notes ?? [];
  const rows = pitchRows(notes);
  const hasNotes = notes.length > 0;
  const title = layer?.name ?? NAMES[kind];

  return (
    <>
      <div className={`head head-${kind}`}>
        <div className="head-main">
          <div className="head-row">
            <span className="swatch" aria-hidden="true" />
            <div className="head-title">
              {onRename ? (
                <input id={`name-${id}`} className="track-name" aria-label="Track name" value={title} onChange={(event) => onRename(event.target.value)} />
              ) : (
                <h2>{title}</h2>
              )}
            </div>
            {onRecord && (
              <button
                className="rec"
                aria-label={hasNotes ? `Record ${title} again` : `Record ${title}`}
                title="Record a new take"
                disabled={disabled}
                onClick={onRecord}
              />
            )}
            <button
              className="tiny"
              aria-label={`Mute ${title}`}
              aria-pressed={layer?.muted ?? false}
              disabled={!layer}
              title="Mute"
              onClick={onMute}
            >
              M
            </button>
            {layer && (
              <button className="tiny" aria-label={`Clear ${title}`} title="Clear this track" onClick={onClear}>
                ×
              </button>
            )}
          </div>
          {layer && (
            <div className="head-row">
              <select
                id={`instrument-${id}`}
                aria-label={`${title} instrument`}
                title={instrumentLabel(layer.instrument)}
                value={layer.instrument}
                onChange={(event) => onInstrument(event.target.value)}
              >
                {kind === "drums"
                  ? INSTRUMENTS[kind].map((name) => <option key={name} value={name}>{instrumentLabel(name)}</option>)
                  : catalogue.families.map((family) => {
                      const members = INSTRUMENTS[kind].filter((name) => LABELS[name].family === family);
                      return members.length ? (
                        <optgroup key={family} label={family}>
                          {members.map((name) => <option key={name} value={name}>{instrumentLabel(name)}</option>)}
                        </optgroup>
                      ) : null;
                    })}
              </select>
              <input
                id={`volume-${id}`}
                className="head-volume"
                type="range"
                aria-label={`${title} volume`}
                title={`${volume > 0 ? "+" : ""}${volume.toFixed(1)} dB`}
                min={RANGES.gainDb[0]}
                max={RANGES.gainDb[1]}
                step={0.5}
                value={volume}
                onPointerDown={onVolumeBegin}
                onChange={(event) => onVolume(Number(event.target.value))}
              />
            </div>
          )}
        </div>
        <div className="gutter" aria-hidden="true">
          {kind === "drums"
            ? hasNotes && DRUM_ROWS.map(([pitch, name]) => <span key={pitch} className="drum-label">{name}</span>)
            : hasNotes && rows.map((pitch, index) =>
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
        data-testid={`track-${id}`}
        data-muted={layer?.muted ?? false}
        style={{ "--track-rows": rows.length } as CSSProperties}
      >
        {layer && hasNotes ? (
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
