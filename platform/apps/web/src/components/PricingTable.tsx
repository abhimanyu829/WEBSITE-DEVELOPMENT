"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import { PLAN_LIST, formatInr, type BillingOption, type PlanDefinition, type PlanId } from "@getlayers/shared";

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

type OptionId = BillingOption["id"];

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (window.Razorpay) {
      resolve(true);
      return;
    }
    const existing = document.querySelector<HTMLScriptElement>('script[data-razorpay="checkout"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(Boolean(window.Razorpay)));
      existing.addEventListener("error", () => resolve(false));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.dataset.razorpay = "checkout";
    script.onload = () => resolve(Boolean(window.Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export function PricingTable({ currentPlan = "free", compact = false, plans }: { currentPlan?: string; compact?: boolean; plans?: PlanDefinition[] }) {
  const router = useRouter();
  const planList = plans && plans.length > 0 ? plans : PLAN_LIST;
  const [choices, setChoices] = useState<Record<PlanId, OptionId>>({ free: "monthly", pro: "monthly", enterprise: "lifetime" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [demoPending, setDemoPending] = useState<{ plan: PlanId; billingOption: OptionId; amountInr: number; message: string } | null>(null);

  async function activateDemo() {
    if (!demoPending) return;
    setBusy("demo");
    setError(null);
    try {
      const response = await fetch("/api/billing/demo-activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: demoPending.plan, billingOption: demoPending.billingOption }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(json?.error?.message ?? "Could not activate the demo plan.");
        setBusy(null);
        setDemoPending(null);
        return;
      }
      setDemoPending(null);
      setBusy(null);
      setNotice(`Demo ${demoPending.plan === "pro" ? "Pro" : "Full Stack"} plan activated. No payment was taken.`);
      router.push("/dashboard/billing?upgraded=1");
      router.refresh();
    } catch {
      setBusy(null);
      setError("Network error while activating the demo plan.");
    }
  }

  async function beginCheckout(plan: PlanId, billingOption: OptionId) {
    if (plan === "free" || busy) return;
    setBusy(`${plan}:${billingOption}`);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan, billingOption }),
      });
      const json = await response.json().catch(() => ({}));
      if (response.status === 401) {
        router.push(`/sign-in?redirect_url=${encodeURIComponent("/pricing")}`);
        return;
      }
      if (!response.ok) {
        const errorCode = typeof json?.error?.code === "string" ? json.error.code : "";
        const redirectTo = typeof json?.error?.details?.redirectTo === "string" ? json.error.details.redirectTo : null;
        if (redirectTo || errorCode.startsWith("BILLING_")) {
          setBusy(null);
          router.push(`${redirectTo ?? "/dashboard/billing-profile"}${(redirectTo ?? "/dashboard/billing-profile").includes("?") ? "&" : "?"}reason=payment`);
          return;
        }
        setError(json?.error?.message ?? "Could not start checkout.");
        setBusy(null);
        return;
      }
      const session = json.data;
      if (session.mode === "demo") {
        setBusy(null);
        setDemoPending({ plan: session.plan, billingOption: session.billingOption, amountInr: session.amountInr, message: session.message });
        return;
      }
      const loaded = await loadRazorpayScript();
      if (!loaded || !window.Razorpay) {
        setError("Razorpay Checkout could not load. Check your network or content blocker and retry.");
        setBusy(null);
        return;
      }
      const options: Record<string, unknown> = {
        key: session.keyId,
        amount: session.amountInr * 100,
        currency: session.currency,
        name: session.name,
        description: session.description,
        prefill: session.prefill,
        notes: session.notes,
        theme: { color: "#f1f2f6" },
        handler: async (payment: Record<string, string>) => {
          try {
            const verifyResponse = await fetch("/api/billing/verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                plan: session.plan,
                billingOption: session.billingOption,
                razorpay_payment_id: payment.razorpay_payment_id,
                razorpay_signature: payment.razorpay_signature,
                ...(session.kind === "subscription"
                  ? { razorpay_subscription_id: payment.razorpay_subscription_id ?? session.id }
                  : { razorpay_order_id: payment.razorpay_order_id ?? session.id }),
              }),
            });
            const verifyJson = await verifyResponse.json().catch(() => ({}));
            if (!verifyResponse.ok) {
              setError(verifyJson?.error?.message ?? "Payment verification failed. Contact support with your payment ID.");
              setBusy(null);
              return;
            }
            router.push(`/dashboard/billing?upgraded=${session.plan}`);
            router.refresh();
          } catch {
            setError("Payment succeeded but verification could not be confirmed. Refresh billing in a moment or contact support.");
            setBusy(null);
          }
        },
        modal: {
          ondismiss: () => {
            setBusy(null);
            setError("Checkout was closed before payment completed. You can retry any time.");
          },
        },
      };
      if (session.kind === "subscription") options.subscription_id = session.id;
      else options.order_id = session.id;
      const checkout = new window.Razorpay(options);
      checkout.open();
    } catch {
      setError("Network error while starting checkout. Please try again.");
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="chip-row" style={{ marginBottom: 20, justifyContent: "center" }}>
        <span className="chip">
          <ShieldCheck size={13} /> Razorpay secured · UPI, cards, netbanking
        </span>
        <span className="chip">Prices in INR · GST included</span>
      </div>

      {error && (
        <div className="alert error" style={{ marginBottom: 18, maxWidth: 720, marginLeft: "auto", marginRight: "auto" }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="alert success" style={{ marginBottom: 18, maxWidth: 720, marginLeft: "auto", marginRight: "auto" }}>
          {notice}
        </div>
      )}

      <div className="pricing-grid">
        {planList.map((plan) => {
          const options = plan.billingOptions;
          const chosenId = choices[plan.id];
          const chosen = options.find((option) => option.id === chosenId) ?? options[0];
          const priceLabel = chosen ? formatInr(chosen.amountInr) : plan.amountLabel;
          const cadenceLabel = chosen ? (chosen.interval === "month" ? "per month" : chosen.interval === "year" ? "per year" : "one-time · lifetime") : plan.cadenceLabel;
          const isCurrent = currentPlan === plan.id;
          const isBusy = busy === `${plan.id}:${chosenId}`;
          return (
            <article key={plan.id} className={`price-card ${plan.highlight && !compact ? "highlight" : ""}`}>
              <div className="plan-name">
                <div>
                  <p className="eyebrow" style={{ marginBottom: 8 }}>{plan.eyebrow}</p>
                  <h3>{plan.name}</h3>
                </div>
                {plan.highlight && <span className="badge info">Most popular</span>}
                {isCurrent && plan.id !== "free" && <span className="badge success">Current plan</span>}
              </div>
              <p className="plan-desc">{plan.description}</p>
              <div className="price-line">
                <b>{priceLabel}</b>
                <span>{cadenceLabel}</span>
              </div>
              {options.length > 1 ? (
                <div className="billing-toggle" role="tablist" aria-label={`${plan.name} billing options`}>
                  {options.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      role="tab"
                      aria-selected={choices[plan.id] === option.id}
                      className={choices[plan.id] === option.id ? "active" : ""}
                      onClick={() => setChoices((prev) => ({ ...prev, [plan.id]: option.id }))}
                    >
                      {option.label}
                      {option.id === "yearly" ? " · save 17%" : ""}
                    </button>
                  ))}
                </div>
              ) : (
                <div style={{ height: 10 }} />
              )}
              {chosen && (
                <p className="muted" style={{ fontSize: 12, margin: "10px 0 0" }}>
                  {chosen.note}
                </p>
              )}

              <div className="plan-cta">
                {plan.id === "free" ? (
                  isCurrent ? (
                    <button type="button" className="btn btn-ghost btn-block" disabled>
                      Current plan
                    </button>
                  ) : (
                    <Link href="/dashboard/billing" className="btn btn-ghost btn-block">
                      Manage in billing
                    </Link>
                  )
                ) : isCurrent ? (
                  <button type="button" className="btn btn-ghost btn-block" disabled>
                    <Check size={16} /> Current plan
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`btn btn-block ${plan.highlight && !compact ? "btn-primary" : "btn-ghost"}`}
                    disabled={busy !== null}
                    onClick={() => beginCheckout(plan.id, chosen?.id ?? "monthly")}
                  >
                    {isBusy ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
                    {isBusy ? "Opening checkout…" : plan.id === "pro" ? `Upgrade to ${plan.name}` : "Get Full Stack"}
                  </button>
                )}
                <span className="muted" style={{ fontSize: 11.5, textAlign: "center" }}>
                  {plan.id === "enterprise" ? "Lifetime access · one payment" : plan.id === "pro" ? "Cancel or switch anytime" : "No card required"}
                </span>
              </div>

              <ul className="plan-features">
                {plan.features.map((feature) => (
                  <li key={feature}>
                    <Check size={14} />
                    {feature}
                  </li>
                ))}
              </ul>
            </article>
          );
        })}
      </div>

      {demoPending && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Demo activation" onClick={() => (busy === "demo" ? null : setDemoPending(null))}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h3>Demo checkout</h3>
                <p>Razorpay live keys are not configured on this server yet.</p>
              </div>
              <button type="button" className="btn btn-ghost btn-icon" aria-label="Close" onClick={() => setDemoPending(null)} disabled={busy === "demo"}>
                ✕
              </button>
            </div>
            <div className="modal-body">
              <div className="alert info">{demoPending.message}</div>
              <dl className="kv">
                <dt>Plan</dt>
                <dd>{demoPending.plan === "pro" ? "Pro" : "Full Stack"} · {demoPending.billingOption}</dd>
                <dt>List price</dt>
                <dd>{formatInr(demoPending.amountInr)} (not charged)</dd>
                <dt>What happens</dt>
                <dd>Your workspace plan and entitlements switch immediately so you can test gated features. Add Razorpay keys to enable real payments.</dd>
              </dl>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setDemoPending(null)} disabled={busy === "demo"}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" onClick={activateDemo} disabled={busy === "demo"}>
                {busy === "demo" ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
                Activate demo plan
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
