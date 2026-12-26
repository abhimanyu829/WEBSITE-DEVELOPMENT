"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";

export function InvoiceDownloadButton({ invoiceId, endpoint, label = "Download PDF" }: { invoiceId: string; endpoint?: string | undefined; label?: string | undefined }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const url = endpoint ?? `/api/invoices/${invoiceId}/pdf`;
      const response = await fetch(url, { method: "GET" });
      const json = (await response.json().catch(() => ({}))) as { data?: { url?: string; expiresAt?: string }; error?: { message?: string } };
      if (!response.ok || !json.data?.url) {
        setError(json.error?.message ?? "Invoice PDF is not ready yet.");
        setBusy(false);
        return;
      }
      window.open(json.data.url, "_blank", "noopener,noreferrer");
      setBusy(false);
    } catch {
      setError("Network error while creating a secure download link.");
      setBusy(false);
    }
  }

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => void download()} disabled={busy}>
        {busy ? <Loader2 size={13} className="spin" /> : <Download size={13} />}
        {label}
      </button>
      {error && <span className="faint" style={{ fontSize: 11.5, color: "var(--danger)" }}>{error}</span>}
    </span>
  );
}
