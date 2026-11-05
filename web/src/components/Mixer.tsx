"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import catalogue from "@/lib/instruments.json";
import type { Layer, Loop } from "@/lib/loop";
import { eqCurve, masterMix, MASTER_RANGES, RANGES, trackMix, type Master, type Mix } from "@/lib/mix";

interface Knob {
  name: keyof Mix;
  label: string;
  spoken: string;
  step: number;
  show: (value: number) => string;
}

const decibels = (value: number) => `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
const percent = (value: number) => `${Math.round(value * 100)}%`;
const hertz = (value: number) => (value >= 1000 ? `${(value / 1000).toFixed(1)}k` : `${Math.round(value)}`);
const panned = (value: number) => (Math.abs(value) < 0.02 ? "C" : `${value < 0 ? "L" : "R"}${Math.round(Math.abs(value) * 100)}`);

const GROUPS: { name: string; knobs: Knob[] }[] = [
  {
    name: "EQ",
    knobs: [
      { name: "lowCutHz", label: "Cut", spoken: "Low cut", step: 5, show: hertz },
      { name: "lowDb", label: "Low", spoken: "Low", step: 0.5, show: decibels },
      { name: "midDb", label: "Mid", spoken: "Mid", step: 0.5, show: decibels },
      { name: "midHz", label: "Freq", spoken: "Mid frequency", step: 50, show: hertz },
      { name: "highDb", label: "High", spoken: "High", step: 0.5, show: decibels },
    ],
  },
  { name: "Dynamics", knobs: [{ name: "comp", label: "Comp", spoken: "Compressor", step: 0.01, show: percent }] },
  {
    name: "Space",
    knobs: [
      { name: "reverb", label: "Verb", spoken: "Reverb", step: 0.01, show: percent },
      { name: "delay", label: "Delay", spoken: "Delay", step: 0.01, show: percent },
      { name: "pan", label: "Pan", spoken: "Pan", step: 0.01, show: panned },
    ],
  },
];

const CURVE_WIDTH = 136;
const CURVE_HEIGHT = 52;
const CURVE_RANGE_DB = 15;
const CURVE_LINES_HZ = [100, 1000, 10000];
const FADER_MARKS = [6, 0, -10, -20, -40];

function EqCurve({ mix }: { mix: Mix }) {
  const points = eqCurve(mix).map((point, index, all) => {
    const x = (index / (all.length - 1)) * CURVE_WIDTH;
    const db = Math.max(-CURVE_RANGE_DB, Math.min(CURVE_RANGE_DB, point.db));
    return `${x.toFixed(1)},${(CURVE_HEIGHT / 2 - (db / CURVE_RANGE_DB) * (CURVE_HEIGHT / 2)).toFixed(1)}`;
  });
  const middle = CURVE_HEIGHT / 2;
  return (
    <svg className="eq-curve" viewBox={`0 0 ${CURVE_WIDTH} ${CURVE_HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
      {CURVE_LINES_HZ.map((hz) => {
        const x = (Math.log10(hz / 20) / 3) * CURVE_WIDTH;
        return <line key={hz} x1={x} x2={x} y1="0" y2={CURVE_HEIGHT} />;
      })}
      <line x1="0" x2={CURVE_WIDTH} y1={middle} y2={middle} />
      <polygon points={`0,${middle} ${points.join(" ")} ${CURVE_WIDTH},${middle}`} />
      <polyline points={points.join(" ")} />
    </svg>
  );
}

interface FaderProps {
  id: string;
  label: string;
  value: number;
  range: [number, number];
  meter: string;
  meters: React.RefObject<Map<string, HTMLDivElement>>;
  onBegin: () => void;
  onChange: (value: number) => void;
}

function Fader({ id, label, value, range, meter, meters, onBegin, onChange }: FaderProps) {
  return (
    <div className="fader">
      <div className="meter-bar" aria-hidden="true">
        <div ref={(node) => { if (node) meters.current?.set(meter, node); }} />
      </div>
      <div className="fader-scale" aria-hidden="true">
        {FADER_MARKS.filter((mark) => mark >= range[0] && mark <= range[1]).map((mark) => (
          <span key={mark} style={{ bottom: `calc(${((mark - range[0]) / (range[1] - range[0])) * 100}%)` }}>{mark > 0 ? `+${mark}` : mark}</span>
        ))}
      </div>
      <input
        id={id}
        type="range"
        aria-label={label}
        min={range[0]}
        max={range[1]}
        step={0.5}
        value={value}
        onPointerDown={onBegin}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <output>{decibels(value)}</output>
    </div>
  );
}

function instrumentName(id: string): string {
  const sounds: Record<string, { label: string }> = catalogue.sampled;
  return sounds[id]?.label ?? `${id[0].toUpperCase()}${id.slice(1)}`;
}

