"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiRequest, text } from "@/lib/api-client";

type Row = Record<string, unknown>;

function Notice({ error, ok }: { error: string | null; ok: string | null }) {
  if (error) return <div className="alert error" style={{ marginTop: 12 }}>{error}</div>;
  if (ok) return <div className="alert success" style={{ marginTop: 12 }}>{ok}</div>;
  return null;
}

export function TemplateCreateForm({ categories }: { categories: Row[] }) {
  const router = useRouter();
  const [form, setForm] = useState({
    templateKey: "",
    categoryKey: String(categories[0]?.category_key ?? "transactional"),
    name: "",
    description: "",
    subjectLine: "",
    preheaderText: "",
    htmlBody: "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Email</title></head><body><h1>{{headline|Hello}}</h1><p>Hello {{recipient_name}},</p></body></html>",
    plainTextBody: "Hello {{recipient_name}},",
    changeNote: "Initial version",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function submit() {
    setBusy(true); setError(null); setOk(null);
    const result = await apiRequest<{ template: Row }>("/api/admin/email/templates", { method: "POST", body: form });
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Could not create template."); return; }
    const templateId = result.data?.template?.id ? String(result.data.template.id) : "";
    setOk("Template draft and version 1 created.");
    if (templateId) router.push(`/admin/email/templates/${templateId}`);
  }
  return (
    <section className="glass-card" style={{ display: "grid", gap: 12 }}>
      <h3 style={{ margin: 0 }}>Create template</h3>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12 }}>
        <div className="field"><label htmlFor="tpl-key">Template key</label><input id="tpl-key" className="input" value={form.templateKey} onChange={(e) => setForm({ ...form, templateKey: e.target.value })} placeholder="billing.custom_notice" /></div>
        <div className="field"><label htmlFor="tpl-name">Name</label><input id="tpl-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="tpl-cat">Category</label><select id="tpl-cat" className="input" value={form.categoryKey} onChange={(e) => setForm({ ...form, categoryKey: e.target.value })}>{categories.map((c) => <option key={String(c.category_key)} value={String(c.category_key)}>{text(c.display_name)} ({text(c.category_key)})</option>)}</select></div>
        <div className="field"><label htmlFor="tpl-subject">Subject line</label><input id="tpl-subject" className="input" value={form.subjectLine} onChange={(e) => setForm({ ...form, subjectLine: e.target.value })} /></div>
        <div className="field"><label htmlFor="tpl-preheader">Preheader</label><input id="tpl-preheader" className="input" value={form.preheaderText} onChange={(e) => setForm({ ...form, preheaderText: e.target.value })} /></div>
        <div className="field"><label htmlFor="tpl-note">Change note</label><input id="tpl-note" className="input" value={form.changeNote} onChange={(e) => setForm({ ...form, changeNote: e.target.value })} /></div>
      </div>
      <div className="field"><label htmlFor="tpl-desc">Description</label><input id="tpl-desc" className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
      <div className="field"><label htmlFor="tpl-html">HTML body (inline CSS, double-brace variables supported)</label><textarea id="tpl-html" className="input" style={{ minHeight: 220, fontFamily: "monospace", fontSize: 12 }} value={form.htmlBody} onChange={(e) => setForm({ ...form, htmlBody: e.target.value })} /></div>
      <div className="field"><label htmlFor="tpl-text">Plain text body</label><textarea id="tpl-text" className="input" style={{ minHeight: 90, fontFamily: "monospace", fontSize: 12 }} value={form.plainTextBody} onChange={(e) => setForm({ ...form, plainTextBody: e.target.value })} /></div>
      <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit()}>{busy ? "Creating..." : "Create draft template"}</button></div>
      <Notice error={error} ok={ok} />
    </section>
  );
}

