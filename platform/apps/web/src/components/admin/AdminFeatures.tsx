"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, FlaskConical, Loader2, Play, Plus, Save, Trash2 } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

type Tri = "inherit" | "true" | "false";

function triToBool(value: Tri): boolean | undefined {
  return value === "inherit" ? undefined : value === "true";
}

export function AdminFeatures({
  definitions,
  policies,
  rollouts,
  workspaceOverrides,
  userOverrides,
  versions,
  logs,
}: {
  definitions: Array<Record<string, unknown>>;
  policies: Array<Record<string, unknown>>;
  rollouts: Array<Record<string, unknown>>;
  workspaceOverrides: Array<Record<string, unknown>>;
  userOverrides: Array<Record<string, unknown>>;
  versions: Array<Record<string, unknown>>;
  logs: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const featureKeys = definitions.map((definition) => String(definition.feature_key));
  const firstFeature = featureKeys[0] ?? "deployments";
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [rolloutFeature, setRolloutFeature] = useState(firstFeature);
  const [rolloutStatus, setRolloutStatus] = useState<"enabled" | "disabled" | "kill_switch">("enabled");
  const [rolloutPct, setRolloutPct] = useState("100");
  const [rolloutReason, setRolloutReason] = useState("");

  const [overrideScope, setOverrideScope] = useState<"workspace" | "user">("workspace");
  const [overrideOrg, setOverrideOrg] = useState("");
  const [overrideUser, setOverrideUser] = useState("");
  const [overrideFeature, setOverrideFeature] = useState(firstFeature);
  const [overrideEnabled, setOverrideEnabled] = useState(true);
  const [overrideLimit, setOverrideLimit] = useState("");
  const [overrideReason, setOverrideReason] = useState("");

  const [revokeOrg, setRevokeOrg] = useState("");
  const [revokeUser, setRevokeUser] = useState("");
  const [revokeFeature, setRevokeFeature] = useState(firstFeature);
  const [revokeReason, setRevokeReason] = useState("");

  const [simOrg, setSimOrg] = useState("");
  const [simUser, setSimUser] = useState("");
  const [simFeature, setSimFeature] = useState(firstFeature);
  const [simOperation, setSimOperation] = useState("");
  const [simPlatform, setSimPlatform] = useState<Tri>("inherit");
  const [simUserEnabled, setSimUserEnabled] = useState<Tri>("inherit");
  const [simWorkspaceEnabled, setSimWorkspaceEnabled] = useState<Tri>("inherit");
  const [simPlanEnabled, setSimPlanEnabled] = useState<Tri>("inherit");
  const [simUserLimit, setSimUserLimit] = useState("");
  const [simWorkspaceLimit, setSimWorkspaceLimit] = useState("");
  const [simPlanLimit, setSimPlanLimit] = useState("");
  const [simResult, setSimResult] = useState<Record<string, unknown> | null>(null);

  function parseLimit(value: string): number | null | undefined {
    if (value.trim() === "") return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : undefined;
  }

  async function call(key: string, fn: () => Promise<{ ok: boolean; error: string | null }>, success: string): Promise<boolean> {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await fn();
    if (!result.ok) {
      setError(result.error ?? "Action failed.");
      setBusy(null);
      return false;
    }
    setNotice(success);
    setBusy(null);
    router.refresh();
    return true;
  }

  async function toggleDefinition(featureKey: string, field: "active" | "defaultEnabled", current: boolean) {
    const why = window.prompt(`Reason for ${field === "active" ? "changing active state" : "changing default state"} of ${featureKey} (audited)`);
    if (!why || why.trim().length < 4) return;
    await call(`def:${featureKey}:${field}`, async () => {
      const result = await apiRequest("/api/admin/features", {
        method: "POST",
        body: { action: "update_definition", featureKey, [field]: !current, reason: why.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, `Feature definition ${featureKey} updated.`);
  }

  async function saveRollout(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("rollout", async () => {
      const result = await apiRequest("/api/admin/features", {
        method: "POST",
        body: {
          action: "set_rollout",
          featureKey: rolloutFeature,
          status: rolloutStatus,
          ...(rolloutStatus === "enabled" ? { rolloutPct: Math.max(0, Math.min(100, Number(rolloutPct) || 0)) } : {}),
          reason: rolloutReason.trim(),
        },
      });
      return { ok: result.ok, error: result.error };
    }, "Feature rollout updated.");
    if (ok) setRolloutReason("");
  }

  async function setOverride(event: React.FormEvent) {
    event.preventDefault();
    const limit = parseLimit(overrideLimit);
    const ok = await call("override", async () => {
      const result = await apiRequest("/api/admin/features", {
        method: "POST",
        body: {
          action: "set_override",
          scope: overrideScope,
          orgId: overrideOrg.trim(),
          ...(overrideScope === "user" && overrideUser.trim() ? { userId: overrideUser.trim() } : {}),
          featureKey: overrideFeature,
          enabled: overrideEnabled,
          ...(limit !== undefined ? { limitValue: limit } : {}),
          reason: overrideReason.trim(),
        },
      });
      return { ok: result.ok, error: result.error };
    }, "Feature override saved.");
    if (ok) setOverrideReason("");
  }

  async function deleteOverride(scope: "workspace" | "user", id: string) {
    const why = window.prompt("Reason for deleting this override (audited, elevated permission required)");
    if (!why || why.trim().length < 4) return;
    await call(`del:${id}`, async () => {
      const result = await apiRequest("/api/admin/features", {
        method: "POST",
        body: { action: "delete_override", scope, overrideId: id, reason: why.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Override deleted.");
  }

  async function revoke(event: React.FormEvent) {
    event.preventDefault();
    const ok = await call("revoke", async () => {
      const result = await apiRequest("/api/admin/features", {
        method: "POST",
        body: { action: "revoke", orgId: revokeOrg.trim(), userId: revokeUser.trim(), featureKey: revokeFeature, reason: revokeReason.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Feature revoked for user.");
    if (ok) setRevokeReason("");
  }

  async function snapshot(featureKey: string) {
    const note = window.prompt(`Snapshot note for ${featureKey}`);
    if (!note || note.trim().length < 2) return;
    const why = window.prompt("Reason for creating this policy snapshot (audited)");
    if (!why || why.trim().length < 4) return;
    await call(`snap:${featureKey}`, async () => {
      const result = await apiRequest("/api/admin/features", {
        method: "POST",
        body: { action: "snapshot", featureKey, note: note.trim(), reason: why.trim() },
      });
      return { ok: result.ok, error: result.error };
    }, "Policy snapshot saved.");
  }

  async function simulate(event: React.FormEvent) {
    event.preventDefault();
    setBusy("simulate");
    setError(null);
    setNotice(null);
    setSimResult(null);
    const simulatedOverrides: Record<string, unknown> = {};
    const platform = triToBool(simPlatform);
    const userEnabled = triToBool(simUserEnabled);
    const workspaceEnabled = triToBool(simWorkspaceEnabled);
    const planEnabled = triToBool(simPlanEnabled);
    if (platform !== undefined) simulatedOverrides.platformDisabled = platform;
    if (userEnabled !== undefined) simulatedOverrides.userEnabled = userEnabled;
    if (workspaceEnabled !== undefined) simulatedOverrides.workspaceEnabled = workspaceEnabled;
    if (planEnabled !== undefined) simulatedOverrides.planEnabled = planEnabled;
    const userLimit = parseLimit(simUserLimit);
    const workspaceLimit = parseLimit(simWorkspaceLimit);
    const planLimit = parseLimit(simPlanLimit);
    if (userLimit !== undefined) simulatedOverrides.userLimit = userLimit;
    if (workspaceLimit !== undefined) simulatedOverrides.workspaceLimit = workspaceLimit;
    if (planLimit !== undefined) simulatedOverrides.planLimit = planLimit;
    const result = await apiRequest<{ result: Record<string, unknown> }>("/api/admin/features", {
      method: "POST",
      body: {
        action: "simulate",
        orgId: simOrg.trim(),
        ...(simUser.trim() ? { userId: simUser.trim() } : {}),
        featureKey: simFeature,
        ...(simOperation.trim() ? { operation: simOperation.trim() } : {}),
        ...(Object.keys(simulatedOverrides).length > 0 ? { simulatedOverrides } : {}),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Simulation failed.");
      setBusy(null);
      return;
    }
    setSimResult(result.data?.result ?? null);
    setBusy(null);
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section className="glass-card">
        <h3>Feature definitions</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Feature</th><th>Module</th><th>Default</th><th>Active</th><th>Plan policies</th><th /></tr></thead>
            <tbody>
              {definitions.map((definition) => {
                const key = String(definition.feature_key);
                const planList = policies.filter((policy) => policy.feature_key === key).map((policy) => `${text(policy.plan_key)}:${policy.enabled ? "on" : "off"}${policy.limit_value !== null && policy.limit_value !== undefined ? `(${policy.limit_value})` : ""}`);
                return (
                  <tr key={key}>
                    <td><div className="cell-main">{text(definition.name ?? key)}</div><div className="cell-sub mono">{key}</div></td>
                    <td>{text(definition.module)} / {text(definition.category)}</td>
                    <td>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `def:${key}:defaultEnabled`} onClick={() => toggleDefinition(key, "defaultEnabled", Boolean(definition.default_enabled))}>
                        {definition.default_enabled ? "Enabled" : "Disabled"}
                      </button>
                    </td>
                    <td>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `def:${key}:active`} onClick={() => toggleDefinition(key, "active", Boolean(definition.active))}>
                        {definition.active ? "Active" : "Inactive"}
                      </button>
                    </td>
                    <td className="mono" style={{ fontSize: 11 }}>{planList.length > 0 ? planList.join(", ") : "-"}</td>
                    <td><button type="button" className="btn btn-ghost btn-sm" disabled={busy === `snap:${key}`} onClick={() => snapshot(key)}>Snapshot</button></td>
                  </tr>
                );
              })}
              {definitions.length === 0 && <tr><td colSpan={6} className="muted">No feature definitions seeded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Rollout & kill switch</h3>
          <p>Rollouts target deterministic workspace buckets. A kill switch disables the feature platform-wide and requires elevated admin permission.</p>
          <form onSubmit={saveRollout} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="ro-feature">Feature</label>
                <select id="ro-feature" className="select" value={rolloutFeature} onChange={(event) => setRolloutFeature(event.target.value)}>
                  {featureKeys.map((key) => <option key={key} value={key}>{key}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ro-status">State</label>
                <select id="ro-status" className="select" value={rolloutStatus} onChange={(event) => setRolloutStatus(event.target.value as "enabled" | "disabled" | "kill_switch")}>
                  <option value="enabled">Enabled</option>
                  <option value="disabled">Disabled</option>
                  <option value="kill_switch">Kill switch</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="ro-pct">Rollout %</label>
                <input id="ro-pct" className="input" type="number" min={0} max={100} value={rolloutPct} onChange={(event) => setRolloutPct(event.target.value)} disabled={rolloutStatus !== "enabled"} />
              </div>
            </div>
            <div className="field"><label htmlFor="ro-reason">Reason (audited)</label><input id="ro-reason" className="input" value={rolloutReason} onChange={(event) => setRolloutReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "rollout" || rolloutReason.trim().length < 4}>{busy === "rollout" ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save rollout</button></div>
          </form>
          {rollouts.length > 0 && (
            <div style={{ marginTop: 14 }}>
              {rollouts.map((rollout) => (
                <div key={String(rollout.id)} className="list-row">
                  <div>
                    <div className="primary mono">{text(rollout.feature_key)}</div>
                    <div className="secondary">{text(rollout.status_final ?? rollout.status)} - {text(rollout.rollout_pct ?? rollout.rollout_percentage ?? 0)}%</div>
                  </div>
                  <span className="badge info">{text(rollout.status_final ?? rollout.status)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="glass-card">
          <h3>Overrides</h3>
          <p>Workspace overrides beat plan policies; user overrides beat workspace overrides. Limits and expiry are optional.</p>
          <form onSubmit={setOverride} className="form-grid" style={{ marginTop: 12 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="ov-scope">Scope</label>
                <select id="ov-scope" className="select" value={overrideScope} onChange={(event) => setOverrideScope(event.target.value as "workspace" | "user")}>
                  <option value="workspace">Workspace</option>
                  <option value="user">User</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="ov-feature">Feature</label>
                <select id="ov-feature" className="select" value={overrideFeature} onChange={(event) => setOverrideFeature(event.target.value)}>
                  {featureKeys.map((key) => <option key={key} value={key}>{key}</option>)}
                </select>
              </div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="ov-org">Workspace ID</label><input id="ov-org" className="input mono" value={overrideOrg} onChange={(event) => setOverrideOrg(event.target.value)} placeholder="org_..." /></div>
              {overrideScope === "user" && <div className="field"><label htmlFor="ov-user">User ID</label><input id="ov-user" className="input mono" value={overrideUser} onChange={(event) => setOverrideUser(event.target.value)} placeholder="user_..." /></div>}
            </div>
            <div className="form-row">
              <div className="field">
                <label htmlFor="ov-enabled">Enabled</label>
                <select id="ov-enabled" className="select" value={overrideEnabled ? "true" : "false"} onChange={(event) => setOverrideEnabled(event.target.value === "true")}>
                  <option value="true">Enabled</option>
                  <option value="false">Disabled</option>
                </select>
              </div>
              <div className="field"><label htmlFor="ov-limit">Limit (blank = unlimited)</label><input id="ov-limit" className="input" type="number" min={0} value={overrideLimit} onChange={(event) => setOverrideLimit(event.target.value)} /></div>
            </div>
            <div className="field"><label htmlFor="ov-reason">Reason (audited)</label><input id="ov-reason" className="input" value={overrideReason} onChange={(event) => setOverrideReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy === "override" || !overrideOrg.trim() || overrideReason.trim().length < 4}>{busy === "override" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Save override</button></div>
          </form>
          {[...workspaceOverrides.map((row) => ({ row, scope: "workspace" as const })), ...userOverrides.map((row) => ({ row, scope: "user" as const }))].slice(0, 12).map(({ row, scope }) => (
            <div key={`${scope}:${String(row.id)}`} className="list-row">
              <div>
                <div className="primary mono">{text(row.feature_key)} <span className="badge">{scope}</span></div>
                <div className="secondary">{text(row.org_id)} {row.user_id ? `/ ${String(row.user_id)}` : ""} - {row.enabled ? "enabled" : "disabled"}{row.limit_value !== null && row.limit_value !== undefined ? ` limit ${row.limit_value}` : ""}</div>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `del:${String(row.id)}`} onClick={() => deleteOverride(scope, String(row.id))}><Trash2 size={13} /></button>
            </div>
          ))}
          <h4 style={{ margin: "16px 0 8px" }}>Revoke feature for a user</h4>
          <form onSubmit={revoke} className="form-grid">
            <div className="form-row">
              <div className="field"><label htmlFor="rv-org">Workspace ID</label><input id="rv-org" className="input mono" value={revokeOrg} onChange={(event) => setRevokeOrg(event.target.value)} /></div>
              <div className="field"><label htmlFor="rv-user">User ID</label><input id="rv-user" className="input mono" value={revokeUser} onChange={(event) => setRevokeUser(event.target.value)} /></div>
              <div className="field">
                <label htmlFor="rv-feature">Feature</label>
                <select id="rv-feature" className="select" value={revokeFeature} onChange={(event) => setRevokeFeature(event.target.value)}>
                  {featureKeys.map((key) => <option key={key} value={key}>{key}</option>)}
                </select>
              </div>
            </div>
            <div className="field"><label htmlFor="rv-reason">Reason (audited)</label><input id="rv-reason" className="input" value={revokeReason} onChange={(event) => setRevokeReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-danger btn-sm" disabled={busy === "revoke" || !revokeOrg.trim() || !revokeUser.trim() || revokeReason.trim().length < 4}>{busy === "revoke" ? <Loader2 size={14} className="spin" /> : <Ban size={14} />} Revoke</button></div>
          </form>
        </section>
      </div>

      <section className="glass-card">
        <h3><FlaskConical size={15} style={{ verticalAlign: "-2px" }} /> Feature simulator</h3>
        <p>Runs the exact same evaluator as production enforcement, with optional hypothetical overrides layered on top. Nothing is persisted. Includes Phases 36–42 keys such as <code>studio.agent.*</code>, <code>studio.skill.premium</code>, <code>studio.prompt.premium</code>, <code>studio.connector.app</code>, <code>studio.connector.chat_mcp</code>, <code>studio.connector.custom</code>, <code>studio.graph.checkpoint_resume</code> and <code>studio.graph.parallel_subagents</code>; the seeded plan matrix maps spec plan <strong>Plus</strong> to plan key <strong>business</strong>.</p>
        <form onSubmit={simulate} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="sim-org">Workspace ID</label><input id="sim-org" className="input mono" value={simOrg} onChange={(event) => setSimOrg(event.target.value)} placeholder="org_..." /></div>
            <div className="field"><label htmlFor="sim-user">User ID (optional)</label><input id="sim-user" className="input mono" value={simUser} onChange={(event) => setSimUser(event.target.value)} /></div>
            <div className="field">
              <label htmlFor="sim-feature">Feature</label>
              <select id="sim-feature" className="select" value={simFeature} onChange={(event) => setSimFeature(event.target.value)}>
                {featureKeys.map((key) => <option key={key} value={key}>{key}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="sim-operation">Operation (optional)</label><input id="sim-operation" className="input mono" value={simOperation} onChange={(event) => setSimOperation(event.target.value)} placeholder="mcp:list_projects" /></div>
          </div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="sim-platform">Platform kill switch</label>
              <select id="sim-platform" className="select" value={simPlatform} onChange={(event) => setSimPlatform(event.target.value as Tri)}>
                <option value="inherit">Use current state</option>
                <option value="true">Simulate disabled (emergency)</option>
                <option value="false">Simulate not disabled</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="sim-user-enabled">User override</label>
              <select id="sim-user-enabled" className="select" value={simUserEnabled} onChange={(event) => setSimUserEnabled(event.target.value as Tri)}>
                <option value="inherit">None</option><option value="true">Enabled</option><option value="false">Disabled</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="sim-ws-enabled">Workspace override</label>
              <select id="sim-ws-enabled" className="select" value={simWorkspaceEnabled} onChange={(event) => setSimWorkspaceEnabled(event.target.value as Tri)}>
                <option value="inherit">None</option><option value="true">Enabled</option><option value="false">Disabled</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="sim-plan-enabled">Plan policy</label>
              <select id="sim-plan-enabled" className="select" value={simPlanEnabled} onChange={(event) => setSimPlanEnabled(event.target.value as Tri)}>
                <option value="inherit">Use current policy</option><option value="true">Enabled</option><option value="false">Disabled</option>
              </select>
            </div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="sim-user-limit">User limit</label><input id="sim-user-limit" className="input" type="number" min={0} value={simUserLimit} onChange={(event) => setSimUserLimit(event.target.value)} /></div>
            <div className="field"><label htmlFor="sim-ws-limit">Workspace limit</label><input id="sim-ws-limit" className="input" type="number" min={0} value={simWorkspaceLimit} onChange={(event) => setSimWorkspaceLimit(event.target.value)} /></div>
            <div className="field"><label htmlFor="sim-plan-limit">Plan limit</label><input id="sim-plan-limit" className="input" type="number" min={0} value={simPlanLimit} onChange={(event) => setSimPlanLimit(event.target.value)} /></div>
          </div>
          <div>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "simulate" || !simOrg.trim()}>
              {busy === "simulate" ? <Loader2 size={14} className="spin" /> : <Play size={14} />} Run simulation
            </button>
          </div>
        </form>
        {simResult && (
          <div style={{ marginTop: 16 }}>
            <div className={`alert ${simResult.effectiveAccess ? "success" : "error"}`}>
              <strong>{simResult.effectiveAccess ? "Allowed" : "Denied"}</strong> - source: {text((simResult.decision as Record<string, unknown> | undefined)?.source ?? simResult.overrideSource)} - limit: {text((simResult.appliedEntitlement as Record<string, unknown> | undefined)?.limit, "none")}
            </div>
            <pre className="code-block" style={{ padding: 14, overflow: "auto", maxHeight: 320, marginTop: 12 }}>{JSON.stringify(simResult, null, 2)}</pre>
          </div>
        )}
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Policy snapshots</h3>
          {versions.length === 0 ? <p className="muted">No policy snapshots yet.</p> : versions.slice(0, 10).map((version) => (
            <div key={String(version.id)} className="list-row">
              <div>
                <div className="primary mono">{text(version.feature_key)}</div>
                <div className="secondary">{text(version.note, "-")} - {text(version.created_at)}</div>
              </div>
              <span className="badge">v{text(version.version, "1")}</span>
            </div>
          ))}
        </section>
        <section className="glass-card">
          <h3>Recent evaluations</h3>
          {logs.length === 0 ? <p className="muted">No evaluation logs recorded yet.</p> : logs.slice(0, 12).map((log) => (
            <div key={String(log.id)} className="list-row">
              <div>
                <div className="primary mono">{text(log.feature_key)}</div>
                <div className="secondary">{text(log.org_id).slice(0, 12)}... - {text(log.created_at)}</div>
              </div>
              <span className={`badge ${log.allowed ? "success" : "danger"}`}>{log.allowed ? "Allowed" : "Denied"}</span>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
