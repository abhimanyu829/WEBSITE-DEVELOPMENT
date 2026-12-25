"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Save } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function TerminalProfileForm({ profile, isNew = false }: { profile: Record<string, unknown> | null; isNew?: boolean }) {
  const router = useRouter();
  const [form, setForm] = useState({
    key: String(profile?.key ?? ""),
    name: String(profile?.name ?? ""),
    description: String(profile?.description ?? ""),
    allowed_executables: Array.isArray(profile?.allowed_executables) ? (profile.allowed_executables as unknown[]).join(", ") : "npm, pnpm",
    allowed_operations: Array.isArray(profile?.allowed_operations) ? (profile.allowed_operations as unknown[]).join(", ") : "test, build",
    cwd_constraint: String(profile?.cwd_constraint ?? "/workspace"),
    max_timeout_ms: String(profile?.max_timeout_ms ?? 300000),
    max_cpu_ms: String(profile?.max_cpu_ms ?? 120000),
    max_memory_mb: String(profile?.max_memory_mb ?? 2048),
    network_egress_allowed: profile?.network_egress_allowed === true,
    approval_required: profile?.approval_required === true,
    priority: String(profile?.priority ?? 100),
    active: profile?.active !== false,
  });
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const payload = {
      name: form.name.trim(),
      description: form.description.trim(),
      allowed_executables: form.allowed_executables.split(",").map((v) => v.trim()).filter(Boolean),
      allowed_operations: form.allowed_operations.split(",").map((v) => v.trim()).filter(Boolean),
      cwd_constraint: form.cwd_constraint.trim(),
      max_timeout_ms: Number(form.max_timeout_ms),
      max_cpu_ms: Number(form.max_cpu_ms),
      max_memory_mb: Number(form.max_memory_mb),
      network_egress_allowed: form.network_egress_allowed,
      approval_required: form.approval_required,
      priority: Number(form.priority),
      active: form.active,
    };
    const result = isNew
      ? await apiRequest("/api/admin/agents/terminal-policies", { method: "POST", body: { key: form.key.trim(), ...payload, reason: reason.trim() } })
      : await apiRequest(`/api/admin/agents/terminal-policies/${String(profile?.id ?? "")}`, { method: "PATCH", body: { patch: payload, reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not save the terminal profile.");
    else {
      setNotice("Terminal policy profile saved. It applies to the next policy evaluation.");
      setReason("");
      router.refresh();
    }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className="glass-card form-grid">
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="form-row">
        <div className="field"><label htmlFor="tp-key">Key</label><input id="tp-key" className="input mono" value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })} disabled={!isNew} placeholder="custom-profile" /></div>
        <div className="field"><label htmlFor="tp-name">Name</label><input id="tp-name" className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
      </div>
      <div className="field"><label htmlFor="tp-desc">Description</label><input id="tp-desc" className="input" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></div>
      <div className="field"><label htmlFor="tp-exe">Allowed executables (comma separated allowlist)</label><input id="tp-exe" className="input mono" value={form.allowed_executables} onChange={(event) => setForm({ ...form, allowed_executables: event.target.value })} /></div>
      <div className="field"><label htmlFor="tp-ops">Allowed operations</label><input id="tp-ops" className="input mono" value={form.allowed_operations} onChange={(event) => setForm({ ...form, allowed_operations: event.target.value })} /></div>
      <div className="form-row">
        <div className="field"><label htmlFor="tp-cwd">Working directory constraint</label><input id="tp-cwd" className="input mono" value={form.cwd_constraint} onChange={(event) => setForm({ ...form, cwd_constraint: event.target.value })} /></div>
        <div className="field"><label htmlFor="tp-budget">Resource budget</label><div style={{ display: "flex", gap: 6 }}><input aria-label="Max timeout ms" className="input" type="number" value={form.max_timeout_ms} onChange={(event) => setForm({ ...form, max_timeout_ms: event.target.value })} /><input aria-label="Max CPU ms" className="input" type="number" value={form.max_cpu_ms} onChange={(event) => setForm({ ...form, max_cpu_ms: event.target.value })} /><input aria-label="Max memory MB" className="input" type="number" value={form.max_memory_mb} onChange={(event) => setForm({ ...form, max_memory_mb: event.target.value })} /></div></div>
      </div>
      <div className="form-row">
        <div className="field"><label htmlFor="tp-priority">Priority</label><input id="tp-priority" className="input" type="number" value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })} /></div>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}><input type="checkbox" checked={form.network_egress_allowed} onChange={(event) => setForm({ ...form, network_egress_allowed: event.target.checked })} /> Network egress allowed (allowlisted domains only)</label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}><input type="checkbox" checked={form.approval_required} onChange={(event) => setForm({ ...form, approval_required: event.target.checked })} /> Approval required</label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} /> Active</label>
      </div>
      <div className="field"><label htmlFor="tp-reason">Reason (audited, elevated permission required)</label><input id="tp-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
      <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy || reason.trim().length < 4 || !form.key.trim() || !form.name.trim()}>{busy ? <Loader2 size={14} className="spin" /> : isNew ? <Plus size={14} /> : <Save size={14} />} Save profile</button></div>
    </form>
  );
}

