"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Plus, RefreshCw, ShieldCheck, Trash2, Zap } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

type Capabilities = { tool_calling?: boolean; streaming?: boolean; vision?: boolean; max_context?: number };

export interface ModelRow {
  id: string;
  name: string;
  reasoning: boolean;
  image: boolean;
}

export interface HeaderRow {
  name: string;
  value: string;
}

export interface ProviderFormInitial {
  providerKey: string;
  displayName: string;
  providerType: string;
  baseUrl: string;
  apiKeyEnvVar: string;
  hasStoredKey?: boolean;
  apiKeyLast4?: string | null;
  customHeadersKeys?: string[];
  modelMetadata?: Record<string, { name?: string; reasoning?: boolean; image?: boolean }>;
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
  hasStoredKey: false,
  apiKeyLast4: null,
  customHeadersKeys: [],
  modelMetadata: {},
  defaultModelId: "",
  modelsAvailable: [],
  capabilities: { tool_calling: true, streaming: true, vision: false, max_context: 128000 },
  isEnabled: true,
  isDefaultFallback: false,
  timeoutMs: 60000,
  maxRetries: 2,
  notes: "",
  envConfigured: false,
};

function slugFromBaseUrl(baseUrl: string): string {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase().replace(/^api\./, "");
    const first = host.split(".")[0] ?? "custom";
    return first.replace(/[^a-z0-9_-]/g, "").slice(0, 40) || "custom";
  } catch {
    return "";
  }
}

function initialModelRows(init: ProviderFormInitial): ModelRow[] {
  const meta = init.modelMetadata ?? {};
  const ids = init.modelsAvailable.length > 0 ? init.modelsAvailable : init.defaultModelId ? [init.defaultModelId] : [];
  if (ids.length === 0) return [{ id: "", name: "", reasoning: false, image: false }];
  return ids.map((id) => ({
    id,
    name: meta[id]?.name ?? id,
    reasoning: meta[id]?.reasoning === true,
    image: meta[id]?.image === true,
  }));
}

