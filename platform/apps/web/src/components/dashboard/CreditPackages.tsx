"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Coins, Loader2, ShoppingCart } from "lucide-react";
import { apiRequest, formatInrAmount, text } from "@/lib/api-client";
import { loadRazorpayCheckout } from "@/lib/razorpay-client";

interface CheckoutSession {
  mode: "demo" | "razorpay";
  packageId: string;
  credits: number;
  amountInr: number;
  message?: string;
  keyId?: string;
  kind?: string;
  id?: string;
  currency?: string;
  name?: string;
  description?: string;
  prefill?: Record<string, string>;
  notes?: Record<string, string>;
}

export function CreditPackages({ packages }: { packages: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function buy(packageId: string) {
    setBusy(packageId);
    setError(null);
    setNotice(null);
    const result = await apiRequest<CheckoutSession>("/api/credits/checkout", { method: "POST", body: { packageId } });
    if (!result.ok || !result.data) {
      if (result.code && result.code.startsWith("BILLING_")) {
        setBusy(null);
        router.push("/dashboard/billing-profile?reason=payment");
        return;
      }
      setError(result.error ?? "Could not start checkout.");
      setBusy(null);
      return;
    }
    const session = result.data;
    if (session.mode === "demo") {
      setNotice(session.message ?? "Payments are not configured. No credits were granted.");
      setBusy(null);
      return;
    }
    const loaded = await loadRazorpayCheckout();
    if (!loaded || !window.Razorpay) {
      setError("Razorpay Checkout could not load. Check your network or content blocker and retry.");
      setBusy(null);
      return;
    }
    const checkout = new window.Razorpay({
      key: session.keyId,
      amount: Math.round(session.amountInr * 100),
      currency: session.currency ?? "INR",
      name: session.name,
      description: session.description,
      prefill: session.prefill,
      notes: session.notes,
      theme: { color: "#f1f2f6" },
      handler: async (payment: Record<string, string>) => {
        const verify = await apiRequest<{ credits: number; idempotent: boolean }>("/api/credits/verify", {
          method: "POST",
          body: {
            packageId,
            razorpay_order_id: payment.razorpay_order_id ?? session.id,
            razorpay_payment_id: payment.razorpay_payment_id,
            razorpay_signature: payment.razorpay_signature,
          },
        });
        if (!verify.ok) {
          setError(verify.error ?? "Payment verification failed. Contact support with your payment ID.");
          setBusy(null);
          return;
        }
        setNotice(`${verify.data?.credits ?? session.credits} credits added to your workspace.`);
        setBusy(null);
        router.refresh();
      },
      modal: {
        ondismiss: () => {
          setBusy(null);
          setError("Checkout closed before payment completed.");
        },
      },
    });
    checkout.open();
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert info">{notice}</div>}
      {packages.length === 0 ? (
        <div className="empty-state">
          <h3>No credit packages</h3>
          <p>Credit packages have not been configured yet.</p>
        </div>
      ) : (
        <div className="three-col">
          {packages.map((pkg) => {
            const id = String(pkg.id);
            const credits = Number(pkg.credits ?? 0) + Number(pkg.bonus_credits ?? 0);
            return (
              <div key={id} className="glass-card" style={{ display: "grid", gap: 10 }}>
                <span className="eyebrow-pill"><Coins size={12} /> Credit pack</span>
                <h3 style={{ margin: 0 }}>{text(pkg.name, "Credit package")}</h3>
                <p style={{ margin: 0 }}>{text(pkg.description, `${credits.toLocaleString("en-IN")} credits for AI edits.`)}</p>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                  <strong style={{ fontSize: 28, fontWeight: 500 }}>{credits.toLocaleString("en-IN")}</strong>
                  <span className="faint">credits</span>
                  {Number(pkg.bonus_credits ?? 0) > 0 && <span className="badge success">+{Number(pkg.bonus_credits)} bonus</span>}
                </div>
                <div className="list-row" style={{ paddingTop: 8 }}>
                  <span className="muted">Price (GST inclusive)</span>
                  <strong>{formatInrAmount(pkg.price_inr)}</strong>
                </div>
                <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={() => buy(id)}>
                  {busy === id ? <Loader2 size={15} className="spin" /> : <ShoppingCart size={15} />}
                  {busy === id ? "Starting checkout..." : "Buy credits"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
