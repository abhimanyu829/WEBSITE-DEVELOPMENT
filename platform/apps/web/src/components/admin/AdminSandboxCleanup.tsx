"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";

export function AdminSandboxCleanup() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function cleanup() {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/admin/sandboxes/cleanup", { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) setMessage(json?.error?.message ?? "Cleanup failed.");
      else {
        setMessage(`Expired ${json.data.expired} sandbox record(s).`);
        router.refresh();
      }
    } catch {
      setMessage("Network error during cleanup.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      {message && <span className="faint" style={{ fontSize: 12.5 }}>{message}</span>}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => void cleanup()} disabled={busy}>
        {busy ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />} Clean up expired
      </button>
    </div>
  );
}
