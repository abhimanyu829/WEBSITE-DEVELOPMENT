"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, FilePlus2, Loader2, Send, XCircle } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface SkillVersionView extends Record<string, unknown> {
  id: string;
  version?: number;
  status?: string;
  instructions?: string;
  toolAllowlist?: string[];
  agentKeys?: string[];
  manifestHash?: string;
}

interface SkillRow extends Record<string, unknown> {
  key?: string;
  name?: string;
  current_version_id?: string | null;
  current_version?: number | null;
  versions?: SkillVersionView[];
}

export function AdminSkillsRegistry({ skills: initial, events }: { skills: SkillRow[]; events: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [skills, setSkills] = useState<SkillRow[]>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({
    key: "",
    name: "",
    description: "",
    instructions: "",
    toolAllowlist: "files.read, files.write",
    agentKeys: "coding",
    tier: "standard",
    reason: "",
  });

  async function refresh() {
    const result = await apiRequest<{ skills: SkillRow[] }>("/api/admin/skills");
    if (result.ok && result.data?.skills) setSkills(result.data.skills);
  }

  async function action(key: string, body: Record<string, unknown>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/skills", { method: "POST", body });
    if (!result.ok) setError(result.error ?? "Skill operation failed.");
    else {
      setNotice(success);
      await refresh();
      router.refresh();
    }
    setBusy(null);
    return result.ok;
  }

  async function createDraft(event: React.FormEvent) {
    event.preventDefault();
    const ok = await action("create", {
      action: "create",
      key: form.key.trim().toLowerCase(),
      name: form.name.trim(),
      description: form.description.trim(),
      instructions: form.instructions.trim(),
      toolAllowlist: form.toolAllowlist.split(",").map((value) => value.trim()).filter(Boolean),
      agentKeys: form.agentKeys.split(",").map((value) => value.trim()).filter(Boolean),
      tier: form.tier,
      reason: form.reason.trim(),
    }, "Skill draft created. Drafts are never served until approved.");
    if (ok) setForm({ ...form, key: "", name: "", description: "", instructions: "", reason: "" });
  }

  async function updateDraft(skillKey: string, versionId: string) {
    const instructions = window.prompt("Updated instructions (required; edits keep the version in draft)");
    if (!instructions || instructions.trim().length < 10) return;
    const reason = window.prompt("Reason for updating this draft (audited)");
    if (!reason || reason.trim().length < 4) return;
    await action(`update:${versionId}`, { action: "update", skillKey, versionId, instructions: instructions.trim(), reason: reason.trim() }, "Skill draft updated with a new manifest hash.");
  }

  async function submit(skillKey: string, versionId: string) {
    await action(`submit:${versionId}`, { action: "submit", skillKey, versionId }, "Skill submitted for review.");
  }

  async function approve(skillKey: string, versionId: string) {
    const reason = window.prompt("Reason for approving this skill version (audited)");
    if (!reason || reason.trim().length < 4) return;
    await action(`approve:${versionId}`, { action: "approve", skillKey, versionId, reason: reason.trim() }, "Skill version approved and set as current. Approval is separate from edit permission.");
  }

  async function reject(skillKey: string, versionId: string) {
    const note = window.prompt("Rejection note (audited)");
    if (!note || note.trim().length < 4) return;
    await action(`reject:${versionId}`, { action: "reject", skillKey, versionId, note: note.trim() }, "Skill version rejected.");
  }

  async function pin(skillKey: string) {
    const sessionId = window.prompt("Editor session ID to pin this approved skill to (pins the current approved version)");
    if (!sessionId || sessionId.trim().length < 1) return;
    await action(`pin:${skillKey}`, { action: "pin", sessionId: sessionId.trim(), skillKey }, "Skill pinned to the session. Running sessions keep their pinned version.");
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card">
        <h3><FilePlus2 size={15} style={{ verticalAlign: "-2px" }} /> New skill draft</h3>
        <p>Lifecycle: draft → in_review → approved. Drafts are never served to agents; the registry verifies the SHA-256 manifest hash before loading. A skill tool allowlist can never exceed its agents&apos; allowlists (publish fails otherwise).</p>
        <form onSubmit={createDraft} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="sk-key">Key</label><input id="sk-key" className="input mono" value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })} /></div>
            <div className="field"><label htmlFor="sk-name">Name</label><input id="sk-name" className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
            <div className="field">
              <label htmlFor="sk-tier">Tier</label>
              <select id="sk-tier" className="select" value={form.tier} onChange={(event) => setForm({ ...form, tier: event.target.value })}>
                <option value="standard">Standard</option><option value="premium">Premium</option>
              </select>
            </div>
          </div>
          <div className="field"><label htmlFor="sk-desc">Description</label><input id="sk-desc" className="input" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></div>
          <div className="field"><label htmlFor="sk-inst">Instructions (treated as untrusted guidance; cannot override policy)</label><textarea id="sk-inst" className="textarea" rows={4} value={form.instructions} onChange={(event) => setForm({ ...form, instructions: event.target.value })} /></div>
          <div className="form-row">
            <div className="field"><label htmlFor="sk-tools">Tool allowlist (comma-separated)</label><input id="sk-tools" className="input mono" value={form.toolAllowlist} onChange={(event) => setForm({ ...form, toolAllowlist: event.target.value })} /></div>
            <div className="field"><label htmlFor="sk-agents">Agents (comma-separated)</label><input id="sk-agents" className="input mono" value={form.agentKeys} onChange={(event) => setForm({ ...form, agentKeys: event.target.value })} /></div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="sk-reason">Reason (audited)</label><input id="sk-reason" className="input" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || !form.key.trim() || !form.name.trim() || form.instructions.trim().length < 10 || form.reason.trim().length < 4}>{busy === "create" ? <Loader2 size={14} className="spin" /> : <FilePlus2 size={14} />} Create draft</button></div>
          </div>
        </form>
      </section>

      {skills.length === 0 && <p className="muted">No skills registered yet.</p>}
      {skills.map((skill) => {
        const skillKey = String(skill.key ?? "");
        const versions = skill.versions ?? [];
        return (
          <section key={skillKey} className="glass-card">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div>
                <h3 style={{ marginBottom: 4 }}>{text(skill.name)} <span className="mono faint" style={{ fontSize: 12 }}>{skillKey}</span></h3>
                <p className="faint" style={{ margin: 0, fontSize: 12 }}>Current approved version: {skill.current_version ? `v${skill.current_version}` : "none (not served)"}</p>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null || !skill.current_version_id} onClick={() => void pin(skillKey)}>Pin to session</button>
            </div>
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table className="data-table" style={{ minWidth: 900 }}>
                <thead><tr><th>Version</th><th>Status</th><th>Tools</th><th>Agents</th><th>Hash</th><th>Actions</th></tr></thead>
                <tbody>
                  {versions.map((version) => (
                    <tr key={String(version.id)}>
                      <td>v{text(version.version)}</td>
                      <td><span className={`badge ${version.status === "approved" ? "success" : version.status === "in_review" ? "info" : version.status === "rejected" ? "danger" : "warn"}`}>{text(version.status)}</span></td>
                      <td className="mono" style={{ fontSize: 11 }}>{(version.toolAllowlist ?? []).join(", ")}</td>
                      <td className="mono" style={{ fontSize: 11 }}>{(version.agentKeys ?? []).join(", ")}</td>
                      <td className="mono" style={{ fontSize: 10 }}>{text(version.manifestHash).slice(0, 20)}</td>
                      <td>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {version.status === "draft" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void updateDraft(skillKey, String(version.id))}>Edit draft</button>}
                          {version.status === "draft" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void submit(skillKey, String(version.id))}><Send size={12} /> Submit</button>}
                          {version.status === "in_review" && <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void approve(skillKey, String(version.id))}><CheckCircle2 size={12} /> Approve</button>}
                          {version.status === "in_review" && <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void reject(skillKey, String(version.id))}><XCircle size={12} /> Reject</button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      <section className="glass-card">
        <h3>Recent lifecycle events</h3>
        {events.length === 0 ? <p className="muted">No skill lifecycle events recorded yet.</p> : events.slice(0, 20).map((event) => (
          <div key={String(event.id)} className="list-row">
            <div>
              <div className="primary mono">{text(event.event_type ?? event.eventType)} · {text(event.skill_key)}</div>
              <div className="secondary">v{text(event.version)} · actor {text(event.actor_user_id).slice(0, 12)}</div>
            </div>
            <span className="faint">{text(event.created_at)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