export function TemplateEditor({ template, versions, categories, sampleVariables, availableVariables }: { template: Row; versions: Row[]; categories: Row[]; sampleVariables: Record<string, string>; availableVariables: string[] }) {
  const router = useRouter();
  const current = versions.find((v) => v.id === template.current_version_id) ?? versions[0] ?? {};
  const [form, setForm] = useState({
    name: String(template.name ?? ""),
    description: String(template.description ?? ""),
    categoryKey: String(template.category_key ?? "transactional"),
    senderFromName: String(template.sender_from_name ?? ""),
    senderFromEmail: String(template.sender_from_email ?? ""),
    replyToEmail: String(template.reply_to_email ?? ""),
    subjectLine: String(current.subject_line ?? ""),
    preheaderText: String(current.preheader_text ?? ""),
    htmlBody: String(current.html_body ?? ""),
    plainTextBody: String(current.plain_text_body ?? ""),
    changeNote: "Admin edit",
    submitForReview: false,
  });
  const [selectedVersionId, setSelectedVersionId] = useState(String(current.id ?? ""));
  const [preview, setPreview] = useState<Row | null>(null);
  const [testTo, setTestTo] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const selectedVersion = versions.find((v) => String(v.id) === selectedVersionId);

  async function saveMetadata() {
    setBusy("meta"); setError(null); setOk(null);
    const result = await apiRequest(`/api/admin/email/templates/${String(template.id)}`, { method: "PUT", body: { name: form.name, description: form.description, categoryKey: form.categoryKey, senderFromName: form.senderFromName || null, senderFromEmail: form.senderFromEmail || null, replyToEmail: form.replyToEmail || null } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Could not save template."); return; }
    setOk("Template metadata saved."); router.refresh();
  }
  async function saveVersion() {
    setBusy("version"); setError(null); setOk(null);
    const result = await apiRequest(`/api/admin/email/templates/${String(template.id)}/versions`, { method: "POST", body: { subjectLine: form.subjectLine, preheaderText: form.preheaderText, htmlBody: form.htmlBody, plainTextBody: form.plainTextBody, changeNote: form.changeNote, submitForReview: form.submitForReview } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Could not save version."); return; }
    setOk("New draft version saved. Preview and test it, then approve to make it live."); router.refresh();
  }
  async function runPreview() {
    setBusy("preview"); setError(null);
    const result = await apiRequest<Row>(`/api/admin/email/templates/${String(template.id)}/preview`, { method: "POST", body: { versionId: selectedVersionId || null } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Preview failed."); return; }
    setPreview(result.data ?? null);
  }
  async function approve() {
    setBusy("approve"); setError(null); setOk(null);
    const result = await apiRequest(`/api/admin/email/templates/${String(template.id)}/approve`, { method: "POST", body: { versionId: selectedVersionId || null } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Approve failed."); return; }
    setOk("Version approved and is now live."); router.refresh();
  }
  async function sendTest() {
    if (!confirm) { setError("Confirm the test send before sending."); return; }
    setBusy("test"); setError(null); setOk(null);
    const result = await apiRequest<{ result: Row }>(`/api/admin/email/templates/${String(template.id)}/test-send`, { method: "POST", body: { to: testTo, versionId: selectedVersionId || null, confirm: true } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Test send failed."); return; }
    setOk(`Test processed: ${text(result.data?.result?.status, "sent")}${result.data?.result?.simulated ? " (simulated in demo mode)" : ""}.`); setConfirm(false);
  }
  function loadVersion(versionId: string) {
    setSelectedVersionId(versionId);
    const version = versions.find((v) => String(v.id) === versionId);
    if (version) setForm({ ...form, subjectLine: String(version.subject_line ?? ""), preheaderText: String(version.preheader_text ?? ""), htmlBody: String(version.html_body ?? ""), plainTextBody: String(version.plain_text_body ?? ""), changeNote: `Based on version ${String(version.version)}` });
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="glass-card">
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div><h3 style={{ margin: 0 }}>{text(template.template_key)}</h3><p className="muted" style={{ margin: "4px 0 0" }}>Status: <span className="badge">{text(template.status)}</span> · Current version: {text(current.version, "-")}</p></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link className="btn btn-ghost btn-sm" href={`/admin/email/templates/${String(template.id)}/versions`}>Version history</Link>
            <Link className="btn btn-ghost btn-sm" href={`/admin/email/templates/${String(template.id)}/preview`}>Preview page</Link>
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(210px,1fr))", gap: 12, marginTop: 14 }}>
          <div className="field"><label>Name</label><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="field"><label>Category</label><select className="input" value={form.categoryKey} onChange={(e) => setForm({ ...form, categoryKey: e.target.value })}>{categories.map((c) => <option key={String(c.category_key)} value={String(c.category_key)}>{text(c.display_name)}</option>)}</select></div>
          <div className="field"><label>From name override</label><input className="input" value={form.senderFromName} onChange={(e) => setForm({ ...form, senderFromName: e.target.value })} /></div>
          <div className="field"><label>From email override</label><input className="input" value={form.senderFromEmail} onChange={(e) => setForm({ ...form, senderFromEmail: e.target.value })} /></div>
          <div className="field"><label>Reply-to override</label><input className="input" value={form.replyToEmail} onChange={(e) => setForm({ ...form, replyToEmail: e.target.value })} /></div>
        </div>
        <div style={{ marginTop: 12 }}><button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void saveMetadata()}>Save template metadata</button></div>
      </section>

      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Template version editor</h3>
        <div style={{ display: "grid", gap: 12 }}>
          <div className="field"><label>Editing version</label><select className="input" value={selectedVersionId} onChange={(e) => loadVersion(e.target.value)}>{versions.map((v) => <option key={String(v.id)} value={String(v.id)}>v{String(v.version)} — {text(v.status)}</option>)}</select></div>
          <div className="field"><label>Subject line</label><input className="input" value={form.subjectLine} onChange={(e) => setForm({ ...form, subjectLine: e.target.value })} /></div>
          <div className="field"><label>Preheader text</label><input className="input" value={form.preheaderText} onChange={(e) => setForm({ ...form, preheaderText: e.target.value })} /></div>
          <div className="field"><label>HTML body</label><textarea className="input" style={{ minHeight: 280, fontFamily: "monospace", fontSize: 12 }} value={form.htmlBody} onChange={(e) => setForm({ ...form, htmlBody: e.target.value })} /></div>
          <div className="field"><label>Plain text fallback</label><textarea className="input" style={{ minHeight: 100, fontFamily: "monospace", fontSize: 12 }} value={form.plainTextBody} onChange={(e) => setForm({ ...form, plainTextBody: e.target.value })} /></div>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <div className="field" style={{ flex: 1, minWidth: 220 }}><label>Change note</label><input className="input" value={form.changeNote} onChange={(e) => setForm({ ...form, changeNote: e.target.value })} /></div>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={form.submitForReview} onChange={(e) => setForm({ ...form, submitForReview: e.target.checked })} /> Submit for review</label>
          </div>
          <p className="faint" style={{ fontSize: 12 }}>Available variables: {availableVariables.slice(0, 48).join(", ")}</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void saveVersion()}>Save as new version</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void runPreview()}>Preview selected version</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void approve()}>Approve selected version</button>
          </div>
        </div>
        <Notice error={error} ok={ok} />
      </section>

      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Preview &amp; test send</h3>
        <p className="muted">Preview renders the selected version with sample variables. Desktop/mobile/dark mode previews are shown below; dark-mode styles are embedded via prefers-color-scheme.</p>
        {preview && (
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <span className="badge info">Subject: {String(preview.subject ?? "")}</span>
              <span className={`badge ${(preview.accessibility as Row | undefined)?.passed ? "success" : "warn"}`}>Accessibility: {(preview.accessibility as Row | undefined)?.passed ? "passed" : "needs attention"}</span>
              <span className="badge">{(preview.accessibility as Row | undefined)?.byteSize ? `${String((preview.accessibility as Row).byteSize)} bytes` : ""}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: 12 }}>
              <iframe title="Desktop email preview" sandbox="" srcDoc={String(preview.html ?? "")} style={{ width: "100%", height: 480, border: "1px solid var(--border)", borderRadius: 10, background: "#fff" }} />
              <iframe title="Mobile email preview" sandbox="" srcDoc={String(preview.html ?? "")} style={{ width: 375, maxWidth: "100%", height: 480, border: "1px solid var(--border)", borderRadius: 10, background: "#fff" }} />
            </div>
            <details><summary>Plain text preview</summary><pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{String(preview.text ?? "")}</pre></details>
            <details><summary>Variables schema</summary><pre style={{ fontSize: 12 }}>{JSON.stringify(preview.variablesSchema ?? {}, null, 2)}</pre></details>
          </div>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 220px", gap: 10, marginTop: 14, alignItems: "end" }}>
          <div className="field"><label htmlFor="test-to">Test recipient</label><input id="test-to" className="input" type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="admin@example.com" /></div>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void sendTest()}>Send test email</button>
        </div>
        <label style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 8, fontSize: 12 }}><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> I confirm this test send to the address above</label>
        <p className="faint" style={{ fontSize: 12 }}>Test sends are audited and never expose recipient addresses in logs. Sample recipient: {text(sampleVariables.recipient_name, "Preview User")}.</p>
      </section>
    </div>
  );
}

export function ProvidersPanel({ providers }: { providers: Row[] }) {
  const router = useRouter();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function patchProvider(key: string, patch: Row, successMessage: string) {
    const reason = (reasons[key] ?? "").trim();
    if (reason.length < 4) { setError("Enter a change reason (min 4 characters) before changing a provider."); return; }
    setBusy(`${key}:patch`); setError(null); setOk(null);
    const result = await apiRequest(`/api/admin/email/providers/${key}`, { method: "PATCH", body: { ...patch, reason } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Provider update failed."); return; }
    setOk(successMessage); router.refresh();
  }
  async function runAction(key: string, action: "health" | "verify-domain") {
    setBusy(`${key}:${action}`); setError(null); setOk(null);
    const result = await apiRequest(`/api/admin/email/providers/${key}/${action}`, { method: "POST" });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Provider action failed."); return; }
    setOk(action === "health" ? "Provider health check completed." : "Sender domain verification completed."); router.refresh();
  }
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Notice error={error} ok={ok} />
      {providers.map((provider) => {
        const key = String(provider.providerKey);
        const missing = Array.isArray(provider.missingEnvVars) ? (provider.missingEnvVars as string[]) : [];
        return (
          <section key={key} className="glass-card">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div><h3 style={{ margin: 0 }}>{text(provider.displayName)} <span className="mono faint" style={{ fontSize: 12 }}>{key}</span></h3><p className="muted" style={{ margin: "4px 0 0" }}>Env var: <code>{text(provider.apiKeyEnvVar)}</code> {provider.apiKeyConfigured ? "✅ configured" : "❌ not set"} · Webhook secret: {provider.webhookSecretConfigured ? "✅ configured" : "❌ not set"}</p></div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <span className={`badge ${provider.healthStatus === "healthy" ? "success" : provider.healthStatus === "down" ? "danger" : "warn"}`}>{text(provider.healthStatus)}</span>
                {provider.isDefault ? <span className="badge info">default</span> : null}
                <span className={`badge ${provider.isEnabled ? "success" : ""}`}>{provider.isEnabled ? "enabled" : "disabled"}</span>
              </div>
            </div>
            {missing.length > 0 && <div className="alert warn" style={{ marginTop: 10 }}>Missing env vars: {missing.join(", ")}. Values are never displayed in the browser.</div>}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 8, marginTop: 12, fontSize: 12 }}>
              <div><span className="faint">Rate / sec</span><div>{text(provider.rateLimitPerSecond)}</div></div>
              <div><span className="faint">Rate / day</span><div>{text(provider.rateLimitPerDay)}</div></div>
              <div><span className="faint">Timeout</span><div>{text(provider.timeoutMs)} ms</div></div>
              <div><span className="faint">Max retries</span><div>{text(provider.maxRetries)}</div></div>
              <div><span className="faint">SPF / DKIM / DMARC</span><div>{provider.spfVerified ? "✅" : "❌"} / {provider.dkimVerified ? "✅" : "❌"} / {provider.dmarcVerified ? "✅" : "❌"}</div></div>
              <div><span className="faint">Last health check</span><div>{text(provider.lastHealthCheckAt, "never")}</div></div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12, alignItems: "center" }}>
              <input className="input" style={{ maxWidth: 280 }} placeholder="Change reason (required, audited)" value={reasons[key] ?? ""} onChange={(e) => setReasons({ ...reasons, [key]: e.target.value })} aria-label={`Reason for ${key} provider changes`} />
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void patchProvider(key, { isEnabled: !provider.isEnabled }, provider.isEnabled ? "Provider disabled." : "Provider enabled.")}>{provider.isEnabled ? "Disable" : "Enable"}</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null || Boolean(provider.isDefault)} onClick={() => void patchProvider(key, { isDefault: true }, "Default provider updated.")}>Set default</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void runAction(key, "health")}>Run health check</button>
              <button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void runAction(key, "verify-domain")}>Verify domain</button>
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function CategoriesPanel({ categories, selectedKey }: { categories: Row[]; selectedKey?: string }) {
  const router = useRouter();
  const selected = selectedKey ? categories.find((c) => String(c.category_key) === selectedKey) : null;
  const [form, setForm] = useState<Row>(selected ? { ...selected } : {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  if (!selected) {
    return (
      <div className="table-wrap">
        <table className="data-table"><thead><tr><th>Category</th><th>Enabled</th><th>From</th><th>Opt-out policy</th><th>Rate limits (user/hr · day · org · global)</th><th>Delay / dedup</th><th>Provider</th></tr></thead>
          <tbody>{categories.map((c) => (
            <tr key={String(c.category_key)}>
              <td className="cell-main"><Link href={`/admin/email/categories/${String(c.category_key)}`}>{text(c.display_name)}</Link><div className="cell-sub mono">{text(c.category_key)}</div></td>
              <td><span className={`badge ${c.is_enabled ? "success" : ""}`}>{c.is_enabled ? "yes" : "no"}</span></td>
              <td>{text(c.from_name)}<div className="cell-sub">{text(c.from_email)}</div></td>
              <td><span className="badge">{text(c.opt_out_policy)}</span></td>
              <td className="mono" style={{ fontSize: 11 }}>{text(c.rate_limit_per_user_hour)} / {text(c.rate_limit_per_user_day)} / {text(c.rate_limit_per_org_day)} / {text(c.rate_limit_global_day)}</td>
              <td>{text(c.delay_seconds)}s / {text(c.dedup_window_seconds)}s</td>
              <td>{text(c.provider_key, "routing")}</td>
            </tr>
          ))}</tbody></table>
      </div>
    );
  }
  const key = String(selected.category_key);
  const providers = Array.isArray(selected.providers) ? (selected.providers as Row[]) : [];
  const num = (field: string): number => Number(form[field] ?? 0);
  async function save() {
    setBusy(true); setError(null); setOk(null);
    const payload: Row = {
      displayName: String(form.display_name ?? ""),
      description: String(form.description ?? ""),
      isEnabled: Boolean(form.is_enabled),
      providerKey: form.provider_key ? String(form.provider_key) : null,
      fromName: String(form.from_name ?? ""),
      fromEmail: String(form.from_email ?? ""),
      replyToEmail: form.reply_to_email ? String(form.reply_to_email) : null,
      rateLimitPerUserHour: num("rate_limit_per_user_hour"),
      rateLimitPerUserDay: num("rate_limit_per_user_day"),
      rateLimitPerOrgDay: num("rate_limit_per_org_day"),
      rateLimitGlobalDay: num("rate_limit_global_day"),
      optOutPolicy: String(form.opt_out_policy ?? "optional"),
      delaySeconds: num("delay_seconds"),
      dedupWindowSeconds: num("dedup_window_seconds"),
      openTracking: Boolean(form.open_tracking),
      clickTracking: Boolean(form.click_tracking),
    };
    const result = await apiRequest(`/api/admin/email/categories/${key}`, { method: "PUT", body: payload });
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Could not save category."); return; }
    setOk("Category configuration saved."); router.refresh();
  }
  return (
    <section className="glass-card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <h3 style={{ margin: 0 }}>{text(selected.display_name)} <span className="mono faint" style={{ fontSize: 12 }}>{key}</span></h3>
        <Link href="/admin/email/categories" className="btn btn-ghost btn-sm">All categories</Link>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12, marginTop: 14 }}>
        <div className="field"><label>Display name</label><input className="input" value={String(form.display_name ?? "")} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></div>
        <div className="field"><label>Description</label><input className="input" value={String(form.description ?? "")} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
        <div className="field"><label>Provider (empty = routing/failover)</label><select className="input" value={String(form.provider_key ?? "")} onChange={(e) => setForm({ ...form, provider_key: e.target.value || null })}><option value="">Auto routing</option>{providers.map((p) => <option key={String(p.key)} value={String(p.key)}>{text(p.displayName)} ({String(p.key)})</option>)}</select></div>
        <div className="field"><label>From name</label><input className="input" value={String(form.from_name ?? "")} onChange={(e) => setForm({ ...form, from_name: e.target.value })} /></div>
        <div className="field"><label>From email</label><input className="input" value={String(form.from_email ?? "")} onChange={(e) => setForm({ ...form, from_email: e.target.value })} /></div>
        <div className="field"><label>Reply-to</label><input className="input" value={String(form.reply_to_email ?? "")} onChange={(e) => setForm({ ...form, reply_to_email: e.target.value })} /></div>
        <div className="field"><label>Opt-out policy</label><select className="input" value={String(form.opt_out_policy ?? "optional")} onChange={(e) => setForm({ ...form, opt_out_policy: e.target.value })}>{["never", "security", "optional", "marketing"].map((policy) => <option key={policy} value={policy}>{policy}</option>)}</select></div>
        <div className="field"><label>Rate limit / user / hour</label><input className="input" type="number" value={String(form.rate_limit_per_user_hour ?? 10)} onChange={(e) => setForm({ ...form, rate_limit_per_user_hour: Number(e.target.value) })} /></div>
        <div className="field"><label>Rate limit / user / day</label><input className="input" type="number" value={String(form.rate_limit_per_user_day ?? 50)} onChange={(e) => setForm({ ...form, rate_limit_per_user_day: Number(e.target.value) })} /></div>
        <div className="field"><label>Rate limit / org / day</label><input className="input" type="number" value={String(form.rate_limit_per_org_day ?? 500)} onChange={(e) => setForm({ ...form, rate_limit_per_org_day: Number(e.target.value) })} /></div>
        <div className="field"><label>Rate limit / global / day</label><input className="input" type="number" value={String(form.rate_limit_global_day ?? 100000)} onChange={(e) => setForm({ ...form, rate_limit_global_day: Number(e.target.value) })} /></div>
        <div className="field"><label>Delay seconds</label><input className="input" type="number" value={String(form.delay_seconds ?? 0)} onChange={(e) => setForm({ ...form, delay_seconds: Number(e.target.value) })} /></div>
        <div className="field"><label>Dedup window seconds</label><input className="input" type="number" value={String(form.dedup_window_seconds ?? 0)} onChange={(e) => setForm({ ...form, dedup_window_seconds: Number(e.target.value) })} /></div>
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 12 }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={Boolean(form.is_enabled)} onChange={(e) => setForm({ ...form, is_enabled: e.target.checked })} /> Category enabled</label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={Boolean(form.open_tracking)} onChange={(e) => setForm({ ...form, open_tracking: e.target.checked })} /> Open tracking</label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={Boolean(form.click_tracking)} onChange={(e) => setForm({ ...form, click_tracking: e.target.checked })} /> Click tracking</label>
      </div>
      <div style={{ marginTop: 14 }}><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save category"}</button></div>
      <Notice error={error} ok={ok} />
    </section>
  );
}

