"use client";

import { useEffect, useRef, useState } from "react";

export function InlineBuffer({ projectId, path, initial, review }: {
  projectId: string; path: string; initial: string; review: (text: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [ghost, setGhost] = useState("");
  const [at, setAt] = useState(0);
  const mirror = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  function cancel() {
    window.clearTimeout(timer.current);
    request.current?.abort();
  }
  useEffect(() => () => cancel(), []);
  function change(text: string, cursor: number) {
    cancel(); setValue(text); setGhost("");
    setAt(cursor);
    if (cursor < 4 || !text.trim()) return;
    const controller = new AbortController();
    request.current = controller;
    timer.current = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/studio/agent/complete", { method: "POST", signal: controller.signal,
          headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, file_path: path, prefix: text.slice(0, cursor), suffix: text.slice(cursor, cursor + 2000) }) });
        if (!response.ok) return;
        const suggestion = await response.json();
        if (!controller.signal.aborted && typeof suggestion.completion === "string" && text.length + suggestion.completion.length <= 7900) setGhost(suggestion.completion);
      } catch { /* Completion is optional. Never interrupt typing. */ }
    }, 300);
  }
  const style = { width: "100%", height: 180, font: "13px/20px monospace", padding: 8, margin: 0, border: 0, whiteSpace: "pre" as const, tabSize: 2, boxSizing: "border-box" as const };
  return <div><div style={{position: "relative"}}>
    <div aria-hidden="true" ref={mirror} style={{...style, position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden", color: ghost ? "inherit" : "transparent", background: "transparent"}}>
      {value.slice(0, at)}<span style={{ color: "var(--muted)" }}>{ghost}</span>{value.slice(at)}
    </div>
    <textarea aria-label="Edit selected code" value={value} rows={5} maxLength={7900} spellCheck={false}
      style={{...style, position: "relative", resize: "none", background: "transparent", color: ghost ? "transparent" : "inherit", caretColor: "var(--text, currentColor)"}}
      onScroll={e => { if (mirror.current) { mirror.current.scrollLeft = e.currentTarget.scrollLeft; mirror.current.scrollTop = e.currentTarget.scrollTop; } }}
      onSelect={e => { if (e.currentTarget.selectionStart !== at) { cancel(); setGhost(""); } }}
      onChange={e => change(e.target.value, e.target.selectionStart)}
      onBlur={() => { cancel(); setGhost(""); }}
      onKeyDown={e => {
        if (e.key === "Escape") { e.stopPropagation(); cancel(); setGhost(""); return; }
        if (!ghost || e.currentTarget.selectionStart !== at || e.currentTarget.selectionEnd !== at) return;
        const word = (e.ctrlKey || e.metaKey) && e.key === "ArrowRight";
        if (!word && e.key !== "Tab") return;
        e.preventDefault();
        const piece = word ? ghost.match(/^\s*\S+/)?.[0] ?? ghost : ghost;
        const input = e.currentTarget;
        const next = at + piece.length;
        setValue(value.slice(0, at) + piece + value.slice(at)); setAt(next); setGhost(ghost.slice(piece.length));
        requestAnimationFrame(() => input.setSelectionRange(next, next));
      }} />
    </div>
    {ghost && <small aria-live="polite" className="faint">Tab: {ghost}</small>}
    <button type="button" className="btn btn-sm" disabled={!value.trim() || value === initial || value.length > 7900} onClick={() => review(value)}>Use replacement</button>
  </div>;
}