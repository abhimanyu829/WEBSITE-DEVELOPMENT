"use client";

import { useState, type ChangeEvent } from "react";
import { UndoEdit } from "./UndoEdit";

type PaletteSwatch = {
  hex: string;
  pct: number;
  luminance: number;
  saturation: number;
};

type PixelMatch = {
  similarity: number;
  mae: number;
  rmse: number;
  changed_pixel_pct: number;
  diff_image_base64: string;
  region_scores: Array<{ region: string; similarity: number; mae: number }>;
  palette_delta: Record<string, { current: string; target: string }>;
};

type AnalysisData = {
  width: number;
  height: number;
  theme: string;
  mean_luminance: number;
  palette: PaletteSwatch[];
  regions: {
    header: { hex: string };
    body: { hex: string };
    footer: { hex: string };
  };
  accent: { hex: string };
};

type AnalyzeResponse = {
  vision_source: string;
  vision_note?: string | null;
  render_source: string;
  analysis: AnalysisData;
  pixel_match: PixelMatch;
  llm_guidance?: { summary?: string; changes?: string[] } | null;
};

type DraftFile = {
  path: string;
  diff: string;
  delete: boolean;
  hunk_count: number;
};

type ApplyResponse = {
  plan_id: string;
  vision_source: string;
  vision_note?: string | null;
  render_source: string;
  applied_colors: Record<string, string>;
  before_match: PixelMatch;
  after_match: PixelMatch;
  similarity_delta: number;
  files: DraftFile[];
};

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 256 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

function readAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read text file."));
    reader.readAsText(file);
  });
}

