"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, Save } from "lucide-react";
import type { CompanyBillingSettings } from "@getlayers/invoicing";

export function CompanyBillingSettingsForm({ initial }: { initial: CompanyBillingSettings }) {
  const router = useRouter();
  const [form, setForm] = useState({
    legal_name: initial.legal_name ?? "",
    company_name: initial.company_name ?? "",
    address_line1: initial.address_line1 ?? "",
    address_line2: initial.address_line2 ?? "",
    city: initial.city ?? "",
    state: initial.state ?? "",
    state_code: initial.state_code ?? "",
    postal_code: initial.postal_code ?? "",
    country: initial.country ?? "IN",
    gstin: initial.gstin ?? "",
    pan: initial.pan ?? "",
    support_email: initial.support_email ?? "",
    billing_email: initial.billing_email ?? "",
    phone: initial.phone ?? "",
    invoice_prefix: initial.invoice_prefix ?? "ABD",
    default_currency: initial.default_currency ?? "INR",
    default_gst_rate: String(initial.default_gst_rate ?? 18),
    invoice_terms: initial.invoice_terms ?? "",
    bank_name: initial.bank_name ?? "",
    bank_account: initial.bank_account ?? "",
    ifsc: initial.ifsc ?? "",
    invoice_footer: initial.invoice_footer ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function update(key: keyof typeof form, value: string) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/billing/company-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, default_gst_rate: Number(form.default_gst_rate) }),
      });
      const json = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      setBusy(false);
      if (!response.ok) {
        setError(json.error?.message ?? "Could not save company billing settings.");
        return;
      }
      setNotice("Company billing settings saved. New invoices will use these values.");
      router.refresh();
    } catch {
      setBusy(false);
      setError("Network error while saving company billing settings.");
    }
  }

  const inputStyle = { width: "100%" } as const;
  return (
    <section className="glass-card">
      <h3>Company billing settings</h3>
      <p>These values are snapshotted onto every newly issued GST invoice. Existing issued invoices remain immutable.</p>
      {error && <div className="alert error" style={{ marginTop: 14 }}>{error}</div>}
      {notice && <div className="alert success" style={{ marginTop: 14 }}><CheckCircle2 size={15} /> {notice}</div>}
      <div className="form-grid" style={{ marginTop: 16 }}>
        <div className="field">
          <label htmlFor="cb-legal">Legal name *</label>
          <input id="cb-legal" style={inputStyle} value={form.legal_name} onChange={(e) => update("legal_name", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-company">Trading name *</label>
          <input id="cb-company" style={inputStyle} value={form.company_name} onChange={(e) => update("company_name", e.target.value)} />
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="cb-address1">Address line 1</label>
          <input id="cb-address1" style={inputStyle} value={form.address_line1} onChange={(e) => update("address_line1", e.target.value)} />
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="cb-address2">Address line 2</label>
          <input id="cb-address2" style={inputStyle} value={form.address_line2} onChange={(e) => update("address_line2", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-city">City</label>
          <input id="cb-city" style={inputStyle} value={form.city} onChange={(e) => update("city", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-state">State</label>
          <input id="cb-state" style={inputStyle} value={form.state} onChange={(e) => update("state", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-state-code">GST state code</label>
          <input id="cb-state-code" style={inputStyle} value={form.state_code} onChange={(e) => update("state_code", e.target.value)} maxLength={4} />
        </div>
        <div className="field">
          <label htmlFor="cb-postal">Postal code</label>
          <input id="cb-postal" style={inputStyle} value={form.postal_code} onChange={(e) => update("postal_code", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-country">Country (ISO-2)</label>
          <input id="cb-country" style={inputStyle} value={form.country} onChange={(e) => update("country", e.target.value.toUpperCase().slice(0, 2))} maxLength={2} />
        </div>
        <div className="field">
          <label htmlFor="cb-gstin">GSTIN</label>
          <input id="cb-gstin" style={inputStyle} value={form.gstin} onChange={(e) => update("gstin", e.target.value.toUpperCase())} maxLength={30} />
        </div>
        <div className="field">
          <label htmlFor="cb-pan">PAN</label>
          <input id="cb-pan" style={inputStyle} value={form.pan} onChange={(e) => update("pan", e.target.value.toUpperCase())} maxLength={20} />
        </div>
        <div className="field">
          <label htmlFor="cb-support">Support email</label>
          <input id="cb-support" style={inputStyle} type="email" value={form.support_email} onChange={(e) => update("support_email", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-billing-email">Billing email</label>
          <input id="cb-billing-email" style={inputStyle} type="email" value={form.billing_email} onChange={(e) => update("billing_email", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-phone">Phone</label>
          <input id="cb-phone" style={inputStyle} value={form.phone} onChange={(e) => update("phone", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-prefix">Invoice prefix</label>
          <input id="cb-prefix" style={inputStyle} value={form.invoice_prefix} onChange={(e) => update("invoice_prefix", e.target.value.toUpperCase())} maxLength={8} />
        </div>
        <div className="field">
          <label htmlFor="cb-currency">Default currency</label>
          <input id="cb-currency" style={inputStyle} value={form.default_currency} onChange={(e) => update("default_currency", e.target.value.toUpperCase().slice(0, 3))} maxLength={3} />
        </div>
        <div className="field">
          <label htmlFor="cb-gst-rate">Default GST rate (%)</label>
          <input id="cb-gst-rate" style={inputStyle} type="number" min="0" max="100" step="0.01" value={form.default_gst_rate} onChange={(e) => update("default_gst_rate", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-bank">Bank name</label>
          <input id="cb-bank" style={inputStyle} value={form.bank_name} onChange={(e) => update("bank_name", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-account">Bank account</label>
          <input id="cb-account" style={inputStyle} value={form.bank_account} onChange={(e) => update("bank_account", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="cb-ifsc">IFSC</label>
          <input id="cb-ifsc" style={inputStyle} value={form.ifsc} onChange={(e) => update("ifsc", e.target.value.toUpperCase())} />
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="cb-terms">Invoice terms</label>
          <textarea id="cb-terms" rows={3} style={inputStyle} value={form.invoice_terms} onChange={(e) => update("invoice_terms", e.target.value)} />
        </div>
        <div className="field" style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="cb-footer">Invoice footer</label>
          <input id="cb-footer" style={inputStyle} value={form.invoice_footer} onChange={(e) => update("invoice_footer", e.target.value)} />
        </div>
      </div>
      <div style={{ marginTop: 18 }}>
        <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 size={15} className="spin" /> : <Save size={15} />}
          Save company billing settings
        </button>
      </div>
    </section>
  );
}
