"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

const STEPS = 16;
const SECONDS_ON_SCREEN = 14;

export interface Reply {
  id: number;
  text: string;
  ops: string[];
  searches: string[];
  searchFailures: string[];
  failed: boolean;
  who?: string;
  note?: string;
}

interface Props {
  reply: Reply;
  canUndo: boolean;
  onUndo: () => void;
  onClose: () => void;
}

/** Claude's answer. It counts down in sixteen steps, and hovering it keeps it on screen. */
export function ClaudeReply({ reply, canUndo, onUndo, onClose }: Props) {
  const [held, setHeld] = useState(reply.failed);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => close.current(), SECONDS_ON_SCREEN * 1000);
    return () => clearTimeout(timer);
  }, [held]);

  return (
    <aside
      key={reply.id}
      className="reply"
      data-testid="reply"
      data-failed={reply.failed}
      data-held={held}
      role="status"
      onMouseEnter={() => setHeld(true)}
      style={{ "--on-screen": `${SECONDS_ON_SCREEN}s` } as CSSProperties}
    >
      <header>
        <span className="reply-who">{reply.failed ? `${reply.who ?? "Claude"} could not do that` : (reply.who ?? "Claude")}</span>
        <button className="reply-close" aria-label="Close Claude's reply" onClick={onClose}>×</button>
      </header>
      <p>{reply.text}</p>
      {reply.note && <p className="reply-searched">{reply.note}</p>}
      {reply.searches.length > 0 && (
        <p className="reply-searched">Searched the web for {reply.searches.join(", ")}</p>
      )}
      {reply.searchFailures.length > 0 && (
        <p className="reply-searched">Web search failed: {reply.searchFailures.join(", ")}</p>
      )}
      {(reply.ops.length > 0 || canUndo) && (
        <footer>
          {reply.ops.map((op) => <code key={op}>{op}</code>)}
          {canUndo && !reply.failed && (
            <button className="reply-undo" onClick={() => { onUndo(); onClose(); }}>Undo</button>
          )}
        </footer>
      )}
      {!reply.failed && (
        <div className="reply-time" aria-hidden="true">
          {Array.from({ length: STEPS }, (_, step) => (
            <i key={step} style={{ animationDelay: `${((STEPS - 1 - step) / STEPS) * SECONDS_ON_SCREEN}s` }} />
          ))}
        </div>
      )}
    </aside>
  );
}
