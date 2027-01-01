"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Heart, Loader2 } from "lucide-react";
import type { PublicTemplate } from "@getlayers/shared";
import { openProjectWithGate2Fallback } from "@/lib/studio/open-project-editor";

function baseLikes(slug: string): number {
  let sum = 0;
  for (let i = 0; i < slug.length; i += 1) sum += slug.charCodeAt(i) * (i + 3);
  return 38 + (sum % 340);
}

export function TemplateCard({ template, priority = false }: { template: PublicTemplate; priority?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [liked, setLiked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [likes, setLikes] = useState(() => baseLikes(template.slug));

  useEffect(() => {
    try {
      if (localStorage.getItem(`gl_liked_${template.slug}`) === "1") {
        setLiked(true);
        setLikes(baseLikes(template.slug) + 1);
      }
    } catch {
      // localStorage unavailable
    }
  }, [template.slug]);

  function toggleLike(event: React.MouseEvent) {
    event.stopPropagation();
    const next = !liked;
    setLiked(next);
    setLikes((value) => value + (next ? 1 : -1));
    try {
      if (next) localStorage.setItem(`gl_liked_${template.slug}`, "1");
      else localStorage.removeItem(`gl_liked_${template.slug}`);
    } catch {
      // ignore
    }
  }

  async function openInStudio() {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId: template.id }),
      });
      const json = await response.json().catch(() => ({}));
      if (response.status === 401) {
        router.push(`/sign-in?redirect_url=${encodeURIComponent(`/templates/${template.slug}`)}`);
        return;
      }
      if (response.status === 402) {
        router.push(`/pricing?upgrade=${template.tier}&from=${template.slug}`);
        return;
      }
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not open this template. Try again.");
        setBusy(false);
        return;
      }
      const projectId = json?.data?.project?.id;
      if (projectId) await openProjectWithGate2Fallback(projectId, (path) => router.push(path));
      else setBusy(false);
    } catch {
      setError("Network error. Check your connection and try again.");
      setBusy(false);
    }
  }

  const tierLabel = template.tier === "free" ? "Free" : template.tier === "pro" ? "Pro" : "Full Stack";

  return (
    <article className="template-card">
      <button type="button" className="template-thumb" onClick={openInStudio} aria-label={`Open ${template.title} in Studio`} style={{ border: 0, padding: 0, width: "100%", textAlign: "left", cursor: "pointer" }}>
        <img src={template.thumbnail_url || "/templates/kova.webp"} alt={`${template.title} template preview`} loading={priority ? "eager" : "lazy"} />
        <div className="template-badges">
          {template.is_featured && <span className="badge info">Featured</span>}
          <span className={`badge ${template.tier === "free" ? "success" : template.tier === "pro" ? "info" : "warn"}`}>{tierLabel}</span>
        </div>
        <span className="template-hover-cta">
          {busy ? <Loader2 size={14} className="spin" /> : <ArrowUpRight size={14} />}
          {busy ? "Forking…" : "Open in Studio"}
        </span>
      </button>
      <div className="template-body">
        <div className="template-title-row">
          <h3>
            <button
              type="button"
              onClick={openInStudio}
              style={{ all: "unset", cursor: "pointer" }}
              aria-label={`Use ${template.title} template`}
            >
              {template.title}
            </button>
          </h3>
          <button type="button" className={`like-btn ${liked ? "liked" : ""}`} onClick={toggleLike} aria-label={liked ? `Unlike ${template.title}` : `Like ${template.title}`} aria-pressed={liked} style={{ background: "rgba(255,255,255,0.04)" }}>
            <Heart size={13} fill={liked ? "currentColor" : "none"} />
            {likes}
          </button>
        </div>
        <p>{template.description}</p>
        <div className="template-foot">
          <span>{template.category}</span>
          <span>{template.framework}</span>
        </div>
        {error && (
          <div className="alert error" style={{ marginTop: 8, padding: "8px 10px", fontSize: 12 }}>
            {error}
          </div>
        )}
      </div>
    </article>
  );
}