export function TerminalPolicyActions({ profileId, profileKey, assignments }: { profileId: string; profileKey: string; assignments: { plans?: string[]; users?: string[]; projects?: string[]; exceptions?: string[]; block?: boolean } | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [assign, setAssign] = useState({
    plans: (assignments?.plans ?? []).join(", "),
    users: (assignments?.users ?? []).join(", "),
    projects: (assignments?.projects ?? []).join(", "),
    exceptions: (assignments?.exceptions ?? []).join(", "),
    block: assignments?.block === true,
  });
  const [reason, setReason] = useState("");

  async function act(action: "duplicate" | "rollback" | "set_assignments") {
    if (reason.trim().length < 4) { setError("Enter a reason (min 4 chars) for this audited policy action."); return; }
    setBusy(action);
    setError(null);
    setNotice(null);
    const base = `/api/admin/agents/terminal-policies/${profileId}/actions`;
    let result;
    if (action === "duplicate") {
      const newKey = window.prompt(`New profile key to duplicate ${profileKey}`);
      if (!newKey || !/^[a-z0-9_-]{2,60}$/.test(newKey.trim().toLowerCase())) { setBusy(null); setError("Duplicate cancelled or invalid key."); return; }
      result = await apiRequest(base, { method: "POST", body: { action, newKey: newKey.trim().toLowerCase(), reason: reason.trim() } });
    } else if (action === "rollback") {
      result = await apiRequest(base, { method: "POST", body: { action, reason: reason.trim() } });
    } else {
      result = await apiRequest(base, { method: "POST", body: { action, reason: reason.trim(), assignments: {
        plans: assign.plans.split(",").map((v) => v.trim()).filter(Boolean),
        users: assign.users.split(",").map((v) => v.trim()).filter(Boolean),
        projects: assign.projects.split(",").map((v) => v.trim()).filter(Boolean),
        exceptions: assign.exceptions.split(",").map((v) => v.trim()).filter(Boolean),
        block: assign.block,
      } } });
    }
    if (!result.ok) setError(result.error ?? "Policy action failed.");
    else { setNotice(`${action.replace(/_/g, " ")} completed and audited.`); setReason(""); router.refresh(); }
    setBusy(null);
  }

  return (
    <div className="glass-card" style={{ display: "grid", gap: 10 }}>
      <h3 style={{ margin: 0 }}>Versioning, assignments &amp; rollback</h3>
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>Every change is versioned with immutable history. Assign a profile to plans/users/projects, set exceptions, temporarily block it, duplicate or roll back to the previous version.</p>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="form-row">
        <div className="field"><label htmlFor="tp-assign-plans">Assigned plans</label><input id="tp-assign-plans" className="input" value={assign.plans} onChange={(event) => setAssign({ ...assign, plans: event.target.value })} placeholder="free, pro" /></div>
        <div className="field"><label htmlFor="tp-assign-users">Assigned user IDs</label><input id="tp-assign-users" className="input mono" value={assign.users} onChange={(event) => setAssign({ ...assign, users: event.target.value })} /></div>
      </div>
      <div className="form-row">
        <div className="field"><label htmlFor="tp-assign-projects">Assigned project IDs</label><input id="tp-assign-projects" className="input mono" value={assign.projects} onChange={(event) => setAssign({ ...assign, projects: event.target.value })} /></div>
        <div className="field"><label htmlFor="tp-assign-exceptions">Exceptions (plan/user/project)</label><input id="tp-assign-exceptions" className="input mono" value={assign.exceptions} onChange={(event) => setAssign({ ...assign, exceptions: event.target.value })} /></div>
      </div>
      <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}><input type="checkbox" checked={assign.block} onChange={(event) => setAssign({ ...assign, block: event.target.checked })} /> Temporarily block this profile (except exceptions)</label>
      <div className="field"><label htmlFor="tp-action-reason">Reason (audited)</label><input id="tp-action-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void act("set_assignments")}>Save assignments</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act("duplicate")}>Duplicate</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void act("rollback")}>Rollback to previous version</button>
      </div>
    </div>
  );
}