export function RoutingPanel({ categories }: { categories: Row[] }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(categories.map((c) => [String(c.category_key), String(c.provider_key ?? "")])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function save() {
    setBusy(true); setError(null); setOk(null);
    const result = await apiRequest("/api/admin/email/routing", { method: "PUT", body: { items: categories.map((c) => ({ categoryKey: String(c.category_key), providerKey: values[String(c.category_key)] || null })) } });
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Could not save routing."); return; }
    setOk("Routing rules saved."); router.refresh();
  }
  return (
    <section className="glass-card">
      <h3 style={{ marginTop: 0 }}>Category → provider routing</h3>
      <p className="muted">Leave as Auto routing to use the default provider first and fail over to healthy enabled providers on transient failures. Set a fixed provider to prioritize it for that category.</p>
      <div className="table-wrap">
        <table className="data-table"><thead><tr><th>Category</th><th>Preferred provider</th></tr></thead><tbody>
          {categories.map((c) => {
            const key = String(c.category_key);
            const providers = Array.isArray(c.providers) ? (c.providers as Row[]) : [];
            return <tr key={key}><td className="cell-main">{text(c.display_name)}<div className="cell-sub mono">{key}</div></td><td><select className="input" style={{ maxWidth: 280 }} value={values[key] ?? ""} onChange={(e) => setValues({ ...values, [key]: e.target.value })}><option value="">Auto routing / failover</option>{providers.map((p) => <option key={String(p.key)} value={String(p.key)}>{text(p.displayName)} ({String(p.key)})</option>)}</select></td></tr>;
          })}
        </tbody></table>
      </div>
      <div style={{ marginTop: 14 }}><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save routing rules"}</button></div>
      <Notice error={error} ok={ok} />
    </section>
  );
}

export function AutomationPanel({ rules, templates, selectedRule }: { rules: Row[]; templates: Row[]; selectedRule?: Row | null }) {
  const router = useRouter();
  const [form, setForm] = useState<Row>({
    ruleKey: "",
    displayName: "",
    description: "",
    triggerEventKey: "billing.subscription_cancelled",
    conditions: "{}",
    actions: JSON.stringify([{ type: "WAIT", days: 1 }, { type: "SEND_TEMPLATE", templateKey: "survey.cancellation_feedback" }], null, 2),
    isEnabled: false,
    testMode: false,
  });
  const [editForm, setEditForm] = useState<Row>(selectedRule ? { displayName: String(selectedRule.display_name ?? ""), triggerEventKey: String(selectedRule.trigger_event_key ?? ""), conditions: JSON.stringify(selectedRule.conditions ?? {}, null, 2), actions: JSON.stringify(selectedRule.actions ?? [], null, 2), isEnabled: Boolean(selectedRule.is_enabled), testMode: Boolean(selectedRule.test_mode), description: String(selectedRule.description ?? "") } : {});
  const [testData, setTestData] = useState(JSON.stringify({ plan: "pro", cancelled: true }, null, 2));
  const [testResult, setTestResult] = useState<Row | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function create() {
    setBusy("create"); setError(null); setOk(null);
    let conditions: Row; let actions: Row[];
    try { conditions = JSON.parse(String(form.conditions)) as Row; actions = JSON.parse(String(form.actions)) as Row[]; } catch { setBusy(null); setError("Conditions and actions must be valid JSON."); return; }
    const result = await apiRequest<{ rule: Row }>("/api/admin/email/automation", { method: "POST", body: { ruleKey: form.ruleKey, displayName: form.displayName, description: form.description, triggerEventKey: form.triggerEventKey, conditions, actions, isEnabled: form.isEnabled, testMode: form.testMode } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Could not create rule."); return; }
    setOk("Automation rule created."); router.push(`/admin/email/automation/${String(result.data?.rule?.id ?? "")}`);
  }
  async function saveRule() {
    if (!selectedRule) return;
    setBusy("save"); setError(null); setOk(null);
    let conditions: Row; let actions: Row[];
    try { conditions = JSON.parse(String(editForm.conditions)); actions = JSON.parse(String(editForm.actions)); } catch { setBusy(null); setError("Conditions and actions must be valid JSON."); return; }
    const result = await apiRequest(`/api/admin/email/automation/${String(selectedRule.id)}`, { method: "PUT", body: { displayName: editForm.displayName, description: editForm.description, triggerEventKey: editForm.triggerEventKey, conditions, actions, isEnabled: editForm.isEnabled, testMode: editForm.testMode } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Could not save rule."); return; }
    setOk("Automation rule saved."); router.refresh();
  }
  async function runTest() {
    if (!selectedRule) return;
    setBusy("test"); setError(null); setOk(null);
    let data: Row;
    try { data = JSON.parse(testData) as Row; } catch { setBusy(null); setError("Test data must be valid JSON."); return; }
    const result = await apiRequest<{ result: Row }>(`/api/admin/email/automation/${String(selectedRule.id)}/test`, { method: "POST", body: { testData: data } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Rule test failed."); return; }
    setTestResult(result.data?.result ?? null);
  }
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <Notice error={error} ok={ok} />
      {selectedRule ? (
        <section className="glass-card">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <h3 style={{ margin: 0 }}>{text(selectedRule.display_name)} <span className="mono faint" style={{ fontSize: 12 }}>{text(selectedRule.rule_key)}</span></h3>
            <Link href="/admin/email/automation" className="btn btn-ghost btn-sm">All rules</Link>
          </div>
          <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12 }}>
              <div className="field"><label>Display name</label><input className="input" value={String(editForm.displayName ?? "")} onChange={(e) => setEditForm({ ...editForm, displayName: e.target.value })} /></div>
              <div className="field"><label>Trigger event key</label><input className="input" value={String(editForm.triggerEventKey ?? "")} onChange={(e) => setEditForm({ ...editForm, triggerEventKey: e.target.value })} /></div>
            </div>
            <div className="field"><label>Description</label><input className="input" value={String(editForm.description ?? "")} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} /></div>
            <div className="field"><label>Conditions JSON (supports and/or/not, field/op/value, or flat equality)</label><textarea className="input" style={{ minHeight: 100, fontFamily: "monospace", fontSize: 12 }} value={String(editForm.conditions ?? "{}")} onChange={(e) => setEditForm({ ...editForm, conditions: e.target.value })} /></div>
            <div className="field"><label>Actions JSON (SEND_TEMPLATE, WAIT, IF, ELSE, STOP, CHECK_PREFERENCE, CHECK_RATE_LIMIT)</label><textarea className="input" style={{ minHeight: 180, fontFamily: "monospace", fontSize: 12 }} value={String(editForm.actions ?? "[]")} onChange={(e) => setEditForm({ ...editForm, actions: e.target.value })} /></div>
            <p className="faint" style={{ fontSize: 12 }}>Templates: {templates.map((t) => String(t.templateKey ?? t.template_key ?? "")).filter(Boolean).join(", ")}</p>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={Boolean(editForm.isEnabled)} onChange={(e) => setEditForm({ ...editForm, isEnabled: e.target.checked })} /> Enabled</label>
              <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={Boolean(editForm.testMode)} onChange={(e) => setEditForm({ ...editForm, testMode: e.target.checked })} /> Test mode (log only, no sends)</label>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void saveRule()}>Save rule</button></div>
          </div>
        </section>
      ) : null}
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Automation rules</h3>
        {rules.length === 0 ? <p className="muted">No automation rules yet. Create one below.</p> : (
          <div className="table-wrap"><table className="data-table"><thead><tr><th>Rule</th><th>Trigger</th><th>Enabled</th><th>Mode</th><th>Runs</th></tr></thead><tbody>
            {rules.map((rule) => <tr key={String(rule.id)}><td className="cell-main"><Link href={`/admin/email/automation/${String(rule.id)}`}>{text(rule.display_name)}</Link><div className="cell-sub mono">{text(rule.rule_key)}</div></td><td className="mono" style={{ fontSize: 12 }}>{text(rule.trigger_event_key)}</td><td>{rule.is_enabled ? "Yes" : "No"}</td><td>{rule.test_mode ? "Test" : "Live"}</td><td>{text(rule.runsCount, "0")}</td></tr>)}
          </tbody></table></div>
        )}
      </section>
      {selectedRule ? (
        <section className="glass-card">
          <h3 style={{ marginTop: 0 }}>Test rule (dry run)</h3>
          <div className="field"><label>Test context JSON</label><textarea className="input" style={{ minHeight: 100, fontFamily: "monospace", fontSize: 12 }} value={testData} onChange={(e) => setTestData(e.target.value)} /></div>
          <button type="button" className="btn btn-ghost btn-sm" style={{ marginTop: 10 }} disabled={busy !== null} onClick={() => void runTest()}>Run test simulation</button>
          {testResult && <pre style={{ fontSize: 12, overflow: "auto", marginTop: 12 }}>{JSON.stringify(testResult, null, 2)}</pre>}
        </section>
      ) : null}
      {!selectedRule ? (
        <section className="glass-card">
          <h3 style={{ marginTop: 0 }}>Create automation rule</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 12 }}>
            <div className="field"><label>Rule key</label><input className="input" value={String(form.ruleKey)} onChange={(e) => setForm({ ...form, ruleKey: e.target.value })} /></div>
            <div className="field"><label>Display name</label><input className="input" value={String(form.displayName)} onChange={(e) => setForm({ ...form, displayName: e.target.value })} /></div>
            <div className="field"><label>Trigger event key</label><input className="input" value={String(form.triggerEventKey)} onChange={(e) => setForm({ ...form, triggerEventKey: e.target.value })} /></div>
          </div>
          <div className="field" style={{ marginTop: 10 }}><label>Description</label><input className="input" value={String(form.description)} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 12, marginTop: 10 }}>
            <div className="field"><label>Conditions JSON</label><textarea className="input" style={{ minHeight: 130, fontFamily: "monospace", fontSize: 12 }} value={String(form.conditions)} onChange={(e) => setForm({ ...form, conditions: e.target.value })} /></div>
            <div className="field"><label>Actions JSON</label><textarea className="input" style={{ minHeight: 130, fontFamily: "monospace", fontSize: 12 }} value={String(form.actions)} onChange={(e) => setForm({ ...form, actions: e.target.value })} /></div>
          </div>
          <div style={{ display: "flex", gap: 16, marginTop: 10, flexWrap: "wrap" }}>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={Boolean(form.isEnabled)} onChange={(e) => setForm({ ...form, isEnabled: e.target.checked })} /> Enabled</label>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={Boolean(form.testMode)} onChange={(e) => setForm({ ...form, testMode: e.target.checked })} /> Test mode</label>
          </div>
          <button type="button" className="btn btn-primary btn-sm" style={{ marginTop: 12 }} disabled={busy !== null} onClick={() => void create()}>Create rule</button>
        </section>
      ) : null}
    </div>
  );
}

