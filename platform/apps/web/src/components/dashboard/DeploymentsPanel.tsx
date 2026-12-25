"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { GitBranch, Loader2, Play, RotateCcw, Server, TriangleAlert } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface ProjectOption {
  id: string;
  name: string;
  slug: string;
}

export function DeploymentsPanel({
  projects,
  deployments,
  targets,
  providers,
  pools,
  revisions,
}: {
  projects: ProjectOption[];
  deployments: Array<Record<string, unknown>>;
  targets: Array<Record<string, unknown>>;
  providers: Array<Record<string, unknown>>;
  pools: Array<Record<string, unknown>>;
  revisions: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [provider, setProvider] = useState("");
  const [environment, setEnvironment] = useState("production");
  const [targetId, setTargetId] = useState("");
  const [notes, setNotes] = useState("");
  const [rollbackDeploymentId, setRollbackDeploymentId] = useState("");
  const [rollbackReason, setRollbackReason] = useState("");
  const [targetName, setTargetName] = useState("");
  const [targetProviderId, setTargetProviderId] = useState("");
  const [logs, setLogs] = useState<{ deploymentId: string; rows: Array<Record<string, unknown>> } | null>(null);

  async function deploy(event: React.FormEvent) {
    event.preventDefault();
    setBusy("deploy");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ deployment: Record<string, unknown>; idempotent: boolean; route: Record<string, unknown> }>("/api/deployments", {
      method: "POST",
      body: {
        projectId,
        ...(provider ? { provider } : {}),
        environment,
        ...(targetId ? { targetId } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Deployment failed. Check provider configuration and project status.");
      setBusy(null);
      return;
    }
    setNotice(
      result.data?.idempotent
        ? "Deployment request was already processed (idempotent replay)."
        : `Deployment ${text(result.data?.deployment?.status)} via ${text(result.data?.deployment?.provider)}. Each deploy creates an immutable revision in the sandbox.`,
    );
    setNotes("");
    setBusy(null);
    router.refresh();
  }

  async function rollback(event: React.FormEvent) {
    event.preventDefault();
    if (!rollbackDeploymentId) return;
    if (!window.confirm("Roll back to this revision? Rollback creates a new deployment revision; history is preserved.")) return;
    setBusy("rollback");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ deployment: Record<string, unknown> }>("/api/deployments/rollback", {
      method: "POST",
      body: { projectId, targetDeploymentId: rollbackDeploymentId, ...(rollbackReason.trim() ? { reason: rollbackReason.trim() } : {}) },
    });
    if (!result.ok) {
      setError(result.error ?? "Rollback failed.");
      setBusy(null);
      return;
    }
    setNotice("Rollback created a new deployment revision pointing at the selected snapshot.");
    setRollbackDeploymentId("");
    setRollbackReason("");
    setBusy(null);
    router.refresh();
  }

  async function createTarget(event: React.FormEvent) {
    event.preventDefault();
    setBusy("target");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/deployments/targets", {
      method: "POST",
      body: { name: targetName.trim(), ...(targetProviderId ? { providerId: targetProviderId } : {}), type: "custom" },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not create the deployment target.");
      setBusy(null);
      return;
    }
    setNotice("Deployment target created.");
    setTargetName("");
    setBusy(null);
    router.refresh();
  }

  async function loadLogs(deploymentId: string) {
    setBusy(`logs:${deploymentId}`);
    setError(null);
    const result = await apiRequest<{ logs: Array<Record<string, unknown>> }>(`/api/deployments/${deploymentId}`);
    if (!result.ok) setError(result.error ?? "Could not load deployment logs.");
    else setLogs({ deploymentId, rows: result.data?.logs ?? [] });
    setBusy(null);
  }

  const projectDeployments = deployments.filter((row) => !projectId || String(row.project_id) === projectId);

  return (
    <div style={{ display: "grid", gap: 22 }}>
      {error && <div className="alert error"><TriangleAlert size={15} /> {error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>New deployment</h3>
          <p>Builds run inside Phase 7 sandboxes and publish an immutable revision. Choose an explicit provider or let routing pick an active pool.</p>
          {projects.length === 0 ? (
            <p className="muted">Create a project first from the template library.</p>
          ) : (
            <form onSubmit={deploy} className="form-grid" style={{ marginTop: 14 }}>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="dep-project">Project</label>
                  <select id="dep-project" className="select" value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="dep-provider">Provider</label>
                  <select id="dep-provider" className="select" value={provider} onChange={(event) => setProvider(event.target.value)}>
                    <option value="">Automatic (platform pool)</option>
                    <option value="local">Platform-managed sandbox host</option>
                    <option value="vercel">Vercel (requires VERCEL_TOKEN)</option>
                  </select>
                </div>
              </div>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="dep-env">Environment</label>
                  <select id="dep-env" className="select" value={environment} onChange={(event) => setEnvironment(event.target.value)}>
                    <option value="production">production</option>
                    <option value="preview">preview</option>
                    <option value="staging">staging</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="dep-target">Target (optional)</label>
                  <select id="dep-target" className="select" value={targetId} onChange={(event) => setTargetId(event.target.value)}>
                    <option value="">Default routed target</option>
                    {targets.map((target) => <option key={String(target.id)} value={String(target.id)}>{text(target.name)}</option>)}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="dep-notes">Notes (optional)</label>
                <input id="dep-notes" className="input" value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Release notes" maxLength={500} />
              </div>
              <div>
                <button type="submit" className="btn btn-primary" disabled={busy === "deploy" || !projectId}>
                  {busy === "deploy" ? <Loader2 size={15} className="spin" /> : <Play size={15} />} {busy === "deploy" ? "Deploying..." : "Deploy project"}
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="glass-card">
          <h3>Rollback</h3>
          <p>Rollback never mutates a previous deployment. It builds a new deployment from a prior revision snapshot and records a rollback event.</p>
          {projectDeployments.length === 0 ? (
            <p className="muted">No deployments available for this project yet.</p>
          ) : (
            <form onSubmit={rollback} className="form-grid" style={{ marginTop: 14 }}>
              <div className="field">
                <label htmlFor="rb-deployment">Target revision</label>
                <select id="rb-deployment" className="select" value={rollbackDeploymentId} onChange={(event) => setRollbackDeploymentId(event.target.value)}>
                  <option value="">Select a deployment</option>
                  {projectDeployments.map((row) => (
                    <option key={String(row.id)} value={String(row.id)}>
                      {text(row.status)} - {text(row.provider)} - {text(row.created_at).slice(0, 19)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="rb-reason">Reason</label>
                <input id="rb-reason" className="input" value={rollbackReason} onChange={(event) => setRollbackReason(event.target.value)} placeholder="Why are you rolling back?" maxLength={400} />
              </div>
              <div>
                <button type="submit" className="btn btn-soft btn-sm" disabled={busy === "rollback" || !rollbackDeploymentId}>
                  {busy === "rollback" ? <Loader2 size={14} className="spin" /> : <RotateCcw size={14} />} Roll back
                </button>
              </div>
            </form>
          )}
        </section>
      </div>

      <section className="glass-card">
        <h3>Deployment history</h3>
        <div className="table-wrap">
          <table className="data-table" style={{ minWidth: 860 }}>
            <thead><tr><th>When</th><th>Project</th><th>Provider</th><th>Status</th><th>URL</th><th>Revision</th><th /></tr></thead>
            <tbody>
              {projectDeployments.map((row) => {
                const revision = revisions.find((item) => String(item.deployment_id ?? item.id) === String(row.id) || String(item.id) === String(row.revision_id ?? ""));
                return (
                  <tr key={String(row.id)}>
                    <td style={{ whiteSpace: "nowrap" }}>{text(row.created_at).slice(0, 19).replace("T", " ")}</td>
                    <td className="mono" style={{ fontSize: 11.5 }}>{text(row.project_id).slice(0, 10)}...</td>
                    <td>{text(row.provider)}</td>
                    <td><span className={`badge ${row.status === "success" || row.status === "ready" ? "success" : row.status === "failed" ? "danger" : "info"}`}>{text(row.status)}</span></td>
                    <td>{row.url ? <a href={String(row.url)} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{text(row.url)}</a> : "-"}</td>
                    <td className="mono" style={{ fontSize: 11 }}>{revision ? text(revision.revision_hash ?? revision.id).slice(0, 12) : text(row.revision_id, "-").slice(0, 12)}</td>
                    <td>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `logs:${String(row.id)}`} onClick={() => loadLogs(String(row.id))}>
                        {busy === `logs:${String(row.id)}` ? <Loader2 size={13} className="spin" /> : null} Logs
                      </button>
                    </td>
                  </tr>
                );
              })}
              {projectDeployments.length === 0 && <tr><td colSpan={7} className="muted">No deployments yet.</td></tr>}
            </tbody>
          </table>
        </div>
        {logs && (
          <div style={{ marginTop: 14 }}>
            <h4 style={{ margin: "0 0 8px" }}>Logs - {logs.deploymentId.slice(0, 12)}</h4>
            <div className="code-block" style={{ padding: 14, maxHeight: 300, overflow: "auto" }}>
              <pre style={{ margin: 0, whiteSpace: "pre-wrap", fontSize: 12 }}>
                {logs.rows.length === 0 ? "No build events recorded for this deployment." : logs.rows.map((event) => `${text(event.created_at).slice(11, 19)} [${text(event.level ?? event.stage ?? "info")}] ${text(event.message ?? event.event ?? JSON.stringify(event))}`).join("\n")}
              </pre>
            </div>
          </div>
        )}
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><Server size={15} style={{ verticalAlign: "-2px" }} /> Deployment targets</h3>
          <p>Targets describe a provider and optional pool for repeatable deployments.</p>
          {targets.length > 0 && (
            <div style={{ marginTop: 12 }}>
              {targets.map((target) => (
                <div key={String(target.id)} className="list-row">
                  <div>
                    <div className="primary">{text(target.name)}</div>
                    <div className="secondary">{text(target.type)} - {text(target.provider_id, "default provider")}</div>
                  </div>
                  <span className="badge">{text(target.status ?? "active")}</span>
                </div>
              ))}
            </div>
          )}
          <form onSubmit={createTarget} className="form-grid" style={{ marginTop: 14 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="target-name">Target name</label>
                <input id="target-name" className="input" value={targetName} onChange={(event) => setTargetName(event.target.value)} placeholder="Production Vercel" maxLength={120} />
              </div>
              <div className="field">
                <label htmlFor="target-provider">Provider</label>
                <select id="target-provider" className="select" value={targetProviderId} onChange={(event) => setTargetProviderId(event.target.value)}>
                  <option value="">Platform default</option>
                  {providers.map((item) => <option key={String(item.id)} value={String(item.id)}>{text(item.name)}</option>)}
                </select>
              </div>
            </div>
            <div>
              <button type="submit" className="btn btn-soft btn-sm" disabled={busy === "target" || targetName.trim().length < 2}>
                {busy === "target" ? <Loader2 size={14} className="spin" /> : <GitBranch size={14} />} Add target
              </button>
            </div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Provider pools</h3>
          {providers.length === 0 && pools.length === 0 ? (
            <p className="muted">No deployment providers are configured.</p>
          ) : (
            <>
              {providers.map((item) => (
                <div key={String(item.id)} className="list-row">
                  <div>
                    <div className="primary">{text(item.name)}</div>
                    <div className="secondary">Type {text(item.type)} - priority {text(item.priority)}</div>
                  </div>
                  <span className={`badge ${item.status === "active" ? "success" : "warn"}`}>{text(item.status)}</span>
                </div>
              ))}
              {pools.map((pool) => (
                <div key={String(pool.id)} className="list-row">
                  <div>
                    <div className="primary">{text(pool.name)}</div>
                    <div className="secondary">Pool - capacity {text(pool.capacity)} - priority {text(pool.priority)}</div>
                  </div>
                  <span className={`badge ${pool.status === "active" ? "success" : "warn"}`}>{text(pool.status)}</span>
                </div>
              ))}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
