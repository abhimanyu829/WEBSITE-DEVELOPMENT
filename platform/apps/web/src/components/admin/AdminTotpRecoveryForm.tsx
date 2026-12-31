"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, KeyRound, Loader2, ShieldAlert, TriangleAlert } from "lucide-react";
import { computeDeviceFingerprint } from "@getlayers/admin-totp/fingerprint";

interface RecoveryResponse {
  ok?: boolean;
  error?: string;
  retryAfterSeconds?: number;
  redirectTo?: string;
  newRecoveryCodes?: string[];
}

export function AdminTotpRecoveryForm() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState(0);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = window.setInterval(() => setRetryAfter((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [retryAfter]);

  function formatCode(raw: string): string {
    const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const normalized = formatCode(code);
    if (normalized.replace("-", "").length !== 8 || busy || retryAfter > 0) return;
    setBusy(true);
    setError(null);
    try {
      const newDeviceFingerprint = await computeDeviceFingerprint();
      const response = await fetch("/api/admin/totp/verify-recovery", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-device-fingerprint": newDeviceFingerprint },
        body: JSON.stringify({ recoveryCode: normalized, newDeviceFingerprint }),
      });
      const body = (await response.json().catch(() => ({}))) as RecoveryResponse;
      if (!response.ok || !body.ok) {
        if (response.status === 429 || typeof body.retryAfterSeconds === "number") {
          setRetryAfter(Math.max(1, body.retryAfterSeconds ?? 60));
        }
        setError(body.error ?? "Recovery code invalid. Please check the code and try again.");
        return;
      }
      if (body.newRecoveryCodes && body.newRecoveryCodes.length > 0) {
        setNewCodes(body.newRecoveryCodes);
        return;
      }
      router.push(body.redirectTo ?? "/admin");
      router.refresh();
    } catch {
      setError("Recovery code invalid. Please check the code and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (newCodes) {
    return (
      <div style={{ display: "grid", gap: 18, maxWidth: 640 }}>
        <div className="admin-head" style={{ marginBottom: 0 }}>
          <div>
            <h1>New recovery codes</h1>
            <p>Your remaining recovery codes were low. These replacement codes are shown once.</p>
          </div>
        </div>
        <section className="glass-card">
          <div
            className="mono"
            style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, margin: "12px 0" }}
          >
            {newCodes.map((item) => (
              <div key={item} style={{ padding: "8px 10px", border: "1px solid var(--border, rgba(255,255,255,0.12))", borderRadius: 8 }}>
                {item}
              </div>
            ))}
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 12, fontSize: 13 }}>
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              style={{ marginTop: 3 }}
            />
            <span>I have saved these new codes in a safe place</span>
          </label>
          <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!acknowledged}
              onClick={() => {
                router.push("/admin");
                router.refresh();
              }}
            >
              <Check size={14} /> Continue to admin
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 18, maxWidth: 560 }}>
      <div className="admin-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Recover admin access</h1>
          <p>Use one of your saved one-time recovery codes to bind admin access to this device.</p>
        </div>
      </div>
      <section className="glass-card">
        {error && <div className="alert error" role="alert">{error}</div>}
        <div className="alert" style={{ marginBottom: 14 }}>
          <ShieldAlert size={15} />
          <span>Using a recovery code will re-bind your admin access to this device and invalidate the previously registered device.</span>
        </div>
        <form onSubmit={submit} style={{ display: "grid", gap: 12 }}>
          <div className="field">
            <label htmlFor="totp-recovery-code">Recovery code</label>
            <input
              id="totp-recovery-code"
              className="input mono"
              autoComplete="off"
              placeholder="XXXX-XXXX"
              value={code}
              onChange={(event) => setCode(formatCode(event.target.value))}
              autoFocus
            />
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={busy || retryAfter > 0 || formatCode(code).replace("-", "").length !== 8}
            >
              {busy ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />} Use recovery code
            </button>
            {retryAfter > 0 && <span className="muted" style={{ fontSize: 12.5 }}>Try again in {retryAfter}s</span>}
          </div>
        </form>
        <p style={{ marginTop: 14, marginBottom: 0, fontSize: 12.5 }} className="muted">
          <TriangleAlert size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
          Each recovery code works once. If you have no codes left, contact the platform owner for a database-assisted reset.
        </p>
      </section>
    </div>
  );
}