export function NetworkPolicyPanel({ policies }: { policies: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const policy = policies[0] ?? null;
  const [domains, setDomains] = useState(Array.isArray(policy?.allowed_domains) ? (policy.allowed_domains as unknown[]).join(", ") : "");
  const [cidrs, setCidrs] = useState(Array.isArray(policy?.denied_cidrs) ? (policy.denied_cidrs as unknown[]).join(", ") : "");
  const [rate, setRate] = useState(String(policy?.rate_limit_per_minute ?? 60));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/agents/network-policies", {
      method: "POST",
      body: {
        key: String(policy?.key ?? "default"),
        default_action: "deny",
        allowed_domains: domains.split(",").map((v) => v.trim()).filter(Boolean),
        denied_cidrs: cidrs.split(",").map((v) => v.trim()).filter(Boolean),
        rate_limit_per_minute: Number(rate),
        reason: reason.trim(),
      },
    });
    if (!result.ok) setError(result.error ?? "Could not save network policy.");
    else { setNotice("Network egress policy updated."); setReason(""); router.refresh(); }
    setBusy(false);
  }

  return (
    <form onSubmit={save} className="glass-card form-grid">
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <p className="faint" style={{ fontSize: 12, margin: 0 }}>Egress is default-deny. Cloud metadata and private ranges are always denied. Only allowlisted package registries and approved endpoints are reachable from the isolated runtime.</p>
      <div className="field"><label htmlFor="np-domains">Allowed domains (comma separated)</label><textarea id="np-domains" className="textarea mono" rows={3} value={domains} onChange={(event) => setDomains(event.target.value)} /></div>
      <div className="field"><label htmlFor="np-cidrs">Denied CIDRs (comma separated)</label><input id="np-cidrs" className="input mono" value={cidrs} onChange={(event) => setCidrs(event.target.value)} /></div>
      <div className="field"><label htmlFor="np-rate">Rate limit per minute</label><input id="np-rate" className="input" type="number" min={1} value={rate} onChange={(event) => setRate(event.target.value)} /></div>
      <div className="field"><label htmlFor="np-reason">Reason (audited)</label><input id="np-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
      <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy || reason.trim().length < 4}>{busy ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save network policy</button></div>
    </form>
  );
}

