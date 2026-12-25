"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

export function AdminCustomConnectors({ customConnectors: initial }: { customConnectors: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [connectors, setConnectors] = useState(initial);
  const [form, setForm] = useState({ key: "", name: "", baseUrl: "", authType: "bearer", allowedHosts: "", operations: "list_items:GET:/items", reason: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    const result = await apiRequest<{ customConnectors: Array<Record<string, unknown>> }>("/api/admin/connectors/custom");
    if (result.ok && result.data?.customConnectors) setConnectors(result.data.customConnectors);
  }

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const operations = form.operations.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
      const [key, method, path, ...rest] = line.split(":");
      const normalizedMethod = method?.toUpperCase() === "POST" ? "POST" : "GET";
      const normalizedPath = (method?.toUpperCase() === "GET" || method?.toUpperCase() === "POST") ? path : method;
      return { key: (key ?? "").trim(), method: normalizedMethod, path: (normalizedPath ?? "").trim(), ...(rest.length ? { description: rest.join(":") } : {}) };
    }).filter((op) => op.key && op.path);
    if (operations.length === 0) {
      setError("Add at least one operation in the form key:METHOD:/path.");
      return;
    }
    setBusy("create");
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/admin/connectors/custom", {
      method: "POST",
      body: {
        key: form.key.trim(),
        name: form.name.trim(),
        baseUrl: form.baseUrl.trim(),
        authType: form.authType.trim(),
        allowedHosts: form.allowedHosts.split(",").map((value) => value.trim()).filter(Boolean),
        operations,
        reason: form.reason.trim(),
      },
    });
    if (!result.ok) setError(result.error ?? "Could not create the custom connector.");
    else {
      setNotice(`Custom connector ${form.key.trim()} created (status coming_soon until tested). Requires studio.connector.custom entitlement.`);
      setForm({ ...form, key: "", name: "", baseUrl: "", allowedHosts: "", reason: "" });
      await refresh();
      router.refresh();
    }
    setBusy(null);
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <section className="glass-card">
        <h3><Plus size={15} style={{ verticalAlign: "-2px" }} /> Register custom connector</h3>
        <p>Custom REST connectors are defined per workspace behind the <code>studio.connector.custom</code> feature gate. They are not connectable until a connection test succeeds.</p>
        <form onSubmit={create} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="cc-key">Key</label><input id="cc-key" className="input mono" value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })} /></div>
            <div className="field"><label htmlFor="cc-name">Name</label><input id="cc-name" className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
            <div className="field"><label htmlFor="cc-url">Base URL</label><input id="cc-url" className="input mono" value={form.baseUrl} onChange={(event) => setForm({ ...form, baseUrl: event.target.value })} placeholder="https://api.example.com" /></div>
          </div>
          <div className="field"><label htmlFor="cc-ops">Operations (one per line: key:METHOD:/path)</label><textarea id="cc-ops" className="textarea mono" rows={3} value={form.operations} onChange={(event) => setForm({ ...form, operations: event.target.value })} /></div>
          <div className="form-row">
            <div className="field"><label htmlFor="cc-auth">Auth type</label><input id="cc-auth" className="input mono" value={form.authType} onChange={(event) => setForm({ ...form, authType: event.target.value })} /></div>
            <div className="field"><label htmlFor="cc-hosts">Additional allowed hosts (comma)</label><input id="cc-hosts" className="input mono" value={form.allowedHosts} onChange={(event) => setForm({ ...form, allowedHosts: event.target.value })} /></div>
            <div className="field"><label htmlFor="cc-why">Reason (audited)</label><input id="cc-why" className="input" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></div>
          </div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || !form.key.trim() || !form.name.trim() || !form.reason.trim()}>{busy === "create" ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Create custom connector</button></div>
        </form>
      </section>
      <section className="glass-card">
        <h3>Workspace custom connectors</h3>
        {connectors.length === 0 ? <p className="muted">No custom connectors defined.</p> : connectors.map((connector) => (
          <div key={String(connector.id ?? connector.key)} className="list-row">
            <div>
              <div className="primary">{text(connector.name)} <span className="mono faint">{text(connector.key)}</span> <span className={`badge ${connector.status === "available" ? "success" : "warn"}`}>{text(connector.status)}</span></div>
              <div className="secondary mono" style={{ fontSize: 11 }}>{text(connector.baseUrl ?? connector.base_url)} · ops: {Array.isArray(connector.operations) ? (connector.operations as Array<Record<string, unknown>>).map((op) => text(op.key)).join(", ") : "-"}</div>
            </div>
            <span className="faint">{text(connector.created_at)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
