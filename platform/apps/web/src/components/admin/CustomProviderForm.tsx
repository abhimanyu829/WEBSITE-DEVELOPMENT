"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest } from "@/lib/api-client";

type Capabilities = { tool_calling?: boolean; streaming?: boolean; vision?: boolean; max_context?: number };

export interface ProviderFormInitial {
  providerKey: string;
  displayName: string;
  providerType: string;
  baseUrl: string;
  apiKeyEnvVar: string;
  defaultModelId: string;
  modelsAvailable: string[];
  capabilities: Capabilities;
  isEnabled: boolean;
  isDefaultFallback: boolean;
  timeoutMs: number;
  maxRetries: number;
  notes: string;
  envConfigured?: boolean;
}

const EMPTY: ProviderFormInitial = {
  providerKey: "",
  displayName: "",
  providerType: "openai_compatible",
  baseUrl: "",
  apiKeyEnvVar: "",
  defaultModelId: "",
  modelsAvailable: [],
  capabilities: { tool_calling: true, streaming: true, vision: false, max_context: 128000 },
  isEnabled: false,
  isDefaultFallback: false,
  timeoutMs: 60000,
  maxRetries: 2,
  notes: "",
  envConfigured: false,
};

export function CustomProviderForm({ mode, initial }: { mode: "create" | "edit"; initial?: ProviderFormInitial }) {
  const router = useRouter();
  const [form, setForm] = useState<ProviderFormInitial>(initial ?? EMPTY);
  const [modelsText, setModelsText] = useState((initial?.modelsAvailable ?? []).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, unknown> | null>(null);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const models = modelsText.split(/[\n,]/).map((m) => m.trim()).filter(Boolean);
    const payload = {
      ...(mode === "create" ? { providerKey: form.providerKey.trim().toLowerCase() } : {}),
      displayName: form.displayName.trim(),
      providerType: form.providerType,
      baseUrl: form.baseUrl.trim(),
      apiKeyEnvVar: form.apiKeyEnvVar.trim(),
      defaultModelId: form.defaultModelId.trim() || null,
      modelsAvailable: models,
      capabilities: form.capabilities,
      isEnabled: form.isEnabled,
      isDefaultFallback: form.isDefaultFallback,
      timeoutMs: Math.max(1000, Math.trunc(Number(form.timeoutMs) || 60000)),
      maxRetries: Math.max(0, Math.min(5, Math.trunc(Number(form.maxRetries) || 0))),
      notes: form.notes.trim() || null,
    };
    const key = encodeURIComponent(form.providerKey.trim().toLowerCase());
    const result = await apiRequest<{ provider: Record<string, unknown> }>(mode === "create" ? "/api/admin/models/providers" : `/api/admin/models/providers/${key}`, {
      method: mode === "create" ? "POST" : "PATCH",
      body: payload,
    });
    if (!result.ok) {
      setError(result.error ?? "Could not save the custom provider.");
      setBusy(false);
      return;
    }
    setNotice(mode === "create" ? "Custom provider created." : "Custom provider updated.");
    setBusy(false);
    if (mode === "create") router.push(`/admin/models/providers/${encodeURIComponent(form.providerKey.trim().toLowerCase())}`);
    else router.refresh();
  }

  async function testConnection() {
    if (mode !== "edit") {
      setNotice("Save the provider first, then run Test Connection from the edit page.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>(`/api/admin/models/providers/${encodeURIComponent(form.providerKey)}/test-connection`, { method: "POST", body: {} });
    if (!result.ok) {
      setError(result.error ?? "Connection test failed.");
      setTestResult(null);
      setBusy(false);
      return;
    }
    setTestResult(result.data);
    const r = (result.data?.result ?? result.data) as Record<string, unknown> | undefined;
    setNotice(r?.ok === true ? `Connection successful (${r.latencyMs ?? "?"} ms).` : `Connection failed: ${String(r?.error ?? "provider error")}`);
    setBusy(false);
    router.refresh();
  }

  return (
    <form onSubmit={save} style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card" style={{ display: "grid", gap: 12 }}>
        <h3>Provider configuration</h3>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="cp-key">Provider key (unique slug)</label>
            <input id="cp-key" className="input" value={form.providerKey} disabled={mode === "edit"} onChange={(e) => setForm({ ...form, providerKey: e.target.value })} placeholder="groq" required />
          </div>
          <div className="field">
            <label htmlFor="cp-name">Display name</label>
            <input id="cp-name" className="input" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} placeholder="Groq" required />
          </div>
          <div className="field">
            <label htmlFor="cp-type">Provider type</label>
            <select id="cp-type" className="select" value={form.providerType} onChange={(e) => setForm({ ...form, providerType: e.target.value })}>
              <option value="openai_compatible">openai_compatible</option>
              <option value="anthropic_compatible">anthropic_compatible</option>
              <option value="custom">custom</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="cp-base">Base URL (HTTPS remote; HTTP only localhost/127.0.0.1/::1)</label>
            <input id="cp-base" className="input" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.groq.com/openai/v1" required />
          </div>
          <div className="field">
            <label htmlFor="cp-env">API key env var name (never the key value)</label>
            <input
              id="cp-env"
              className="input mono"
              list="cp-env-suggestions"
              value={form.apiKeyEnvVar}
              onChange={(e) => setForm({ ...form, apiKeyEnvVar: e.target.value.toUpperCase() })}
              placeholder="TOKENROUTER_API_KEY"
              required
            />
            <datalist id="cp-env-suggestions">
              <option value="OPENAI_API_KEY" />
              <option value="ANTHROPIC_API_KEY" />
              <option value="GOOGLE_AI_API_KEY" />
              <option value="OPENROUTER_API_KEY" />
              <option value="GROQ_API_KEY" />
              <option value="TOGETHER_API_KEY" />
              <option value="DEEPSEEK_API_KEY" />
              <option value="XAI_API_KEY" />
              <option value="FIREWORKS_API_KEY" />
              <option value="PERPLEXITY_API_KEY" />
              <option value="CEREBRAS_API_KEY" />
              <option value="OLLAMA_API_KEY" />
            </datalist>
            <span className="hint">
              {mode === "edit" ? (
                form.envConfigured ? "✅ Configured (detected from .env). The secret value is never displayed." : "❌ Not set in .env. Add it to the server .env and restart/reload."
              ) : (
                "Use any built-in name or custom *_API_KEY (e.g. TOKENROUTER_API_KEY). Add the secret to the server .env — never stored in the DB."
              )}
            </span>
          </div>
          <div className="field">
            <label htmlFor="cp-default-model">Default model ID (optional)</label>
            <input id="cp-default-model" className="input" value={form.defaultModelId} onChange={(e) => setForm({ ...form, defaultModelId: e.target.value })} placeholder="llama-3.3-70b-versatile" />
          </div>
          <div className="field">
            <label htmlFor="cp-timeout">Timeout (ms)</label>
            <input id="cp-timeout" className="input" type="number" min={1000} max={600000} value={form.timeoutMs} onChange={(e) => setForm({ ...form, timeoutMs: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="cp-retries">Max retries (0-5)</label>
            <input id="cp-retries" className="input" type="number" min={0} max={5} value={form.maxRetries} onChange={(e) => setForm({ ...form, maxRetries: Number(e.target.value) })} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="cp-models">Models available (comma or newline separated)</label>
          <textarea id="cp-models" className="input" rows={3} value={modelsText} onChange={(e) => setModelsText(e.target.value)} placeholder="llama-3.3-70b-versatile, mixtral-8x7b-32768" />
          <span className="hint">You can also fetch the provider model list from the Models page after saving.</span>
        </div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.capabilities.tool_calling === true} onChange={(e) => setForm({ ...form, capabilities: { ...form.capabilities, tool_calling: e.target.checked } })} /> Tool calling</label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.capabilities.streaming === true} onChange={(e) => setForm({ ...form, capabilities: { ...form.capabilities, streaming: e.target.checked } })} /> Streaming</label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.capabilities.vision === true} onChange={(e) => setForm({ ...form, capabilities: { ...form.capabilities, vision: e.target.checked } })} /> Vision</label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>Max context <input className="input" style={{ width: 120 }} type="number" min={1000} value={form.capabilities.max_context ?? 128000} onChange={(e) => setForm({ ...form, capabilities: { ...form.capabilities, max_context: Number(e.target.value) } })} /></label>
        </div>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.isEnabled} onChange={(e) => setForm({ ...form, isEnabled: e.target.checked })} /> Enabled</label>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.isDefaultFallback} onChange={(e) => setForm({ ...form, isDefaultFallback: e.target.checked })} /> Default fallback preference</label>
        </div>
        <div className="field">
          <label htmlFor="cp-notes">Notes</label>
          <textarea id="cp-notes" className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving..." : mode === "create" ? "Add provider" : "Save changes"}</button>
          {mode === "edit" && <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void testConnection()}>Test connection</button>}
        </div>
        {testResult && <pre className="mono" style={{ fontSize: 11, overflow: "auto" }}>{JSON.stringify(testResult, null, 2)}</pre>}
        <p className="muted" style={{ fontSize: 12 }}>The secret value is never stored in the database, returned to the browser or logged. Only the env var name and configured / not configured presence are shown.</p>
      </section>
    </form>
  );
}
