"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Monitor, RefreshCw, RotateCcw, Smartphone, Tablet, TriangleAlert } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

interface PreviewSessionView {
  id: string;
  streamUrl: string;
  browserState: string;
  viewport: { name: string; width: number; height: number };
  expiresAt: string;
}

const VIEWPORTS = [
  { key: "desktop", label: "Desktop", icon: Monitor },
  { key: "tablet", label: "Tablet", icon: Tablet },
  { key: "mobile", label: "Mobile", icon: Smartphone },
];

export function StudioPreviewPane({ editorSessionId, initialViewport = "desktop", fullScreen = false }: { editorSessionId: string; initialViewport?: string; fullScreen?: boolean }) {
  const [preview, setPreview] = useState<PreviewSessionView | null>(null);
  const [viewport, setViewport] = useState(initialViewport);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [configured, setConfigured] = useState(true);
  const frameRef = useRef<HTMLDivElement | null>(null);

  const startPreview = useCallback(async (vp: string) => {
    setBusy("start");
    setError(null);
    const result = await apiRequest<{ session: PreviewSessionView }>("/api/editor/preview/sessions", { method: "POST", body: { editorSessionId, viewport: vp } });
    if (!result.ok || !result.data?.session) {
      if (result.code === "PREVIEW_NOT_CONFIGURED") setConfigured(false);
      else setError(result.error ?? "Could not start the isolated preview.");
      setBusy(null);
      return;
    }
    setConfigured(true);
    setPreview(result.data.session);
    setBusy(null);
  }, [editorSessionId]);

  useEffect(() => {
    void startPreview(initialViewport);
    return () => {
      // Best-effort close when leaving the page; server cleanup also expires sessions.
    };
  }, [initialViewport, startPreview]);

  async function changeViewport(next: string) {
    setViewport(next);
    if (!preview) return;
    setBusy(`vp:${next}`);
    const result = await apiRequest<{ session: { viewport: { name: string; width: number; height: number } } }>(`/api/editor/preview/sessions/${preview.id}/viewport`, { method: "POST", body: { viewport: next } });
    if (!result.ok) setError(result.error ?? "Could not resize the remote browser.");
    else if (result.data?.session) setPreview((prev) => (prev ? { ...prev, viewport: { ...prev.viewport, ...result.data!.session.viewport } } : prev));
    setBusy(null);
  }

  async function refresh() {
    if (!preview) return;
    setBusy("refresh");
    setError(null);
    const result = await apiRequest(`/api/editor/preview/sessions/${preview.id}/refresh`, { method: "POST" });
    if (!result.ok) setError(result.error ?? "Preview refresh failed.");
    setBusy(null);
  }

  async function relayInput(event: { type: "click"; x: number; y: number } | { type: "scroll"; deltaY: number } | { type: "key"; key: string }) {
    if (!preview) return;
    await apiRequest(`/api/editor/preview/sessions/${preview.id}/input`, { method: "POST", body: { event } }).catch(() => undefined);
  }

  function handleOverlayClick(event: React.MouseEvent<HTMLDivElement>) {
    if (!preview || !frameRef.current) return;
    const rect = frameRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.round(((event.clientX - rect.left) / rect.width) * preview.viewport.width));
    const y = Math.max(0, Math.round(((event.clientY - rect.top) / rect.height) * preview.viewport.height));
    void relayInput({ type: "click", x, y });
  }

  if (!configured) {
    return (
      <div className="glass-card" style={{ display: "grid", gap: 10 }}>
        <div className="alert info"><TriangleAlert size={15} /> <span><strong>Remote preview streaming is not configured.</strong> Add <code>PREVIEW_STREAM_PROVIDER_URL</code> and <code>PREVIEW_STREAM_PROVIDER_TOKEN</code> to enable the isolated video-streamed preview. Project source is never rendered in your browser.</span></div>
        <div><button type="button" className="btn btn-soft btn-sm" onClick={() => void startPreview(viewport)} disabled={busy !== null}>{busy === "start" ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} Retry preview</button></div>
      </div>
    );
  }

  return (
    <div className="glass-card" style={{ display: "grid", gap: 10, height: fullScreen ? "calc(100vh - 140px)" : "auto" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {VIEWPORTS.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.key} type="button" className={`btn btn-sm ${viewport === item.key ? "btn-primary" : "btn-ghost"}`} onClick={() => void changeViewport(item.key)} disabled={busy !== null}>
                {busy === `vp:${item.key}` ? <Loader2 size={13} className="spin" /> : <Icon size={13} />} {item.label}
              </button>
            );
          })}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {preview && <span className={`badge ${preview.browserState === "running" ? "success" : preview.browserState === "failed" ? "danger" : "warn"}`}>Preview {preview.browserState}</span>}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void refresh()} disabled={busy !== null || !preview}>{busy === "refresh" ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Reload</button>
        </div>
      </div>
      {error && (
        <div className="alert error">
          <TriangleAlert size={15} /> <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void startPreview(viewport)}>Reconnect</button>
        </div>
      )}
      <div style={{ position: "relative", flex: 1, minHeight: fullScreen ? 480 : 420, borderRadius: 14, overflow: "hidden", background: "rgba(0,0,0,.35)", display: "grid", placeItems: "center" }}>
        {busy === "start" || !preview ? (
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}><Loader2 size={16} className="spin" /> Starting isolated preview...</div>
        ) : (
          <>
            {/* The iframe only loads the opaque Phase 29 stream URL; source/build output never reaches this browser. */}
            <iframe
              key={`${preview.id}:${preview.viewport.name}`}
              title="Isolated website preview stream"
              src={preview.streamUrl}
              sandbox=""
              referrerPolicy="no-referrer"
              style={{ width: "100%", height: "100%", border: 0, background: "#0b0c10" }}
              onLoad={() => undefined}
            />
            <div
              ref={frameRef}
              onClick={handleOverlayClick}
              onWheel={(event) => { event.preventDefault(); void relayInput({ type: "scroll", deltaY: Math.round(event.deltaY) }); }}
              tabIndex={0}
              onKeyDown={(event) => { if (event.key.length === 1 || ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) void relayInput({ type: "key", key: event.key }); }}
              aria-label="Preview interaction layer"
              style={{ position: "absolute", inset: 0, cursor: "crosshair", outline: "none" }}
            />
            {preview.browserState === "failed" && (
              <div className="alert error" style={{ position: "absolute", inset: "auto 16px 16px 16px" }}>Preview stream failed. <button type="button" className="btn btn-ghost btn-sm" onClick={() => void startPreview(viewport)}>Retry</button></div>
            )}
          </>
        )}
      </div>
      <div className="faint" style={{ fontSize: 11 }}>Remote browser renders {preview ? `${preview.viewport.width}x${preview.viewport.height}` : viewport} and streams frames only. Input events are relayed to the isolated browser.</div>
    </div>
  );
}
