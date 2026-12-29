"use client";

import { useEffect, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function SkillsPanel({ sessionId }: { sessionId: string }) {
  const [pinned, setPinned] = useState<Array<Record<string, unknown>>>([]);
  const [approved, setApproved] = useState<Array<Record<string, unknown>>>([]);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [promptKey, setPromptKey] = useState("");
  const [userInput, setUserInput] = useState("");
  const [resolved, setResolved] = useState<Record<string, unknown> | null>(null);

  async function load() {
    const [sessionSkills, registry, templates] = await Promise.all([
      apiRequest<{ skills: Array<Record<string, unknown>> }>(`/api/studio/skills?sessionId=${encodeURIComponent(sessionId)}`),
      apiRequest<{ skills: Array<Record<string, unknown>> }>("/api/studio/skills?available=1"),
      apiRequest<{ templates: Array<Record<string, unknown>> }>("/api/studio/prompts"),
    ]);
    if (sessionSkills.ok && sessionSkills.data) setPinned(sessionSkills.data.skills ?? []);
    if (registry.ok && registry.data) {
      const rows = registry.data.skills ?? [];
      const current = rows.filter((skill) => skill.current_version_id);
      setApproved(current);
      setSelected((prev) => prev || String(current[0]?.key ?? ""));
    }
    if (templates.ok && templates.data) {
      const rows = templates.data.templates ?? [];
      setPromptKey((prev) => prev || String(rows[0]?.key ?? ""));
    }
  }

  useEffect(() => {
    void load();
  }, [sessionId]);

  async function pin(event: React.FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/studio/skills", { method: "POST", body: { sessionId, skillKey: selected } });
    if (!result.ok) setError(`${result.code ? `[${result.code}] ` : ""}${result.error ?? "Could not pin the skill."}`);
    else {
      setNotice(`Pinned approved skill ${selected} to this session. Skills are hash-verified before load and cannot override policy.`);
      await load();
    }
    setBusy(false);
  }

  async function resolvePrompt(event: React.FormEvent) {
    event.preventDefault();
    if (!promptKey) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>("/api/studio/prompts/resolve", {
      method: "POST",
      body: { promptKey, userInput: userInput.trim() || undefined },
    });
    if (!result.ok) setError(`${result.code ? `[${result.code}] ` : ""}${result.error ?? "Could not resolve the prompt."}`);
    else {
      setResolved(result.data ?? null);
      setNotice("Prompt resolved server-side using guardrail → agent system → skill → task → user hierarchy.");
    }
    setBusy(false);
  }

  return (
    <section className="glass-card">
      <h3><Sparkles size={15} style={{ verticalAlign: "-2px" }} /> Skills &amp; prompts</h3>
      <p className="faint" style={{ fontSize: 12, marginTop: 4 }}>
        Only approved skill versions are served; drafts stay hidden. Prompt resolution runs server-side and enforces plan entitlement before any model call.
      </p>
      {error && <div className="alert error" style={{ marginTop: 10 }}>{error}</div>}
      {notice && <div className="alert success" style={{ marginTop: 10 }}>{notice}</div>}
      <form onSubmit={pin} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", marginTop: 12 }}>
        <div className="field" style={{ minWidth: 220 }}>
          <label htmlFor="ss-skill">Approved skill</label>
          <select id="ss-skill" className="select" value={selected} onChange={(event) => setSelected(event.target.value)}>
            {approved.length === 0 && <option value="">No approved skills yet</option>}
            {approved.map((skill) => (
              <option key={String(skill.key)} value={String(skill.key)}>
                {text(skill.name)} ({text(skill.key)}) v{text(skill.current_version)}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !selected}>Pin to session</button>
      </form>
      <div style={{ marginTop: 12, display: "grid", gap: 6 }}>
        {pinned.length === 0 ? <p className="muted" style={{ fontSize: 12, margin: 0 }}>No skills pinned to this session.</p> : pinned.map((skill) => (
          <div key={String(skill.id ?? skill.key)} className="list-row">
            <div>
              <div className="primary">{text(skill.name ?? skill.key)} <span className="mono faint" style={{ fontSize: 11 }}>{text(skill.key)}</span></div>
              <div className="secondary mono" style={{ fontSize: 11 }}>v{text(skill.version)} · hash {text(skill.manifest_hash ?? skill.manifestHash).slice(0, 20)}</div>
            </div>
            <span className="badge success">verified</span>
          </div>
        ))}
      </div>
      <form onSubmit={resolvePrompt} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", marginTop: 14 }}>
        <div className="field" style={{ minWidth: 200 }}>
          <label htmlFor="ss-prompt">Prompt template</label>
          <input id="ss-prompt" className="input mono" value={promptKey} onChange={(event) => setPromptKey(event.target.value)} placeholder="prompt key" />
        </div>
        <div className="field" style={{ minWidth: 220 }}>
          <label htmlFor="ss-input">User input</label>
          <input id="ss-input" className="input" value={userInput} onChange={(event) => setUserInput(event.target.value)} />
        </div>
        <button type="submit" className="btn btn-ghost btn-sm" disabled={busy || !promptKey}>{busy ? <Loader2 size={14} className="spin" /> : null} Resolve prompt</button>
      </form>
      {resolved && <pre className="code-block" style={{ padding: 12, marginTop: 10, overflow: "auto", maxHeight: 220 }}>{JSON.stringify(resolved, null, 2)}</pre>}
    </section>
  );
}
