"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Track } from "./Track";
import type { EditResult } from "@/lib/edit";
import {
  emptyLoop,
  findLayer,
  LAYER_KINDS,
  MODES,
  musicalViolations,
  STEPS_PER_BAR,
  TONICS,
  totalBeats,
  withLayer,
  type LayerKind,
  type Loop,
  type Note,
} from "@/lib/loop";
import { loopToMidi, midiFileName } from "@/lib/midi";
import { applyPlan } from "@/lib/ops";
import { Player } from "@/lib/player";
import { recordTake } from "@/lib/recorder";
import { transcribe } from "@/lib/transcribe";

const PROMPTS: Record<LayerKind, { title: string; hint: string; sample?: string }> = {
  melody: { title: "Hum a melody", hint: "Any syllable works.", sample: "hum" },
  improv: { title: "Improvise", hint: "Claude plays a line that answers your melody." },
  chords: { title: "Chords", hint: "Claude reads your melody and picks a progression." },
  bass: { title: "Sing a bassline", hint: "Sing it anywhere. It drops into bass range.", sample: "bass" },
  drums: { title: "Beatbox a beat", hint: "Boom for kick, ka for snare, ts for hat.", sample: "beatbox" },
};
const AI_ACTIONS: Partial<Record<LayerKind, { label: string; instruction: string }>> = {
  improv: { label: "Improvise", instruction: "Improvise a line on the improv track that answers my melody." },
  chords: { label: "Add chords", instruction: "Add chords that fit my melody." },
};
const SUGGESTIONS = ["make it sadder", "write a walking bassline", "add a drum fill", "turn it into lo-fi", "half-time"];
const SAMPLE_BPM = 100;
const SAMPLE_BARS = 2;

type Busy = { kind: LayerKind; phase: "count" | "record" | "transcribe"; beat: number } | null;
interface Result { text: string; ops?: string[]; failed?: boolean }

function octaveNote(octaves = 0): string {
  if (octaves === 0) return "";
  const count = Math.abs(octaves);
  return ` Moved ${octaves > 0 ? "up" : "down"} ${count} octave${count > 1 ? "s" : ""} to sit in lead range.`;
}

