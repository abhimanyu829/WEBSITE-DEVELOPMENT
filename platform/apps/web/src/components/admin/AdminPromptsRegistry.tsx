"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FilePlus2, Loader2, Play, ShieldCheck } from "lucide-react";
import { apiRequest, text } from "@/lib/api-client";

interface PromptVersionView extends Record<string, unknown> {
  id: string;
  version?: number;
  status?: string;
  templateHash?: string;
  publishedAt?: string | null;
}

interface PromptRow extends Record<string, unknown> {
  key?: string;
  name?: string;
  type?: string;
  tier?: string;
  current_version_id?: string | null;
  versions?: PromptVersionView[];
}

export function AdminPromptsRegistry({ templates: initial }: { templates: PromptRow[] }) {
  const router = useRouter();
  const [templates, setTemplates] = useState<PromptRow[]>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({
    key: "",
    name: "",
    type: "task",
    description: "",
    template: "",
    variables: "",
    toolAllowlist: "",
    tier: "standard",
    reason: "",
  });
  const [preview, setPreview] = useState({ promptKey: String(initial[0]?.key ?? ""), userInput: "", result: null as Record<string, unknown> | null });

  async function refresh() {
    const result = await apiRequest<{ templates: PromptRow[] }>("/api/admin/prompts");
    if (result.ok && result.data?.templates) setTemplates(result.data.templates);
  }

  async function action(key: string, body: Record<string, unknown>, success: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await apiRequest<Record<string, unknown>>("/api/admin/prompts", { method: "POST", body });
    if (!result.ok) setError(result.error ?? "Prompt operation failed.");
    else {
      setNotice(success);
      if (body.action === "render") setPreview((prev) => ({ ...prev, result: result.data }));
      await refresh();
      router.refresh();
    }
    setBusy(null);
    return { ok: result.ok, data: result.data };
  }

  async function createDraft(event: React.FormEvent) {
    event.preventDefault();
    const result = await action("create", {
      action: "create",
      key: form.key.trim(),
      name: form.name.trim(),
      type: form.type,
      description: form.description.trim(),
      template: form.template,
      variables: form.variables.split(",").map((value) => value.trim()).filter(Boolean),
      toolAllowlist: form.toolAllowlist.split(",").map((value) => value.trim()).filter(Boolean),
      tier: form.tier,
      reason: form.reason.trim(),
    }, "Prompt draft created. Publish is required before agents can resolve it.");
    if (result.ok) setForm({ ...form, key: "", name: "", description: "", template: "", variables: "", toolAllowlist: "", reason: "" });
  }

  async function publish(promptKey: string, versionId: string) {
    const reason = window.prompt("Reason for publishing this prompt version (audited)");
    if (!reason || reason.trim().length < 4) return;
    await action(`publish:${versionId}`, { action: "publish", promptKey, versionId, reason: reason.trim() }, "Prompt version published after secret scan and tool-allowlist validation.");
  }

  async function render(event: React.FormEvent) {
    event.preventDefault();
    if (!preview.promptKey) return;
    await action("render", { action: "render", promptKey: preview.promptKey, userInput: preview.userInput }, "Prompt resolved using the guardrail → system → agent → skill → task/user hierarchy.");
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="alert info">
        <span><ShieldCheck size={14} style={{ verticalAlign: "-2px" }} /> Guardrail prompts are platform-owned and immutable (read-only here). Missing plan entitlement returns <code>PROMPT_NOT_ENTITLED</code>; missing variables return <code>PROMPT_VARIABLE_MISSING</code>.</span>
      </div>
      <section className="glass-card">
        <h3><FilePlus2 size={15} style={{ verticalAlign: "-2px" }} /> New prompt draft</h3>
        <form onSubmit={createDraft} className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-row">
            <div className="field"><label htmlFor="pr-key">Key</label><input id="pr-key" className="input mono" value={form.key} onChange={(event) => setForm({ ...form, key: event.target.value })} /></div>
            <div className="field"><label htmlFor="pr-name">Name</label><input id="pr-name" className="input" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
            <div className="field">
              <label htmlFor="pr-type">Type</label>
              <select id="pr-type" className="select" value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })}>
                <option value="system">system</option><option value="task">task</option><option value="agent">agent</option><option value="skill">skill</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="pr-tier">Tier</label>
              <select id="pr-tier" className="select" value={form.tier} onChange={(event) => setForm({ ...form, tier: event.target.value })}>
                <option value="standard">Standard</option><option value="premium">Premium</option>
              </select>
            </div>
          </div>
          <div className="field"><label htmlFor="pr-desc">Description</label><input id="pr-desc" className="input" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></div>
          <div className="field"><label htmlFor="pr-template">Template</label><textarea id="pr-template" className="textarea" rows={4} value={form.template} onChange={(event) => setForm({ ...form, template: event.target.value })} placeholder="Update {{component}} using {{style}}." /></div>
          <div className="form-row">
            <div className="field"><label htmlFor="pr-vars">Variables (comma-separated)</label><input id="pr-vars" className="input mono" value={form.variables} onChange={(event) => setForm({ ...form, variables: event.target.value })} /></div>
            <div className="field"><label htmlFor="pr-tools">Tool allowlist (optional)</label><input id="pr-tools" className="input mono" value={form.toolAllowlist} onChange={(event) => setForm({ ...form, toolAllowlist: event.target.value })} /></div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="pr-reason">Reason (audited)</label><input id="pr-reason" className="input" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || !form.key.trim() || !form.name.trim() || !form.template.trim() || form.reason.trim().length < 4}>{busy === "create" ? <Loader2 size={14} className="spin" /> : <FilePlus2 size={14} />} Create draft</button></div>
          </div>
        </form>
      </section>

      <section className="glass-card">
        <h3><Play size={15} style={{ verticalAlign: "-2px" }} /> Preview &amp; hierarchy resolution</h3>
        <form onSubmit={render} className="form-row" style={{ marginTop: 12, alignItems: "end" }}>
          <div className="field">
            <label htmlFor="pr-preview-key">Prompt</label>
            <select id="pr-preview-key" className="select" value={preview.promptKey} onChange={(event) => setPreview({ ...preview, promptKey: event.target.value })}>
              {templates.map((template) => <option key={String(template.key)} value={String(template.key)}>{text(template.key)} ({text(template.type)})</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="pr-preview-input">User input (optional)</label><input id="pr-preview-input" className="input" value={preview.userInput} onChange={(event) => setPreview({ ...preview, userInput: event.target.value })} /></div>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || !preview.promptKey}>{busy === "render" ? <Loader2 size={14} className="spin" /> : <Play size={14} />} Resolve</button></div>
        </form>
        {preview.result && <pre className="code-block" style={{ padding: 14, overflow: "auto", maxHeight: 320, marginTop: 12 }}>{JSON.stringify(preview.result, null, 2)}</pre>}
      </section>

      {templates.map((template) => {
        const promptKey = String(template.key ?? "");
        const isGuardrail = template.type === "guardrail";
        const versions = template.versions ?? [];
        return (
          <section key={promptKey} className="glass-card">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div>
                <h3 style={{ marginBottom: 4 }}>{text(template.name)} <span className="mono faint" style={{ fontSize: 12 }}>{promptKey}</span></h3>
                <p className="faint" style={{ margin: 0, fontSize: 12 }}>Type: {text(template.type)} · Tier: {text(template.tier)} · Current version: {template.current_version_id ? "published" : "unpublished"}</p>
              </div>
              {isGuardrail && <span className="badge info"><ShieldCheck size={12} /> Platform-owned immutable</span>}
            </div>
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table className="data-table" style={{ minWidth: 760 }}>
                <thead><tr><th>Version</th><th>Status</th><th>Hash</th><th>Published</th><th>Actions</th></tr></thead>
                <tbody>
                  {versions.map((version) => (
                    <tr key={String(version.id)}>
                      <td>v{text(version.version)}</td>
                      <td><span className={`badge ${version.publishedAt || version.status === "published" ? "success" : "warn"}`}>{version.publishedAt || version.status === "published" ? "published" : "draft"}</span></td>
                      <td className="mono" style={{ fontSize: 10 }}>{text(version.templateHash).slice(0, 24)}</td>
                      <td className="faint">{text(version.publishedAt)}</td>
                      <td>
                        {!isGuardrail && !(version.publishedAt || version.status === "published") && <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={() => void publish(promptKey, String(version.id))}>Publish version</button>}
                        {isGuardrail && <span className="faint" style={{ fontSize: 11 }}>Read-only — immutable in DB and API</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}
