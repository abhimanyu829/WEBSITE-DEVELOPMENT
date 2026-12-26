"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";

export function AdminInvoiceTools() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function reconcile() {
    setBusy("reconcile");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/invoices/reconcile", { method: "POST" });
      const json = (await response.json().catch(() => ({}))) as {
        data?: { checked?: number; generated?: number; failed?: number; retried?: { processed?: number } };
        error?: { message?: string };
      };
      if (!response.ok) {
        setError(json.error?.message ?? "Invoice reconciliation failed.");
        setBusy(null);
        return;
      }
      const data = json.data ?? {};
      setNotice(`Reconciled ${data.checked ?? 0} payment(s), generated ${data.generated ?? 0} invoice(s), retried ${data.retried?.processed ?? 0} delivery job(s).`);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while reconciling invoices.");
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void reconcile()} disabled={busy !== null}>
          {busy === "reconcile" ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
          Reconcile paid invoices
        </button>
        <a className="btn btn-ghost btn-sm" href="/api/admin/invoices/export" target="_blank" rel="noreferrer">
          Export CSV
        </a>
      </div>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
    </div>
  );
}
