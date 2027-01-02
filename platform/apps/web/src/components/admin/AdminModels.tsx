"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, Cpu, KeyRound, Loader2, Pencil, Plus, Power, Star, Trash2, TriangleAlert, X } from "lucide-react";
import { MODEL_PROVIDERS, PLAN_IDS, type AiModelConfigRow, type ModelProvider, type PlanId } from "@getlayers/shared";

interface ProviderStatus {
  configured: boolean;
  envKey: string;
}

export interface CustomProviderSummary {
  providerKey: string;
  displayName: string;
  providerType: string;
  baseUrl: string;
  isEnabled: boolean;
  envConfigured: boolean;
  healthStatus: string;
  defaultModelId: string | null;
  modelsCount: number;
  modelsSample: string[];
}

const ALL_TOOLS = ["create_file", "update_file", "delete_file", "replace_in_file"];

const PROVIDER_LABEL: Record<ModelProvider, string> = {
  getlayers: "Studio Local Engine (built-in)",
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Gemini",
  openrouter: "OpenRouter",
};

interface FormState {
  provider: ModelProvider;
  model_id: string;
  display_name: string;
  description: string;
  is_enabled: boolean;
  allowed_plans: PlanId[];
  max_tokens_per_run: number;
  rate_limit_per_minute: number;
  system_prompt: string;
  allowed_tools: string[];
  input_price_per_mtok: number;
  output_price_per_mtok: number;
  is_default: boolean;
}

const EMPTY: FormState = {
  provider: "openai",
  model_id: "",
  display_name: "",
  description: "",
  is_enabled: false,
  allowed_plans: ["pro", "enterprise"],
  max_tokens_per_run: 12000,
  rate_limit_per_minute: 20,
  system_prompt: "",
  allowed_tools: ["create_file", "update_file", "delete_file", "replace_in_file"],
  input_price_per_mtok: 0,
  output_price_per_mtok: 0,
  is_default: false,
};

