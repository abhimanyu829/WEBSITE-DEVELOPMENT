"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export interface MatrixRow extends Record<string, unknown> {
  plan_key: string;
  display_name?: string;
  alias?: string | null;
  agent_access?: string[];
  premium_skills?: boolean;
  premium_prompts?: boolean;
  app_connector_limit?: number;
  chat_connector_limit?: number;
  custom_connector_limit?: number;
  chat_connectors_enabled?: boolean;
  custom_connectors_enabled?: boolean;
  max_iterations_per_task?: number;
  max_concurrent_agents?: number;
  graph_checkpoint_resume?: boolean;
  graph_parallel_subagents?: boolean;
  active?: boolean;
}

const AGENT_KEYS = ["supervisor", "coding", "testing", "ui_ux", "backend", "database", "security_review", "code_review", "devops", "documentation", "research", "refactor", "accessibility", "performance"];

export function AdminPlanPolicies({
  matrix: initialMatrix,
  featureFlags: initialFlags,
  alias,
}: {
  matrix: MatrixRow[];
  featureFlags: Array<Record<string, unknown>>;
  alias: Record<string, string>;
}) {
  const router = useRouter();
  const [matrix, setMatrix] = useState<MatrixRow[]>(initialMatrix);
  const [flags, setFlags] = useState<Array<Record<string, unknown>>>(initialFlags);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<MatrixRow>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const graphFlag = flags.find((flag) => flag.key === "studio.graph.enabled");

  async function refresh() {
    const result = await apiRequest<{ matrix: MatrixRow[]; featureFlags: Array<Record<string, unknown>> }>("/api/admin/connectors/plan-policies");
    if (result.ok && result.data) {
      if (result.data.matrix) setMatrix(result.data.matrix);
      if (result.data.featureFlags) setFlags(result.data.featureFlags);
    }
  }

  async function patch(planKey: string, updates: Record<string, unknown>, why: string, success: string) {
    setBusy(planKey);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/connectors/plan-policies", {
      method: "PATCH",
      body: { planKey, reason: why, updates },
    });
    if (!result.ok) setError(result.error ?? "Could not update plan policy.");
    else {
      setNotice(success);
      setEditKey(null);
      setReason("");
      await refresh();
      router.refresh();
    }
    setBusy(null);
  }

  function startEdit(row: MatrixRow) {
    setEditKey(row.plan_key);
    setDraft({ ...row });
    setReason("");
    setError(null);
    setNotice(null);
  }

  function toggleAgent(agent: string) {
    const current = Array.isArray(draft.agent_access) ? draft.agent_access : [];
    setDraft({ ...draft, agent_access: current.includes(agent) ? current.filter((key) => key !== agent) : [...current, agent] });
  }

  async function saveEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!editKey || reason.trim().length < 4) {
      setError("A reason of at least 4 characters is required.");
      return;
    }
    const updates: Record<string, unknown> = {};
    const fields = ["display_name", "alias", "agent_access", "premium_skills", "premium_prompts", "app_connector_limit", "chat_connector_limit", "custom_connector_limit", "chat_connectors_enabled", "custom_connectors_enabled", "max_iterations_per_task", "max_concurrent_agents", "graph_checkpoint_resume", "graph_parallel_subagents", "active"] as const;
    for (const field of fields) if (draft[field] !== undefined) updates[field] = draft[field];
    await patch(editKey, updates, reason.trim(), `Plan matrix updated for ${editKey}. Policy decisions reflect changes immediately (cache ≤60s).`);
  }

  async function toggleGraphFlag() {
    if (!graphFlag) return;
    const why = window.prompt(`Reason for turning studio.graph.enabled ${graphFlag.enabled === true ? "OFF" : "ON"} (audited)`);
    if (!why || why.trim().length < 4) return;
    await patch("business", { "studio.graph.enabled": graphFlag.enabled !== true }, why.trim(), `studio.graph.enabled is now ${graphFlag.enabled === true ? "disabled (Phase 25 pipeline default)" : "enabled"}.`);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="alert info">
        <span>Spec plan <strong>Plus</strong> maps to plan key <strong>business</strong> (alias: {Object.entries(alias).map(([from, to]) => `"${from}" → "${to}"`).join(", ") || "plus → business"}). The graph runtime flag is <strong>{graphFlag?.enabled === true ? "enabled" : "disabled"}</strong>. When off, the Phase 25 pipeline remains the default and still works.</span>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void toggleGraphFlag()}>{graphFlag?.enabled === true ? "Disable graph runtime" : "Enable graph runtime"}</button>
      </div>
      <section className="glass-card">
        <h3>Plan matrix (admin-editable)</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 1100 }}>
            <thead><tr><th>Plan</th><th>Alias</th><th>Agents</th><th>Premium skills/prompts</th><th>Connector limits (app/chat/custom)</th><th>Max iterations / concurrent</th><th>Graph features</th><th /></tr></thead>
            <tbody>
              {matrix.map((row) => (
                <tr key={row.plan_key}>
                  <td><strong>{text(row.display_name)}</strong><div className="mono faint" style={{ fontSize: 10 }}>{row.plan_key}</div></td>
                  <td className="mono">{text(row.alias)}</td>
                  <td className="mono" style={{ fontSize: 10, maxWidth: 220 }}>{(row.agent_access ?? []).join(", ")}</td>
                  <td>{row.premium_skills ? "skills ✓" : "skills ✗"} / {row.premium_prompts ? "prompts ✓" : "prompts ✗"}</td>
                  <td>{text(row.app_connector_limit)} / {text(row.chat_connector_limit)} / {text(row.custom_connector_limit)}</td>
                  <td>{text(row.max_iterations_per_task)} / {text(row.max_concurrent_agents)}</td>
                  <td style={{ fontSize: 11 }}>resume: {row.graph_checkpoint_resume ? "yes" : "no"} · parallel: {row.graph_parallel_subagents ? "yes" : "no"}</td>
                  <td><button type="button" className="btn btn-ghost btn-sm" onClick={() => startEdit(row)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {editKey && (
        <section className="glass-card">
          <h3>Edit plan matrix — {editKey}</h3>
          <form onSubmit={saveEdit} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field"><label htmlFor="pp-name">Display name</label><input id="pp-name" className="input" value={String(draft.display_name ?? "")} onChange={(event) => setDraft({ ...draft, display_name: event.target.value })} /></div>
              <div className="field"><label htmlFor="pp-alias">Alias</label><input id="pp-alias" className="input mono" value={String(draft.alias ?? "")} onChange={(event) => setDraft({ ...draft, alias: event.target.value || null })} placeholder="plus" /></div>
            </div>
            <div className="field">
              <label>Agent access</label>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {AGENT_KEYS.map((agent) => {
                  const enabled = (draft.agent_access ?? []).includes(agent);
                  return <button key={agent} type="button" className={`btn btn-sm ${enabled ? "btn-primary" : "btn-ghost"}`} onClick={() => toggleAgent(agent)}>{agent}</button>;
                })}
              </div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="pp-app">App connector limit (-1 custom)</label><input id="pp-app" className="input" type="number" value={Number(draft.app_connector_limit ?? 0)} onChange={(event) => setDraft({ ...draft, app_connector_limit: Number(event.target.value) })} /></div>
              <div className="field"><label htmlFor="pp-chat">Chat connector limit</label><input id="pp-chat" className="input" type="number" value={Number(draft.chat_connector_limit ?? 0)} onChange={(event) => setDraft({ ...draft, chat_connector_limit: Number(event.target.value) })} /></div>
              <div className="field"><label htmlFor="pp-custom">Custom connector limit</label><input id="pp-custom" className="input" type="number" value={Number(draft.custom_connector_limit ?? 0)} onChange={(event) => setDraft({ ...draft, custom_connector_limit: Number(event.target.value) })} /></div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="pp-iter">Max iterations/task</label><input id="pp-iter" className="input" type="number" value={Number(draft.max_iterations_per_task ?? 0)} onChange={(event) => setDraft({ ...draft, max_iterations_per_task: Number(event.target.value) })} /></div>
              <div className="field"><label htmlFor="pp-conc">Max concurrent agents</label><input id="pp-conc" className="input" type="number" value={Number(draft.max_concurrent_agents ?? 0)} onChange={(event) => setDraft({ ...draft, max_concurrent_agents: Number(event.target.value) })} /></div>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {(["premium_skills", "premium_prompts", "chat_connectors_enabled", "custom_connectors_enabled", "graph_checkpoint_resume", "graph_parallel_subagents", "active"] as const).map((field) => (
                <label key={field} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
                  <input type="checkbox" checked={Boolean(draft[field])} onChange={(event) => setDraft({ ...draft, [field]: event.target.checked })} /> {field}
                </label>
              ))}
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="pp-reason">Reason (audited)</label><input id="pp-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
              <div style={{ display: "flex", gap: 8, alignItems: "end" }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || reason.trim().length < 4}>{busy === editKey ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save plan policy</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditKey(null)}>Cancel</button>
              </div>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