export function QueueOpsPanel({ mode, initial }: { mode: "queue" | "dlq" | "logs"; initial: Row }) {
  const [data, setData] = useState<Row>(initial);
  const [query, setQuery] = useState({ status: "", categoryKey: "", providerKey: "", search: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function refresh() {
    setBusy(true); setError(null);
    const params = new URLSearchParams();
    if (query.status) params.set("status", query.status);
    if (query.categoryKey) params.set("categoryKey", query.categoryKey);
    if (query.providerKey) params.set("providerKey", query.providerKey);
    if (query.search) params.set("search", query.search);
    let endpoint = mode === "queue" ? "/api/admin/email/queue" : mode === "dlq" ? "/api/admin/email/dlq" : "/api/admin/email/logs";
    if (mode === "logs" && params.toString()) endpoint += `?${params.toString()}`;
    const result = await apiRequest<Row>(endpoint);
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Could not load data."); return; }
    setData(result.data ?? {});
  }
  async function retryItem(id: string) {
    const reason = typeof window !== "undefined" ? window.prompt("Reason for retrying this dead-letter email (required):") ?? "" : "";
    if (reason.trim().length < 4) return;
    const result = await apiRequest(`/api/admin/email/dlq/${id}/retry`, { method: "POST", body: { reason, processNow: true } });
    if (!result.ok) { setError(result.error ?? "Retry failed."); return; }
    setOk("DLQ item retried and audited."); await refresh();
  }
  async function cancelItem(id: string) {
    const reason = typeof window !== "undefined" ? window.prompt("Reason for cancelling this queued email (required):") ?? "" : "";
    if (reason.trim().length < 4) return;
    const result = await apiRequest(`/api/admin/email/queue/${id}/cancel`, { method: "POST", body: { reason } });
    if (!result.ok) { setError(result.error ?? "Cancel failed."); return; }
    setOk("Queued email cancelled and audited."); await refresh();
  }
  const items = Array.isArray(data.items) ? (data.items as Row[]) : Array.isArray(data.logs) ? (data.logs as Row[]) : [];
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Notice error={error} ok={ok} />
      {mode === "logs" ? (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <div className="field"><label>Status</label><select className="input" value={query.status} onChange={(e) => setQuery({ ...query, status: e.target.value })}><option value="">All</option>{["queued", "sent", "delivered", "bounced", "complained", "opened", "clicked", "failed", "unsubscribed"].map((s) => <option key={s} value={s}>{s}</option>)}</select></div>
          <div className="field"><label>Category</label><input className="input" value={query.categoryKey} onChange={(e) => setQuery({ ...query, categoryKey: e.target.value })} /></div>
          <div className="field"><label>Provider</label><input className="input" value={query.providerKey} onChange={(e) => setQuery({ ...query, providerKey: e.target.value })} /></div>
          <div className="field"><label>Search</label><input className="input" value={query.search} onChange={(e) => setQuery({ ...query, search: e.target.value })} /></div>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>{busy ? "Loading..." : "Apply filters"}</button>
        </div>
      ) : (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {data.counts && typeof data.counts === "object" ? Object.entries(data.counts as Record<string, number>).map(([key, count]) => <span key={key} className="badge">{key}: {count}</span>) : <span className="badge">{items.length} item{items.length === 1 ? "" : "s"}</span>}
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refresh()}>{busy ? "Loading..." : "Refresh"}</button>
        </div>
      )}
      <div className="table-wrap"><table className="data-table" style={{ minWidth: 960 }}><thead><tr><th>ID</th><th>{mode === "logs" ? "Recipient (masked)" : "Event"}</th><th>{mode === "logs" ? "Template" : "Category"}</th><th>Status</th><th>Attempts</th><th>Error</th><th>Created</th><th>Actions</th></tr></thead><tbody>
        {items.length === 0 ? <tr><td colSpan={8} className="faint">No records found.</td></tr> : items.map((row) => {
          const id = String(row.id ?? "");
          return <tr key={id}>
            <td className="mono" style={{ fontSize: 11 }}>{id.slice(0, 12)}…</td>
            <td>{mode === "logs" ? text(row.recipientMasked) : text(row.eventKey)}</td>
            <td className="mono" style={{ fontSize: 11 }}>{mode === "logs" ? text(row.templateKey) : text(row.categoryKey)}</td>
            <td><span className={`badge ${["sent", "delivered", "opened", "clicked"].includes(String(row.status)) ? "success" : ["dead", "failed", "bounced"].includes(String(row.status)) ? "danger" : "warn"}`}>{text(row.status)}</span></td>
            <td>{text(row.attempts, "-")}</td>
            <td style={{ maxWidth: 220, overflowWrap: "anywhere", fontSize: 11 }}>{text(row.lastError, "-")}</td>
            <td style={{ fontSize: 11 }}>{text(row.createdAt ?? row.created_at, "-")}</td>
            <td>{mode === "dlq" && ["dead", "failed"].includes(String(row.status)) ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => void retryItem(id)}>Retry</button> : mode === "queue" && ["pending", "processing"].includes(String(row.status)) ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => void cancelItem(id)}>Cancel</button> : <span className="faint" style={{ fontSize: 11 }}>—</span>}</td>
          </tr>;
        })}
      </tbody></table></div>
    </div>
  );
}

