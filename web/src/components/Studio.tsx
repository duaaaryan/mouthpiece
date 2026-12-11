"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ClaudeReply, type Reply } from "./ClaudeReply";
import { Mixer } from "./Mixer";
import { Sequencer } from "./Sequencer";
import { Track } from "./Track";
import {
  emptyLoop,
  findLayer,
  MAX_TRACKS,
  MODES,
  musicalViolations,
  resizeLoop,
  STEPS_PER_BAR,
  TONICS,
  totalBeats,
  trackKind,
  withLayer,
  type LayerKind,
  type Loop,
  type Note,
} from "@/lib/loop";
import { loopToMidi, midiFileName } from "@/lib/midi";
import { trackMix, withMaster, withTrackMix, type Master, type Mix, type MixPlan } from "@/lib/mix";
import { findClashes, type Readings } from "@/lib/mix-report";
import { applyPlan, previewPlan } from "@/lib/ops";
import { Player } from "@/lib/player";
import { MAX_ROUNDS, type MixRound } from "@/lib/mix-rounds";
import { recordTake } from "@/lib/recorder";
import { transcribe } from "@/lib/transcribe";
import type { CheckTake } from "@/lib/check-agent";

const PROMPTS: Record<LayerKind, { title: string; hint: string; sample?: string }> = {
  melody: { title: "Hum a melody", hint: "Any syllable works.", sample: "hum" },
  improv: { title: "Improvise", hint: "Claude plays a line that answers your melody." },
  part: { title: "Empty track", hint: "Sing this part, or let Claude write it." },
  chords: { title: "Chords", hint: "Claude reads your melody and picks a progression." },
  bass: { title: "Sing a bassline", hint: "Sing it anywhere. It drops into bass range.", sample: "bass" },
  drums: { title: "Beatbox a beat", hint: "Boom for kick, ka for snare, ts for hat.", sample: "beatbox" },
};
const AI_ACTIONS: Partial<Record<LayerKind, { label: string; instruction: string }>> = {
  improv: { label: "Improvise", instruction: "Improvise a line on the improv track that answers my melody." },
  chords: { label: "Add chords", instruction: "Add chords that fit my melody." },
};
const SUGGESTIONS = ["choose the instruments for me", "make it sadder", "write a walking bassline", "add a tom fill and crash", "turn it into lo-fi"];
const askForPart = (name: string, instrument: string) =>
  `Write a part for the ${name} track on ${instrument} that fits the rest of the loop. Keep it on that track.`;
const VARIATION = "Give me a new variation of this loop. Choose a different instrument for every track, and rewrite the backing parts to suit them.";
const AUTO_MIX = "Give this a clean, balanced, professional mix.";
const MIX_SUGGESTIONS = ["bring the melody forward", "more punch in the drums", "make it wider", "warmer and softer"];
const SAMPLE_BPM = 100;
const SAMPLE_BARS = 2;

type Busy = { track: string; phase: "count" | "record" | "transcribe"; beat: number } | null;
interface Result { text: string; failed?: boolean }
type EditEvent =
  | { type: "partial"; ops: unknown[] }
  | { type: "retry" }
  | { type: "search" }
  | { type: "done"; loop: Loop; ops: { op: string }[]; explanation: string; searches: string[]; searchFailures: string[] }
  | { type: "error"; error: string };

