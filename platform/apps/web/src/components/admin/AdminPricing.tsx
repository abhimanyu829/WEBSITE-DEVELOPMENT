"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminPricing({
  models,
  pricing,
}: {
  models: Array<Record<string, unknown>>;
  pricing: Array<Record<string, unknown>>;
}) {
  const router = useRouter();
  const [modelConfigId, setModelConfigId] = useState(String(models[0]?.id ?? ""));
  const [inputPrice, setInputPrice] = useState("0");
  const [outputPrice, setOutputPrice] = useState("0");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/models/pricing", {
      method: "POST",
      body: {
        modelConfigId,
        inputPricePerMtok: Number(inputPrice),
        outputPricePerMtok: Number(outputPrice),
        reason: reason.trim(),
      },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not create the pricing version.");
      setBusy(false);
      return;
    }
    setNotice("New model pricing version created and audited.");
    setReason("");
    setBusy(false);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 20 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <h3>Create pricing version</h3>
          <p>Pricing versions are immutable snapshots used for credit charging estimates. Changes are audited.</p>
          <form onSubmit={create} className="form-grid" style={{ marginTop: 12 }}>
            <div className="field">
              <label htmlFor="pr-model">Model</label>
              <select id="pr-model" className="select" value={modelConfigId} onChange={(event) => setModelConfigId(event.target.value)}>
                <option value="">Select a model</option>
                {models.map((model) => <option key={String(model.id)} value={String(model.id)}>{text(model.name ?? model.model_id)} ({text(model.provider)})</option>)}
              </select>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="pr-input">Input INR per 1M tokens</label><input id="pr-input" className="input" type="number" min={0} step="0.01" value={inputPrice} onChange={(event) => setInputPrice(event.target.value)} /></div>
              <div className="field"><label htmlFor="pr-output">Output INR per 1M tokens</label><input id="pr-output" className="input" type="number" min={0} step="0.01" value={outputPrice} onChange={(event) => setOutputPrice(event.target.value)} /></div>
            </div>
            <div className="field"><label htmlFor="pr-reason">Reason (audited)</label><input id="pr-reason" className="input" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy || !modelConfigId || reason.trim().length < 4}>{busy ? <Loader2 size={14} className="spin" /> : <Save size={14} />} Save pricing</button></div>
          </form>
        </section>
        <section className="glass-card">
          <h3>Models</h3>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data-table" style={{ minWidth: 620 }}>
              <thead><tr><th>Model</th><th>Provider</th><th>Enabled</th><th>Credit multiplier</th></tr></thead>
              <tbody>
                {models.map((model) => (
                  <tr key={String(model.id)}>
                    <td><div className="cell-main">{text(model.name ?? model.model_id)}</div><div className="cell-sub mono">{text(model.model_id ?? model.id)}</div></td>
                    <td>{text(model.provider)}</td>
                    <td><span className={`badge ${model.enabled === false ? "" : "success"}`}>{model.enabled === false ? "disabled" : "enabled"}</span></td>
                    <td>{text(model.credit_multiplier ?? model.credits_per_call, "-")}</td>
                  </tr>
                ))}
                {models.length === 0 && <tr><td colSpan={4} className="muted">No models configured.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <section className="glass-card">
        <h3>Pricing history</h3>
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table className="data-table" style={{ minWidth: 800 }}>
            <thead><tr><th>Model config</th><th>Version</th><th>Input / 1M</th><th>Output / 1M</th><th>Reason</th><th>Created</th></tr></thead>
            <tbody>
              {pricing.map((row) => (
                <tr key={String(row.id)}>
                  <td className="mono" style={{ fontSize: 11.5 }}>{text(row.model_config_id).slice(0, 18)}...</td>
                  <td>v{text(row.version, "1")}</td>
                  <td>Rs {text(row.input_price_per_mtok ?? row.input_price_per_million, "0")}</td>
                  <td>Rs {text(row.output_price_per_mtok ?? row.output_price_per_million, "0")}</td>
                  <td>{text(row.reason ?? (row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>).reason : null), "-")}</td>
                  <td>{text(row.created_at, "-")}</td>
                </tr>
              ))}
              {pricing.length === 0 && <tr><td colSpan={6} className="muted">No pricing versions yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