export function AnalyticsPanel({ initial, mode = "overview" }: { initial: Row; mode?: string }) {
  const [data, setData] = useState<Row>(initial);
  const [filters, setFilters] = useState({ from: "", to: "", categoryKey: "", providerKey: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function apply() {
    setBusy(true); setError(null);
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    const result = await apiRequest<Row>(`/api/admin/email/analytics${params.toString() ? `?${params.toString()}` : ""}`);
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Could not load analytics."); return; }
    setData(result.data ?? {});
  }
  async function rollup() {
    setBusy(true); setError(null); setOk(null);
    const result = await apiRequest("/api/admin/email/analytics/rollup", { method: "POST", body: {} });
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Rollup failed."); return; }
    setOk("Daily rollup refreshed."); await apply();
  }
  const totals = (data.totals ?? {}) as Record<string, number>;
  const rates = (data.rates ?? {}) as Record<string, number>;
  const byDay = Array.isArray(data.byDay) ? (data.byDay as Row[]) : [];
  const byProvider = Array.isArray(data.byProvider) ? (data.byProvider as Row[]) : [];
  const byCategory = Array.isArray(data.byCategory) ? (data.byCategory as Row[]) : [];
  const topTemplates = Array.isArray(data.topTemplates) ? (data.topTemplates as Row[]) : [];
  const recentFailures = Array.isArray(data.recentFailures) ? (data.recentFailures as Row[]) : [];
  const rollups = Array.isArray(data.rollups) ? (data.rollups as Row[]) : [];
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Notice error={error} ok={ok} />
      <section className="glass-card">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <div className="field"><label>From</label><input className="input" type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} /></div>
          <div className="field"><label>To</label><input className="input" type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} /></div>
          <div className="field"><label>Category</label><input className="input" value={filters.categoryKey} onChange={(e) => setFilters({ ...filters, categoryKey: e.target.value })} /></div>
          <div className="field"><label>Provider</label><input className="input" value={filters.providerKey} onChange={(e) => setFilters({ ...filters, providerKey: e.target.value })} /></div>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void apply()}>{busy ? "Loading..." : "Apply filters"}</button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void rollup()}>Run daily rollup</button>
        </div>
      </section>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: 12 }}>
        {[["Sent", totals.sent], ["Delivered", totals.delivered], ["Bounced", totals.bounced], ["Complained", totals.complained], ["Opened", totals.opened], ["Clicked", totals.clicked], ["Failed", totals.failed], ["Queue depth", data.queueDepth], ["DLQ", data.dlqCount]].map(([label, value]) => (
          <div key={String(label)} className="glass-card" style={{ padding: 16 }}><span className="faint" style={{ fontSize: 11 }}>{String(label)}</span><div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>{Number(value ?? 0).toLocaleString()}</div></div>
        ))}
      </div>
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Deliverability & engagement</h3>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 12 }}>
          {[["Delivery rate", `${Number(rates.deliveryRate ?? 0)}%`], ["Bounce rate", `${Number(rates.bounceRate ?? 0)}%`], ["Complaint rate", `${Number(rates.complaintRate ?? 0)}%`], ["Open rate", `${Number(rates.openRate ?? 0)}%`], ["Click rate", `${Number(rates.clickRate ?? 0)}%`], ["Deliverability score", `${Number(rates.deliverabilityScore ?? 100)}`]].map(([label, value]) => (
            <div key={label}><span className="faint" style={{ fontSize: 11 }}>{label}</span><div style={{ fontSize: 20, fontWeight: 700 }}>{value}</div></div>
          ))}
        </div>
      </section>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(300px,1fr))", gap: 14 }}>
        <section className="glass-card"><h3 style={{ marginTop: 0 }}>By day</h3>{byDay.length === 0 ? <p className="faint">No data yet.</p> : <table className="data-table"><thead><tr><th>Date</th><th>Sent</th><th>Delivered</th><th>Bounced</th><th>Complained</th></tr></thead><tbody>{byDay.map((row) => <tr key={String(row.date)}><td>{text(row.date)}</td><td>{text(row.sent)}</td><td>{text(row.delivered)}</td><td>{text(row.bounced)}</td><td>{text(row.complained)}</td></tr>)}</tbody></table>}</section>
        <section className="glass-card"><h3 style={{ marginTop: 0 }}>By category</h3>{byCategory.length === 0 ? <p className="faint">No data yet.</p> : <table className="data-table"><thead><tr><th>Category</th><th>Sent</th><th>Delivered</th><th>Bounced</th><th>Complained</th></tr></thead><tbody>{byCategory.map((row) => <tr key={String(row.categoryKey)}><td>{text(row.categoryKey)}</td><td>{text(row.sent)}</td><td>{text(row.delivered)}</td><td>{text(row.bounced)}</td><td>{text(row.complained)}</td></tr>)}</tbody></table>}</section>
        <section className="glass-card"><h3 style={{ marginTop: 0 }}>By provider</h3>{byProvider.length === 0 ? <p className="faint">No data yet.</p> : <table className="data-table"><thead><tr><th>Provider</th><th>Sent</th><th>Delivered</th><th>Bounced</th><th>Complained</th></tr></thead><tbody>{byProvider.map((row) => <tr key={String(row.providerKey)}><td>{text(row.providerKey)}</td><td>{text(row.sent)}</td><td>{text(row.delivered)}</td><td>{text(row.bounced)}</td><td>{text(row.complained)}</td></tr>)}</tbody></table>}</section>
        <section className="glass-card"><h3 style={{ marginTop: 0 }}>Top templates</h3>{topTemplates.length === 0 ? <p className="faint">No data yet.</p> : <div>{topTemplates.map((row) => <div key={String(row.templateKey)} className="list-row"><span className="mono" style={{ fontSize: 12 }}>{text(row.templateKey)}</span><span className="badge">{text(row.count)}</span></div>)}</div>}</section>
      </div>
      {mode !== "overview" && (
        <section className="glass-card">
          <h3 style={{ marginTop: 0 }}>{mode === "deliverability" ? "Deliverability events" : mode === "bounces" ? "Bounce & complaint detail" : mode === "clicks" ? "Click tracking detail" : "Open tracking detail"}</h3>
          <p className="muted">Provider health and recent delivery events. Full event details are available from Logs; tracking data never stores IP addresses or user agents.</p>
          <div className="table-wrap"><table className="data-table"><thead><tr><th>Provider</th><th>Health</th><th>Last checked</th></tr></thead><tbody>{(Array.isArray(data.providers) ? (data.providers as Row[]) : []).map((p) => <tr key={String(p.providerKey)}><td>{text(p.displayName)}</td><td>{text(p.healthStatus)}</td><td>{text(p.lastHealthCheckAt, "never")}</td></tr>)}</tbody></table></div>
        </section>
      )}
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Recent failures</h3>
        {recentFailures.length === 0 ? <p className="faint">No recent failures.</p> : <table className="data-table"><thead><tr><th>Event</th><th>Category</th><th>Status</th><th>Attempts</th><th>Error</th></tr></thead><tbody>{recentFailures.map((row) => <tr key={String(row.id)}><td className="mono" style={{ fontSize: 11 }}>{text(row.eventKey)}</td><td>{text(row.categoryKey)}</td><td>{text(row.status)}</td><td>{text(row.attempts)}</td><td>{text(row.lastError, "-")}</td></tr>)}</tbody></table>}
      </section>
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Daily rollups</h3>
        {rollups.length === 0 ? <p className="faint">No rollups stored yet.</p> : <div className="table-wrap"><table className="data-table"><thead><tr><th>Date</th><th>Category</th><th>Provider</th><th>Sent</th><th>Delivered</th><th>Bounced</th><th>Complained</th></tr></thead><tbody>{rollups.slice(0, 60).map((row) => <tr key={String(row.id)}><td>{text(row.date)}</td><td>{text(row.category_key)}</td><td>{text(row.provider_key)}</td><td>{text(row.sent_count)}</td><td>{text(row.delivered_count)}</td><td>{text(row.bounced_count)}</td><td>{text(row.complained_count)}</td></tr>)}</tbody></table></div>}
      </section>
    </div>
  );
}

