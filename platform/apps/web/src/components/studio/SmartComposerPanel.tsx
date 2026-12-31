"use client";

import { useEffect, useState } from "react";
import { UndoEdit } from "./UndoEdit";

type DiffHunk = {
  index: number;
  start: number;
  stop: number;
  old_text: string;
  new_text: string;
  header: string;
};

type SmartDraftFile = {
  path: string;
  diff: string;
  delete: boolean;
  hunk_count: number;
  hunks: DiffHunk[];
};

type SmartResponse = {
  plan_id: string;
  autonomy_level: number;
  source: string;
  strategy: string;
  template_kind: string;
  iframe_used: boolean;
  goal: string;
  steps: string[];
  tokens_used: number;
  memory_used: boolean;
  warnings: string[];
  files: SmartDraftFile[];
};

type VerifierRuntime = {
  runtime: string;
  available: boolean;
  docker?: boolean;
  node?: boolean;
  tsc?: boolean;
};

export function SmartComposerPanel({
  projectId,
  disabled,
  history = [],
  onApplied,
}: {
  projectId: string;
  disabled: boolean;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  onApplied: (paths: string[]) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [integrateTemplate, setIntegrateTemplate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<SmartResponse | null>(null);
  const [selectedHunks, setSelectedHunks] = useState<Record<string, Set<number>>>({});
  const [undoCheckpoint, setUndoCheckpoint] = useState<string | null>(null);
  const [verifier, setVerifier] = useState<VerifierRuntime | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/studio/agent/verifier-status", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as VerifierRuntime;
        if (!controller.signal.aborted) setVerifier(data);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  function initSelection(files: SmartDraftFile[]) {
    const next: Record<string, Set<number>> = {};
    for (const file of files) {
      next[file.path] = new Set(file.hunks.map((h) => h.index));
    }
    setSelectedHunks(next);
  }

  function toggleHunk(path: string, hunkIndex: number) {
    setSelectedHunks((prev) => {
      const current = new Set(prev[path] ?? []);
      if (current.has(hunkIndex)) current.delete(hunkIndex);
      else current.add(hunkIndex);
      return { ...prev, [path]: current };
    });
  }

  function toggleFile(file: SmartDraftFile, checked: boolean) {
    setSelectedHunks((prev) => ({
      ...prev,
      [file.path]: checked ? new Set(file.hunks.map((h) => h.index)) : new Set(),
    }));
  }

  async function runSmartCompose() {
    if (busy || disabled || prompt.trim().length < 2) return;
    setBusy(true);
    setFailed(false);
    setUndoCheckpoint(null);
    setNotice(integrateTemplate ? "Integrating full-stack features into template…" : "Running LangGraph Composer…");
    try {
      const response = await fetch("/api/studio/agent/compose/smart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          prompt,
          level: 3,
          integrateTemplate,
          history: history.slice(-20).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) })),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setFailed(true);
        setNotice(typeof data?.error === "string" ? data.error : "Smart Compose unavailable.");
        return;
      }
      const typed = data as SmartResponse;
      setDraft(typed);
      initSelection(typed.files);
      const count = typed.files.reduce((sum, f) => sum + f.hunk_count, 0);
      setNotice(
        typed.files.length
          ? `Draft ready via ${typed.source} (${typed.files.length} file(s), ${count} hunk(s)). Review hunks before applying.`
          : "No matching changes proposed.",
      );
    } catch {
      setFailed(true);
      setNotice("Could not reach Smart Composer. Check engine status.");
    } finally {
      setBusy(false);
    }
  }

  async function applySelectedHunks(confirmation?: string) {
    if (!draft || busy || disabled) return;
    const selectedFiles: string[] = [];
    const hunksPayload: Record<string, number[]> = {};
    for (const file of draft.files) {
      const chosen = Array.from(selectedHunks[file.path] ?? []).sort((a, b) => a - b);
      if (chosen.length > 0) {
        selectedFiles.push(file.path);
        hunksPayload[file.path] = chosen;
      }
    }
    if (!selectedFiles.length) return;
    setBusy(true);
    setFailed(false);
    setNotice(`Verifying & applying ${selectedFiles.length} file(s)…`);
    try {
      const response = await fetch("/api/studio/agent/compose/apply-hunks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          planId: draft.plan_id,
          selected: selectedFiles,
          selectedHunks: hunksPayload,
          confirmation,
        }),
      });
      const result = await response.json();
      if (result.status === "interrupt" && Array.isArray(result.warnings)) {
        const text = result.warnings
          .map((w: { file: string; line: number; message: string }) => `${w.file}:${w.line} ${w.message}`)
          .join("\n");
        if (!confirmation && window.confirm(`Security review warning:\n${text}\nApply selected hunks?`)) {
          setBusy(false);
          await applySelectedHunks(result.confirmation);
          return;
        }
        setNotice("Stopped before apply.");
        return;
      }
      if (!response.ok || result.status !== "applied") {
        setFailed(true);
        const msg = result?.error?.message ?? result?.status ?? "Apply failed.";
        setNotice(`Not applied: ${msg}`);
        return;
      }
      setNotice(`Applied ${result.files_changed?.length ?? selectedFiles.length} file(s) with hunk selection.`);
      setUndoCheckpoint(typeof result.undoCheckpoint === "string" ? result.undoCheckpoint : null);
      setDraft(null);
      setSelectedHunks({});
      setPrompt("");
      onApplied(Array.isArray(result.files_changed) ? result.files_changed : selectedFiles);
    } catch {
      setFailed(true);
      setNotice("Apply status unknown. Reload workspace before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function runAutoRepair() {
    if (busy || disabled) return;
    setBusy(true);
    setFailed(false);
    setNotice("Running verification & auto-repair (up to 3 attempts)…");
    try {
      const response = await fetch("/api/studio/agent/compose/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, planId: draft?.plan_id, maxAttempts: 3 }),
      });
      const result = await response.json();
      if (!response.ok) {
        setFailed(true);
        setNotice(result?.error ?? "Auto-repair unavailable.");
        return;
      }
      if (result.status === "passed") {
        setNotice(`Verification passed on ${result.checks?._runtime?.runtime ?? "current"} runtime.`);
        return;
      }
      if (result.status === "repaired" && Array.isArray(result.files) && result.plan_id) {
        setDraft({
          plan_id: result.plan_id,
          autonomy_level: 3,
          source: "auto-repair",
          strategy: "repair-loop",
          template_kind: "current",
          iframe_used: false,
          goal: `Auto-repaired in ${result.attempts} attempt(s)`,
          steps: [],
          tokens_used: 0,
          memory_used: false,
          warnings: [],
          files: result.files,
        });
        initSelection(result.files);
        setNotice(`Auto-repair proposed verified fix (${result.attempts} attempt(s)). Review hunks and apply.`);
        return;
      }
      setFailed(true);
      setNotice(`Auto-repair stopped (${result.status}): ${result?.error?.message ?? "manual review required"}`);
    } catch {
      setFailed(true);
      setNotice("Auto-repair request failed.");
    } finally {
      setBusy(false);
    }
  }

  const totalSelectedHunks = draft
    ? draft.files.reduce((sum, f) => sum + (selectedHunks[f.path]?.size ?? 0), 0)
    : 0;

  return (
    <details style={{ marginTop: 6, maxHeight: "42vh", overflow: "auto" }}>
      <summary style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
        <span>Smart Composer (LangGraph + Hunks)</span>
        {verifier && (
          <span className={`badge ${verifier.available ? "success" : "warn"}`} style={{ fontSize: 10 }}>
            verifier: {verifier.runtime}
          </span>
        )}
      </summary>
      <div style={{ display: "grid", gap: 6, paddingTop: 6 }}>
        <textarea
          aria-label="Smart Composer request"
          placeholder="Multi-file edit, refactor, or single-prompt full-stack integration (HTML/React/Next.js)…"
          rows={2}
          maxLength={8000}
          value={prompt}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
          <label style={{ fontSize: 11, display: "flex", alignItems: "center", gap: 4 }}>
            <input
              type="checkbox"
              checked={integrateTemplate}
              disabled={busy}
              onChange={(e) => setIntegrateTemplate(e.target.checked)}
            />
            Integrate full-stack into template (no iframe)
          </label>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || disabled || prompt.trim().length < 2}
            onClick={() => void runSmartCompose()}
          >
            {busy ? "Working…" : "Preview hunks"}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy || disabled} onClick={() => void runAutoRepair()}>
            Verify &amp; auto-repair
          </button>
        </div>
        {notice && (
          <p role={failed ? "alert" : "status"} style={{ fontSize: 11.5, margin: 0, color: failed ? "#ef4444" : undefined }}>
            {notice}{" "}
            {undoCheckpoint && (
              <UndoEdit
                projectId={projectId}
                checkpointId={undoCheckpoint}
                refresh={() => onApplied([])}
              />
            )}
          </p>
        )}
        {draft && (
          <div style={{ display: "grid", gap: 6, borderTop: "1px solid var(--border)", paddingTop: 6 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, fontSize: 10.5 }}>
              <span className="badge info">source: {draft.source}</span>
              <span className="badge">template: {draft.template_kind}</span>
              <span className="badge">iframe: {draft.iframe_used ? "yes" : "none"}</span>
              {draft.memory_used && <span className="badge success">memory</span>}
              {draft.tokens_used > 0 && <span className="badge">{draft.tokens_used} tok</span>}
            </div>
            {draft.warnings.length > 0 && (
              <div className="studio-banner warn" style={{ fontSize: 11 }}>
                {draft.warnings.slice(0, 3).join(" · ")}
              </div>
            )}
            {draft.files.map((file) => {
              const fileSet = selectedHunks[file.path] ?? new Set<number>();
              const allChecked = fileSet.size === file.hunks.length && file.hunks.length > 0;
              return (
                <div key={file.path} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 6 }}>
                  <label style={{ fontSize: 11.5, fontWeight: 600, display: "flex", gap: 6, alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={allChecked}
                      disabled={busy}
                      onChange={(e) => toggleFile(file, e.target.checked)}
                    />
                    <span className="mono">{file.path}</span>
                    <span className="faint">
                      ({fileSet.size}/{file.hunks.length} hunk{file.hunks.length === 1 ? "" : "s"})
                    </span>
                  </label>
                  {file.hunks.map((hunk) => (
                    <div key={hunk.index} style={{ marginTop: 4, paddingLeft: 12, borderLeft: "2px solid var(--border)" }}>
                      <label style={{ fontSize: 10.5, display: "flex", gap: 5, alignItems: "center" }}>
                        <input
                          type="checkbox"
                          checked={fileSet.has(hunk.index)}
                          disabled={busy}
                          onChange={() => toggleHunk(file.path, hunk.index)}
                        />
                        <span className="mono faint">{hunk.header}</span>
                      </label>
                      <pre style={{ fontSize: 10.5, margin: "2px 0", maxHeight: 110, overflow: "auto" }}>
                        {hunk.old_text && (
                          <span style={{ color: "#ef4444" }}>
                            {hunk.old_text
                              .split("\n")
                              .map((l) => (l ? `- ${l}` : ""))
                              .join("\n")}
                            {"\n"}
                          </span>
                        )}
                        {hunk.new_text && (
                          <span style={{ color: "#16a34a" }}>
                            {hunk.new_text
                              .split("\n")
                              .map((l) => (l ? `+ ${l}` : ""))
                              .join("\n")}
                          </span>
                        )}
                      </pre>
                    </div>
                  ))}
                </div>
              );
            })}
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || disabled || totalSelectedHunks === 0}
                onClick={() => void applySelectedHunks()}
              >
                Apply {totalSelectedHunks} selected hunk{totalSelectedHunks === 1 ? "" : "s"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                onClick={() => {
                  setDraft(null);
                  setSelectedHunks({});
                  setNotice("");
                }}
              >
                Discard
              </button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}