export function Studio() {
  const [loop, setLoop] = useState<Loop>(emptyLoop);
  const [history, setHistory] = useState<Loop[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [playing, setPlaying] = useState(false);
  const [click, setClick] = useState(true);
  const [detectKey, setDetectKey] = useState(true);
  const [result, setResult] = useState<Result | null>(null);
  const [prompt, setPrompt] = useState("");
  const [editing, setEditing] = useState(false);
  const [aiReady, setAiReady] = useState(true);
  const [saved, setSaved] = useState<Loop[]>([]);
  const player = useRef<Player | null>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const meter = useRef<HTMLDivElement>(null);

  useEffect(() => {
    player.current = new Player();
    fetch("/api/edit").then((r) => r.json()).then((body) => setAiReady(body.ready)).catch(() => {});
    fetch("/api/loops").then((r) => r.json()).then((body) => setSaved(body.loops)).catch(() => {});
    return () => player.current?.stop();
  }, []);

  useEffect(() => {
    player.current?.update(loop);
  }, [loop]);

  useEffect(() => {
    const head = playhead.current;
    if (!head) return;
    if (!playing) {
      if (!busy) head.style.opacity = "0";
      return;
    }
    let frame = 0;
    const tick = () => {
      const beat = player.current?.position();
      if (beat != null) {
        head.style.opacity = "1";
        head.style.left = `${((beat % totalBeats(loop)) / totalBeats(loop)) * 100}%`;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, loop, busy]);

  const change = useCallback((next: Loop) => {
    setHistory((past) => [...past.slice(-49), loop]);
    setLoop(next);
  }, [loop]);

  const undo = useCallback(() => {
    const previous = history.at(-1);
    if (!previous) return;
    setHistory(history.slice(0, -1));
    setLoop(previous);
  }, [history]);

  const togglePlay = useCallback(async () => {
    if (player.current?.isPlaying()) {
      player.current.stop();
      setPlaying(false);
    } else if (loop.layers.length) {
      await player.current?.play(loop);
      setPlaying(true);
    }
  }, [loop]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const typing = /INPUT|SELECT|TEXTAREA/.test(target.tagName);
      if (event.code === "Space" && !typing && target.tagName !== "BUTTON") {
        event.preventDefault();
        void togglePlay();
      }
      if (event.code === "KeyZ" && (event.metaKey || event.ctrlKey) && !typing) {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay, undo]);

  const land = (kind: LayerKind, base: Loop, reply: Awaited<ReturnType<typeof transcribe>>) => {
    change(withLayer(
      { ...base, key: kind !== "drums" && reply.key ? reply.key : base.key },
      kind,
      reply.notes,
    ));
    setResult(reply.warnings[0]
      ? { text: reply.warnings[0], failed: true }
      : { text: `Added ${reply.notes.length} ${kind === "drums" ? "hits" : "notes"} to ${kind}.${octaveNote(reply.octaves_moved)}` });
  };

  /** A first take can set the key. Once other pitched tracks exist, new takes must fit them. */
  const keyForTake = (kind: LayerKind) =>
    detectKey && !loop.layers.some((l) => l.kind !== "drums" && l.kind !== kind) ? null : loop.key;

  const recordLayer = async (kind: LayerKind) => {
    setResult(null);
    player.current?.stop();
    setPlaying(false);
    try {
      setBusy({ kind, phase: "count", beat: 0 });
      const take = await recordTake({
        bpm: loop.bpm,
        bars: loop.bars,
        click,
        onBeat: (phase, beat) => {
          setBusy({ kind, phase, beat });
          const head = playhead.current;
          if (phase === "record" && head) {
            head.style.opacity = "1";
            head.style.left = `${(beat / totalBeats(loop)) * 100}%`;
          }
        },
        onLevel: (level) => {
          if (meter.current) meter.current.style.transform = `scaleX(${level})`;
        },
      });
      setBusy({ kind, phase: "transcribe", beat: 0 });
      land(kind, loop, await transcribe({
        kind, audio: take.wav, bpm: loop.bpm, bars: loop.bars, key: keyForTake(kind), latencyMs: take.latencyMs,
      }));
    } catch (error) {
      const denied = error instanceof DOMException && error.name === "NotAllowedError";
      setResult({
        text: denied ? "Microphone access is blocked. Allow it in your browser, or use a sample take." : (error as Error).message,
        failed: true,
      });
    } finally {
      setBusy(null);
    }
  };

  const useSample = async (kind: LayerKind, sample: string) => {
    setResult(null);
    setBusy({ kind, phase: "transcribe", beat: 0 });
    try {
      const audio = await (await fetch(`/samples/${sample}.wav`)).blob();
      const bars = loop.layers.length ? loop.bars : SAMPLE_BARS;
      const base = { ...loop, bpm: SAMPLE_BPM, bars };
      land(kind, base, await transcribe({ kind, audio, bpm: SAMPLE_BPM, bars, key: keyForTake(kind) }));
    } catch (error) {
      setResult({ text: (error as Error).message, failed: true });
    } finally {
      setBusy(null);
    }
  };

  const edit = async (instruction: string) => {
    if (!instruction.trim() || editing) return;
    setEditing(true);
    try {
      const response = await fetch("/api/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loop, instruction }),
      });
      const body = await response.json();
      if (!response.ok) {
        setResult({ text: body.error, failed: true });
        return;
      }
      const reply = body as EditResult;
      if (reply.ops.length) {
        change(reply.loop);
        setPrompt("");
      }
      setResult({
        text: reply.explanation,
        ops: reply.ops.map((op) => op.op.replace(/_/g, " ")),
        failed: reply.ops.length === 0,
      });
    } finally {
      setEditing(false);
    }
  };

  const setNotes = (kind: LayerKind, notes: Note[]) => change(withLayer(loop, kind, notes));

  const setBars = (bars: Loop["bars"]) => {
    const limit = bars * 4;
    change({
      ...loop,
      bars,
      layers: loop.layers.map((layer) => ({
        ...layer,
        notes: layer.notes
          .filter((n) => n.start < limit)
          .map((n) => ({ ...n, duration: Math.min(n.duration, limit - n.start) })),
      })),
    });
  };

  const setKey = (value: string) => {
    if (value === "auto") {
      setDetectKey(true);
      return;
    }
    const [tonic, mode] = value.split(" ") as [Loop["key"]["tonic"], Loop["key"]["mode"]];
    const up = (TONICS.indexOf(tonic) - TONICS.indexOf(loop.key.tonic) + 12) % 12;
    const semitones = up > 6 ? up - 12 : up;
    change(applyPlan(loop, [{ op: "transpose", semitones }, { op: "change_mode", mode }]).loop);
    setDetectKey(false);
  };

  const exportMidi = () => {
    const url = URL.createObjectURL(new Blob([loopToMidi(loop).slice().buffer], { type: "audio/midi" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = midiFileName(loop);
    link.click();
    URL.revokeObjectURL(url);
  };

  const save = async () => {
    const response = await fetch("/api/loops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(loop),
    });
    if (!response.ok) {
      setResult({ text: "Could not save this loop. Try again.", failed: true });
      return;
    }
    const stored = (await response.json()) as Loop;
    setLoop(stored);
    setSaved((items) => [stored, ...items.filter((item) => item.id !== stored.id)]);
    setResult({ text: `Saved ${stored.name}.` });
  };

  const hasNotes = loop.layers.some((layer) => layer.notes.length > 0);
  const offKey = useMemo(
    () => musicalViolations(loop).filter((v) => v.rule === "out-of-key").length,
    [loop],
  );
  const steps = loop.bars * STEPS_PER_BAR;
  const keyName = `${loop.key.tonic} ${loop.key.mode}`;

  const overlay = (kind: LayerKind) => {
    if (busy?.kind !== kind) return null;
    return (
      <div className="take" data-phase={busy.phase} role="status">
        {busy.phase === "transcribe" ? (
          <span className="take-label">Transcribing take</span>
        ) : (
          <>
            <span className="take-count">{busy.phase === "count" ? 4 - busy.beat : `${Math.floor(busy.beat / 4) + 1}.${(busy.beat % 4) + 1}`}</span>
            <span className="take-label">{busy.phase === "count" ? "Count-in" : "Recording"}</span>
            <div className="level" aria-hidden="true"><div ref={meter} /></div>
          </>
        )}
      </div>
    );
  };

  const emptyLane = (kind: LayerKind) => {
    const { title, hint, sample } = PROMPTS[kind];
    const action = AI_ACTIONS[kind];
    return (
      <div className="empty">
        <div className="empty-text"><strong>{title}</strong><span>{hint}</span></div>
        {action ? (
          <button className="plain" disabled={busy !== null || editing} onClick={() => edit(action.instruction)}>{editing ? "Thinking" : action.label}</button>
        ) : (
          <>
            <button className="plain" disabled={busy !== null} onClick={() => recordLayer(kind)}>Record</button>
            <button className="plain" disabled={busy !== null} onClick={() => useSample(kind, sample as string)}>Use sample take</button>
          </>
        )}
      </div>
    );
  };

  return (
    <main className="app">
      <header className="deck">
        <h1 className="wordmark">mouthpiece</h1>
        <input id="loop-name" className="loop-name" aria-label="Loop name" value={loop.name} onChange={(e) => setLoop({ ...loop, name: e.target.value })} />
        <div className="transport">
          <button className="play" onClick={togglePlay} disabled={!loop.layers.length} aria-pressed={playing}>
            <i className={playing ? "glyph-stop" : "glyph-play"} aria-hidden="true" />
            {playing ? "Stop" : "Play"}
          </button>
          <label className="field tempo">
            <span>Tempo</span>
            <input id="tempo" type="number" min={40} max={240} value={loop.bpm} onChange={(e) => {
              const bpm = Number(e.target.value);
              if (bpm >= 40 && bpm <= 240) setLoop({ ...loop, bpm });
            }} />
          </label>
          <fieldset className="field">
            <legend>Bars</legend>
            <div className="segments">
              {([1, 2, 4, 8] as const).map((bars) => (
                <button key={bars} aria-pressed={loop.bars === bars} aria-label={`${bars} bars`} onClick={() => setBars(bars)}>{bars}</button>
              ))}
            </div>
          </fieldset>
          <label className="field">
            <span>Key</span>
            <select id="key" value={detectKey ? "auto" : keyName} onChange={(e) => setKey(e.target.value)}>
              <option value="auto">{hasNotes ? `Auto, ${keyName}` : "Auto-detect"}</option>
              {MODES.flatMap((mode) => TONICS.map((tonic) => (
                <option key={`${tonic} ${mode}`}>{`${tonic} ${mode}`}</option>
              )))}
            </select>
          </label>
          <button className="toggle" aria-pressed={click} onClick={() => setClick(!click)}>Click</button>
        </div>
        <div className="file">
          <button className="plain" onClick={undo} disabled={history.length === 0}>Undo</button>
          {saved.length > 0 && (
            <select id="open-loop" aria-label="Open a saved loop" value="" onChange={(e) => {
              const found = saved.find((item) => item.id === e.target.value);
              if (found) change(found);
            }}>
              <option value="" disabled>Open</option>
              {saved.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          )}
          <button className="plain" onClick={save} disabled={!hasNotes}>Save</button>
          <button className="plain" onClick={exportMidi} disabled={!hasNotes}>Export .mid</button>
        </div>
      </header>

      <section className="timeline" aria-label="Loop">
        <div className="tracks" style={{ "--steps": steps, "--bars": loop.bars } as CSSProperties}>
          <div className="ruler-corner" />
          <div className="ruler" aria-hidden="true">
            {Array.from({ length: loop.bars }, (_, bar) => (
              <span key={bar} style={{ left: `${(bar / loop.bars) * 100}%` }}>{bar + 1}</span>
            ))}
          </div>
          {LAYER_KINDS.map((kind) => {
            const layer = findLayer(loop, kind);
            return (
              <Track
                key={kind}
                kind={kind}
                layer={layer}
                bars={loop.bars}
                musicalKey={loop.key}
                disabled={busy !== null}
                empty={emptyLane(kind)}
                overlay={overlay(kind)}
                onRecord={AI_ACTIONS[kind] ? undefined : () => recordLayer(kind)}
                onNotes={(notes) => setNotes(kind, notes)}
                onInstrument={(instrument) => layer && change(withLayer(loop, kind, layer.notes, instrument))}
                onMute={() => change({ ...loop, layers: loop.layers.map((l) => (l.kind === kind ? { ...l, muted: !l.muted } : l)) })}
                onClear={() => change({ ...loop, layers: loop.layers.filter((l) => l.kind !== kind) })}
              />
            );
          })}
          <div className="playhead-rail" aria-hidden="true"><div className="playhead" ref={playhead} /></div>
        </div>
      </section>

      <footer className="dock">
        <form onSubmit={(event) => { event.preventDefault(); void edit(prompt); }}>
          <input
            id="edit-prompt"
            aria-label="Describe an edit"
            placeholder="Describe an edit"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button className="plain" disabled={editing || !prompt.trim()}>{editing ? "Thinking" : "Apply"}</button>
        </form>
        <div className="dock-line">
          <p className="result" data-testid="result" data-failed={result?.failed ?? false} role="status">
            {result ? (
              <>
                {result.text}
                {result.ops?.map((op, index) => <code key={index}>{op}</code>)}
              </>
            ) : null}
          </p>
          {offKey > 0 && <span className="warning" data-testid="key-warning">{offKey} outside {keyName}</span>}
          {!result && (
            <div className="suggestions">
              {SUGGESTIONS.map((text) => (
                <button key={text} className="link" disabled={editing} onClick={() => edit(text)}>{text}</button>
              ))}
            </div>
          )}
          <span className="engine" data-testid="ai-status">{aiReady ? "Edits by Claude" : "AI edits off: no API key"}</span>
        </div>
      </footer>
    </main>
  );
}