export function AdminModels({
  models,
  providerStatus,
  customProviders = [],
}: {
  models: AiModelConfigRow[];
  providerStatus: Record<string, ProviderStatus>;
  customProviders?: CustomProviderSummary[];
}) {
  const router = useRouter();
  const [items, setItems] = useState(models);
  const [modal, setModal] = useState<"create" | "edit" | null>(null);
  const [editing, setEditing] = useState<AiModelConfigRow | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setItems(models);
  }, [models]);

  function openCreate() {
    setForm(EMPTY);
    setEditing(null);
    setError(null);
    setNotice(null);
    setModal("create");
  }

  function openEdit(model: AiModelConfigRow) {
    setForm({
      provider: model.provider,
      model_id: model.model_id,
      display_name: model.display_name,
      description: model.description,
      is_enabled: model.is_enabled,
      allowed_plans: model.allowed_plans,
      max_tokens_per_run: model.max_tokens_per_run,
      rate_limit_per_minute: model.rate_limit_per_minute,
      system_prompt: model.system_prompt ?? "",
      allowed_tools: model.allowed_tools ?? [],
      input_price_per_mtok: Number(model.input_price_per_mtok ?? 0),
      output_price_per_mtok: Number(model.output_price_per_mtok ?? 0),
      is_default: model.is_default,
    });
    setEditing(model);
    setError(null);
    setNotice(null);
    setModal("edit");
  }

  function togglePlan(plan: PlanId) {
    setForm((prev) => ({
      ...prev,
      allowed_plans: prev.allowed_plans.includes(plan) ? prev.allowed_plans.filter((p) => p !== plan) : [...prev.allowed_plans, plan],
    }));
  }

  function toggleTool(tool: string) {
    setForm((prev) => ({
      ...prev,
      allowed_tools: prev.allowed_tools.includes(tool) ? prev.allowed_tools.filter((t) => t !== tool) : [...prev.allowed_tools, tool],
    }));
  }

  async function save() {
    if (busy) return;
    if (form.model_id.trim().length < 2) return setError("Model ID is required (for example gpt-4.1).");
    if (form.display_name.trim().length < 2) return setError("Display name is required.");
    if (form.allowed_plans.length === 0) return setError("Allow at least one plan.");
    if (form.provider !== "getlayers" && !providerStatus[form.provider]?.configured) {
      // Allowed: admin can stage a config before adding the key. It fails closed at call time.
    }
    setBusy("save");
    setError(null);
    const payload = {
      provider: form.provider,
      model_id: form.model_id.trim(),
      display_name: form.display_name.trim(),
      description: form.description.trim(),
      is_enabled: form.is_enabled,
      allowed_plans: form.allowed_plans,
      max_tokens_per_run: Number(form.max_tokens_per_run),
      rate_limit_per_minute: Number(form.rate_limit_per_minute),
      system_prompt: form.system_prompt.trim() || null,
      allowed_tools: form.allowed_tools,
      input_price_per_mtok: Number(form.input_price_per_mtok),
      output_price_per_mtok: Number(form.output_price_per_mtok),
      is_default: form.is_default,
    };
    try {
      const response = await fetch(modal === "create" ? "/api/admin/models" : `/api/admin/models/${editing?.id}`, {
        method: modal === "create" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not save the model configuration.");
        setBusy(null);
        return;
      }
      const saved = json.data.model as AiModelConfigRow;
      setItems((prev) => {
        const next = modal === "create" ? [...prev, saved] : prev.map((m) => (m.id === saved.id ? saved : m));
        return saved.is_default ? next.map((m) => (m.id === saved.id ? m : { ...m, is_default: false })) : next;
      });
      setModal(null);
      setEditing(null);
      setNotice(`Model “${saved.display_name}” saved. Only enabled models allowed on a user's plan appear in the Studio.`);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while saving the model.");
      setBusy(null);
    }
  }

  async function patchModel(model: AiModelConfigRow, patch: Record<string, unknown>, key: string, successMessage: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/models/${model.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Update failed.");
        setBusy(null);
        return;
      }
      const saved = json.data.model as AiModelConfigRow;
      setItems((prev) => {
        let next = prev.map((m) => (m.id === saved.id ? saved : m));
        if (saved.is_default) next = next.map((m) => (m.id === saved.id ? m : { ...m, is_default: false }));
        return next;
      });
      setNotice(successMessage);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while updating the model.");
      setBusy(null);
    }
  }

  async function removeModel(model: AiModelConfigRow) {
    if (!window.confirm(`Delete or disable “${model.display_name}”? Models with run history are disabled instead of deleted.`)) return;
    setBusy(`delete:${model.id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/models/${model.id}`, { method: "DELETE" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not remove the model.");
        setBusy(null);
        return;
      }
      setItems((prev) => prev.filter((m) => m.id !== model.id).map((m) => (m.id === model.id ? { ...m, is_enabled: false, is_default: false } : m)));
      setNotice(`“${model.display_name}” removed. If it had run history it stays disabled for auditability.`);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while removing the model.");
      setBusy(null);
    }
  }

  return (
    <>
      {error && <div className="alert error" style={{ marginBottom: 16 }}><TriangleAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {error}</div>}
      {notice && <div className="alert success" style={{ marginBottom: 16 }}><CheckCircle2 size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {notice}</div>}

      <div className="glass-card" style={{ marginBottom: 18, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div>
          <h3 style={{ marginBottom: 4 }}>Strict model control</h3>
          <p>Disabled models, models not allowed on the workspace plan, and models missing a provider key are rejected with explicit errors — never silently swapped. Token budget, per-minute limits and extra system instructions are enforced by the gateway.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          <Plus size={16} /> Add model
        </button>
      </div>

      <div className="table-wrap">
        <table className="data-table" style={{ minWidth: 1040 }}>
          <thead>
            <tr>
              <th>Model</th>
              <th>Provider & key</th>
              <th>Allowed plans</th>
              <th>Budget / rate</th>
              <th>Default</th>
              <th>Enabled</th>
              <th style={{ textAlign: "right" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((model) => {
              const status = model.provider === "getlayers" ? { configured: true, envKey: "Built-in" } : providerStatus[model.provider] ?? { configured: false, envKey: "unknown" };
              const toggling = busy === `toggle:${model.id}`;
              const isDefault = model.is_default && model.is_enabled;
              return (
                <tr key={model.id}>
                  <td style={{ maxWidth: 260 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="badge" style={{ width: 26, height: 26, padding: 0, justifyContent: "center", borderRadius: 9, flex: "0 0 26px" }}>
                        <Cpu size={13} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div className="cell-main">{model.display_name}</div>
                        <div className="cell-sub mono">{model.model_id}</div>
                      </div>
                    </div>
                    <div className="faint" style={{ fontSize: 11.5, marginTop: 6, lineHeight: 1.45 }}>{model.description}</div>
                  </td>
                  <td>
                    <div>{PROVIDER_LABEL[model.provider]}</div>
                    <div style={{ marginTop: 6 }}>
                      {status.configured ? (
                        <span className="badge success"><KeyRound size={11} /> Key ready</span>
                      ) : (
                        <span className="badge danger" title={`Set ${status.envKey} on the server`}><KeyRound size={11} /> Missing {status.envKey}</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="chip-row" style={{ gap: 4 }}>
                      {model.allowed_plans.map((plan) => (
                        <span key={plan} className="badge info" style={{ textTransform: "capitalize" }}>{plan}</span>
                      ))}
                    </div>
                  </td>
                  <td>
                    <div>{model.max_tokens_per_run.toLocaleString("en-IN")} tokens / run</div>
                    <div className="cell-sub">{model.rate_limit_per_minute} calls / min</div>
                  </td>
                  <td>
                    {isDefault ? (
                      <span className="badge success">Default</span>
                    ) : (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => patchModel(model, { is_default: true, is_enabled: true }, `default:${model.id}`, "Default model updated.")} disabled={busy !== null || !model.is_enabled} title={!model.is_enabled ? "Enable the model first" : "Make default for allowed plans"}>
                        {busy === `default:${model.id}` ? <Loader2 size={13} className="spin" /> : <Star size={13} />} Make default
                      </button>
                    )}
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`switch ${model.is_enabled ? "on" : ""}`}
                      aria-label={model.is_enabled ? `Disable ${model.display_name}` : `Enable ${model.display_name}`}
                      aria-pressed={model.is_enabled}
                      disabled={toggling}
                      onClick={() => patchModel(model, { is_enabled: !model.is_enabled, ...(model.is_enabled ? { is_default: false } : {}) }, `toggle:${model.id}`, model.is_enabled ? "Model disabled — it is now hidden from the Studio and rejected by the API." : "Model enabled. It appears only for plans in its allow-list.")}
                    />
                  </td>
                  <td>
                    <div className="cell-actions" style={{ justifyContent: "flex-end" }}>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(model)}>
                        <Pencil size={13} /> Edit
                      </button>
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => void removeModel(model)} disabled={busy === `delete:${model.id}`}>
                        {busy === `delete:${model.id}` ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="glass-card" style={{ marginTop: 22, marginBottom: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div>
          <h3 style={{ marginBottom: 4 }}>Custom provider models</h3>
          <p>Models synced from admin-managed OpenAI-compatible providers (such as unorouter, Groq, DeepSeek, Together AI, Ollama or vLLM). These are served directly to Studio and Pro Editor when allowed by plan policy.</p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link href="/admin/models/providers/plan-policies" className="btn btn-ghost btn-sm">Plan policies (Free / Pro)</Link>
          <Link href="/admin/models/providers" className="btn btn-ghost btn-sm">Manage providers</Link>
          <Link href="/admin/models/providers/new" className="btn btn-primary btn-sm"><Plus size={15} /> Add provider</Link>
        </div>
      </div>

      <div className="table-wrap">
        <table className="data-table" style={{ minWidth: 980 }}>
          <thead>
            <tr>
              <th>Provider</th>
              <th>API key</th>
              <th>Models</th>
              <th>Default model</th>
              <th>Health</th>
              <th>Status</th>
              <th style={{ textAlign: "right" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {customProviders.map((provider) => (
              <tr key={provider.providerKey}>
                <td>
                  <div className="cell-main">{provider.displayName}</div>
                  <div className="cell-sub mono">{provider.providerKey} · {provider.providerType}</div>
                  {provider.baseUrl && <div className="faint mono" style={{ fontSize: 11, marginTop: 4 }}>{provider.baseUrl}</div>}
                </td>
                <td>
                  {provider.envConfigured ? (
                    <span className="badge success"><KeyRound size={11} /> Key ready</span>
                  ) : (
                    <span className="badge danger"><KeyRound size={11} /> Key missing</span>
                  )}
                </td>
                <td>
                  <div className="cell-main">{provider.modelsCount.toLocaleString("en-IN")} {provider.modelsCount === 1 ? "model" : "models"}</div>
                  {provider.modelsSample.length > 0 && (
                    <div className="faint mono" style={{ fontSize: 11, marginTop: 4 }}>
                      {provider.modelsSample.slice(0, 3).join(", ")}
                      {provider.modelsCount > 3 ? ` +${provider.modelsCount - 3} more` : ""}
                    </div>
                  )}
                </td>
                <td className="mono" style={{ fontSize: 12 }}>{provider.defaultModelId ?? "—"}</td>
                <td>
                  <span className={`badge ${provider.healthStatus === "healthy" ? "success" : provider.healthStatus === "degraded" ? "warn" : provider.healthStatus === "down" ? "danger" : ""}`}>
                    {provider.healthStatus}
                  </span>
                </td>
                <td>
                  <span className={`badge ${provider.isEnabled ? "success" : "warn"}`}>
                    {provider.isEnabled ? "Enabled" : "Disabled"}
                  </span>
                </td>
                <td>
                  <div className="cell-actions" style={{ justifyContent: "flex-end" }}>
                    <Link href={`/admin/models/providers/${encodeURIComponent(provider.providerKey)}/models`} className="btn btn-ghost btn-sm">Models</Link>
                    <Link href="/admin/models/providers/plan-policies" className="btn btn-ghost btn-sm">Plans</Link>
                    <Link href={`/admin/models/providers/${encodeURIComponent(provider.providerKey)}`} className="btn btn-ghost btn-sm"><Pencil size={13} /> Edit</Link>
                  </div>
                </td>
              </tr>
            ))}
            {customProviders.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">No custom providers configured yet. Add an OpenAI-compatible provider to surface its models here.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {modal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={modal === "create" ? "Add model" : "Edit model"} onClick={() => (busy === "save" ? null : setModal(null))}>
          <div className="modal wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h3>{modal === "create" ? "Add an AI model" : `Edit ${editing?.display_name}`}</h3>
                <p>These settings are enforced before any provider call. Changes apply to new requests immediately.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={() => setModal(null)} disabled={busy === "save"}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              {error && <div className="alert error">{error}</div>}
              <div className="form-row">
                <div className="field">
                  <label htmlFor="model-provider">Provider</label>
                  <select id="model-provider" className="select" value={form.provider} onChange={(event) => setForm({ ...form, provider: event.target.value as ModelProvider, model_id: event.target.value === "getlayers" ? "studio-local-v1" : form.model_id })}>
                    {MODEL_PROVIDERS.map((provider) => (
                      <option key={provider} value={provider}>{PROVIDER_LABEL[provider]}</option>
                    ))}
                  </select>
                  <span className="hint">
                    {form.provider === "getlayers" ? "Runs locally with no API key. Deterministic CSS-variable, copy and section edits." : `Requires ${providerStatus[form.provider]?.envKey} on the web server. ${providerStatus[form.provider]?.configured ? "Key is configured." : "Key is currently missing — calls will fail closed."}`}
                  </span>
                </div>
                <div className="field">
                  <label htmlFor="model-display">Display name</label>
                  <input id="model-display" className="input" value={form.display_name} onChange={(event) => setForm({ ...form, display_name: event.target.value })} placeholder="e.g. GPT-4.1" maxLength={80} />
                </div>
              </div>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="model-id">Provider model ID</label>
                  <input id="model-id" className="input mono" value={form.model_id} onChange={(event) => setForm({ ...form, model_id: event.target.value })} placeholder="gpt-4.1" maxLength={120} disabled={form.provider === "getlayers"} />
                </div>
                <div className="field">
                  <label htmlFor="model-desc">Short description</label>
                  <input id="model-desc" className="input" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="What is this model best at?" maxLength={300} />
                </div>
              </div>

              <div className="form-row">
                <div className="field">
                  <span className="field-label">Allowed plans</span>
                  <div className="chip-row">
                    {PLAN_IDS.map((plan) => (
                      <button key={plan} type="button" className={`chip ${form.allowed_plans.includes(plan) ? "active" : ""}`} onClick={() => togglePlan(plan)} style={{ textTransform: "capitalize" }}>
                        {plan === "enterprise" ? "Full Stack" : plan}
                      </button>
                    ))}
                  </div>
                  <span className="hint">A workspace on any other plan will not see or be able to invoke this model.</span>
                </div>
                <div className="field">
                  <span className="field-label">Allowed file tools</span>
                  <div className="chip-row">
                    {ALL_TOOLS.map((tool) => (
                      <button key={tool} type="button" className={`chip mono ${form.allowed_tools.includes(tool) ? "active" : ""}`} onClick={() => toggleTool(tool)} style={{ fontSize: 11.5 }}>
                        {tool}
                      </button>
                    ))}
                  </div>
                  <span className="hint">Recorded on the config and shown to the model in its system prompt.</span>
                </div>
              </div>

              <div className="form-row">
                <div className="field">
                  <label htmlFor="model-tokens">Max tokens per run</label>
                  <input id="model-tokens" type="number" min={256} max={128000} className="input" value={form.max_tokens_per_run} onChange={(event) => setForm({ ...form, max_tokens_per_run: Number(event.target.value) })} />
                  <span className="hint">Context estimate above this is rejected before calling the model.</span>
                </div>
                <div className="field">
                  <label htmlFor="model-rate">Rate limit · calls / minute / workspace</label>
                  <input id="model-rate" type="number" min={1} max={600} className="input" value={form.rate_limit_per_minute} onChange={(event) => setForm({ ...form, rate_limit_per_minute: Number(event.target.value) })} />
                </div>
              </div>

              <div className="form-row">
                <div className="field">
                  <label htmlFor="model-in">Input price · ₹ per million tokens</label>
                  <input id="model-in" type="number" min={0} step="0.01" className="input" value={form.input_price_per_mtok} onChange={(event) => setForm({ ...form, input_price_per_mtok: Number(event.target.value) })} />
                </div>
                <div className="field">
                  <label htmlFor="model-out">Output price · ₹ per million tokens</label>
                  <input id="model-out" type="number" min={0} step="0.01" className="input" value={form.output_price_per_mtok} onChange={(event) => setForm({ ...form, output_price_per_mtok: Number(event.target.value) })} />
                </div>
              </div>

              <div className="field">
                <label htmlFor="model-system">Extra system instructions (optional)</label>
                <textarea id="model-system" className="textarea" style={{ minHeight: 90 }} value={form.system_prompt} onChange={(event) => setForm({ ...form, system_prompt: event.target.value })} placeholder="e.g. Always preserve the brand's tone of voice and keep headlines under 8 words." maxLength={8000} />
                <span className="hint">Appended after the immutable safety and JSON-schema instructions. The model can never override path policy, output shape or tool limits.</span>
              </div>

              <div style={{ display: "flex", gap: 22, flexWrap: "wrap" }}>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.is_enabled} onChange={(event) => setForm({ ...form, is_enabled: event.target.checked })} />
                  <span>Enabled — available in the Studio for allowed plans</span>
                </label>
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.is_default} onChange={(event) => setForm({ ...form, is_default: event.target.checked })} />
                  <span>Default model when no model is selected</span>
                </label>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setModal(null)} disabled={busy === "save"}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy === "save"}>
                {busy === "save" ? <Loader2 size={15} className="spin" /> : <Power size={15} />}
                {busy === "save" ? "Saving…" : modal === "create" ? "Add model" : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
