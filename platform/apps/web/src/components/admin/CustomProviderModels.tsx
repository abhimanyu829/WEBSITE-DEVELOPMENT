"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiRequest } from "@/lib/api-client";

export function CustomProviderModels({ providerKey, initialModels, defaultModelId }: { providerKey: string; initialModels: string[]; defaultModelId: string | null }) {
  const router = useRouter();
  const [models, setModels] = useState<string[]>(initialModels);
  const [selected, setSelected] = useState<string[]>(initialModels);
  const [defaultModel, setDefaultModel] = useState(defaultModelId ?? initialModels[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function fetchModels() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ models: string[] }>(`/api/admin/models/providers/${encodeURIComponent(providerKey)}/models`, { method: "POST", body: {} });
    if (!result.ok) {
      setError(result.error ?? "Could not fetch models from provider.");
      setBusy(false);
      return;
    }
    const fetched = result.data?.models ?? [];
    setModels(fetched);
    setSelected((prev) => Array.from(new Set([...prev.filter((m) => fetched.includes(m)), ...fetched])));
    if (!defaultModel && fetched[0]) setDefaultModel(fetched[0]);
    setNotice(`Fetched ${fetched.length} model(s) from provider.`);
    setBusy(false);
  }

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest(`/api/admin/models/providers/${encodeURIComponent(providerKey)}`, {
      method: "PATCH",
      body: { modelsAvailable: selected, defaultModelId: defaultModel.trim() ? defaultModel.trim() : null },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not save models.");
      setBusy(false);
      return;
    }
    setNotice("Model selection saved.");
    setBusy(false);
    router.refresh();
  }

  const options = Array.from(new Set([...models, ...initialModels])).sort((a, b) => a.localeCompare(b));

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card" style={{ display: "grid", gap: 12 }}>
        <h3>Models for {providerKey}</h3>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void fetchModels()}>Fetch models</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>Save selection</button>
        </div>
        <div className="field">
          <label htmlFor="cp-model-default">Default model ID</label>
          <input id="cp-model-default" className="input" value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} placeholder="llama-3.3-70b-versatile" />
        </div>
        <div style={{ display: "grid", gap: 6, maxHeight: 420, overflow: "auto" }}>
          {options.map((model) => (
            <label key={model} style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={selected.includes(model)} onChange={(e) => setSelected((prev) => (e.target.checked ? Array.from(new Set([...prev, model])) : prev.filter((m) => m !== model)))} />
              <span className="mono" style={{ fontSize: 12 }}>{model}</span>
            </label>
          ))}
          {options.length === 0 && <p className="muted">No models yet. Click Fetch models or add a default model on the provider edit page.</p>}
        </div>
      </section>
    </div>
  );
}
