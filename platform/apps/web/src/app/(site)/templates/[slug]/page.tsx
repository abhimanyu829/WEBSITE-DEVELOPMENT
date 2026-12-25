import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Check, Layers, Sparkles, Timer } from "lucide-react";
import { getStore, publicTemplate } from "@getlayers/db";
import { CopyButton } from "@/components/CopyButton";
import { UseTemplateButton } from "@/components/UseTemplateButton";
import { TemplateCard } from "@/components/TemplateCard";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  try {
    const template = await getStore().getTemplateBySlug(slug);
    if (!template || !template.is_published) return { title: "Template not found" };
    return {
      title: `${template.title} — ${template.category} template`,
      description: template.description,
      openGraph: { title: `${template.title} · ABHIBHIDEVELOPER Studio`, description: template.description, images: template.thumbnail_url ? [template.thumbnail_url] : [] },
    };
  } catch {
    return { title: "Template" };
  }
}

export default async function TemplateDetailPage({ params }: Props) {
  const { slug } = await params;
  const store = getStore();
  const template = await store.getTemplateBySlug(slug);
  if (!template || !template.is_published) notFound();
  const files = await store.getTemplateFiles(template.id);
  const index = files.find((file) => file.path === "index.html");
  const allTemplates = await store.listTemplates({ publishedOnly: true });
  const related = allTemplates.filter((item) => item.id !== template.id).slice(0, 3).map(publicTemplate);
  const tierLabel = template.tier === "free" ? "Free" : template.tier === "pro" ? "Pro" : "Full Stack";

  return (
    <>
      <section className="page-hero" style={{ paddingBottom: 28 }}>
        <div className="shell">
          <Link href="/templates" className="btn-link" style={{ fontSize: 13, display: "inline-flex", gap: 6, alignItems: "center", marginBottom: 22 }}>
            <ArrowLeft size={14} /> All templates
          </Link>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: 28, alignItems: "end" }}>
            <div>
              <div className="chip-row" style={{ marginBottom: 16 }}>
                <span className="eyebrow-pill">{template.category}</span>
                <span className={`badge ${template.tier === "free" ? "success" : template.tier === "pro" ? "info" : "warn"}`}>{tierLabel}</span>
                {template.is_featured && <span className="badge">Featured</span>}
                <span className="badge">v{template.version}</span>
              </div>
              <h1 style={{ marginBottom: 14 }}>{template.title}</h1>
              <p>{template.description}</p>
            </div>
            <UseTemplateButton templateId={template.id} templateSlug={template.slug} />
          </div>
        </div>
      </section>

      <section style={{ paddingBottom: 30 }}>
        <div className="shell">
          <div className="glass-card" style={{ padding: 14, borderRadius: 30, background: "#0b0b0b" }}>
            <div style={{ borderRadius: 20, overflow: "hidden", border: "1px solid rgba(255,255,255,0.1)", background: "#111", aspectRatio: "16 / 9", maxHeight: 720 }}>
              <iframe title={`${template.title} live preview`} srcDoc={index?.content ?? ""} sandbox="allow-scripts allow-forms allow-popups" style={{ width: "100%", height: "100%", border: 0, background: "#fff" }} />
            </div>
          </div>
          <div className="chip-row" style={{ marginTop: 14, justifyContent: "space-between" }}>
            <span className="muted" style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 7 }}>
              <Timer size={13} /> Sandboxed live preview · scripts run in an opaque origin
            </span>
            <span className="faint" style={{ fontSize: 12.5 }}>
              {files.length} file{files.length === 1 ? "" : "s"} · {template.framework}
            </span>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 34 }}>
        <div className="shell">
          <div className="dash-panels" style={{ marginTop: 0 }}>
            <div className="glass-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14 }}>
                <h3 style={{ margin: 0 }}>Prompt blueprint</h3>
                <CopyButton text={template.prompt_text} label="Copy prompt" />
              </div>
              <div className="code-block" style={{ marginBottom: 16 }}>
                <pre style={{ whiteSpace: "pre-wrap" }}>{template.prompt_text}</pre>
              </div>
              <p>The prompt is stored and versioned as a first-class record. Every remix pins to this template version, and the Studio model reads these hooks when applying your edits.</p>
              <div className="chip-row" style={{ marginTop: 16 }}>
                {template.tags.map((tag) => (
                  <span key={tag} className="chip">#{tag}</span>
                ))}
              </div>
            </div>

            <div className="glass-card">
              <h3>What you get when you fork it</h3>
              <div style={{ display: "grid", gap: 12, marginTop: 16 }}>
                {[
                  "A private project copy in your workspace",
                  "Prompt-edit chat with live preview",
                  "File versions with one-click restore",
                  "One-click hosting and rollback",
                  "Optional MCP access for external agents",
                  "Full Stack source export on eligible plans",
                ].map((item) => (
                  <div key={item} style={{ display: "flex", gap: 9, alignItems: "flex-start", fontSize: 13.5, color: "#d2d2d2" }}>
                    <Check size={15} style={{ color: "#cbd5ff", marginTop: 2, flex: "0 0 auto" }} />
                    {item}
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 20 }}>
                <UseTemplateButton templateId={template.id} templateSlug={template.slug} label="Open in Studio" className="btn btn-ghost btn-block" />
              </div>
              <Link href="/pricing" className="btn-link" style={{ display: "inline-flex", gap: 5, alignItems: "center", fontSize: 12.5, marginTop: 16 }}>
                Compare Free, Pro & Full Stack <ArrowUpRight size={13} />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {related.length > 0 && (
        <section className="section" style={{ paddingTop: 10 }}>
          <div className="shell">
            <div className="section-head">
              <div style={{ display: "grid", gap: 12 }}>
                <span className="eyebrow-pill">
                  <Layers size={14} /> Keep exploring
                </span>
                <h2>More templates in the library</h2>
              </div>
              <Link href="/templates" className="btn btn-ghost btn-sm">
                Browse all <Sparkles size={14} />
              </Link>
            </div>
            <div className="template-grid">
              {related.map((item) => (
                <TemplateCard key={item.id} template={item} />
              ))}
            </div>
          </div>
        </section>
      )}
    </>
  );
}
