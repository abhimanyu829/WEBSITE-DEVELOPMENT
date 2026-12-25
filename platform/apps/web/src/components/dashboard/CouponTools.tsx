"use client";

import { useState } from "react";
import { CheckCircle2, Loader2, TicketPercent } from "lucide-react";
import { apiRequest } from "@/lib/api-client";

interface ValidateResult {
  eligible: boolean;
  reasonCode: string | null;
  reason: string | null;
  discountAmount: number | null;
  coupon: { code: string; type: string; value: number; description: string | null } | null;
}

export function CouponValidator() {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ValidateResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function validate(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    const response = await apiRequest<ValidateResult>("/api/coupons/validate", { method: "POST", body: { code: code.trim().toUpperCase() } });
    if (!response.ok) {
      setError(response.error ?? "Could not validate the coupon.");
      setBusy(false);
      return;
    }
    setResult(response.data);
    setBusy(false);
  }

  return (
    <div className="glass-card">
      <h3>Validate a coupon</h3>
      <p>Check eligibility before checkout. Subscription coupons apply to credits or free-trial benefits; percentage and fixed-amount coupons apply to one-time purchases.</p>
      <form onSubmit={validate} className="form-row" style={{ marginTop: 12, alignItems: "end" }}>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor="coupon-validate">Coupon code</label>
          <input id="coupon-validate" className="input mono" value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} placeholder="WELCOME10" maxLength={64} />
        </div>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy || code.trim().length < 2}>
          {busy ? <Loader2 size={14} className="spin" /> : <TicketPercent size={14} />} Validate
        </button>
      </form>
      {error && <div className="alert error" style={{ marginTop: 12 }}>{error}</div>}
      {result && (
        <div className={`alert ${result.eligible ? "success" : "error"}`} style={{ marginTop: 12 }}>
          {result.eligible ? <CheckCircle2 size={15} /> : null}
          <span>
            {result.eligible
              ? `${result.coupon?.code ?? code} is valid. ${result.discountAmount ? `Discount: Rs ${result.discountAmount.toLocaleString("en-IN")}.` : "Benefit will be applied after payment."}`
              : result.reason ?? "This coupon is not eligible for your workspace."}
          </span>
        </div>
      )}
    </div>
  );
}