interface StripProps {
  loop: Loop;
  layer: Layer;
  title: string;
  disabled: boolean;
  meters: React.RefObject<Map<string, HTMLDivElement>>;
  onBegin: () => void;
  onMix: (id: string, change: Partial<Mix>) => void;
  onToggle: (id: string, setting: "muted" | "solo") => void;
  onImprove: (id: string, title: string) => void;
}

function Strip({ loop, layer, title, disabled, meters, onBegin, onMix, onToggle, onImprove }: StripProps) {
  const mix = trackMix(loop, layer);
  return (
    <section className={`strip head-${layer.kind}`} data-testid={`strip-${layer.id}`} aria-label={`${title} channel`}>
      <header>
        <h2>{title}</h2>
        <p>{instrumentName(layer.instrument)}</p>
      </header>
      <EqCurve mix={mix} />
      {GROUPS.map((group) => (
        <fieldset className="knobs" key={group.name}>
          <legend>{group.name}</legend>
          {group.knobs.map(({ name, label, spoken, step, show }) => (
            <label key={name}>
              <span>{label}</span>
              <input
                id={`${layer.id}-${name}`}
                type="range"
                aria-label={`${title} ${spoken}`}
                min={RANGES[name][0]}
                max={RANGES[name][1]}
                step={step}
                value={mix[name]}
                onPointerDown={onBegin}
                onChange={(event) => onMix(layer.id, { [name]: Number(event.target.value) })}
              />
              <output>{show(mix[name])}</output>
            </label>
          ))}
        </fieldset>
      ))}
      <Fader
        id={`${layer.id}-volume`}
        label={`${title} volume`}
        value={mix.gainDb}
        range={RANGES.gainDb}
        meter={layer.id}
        meters={meters}
        onBegin={onBegin}
        onChange={(gainDb) => onMix(layer.id, { gainDb })}
      />
      <div className="strip-buttons">
        <button className="tiny" aria-label={`Mute ${title}`} aria-pressed={layer.muted} onClick={() => onToggle(layer.id, "muted")}>M</button>
        <button className="tiny" aria-label={`Solo ${title}`} aria-pressed={layer.solo ?? false} onClick={() => onToggle(layer.id, "solo")}>S</button>
        <button className="plain improve" disabled={disabled} onClick={() => onImprove(layer.id, title)}>Improve</button>
      </div>
    </section>
  );
}

interface MixerProps {
  loop: Loop;
  disabled: boolean;
  levels: () => Record<string, number>;
  titleOf: (layer: Layer) => string;
  onBegin: () => void;
  onMix: (id: string, change: Partial<Mix>) => void;
  onMaster: (change: Partial<Master>) => void;
  onToggle: (id: string, setting: "muted" | "solo") => void;
  onImprove: (id: string, title: string) => void;
}

export function Mixer({ loop, disabled, levels, titleOf, onBegin, onMix, onMaster, onToggle, onImprove }: MixerProps) {
  const meters = useRef(new Map<string, HTMLDivElement>());
  const master = masterMix(loop);
  const layers = loop.layers.filter((layer) => layer.notes.length > 0);

  useEffect(() => {
    let frame = 0;
    const paint = () => {
      const now = levels();
      meters.current.forEach((bar, id) => {
        const db = now[id] ?? -Infinity;
        bar.style.height = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
      });
      frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [levels]);

  if (layers.length === 0) {
    return <section className="mixer-empty"><p>Record or write a part, and its channel appears here.</p></section>;
  }
  return (
    <section className="mixer" aria-label="Mixer" data-testid="mixer" style={{ "--strips": layers.length + 1 } as CSSProperties}>
      {layers.map((layer) => (
        <Strip
          key={layer.id}
          loop={loop}
          layer={layer}
          title={titleOf(layer)}
          disabled={disabled}
          meters={meters}
          onBegin={onBegin}
          onMix={onMix}
          onToggle={onToggle}
          onImprove={onImprove}
        />
      ))}
      <section className="strip strip-master" data-testid="strip-master" aria-label="Master channel">
        <header><h2>Master</h2><p>Output</p></header>
        <fieldset className="knobs">
          <legend>Bus</legend>
          <label>
            <span>Glue</span>
            <input
              id="master-glue"
              type="range"
              aria-label="Master glue"
              min={MASTER_RANGES.glue[0]}
              max={MASTER_RANGES.glue[1]}
              step={0.01}
              value={master.glue}
              onPointerDown={onBegin}
              onChange={(event) => onMaster({ glue: Number(event.target.value) })}
            />
            <output>{percent(master.glue)}</output>
          </label>
        </fieldset>
        <Fader
          id="master-volume"
          label="Master volume"
          value={master.gainDb}
          range={MASTER_RANGES.gainDb}
          meter="master"
          meters={meters}
          onBegin={onBegin}
          onChange={(gainDb) => onMaster({ gainDb })}
        />
      </section>
    </section>
  );
}
