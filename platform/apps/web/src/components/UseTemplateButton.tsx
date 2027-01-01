"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Loader2, Sparkles } from "lucide-react";
import { openProjectWithGate2Fallback } from "@/lib/studio/open-project-editor";

export function UseTemplateButton({ templateId, templateSlug, label = "Use this template", className = "btn btn-primary btn-lg" }: { templateId: string; templateSlug: string; label?: string; className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function useTemplate() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId }),
      });
      const json = await response.json().catch(() => ({}));
      if (response.status === 401) {
        router.push(`/sign-in?redirect_url=${encodeURIComponent(`/templates/${templateSlug}`)}`);
        return;
      }
      if (response.status === 402) {
        router.push(`/pricing?from=${templateSlug}`);
        return;
      }
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not start a project. Try again.");
        setBusy(false);
        return;
      }
      const projectId = json?.data?.project?.id;
      if (projectId) await openProjectWithGate2Fallback(projectId, (path) => router.push(path));
      else {
        setError("Project was created but no ID was returned.");
        setBusy(false);
      }
    } catch {
      setError("Network error. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 8 }}>
      <button type="button" className={className} onClick={useTemplate} disabled={busy}>
        {busy ? <Loader2 size={17} className="spin" /> : <Sparkles size={17} />}
        {busy ? "Creating your Studio…" : label}
        {!busy && <ArrowUpRight size={17} />}
      </button>
      {error && (
        <div className="alert error" style={{ maxWidth: 380 }}>
          {error}
        </div>
      )}
    </div>
  );
}
