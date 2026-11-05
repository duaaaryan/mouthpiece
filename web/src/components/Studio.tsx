"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LayerEditor } from "./LayerEditor";
import type { Engine, EditResult } from "@/lib/edit";
import {
  emptyLoop,
  MODES,
  musicalViolations,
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

const SOURCES: { kind: LayerKind; title: string; hint: string; sample: string }[] = [
  { kind: "melody", title: "Hum a melody", hint: "Any syllable works. Hum over the click.", sample: "hum" },
  { kind: "bass", title: "Sing a bassline", hint: "Sing it anywhere. We drop it into bass range.", sample: "bass" },
  { kind: "drums", title: "Beatbox a beat", hint: "Boom for kick, ka for snare, ts for hat.", sample: "beatbox" },
];
const SAMPLE_BPM = 100;
const PROMPTS = ["make it sadder", "add chords", "half-time", "make it lo-fi", "up a fifth"];

type Busy = { kind: LayerKind; phase: "count" | "record" | "transcribe"; beat: number } | null;
interface LogEntry { id: number; text: string; ops: string[]; engine: Engine; failed?: boolean }

export function Studio() {
  const [loop, setLoop] = useState<Loop>(emptyLoop);
  const [history, setHistory] = useState<Loop[]>([]);
  const [busy, setBusy] = useState<Busy>(null);
  const [playing, setPlaying] = useState(false);
  const [click, setClick] = useState(true);
  const [detectKey, setDetectKey] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [editing, setEditing] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [engine, setEngine] = useState<Engine>("rules");
  const [saved, setSaved] = useState<Loop[]>([]);
  const player = useRef<Player | null>(null);
  const playheads = useRef<HTMLDivElement[]>([]);
  const logId = useRef(0);

  useEffect(() => {
    player.current = new Player();
    fetch("/api/edit").then((r) => r.json()).then((body) => setEngine(body.engine)).catch(() => {});
    fetch("/api/loops").then((r) => r.json()).then((body) => setSaved(body.loops)).catch(() => {});
    return () => player.current?.stop();
  }, []);

  useEffect(() => {
    player.current?.update(loop);
  }, [loop]);

  useEffect(() => {
    if (!playing) {
      playheads.current.forEach((el) => { el.style.opacity = "0"; });
      return;
    }
    let frame = 0;
    const tick = () => {
      const beat = player.current?.position();
      if (beat != null) {
        playheads.current.forEach((el) => {
          el.style.opacity = "1";
          el.style.left = `${((beat % totalBeats(loop)) / totalBeats(loop)) * 100}%`;
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, loop]);

  const change = useCallback((next: Loop) => {
    setHistory((past) => [...past.slice(-49), loop]);
    setLoop(next);
  }, [loop]);

  const undo = () => {
    const previous = history.at(-1);
    if (!previous) return;
    setHistory(history.slice(0, -1));
    setLoop(previous);
  };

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
      if (event.code === "Space" && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(target.tagName)) {
        event.preventDefault();
        void togglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay]);

  const land = (kind: LayerKind, base: Loop, reply: Awaited<ReturnType<typeof transcribe>>) => {
    const next = withLayer(
      { ...base, key: kind !== "drums" && reply.key ? reply.key : base.key },
      kind,
      reply.notes,
    );
    change(next);
    setNotice(reply.warnings[0] ?? null);
  };

  /** Key: a first take can set it. Once other layers exist, new takes must fit them. */
  const keyForTake = (kind: LayerKind) =>
    detectKey && !loop.layers.some((layer) => layer.kind !== "drums" && layer.kind !== kind) ? null : loop.key;

  const recordLayer = async (kind: LayerKind) => {
    setNotice(null);
    player.current?.stop();
    setPlaying(false);
    try {
      setBusy({ kind, phase: "count", beat: 0 });
      const take = await recordTake({
        bpm: loop.bpm,
        bars: loop.bars,
        click,
        onBeat: (phase, beat) => setBusy({ kind, phase, beat }),
      });
      setBusy({ kind, phase: "transcribe", beat: 0 });
      land(kind, loop, await transcribe({
        kind, audio: take.wav, bpm: loop.bpm, bars: loop.bars, key: keyForTake(kind), latencyMs: take.latencyMs,
      }));
    } catch (error) {
      const denied = error instanceof DOMException && error.name === "NotAllowedError";
      setNotice(denied ? "Microphone access is blocked. Allow it in your browser, or try a sample." : (error as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const useSample = async (kind: LayerKind, sample: string) => {
    setNotice(null);
    setBusy({ kind, phase: "transcribe", beat: 0 });
    try {
      const audio = await (await fetch(`/samples/${sample}.wav`)).blob();
      const base = { ...loop, bpm: SAMPLE_BPM };
      land(kind, base, await transcribe({ kind, audio, bpm: SAMPLE_BPM, bars: loop.bars, key: keyForTake(kind) }));
    } catch (error) {
      setNotice((error as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const addLog = (entry: Omit<LogEntry, "id">) => {
    logId.current += 1;
    setLog((items) => [{ ...entry, id: logId.current }, ...items].slice(0, 4));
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
        addLog({ text: body.error, ops: [], engine, failed: true });
        return;
      }
      const result = body as EditResult;
      if (result.ops.length) change(result.loop);
      addLog({
        text: result.warning ?? result.explanation,
        ops: result.ops.map((op) => op.op.replace(/_/g, " ")),
        engine: result.engine,
        failed: result.ops.length === 0,
      });
      if (result.ops.length) setPrompt("");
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

  const setTonic = (tonic: Loop["key"]["tonic"]) => {
    const up = (TONICS.indexOf(tonic) - TONICS.indexOf(loop.key.tonic) + 12) % 12;
    const semitones = up > 6 ? up - 12 : up;
    if (semitones) change(applyPlan(loop, [{ op: "transpose", semitones }]).loop);
    setDetectKey(false);
  };

  const setMode = (mode: Loop["key"]["mode"]) => {
    change(applyPlan(loop, [{ op: "change_mode", mode }]).loop);
    setDetectKey(false);
  };

  const exportMidi = () => {
    const bytes = loopToMidi(loop);
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: "audio/midi" }));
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
    if (!response.ok) { setNotice("Could not save this loop."); return; }
    const stored = (await response.json()) as Loop;
    setLoop(stored);
    setSaved((items) => [stored, ...items.filter((item) => item.id !== stored.id)]);
    setNotice(`Saved "${stored.name}".`);
  };

  const open = (id: string) => {
    const found = saved.find((item) => item.id === id);
    if (found) change(found);
  };

  const inKey = useMemo(() => musicalViolations(loop).length === 0, [loop]);
  const hasNotes = loop.layers.some((layer) => layer.notes.length > 0);
  playheads.current = [];

  return (
    <main className="studio">
      <header className="top">
        <div className="brand">
          <span className="mark" aria-hidden="true"><i /><i /><i /><i /><i /></span>
          <h1>mouthpiece</h1>
        </div>
        <input className="loop-name" aria-label="Loop name" value={loop.name} onChange={(e) => setLoop({ ...loop, name: e.target.value })} />
        <span className="spacer" />
        <button className="play" onClick={togglePlay} disabled={!loop.layers.length} aria-pressed={playing}>
          {playing ? "Stop" : "Play"}
        </button>
      </header>

      <section className="transport" aria-label="Loop settings">
        <label>Tempo
          <input type="number" min={40} max={240} value={loop.bpm} onChange={(e) => {
            const bpm = Number(e.target.value);
            if (bpm >= 40 && bpm <= 240) setLoop({ ...loop, bpm });
          }} />
        </label>
        <label>Bars
          <select value={loop.bars} onChange={(e) => setBars(Number(e.target.value) as Loop["bars"])}>
            {[1, 2, 4, 8].map((bars) => <option key={bars}>{bars}</option>)}
          </select>
        </label>
        <label>Key
          <span className="pair">
            <select aria-label="Key tonic" value={loop.key.tonic} onChange={(e) => setTonic(e.target.value as Loop["key"]["tonic"])}>
              {TONICS.map((tonic) => <option key={tonic}>{tonic}</option>)}
            </select>
            <select aria-label="Key mode" value={loop.key.mode} onChange={(e) => setMode(e.target.value as Loop["key"]["mode"])}>
              {MODES.map((mode) => <option key={mode}>{mode}</option>)}
            </select>
          </span>
        </label>
        <label className="check"><input type="checkbox" checked={detectKey} onChange={(e) => setDetectKey(e.target.checked)} /> Detect key from first take</label>
        <label className="check"><input type="checkbox" checked={click} onChange={(e) => setClick(e.target.checked)} /> Click track</label>
      </section>

      <section className="sources" aria-label="Record a layer">
        {SOURCES.map(({ kind, title, hint, sample }) => {
          const mine = busy?.kind === kind;
          return (
            <article key={kind} className={`source source-${kind}${mine ? " active" : ""}`}>
              <h2>{title}</h2>
              {mine && busy.phase !== "transcribe" ? (
                <div className="meter" role="status">
                  <span>{busy.phase === "count" ? "Get ready" : "Recording"}</span>
                  <b>{busy.phase === "count" ? 4 - busy.beat : busy.beat + 1}</b>
                </div>
              ) : mine ? (
                <p className="hint" role="status">Listening back…</p>
              ) : (
                <p className="hint">{hint}</p>
              )}
              <div className="source-actions">
                <button className="record" disabled={busy !== null} onClick={() => recordLayer(kind)}>Record</button>
                <button className="ghost" disabled={busy !== null} onClick={() => useSample(kind, sample)}>Use sample</button>
              </div>
            </article>
          );
        })}
      </section>
      {notice && <p className="notice" role="alert">{notice}</p>}

      <section className="editor" aria-label="Loop layers">
        {loop.layers.length === 0 ? (
          <div className="empty">
            <p>Your loop shows up here.</p>
            <p className="hint">Record a layer with headphones on, or start from a sample take.</p>
          </div>
        ) : (
          loop.layers.map((layer) => (
            <LayerEditor
              key={layer.id}
              layer={layer}
              bars={loop.bars}
              musicalKey={loop.key}
              playhead={playheads}
              onNotes={(notes) => setNotes(layer.kind, notes)}
              onInstrument={(instrument) => change(withLayer(loop, layer.kind, layer.notes, instrument))}
              onMute={() => change({ ...loop, layers: loop.layers.map((l) => (l.id === layer.id ? { ...l, muted: !l.muted } : l)) })}
              onRemove={() => change({ ...loop, layers: loop.layers.filter((l) => l.id !== layer.id) })}
            />
          ))
        )}
      </section>

      <section className="prompt" aria-label="Edit in plain English">
        <form onSubmit={(event) => { event.preventDefault(); void edit(prompt); }}>
          <input
            aria-label="Describe an edit"
            placeholder="Describe an edit, like “make it sadder”"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button className="record" disabled={editing || !prompt.trim()}>{editing ? "Editing…" : "Apply"}</button>
        </form>
        <div className="chips">
          {PROMPTS.map((text) => <button key={text} className="chip" disabled={editing} onClick={() => edit(text)}>{text}</button>)}
          <span className="spacer" />
          <span className="engine" title={engine === "claude" ? "Edits are planned by Claude." : "Set ANTHROPIC_API_KEY to plan edits with Claude."}>
            {engine === "claude" ? "Claude" : "Offline rules"}
          </span>
        </div>
        {log.length > 0 && (
          <ul className="log" aria-label="Edit history">
            {log.map((entry) => (
              <li key={entry.id} className={entry.failed ? "failed" : ""}>
                <span>{entry.text}</span>
                {entry.ops.map((op, index) => <code key={index}>{op}</code>)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <footer className="bottom">
        <span className="status" data-testid="status">
          {hasNotes ? (inKey ? `In key: ${loop.key.tonic} ${loop.key.mode}` : "Has hand-placed notes outside the key") : "Nothing recorded yet"}
        </span>
        <span className="spacer" />
        <button className="ghost" onClick={undo} disabled={history.length === 0}>Undo</button>
        {saved.length > 0 && (
          <select aria-label="Open a saved loop" value="" onChange={(e) => open(e.target.value)}>
            <option value="" disabled>Open saved…</option>
            {saved.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        )}
        <button className="ghost" onClick={save} disabled={!hasNotes}>Save</button>
        <button className="record" onClick={exportMidi} disabled={!hasNotes}>Export .mid</button>
      </footer>
    </main>
  );
}
