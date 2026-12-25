"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, RefreshCw, RotateCcw, ShieldCheck, TriangleAlert } from "lucide-react";
import type { SubscriptionRow, WebhookDlqRow, WebhookEventRow } from "@getlayers/shared";
import { formatDate, formatRelativeTime } from "@getlayers/ui";

export function AdminBilling({
  subscriptions,
  webhookEvents,
  dlq,
  razorpayReady,
}: {
  subscriptions: SubscriptionRow[];
  webhookEvents: WebhookEventRow[];
  dlq: WebhookDlqRow[];
  razorpayReady: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [items, setItems] = useState(dlq);

  async function reconcile() {
    setBusy("reconcile");
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/billing/reconcile", { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Reconciliation failed.");
        setBusy(null);
        return;
      }
      const data = json.data;
      setNotice(`Reconciliation complete: checked ${data.checked} subscription(s), repaired ${data.repaired} drift(s).${data.checked === 0 && !razorpayReady ? " Razorpay keys are not configured, so there was nothing remote to compare." : ""}`);
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while reconciling.");
      setBusy(null);
    }
  }

  async function replay(id: string) {
    setBusy(`replay:${id}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/dlq/${id}/replay`, { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Replay failed. The entry stays in the DLQ.");
        setBusy(null);
        return;
      }
      setItems((prev) => prev.filter((item) => item.id !== id));
      setNotice("Webhook replayed and resolved. Subscription and entitlement state are now up to date.");
      setBusy(null);
      router.refresh();
    } catch {
      setError("Network error while replaying the webhook.");
      setBusy(null);
    }
  }

  return (
    <>
      {error && <div className="alert error" style={{ marginBottom: 16 }}><TriangleAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {error}</div>}
      {notice && <div className="alert success" style={{ marginBottom: 16 }}><CheckCircle2 size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {notice}</div>}

      <div className="billing-row" style={{ marginBottom: 18 }}>
        <div>
          <h3>Razorpay reconciliation</h3>
          <p>
            {razorpayReady
              ? "Fetch each active Razorpay subscription, compare it with local plan state and repair drift from missed or delayed webhooks."
              : "Razorpay keys are not configured. Reconciliation is a no-op in demo mode; add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to enable it."}
          </p>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void reconcile()} disabled={busy === "reconcile" || !razorpayReady} title={!razorpayReady ? "Configure Razorpay keys first" : undefined}>
          {busy === "reconcile" ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
          {busy === "reconcile" ? "Reconciling…" : "Run reconciliation"}
        </button>
      </div>

      <section className="glass-card" id="dlq" style={{ marginBottom: 18, scrollMarginTop: 90 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14 }}>
          <div>
            <h3 style={{ marginBottom: 4 }}>Webhook dead-letter queue</h3>
            <p>Failed Razorpay webhooks land here with their full payload. Replaying applies the event idempotently and resolves the entry.</p>
          </div>
          <span className={`badge ${items.length > 0 ? "danger" : "success"}`}>{items.length} unresolved</span>
        </div>
        {items.length === 0 ? (
          <p style={{ fontSize: 13.5 }}>No failed webhooks. In production, Razorpay retries failed deliveries automatically and this queue is your manual safety net.</p>
        ) : (
          <div style={{ display: "grid", gap: 10 }}>
            {items.map((entry) => (
              <div key={entry.id} style={{ padding: 14, borderRadius: 16, border: "1px solid rgba(255,110,110,.25)", background: "rgba(255,80,80,.05)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
                      <span className="badge danger">failed</span>
                      <span className="badge">{entry.provider}</span>
                      <span className="mono" style={{ fontSize: 11.5, color: "#cfd8ff" }}>{entry.event_id}</span>
                      <span className="faint" style={{ fontSize: 11.5 }}>{formatRelativeTime(entry.created_at)}</span>
                    </div>
                    <div style={{ fontSize: 13, color: "#ffc7c7", lineHeight: 1.5 }}>{entry.error}</div>
                  </div>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => void replay(entry.id)} disabled={busy === `replay:${entry.id}`}>
                    {busy === `replay:${entry.id}` ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />} Replay
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="dash-panels" style={{ marginTop: 0 }}>
        <section className="glass-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14 }}>
            <h3 style={{ margin: 0 }}>Subscriptions & orders</h3>
            <span className="badge">{subscriptions.length} record{subscriptions.length === 1 ? "" : "s"}</span>
          </div>
          {subscriptions.length === 0 ? (
            <p>No subscription records yet.</p>
          ) : (
            <div className="table-wrap" style={{ border: 0 }}>
              <table className="data-table" style={{ minWidth: 640 }}>
                <thead>
                  <tr>
                    <th>Workspace</th>
                    <th>Plan</th>
                    <th>Status</th>
                    <th>Period end</th>
                    <th>Reference</th>
                  </tr>
                </thead>
                <tbody>
                  {subscriptions.map((sub) => (
                    <tr key={sub.id}>
                      <td className="mono" style={{ fontSize: 11.5 }}>{sub.org_id.slice(0, 8)}</td>
                      <td style={{ textTransform: "capitalize" }}>{sub.plan} · {sub.billing_cycle}</td>
                      <td>
                        <span className={`badge ${sub.status === "active" ? "success" : sub.status === "failed" ? "danger" : "warn"}`}>{sub.status}</span>
                      </td>
                      <td>{sub.current_period_end ? formatDate(sub.current_period_end) : "Lifetime"}</td>
                      <td className="mono" style={{ fontSize: 11 }}>{sub.razorpay_payment_id || sub.razorpay_subscription_id || sub.razorpay_order_id || "seeded / manual"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="glass-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 14 }}>
            <h3 style={{ margin: 0 }}>Webhook events</h3>
            <span className={`badge ${razorpayReady ? "success" : "warn"}`}>
              {razorpayReady ? <ShieldCheck size={12} /> : <TriangleAlert size={12} />}
              {razorpayReady ? "Live keys" : "Not configured"}
            </span>
          </div>
          {webhookEvents.length === 0 ? (
            <p style={{ fontSize: 13.5 }}>No webhook events received yet. Configure the Razorpay webhook URL to <code>/api/billing/razorpay/webhook</code> with your signing secret. Duplicate deliveries are detected by event ID.</p>
          ) : (
            webhookEvents.slice(0, 12).map((event) => (
              <div key={event.event_id} className="list-row">
                <div style={{ minWidth: 0 }}>
                  <div className="primary mono" style={{ fontSize: 12 }}>{event.event_type}</div>
                  <div className="faint mono" style={{ fontSize: 10.5 }}>{event.event_id.slice(0, 24)}</div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span className={`badge ${event.status === "processed" ? "success" : event.status === "failed" ? "danger" : event.status === "duplicate" ? "" : "warn"}`}>{event.status}</span>
                  <span className="faint" style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>{formatRelativeTime(event.created_at)}</span>
                </div>
              </div>
            ))
          )}
        </section>
      </div>

      <div className="alert info" style={{ marginTop: 18 }}>
        <ShieldCheck size={16} style={{ flex: "0 0 auto", marginTop: 2 }} />
        <span>
          Webhook endpoint: <code>POST /api/billing/razorpay/webhook</code> · verifies raw-body HMAC-SHA256 with <code>RAZORPAY_WEBHOOK_SECRET</code> · deduplicates on event id · stores failures in DLQ and returns 500 for provider retry. Client plan state is never trusted; entitlements are always read from <code>entitlements</code>.
        </span>
      </div>
    </>
  );
}
