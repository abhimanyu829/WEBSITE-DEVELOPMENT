"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CheckCircle2, Loader2, MailCheck, Save, ShieldAlert, Send } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

export interface BillingProfileInitial {
  full_name: string;
  billing_email: string;
  company: string;
  gstin: string;
  street: string;
  city: string;
  state: string;
  state_code: string;
  postal_code: string;
  country: string;
  phone: string;
}

export function BillingProfileForm({
  initial,
  initialComplete,
  initialVerified,
  missingFields,
  reason,
}: {
  initial: BillingProfileInitial;
  initialComplete: boolean;
  initialVerified: boolean;
  missingFields: string[];
  reason?: string | undefined;
}) {
  const router = useRouter();
  const [form, setForm] = useState<BillingProfileInitial>(initial);
  const [complete, setComplete] = useState(initialComplete);
  const [verified, setVerified] = useState(initialVerified);
  const [missing, setMissing] = useState<string[]>(missingFields);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [codeSent, setCodeSent] = useState(false);

  function update<K extends keyof BillingProfileInitial>(key: K, value: BillingProfileInitial[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function save(): Promise<boolean> {
    setBusy("save");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ complete: boolean; verified: boolean; missingFields: string[]; emailChanged: boolean; resetVerification: boolean }>(
      "/api/billing-profile",
      { method: "PUT", body: form },
    );
    setBusy(null);
    if (!result.ok || !result.data) {
      setError(result.error ?? "Could not save the billing profile.");
      return false;
    }
    setComplete(result.data.complete);
    setVerified(result.data.verified);
    setMissing(result.data.missingFields ?? []);
    if (result.data.emailChanged) {
      setNotice("Billing email changed. Verification was reset — send a new code to verify this address.");
      setCodeSent(false);
    } else {
      setNotice("Billing profile saved.");
    }
    router.refresh();
    return true;
  }

  async function sendCode() {
    setBusy("send");
    setError(null);
    setNotice(null);
    if (!initialVerified || form.billing_email !== initial.billing_email) {
      const saved = await save();
      if (!saved) {
        setBusy(null);
        return;
      }
    }
    const result = await apiRequest<{ expiresAt: string; delivered: boolean }>("/api/billing-profile/send-verification", {
      method: "POST",
      body: { email: form.billing_email },
    });
    setBusy(null);
    if (!result.ok || !result.data) {
      setError(result.error ?? "Could not send a verification code. Please try again.");
      return;
    }
    setCodeSent(true);
    setNotice("A 6-character verification code was sent to your billing email. It expires in 10 minutes.");
  }

  async function verify() {
    setBusy("verify");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ verified: boolean }>("/api/billing-profile/verify", {
      method: "POST",
      body: { code },
    });
    setBusy(null);
    if (!result.ok || !result.data?.verified) {
      setError(result.error ?? "That verification code is invalid or expired.");
      return;
    }
    setVerified(true);
    setCode("");
    setCodeSent(false);
    setNotice("Billing email verified. You can now complete payments.");
    router.refresh();
  }

  const inputStyle = { width: "100%" } as const;
  return (
    <div className="dash-panels" style={{ gridTemplateColumns: "minmax(0, 1.35fr) minmax(0, 1fr)", marginTop: 0 }}>
      <section className="glass-card">
        <h3>Billing details</h3>
        <p>These details are printed on every GST invoice. Company and GSTIN/Tax ID are optional; all other fields are required before payment.</p>
        {reason === "payment" && (
          <div className="alert error" style={{ marginTop: 14 }}>
            <ShieldAlert size={15} style={{ flex: "0 0 auto", marginTop: 2 }} />
            Complete and verify your billing profile to continue with payment.
          </div>
        )}
        {error && <div className="alert error" style={{ marginTop: 14 }}>{error}</div>}
        {notice && <div className="alert success" style={{ marginTop: 14 }}><CheckCircle2 size={15} style={{ flex: "0 0 auto", marginTop: 2 }} /> {notice}</div>}
        <div className="form-grid" style={{ marginTop: 16 }}>
          <div className="field">
            <label htmlFor="bp-full-name">Full name *</label>
            <input id="bp-full-name" style={inputStyle} value={form.full_name} onChange={(e) => update("full_name", e.target.value)} maxLength={120} />
          </div>
          <div className="field">
            <label htmlFor="bp-email">Billing email *</label>
            <input id="bp-email" style={inputStyle} type="email" value={form.billing_email} onChange={(e) => update("billing_email", e.target.value)} maxLength={254} />
          </div>
          <div className="field">
            <label htmlFor="bp-company">Company (optional)</label>
            <input id="bp-company" style={inputStyle} value={form.company} onChange={(e) => update("company", e.target.value)} maxLength={160} />
          </div>
          <div className="field">
            <label htmlFor="bp-gstin">GSTIN / Tax ID (optional)</label>
            <input id="bp-gstin" style={inputStyle} value={form.gstin} onChange={(e) => update("gstin", e.target.value.toUpperCase())} maxLength={30} />
          </div>
          <div className="field" style={{ gridColumn: "1 / -1" }}>
            <label htmlFor="bp-street">Street address *</label>
            <input id="bp-street" style={inputStyle} value={form.street} onChange={(e) => update("street", e.target.value)} maxLength={200} />
          </div>
          <div className="field">
            <label htmlFor="bp-city">City *</label>
            <input id="bp-city" style={inputStyle} value={form.city} onChange={(e) => update("city", e.target.value)} maxLength={100} />
          </div>
          <div className="field">
            <label htmlFor="bp-state">State *</label>
            <input id="bp-state" style={inputStyle} value={form.state} onChange={(e) => update("state", e.target.value)} maxLength={100} />
          </div>
          <div className="field">
            <label htmlFor="bp-state-code">State code (optional)</label>
            <input id="bp-state-code" style={inputStyle} value={form.state_code} onChange={(e) => update("state_code", e.target.value)} maxLength={4} />
          </div>
          <div className="field">
            <label htmlFor="bp-postal">Postal code *</label>
            <input id="bp-postal" style={inputStyle} value={form.postal_code} onChange={(e) => update("postal_code", e.target.value)} maxLength={16} />
          </div>
          <div className="field">
            <label htmlFor="bp-country">Country *</label>
            <input id="bp-country" style={inputStyle} value={form.country} onChange={(e) => update("country", e.target.value.toUpperCase().slice(0, 2))} maxLength={2} />
          </div>
          <div className="field">
            <label htmlFor="bp-phone">Phone (international format) *</label>
            <input id="bp-phone" style={inputStyle} placeholder="+919876543210" value={form.phone} onChange={(e) => update("phone", e.target.value)} maxLength={32} />
          </div>
        </div>
        <div style={{ display: "flex", gap: 10, marginTop: 18, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy !== null}>
            {busy === "save" ? <Loader2 size={15} className="spin" /> : <Save size={15} />}
            Save billing profile
          </button>
          <Link href="/dashboard/invoices" className="btn btn-ghost">
            View invoices
          </Link>
        </div>
      </section>

      <section className="glass-card">
        <h3>Email verification</h3>
        <p>The billing email must be verified before any payment can be started. We send a 6-character code that expires in 10 minutes (maximum 5 attempts).</p>
        <dl className="kv" style={{ marginTop: 14 }}>
          <dt>Profile status</dt>
          <dd>
            <span className={`badge ${complete ? "success" : "warn"}`}>{complete ? "Complete" : "Incomplete"}</span>
            {missing.length > 0 && <span className="faint" style={{ marginLeft: 8 }}>Missing: {missing.join(", ")}</span>}
          </dd>
          <dt>Billing email</dt>
          <dd>
            <span className={`badge ${verified ? "success" : "danger"}`}>{verified ? "Verified" : "Not verified"}</span>
          </dd>
        </dl>
        <div style={{ display: "grid", gap: 12, marginTop: 16 }}>
          <button type="button" className="btn btn-ghost" onClick={() => void sendCode()} disabled={busy !== null || !form.billing_email}>
            {busy === "send" ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
            Send verification code
          </button>
          <div className="field">
            <label htmlFor="bp-code">Verification code</label>
            <input
              id="bp-code"
              style={{ ...inputStyle, textTransform: "uppercase", letterSpacing: "0.25em", fontWeight: 600 }}
              placeholder="ABC234"
              value={code}
              maxLength={6}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
            />
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void verify()} disabled={busy !== null || code.length !== 6}>
            {busy === "verify" ? <Loader2 size={15} className="spin" /> : <MailCheck size={15} />}
            Verify billing email
          </button>
          {codeSent && <p className="faint" style={{ fontSize: 12 }}>Code sent. Check the billing inbox — codes are never shown in the app or logs.</p>}
        </div>
      </section>
    </div>
  );
}
