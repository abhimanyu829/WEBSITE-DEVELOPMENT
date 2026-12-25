"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, Gift, Loader2, Send } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

export function ReferralShare({ code, referralUrl }: { code: string; referralUrl: string }) {
  const router = useRouter();
  const [copied, setCopied] = useState(false);
  const [claimCode, setClaimCode] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(referralUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy automatically. Select the link and copy it manually.");
    }
  }

  async function claim(event: React.FormEvent) {
    event.preventDefault();
    setBusy("claim");
    setError(null);
    setNotice(null);
    const result = await apiRequest<{ attributed?: boolean; reason?: string; code?: string }>("/api/referrals", {
      method: "POST",
      body: { code: claimCode.trim().toUpperCase() },
    });
    if (!result.ok) {
      setError(result.error ?? "Could not apply the referral code.");
      setBusy(null);
      return;
    }
    setNotice(result.data?.attributed === false ? result.data?.reason ?? "Referral code was not applied." : `Referral code ${claimCode.trim().toUpperCase()} applied to this workspace.`);
    setClaimCode("");
    setBusy(null);
    router.refresh();
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="glass-card">
        <span className="eyebrow-pill"><Gift size={12} /> Your referral link</span>
        <div style={{ display: "flex", gap: 10, marginTop: 12, flexWrap: "wrap", alignItems: "center" }}>
          <code style={{ flex: "1 1 260px", padding: "10px 12px", borderRadius: 12, background: "rgba(255,255,255,.04)", overflowWrap: "anywhere" }}>{referralUrl}</code>
          <button type="button" className="btn btn-primary btn-sm" onClick={copy}>
            <Copy size={14} /> {copied ? "Copied" : "Copy link"}
          </button>
        </div>
        <p className="faint" style={{ fontSize: 12, marginTop: 10 }}>Referral code: <span className="mono">{code}</span>. Clicks are stored as hashed events; rewards are issued only for approved qualifying conversions.</p>
      </div>
      <div className="glass-card">
        <h3>Have a referral code?</h3>
        <p>Apply a friend&apos;s code to this workspace. Attribution follows the program rules and can only be set once per workspace.</p>
        <form onSubmit={claim} className="form-row" style={{ marginTop: 12, alignItems: "end" }}>
          <div className="field" style={{ flex: 1 }}>
            <label htmlFor="claim-code">Referral code</label>
            <input id="claim-code" className="input mono" value={claimCode} onChange={(event) => setClaimCode(event.target.value.toUpperCase())} placeholder="ABC123" maxLength={32} />
          </div>
          <button type="submit" className="btn btn-soft" disabled={busy === "claim" || claimCode.trim().length < 3}>
            {busy === "claim" ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Apply code
          </button>
        </form>
      </div>
    </div>
  );
}

export function ReferralDisputeForm({ conversions }: { conversions: Array<Record<string, unknown>> }) {
  const router = useRouter();
  const [conversionId, setConversionId] = useState(conversions[0] ? String(conversions[0].id) : "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest("/api/referrals/disputes", { method: "POST", body: { conversionId, reason: reason.trim() } });
    if (!result.ok) {
      setError(result.error ?? "Could not open a dispute.");
      setBusy(false);
      return;
    }
    setNotice("Dispute opened. An admin will review it.");
    setReason("");
    setBusy(false);
    router.refresh();
  }

  if (conversions.length === 0) {
    return <p className="muted">No conversions are available to dispute yet.</p>;
  }

  return (
    <form onSubmit={submit} className="form-grid">
      {error && <div className="alert error">{error}</div>}
      {notice && <div className="alert success">{notice}</div>}
      <div className="field">
        <label htmlFor="dispute-conversion">Conversion</label>
        <select id="dispute-conversion" className="select" value={conversionId} onChange={(event) => setConversionId(event.target.value)}>
          {conversions.map((conversion) => (
            <option key={String(conversion.id)} value={String(conversion.id)}>
              {String(conversion.order_id ?? conversion.id)} - status {String(conversion.status ?? "pending")}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="dispute-reason">Reason</label>
        <textarea id="dispute-reason" className="textarea" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Explain why this conversion or reward should be reviewed." maxLength={500} />
      </div>
      <div>
        <button type="submit" className="btn btn-soft btn-sm" disabled={busy || reason.trim().length < 4 || !conversionId}>
          {busy ? <Loader2 size={14} className="spin" /> : null} Open dispute
        </button>
      </div>
    </form>
  );
}