export function ImageAnalyzerPanel({
  projectId,
  disabled,
  onApplied,
}: {
  projectId: string;
  disabled: boolean;
  onApplied: (paths: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [screenshotUri, setScreenshotUri] = useState("");
  const [screenshotName, setScreenshotName] = useState("");
  const [contentFiles, setContentFiles] = useState<Array<{ name: string; content: string }>>([]);
  const [prompt, setPrompt] = useState("");
  const [applyHeader, setApplyHeader] = useState(true);
  const [applyBackground, setApplyBackground] = useState(true);
  const [applyAccent, setApplyAccent] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [analysis, setAnalysis] = useState<AnalyzeResponse | null>(null);
  const [applyResult, setApplyResult] = useState<ApplyResponse | null>(null);
  const [undoCheckpoint, setUndoCheckpoint] = useState<string | null>(null);

  async function onPickScreenshot(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setFailed(true);
      setNotice("Screenshot exceeds 8 MB limit.");
      return;
    }
    try {
      const uri = await readAsDataUrl(file);
      setScreenshotUri(uri);
      setScreenshotName(file.name);
      setAnalysis(null);
      setApplyResult(null);
      setNotice("");
      setFailed(false);
    } catch {
      setFailed(true);
      setNotice("Failed to read screenshot.");
    }
  }

  async function onPickContentFiles(e: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []).slice(0, 8);
    const loaded: Array<{ name: string; content: string }> = [];
    for (const file of picked) {
      if (file.size > MAX_TEXT_BYTES) continue;
      const content = await readAsText(file).catch(() => null);
      if (content !== null) loaded.push({ name: file.name, content });
    }
    setContentFiles(loaded);
  }

  async function handleAnalyze() {
    if (!screenshotUri) return;
    setBusy(true);
    setFailed(false);
    setNotice("");
    try {
      const res = await fetch("/api/studio/agent/vision/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, imageBase64: screenshotUri, prompt, useLlm: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Analysis failed.");
      setAnalysis(data as AnalyzeResponse);
      setNotice(
        `Match ${data.pixel_match.similarity}% · ${data.vision_source}${data.vision_note ? ` (${data.vision_note})` : ""}`,
      );
    } catch (err) {
      setFailed(true);
      setNotice(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePreviewApply() {
    if (!screenshotUri) return;
    setBusy(true);
    setFailed(false);
    setNotice("");
    try {
      const res = await fetch("/api/studio/agent/vision/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          imageBase64: screenshotUri,
          prompt,
          applyHeader,
          applyBackground,
          applyAccent,
          contentFiles,
          useLlm: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not prepare visual changes.");
      setApplyResult(data as ApplyResponse);
      const delta = Number(data.similarity_delta ?? 0);
      setNotice(
        `Draft ready (${data.files.length} file(s)) · Pixel match ${data.before_match.similarity}% → ${data.after_match.similarity}% (${delta >= 0 ? "+" : ""}${delta}%)`,
      );
    } catch (err) {
      setFailed(true);
      setNotice(err instanceof Error ? err.message : "Visual apply failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCommit() {
    if (!applyResult?.plan_id) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/studio/agent/compose/apply-hunks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          planId: applyResult.plan_id,
          level: 3,
          selectedFiles: applyResult.files.map((f) => f.path),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to apply edits.");
      if (data.checkpoint_id) setUndoCheckpoint(String(data.checkpoint_id));
      const paths = applyResult.files.map((f) => f.path);
      setNotice(`Applied visual changes to ${paths.length} file(s).`);
      setApplyResult(null);
      onApplied(paths);
    } catch (err) {
      setFailed(true);
      setNotice(err instanceof Error ? err.message : "Commit failed.");
    } finally {
      setBusy(false);
    }
  }

  const activeMatch = applyResult?.after_match ?? analysis?.pixel_match;

  return (
    <div style={{ border: "1px solid rgba(255,255,255,0.12)", borderRadius: 10, padding: 8, marginBottom: 8, background: "rgba(255,255,255,0.03)" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          style={{ background: "transparent", border: 0, color: "#e2e8f0", fontSize: 12, fontWeight: 600, cursor: "pointer", padding: 0 }}
        >
          {open ? "▾" : "▸"} Screenshot / Pixel Analyzer &amp; File Drop
        </button>
        {undoCheckpoint ? <UndoEdit projectId={projectId} checkpointId={undoCheckpoint} refresh={() => { setUndoCheckpoint(null); onApplied([]); }} /> : null}
      </div>

      {open ? (
        <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 8, fontSize: 12, color: "#cbd5e1" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <label style={{ cursor: "pointer", padding: "4px 8px", borderRadius: 6, border: "1px solid rgba(16,185,129,0.5)", color: "#6ee7b7" }}>
              Upload Screenshot
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={onPickScreenshot} style={{ display: "none" }} disabled={disabled || busy} />
            </label>
            <label style={{ cursor: "pointer", padding: "4px 8px", borderRadius: 6, border: "1px solid rgba(148,163,184,0.35)", color: "#cbd5e1" }}>
              Attach Content Files
              <input type="file" multiple accept=".txt,.md,.json,.csv,.html,.htm,.css,.scss,.js,.mjs,.ts,.tsx,.jsx,.svg" onChange={onPickContentFiles} style={{ display: "none" }} disabled={disabled || busy} />
            </label>
            {screenshotName ? <span style={{ opacity: 0.8 }}>{screenshotName}</span> : null}
            {contentFiles.length > 0 ? <span style={{ color: "#93c5fd" }}>{contentFiles.length} file(s)</span> : null}
          </div>

          {screenshotUri ? (
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
              <img src={screenshotUri} alt="Target screenshot" style={{ maxWidth: 140, maxHeight: 90, borderRadius: 6, border: "1px solid rgba(255,255,255,0.15)" }} />
              {activeMatch?.diff_image_base64 ? (
                <img src={activeMatch.diff_image_base64} alt="Pixel diff heatmap" style={{ maxWidth: 140, maxHeight: 90, borderRadius: 6, border: "1px solid rgba(236,72,153,0.45)" }} />
              ) : null}
            </div>
          ) : null}

          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Optional note (e.g. match header and background from screenshot)..."
            style={{ width: "100%", padding: "6px 8px", borderRadius: 6, border: "1px solid rgba(255,255,255,0.15)", background: "rgba(0,0,0,0.3)", color: "#f8fafc", fontSize: 12 }}
            disabled={disabled || busy}
          />

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
            <label><input type="checkbox" checked={applyHeader} onChange={(e) => setApplyHeader(e.target.checked)} /> Header</label>
            <label><input type="checkbox" checked={applyBackground} onChange={(e) => setApplyBackground(e.target.checked)} /> Background</label>
            <label><input type="checkbox" checked={applyAccent} onChange={(e) => setApplyAccent(e.target.checked)} /> Accent</label>
            <button type="button" onClick={handleAnalyze} disabled={disabled || busy || !screenshotUri} style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid rgba(148,163,184,0.4)", background: "rgba(30,41,59,0.8)", color: "#f8fafc", cursor: "pointer" }}>
              {busy ? "Working..." : "Analyze Pixels"}
            </button>
            <button type="button" onClick={handlePreviewApply} disabled={disabled || busy || !screenshotUri} style={{ padding: "4px 10px", borderRadius: 6, border: 0, background: "#10b981", color: "#0b1220", fontWeight: 600, cursor: "pointer" }}>
              Match &amp; Draft Changes
            </button>
            {applyResult?.files.length ? (
              <button type="button" onClick={handleCommit} disabled={disabled || busy} style={{ padding: "4px 10px", borderRadius: 6, border: 0, background: "#38bdf8", color: "#0b1220", fontWeight: 600, cursor: "pointer" }}>
                Apply {applyResult.files.length} File(s)
              </button>
            ) : null}
          </div>

          {analysis ? (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <span>{analysis.analysis.theme} · {analysis.analysis.width}×{analysis.analysis.height}</span>
              {analysis.analysis.palette.slice(0, 5).map((sw) => (
                <span key={sw.hex} title={`${sw.hex} (${sw.pct}%)`} style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 11, background: "rgba(0,0,0,0.25)", padding: "1px 5px", borderRadius: 4 }}>
                  <span style={{ width: 9, height: 9, borderRadius: 2, background: sw.hex, display: "inline-block", border: "1px solid rgba(255,255,255,0.25)" }} />
                  {sw.hex}
                </span>
              ))}
            </div>
          ) : null}

          {notice ? <div style={{ color: failed ? "#fda4af" : "#6ee7b7", fontSize: 11 }}>{notice}</div> : null}
          <ImageReplaceSection
            projectId={projectId}
            disabled={disabled || busy}
            onApplied={(paths, checkpointId) => {
              if (checkpointId) setUndoCheckpoint(checkpointId);
              onApplied(paths);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

type DiscoveredImage = {
  src: string;
  label: string;
  kind: string;
  alt: string;
  files: string[];
  occurrences: number;
  match_pct?: number | null;
  compared?: boolean;
};

function ImageReplaceSection({
  projectId,
  disabled,
  onApplied,
}: {
  projectId: string;
  disabled: boolean;
  onApplied: (paths: string[], checkpointId?: string) => void;
}) {
  const [queryUri, setQueryUri] = useState("");
  const [replacementUri, setReplacementUri] = useState("");
  const [replacementName, setReplacementName] = useState("");
  const [imgPrompt, setImgPrompt] = useState("");
  const [matches, setMatches] = useState<DiscoveredImage[]>([]);
  const [selectedSrc, setSelectedSrc] = useState("");
  const [draftPlanId, setDraftPlanId] = useState("");
  const [draftFiles, setDraftFiles] = useState<DraftFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [isErr, setIsErr] = useState(false);

  async function onPickQuery(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || file.size > MAX_UPLOAD_BYTES) return;
    setQueryUri(await readAsDataUrl(file));
    setMsg("");
    setIsErr(false);
  }

  async function onPickReplacement(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || file.size > MAX_UPLOAD_BYTES) return;
    setReplacementUri(await readAsDataUrl(file));
    setReplacementName(file.name);
    setMsg("");
    setIsErr(false);
  }

  async function handleFindImages() {
    setBusy(true);
    setIsErr(false);
    setMsg("");
    try {
      const res = await fetch("/api/studio/agent/vision/find-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          queryImageBase64: queryUri || undefined,
          fetchRemote: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to search template images.");
      const list = (data.matches ?? []) as DiscoveredImage[];
      setMatches(list);
      const top = list[0];
      if (top?.src) setSelectedSrc(top.src);
      setMsg(
        top
          ? `Found ${data.total_images} template image(s). Top: ${top.label}${top.match_pct != null ? ` (${top.match_pct}%)` : ""}`
          : "No template images found.",
      );
    } catch (err) {
      setIsErr(true);
      setMsg(err instanceof Error ? err.message : "Image search failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDraftReplace() {
    if (!selectedSrc) return;
    setBusy(true);
    setIsErr(false);
    setMsg("");
    try {
      const res = await fetch("/api/studio/agent/vision/replace-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          targetSrc: selectedSrc,
          replacementImageBase64: replacementUri || undefined,
          prompt: imgPrompt,
          level: 3,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not prepare image edit.");
      const files = (data.files ?? []) as DraftFile[];
      setDraftPlanId(String(data.plan_id ?? ""));
      setDraftFiles(files);
      setMsg(
        data.meta?.action === "replace"
          ? `Ready to replace ${data.meta.replaced_occurrences} occurrence(s) across ${files.length} file(s).`
          : `Ready to apply image style edit to ${files.length} file(s).`,
      );
    } catch (err) {
      setIsErr(true);
      setMsg(err instanceof Error ? err.message : "Image replace draft failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitReplace() {
    if (!draftPlanId || !draftFiles.length) return;
    setBusy(true);
    setIsErr(false);
    try {
      const res = await fetch("/api/studio/agent/compose/apply-hunks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          planId: draftPlanId,
          level: 3,
          selectedFiles: draftFiles.map((f) => f.path),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to apply image edit.");
      const paths = draftFiles.map((f) => f.path);
      setDraftPlanId("");
      setDraftFiles([]);
      setMsg(`Updated ${paths.length} file(s).`);
      onApplied(paths, data.checkpoint_id ? String(data.checkpoint_id) : undefined);
    } catch (err) {
      setIsErr(true);
      setMsg(err instanceof Error ? err.message : "Apply failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: 8, marginTop: 4, display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ fontWeight: 600, color: "#e2e8f0", fontSize: 11 }}>
        Find &amp; Replace Template Image (Image-to-Image / Prompt)
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ cursor: "pointer", padding: "3px 7px", borderRadius: 6, border: "1px solid rgba(56,189,248,0.45)", color: "#7dd3fc", fontSize: 11 }}>
          1. Screenshot to Find
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={onPickQuery} style={{ display: "none" }} disabled={disabled || busy} />
        </label>
        <label style={{ cursor: "pointer", padding: "3px 7px", borderRadius: 6, border: "1px solid rgba(16,185,129,0.45)", color: "#6ee7b7", fontSize: 11 }}>
          2. New Replacement Image
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={onPickReplacement} style={{ display: "none" }} disabled={disabled || busy} />
        </label>
        <button type="button" onClick={handleFindImages} disabled={disabled || busy} style={{ padding: "3px 8px", borderRadius: 6, border: "1px solid rgba(148,163,184,0.4)", background: "rgba(30,41,59,0.8)", color: "#f8fafc", cursor: "pointer", fontSize: 11 }}>
          {busy ? "Searching..." : "Find in Template"}
        </button>
        {replacementName ? <span style={{ fontSize: 10, opacity: 0.8 }}>→ {replacementName}</span> : null}
      </div>

      {matches.length > 0 ? (
        <div style={{ maxHeight: 110, overflowY: "auto", display: "flex", flexDirection: "column", gap: 3 }}>
          {matches.slice(0, 8).map((m) => (
            <label key={m.src} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, padding: "2px 4px", borderRadius: 4, background: selectedSrc === m.src ? "rgba(56,189,248,0.16)" : "rgba(0,0,0,0.2)", cursor: "pointer" }}>
              <input type="radio" name={`tpl-img-${projectId}`} checked={selectedSrc === m.src} onChange={() => setSelectedSrc(m.src)} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
                {m.alt || m.label}
              </span>
              <span style={{ opacity: 0.75 }}>{m.occurrences}×</span>
              {m.match_pct != null ? <span style={{ color: "#6ee7b7", fontWeight: 600 }}>{m.match_pct}%</span> : null}
            </label>
          ))}
        </div>
      ) : null}

      <input
        value={imgPrompt}
        onChange={(e) => setImgPrompt(e.target.value)}
        placeholder="Prompt for matched image (e.g. rounded, grayscale, shadow, hide, or replace with uploaded image)..."
        style={{ width: "100%", padding: "5px 8px", borderRadius: 6, border: "1px solid rgba(255,255,255,0.15)", background: "rgba(0,0,0,0.3)", color: "#f8fafc", fontSize: 11 }}
        disabled={disabled || busy}
      />

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <button type="button" onClick={handleDraftReplace} disabled={disabled || busy || !selectedSrc} style={{ padding: "3px 9px", borderRadius: 6, border: 0, background: "#f59e0b", color: "#0b1220", fontWeight: 600, cursor: "pointer", fontSize: 11 }}>
          {replacementUri ? "Draft Image Replace" : "Draft Image Edit"}
        </button>
        {draftFiles.length > 0 ? (
          <button type="button" onClick={handleCommitReplace} disabled={disabled || busy} style={{ padding: "3px 9px", borderRadius: 6, border: 0, background: "#38bdf8", color: "#0b1220", fontWeight: 600, cursor: "pointer", fontSize: 11 }}>
            Apply {draftFiles.length} File(s)
          </button>
        ) : null}
      </div>

      {msg ? <div style={{ color: isErr ? "#fda4af" : "#7dd3fc", fontSize: 11 }}>{msg}</div> : null}
    </div>
  );
}

