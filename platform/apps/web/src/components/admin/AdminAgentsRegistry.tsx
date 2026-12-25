"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface AgentRow extends Record<string, unknown> {
  key?: string;
  name?: string;
  description?: string;
  allowedTools?: string[];
  active?: boolean;
  version?: number;
  systemPromptKey?: string | null;
  versions?: Array<Record<string, unknown>>;
}

export function AdminAgentsRegistry({ agents: initial }: { agents: AgentRow[] }) {
  const router = useRouter();
  const [agents, setAgents] = useState<AgentRow[]>(initial);
  const [selectedKey, setSelectedKey] = useState(String(initial[0]?.key ?? "supervisor"));
  const selected = agents.find((agent) => String(agent.key) === selectedKey) ?? initial[0];
  const [name, setName] = useState(String(selected?.name ?? ""));
  const [description, setDescription] = useState(String(selected?.description ?? ""));
  const [allowedTools, setAllowedTools] = useState((selected?.allowedTools ?? []).join(", "));
  const [active, setActive] = useState(selected?.active !== false);
  const [systemPromptKey, setSystemPromptKey] = useState(String(selected?.systemPromptKey ?? ""));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function selectAgent(key: string) {
    setSelectedKey(key);
    const found = agents.find((agent) => String(agent.key) === key);
    if (!found) return;
    setName(String(found.name ?? ""));
    setDescription(String(found.description ?? ""));
    setAllowedTools((found.allowedTools ?? []).join(", "));
    setActive(found.active !== false);
    setSystemPromptKey(String(found.systemPromptKey ?? ""));
    setError(null);
    setNotice(null);
  }

  async function refresh() {
    const result = await apiRequest<{ agents: AgentRow[] }>("/api/admin/agents");
    if (result.ok && result.data?.agents) {
      setAgents(result.data.agents);
      const found = result.data.agents.find((agent) => String(agent.key) === selectedKey);
      if (found) {
        setName(String(found.name ?? ""));
        setDescription(String(found.description ?? ""));
        setAllowedTools((found.allowedTools ?? []).join(", "));
        setActive(found.active !== false);
        setSystemPromptKey(String(found.systemPromptKey ?? ""));
      }
    }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedKey || reason.trim().length < 4) {
      setError("A reason of at least 4 characters is required to edit an agent definition.");
      return;
    }
    setBusy("save");
    setError(null);
    setNotice(null);
    const body: Record<string, unknown> = {
      agentKey: selectedKey,
      name: name.trim(),
      description: description.trim(),
      allowedTools: allowedTools.split(",").map((value) => value.trim()).filter(Boolean),
      active,
      reason: reason.trim(),
    };
    if (systemPromptKey.trim()) body.systemPromptKey = systemPromptKey.trim();
    const result = await apiRequest("/api/admin/agents", { method: "POST", body });
    if (!result.ok) setError(result.error ?? "Could not update the agent definition.");
    else {
      setReason("");
      setNotice(`Agent ${selectedKey} saved as a new immutable version. Running sessions keep their old version.`);
      await refresh();
      router.refresh();
    }
    setBusy(null);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="table-wrap">
        <table className="data-table" style={{ minWidth: 900 }}>
          <thead><tr><th>Agent</th><th>Description</th><th>Allowed tools</th><th>Version</th><th>Status</th><th>Prompt key</th></tr></thead>
          <tbody>
            {agents.map((agent) => (
              <tr key={String(agent.key)} onClick={() => selectAgent(String(agent.key))} style={{ cursor: "pointer" }}>
                <td className="mono">{text(agent.key)}</td>
                <td>{text(agent.description).slice(0, 100)}</td>
                <td className="mono" style={{ fontSize: 11 }}>{(agent.allowedTools ?? []).join(", ")}</td>
                <td>v{text(agent.version)} <span className="faint">({(agent.versions ?? []).length} snapshot(s))</span></td>
                <td><span className={`badge ${agent.active !== false ? "success" : "warn"}`}>{agent.active !== false ? "active" : "inactive"}</span></td>
                <td className="mono" style={{ fontSize: 11 }}>{text(agent.systemPromptKey)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <section className="glass-card">
        <h3>Edit agent definition — {selectedKey}</h3>
        <p>Edits create a new entry in <code>agent_versions</code>; running sessions keep the version they started with. Only the supervisor talks to users.</p>
        <form onSubmit={save} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="ag-name">Name</label><input id="ag-name" className="input" value={name} onChange={(event) => setName(event.target.value)} /></div>
            <div className="field"><label htmlFor="ag-prompt">System prompt key</label><input id="ag-prompt" className="input mono" value={systemPromptKey} onChange={(event) => setSystemPromptKey(event.target.value)} placeholder="supervisor.system" /></div>
          </div>
          <div className="field"><label htmlFor="ag-desc">Description</label><input id="ag-desc" className="input" value={description} onChange={(event) => setDescription(event.target.value)} /></div>
          <div className="field"><label htmlFor="ag-tools">Allowed tools (comma-separated)</label><input id="ag-tools" className="input mono" value={allowedTools} onChange={(event) => setAllowedTools(event.target.value)} /></div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="ag-active">Active</label>
              <select id="ag-active" className="select" value={active ? "true" : "false"} onChange={(event) => setActive(event.target.value === "true")}>
                <option value="true">Active</option><option value="false">Inactive</option>
              </select>
            </div>
            <div className="field"><label htmlFor="ag-reason">Reason (audited)</label><input id="ag-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          </div>
          <div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || reason.trim().length < 4}>
              {busy === "save" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save new agent version
            </button>
          </div>
        </form>
        <div style={{ marginTop: 16 }}>
          <h4>Version history</h4>
          {(selected?.versions ?? []).length === 0 ? <p className="muted">No snapshots loaded.</p> : (
            <div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Version</th><th>Name</th><th>Hash</th><th>Created</th></tr></thead>
                <tbody>
                  {(selected?.versions ?? []).map((version) => (
                    <tr key={String(version.id)}>
                      <td>v{text(version.version)}</td>
                      <td>{text(version.name)}</td>
                      <td className="mono" style={{ fontSize: 11 }}>{text(version.snapshot_hash ?? version.snapshotHash).slice(0, 24)}</td>
                      <td className="faint">{text(version.created_at ?? version.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