function tallied(names: string[]): string[] {
  const counts = new Map<string, number>();
  names.forEach((name) => counts.set(name, (counts.get(name) ?? 0) + 1));
  return [...counts].map(([name, count]) => (count > 1 ? `${name} x${count}` : name));
}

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
  const [loadingSounds, setLoadingSounds] = useState(false);
  const [click, setClick] = useState(true);
  const [detectKey, setDetectKey] = useState(true);
  const [result, setResult] = useState<Result | null>(null);
  const [preview, setPreview] = useState<Loop | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  const [reply, setReply] = useState<Reply | null>(null);
  const [view, setView] = useState<"arrange" | "mix">("arrange");
  const [mixStatus, setMixStatus] = useState<string | null>(null);
  const [take, setTake] = useState<(Omit<CheckTake, "audio"> & { track: string; audio: Blob }) | null>(null);
  const replyId = useRef(0);
  const [prompt, setPrompt] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [aiReady, setAiReady] = useState(true);
  const [saved, setSaved] = useState<Loop[]>([]);
  const [user, setUser] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [account, setAccount] = useState({ name: "", password: "" });
  const player = useRef<Player | null>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const meter = useRef<HTMLDivElement>(null);

  useEffect(() => {
    player.current = new Player();
    fetch("/api/edit").then((r) => r.json()).then((body) => setAiReady(body.ready)).catch(() => {});
    fetch("/api/loops").then((r) => r.json()).then((body) => setSaved(body.loops)).catch(() => {});
    fetch("/api/auth").then((r) => r.json()).then((body) => setUser(body.user ?? null)).catch(() => {});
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
      setLoadingSounds(true);
      try {
        await player.current?.play(loop);
        setPlaying(true);
      } catch {
        setResult({ text: "Could not load the instrument sounds. Reload the page and try again.", failed: true });
      } finally {
        setLoadingSounds(false);
      }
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

  const land = (track: string, base: Loop, reply: Awaited<ReturnType<typeof transcribe>>, audio?: Blob, latencyMs = 0) => {
    const kind = trackKind(track);
    const key = kind !== "drums" && reply.key ? reply.key : base.key;
    setTake(kind !== "drums" && audio && reply.notes.length
      ? { track, audio, latencyMs, bpm: base.bpm, bars: reply.bars, key, notes: reply.notes }
      : null);
    change(withLayer(
      { ...base, key: kind !== "drums" && reply.key ? reply.key : base.key },
      track,
      reply.notes,
    ));
    setResult(reply.warnings[0]
      ? { text: reply.warnings[0], failed: true }
      : { text: `Added ${reply.notes.length} ${kind === "drums" ? "hits" : "notes"} to ${findLayer(base, track)?.name ?? kind}.${octaveNote(reply.octaves_moved)}` });
  };

  /** Claude listens to the take itself: it measures the recording in a code sandbox and corrects
   * the notes. About half a minute, so it is offered, not automatic. */
  const check = async () => {
    if (!take || editing) return;
    setEditing("your take: it is measuring the recording");
    setResult(null);
    setReply(null);
    try {
      const form = new FormData();
      form.append("audio", take.audio, "take.wav");
      const { audio: _audio, track: _track, ...details } = take;
      form.append("take", JSON.stringify(details));
      const response = await fetch("/api/check", { method: "POST", body: form });
      const body = await response.json();
      if (!response.ok) {
        setReply({ id: ++replyId.current, text: body.error, ops: [], searches: [], searchFailures: [], failed: true });
        return;
      }
      const notes = body.notes as Note[];
      const before = new Set(take.notes.map((n) => `${n.pitch}@${n.start}+${n.duration}`));
      const changed = notes.filter((n) => !before.has(`${n.pitch}@${n.start}+${n.duration}`)).length
        + Math.max(0, take.notes.length - notes.length);
      change(withLayer(loop, take.track, notes));
      setTake(null);
      setReply({
        id: ++replyId.current,
        text: body.summary,
        ops: [changed ? `${changed} note${changed === 1 ? "" : "s"} changed` : "no changes", `${body.codeRuns} measurement${body.codeRuns === 1 ? "" : "s"}`],
        searches: [],
        searchFailures: [],
        failed: false,
      });
    } catch {
      setReply({ id: ++replyId.current, text: "Could not reach Claude. Your take is unchanged.", ops: [], searches: [], searchFailures: [], failed: true });
    } finally {
      setEditing(null);
    }
  };

  /** A check only applies while the track still holds exactly the notes that were heard. */
  const canCheck = Boolean(aiReady && take && JSON.stringify(findLayer(loop, take.track)?.notes) === JSON.stringify(take.notes));

  /** A first take can set the key. Once other pitched tracks exist, new takes must fit them. */
  const keyForTake = (track: string) =>
    detectKey && !loop.layers.some((l) => l.kind !== "drums" && l.id !== track && l.notes.length > 0) ? null : loop.key;

  const recordLayer = async (track: string) => {
    const kind = trackKind(track);
    setResult(null);
    player.current?.stop();
    setPlaying(false);
    try {
      setBusy({ track, phase: "count", beat: 0 });
      const take = await recordTake({
        bpm: loop.bpm,
        bars: loop.bars,
        click,
        onBeat: (phase, beat) => {
          setBusy({ track, phase, beat });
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
      setBusy({ track, phase: "transcribe", beat: 0 });
      land(track, loop, await transcribe({
        kind, audio: take.wav, bpm: loop.bpm, bars: loop.bars, key: keyForTake(track), latencyMs: take.latencyMs,
      }), take.wav, take.latencyMs);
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
    setBusy({ track: kind, phase: "transcribe", beat: 0 });
    try {
      const audio = await (await fetch(`/samples/${sample}.wav`)).blob();
      const bars = loop.layers.length ? loop.bars : SAMPLE_BARS;
      const base = { ...loop, bpm: SAMPLE_BPM, bars };
      land(kind, base, await transcribe({ kind, audio, bpm: SAMPLE_BPM, bars, key: keyForTake(kind) }), audio, 0);
    } catch (error) {
      setResult({ text: (error as Error).message, failed: true });
    } finally {
      setBusy(null);
    }
  };

  const showReply = (text: string, ops: string[], failed: boolean, searches: string[] = [], searchFailures: string[] = []) => {
    replyId.current += 1;
    setReply({ id: replyId.current, text, ops, searches, searchFailures, failed });
  };

  const onEditEvent = (event: EditEvent) => {
    if (event.type === "partial") {
      setPreview(previewPlan(loop, event.ops));
      const last = event.ops.at(-1) as { op?: string; layer?: string } | undefined;
      if (last?.layer) setWriting(last.layer);
    } else if (event.type === "retry") {
      setPreview(null);
    } else if (event.type === "search") {
      setWriting("search");
    } else if (event.type === "error") {
      showReply(event.error, [], true);
    } else {
      if (event.ops.length) {
        change(event.loop);
        setPrompt("");
      }
      showReply(event.explanation, tallied(event.ops.map((op) => op.op.replace(/_/g, " "))), event.ops.length === 0, event.searches, event.searchFailures);
    }
  };

  /** Notes show as a preview while they arrive. The loop only changes when the plan is accepted. */
  const edit = async (instruction: string) => {
    if (!instruction.trim() || editing) return;
    setEditing(instruction === VARIATION ? "a new variation" : instruction);
    setReply(null);
    setResult(null);
    try {
      const response = await fetch("/api/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ loop, instruction }),
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({ error: "Could not reach Claude." }));
        showReply(body.error, [], true);
        return;
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        lines.filter(Boolean).forEach((line) => onEditEvent(JSON.parse(line) as EditEvent));
      }
    } catch {
      showReply("The connection dropped. Your loop is unchanged.", [], true);
    } finally {
      setPreview(null);
      setWriting(null);
      setEditing(null);
    }
  };

  /** Measure, adjust, measure again: the mix engineer hears what each round of moves did. */
  const runMix = async (goal: string, focus?: string) => {
    if (editing || !player.current) return;
    setEditing("the mix");
    setReply(null);
    setResult(null);
    setPlaying(false);
    const engineer = "Mix engineer";
    const rounds: MixRound[] = [];
    let current = loop;
    try {
      let first: Readings | null = null;
      let summary = "";
      for (let round = 1; round <= MAX_ROUNDS; round += 1) {
        setMixStatus(`Measuring every track, pass ${round}`);
        const readings = await player.current.measure(current);
        first ??= readings;
        setMixStatus(`Mix engineer is working, pass ${round}`);
        const response = await fetch("/api/mix", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ loop: current, goal, readings, rounds, focus }),
        });
        const body = await response.json();
        if (!response.ok) {
          setReply({ id: ++replyId.current, text: body.error, ops: [], searches: [], searchFailures: [], failed: true, who: engineer });
          return;
        }
        const plan = body.plan as MixPlan;
        rounds.push({ moves: plan.moves, summary: plan.summary, before: readings });
        current = body.loop as Loop;
        summary = plan.summary;
        setPreview(current);
        if (plan.done || plan.moves.length === 0) break;
      }
      setMixStatus("Checking the result");
      const after = await player.current.measure(current);
      const moves = rounds.reduce((total, round) => total + round.moves.length, 0);
      if (moves) change(current);
      const clashes = (reading: Readings) => findClashes(reading.stems).length;
      setReply({
        id: ++replyId.current,
        text: summary,
        ops: [`${moves} move${moves === 1 ? "" : "s"}`, `${rounds.length} pass${rounds.length === 1 ? "" : "es"}`],
        searches: [],
        searchFailures: [],
        failed: false,
        who: engineer,
        note: first ? `Peak ${first.mix.peakDb} to ${after.mix.peakDb} dB. Clashes ${clashes(first)} to ${clashes(after)}.` : undefined,
      });
    } catch {
      setReply({ id: ++replyId.current, text: "The mix could not be measured. Your mix is unchanged.", ops: [], searches: [], searchFailures: [], failed: true, who: engineer });
    } finally {
      setPreview(null);
      setMixStatus(null);
      setEditing(null);
    }
  };

  const setNotes = (track: string, notes: Note[]) => change(withLayer(loop, track, notes));

  const refreshSaved = () =>
    fetch("/api/loops").then((r) => r.json()).then((body) => setSaved(body.loops)).catch(() => setSaved([]));

  /** Basic local accounts: once signed in, Save and Open use that person's own loops. */
  const authenticate = async (action: "sign-in" | "create") => {
    const response = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...account }),
    }).catch(() => null);
    const body = response ? await response.json().catch(() => ({})) : {};
    if (!response?.ok) {
      setResult({ text: body.error ?? "Could not sign in. Try again.", failed: true });
      return;
    }
    setUser(body.user);
    setSigningIn(false);
    setAccount({ name: "", password: "" });
    setResult({ text: `Signed in as ${body.user}. Save and Open now use your account.` });
    await refreshSaved();
  };

  const signOut = async () => {
    await fetch("/api/auth", { method: "DELETE" }).catch(() => null);
    setUser(null);
    setResult({ text: "Signed out." });
    await refreshSaved();
  };

  const addTrack = () => {
    let number = 1;
    while (findLayer(loop, `track-${number}`)) number += 1;
    change(withLayer(loop, `track-${number}`, [], undefined, `Track ${number}`));
  };

  /** One undo step per slider drag: history is saved as it starts, and the drag updates in place. */
  const beginMixEdit = () => setHistory((past) => [...past.slice(-49), loop]);
  const setTrackMix = (id: string, change: Partial<Mix>) => setLoop(withTrackMix(loop, id, change));
  const setMaster = (change: Partial<Master>) => setLoop(withMaster(loop, change));
  const toggle = (id: string, setting: "muted" | "solo") =>
    change({ ...loop, layers: loop.layers.map((l) => (l.id === id ? { ...l, [setting]: !l[setting] } : l)) });
  const levels = useCallback(() => player.current?.levels() ?? {}, []);

  const rename = (track: string, name: string) =>
    setLoop({ ...loop, layers: loop.layers.map((l) => (l.id === track ? { ...l, name } : l)) });

  const setBars = (bars: Loop["bars"]) => change(resizeLoop(loop, bars));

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

  const shown = preview ?? loop;
  const hasNotes = loop.layers.some((layer) => layer.notes.length > 0);
  const offKey = useMemo(
    () => musicalViolations(loop).filter((v) => v.rule === "out-of-key").length,
    [loop],
  );
  const steps = loop.bars * STEPS_PER_BAR;
  const parts = shown.layers.filter((layer) => layer.kind === "part").map((layer) => layer.id);
  const trackOrder = ["melody", "improv", ...parts, "chords", "bass", "drums"];
  const keyName = `${loop.key.tonic} ${loop.key.mode}`;
  const working = mixStatus ? mixStatus : writing === "search" ? "Claude is searching the web" : writing ? `Claude is writing ${writing}` : editing ? `Claude is working on ${editing}` : loadingSounds ? "Loading instruments" : null;

  const overlay = (track: string) => {
    if (busy?.track !== track) return null;
    return (
      <div className="take" data-phase={busy.phase} role="status">
        {busy.phase === "transcribe" ? (
          <>
            <Sequencer bpm={loop.bpm} />
            <span className="take-label">Finding the notes</span>
          </>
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

  const emptyLane = (track: string) => {
    const kind = trackKind(track);
    const { title, hint, sample } = PROMPTS[kind];
    const action = AI_ACTIONS[kind];
    const layer = findLayer(loop, track);
    return (
      <div className="empty">
        <div className="empty-text"><strong>{title}</strong><span>{hint}</span></div>
        {action ? (
          <button className="plain" disabled={busy !== null || editing !== null} onClick={() => edit(action.instruction)}>{action.label}</button>
        ) : (
          <>
            <button className="plain" disabled={busy !== null} onClick={() => recordLayer(track)}>Record</button>
            {sample ? (
              <button className="plain" disabled={busy !== null} onClick={() => useSample(kind, sample)}>Use sample take</button>
            ) : (
              <button className="plain" disabled={busy !== null || editing !== null} onClick={() => edit(askForPart(layer?.name ?? track, layer?.instrument ?? "piano"))}>Ask Claude</button>
            )}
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
          <button className="play" onClick={togglePlay} disabled={!loop.layers.length || loadingSounds} aria-pressed={playing}>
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
              {([1, 2, 4, 8, 16] as const).map((bars) => (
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
          <div className="segments view-switch" role="group" aria-label="View">
            <button aria-pressed={view === "arrange"} onClick={() => setView("arrange")}>Arrange</button>
            <button aria-pressed={view === "mix"} onClick={() => setView("mix")}>Mixer</button>
          </div>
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

      {view === "mix" ? (
        <Mixer
          loop={view === "mix" ? (preview ?? loop) : loop}
          disabled={editing !== null}
          levels={levels}
          titleOf={(layer) => layer.name ?? `${layer.kind[0].toUpperCase()}${layer.kind.slice(1)}`}
          onBegin={beginMixEdit}
          onMix={setTrackMix}
          onMaster={setMaster}
          onToggle={toggle}
          onImprove={(id, title) => runMix(`Improve the ${title} track.`, id)}
        />
      ) : (
      <section className="timeline" aria-label="Loop">
        <div className="tracks" data-streaming={editing !== null} style={{ "--steps": steps, "--bars": loop.bars, "--middle": trackOrder.length - 2 } as CSSProperties}>
          <div className="ruler-corner" />
          <div className="ruler" aria-hidden="true">
            {Array.from({ length: loop.bars }, (_, bar) => (
              <span key={bar} style={{ left: `${(bar / loop.bars) * 100}%` }}>{bar + 1}</span>
            ))}
          </div>
          {trackOrder.map((id) => {
            const kind = trackKind(id);
            const layer = findLayer(shown, id);
            return (
              <Track
                key={id}
                id={id}
                kind={kind}
                layer={layer}
                bars={loop.bars}
                musicalKey={shown.key}
                disabled={busy !== null}
                empty={emptyLane(id)}
                overlay={overlay(id)}
                onRecord={AI_ACTIONS[kind] ? undefined : () => recordLayer(id)}
                onNotes={(notes) => setNotes(id, notes)}
                onInstrument={(instrument) => layer && change(withLayer(loop, id, layer.notes, instrument))}
                onMute={() => change({ ...loop, layers: loop.layers.map((l) => (l.id === id ? { ...l, muted: !l.muted } : l)) })}
                onClear={() => change({ ...loop, layers: loop.layers.filter((l) => l.id !== id) })}
                onRename={kind === "part" ? (name) => rename(id, name) : undefined}
                volume={layer ? trackMix(shown, layer).gainDb : 0}
                onVolumeBegin={beginMixEdit}
                onVolume={(gainDb) => setTrackMix(id, { gainDb })}
              />
            );
          })}
          <div className="add-track">
            <button className="plain" onClick={addTrack} disabled={loop.layers.length >= MAX_TRACKS}>Add track</button>
          </div>
          <div className="add-track-lane" />
          <div className="playhead-rail" aria-hidden="true">
            <div className="playhead" ref={playhead} />
            {editing && <div className="listening" style={{ "--loop": `${(60 / loop.bpm) * loop.bars * 4}s` } as CSSProperties} />}
          </div>
        </div>
      </section>
      )}

      <footer className="dock">
        {reply && <ClaudeReply key={reply.id} reply={reply} canUndo={history.length > 0} onUndo={undo} onClose={() => setReply(null)} />}
        {signingIn && !user && (
          <form aria-label="Sign in" onSubmit={(event) => {
            event.preventDefault();
            void authenticate("sign-in");
          }}>
            <input aria-label="Name" placeholder="Name" autoComplete="username" value={account.name} onChange={(e) => setAccount({ ...account, name: e.target.value })} />
            <input aria-label="Password" placeholder="Password" type="password" autoComplete="current-password" value={account.password} onChange={(e) => setAccount({ ...account, password: e.target.value })} />
            <button className="plain" disabled={!account.name || !account.password}>Sign in</button>
            <button className="plain" type="button" disabled={!account.name || !account.password} onClick={() => void authenticate("create")}>Create account</button>
            <button className="plain" type="button" onClick={() => setSigningIn(false)}>Cancel</button>
          </form>
        )}
        <form onSubmit={(event) => {
          event.preventDefault();
          if (view === "mix") {
            void runMix(prompt);
            setPrompt("");
          } else {
            void edit(prompt);
          }
        }}>
          <input
            id="edit-prompt"
            aria-label={view === "mix" ? "Ask the mix engineer" : "Describe an edit"}
            placeholder={view === "mix" ? "Ask the mix engineer" : "Describe an edit"}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <button className="plain" disabled={editing !== null || !prompt.trim()}>Apply</button>
          {view === "mix" ? (
            <button className="plain" type="button" disabled={editing !== null || !hasNotes} onClick={() => runMix(AUTO_MIX)}>Auto mix</button>
          ) : (
            <button className="plain" type="button" disabled={editing !== null || !hasNotes} onClick={() => edit(VARIATION)}>New variation</button>
          )}
        </form>
        <div className="dock-line">
          {working && (
            <p className="working" data-testid="working" role="status">
              <Sequencer bpm={loop.bpm} />
              <span>{working}</span>
            </p>
          )}
          <p className="result" data-testid="result" data-failed={result?.failed ?? false} role="status" hidden={working !== null}>
            {result ? (
              <>
                {result.text}
                {canCheck && !result.failed && (
                  <>
                    {" "}
                    <button className="link" disabled={editing !== null} onClick={() => void check()}>Check with Claude</button>
                  </>
                )}
              </>
            ) : null}
          </p>
          {offKey > 0 && <span className="warning" data-testid="key-warning">{offKey} outside {keyName}</span>}
          {!result && !working && !reply && (
            <div className="suggestions">
              {(view === "mix" ? MIX_SUGGESTIONS : SUGGESTIONS).map((text) => (
                <button key={text} className="link" disabled={editing !== null} onClick={() => (view === "mix" ? runMix(text) : edit(text))}>{text}</button>
              ))}
            </div>
          )}
          <span className="engine" data-testid="ai-status">
            {user ? (
              <button className="link" onClick={() => void signOut()} aria-label={`Sign out ${user}`}>{user}, sign out</button>
            ) : (
              <button className="link" onClick={() => setSigningIn(!signingIn)} aria-expanded={signingIn}>Sign in</button>
            )}
            {" \u00b7 "}
            {aiReady ? "Edits by Claude" : "AI edits off: no API key"}
          </span>
        </div>
      </footer>
    </main>
  );
}
