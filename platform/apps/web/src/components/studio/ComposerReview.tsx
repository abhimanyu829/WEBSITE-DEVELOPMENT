"use client";

import { useEffect, useRef, useState } from "react";
import { InlineBuffer } from "./InlineBuffer";

type Draft = { path: string; diff: string; hunk_count: number };

export function ComposerReview({ projectId, disabled, onApplied, selection, element }: { projectId: string; disabled: boolean; onApplied: (paths: string[]) => void;
  element?: { tag: string; text: string };
  selection?: {file_path: string; line_start: number; line_end: number; current_content: string} }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [planId, setPlanId] = useState("");
  const [level, setLevel] = useState(3);
  const [policy, setPolicy] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/studio/agent/autonomy", { method: "POST", signal: controller.signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) })
      .then(async response => {
        if (!response.ok) return;
        const saved = await response.json();
        if (!controller.signal.aborted) {
          setPolicy(saved.level);
          setLevel(v => Math.min(v, saved.level));
        }
      }).catch(() => undefined);
    return () => controller.abort();
  }, [projectId]);
  async function savePolicy() {
    if (!window.confirm(`Set workspace autonomy to ${level}? Levels 1 and 2 restrict direct chat edits and terminal access. Levels 4 and 5 permit automatic application when explicitly selected.`)) return;
    setBusy(true);
    try {
      const response = await fetch("/api/studio/agent/autonomy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, level }) });
      if (!response.ok) throw new Error();
      setPolicy((await response.json()).level); setNotice("Workspace policy saved.");
    } catch { setNotice("Workspace policy unchanged. Check access or sync the workspace."); }
    finally { setBusy(false); }
  }
  const suggestOnly = level === 1;
  const [failed, setFailed] = useState(false);
  const [errorId, setErrorId] = useState("");
  const [retryCommand, setRetryCommand] = useState<string[] | null>(null);
  async function runCheck(command: string[]) {
    setBusy(true); setNotice(`Running ${command.join(" ")}…`); setErrorId(""); setFailed(false);
    try {
      const response = await fetch(`/api/studio/terminal/${encodeURIComponent(projectId)}/run`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command, timeoutMs: 60000 }),
      });
      const { data } = await response.json();
      if (!response.ok || typeof data?.exit_code !== "number") throw new Error();
      if (data.exit_code === 0) {
        setRetryCommand(null); setNotice(`${command.join(" ")} exited 0.`);
      } else {
        setRetryCommand(command); setErrorId(data.error_id ?? ""); setFailed(true);
        setNotice(`${command.join(" ")} exited ${data.exit_code}. ${data.error_id ? `${data.error.file}:${data.error.line} ${data.error.code}` : "No safe source location found."}`);
      }
    } catch { setFailed(true); setNotice("Command unavailable. Check workspace policy and sandbox status."); }
    finally { setBusy(false); }
  }
  async function diagnose(action: "explain" | "fix") {
    setBusy(true);
    try {
      const response = await fetch("/api/studio/agent/diagnostic", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, errorId, action }) });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (action === "explain") return setNotice(result.explanation);
      setFiles(result.files); setPlanId(result.plan_id); setExcluded(new Set()); setFailed(false); setErrorId("");
      setNotice("Repair proposed. Review and apply to rerun checks.");
    } catch { setNotice("No safe suggestion available. Recheck the original diff or generate a new draft."); }
    finally { setBusy(false); }
  }
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [files, setFiles] = useState<Draft[]>([]);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());

  async function preview() {
    if (busy || disabled || prompt.trim().length < 2) return;
    setRetryCommand(null);
    setBusy(true);
    setFailed(false);
    setErrorId("");
    setPlanId("");
    setFiles([]);
    setExcluded(new Set());
    setNotice("Preparing preview…");
    try {
      const response = await fetch("/api/studio/agent/compose", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, prompt, selection, suggestOnly, element, level }),
      });
      if (!response.ok) {
        const { error } = await response.json();
        setFailed(true); setNotice(typeof error === "string" ? error : "Preview unavailable. Check project access.");
        return;
      }
      const data: { plan_id: string; files: Draft[]; autonomy_level: number } = await response.json();
      setPlanId(data.autonomy_level === 1 ? "" : data.plan_id);
      if (data.autonomy_level < level) setLevel(data.autonomy_level);
      setNotice(data.files.length ? "Review before applying. No changes yet." : "No matching edits found.");
      setFiles(data.files);
      if (data.files.length && data.autonomy_level >= 4) await apply(data.plan_id, data.files, data.autonomy_level === 5 ? 3 : 0);
    } catch {
      setNotice("Could not prepare a draft. Check workspace sync or try a smaller rename.");
    } finally {
      setBusy(false);
    }
  }

  const selected = files.filter((_, index) => !excluded.has(index));
  const patch = selected.map(file => file.diff).join("");
  async function apply(id = planId, chosen = selected, retries = 0, confirmation?: string): Promise<void> {
    if (busy || disabled || suggestOnly || !id || !chosen.length) return;
    dialog.current?.close();
    setBusy(true);
    setNotice("Backing up and verifying selected changes before publishing…");
    setPlanId("");
    try {
      const response = await fetch("/api/studio/agent/compose/apply", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, planId: id, selected: chosen.map(f => f.path), confirmation }),
      });
      const result = await response.json();
      if (result.status === "interrupt") {
        const warnings = result.warnings.map((item: {file: string; line: number; message: string}) => `${item.file}:${item.line} ${item.message}`).join("\n");
        if (!confirmation && window.confirm(`Security review required:\n${warnings}\nContinue with these exact changes?`)) {
          await apply(id, chosen, retries, result.confirmation);
        } else {
          setNotice("Stopped before writing. Review the warnings and generate a new proposal.");
        }
        return;
      }
      if (result.status === "rolled_back") {
        if (retries && result.error_id && result.error?.file && ["typescript", "build", "tests"].includes(result.error.check)) {
          setNotice(`Repairing ${result.error.check} error · attempt ${4 - retries}/3`);
          const repair = await fetch("/api/studio/agent/diagnostic", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId, errorId: result.error_id, action: "fix" }) }).then(async r => r.ok ? r.json() : null).catch(() => null);
          if (repair?.plan_id && repair.files.length === chosen.length && chosen.every(f => repair.files.some((r: Draft) => r.path === f.path))) {
            setFiles(repair.files);
            await apply(repair.plan_id, repair.files, retries - 1);
            return;
          }
        }
        setErrorId(result.error_id ?? "");
        const { check, file, line, code, message } = result.error;
        setFailed(true);
        setNotice(`Verification failed. Staged changes discarded. ${[check, file, line, code, message].filter(Boolean).join(" · ")}`);
      } else if (response.ok && result.status === "applied") {
        const checks = Object.entries(result.verification as Record<string, {status: string}>).map(([k,v]) => `${k}: ${v.status}`).join(", ");
        setNotice(`Applied ${chosen.length} file(s). ${checks}. Refreshing preview.`);
        setFiles([]);
        setPrompt("");
        onApplied(result.files_changed);
        if (retryCommand) await runCheck(retryCommand);
      } else {
        setFailed(true);
        setNotice(result.status === "engine_restored" ? "Project publication failed. Engine backup restored. Reload to check the project." : "Apply not confirmed. Reload the project and preview again.");
      }
    } catch {
      setFailed(true);
      setNotice("Apply status unknown. Reload the project before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return <details className={`composer-review${element ? " is-inspect" : ""}`} open={selection || element ? true : undefined}>
    <summary className="composer-review-summary">{element ? `Edit ${element.tag}: ${element.text}` : selection ? `Inline edit · lines ${selection.line_start}–${selection.line_end}` : "Composer"}</summary>
    <div className="composer-review-body">
    {!selection && !element && !files.length && <div role="group" aria-label="Terminal checks">
      {[["tsc", "--noEmit"], ["npm", "run", "build"], ["npm", "test"]].map(command => <button type="button" key={command.join(" ")} className="btn btn-ghost btn-sm" disabled={busy || disabled || level < 3} onClick={() => runCheck(command)}>{command.join(" ")}</button>)}
    </div>}
    {selection && !busy && <details><summary>Edit code · Tab completion</summary>
      <InlineBuffer projectId={projectId} path={selection.file_path} initial={selection.current_content} review={text => {
        setPrompt(`Replace selection: ${text}`); setFiles([]); setPlanId(""); setNotice("Preview the replacement before applying.");
      }} />
    </details>}
    {element && <small>Use “make it green” or “change text to Welcome”. Requires a unique static label in HTML or JSX.</small>}
    <textarea autoFocus={!!selection} aria-label={selection ? "Inline edit instruction" : "Composer request"} placeholder={selection ? "Make async" : "@file:index.html rename Forma to Atlas; change headline to 'Welcome'"} rows={2} maxLength={8000}
      value={prompt} disabled={busy} onChange={e => { setPrompt(e.target.value); setFiles([]); setNotice(""); }}
      onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault(); e.stopPropagation(); void preview();
        }
      }} />
    <label>Composer autonomy: {["", "Suggest only", "Review selected", "Confirm selected", "Apply all after checks", "Apply all + auto-repair (3 attempts)"][level]}
      <input type="range" min={1} max={5} value={level} disabled={busy} onChange={event => {
        setLevel(Number(event.target.value)); setPlanId(""); setFiles([]); setNotice(""); setFailed(false); setErrorId("");
      }} /></label>
    {!selection && !element && <button type="button" className="btn btn-ghost btn-sm" disabled={busy || policy === level} onClick={savePolicy}>Save workspace limit ({policy ?? "unknown"})</button>}
    <button type="button" className="btn btn-sm" disabled={busy || disabled || prompt.trim().length < 2 || (policy !== null && level > policy)} onClick={preview}>{level >= 4 ? "Generate, verify & apply all" : "Preview diff"}</button>
    {busy && <progress aria-label="Composer working" />}
    <p role={failed ? "alert" : "status"} style={{ color: failed ? "#ef4444" : undefined }}>{notice}</p>
    {failed && errorId && <>
      <button type="button" disabled={busy} className="btn btn-sm" onClick={() => diagnose("explain")}>Explain</button>
      <button type="button" disabled={busy || suggestOnly} className="btn btn-sm" onClick={() => diagnose("fix")}>Propose fix</button>
    </>}
    {failed && <button type="button" className="btn btn-sm" onClick={() => { setNotice(""); setFailed(false); }}>Dismiss</button>}
    <dialog ref={dialog} aria-label="Confirm Composer changes">
      <strong>Apply {selected.length} file(s)?</strong>
      {selected.map(f => <p key={f.path}>{f.path} (+{(f.diff.match(/^\+(?!\+\+)/gm) ?? []).length} −{(f.diff.match(/^-(?!--)/gm) ?? []).length})</p>)}
      <p>Back up first. Check syntax, then TypeScript, build and tests where configured.</p>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => dialog.current?.close()}>Cancel</button>
      <button type="button" className="btn btn-sm" disabled={busy || disabled} onClick={() => void apply()}>Apply &amp; verify</button>
    </dialog>
    {files.map((file, index) => <div key={file.path}>
      <label><input type="checkbox" disabled={busy} checked={!excluded.has(index)} onChange={e => {
        const next = new Set(excluded);
        if (e.target.checked) next.delete(index); else next.add(index);
        setExcluded(next);
      }} /> {file.path} ({file.hunk_count})</label>
      <pre style={{ overflow: "auto" }}>{file.diff.split("\n").map((line, i) =>
        <span key={i} style={{ color: line.startsWith("+") ? "#16a34a" : line.startsWith("-") ? "#ef4444" : undefined }}>{line}{"\n"}</span>)}</pre>
    </div>)}
    {!!files.length && <>
      <button type="button" className="btn btn-sm" disabled={!selected.length || !planId || busy || disabled} onClick={() => level === 2 ? void apply() : dialog.current?.showModal()}>Apply selected files</button>
      <button type="button" className="btn btn-sm" disabled={!patch} onClick={() => {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([patch], { type: "text/plain" }));
        link.download = "studio.patch";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }}>Export selected</button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => {
        setPrompt(""); setFiles([]); setExcluded(new Set()); setNotice("");
      }}>Reject all</button>
    </>}
    </div>
  </details>;
}