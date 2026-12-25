"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Cable, CheckCircle2, Loader2, Play, Plus, RefreshCw, Trash2, TriangleAlert, Workflow } from "lucide-react";
import type { ConnectorProviderView } from "@/features/connectors/connectors";
import { apiRequest, text } from "@/lib/api-client";

interface ConnectionRow {
  id?: unknown;
  provider_key?: unknown;
  external_account_id?: unknown;
  external_email?: unknown;
  status?: unknown;
  last_tested_at?: unknown;
  created_at?: unknown;
  metadata?: unknown;
}

interface StepDraft {
  connectionId: string;
  action: string;
  input: string;
}

export function IntegrationsPanel({
  providers,
  connections,
  events,
  workflows,
}: {
  providers: ConnectorProviderView[];
  connections: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  workflows: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const activeProviders = useMemo(() => providers.filter((provider) => provider.status === "active"), [providers]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [providerKey, setProviderKey] = useState(activeProviders[0]?.key ?? "");
  const [apiKey, setApiKey] = useState("");
  const [extraJson, setExtraJson] = useState("");
  const [label, setLabel] = useState("");
  const [executeConnectionId, setExecuteConnectionId] = useState(String(connections[0]?.id ?? ""));
  const [executeAction, setExecuteAction] = useState("");
  const [executeInput, setExecuteInput] = useState("{}");
  const [executeResult, setExecuteResult] = useState<string | null>(null);
  const [workflowName, setWorkflowName] = useState("");
  const [workflowSteps, setWorkflowSteps] = useState<StepDraft[]>([{ connectionId: String(connections[0]?.id ?? ""), action: "", input: "{}" }]);
  const connected = connections.filter((row) => row.status === "connected");
  const providerKeyOf = (row: Record<string, unknown> | undefined): string => String(row?.provider_key ?? row?.providerKey ?? "");
  const accountOf = (row: Record<string, unknown>): string =>
    text(row.external_email ?? row.externalEmail ?? row.external_account_id ?? row.externalAccountId, "Account pending");
  const lastTestedOf = (row: Record<string, unknown>): string => text(row.last_tested_at ?? row.lastTestedAt, "never");
  const selectedProvider = providers.find((provider) => provider.key === providerKey);
  const selectedConnection = connections.find((row) => String(row.id) === executeConnectionId);
  const actionsForConnection = providers.find((provider) => provider.key === providerKeyOf(selectedConnection))?.actions ?? [];

  async function connectApiKey(event: React.FormEvent) {
    event.preventDefault();
    setBusy("connect");
    setError(null);
    setNotice(null);
    let extra: Record<string, string> | undefined;
    if (extraJson.trim()) {
      try {
        const parsed = JSON.parse(extraJson) as Record<string, unknown>;
        extra = Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]));
      } catch {
        setError("Extra credentials must be valid JSON.");
        setBusy(null);
        return;
      }
    }
    const result = await apiRequest("/api/connectors", {
      method: "POST",
      body: { providerKey, apiKey: apiKey.trim(), ...(label.trim() ? { label: label.trim() } : {}), ...(extra ? { extra } : {}) },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not connect the provider. The credential was tested and rejected.");
      setBusy(null);
      return;
    }
    setNotice(`${selectedProvider?.name ?? providerKey} connected after a live credential test.`);
    setApiKey("");
    setExtraJson("");
    setLabel("");
    setBusy(null);
    router.refresh();
  }

  async function startOAuth(key: string) {
    setBusy(`oauth:${key}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ authorizeUrl: string }>("/api/connectors/oauth/start", { method: "POST", body: { providerKey: key } });
    if (!result.ok || !result.data?.authorizeUrl) {
      setError(result.error ?? "OAuth is not configured for this provider.");
      setBusy(null);
      return;
    }
    window.location.href = result.data.authorizeUrl;
  }

  async function testConnection(id: string) {
    setBusy(`test:${id}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ ok: boolean; detail: string; account?: string }>(`/api/connectors/${id}`, { method: "POST", body: { action: "test" } });
    if (!result.ok) setError(result.error ?? "Connection test failed.");
    else setNotice(`${result.data?.ok ? "Connection healthy" : "Connection test failed"}: ${result.data?.detail ?? ""}`);
    setBusy(null);
    router.refresh();
  }

  async function revokeConnection(id: string) {
    if (!window.confirm("Revoke this connection? Stored credentials are removed and workflows using it will fail closed.")) return;
    setBusy(`revoke:${id}`);
    setError(null);
    const result = await apiRequest(`/api/connectors/${id}`, { method: "POST", body: { action: "revoke" } });
    if (!result.ok) setError(result.error ?? "Could not revoke the connection.");
    else setNotice("Connection revoked.");
    setBusy(null);
    router.refresh();
  }

  async function runAction(event: React.FormEvent) {
    event.preventDefault();
    setBusy("execute");
    setError(null);
    setNotice(null);
    setExecuteResult(null);
    let parsedInput: Record<string, unknown> = {};
    try {
      parsedInput = executeInput.trim() ? (JSON.parse(executeInput) as Record<string, unknown>) : {};
    } catch {
      setError("Action input must be valid JSON.");
      setBusy(null);
      return;
    }
    const result = await apiRequest<{ summary: string; data: unknown; jobId: string }>(`/api/connectors/${executeConnectionId}`, {
      method: "POST",
      body: { action: "execute", actionKey: executeAction, input: parsedInput },
    });
    if (!result.ok) {
      setError(result.error ?? "Connector action failed.");
      setBusy(null);
      return;
    }
    setExecuteResult(`${result.data?.summary ?? "Action succeeded"}\n\n${JSON.stringify(result.data?.data ?? null, null, 2)}`);
    setNotice("Connector action executed and audited.");
    setBusy(null);
    router.refresh();
  }

  async function createWorkflow(event: React.FormEvent) {
    event.preventDefault();
    setBusy("workflow");
    setError(null);
    setNotice(null);
    const steps: Array<Record<string, unknown>> = [];
    for (const step of workflowSteps) {
      if (!step.connectionId || !step.action) {
        setError("Every workflow step needs a connection and an action.");
        setBusy(null);
        return;
      }
      let input: Record<string, unknown> = {};
      try {
        input = step.input.trim() ? (JSON.parse(step.input) as Record<string, unknown>) : {};
      } catch {
        setError("Workflow step input must be valid JSON.");
        setBusy(null);
        return;
      }
      steps.push({ connectionId: step.connectionId, action: step.action, input });
    }
    const result = await apiRequest("/api/connectors/workflows", {
      method: "POST",
      body: { name: workflowName.trim(), trigger: { type: "manual" }, steps, enabled: true },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not create the workflow.");
      setBusy(null);
      return;
    }
    setNotice("Workflow created.");
    setWorkflowName("");
    setWorkflowSteps([{ connectionId: String(connections[0]?.id ?? ""), action: "", input: "{}" }]);
    setBusy(null);
    router.refresh();
  }

  async function runWorkflow(id: string) {
    setBusy(`run:${id}`);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ status: string; results: Array<Record<string, unknown>> }>(`/api/connectors/workflows/${id}/run`, {
      method: "POST",
      body: { triggerPayload: {} },
    });
    if (!result.ok) setError(result.error ?? "Workflow run failed.");
    else setNotice(`Workflow ${result.data?.status ?? "finished"} with ${result.data?.results?.length ?? 0} step(s).`);
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 22 }}>
      {error && <div className="alert error"><TriangleAlert size={15} /> {error}</div>}
      {notice && <div className="alert success"><CheckCircle2 size={15} /> {notice}</div>}

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Connect a provider</h3>
          <p>Providers are listed as active only when a real adapter with credential test and actions exists. Credentials are tested against the provider before being stored encrypted at rest.</p>
          <form onSubmit={connectApiKey} className="form-grid" style={{ marginTop: 14 }}>
            <div className="field">
              <label htmlFor="conn-provider">Provider</label>
              <select id="conn-provider" className="select" value={providerKey} onChange={(event) => setProviderKey(event.target.value)}>
                {activeProviders.map((provider) => (
                  <option key={provider.key} value={provider.key}>{provider.name}</option>
                ))}
              </select>
              {selectedProvider && <span className="hint">{selectedProvider.description}</span>}
            </div>
            <div className="form-row">
              <div className="field">
                <label htmlFor="conn-key">API key / token</label>
                <input id="conn-key" type="password" className="input" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Paste a provider token" autoComplete="off" />
              </div>
              <div className="field">
                <label htmlFor="conn-label">Label (optional)</label>
                <input id="conn-label" className="input" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="Production account" maxLength={120} />
              </div>
            </div>
            <div className="field">
              <label htmlFor="conn-extra">Extra credentials JSON (optional)</label>
              <input id="conn-extra" className="input mono" value={extraJson} onChange={(event) => setExtraJson(event.target.value)} placeholder='{"accountId":"..."}' />
              <span className="hint">Only include extra fields required by the provider. Values are stored encrypted, never shown again.</span>
            </div>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "connect" || !providerKey || apiKey.trim().length < 4}>
                {busy === "connect" ? <Loader2 size={14} className="spin" /> : <Cable size={14} />} Test and connect
              </button>
              {selectedProvider?.oauthConfigured && (
                <button type="button" className="btn btn-soft btn-sm" disabled={busy === `oauth:${providerKey}`} onClick={() => startOAuth(providerKey)}>
                  {busy === `oauth:${providerKey}` ? <Loader2 size={14} className="spin" /> : null} Connect with OAuth
                </button>
              )}
            </div>
          </form>
        </section>

        <section className="glass-card">
          <h3>Connections</h3>
          {connections.length === 0 ? (
            <p className="muted">No connections yet. Connect a provider to run actions and workflows.</p>
          ) : (
            connections.map((row) => {
              const id = String(row.id ?? (row as ConnectionRow).id);
              const rowProviderKey = providerKeyOf(row);
              const provider = providers.find((item) => item.key === rowProviderKey);
              const meta = (row.metadata ?? {}) as Record<string, unknown>;
              return (
                <div key={id} className="list-row" style={{ alignItems: "flex-start" }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="primary">{provider?.name ?? text(rowProviderKey)} <span className={`badge ${row.status === "connected" ? "success" : "danger"}`}>{text(row.status)}</span></div>
                    <div className="secondary">{accountOf(row)} {meta.label ? `- ${String(meta.label)}` : ""}</div>
                    <div className="faint" style={{ fontSize: 11.5 }}>Last tested: {lastTestedOf(row)}</div>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `test:${id}`} onClick={() => testConnection(id)}>
                      {busy === `test:${id}` ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Test
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `revoke:${id}`} onClick={() => revokeConnection(id)}>
                      <Trash2 size={13} /> Revoke
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </section>
      </div>

      <section className="glass-card">
        <h3>Run an action</h3>
        <p>Actions call the live provider API through the stored connection. Every execution is rate limited, audited and recorded as a job.</p>
        {connected.length === 0 ? (
          <p className="muted">Connect a provider first.</p>
        ) : (
          <form onSubmit={runAction} className="form-grid" style={{ marginTop: 14 }}>
            <div className="form-row">
              <div className="field">
                <label htmlFor="exec-connection">Connection</label>
                <select
                  id="exec-connection"
                  className="select"
                  value={executeConnectionId}
                  onChange={(event) => {
                    setExecuteConnectionId(event.target.value);
                    setExecuteAction("");
                  }}
                >
                  {connected.map((row) => (
                    <option key={String(row.id)} value={String(row.id)}>{text(providerKeyOf(row))} - {text(row.external_account_id ?? row.externalAccountId ?? row.id).slice(0, 16)}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="exec-action">Action</label>
                <select id="exec-action" className="select" value={executeAction} onChange={(event) => setExecuteAction(event.target.value)}>
                  <option value="">Select an action</option>
                  {actionsForConnection.map((action) => (
                    <option key={action} value={action}>{action}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="field">
              <label htmlFor="exec-input">Input JSON</label>
              <textarea id="exec-input" className="textarea mono" rows={3} value={executeInput} onChange={(event) => setExecuteInput(event.target.value)} />
            </div>
            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "execute" || !executeConnectionId || !executeAction}>
                {busy === "execute" ? <Loader2 size={14} className="spin" /> : <Play size={14} />} Execute
              </button>
            </div>
          </form>
        )}
        {executeResult && <pre className="code-block" style={{ marginTop: 14, padding: 14, overflow: "auto", maxHeight: 320 }}>{executeResult}</pre>}
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3><Workflow size={15} style={{ verticalAlign: "-2px" }} /> Workflows</h3>
          <p>Workflows run an ordered list of connection actions. A failing step stops the run and marks it failed.</p>
          {workflows.length > 0 && (
            <div style={{ marginTop: 12 }}>
              {workflows.map((workflow) => (
                <div key={String(workflow.id)} className="list-row">
                  <div>
                    <div className="primary">{text(workflow.name)}</div>
                    <div className="secondary">{Array.isArray(workflow.steps) ? workflow.steps.length : 0} step(s) - {workflow.enabled ? "enabled" : "disabled"}</div>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy === `run:${String(workflow.id)}` || !workflow.enabled} onClick={() => runWorkflow(String(workflow.id))}>
                    {busy === `run:${String(workflow.id)}` ? <Loader2 size={13} className="spin" /> : <Play size={13} />} Run
                  </button>
                </div>
              ))}
            </div>
          )}
          {connected.length === 0 ? (
            <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>Connect a provider to create workflows.</p>
          ) : (
            <form onSubmit={createWorkflow} className="form-grid" style={{ marginTop: 14 }}>
              <div className="field">
                <label htmlFor="wf-name">Workflow name</label>
                <input id="wf-name" className="input" value={workflowName} onChange={(event) => setWorkflowName(event.target.value)} placeholder="Sync repository metadata" maxLength={120} />
              </div>
              {workflowSteps.map((step, index) => {
                const connection = connections.find((row) => String(row.id) === step.connectionId);
                const actionOptions = providers.find((provider) => provider.key === providerKeyOf(connection))?.actions ?? [];
                return (
                  <div key={index} className="form-row" style={{ alignItems: "end" }}>
                    <div className="field">
                      <label>Connection {index + 1}</label>
                      <select
                        className="select"
                        value={step.connectionId}
                        onChange={(event) => setWorkflowSteps((prev) => prev.map((item, i) => (i === index ? { ...item, connectionId: event.target.value, action: "" } : item)))}
                      >
                        {connected.map((row) => (
                          <option key={String(row.id)} value={String(row.id)}>{text(providerKeyOf(row))}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Action</label>
                      <select
                        className="select"
                        value={step.action}
                        onChange={(event) => setWorkflowSteps((prev) => prev.map((item, i) => (i === index ? { ...item, action: event.target.value } : item)))}
                      >
                        <option value="">Select</option>
                        {actionOptions.map((action) => <option key={action} value={action}>{action}</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label>Input JSON</label>
                      <input
                        className="input mono"
                        value={step.input}
                        onChange={(event) => setWorkflowSteps((prev) => prev.map((item, i) => (i === index ? { ...item, input: event.target.value } : item)))}
                      />
                    </div>
                  </div>
                );
              })}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setWorkflowSteps((prev) => [...prev, { connectionId: String(connections[0]?.id ?? ""), action: "", input: "{}" }])}
                >
                  <Plus size={13} /> Add step
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "workflow" || workflowName.trim().length < 2}>
                  {busy === "workflow" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create workflow
                </button>
              </div>
            </form>
          )}
        </section>

        <section className="glass-card">
          <h3>Recent events</h3>
          {events.length === 0 ? (
            <p className="muted">No connector events recorded yet.</p>
          ) : (
            events.slice(0, 25).map((event) => (
              <div key={String(event.id)} className="list-row">
                <div>
                  <div className="primary">{text(event.provider_key)} - {text(event.action_key ?? event.event_type)}</div>
                  <div className="secondary">{text(event.created_at)}</div>
                </div>
                <span className={`badge ${event.status === "succeeded" || event.status === "connected" || event.status === "ok" ? "success" : "warn"}`}>{text(event.status)}</span>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}