export function SenderDomainsPanel({ initial, providers }: { initial: Row[]; providers: Row[] }) {
  const [domains, setDomains] = useState(initial);
  const [domain, setDomain] = useState("");
  const [providerKey, setProviderKey] = useState(String(providers[0]?.providerKey ?? "resend"));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function refresh() {
    const result = await apiRequest<{ domains: Row[] }>("/api/admin/email/sender-domains");
    if (result.ok) setDomains(result.data?.domains ?? []);
  }
  async function addDomain() {
    setBusy("add"); setError(null); setOk(null);
    const result = await apiRequest("/api/admin/email/sender-domains", { method: "POST", body: { domain, providerKey } });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Could not add sender domain."); return; }
    setOk("Sender domain added. Add the DNS records and run verification."); setDomain(""); await refresh();
  }
  async function verify(id: string) {
    setBusy(id); setError(null); setOk(null);
    const result = await apiRequest(`/api/admin/email/sender-domains/${id}/verify`, { method: "POST" });
    setBusy(null);
    if (!result.ok) { setError(result.error ?? "Verification failed."); return; }
    setOk("DNS verification checked."); await refresh();
  }
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <Notice error={error} ok={ok} />
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Add sender domain</h3>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <div className="field"><label>Domain</label><input className="input" placeholder="mail.example.com" value={domain} onChange={(e) => setDomain(e.target.value)} /></div>
          <div className="field"><label>Provider</label><select className="input" value={providerKey} onChange={(e) => setProviderKey(e.target.value)}>{providers.map((p) => <option key={String(p.providerKey)} value={String(p.providerKey)}>{text(p.displayName)}</option>)}</select></div>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void addDomain()}>Add domain</button>
        </div>
      </section>
      {domains.map((row) => (
        <section key={String(row.id)} className="glass-card">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
            <h3 style={{ margin: 0 }}>{text(row.domain)} <span className="faint mono" style={{ fontSize: 12 }}>{text(row.providerKey)}</span></h3>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}><span className={`badge ${row.verificationStatus === "fully_verified" ? "success" : row.verificationStatus === "failed" ? "danger" : "warn"}`}>{text(row.verificationStatus)}</span><button type="button" className="btn btn-ghost btn-sm" disabled={busy !== null} onClick={() => void verify(String(row.id))}>Verify DNS now</button></div>
          </div>
          <p className="faint" style={{ fontSize: 12 }}>SPF: {row.spfVerified ? "verified" : "pending"} · DKIM: {row.dkimVerified ? "verified" : "pending"} · DMARC: {row.dmarcVerified ? "verified" : "pending"} · Last checked: {text(row.lastCheckedAt, "never")}</p>
          <div className="table-wrap"><table className="data-table"><thead><tr><th>Type</th><th>Name</th><th>Value</th></tr></thead><tbody>{Array.isArray(row.dnsRecords) ? (row.dnsRecords as Row[]).map((record, index) => <tr key={index}><td>{text(record.type)}</td><td className="mono" style={{ fontSize: 11 }}>{text(record.name)}</td><td className="mono" style={{ fontSize: 11, overflowWrap: "anywhere" }}>{text(record.value)}</td></tr>) : null}</tbody></table></div>
        </section>
      ))}
    </div>
  );
}