export function AdminSkillsPanel({ skills, pending, canManage }: { skills: Array<Record<string, unknown>>; pending: Array<Record<string, unknown>>; canManage: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  async function decide(skillId: string, decision: "approve" | "reject") {
    if (reason.trim().length < 4) { setError("Enter a reason of at least 4 characters."); return; }
    setBusy(`${decision}:${skillId}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest(`/api/admin/agents/skills/${skillId}`, { method: "PATCH", body: { action: "decide", decision, reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not decide skill approval.");
    else { setNotice(`Skill ${decision === "approve" ? "approved" : "rejected"}. Manifest integrity was verified.`); setReason(""); router.refresh(); }
    setBusy(null);
  }

  async function toggle(skillId: string, active: boolean) {
    if (!canManage) return;
    const why = window.prompt(`${active ? "Enable" : "Disable"} this skill. Reason (audited)`);
    if (!why || why.trim().length < 4) return;
    setBusy(`toggle:${skillId}`);
    const result = await apiRequest(`/api/admin/agents/skills/${skillId}`, { method: "PATCH", body: { action: "update", active, reason: why.trim() } });
    if (!result.ok) setError(result.error ?? "Could not update the skill.");
    else setNotice(`Skill ${active ? "enabled" : "disabled"}.`);
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      {pending.length > 0 && (
        <section className="glass-card">
          <h3>Pending approval queue</h3>
          <div className="field" style={{ maxWidth: 420 }}><label htmlFor="sk-reason">Decision reason (audited)</label><input id="sk-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          <div style={{ marginTop: 10 }}>
            {pending.map((skill) => (
              <div key={String(skill.id)} className="list-row">
                <div>
                  <div className="primary">{text(skill.name)} <span className="badge warn">pending</span></div>
                  <div className="secondary">{text(skill.description)}</div>
                  <div className="faint mono" style={{ fontSize: 11 }}>manifest hash {text(skill.manifest_hash).slice(0, 16)}...</div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || !canManage} onClick={() => void decide(String(skill.id), "approve")}>{busy === `approve:${String(skill.id)}` ? <Loader2 size={13} className="spin" /> : null} Approve</button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null || !canManage} onClick={() => void decide(String(skill.id), "reject")}>Reject</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      <section className="glass-card">
        <h3>Skill catalog</h3>
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead><tr><th>Skill</th><th>Version</th><th>Status</th><th>Tier</th><th>Permissions</th><th>Integrity</th><th /></tr></thead>
            <tbody>
              {skills.map((skill) => (
                <tr key={String(skill.id)}>
                  <td><div className="cell-main">{text(skill.name)}</div><div className="cell-sub mono">{text(skill.key)}</div></td>
                  <td>{text(skill.version)}</td>
                  <td><span className={`badge ${["built_in", "approved"].includes(String(skill.status)) ? "success" : String(skill.status) === "pending" ? "warn" : "danger"}`}>{text(skill.status)}</span></td>
                  <td>{text(skill.tier)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{Array.isArray(skill.permissions) ? (skill.permissions as unknown[]).join(", ") : "-"}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(skill.manifestHash).slice(0, 16)}...</td>
                  <td>{canManage && ["built_in", "approved"].includes(String(skill.status)) ? <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void toggle(String(skill.id), skill.active === false)}>{skill.active === false ? "Enable" : "Disable"}</button> : null}</td>
                </tr>
              ))}
              {skills.length === 0 && <tr><td colSpan={7} className="muted">No skills seeded.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function AdminModelRoutingPanel({ routing }: { routing: { routes: Array<Record<string, unknown>>; models: Array<Record<string, unknown>>; privacyPolicies: Array<Record<string, unknown>> } }) {
  const router = useRouter();
  const TASK_TYPES = ["visual_only", "frontend_functionality", "backend_functionality", "database_modification", "authentication_modification", "payment_modification", "connector_integration", "mcp_functionality", "deployment_modification", "security_configuration", "external_infrastructure_operation", "destructive_operation"];
  const firstModel = routing.models.find((m) => m.enabled !== false) ?? routing.models[0];
  const [taskType, setTaskType] = useState(String(routing.routes[0]?.task_type ?? "frontend_functionality"));
  const existing = routing.routes.find((r) => String(r.task_type) === taskType);
  const [modelConfigId, setModelConfigId] = useState(String(existing?.model_config_id ?? firstModel?.id ?? ""));
  const [fallbackModelConfigId, setFallbackModelConfigId] = useState(String(existing?.fallback_model_config_id ?? ""));
  const [enabled, setEnabled] = useState(existing?.enabled !== false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function selectTask(next: string) {
    setTaskType(next);
    const route = routing.routes.find((r) => String(r.task_type) === next);
    const model = routing.models.find((m) => String(m.id) === String(route?.model_config_id)) ?? firstModel;
    setModelConfigId(String(route?.model_config_id ?? model?.id ?? ""));
    setFallbackModelConfigId(String(route?.fallback_model_config_id ?? ""));
    setEnabled(route?.enabled !== false);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const model = routing.models.find((m) => String(m.id) === modelConfigId);
    if (!model) { setError("Select a model."); return; }
    const fallback = routing.models.find((m) => String(m.id) === fallbackModelConfigId);
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/models/routes", {
      method: "POST",
      body: {
        action: "update_route",
        taskType,
        provider: String(model.provider),
        modelConfigId: String(model.id),
        modelId: String(model.modelId),
        ...(fallback ? { fallbackModelConfigId: String(fallback.id), fallbackProvider: String(fallback.provider), fallbackModelId: String(fallback.modelId) } : {}),
        enabled,
        reason: reason.trim(),
      },
    });
    if (!result.ok) setError(result.error ?? "Could not update task routing.");
    else { setNotice(`Routing for ${taskType} updated. The next task uses the new model. Incompatible fallbacks are never substituted silently.`); setReason(""); router.refresh(); }
    setBusy(false);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card">
        <h3>Per-task model routing</h3>
        <p>The orchestrator asks the model gateway per task category. Disabled or unconfigured models fail closed; fallback only happens to the explicitly configured fallback model with the required capabilities.</p>
        <form onSubmit={save} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="mr-task">Task category</label><select id="mr-task" className="select" value={taskType} onChange={(event) => selectTask(event.target.value)}>{TASK_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}</select></div>
            <div className="field"><label htmlFor="mr-model">Primary model</label><select id="mr-model" className="select" value={modelConfigId} onChange={(event) => setModelConfigId(event.target.value)}>{routing.models.map((model) => <option key={String(model.id)} value={String(model.id)}>{text(model.displayName)} ({text(model.provider)}/{text(model.modelId)}) {model.enabled === false ? "- disabled" : ""}</option>)}</select></div>
            <div className="field"><label htmlFor="mr-fallback">Admin-configured fallback (optional)</label><select id="mr-fallback" className="select" value={fallbackModelConfigId} onChange={(event) => setFallbackModelConfigId(event.target.value)}><option value="">None (fail closed)</option>{routing.models.map((model) => <option key={String(model.id)} value={String(model.id)}>{text(model.displayName)}</option>)}</select></div>
          </div>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Route enabled</label>
          <div className="field"><label htmlFor="mr-reason">Reason (audited)</label><input id="mr-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy || reason.trim().length < 4}>{busy ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save route</button></div>
        </form>
      </section>
      <section className="glass-card">
        <h3>Current routes</h3>
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Task category</th><th>Provider</th><th>Model</th><th>Capabilities</th><th>Fallback</th><th>Enabled</th></tr></thead>
            <tbody>
              {routing.routes.map((route) => (
                <tr key={String(route.id)}>
                  <td className="mono">{text(route.task_type)}</td>
                  <td>{text(route.provider)}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(route.model_id)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{Array.isArray(route.required_capabilities) ? (route.required_capabilities as unknown[]).join(", ") : "-"}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{text(route.fallback_model_id, "-")}</td>
                  <td><span className={`badge ${route.enabled !== false ? "success" : "warn"}`}>{route.enabled !== false ? "enabled" : "disabled"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card">
        <h3>Model privacy policies</h3>
        {routing.privacyPolicies.map((policy) => (
          <div key={String(policy.id)} className="list-row">
            <div><div className="primary">{text(policy.name)} <span className="mono faint" style={{ fontSize: 11 }}>{text(policy.key)}</span></div><div className="secondary">Retention: {text(policy.data_retention_policy)} - Training: {text(policy.training_data_usage)} - Context: {text(policy.context_transmission_policy)} - Max context: {text(policy.max_source_context_bytes)} bytes</div></div>
            <span className={`badge ${policy.secret_redaction !== false ? "success" : "danger"}`}>Secret redaction {policy.secret_redaction !== false ? "on" : "off"}</span>
          </div>
        ))}
        <p className="faint" style={{ fontSize: 11.5, marginTop: 10 }}>Privacy policies control retention, training-data prohibition, regional processing, context size, secret redaction and sensitive-file exclusions before context reaches any model. Self-hosted endpoints can be configured with AGENT_MODEL_PROVIDER_URL.</p>
      </section>
    </div>
  );
}

export function AdminPrivacyPolicyForm({ policy }: { policy: Record<string, unknown> }) {
  const router = useRouter();
  const [form, setForm] = useState({
    data_retention_policy: String(policy.data_retention_policy ?? "none"),
    training_data_usage: String(policy.training_data_usage ?? "prohibited"),
    regional_processing: String(policy.regional_processing ?? ""),
    dpa_reference: String(policy.dpa_reference ?? ""),
    context_transmission_policy: String(policy.context_transmission_policy ?? "redacted_minimal"),
    max_source_context_bytes: String(policy.max_source_context_bytes ?? 120000),
    secret_redaction: policy.secret_redaction !== false,
    self_hosted: policy.self_hosted === true,
  });
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/models/routes", {
      method: "POST",
      body: {
        action: "update_privacy",
        key: String(policy.key ?? "default"),
        reason: reason.trim(),
        patch: {
          ...form,
          max_source_context_bytes: Number(form.max_source_context_bytes),
        },
      },
    });
    if (!result.ok) setError(result.error ?? "Could not update privacy policy.");
    else { setNotice("Privacy policy updated. Applies to the next model planning call."); setReason(""); router.refresh(); }
    setBusy(false);
  }

  return (
    <form onSubmit={save} className="glass-card" style={{ marginTop: 10, display: "grid", gap: 8 }}>
      <strong style={{ fontSize: 12.5 }}>Edit privacy policy: {String(policy.name)}</strong>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="form-row">
        <div className="field"><label htmlFor={`pp-ret-${String(policy.id)}`}>Data retention</label><select id={`pp-ret-${String(policy.id)}`} className="select" value={form.data_retention_policy} onChange={(event) => setForm({ ...form, data_retention_policy: event.target.value })}><option value="none">none</option><option value="zero_retention">zero_retention</option><option value="30_days">30_days</option><option value="provider_policy">provider_policy</option></select></div>
        <div className="field"><label htmlFor={`pp-train-${String(policy.id)}`}>Training data usage</label><select id={`pp-train-${String(policy.id)}`} className="select" value={form.training_data_usage} onChange={(event) => setForm({ ...form, training_data_usage: event.target.value })}><option value="prohibited">prohibited</option><option value="allowed">allowed</option></select></div>
        <div className="field"><label htmlFor={`pp-ctx-${String(policy.id)}`}>Context transmission</label><select id={`pp-ctx-${String(policy.id)}`} className="select" value={form.context_transmission_policy} onChange={(event) => setForm({ ...form, context_transmission_policy: event.target.value })}><option value="redacted_minimal">redacted_minimal</option><option value="redacted_full">redacted_full</option><option value="none">none (block transmission)</option></select></div>
      </div>
      <div className="form-row">
        <div className="field"><label htmlFor={`pp-region-${String(policy.id)}`}>Regional processing requirement</label><input id={`pp-region-${String(policy.id)}`} className="input" value={form.regional_processing} onChange={(event) => setForm({ ...form, regional_processing: event.target.value })} placeholder="e.g. eu, in, us" /></div>
        <div className="field"><label htmlFor={`pp-dpa-${String(policy.id)}`}>DPA reference</label><input id={`pp-dpa-${String(policy.id)}`} className="input" value={form.dpa_reference} onChange={(event) => setForm({ ...form, dpa_reference: event.target.value })} placeholder="DPA document reference" /></div>
        <div className="field"><label htmlFor={`pp-bytes-${String(policy.id)}`}>Max source context bytes</label><input id={`pp-bytes-${String(policy.id)}`} className="input" type="number" min={1024} value={form.max_source_context_bytes} onChange={(event) => setForm({ ...form, max_source_context_bytes: event.target.value })} /></div>
      </div>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}><input type="checkbox" checked={form.secret_redaction} onChange={(event) => setForm({ ...form, secret_redaction: event.target.checked })} /> Secret redaction</label>
        <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}><input type="checkbox" checked={form.self_hosted} onChange={(event) => setForm({ ...form, self_hosted: event.target.checked })} /> Self-hosted permitted</label>
      </div>
      <div className="field"><label htmlFor={`pp-reason-${String(policy.id)}`}>Reason (audited)</label><input id={`pp-reason-${String(policy.id)}`} className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
      <div><button type="submit" className="btn btn-soft btn-sm" disabled={busy || reason.trim().length < 4}>{busy ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save privacy policy</button></div>
    </form>
  );
}

export function AdminSecuritySettings({ initialView }: { initialView: Record<string, unknown> }) {
  const router = useRouter();
  const [thresholds, setThresholds] = useState(JSON.stringify(initialView.riskThresholds ?? { low: 20, high: 60, critical: 85 }));
  const [usageLimits, setUsageLimits] = useState(JSON.stringify(initialView.usageLimits ?? { maxActiveSessionsPerUser: 5, maxConcurrentAgentsPerOrg: 10, maxPreviewSessionsPerOrg: 5, maxTerminalExecutionsPerDay: 500, maxConnectorExecutionsPerDay: 1000, maxMcpOperationsPerDay: 500, maxAgentExecutionMs: 100000, maxTerminalDurationMs: 300000, maxTokensPerTask: 32000 }));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const rules = Array.isArray(initialView.rules) ? (initialView.rules as Array<Record<string, unknown>>) : [];

  async function saveThresholds(event: React.FormEvent) {
    event.preventDefault();
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(thresholds) as Record<string, unknown>; } catch { setError("Thresholds must be valid JSON."); return; }
    setBusy("thresholds");
    setError(null);
    const result = await apiRequest("/api/admin/security/settings", { method: "POST", body: { action: "set_setting", key: "security.risk_thresholds", value: parsed, reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not save thresholds.");
    else { setNotice("Risk thresholds updated; applies to the next event."); setReason(""); router.refresh(); }
    setBusy(null);
  }

  async function saveUsageLimits(event: React.FormEvent) {
    event.preventDefault();
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(usageLimits) as Record<string, unknown>; } catch { setError("Usage limits must be valid JSON."); return; }
    setBusy("usage");
    setError(null);
    const result = await apiRequest("/api/admin/security/settings", { method: "POST", body: { action: "set_setting", key: "security.usage_limits", value: parsed, reason: reason.trim() } });
    if (!result.ok) setError(result.error ?? "Could not save usage limits.");
    else { setNotice("Runtime usage budgets updated and enforced for new workloads."); setReason(""); router.refresh(); }
    setBusy(null);
  }

  async function toggleRule(rule: Record<string, unknown>) {
    const why = window.prompt(`Reason to ${rule.active === false ? "enable" : "disable"} rule ${String(rule.key)} (audited)`);
    if (!why || why.trim().length < 4) return;
    setBusy(`rule:${String(rule.id)}`);
    setError(null);
    const result = await apiRequest("/api/admin/security/settings", { method: "POST", body: { action: "update_rule", id: String(rule.id), patch: { active: rule.active === false }, reason: why.trim() } });
    if (!result.ok) setError(result.error ?? "Could not update rule.");
    else { setNotice("Response rule updated; takes effect for the next event."); router.refresh(); }
    setBusy(null);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card">
        <h3>Risk thresholds</h3>
        <form onSubmit={saveThresholds} className="form-grid" style={{ marginTop: 10 }}>
          <div className="field"><label htmlFor="ss-thresh">Thresholds JSON</label><textarea id="ss-thresh" className="textarea mono" rows={2} value={thresholds} onChange={(event) => setThresholds(event.target.value)} /></div>
          <div className="field"><label htmlFor="ss-reason">Reason (audited)</label><input id="ss-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || reason.trim().length < 4}>{busy === "thresholds" ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save thresholds</button></div>
        </form>
      </section>
      <section className="glass-card">
        <h3>Runtime usage budgets (D.8 / D.11)</h3>
        <p className="faint" style={{ fontSize: 12 }}>Admin-configurable limits enforced before new sessions, agents, previews, terminal requests, connector executions and MCP operations start. Workloads exceeding a limit are throttled/stopped with a structured reason.</p>
        <form onSubmit={saveUsageLimits} className="form-grid" style={{ marginTop: 10 }}>
          <div className="field"><label htmlFor="ss-usage">Usage limits JSON</label><textarea id="ss-usage" className="textarea mono" rows={4} value={usageLimits} onChange={(event) => setUsageLimits(event.target.value)} /></div>
          <div className="field"><label htmlFor="ss-usage-reason">Reason (audited)</label><input id="ss-usage-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || reason.trim().length < 4}>{busy === "usage" ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save usage budgets</button></div>
        </form>
      </section>
      <section className="glass-card">
        <h3>Response rules</h3>
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="data-table" style={{ minWidth: 900 }}>
            <thead><tr><th>Key</th><th>Category</th><th>Min severity</th><th>Min confidence</th><th>Min risk</th><th>Action</th><th>Human</th><th>Active</th><th /></tr></thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={String(rule.id)}>
                  <td className="mono">{text(rule.key)}</td>
                  <td>{text(rule.category)}</td>
                  <td>{text(rule.min_severity)}</td>
                  <td>{text(rule.min_confidence)}</td>
                  <td>{text(rule.min_risk_score)}</td>
                  <td><span className="badge info">{text(rule.action)}</span></td>
                  <td>{rule.require_human !== false ? "yes" : "no (auto)"}</td>
                  <td><span className={`badge ${rule.active !== false ? "success" : "warn"}`}>{rule.active !== false ? "active" : "inactive"}</span></td>
                  <td><button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void toggleRule(rule)}>{rule.active !== false ? "Disable" : "Enable"}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="glass-card">
        <h3>Policy settings</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 760 }}>
            <thead><tr><th>Key</th><th>Value</th><th>Description</th><th>Updated</th></tr></thead>
            <tbody>
              {(Array.isArray(initialView.settings) ? (initialView.settings as Array<Record<string, unknown>>) : []).map((setting) => (
                <tr key={String(setting.id)}>
                  <td className="mono">{text(setting.key)}</td>
                  <td className="mono" style={{ fontSize: 11 }}>{JSON.stringify(setting.value ?? {})}</td>
                  <td>{text(setting.description, "-")}</td>
                  <td>{text(setting.updated_at, "-")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
