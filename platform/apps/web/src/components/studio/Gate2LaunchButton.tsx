"use client";

import { useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

const GATE2_ERROR_MESSAGES: Record<string, string> = {
  GATE2_DISABLED: "Pro Editor is disabled.",
  KILL_SWITCH: "Pro Editor is temporarily unavailable.",
  PLAN_NOT_ELIGIBLE: "Pro Editor requires the Pro or Enterprise plan.",
  PROJECT_NOT_OWNED: "You do not have access to this project in Pro Editor.",
  QUOTA_EXCEEDED: "Daily Pro Editor quota reached. Try again tomorrow.",
  RATE_LIMITED: "Too many Pro Editor launches. Please wait a moment.",
};

export function Gate2LaunchButton({ projectId }: { projectId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function launch() {
    setBusy(true);
    setError(null);
    const result = await apiRequest<{ editorUrl: string }>("/api/studio/gate2/launch", {
      method: "POST",
      body: { projectId },
    });
    if (!result.ok || !result.data?.editorUrl) {
      const mapped = result.code ? GATE2_ERROR_MESSAGES[result.code] : undefined;
      const message = mapped ?? result.error ?? "Could not open Pro Editor.";
      setError(message);
      setBusy(false);
      return;
    }
    // Redirect to DeerFlow with the single-use handoff token (stripped by
    // DeerFlow before the workspace URL is shown). Token is never logged.
    window.location.assign(result.data.editorUrl);
  }

  return (
    <>
      <button
        type="button"
        className="btn btn-primary btn-sm"
        onClick={() => void launch()}
        disabled={busy}
        title="Open this project in the isolated Pro Editor workspace"
      >
        {busy ? <Loader2 size={13} className="spin" /> : <ExternalLink size={13} />} Pro Editor
      </button>
      {error && <span role="alert" style={{ fontSize: 11.5, color: "var(--danger, #ef4444)" }}>{error}</span>}
    </>
  );
}