export function TestSendPanel({ templates }: { templates: Row[] }) {
  const [templateKey, setTemplateKey] = useState(String(templates[0]?.templateKey ?? ""));
  const [to, setTo] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [variables, setVariables] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function send() {
    setError(null); setOk(null);
    if (!confirm) { setError("Confirm the test send before sending."); return; }
    let parsed: Row;
    try { parsed = JSON.parse(variables) as Row; } catch { setError("Variables must be valid JSON."); return; }
    setBusy(true);
    const result = await apiRequest<{ result: Row }>("/api/admin/email/test-send", { method: "POST", body: { templateKey, to, variables: parsed, confirm: true } });
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Test send failed."); return; }
    setOk(`Test processed: ${text(result.data?.result?.status, "sent")}${result.data?.result?.simulated ? " (simulated in demo mode)" : ""}.`); setConfirm(false);
  }
  return (
    <section className="glass-card" style={{ display: "grid", gap: 12 }}>
      <h3 style={{ marginTop: 0 }}>Send test email</h3>
      <div className="field"><label>Template</label><select className="input" value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>{templates.map((t) => <option key={String(t.templateKey ?? t.template_key)} value={String(t.templateKey ?? t.template_key)}>{String(t.templateKey ?? t.template_key)} — {text(t.name)}</option>)}</select></div>
      <div className="field"><label>Test recipient</label><input className="input" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="admin@example.com" /></div>
      <div className="field"><label>Variable overrides JSON (sample values are used by default)</label><textarea className="input" style={{ minHeight: 120, fontFamily: "monospace", fontSize: 12 }} value={variables} onChange={(e) => setVariables(e.target.value)} /></div>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> I confirm this test send to the address above</label>
      <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>{busy ? "Sending..." : "Send test email"}</button></div>
      <Notice error={error} ok={ok} />
    </section>
  );
}