export function CustomProviderForm({ mode, initial }: { mode: "create" | "edit"; initial?: ProviderFormInitial }) {
  const router = useRouter();
  const seed = initial ?? EMPTY;
  const [form, setForm] = useState<ProviderFormInitial>(seed);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [clearApiKey, setClearApiKey] = useState(false);
  const [models, setModels] = useState<ModelRow[]>(() => initialModelRows(seed));
  const [headers, setHeaders] = useState<HeaderRow[]>([{ name: "", value: "" }]);
  const [clearHeaders, setClearHeaders] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState<"save" | "test" | "fetch" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testBadge, setTestBadge] = useState<{ ok: boolean; text: string } | null>(null);

  function headersPayload(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const row of headers) {
      const k = row.name.trim();
      const v = row.value.trim();
      if (k && v) out[k] = v;
    }
    return out;
  }

  function effectiveKey(): string {
    const raw = form.providerKey.trim().toLowerCase();
    if (raw) return raw;
    return slugFromBaseUrl(form.baseUrl);
  }

  async function testConnection() {
    if (!form.baseUrl.trim()) {
      setError("Enter a Base URL before testing.");
      return;
    }
    setBusy("test");
    setError(null);
    setNotice(null);
    setTestBadge(null);
    const result = await apiRequest<{ result: { ok: boolean; latencyMs?: number; error?: string; httpStatus?: number } }>(
      "/api/admin/models/providers/probe",
      {
        method: "POST",
        body: {
          action: "test",
          ...(mode === "edit" ? { providerKey: form.providerKey } : {}),
          baseUrl: form.baseUrl.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          headers: headersPayload(),
        },
      },
    );
    if (!result.ok) {
      const msg = result.error ?? "Connection test failed.";
      setTestBadge({ ok: false, text: msg });
      setError(msg);
      setBusy(null);
      return;
    }
    const r = result.data?.result;
    if (r?.ok) {
      const msg = `Connected successfully (${Math.round(r.latencyMs ?? 0)} ms · HTTP ${r.httpStatus ?? 200}).`;
      setTestBadge({ ok: true, text: msg });
      setNotice(msg);
    } else {
      const msg = r?.error ?? "Provider rejected the connection.";
      setTestBadge({ ok: false, text: msg });
      setError(msg);
    }
    setBusy(null);
  }

  async function fetchModels() {
    if (!form.baseUrl.trim()) {
      setError("Enter a Base URL before fetching models.");
      return;
    }
    setBusy("fetch");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ ok: boolean; models: string[]; latencyMs: number }>(
      "/api/admin/models/providers/probe",
      {
        method: "POST",
        body: {
          action: "fetch_models",
          ...(mode === "edit" ? { providerKey: form.providerKey } : {}),
          baseUrl: form.baseUrl.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          headers: headersPayload(),
        },
      },
    );
    if (!result.ok) {
      setError(result.error ?? "Could not fetch models from provider.");
      setBusy(null);
      return;
    }
    const fetched = result.data?.models ?? [];
    if (fetched.length === 0) {
      setNotice("Endpoint responded, but returned 0 models.");
      setBusy(null);
      return;
    }
    const existingById = new Map(models.filter((m) => m.id.trim()).map((m) => [m.id.trim(), m]));
    const merged: ModelRow[] = fetched.map((id) => {
      const prev = existingById.get(id);
      return prev ?? { id, name: id, reasoning: false, image: false };
    });
    setModels(merged);
    setTestBadge({ ok: true, text: `Fetched ${fetched.length} models (${result.data?.latencyMs ?? "?"} ms).` });
    setNotice(`Fetched ${fetched.length} models. Review, toggle Reasoning/Image, then click Submit.`);
    setBusy(null);
  }

  function toggleAll(field: "reasoning" | "image") {
    const allOn = models.length > 0 && models.every((m) => m[field]);
    setModels((prev) => prev.map((m) => ({ ...m, [field]: !allOn })));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const providerKey = effectiveKey();
    if (!providerKey || providerKey.length < 2) {
      setError("Enter a Provider key (or valid Base URL).");
      return;
    }
    setBusy("save");
    setError(null);
    setNotice(null);
    const cleanModels = models.map((m) => ({ ...m, id: m.id.trim(), name: m.name.trim() || m.id.trim() })).filter((m) => m.id.length > 0);
    const modelIds = Array.from(new Set(cleanModels.map((m) => m.id)));
    const modelMetadata: Record<string, { name?: string; reasoning?: boolean; image?: boolean }> = {};
    for (const m of cleanModels) {
      modelMetadata[m.id] = { name: m.name, reasoning: m.reasoning, image: m.image };
    }
    const customHeaders = headersPayload();
    const payload = {
      ...(mode === "create" ? { providerKey } : {}),
      displayName: (form.displayName.trim() || providerKey).slice(0, 80),
      providerType: form.providerType,
      baseUrl: form.baseUrl.trim(),
      apiKeyEnvVar: form.apiKeyEnvVar.trim() || null,
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(mode === "edit" && clearApiKey ? { clearApiKey: true } : {}),
      ...(Object.keys(customHeaders).length > 0 ? { customHeaders } : {}),
      ...(mode === "edit" && clearHeaders ? { clearHeaders: true } : {}),
      modelMetadata,
      defaultModelId: form.defaultModelId.trim() || modelIds[0] || null,
      modelsAvailable: modelIds,
      capabilities: {
        ...form.capabilities,
        vision: form.capabilities.vision === true || cleanModels.some((m) => m.image),
      },
      isEnabled: form.isEnabled,
      isDefaultFallback: form.isDefaultFallback,
      timeoutMs: Math.max(1000, Math.trunc(Number(form.timeoutMs) || 60000)),
      maxRetries: Math.max(0, Math.min(5, Math.trunc(Number(form.maxRetries) || 0))),
      notes: form.notes.trim() || null,
    };
    const result = await apiRequest<{ provider: Record<string, unknown> }>(
      mode === "create" ? "/api/admin/models/providers" : `/api/admin/models/providers/${encodeURIComponent(providerKey)}`,
      { method: mode === "create" ? "POST" : "PATCH", body: payload },
    );
    if (!result.ok) {
      setError(result.error ?? "Could not save the custom provider.");
      setBusy(null);
      return;
    }
    setApiKey("");
    setHeaders([{ name: "", value: "" }]);
    setNotice(mode === "create" ? "Custom provider added & key encrypted securely." : "Custom provider updated.");
    setBusy(null);
    if (mode === "create") router.push(`/admin/models/providers/${encodeURIComponent(providerKey)}`);
    else router.refresh();
  }

  return (
    <form onSubmit={save} style={{ display: "grid", gap: 18, maxWidth: 820 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}

      <section
        className="glass-card"
        style={{ display: "grid", gap: 16, padding: 24, borderRadius: 18 }}
      >
        <div className="field">
          <label htmlFor="cp-type">Provider API</label>
          <select
            id="cp-type"
            className="select"
            value={form.providerType}
            onChange={(e) => setForm({ ...form, providerType: e.target.value })}
          >
            <option value="openai_compatible">OpenAI Compatible</option>
            <option value="anthropic_compatible">Anthropic Compatible</option>
            <option value="custom">Custom</option>
          </select>
        </div>

        <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div className="field">
            <label htmlFor="cp-key">Provider ID (slug)</label>
            <input
              id="cp-key"
              className="input mono"
              value={form.providerKey}
              disabled={mode === "edit"}
              onChange={(e) => setForm({ ...form, providerKey: e.target.value })}
              placeholder="tokenrouter"
            />
          </div>
          <div className="field">
            <label htmlFor="cp-name">Display name</label>
            <input
              id="cp-name"
              className="input"
              value={form.displayName}
              onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              placeholder="TokenRouter"
            />
          </div>
        </div>

        <div className="field">
          <label htmlFor="cp-base">Base URL</label>
          <input
            id="cp-base"
            className="input"
            value={form.baseUrl}
            onChange={(e) => {
              const next = e.target.value;
              setForm((prev) => ({
                ...prev,
                baseUrl: next,
                providerKey: mode === "create" && !prev.providerKey ? slugFromBaseUrl(next) : prev.providerKey,
              }));
            }}
            placeholder="https://api.myprovider.com/v1"
            required
          />
        </div>

        <div className="field">
          <label htmlFor="cp-apikey">API key</label>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              id="cp-apikey"
              className="input mono"
              type={showKey ? "text" : "password"}
              autoComplete="new-password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                if (clearApiKey) setClearApiKey(false);
              }}
              placeholder={
                mode === "edit" && form.hasStoredKey
                  ? `Saved securely (••••${form.apiKeyLast4 ?? "****"}) — enter new key to replace`
                  : "API key"
              }
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ height: 42, padding: "0 12px" }}
              onClick={() => setShowKey((v) => !v)}
              aria-label={showKey ? "Hide API key" : "Show API key"}
            >
              {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          <span className="hint" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <ShieldCheck size={13} />
            Optional. Leave empty if you manage auth via headers. Encrypted with AES-256-GCM at rest — never shown or logged.
          </span>
          {mode === "edit" && form.hasStoredKey && (
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12, marginTop: 4 }}>
              <input type="checkbox" checked={clearApiKey} onChange={(e) => setClearApiKey(e.target.checked)} />
              Remove saved API key
            </label>
          )}
        </div>

        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 14 }}>Models</strong>
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy !== null}
                onClick={() => void fetchModels()}
                style={{ gap: 6 }}
              >
                <RefreshCw size={13} className={busy === "fetch" ? "spin" : ""} />
                Fetch models
              </button>
              <button type="button" className="btn-link" style={{ fontSize: 12.5 }} onClick={() => toggleAll("reasoning")}>
                Toggle reasoning for all
              </button>
              <button type="button" className="btn-link" style={{ fontSize: 12.5 }} onClick={() => toggleAll("image")}>
                Toggle image for all
              </button>
            </div>
          </div>

          {models.map((row, idx) => (
            <div
              key={idx}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 12,
                padding: 12,
                background: "rgba(255,255,255,0.02)",
                display: "grid",
                gap: 10,
              }}
            >
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 10, alignItems: "end" }}>
                <div className="field" style={{ gap: 4 }}>
                  <label htmlFor={`m-id-${idx}`} style={{ fontSize: 12 }}>ID</label>
                  <input
                    id={`m-id-${idx}`}
                    className="input mono"
                    value={row.id}
                    onChange={(e) => {
                      const val = e.target.value;
                      setModels((prev) => prev.map((m, i) => (i === idx ? { ...m, id: val } : m)));
                    }}
                    placeholder="model-id"
                  />
                </div>
                <div className="field" style={{ gap: 4 }}>
                  <label htmlFor={`m-name-${idx}`} style={{ fontSize: 12 }}>Name</label>
                  <input
                    id={`m-name-${idx}`}
                    className="input"
                    value={row.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setModels((prev) => prev.map((m, i) => (i === idx ? { ...m, name: val } : m)));
                    }}
                    placeholder="Display Name"
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ height: 42, padding: "0 10px" }}
                  aria-label="Remove model"
                  onClick={() => setModels((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : [{ id: "", name: "", reasoning: false, image: false }]))}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              <div style={{ display: "flex", gap: 18 }}>
                <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={row.reasoning}
                    onChange={(e) => setModels((prev) => prev.map((m, i) => (i === idx ? { ...m, reasoning: e.target.checked } : m)))}
                  />
                  Reasoning
                </label>
                <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={row.image}
                    onChange={(e) => setModels((prev) => prev.map((m, i) => (i === idx ? { ...m, image: e.target.checked } : m)))}
                  />
                  Image
                </label>
              </div>
            </div>
          ))}

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ justifyContent: "center", gap: 6 }}
            onClick={() => setModels((prev) => [...prev, { id: "", name: "", reasoning: false, image: false }])}
          >
            <Plus size={14} /> Add model
          </button>
        </div>

        <div style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <strong style={{ fontSize: 14 }}>Headers (optional)</strong>
            {mode === "edit" && (form.customHeadersKeys?.length ?? 0) > 0 && (
              <span className="hint" style={{ fontSize: 12 }}>
                Saved: {form.customHeadersKeys?.join(", ")} (values encrypted)
              </span>
            )}
          </div>
          {headers.map((h, idx) => (
            <div key={idx} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 10 }}>
              <input
                className="input mono"
                value={h.name}
                onChange={(e) => setHeaders((prev) => prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)))}
                placeholder="Header-Name"
                aria-label="Header name"
              />
              <input
                className="input mono"
                type="password"
                autoComplete="new-password"
                value={h.value}
                onChange={(e) => setHeaders((prev) => prev.map((row, i) => (i === idx ? { ...row, value: e.target.value } : row)))}
                placeholder="value"
                aria-label="Header value"
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ height: 42, padding: "0 10px" }}
                aria-label="Remove header"
                onClick={() => setHeaders((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : [{ name: "", value: "" }]))}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ justifyContent: "center", gap: 6 }}
            onClick={() => setHeaders((prev) => [...prev, { name: "", value: "" }])}
          >
            <Plus size={14} /> Add header
          </button>
          {mode === "edit" && (form.customHeadersKeys?.length ?? 0) > 0 && (
            <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
              <input type="checkbox" checked={clearHeaders} onChange={(e) => setClearHeaders(e.target.checked)} />
              Remove saved custom headers
            </label>
          )}
        </div>

        <div>
          <button
            type="button"
            className="btn-link"
            style={{ fontSize: 12.5 }}
            onClick={() => setShowAdvanced((v) => !v)}
          >
            {showAdvanced ? "Hide advanced settings" : "Advanced settings (env var fallback, timeout, retries)"}
          </button>
          {showAdvanced && (
            <div style={{ display: "grid", gap: 12, marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
              <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div className="field">
                  <label htmlFor="cp-env">Env var fallback (optional)</label>
                  <input
                    id="cp-env"
                    className="input mono"
                    value={form.apiKeyEnvVar}
                    onChange={(e) => setForm({ ...form, apiKeyEnvVar: e.target.value.toUpperCase() })}
                    placeholder="TOKENROUTER_API_KEY"
                  />
                </div>
                <div className="field">
                  <label htmlFor="cp-default-model">Default model ID</label>
                  <input
                    id="cp-default-model"
                    className="input mono"
                    value={form.defaultModelId}
                    onChange={(e) => setForm({ ...form, defaultModelId: e.target.value })}
                    placeholder="Uses first model above"
                  />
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
              <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
                <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.isEnabled} onChange={(e) => setForm({ ...form, isEnabled: e.target.checked })} /> Enabled</label>
                <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.isDefaultFallback} onChange={(e) => setForm({ ...form, isDefaultFallback: e.target.checked })} /> Default fallback</label>
              </div>
              <div className="field">
                <label htmlFor="cp-notes">Notes</label>
                <textarea id="cp-notes" className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
            </div>
          )}
        </div>

        {testBadge && (
          <div className={`alert ${testBadge.ok ? "success" : "error"}`} style={{ fontSize: 13 }}>
            {testBadge.text}
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 10, paddingTop: 4 }}>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy !== null}
            onClick={() => void testConnection()}
            style={{ gap: 7, minHeight: 44 }}
          >
            <Zap size={15} />
            {busy === "test" ? "Testing..." : "Test connection"}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy !== null}
            style={{ minHeight: 44, justifyContent: "center" }}
          >
            {busy === "save" ? "Saving..." : "Submit"}
          </button>
        </div>
      </section>
    </form>
  );
}
