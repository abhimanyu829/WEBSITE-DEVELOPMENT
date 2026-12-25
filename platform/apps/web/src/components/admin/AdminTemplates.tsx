"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2, ExternalLink, FileUp, Loader2, Pencil, Plus, RefreshCw, Star, Trash2, TriangleAlert, X } from "lucide-react";
import { TEMPLATE_CATEGORIES, type TemplateRow } from "@getlayers/shared";
import { formatRelativeTime } from "@getlayers/ui";

type Tier = "free" | "pro" | "enterprise";

interface FormState {
  title: string;
  slug: string;
  description: string;
  category: string;
  framework: string;
  tier: Tier;
  thumbnail_url: string;
  prompt_text: string;
  tags: string;
  source_html: string;
  source_zip_base64: string;
  source_git_url: string;
  is_published: boolean;
  is_featured: boolean;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

const EMPTY_FORM: FormState = {
  title: "",
  slug: "",
  description: "",
  category: "Agency / Studio",
  framework: "HTML + Next.js",
  tier: "free",
  thumbnail_url: "",
  prompt_text: "",
  tags: "",
  source_html: "",
  source_zip_base64: "",
  source_git_url: "",
  is_published: false,
  is_featured: false,
};

export function AdminTemplates({ templates }: { templates: TemplateRow[] }) {
  const router = useRouter();
  const [items, setItems] = useState(templates);
  const [modal, setModal] = useState<"upload" | "edit" | null>(null);
  const [editing, setEditing] = useState<TemplateRow | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [uploadedName, setUploadedName] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setItems(templates);
  }, [templates]);

  function openUpload() {
    setForm(EMPTY_FORM);
    setUploadedName(null);
    setEditing(null);
    setError(null);
    setNotice(null);
    setModal("upload");
  }

  function openEdit(template: TemplateRow) {
    setForm({
      title: template.title,
      slug: template.slug,
      description: template.description,
      category: template.category,
      framework: template.framework,
      tier: template.tier,
      thumbnail_url: template.thumbnail_url ?? "",
      prompt_text: template.prompt_text,
      tags: (template.tags ?? []).join(", "),
      source_html: "",
      source_zip_base64: "",
      source_git_url: "",
      is_published: template.is_published,
      is_featured: template.is_featured,
    });
    setEditing(template);
    setUploadedName(null);
    setError(null);
    setNotice(null);
    setModal("edit");
  }

  function closeModal() {
    if (busy === "save") return;
    setModal(null);
    setEditing(null);
    setError(null);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    const isZip = file.name.toLowerCase().endsWith(".zip") || file.type === "application/zip" || file.type === "application/x-zip-compressed";
    if (isZip) {
      if (file.size > 5 * 1024 * 1024) {
        setError("ZIP archive is larger than the 5 MB compressed limit.");
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      setForm((prev) => ({
        ...prev,
        source_zip_base64: bytesToBase64(bytes),
        source_html: "",
        source_git_url: "",
        title: prev.title || file.name.replace(/\.zip$/i, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
      }));
      setUploadedName(`${file.name} · ${(file.size / 1024).toFixed(1)} KB · ZIP (zip-slip, symlink, size and file-count guards applied)`);
      return;
    }
    if (file.size > 1_500_000) {
      setError("That file is larger than 1.5 MB. Trim unused assets or upload a ZIP under 5 MB.");
      return;
    }
    const text = await file.text();
    setForm((prev) => ({
      ...prev,
      source_html: text,
      source_zip_base64: "",
      source_git_url: "",
      title: prev.title || file.name.replace(/\.(html?|htm)$/i, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    }));
    setUploadedName(`${file.name} · ${(file.size / 1024).toFixed(1)} KB`);
  }

  async function saveUpload() {
    if (busy) return;
    if (form.title.trim().length < 2) return setError("Title is required.");
    if (form.description.trim().length < 10) return setError("Description must be at least 10 characters.");
    const hasSource = form.source_html.trim().length >= 120 || form.source_zip_base64.length > 0 || /^https:\/\/github\.com\/[^/]+\/[^/]+/.test(form.source_git_url.trim());
    if (!hasSource) return setError("Upload an HTML/ZIP file, paste HTML, or enter a GitHub repository URL before verifying.");
    setBusy("save");
    setError(null);
    try {
      const response = await fetch("/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim(),
          slug: form.slug.trim() || undefined,
          description: form.description.trim(),
          category: form.category,
          framework: form.framework.trim() || "HTML + Next.js",
          tier: form.tier,
          thumbnail_url: form.thumbnail_url.trim(),
          prompt_text: form.prompt_text.trim(),
          tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12),
          ...(form.source_zip_base64
            ? { source_zip_base64: form.source_zip_base64 }
            : form.source_git_url.trim()
              ? { source_git_url: form.source_git_url.trim() }
              : { source_html: form.source_html }),
          is_published: form.is_published,
          is_featured: form.is_featured,
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not upload the template.");
        setBusy(null);
        return;
      }
      setItems((prev) => [json.data.template, ...prev]);
      setModal(null);
      setNotice(`Template “${json.data.template.title}” verified and saved${json.data.template.is_published ? " · published" : " · unpublished"}.`);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while uploading the template.");
      setBusy(null);
    }
  }

  async function saveEdit() {
    if (!editing || busy) return;
    if (form.title.trim().length < 2) return setError("Title is required.");
    if (form.description.trim().length < 10) return setError("Description must be at least 10 characters.");
    setBusy("save");
    setError(null);
    try {
      const response = await fetch(`/api/templates/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim(),
          description: form.description.trim(),
          category: form.category,
          framework: form.framework.trim() || "HTML + Next.js",
          tier: form.tier,
          thumbnail_url: form.thumbnail_url.trim(),
          prompt_text: form.prompt_text.trim(),
          tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 12),
          is_featured: form.is_featured,
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not update the template.");
        setBusy(null);
        return;
      }
      setItems((prev) => prev.map((t) => (t.id === editing.id ? json.data.template : t)));
      setModal(null);
      setEditing(null);
      setNotice("Template metadata updated.");
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while updating the template.");
      setBusy(null);
    }
  }

  async function action(id: string, key: string, fn: () => Promise<Response>, successMessage: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const response = await fn();
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Action failed.");
        setBusy(null);
        return;
      }
      if (json?.data?.template) {
        setItems((prev) => prev.map((t) => (t.id === id ? json.data.template : t)));
      } else if (key.startsWith("delete")) {
        setItems((prev) => prev.filter((t) => t.id !== id));
      }
      setNotice(successMessage);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
      setBusy(null);
    }
  }

  const canSave = busy !== "save";

  return (
    <>
      {error && <div className="alert error" style={{ marginBottom: 16 }}>{error}</div>}
      {notice && <div className="alert success" style={{ marginBottom: 16 }}><CheckCircle2 size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {notice}</div>}

      <div className="glass-card" style={{ marginBottom: 18, borderStyle: "dashed", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div>
          <h3 style={{ marginBottom: 4 }}>Upload a website UI or template</h3>
          <p>Upload a self-contained HTML file (up to 1.5 MB). It is verified before saving — complete document, title, viewport meta, no external scripts, styles or <code>javascript:</code> URLs. Only verified templates can be published.</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openUpload}>
          <FileUp size={16} /> Upload template
        </button>
      </div>

      <div className="table-wrap">
        <table className="data-table" style={{ minWidth: 980 }}>
          <thead>
            <tr>
              <th>Template</th>
              <th>Category</th>
              <th>Tier</th>
              <th>Build</th>
              <th>Published</th>
              <th>Featured</th>
              <th>Updated</th>
              <th style={{ textAlign: "right" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {items.map((template) => {
              const verifying = busy === `verify:${template.id}`;
              const publishing = busy === `publish:${template.id}`;
              const featuring = busy === `feature:${template.id}`;
              const deleting = busy === `delete:${template.id}`;
              return (
                <tr key={template.id}>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <img src={template.thumbnail_url || "/templates/kova.webp"} alt="" className="table-thumb" />
                      <div style={{ minWidth: 0 }}>
                        <div className="cell-main">{template.title}</div>
                        <div className="cell-sub mono">/{template.slug} · v{template.version}</div>
                      </div>
                    </div>
                  </td>
                  <td>{template.category}</td>
                  <td>
                    <span className={`badge ${template.tier === "free" ? "success" : template.tier === "pro" ? "info" : "warn"}`}>{template.tier}</span>
                  </td>
                  <td style={{ maxWidth: 230 }}>
                    <span className={`badge ${template.build_status === "passed" ? "success" : template.build_status === "failed" ? "danger" : "warn"}`} title={template.build_log ?? undefined}>
                      {template.build_status}
                    </span>
                    {template.build_log && (
                      <details style={{ marginTop: 6 }}>
                        <summary style={{ cursor: "pointer", fontSize: 11, color: "var(--faint)" }}>build log</summary>
                        <pre style={{ whiteSpace: "pre-wrap", fontSize: 10.5, color: "#a9a9a9", margin: "6px 0 0", fontFamily: "var(--mono)" }}>{template.build_log}</pre>
                      </details>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${template.is_published ? "success" : ""}`}>{template.is_published ? "Live" : "Draft"}</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className={`switch ${template.is_featured ? "on" : ""}`}
                      aria-label={template.is_featured ? `Unfeature ${template.title}` : `Feature ${template.title}`}
                      aria-pressed={template.is_featured}
                      disabled={featuring}
                      onClick={() =>
                        action(template.id, `feature:${template.id}`, () => fetch(`/api/templates/${template.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ is_featured: !template.is_featured }) }), template.is_featured ? "Removed from featured." : "Marked as featured.")
                      }
                    />
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>{formatRelativeTime(template.updated_at)}</td>
                  <td>
                    <div className="cell-actions" style={{ justifyContent: "flex-end" }}>
                      {template.is_published && (
                        <Link href={`/templates/${template.slug}`} target="_blank" className="btn btn-ghost btn-sm" title="Open public detail page">
                          <ExternalLink size={13} />
                        </Link>
                      )}
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => openEdit(template)}>
                        <Pencil size={13} /> Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={verifying}
                        onClick={() => action(template.id, `verify:${template.id}`, () => fetch(`/api/templates/${template.id}/reverify`, { method: "POST" }), "Build verification re-run.")}
                        title="Re-run build verification"
                      >
                        {verifying ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Verify
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${template.is_published ? "btn-ghost" : "btn-primary"}`}
                        disabled={publishing || (template.build_status !== "passed" && !template.is_published)}
                        onClick={() => action(template.id, `publish:${template.id}`, () => fetch(`/api/templates/${template.id}/publish`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ published: !template.is_published }) }), template.is_published ? "Template unpublished." : "Template published to the library.")}
                        title={template.build_status !== "passed" ? "Fix build verification before publishing" : undefined}
                      >
                        {publishing ? <Loader2 size={13} className="spin" /> : <Star size={13} />} {template.is_published ? "Unpublish" : "Publish"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={deleting}
                        onClick={() => {
                          if (window.confirm(`Delete “${template.title}” permanently? Templates used by projects can only be unpublished.`)) {
                            void action(template.id, `delete:${template.id}`, () => fetch(`/api/templates/${template.id}`, { method: "DELETE" }), "Template deleted.");
                          }
                        }}
                        title="Delete template"
                      >
                        {deleting ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {items.length === 0 && (
              <tr>
                <td colSpan={8} style={{ padding: 40, textAlign: "center", color: "var(--muted)" }}>
                  No templates yet. Upload the first HTML template above.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {modal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={modal === "upload" ? "Upload template" : "Edit template"} onClick={closeModal}>
          <div className="modal wide" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h3>{modal === "upload" ? "Upload a template" : `Edit ${editing?.title}`}</h3>
                <p>{modal === "upload" ? "The HTML is verified in a sandbox before it enters the catalog. Unsafe or incomplete markup is rejected with a clear build log." : "Update catalog metadata and merchandising. Publishing and verification stay separate, audited actions."}</p>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={closeModal} disabled={!canSave}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              {error && <div className="alert error"><TriangleAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {error}</div>}
              <div className="form-row">
                <div className="field">
                  <label htmlFor="tpl-title">Title</label>
                  <input id="tpl-title" className="input" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="e.g. Solstice" maxLength={80} />
                </div>
                <div className="field">
                  <label htmlFor="tpl-slug">Slug {modal === "edit" && <span className="faint">(locked after creation)</span>}</label>
                  <input id="tpl-slug" className="input mono" value={form.slug} onChange={(event) => setForm({ ...form, slug: event.target.value })} placeholder="auto from title" disabled={modal === "edit"} maxLength={64} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="tpl-desc">Description</label>
                <textarea id="tpl-desc" className="textarea" style={{ minHeight: 80 }} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="What makes this template special? Mention mood, palette and best use case." maxLength={500} />
              </div>
              <div className="three-col" style={{ gap: 12 }}>
                <div className="field">
                  <label htmlFor="tpl-category">Category</label>
                  <select id="tpl-category" className="select" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
                    {TEMPLATE_CATEGORIES.map((category) => (
                      <option key={category} value={category}>{category}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="tpl-tier">Minimum plan</label>
                  <select id="tpl-tier" className="select" value={form.tier} onChange={(event) => setForm({ ...form, tier: event.target.value as Tier })}>
                    <option value="free">Free</option>
                    <option value="pro">Pro</option>
                    <option value="enterprise">Full Stack</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="tpl-framework">Framework label</label>
                  <input id="tpl-framework" className="input" value={form.framework} onChange={(event) => setForm({ ...form, framework: event.target.value })} placeholder="HTML + Next.js" maxLength={40} />
                </div>
              </div>
              <div className="form-row">
                <div className="field">
                  <label htmlFor="tpl-thumb">Thumbnail URL</label>
                  <input id="tpl-thumb" className="input" value={form.thumbnail_url} onChange={(event) => setForm({ ...form, thumbnail_url: event.target.value })} placeholder="/templates/kova.webp or https://…" maxLength={500} />
                  <span className="hint">Shown on library cards. Leave blank to fall back to the Kova cover.</span>
                </div>
                <div className="field">
                  <label htmlFor="tpl-tags">Tags</label>
                  <input id="tpl-tags" className="input" value={form.tags} onChange={(event) => setForm({ ...form, tags: event.target.value })} placeholder="editorial, dark, portfolio" />
                  <span className="hint">Comma separated, up to 12. Used for search.</span>
                </div>
              </div>
              <div className="field">
                <label htmlFor="tpl-prompt">Prompt blueprint</label>
                <textarea id="tpl-prompt" className="textarea" style={{ minHeight: 82 }} value={form.prompt_text} onChange={(event) => setForm({ ...form, prompt_text: event.target.value })} placeholder="The reusable prompt that describes how to build this template. Shown on the template page and stored with the asset." maxLength={4000} />
              </div>

              {modal === "upload" && (
                <div className="field">
                  <label htmlFor="tpl-file">Website UI · HTML or ZIP file</label>
                  <input
                    id="tpl-file"
                    type="file"
                    accept=".html,.htm,.zip,text/html,application/zip"
                    className="input"
                    onChange={(event) => void onFile(event.target.files?.[0])}
                    style={{ padding: 9 }}
                  />
                  <span className="hint">
                    {uploadedName ? `Loaded ${uploadedName}.` : "Self-contained .html (max 1.5 MB) or .zip (max 5 MB, 100 files, index.html at root; zip-slip and symlinks rejected). Use :root CSS variables and data-edit / data-section hooks so the Studio AI can edit precisely."}
                  </span>
                  <div className="field" style={{ marginTop: 6 }}>
                    <label htmlFor="tpl-git">…or import a public GitHub repository</label>
                    <input
                      id="tpl-git"
                      className="input"
                      value={form.source_git_url}
                      onChange={(event) => setForm({ ...form, source_git_url: event.target.value, ...(event.target.value ? { source_zip_base64: "", source_html: "" } : {}) })}
                      placeholder="https://github.com/owner/repo (or /tree/main)"
                      disabled={form.source_zip_base64.length > 0 || form.source_html.length > 0}
                    />
                    <span className="hint">Shallow clone over HTTPS only; hidden/.git/node_modules ignored, symlinks and binary files rejected, repo must contain index.html. Import takes priority over pasted HTML when present.</span>
                  </div>
                  <details style={{ marginTop: 4 }}>
                    <summary style={{ cursor: "pointer", fontSize: 12.5, color: "var(--muted)" }}>Or paste HTML directly</summary>
                    <textarea
                      className="textarea mono"
                      style={{ minHeight: 140, marginTop: 8, fontSize: 11.5 }}
                      value={form.source_html}
                      onChange={(event) => setForm({ ...form, source_html: event.target.value, ...(event.target.value ? { source_zip_base64: "", source_git_url: "" } : {}) })}
                      placeholder="<!doctype html>…"
                      spellCheck={false}
                    />
                  </details>
                </div>
              )}

              <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
                {modal === "upload" && (
                  <label className="checkbox-row">
                    <input type="checkbox" checked={form.is_published} onChange={(event) => setForm({ ...form, is_published: event.target.checked })} />
                    <span>Publish immediately if verification passes</span>
                  </label>
                )}
                <label className="checkbox-row">
                  <input type="checkbox" checked={form.is_featured} onChange={(event) => setForm({ ...form, is_featured: event.target.checked })} />
                  <span>Feature in the library</span>
                </label>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={closeModal} disabled={!canSave}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void (modal === "upload" ? saveUpload() : saveEdit())} disabled={busy === "save"}>
                {busy === "save" ? <Loader2 size={15} className="spin" /> : modal === "upload" ? <FileUp size={15} /> : <Pencil size={15} />}
                {busy === "save" ? "Saving…" : modal === "upload" ? "Verify & upload" : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
