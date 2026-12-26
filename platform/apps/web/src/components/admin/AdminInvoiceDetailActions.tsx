"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw, RotateCcw, Send, ShieldAlert } from "lucide-react";

export function AdminInvoiceDetailActions({ invoiceId, status }: { invoiceId: string; status: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [breakGlassRequestId, setBreakGlassRequestId] = useState("");
  const [refundAmount, setRefundAmount] = useState("");

  async function call(action: "retry" | "email" | "void" | "refund") {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      const init: RequestInit = { method: "POST", headers: { "Content-Type": "application/json" } };
      if (action === "void" || action === "refund") {
        if (!breakGlassRequestId.trim() || reason.trim().length < 4) {
          setError("A break-glass request id (MFA + dual approval) and a reason of at least 4 characters are required.");
          setBusy(null);
          return;
        }
        init.body = JSON.stringify({
          reason: reason.trim(),
          breakGlassRequestId: breakGlassRequestId.trim(),
          ...(action === "refund" && refundAmount ? { amount: Number(refundAmount) } : {}),
        });
      } else if (action === "email") {
        init.body = JSON.stringify(reason.trim() ? { reason: reason.trim() } : {});
      }
      const response = await fetch(`/api/admin/invoices/${invoiceId}/${action}`, init);
      const json = (await response.json().catch(() => ({}))) as { data?: { sent?: boolean }; error?: { message?: string } };
      if (!response.ok) {
        setError(json.error?.message ?? `Invoice ${action} failed.`);
        setBusy(null);
        return;
      }
      if (action === "email" && json.data?.sent === false) {
        setError("Email delivery failed; the invoice remains queued for retry.");
      } else {
        setNotice(`Invoice ${action} completed.`);
      }
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while updating the invoice.");
      setBusy(null);
    }
  }

  return (
    <section className="glass-card">
      <h3>Operations</h3>
      {error && <div className="alert error" style={{ marginBottom: 12 }}>{error}</div>}
      {notice && <div className="alert success" style={{ marginBottom: 12 }}>{notice}</div>}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void call("retry")} disabled={busy !== null}>
          {busy === "retry" ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Retry PDF / email
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void call("email")} disabled={busy !== null}>
          {busy === "email" ? <Loader2 size={13} className="spin" /> : <Send size={13} />} Resend invoice email
        </button>
      </div>
      <div className="form-grid">
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="inv-break-glass">Break-glass request ID (MFA + dual approval)</label>
          <input id="inv-break-glass" value={breakGlassRequestId} onChange={(e) => setBreakGlassRequestId(e.target.value)} placeholder="security_break_glass_requests.id" />
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="inv-reason">Reason (required for void / refund)</label>
          <input id="inv-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </div>
        <div className="field">
          <label htmlFor="inv-refund-amount">Refund amount (optional, defaults to invoice total)</label>
          <input id="inv-refund-amount" type="number" min="0" step="0.01" value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} />
        </div>
      </div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 16 }}>
        <button type="button" className="btn btn-danger btn-sm" onClick={() => void call("void")} disabled={busy !== null || status === "void" || status === "refunded"}>
          {busy === "void" ? <Loader2 size={13} className="spin" /> : <ShieldAlert size={13} />} Void invoice
        </button>
        <button type="button" className="btn btn-danger btn-sm" onClick={() => void call("refund")} disabled={busy !== null || status === "void" || status === "refunded"}>
          {busy === "refund" ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />} Refund invoice
        </button>
      </div>
      <p className="faint" style={{ fontSize: 12, marginTop: 12 }}>
        Void and refund actions are irreversible, require an approved break-glass request with verified MFA and a second approver, and are written to the admin audit trail.
      </p>
    </section>
  );
}