export function CompliancePanel({ initial }: { initial: Record<string, unknown> }) {
  const [form, setForm] = useState<Row>({ ...initial });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function save() {
    setBusy(true); setError(null); setOk(null);
    const result = await apiRequest("/api/admin/email/compliance", { method: "PUT", body: form });
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Could not save compliance settings."); return; }
    setOk("Compliance footer settings saved."); setForm(((result.data as Row | null)?.settings as Row | undefined) ?? form);
  }
  return (
    <section className="glass-card" style={{ display: "grid", gap: 12 }}>
      <h3 style={{ marginTop: 0 }}>Compliance & footer settings</h3>
      <p className="muted">These values render into CAN-SPAM physical address footers, unsubscribe/preferences links and brand headers across every email template.</p>
      {["company_name", "company_legal_name", "company_address", "physical_address", "support_email", "platform_url"].map((field) => (
        <div key={field} className="field"><label>{field.replace(/_/g, " ")}</label><input className="input" value={String(form[field] ?? "")} onChange={(e) => setForm({ ...form, [field]: e.target.value })} /></div>
      ))}
      <div><button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save compliance settings"}</button></div>
      <Notice error={error} ok={ok} />
    </section>
  );
}

export function PreferencesAdminPanel({ initial }: { initial: Row }) {
  const users = Array.isArray(initial.users) ? (initial.users as Row[]) : [];
  return (
    <div style={{ display: "grid", gap: 14 }}>
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Default preferences</h3>
        <p className="muted">Transactional and security emails are always sent. Marketing requires explicit opt-in. Stored overrides: {text(initial.storedOverrides, "0")}.</p>
        <pre style={{ fontSize: 12, overflow: "auto" }}>{JSON.stringify(initial.defaults ?? {}, null, 2)}</pre>
      </section>
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>User preferences</h3>
        <div className="table-wrap"><table className="data-table" style={{ minWidth: 900 }}><thead><tr><th>User</th><th>Lifecycle</th><th>Product updates</th><th>Billing reminders</th><th>Usage digests</th><th>Marketing</th><th>Surveys</th><th>Digest</th></tr></thead><tbody>
          {users.map((row) => {
            const prefs = (row.preferences ?? {}) as Row;
            return <tr key={String(row.userId)}><td className="cell-main">{text(row.displayName, "User")}<div className="cell-sub">{text(row.emailMasked)}</div></td><td>{prefs.lifecycle ? "on" : "off"}</td><td>{prefs.product_updates ? "on" : "off"}</td><td>{prefs.billing_reminders ? "on" : "off"}</td><td>{prefs.usage_digests ? "on" : "off"}</td><td>{prefs.marketing ? "on" : "off"}</td><td>{prefs.surveys ? "on" : "off"}</td><td>{text(prefs.digest_frequency)}</td></tr>;
          })}
        </tbody></table></div>
      </section>
    </div>
  );
}

export function EmailPreferencesForm({ initial }: { initial: Record<string, unknown> }) {
  const [prefs, setPrefs] = useState<Row>({ ...initial });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  async function save() {
    setBusy(true); setError(null); setOk(null);
    const result = await apiRequest<{ preferences: Row }>("/api/email/preferences", { method: "PUT", body: { lifecycle: Boolean(prefs.lifecycle), product_updates: Boolean(prefs.product_updates), billing_reminders: Boolean(prefs.billing_reminders), usage_digests: Boolean(prefs.usage_digests), marketing: Boolean(prefs.marketing), surveys: Boolean(prefs.surveys), digest_frequency: String(prefs.digest_frequency ?? "weekly") } });
    setBusy(false);
    if (!result.ok) { setError(result.error ?? "Could not save preferences."); return; }
    setPrefs((result.data?.preferences as Row | undefined) ?? prefs); setOk("Email preferences saved.");
  }
  const toggles: Array<[string, string]> = [
    ["lifecycle", "Lifecycle & onboarding emails"],
    ["product_updates", "Product updates & feature announcements"],
    ["billing_reminders", "Billing & renewal reminders"],
    ["usage_digests", "Usage summaries & digests"],
    ["marketing", "Marketing, promotions & newsletters"],
    ["surveys", "Surveys & feedback requests"],
  ];
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <section className="glass-card">
        <h3 style={{ marginTop: 0 }}>Critical emails (always on)</h3>
        <p className="muted">OTP, invoices, payment receipts, security alerts and account-critical notices cannot be disabled.</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><span className="badge success">Transactional · locked on</span><span className="badge success">Security · locked on</span></div>
      </section>
      <section className="glass-card" style={{ display: "grid", gap: 12 }}>
        <h3 style={{ marginTop: 0 }}>Optional categories</h3>
        {toggles.map(([key, label]) => (
          <label key={key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
            <span>{label}</span>
            <input type="checkbox" checked={Boolean(prefs[key])} onChange={(e) => setPrefs({ ...prefs, [key]: e.target.checked })} />
          </label>
        ))}
        <div className="field" style={{ maxWidth: 260 }}><label htmlFor="digest-freq">Digest frequency</label><select id="digest-freq" className="input" value={String(prefs.digest_frequency ?? "weekly")} onChange={(e) => setPrefs({ ...prefs, digest_frequency: e.target.value })}>{["daily", "weekly", "monthly", "never"].map((value) => <option key={value} value={value}>{value}</option>)}</select></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save email preferences"}</button>
        </div>
        <p className="faint" style={{ fontSize: 12 }}>One-click unsubscribe links in marketing emails also update your marketing preference. You can <a href="/api/email/privacy/export">export your email tracking data</a>.</p>
        <Notice error={error} ok={ok} />
      </section>
    </div>
  );
}
