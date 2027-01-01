"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Loader2 } from "lucide-react";
import { openProjectWithGate2Fallback } from "@/lib/studio/open-project-editor";

export function OpenProjectStudioButton({
  projectId,
  className = "btn btn-primary btn-sm",
  label = "Open Studio",
}: {
  projectId: string;
  className?: string;
  label?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function handleClick() {
    if (busy) return;
    setBusy(true);
    const outcome = await openProjectWithGate2Fallback(projectId, (path) => router.push(path));
    if (outcome === "fallback") {
      // Navigation initiated; leave busy briefly to avoid double clicks.
      setTimeout(() => setBusy(false), 3000);
    }
  }

  return (
    <button
      type="button"
      className={className}
      onClick={() => void handleClick()}
      disabled={busy}
    >
      {busy ? "Opening…" : label}{" "}
      {busy ? <Loader2 size={14} className="spin" /> : <ArrowUpRight size={14} />}
    </button>
  );
}

