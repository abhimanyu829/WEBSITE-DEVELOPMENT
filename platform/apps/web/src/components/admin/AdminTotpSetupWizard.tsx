"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, KeyRound, Loader2, QrCode, ShieldCheck, TriangleAlert } from "lucide-react";
import { computeDeviceFingerprint } from "@getlayers/admin-totp/fingerprint";

interface StartResponse {
  enrollmentId?: string;
  secret?: string;
  uri?: string;
  qrDataUrl?: string;
  recoveryCodes?: string[];
  error?: string;
}

interface CompleteResponse {
  ok?: boolean;
  error?: string;
  redirectTo?: string;
}

function groupSecret(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(" ") ?? secret;
}

export function AdminTotpSetupWizard() {
  const router = useRouter();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState<StartResponse | null>(null);
  const [code, setCode] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const groupedSecret = useMemo(() => (start?.secret ? groupSecret(start.secret) : ""), [start?.secret]);

  async function beginSetup() {
    setBusy("start");
    setError(null);
    try {
      const response = await fetch("/api/admin/totp/setup/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const body = (await response.json().catch(() => ({}))) as StartResponse;
      if (!response.ok || !body.enrollmentId || !body.secret || !body.qrDataUrl || !body.recoveryCodes) {
        setError(body.error ?? "Setup failed. Please restart setup.");
        return;
      }
      setStart(body);
      setStep(2);
    } catch {
      setError("Setup failed. Please restart setup.");
    } finally {
      setBusy(null);
    }
  }

  async function cancelSetup() {
    if (!start?.enrollmentId) {
      router.push("/admin/verify-totp");
      return;
    }
    setBusy("cancel");
    try {
      await fetch("/api/admin/totp/setup/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enrollmentId: start.enrollmentId }),
      });
    } finally {
      setBusy(null);
      router.push("/admin/verify-totp");
    }
  }

  async function completeSetup(event: React.FormEvent) {
    event.preventDefault();
    if (!start?.enrollmentId || !/^\d{6}$/.test(code) || busy) return;
    setBusy("complete");
    setError(null);
    try {
      const deviceFingerprint = await computeDeviceFingerprint();
      const response = await fetch("/api/admin/totp/setup/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-device-fingerprint": deviceFingerprint },
        body: JSON.stringify({
          enrollmentId: start.enrollmentId,
          code,
          deviceFingerprint,
          userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
        }),
      });
      const body = (await response.json().catch(() => ({}))) as CompleteResponse;
      if (!response.ok || !body.ok) {
        setError(body.error ?? "Setup failed. Please restart setup.");
        setCode("");
        return;
      }
      setStep(3);
    } catch {
      setError("Setup failed. Please restart setup.");
    } finally {
      setBusy(null);
    }
  }

  async function copy(value: string, key: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1500);
    } catch {
      setError("Could not copy to clipboard. Select and copy manually.");
    }
  }

  async function finishSetup() {
    if (!acknowledged) return;
    setBusy("finish");
    try {
      router.push("/admin");
      router.refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 18, maxWidth: 760 }}>
      <div className="admin-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Set up admin two-factor authentication</h1>
          <p>Protect admin access with a time-based one-time code bound to a single device.</p>
        </div>
      </div>

      {error && <div className="alert error" role="alert">{error}</div>}

      {step === 1 && (
        <section className="glass-card">
          <h3><ShieldCheck size={16} style={{ verticalAlign: "-3px" }} /> One-device TOTP gate</h3>
          <p>
            Admin access requires a 6-digit code from an authenticator app such as Google Authenticator, Authy or 1Password.
            This device will be permanently bound to admin access. Only this device can verify. Recovery codes are shown once â€” save them.
          </p>
          <div className="alert" style={{ marginTop: 12 }}>
            <TriangleAlert size={15} />
            <span>If you lose this device, you can use a one-time recovery code to bind a new device. That invalidates the previous device immediately.</span>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button type="button" className="btn btn-primary btn-sm" onClick={beginSetup} disabled={busy !== null}>
              {busy === "start" ? <Loader2 size={14} className="spin" /> : null} Continue
            </button>
          </div>
        </section>
      )}

      {step === 2 && start && (
        <section className="glass-card">
          <h3><QrCode size={16} style={{ verticalAlign: "-3px" }} /> Scan and verify</h3>
          <p>Scan this QR code with your authenticator app, then enter the first 6-digit code below.</p>
          <div className="dash-panels" style={{ marginTop: 12, alignItems: "start" }}>
            <div style={{ display: "grid", justifyItems: "start", gap: 10 }}>
              <img
                src={start.qrDataUrl}
                alt="TOTP enrollment QR code"
                width={224}
                height={224}
                style={{ width: 224, height: 224, borderRadius: 12, background: "#fff", padding: 10 }}
              />
              <div style={{ fontSize: 12.5 }}>
                <div className="muted" style={{ marginBottom: 3 }}>Manual entry secret</div>
                <code className="mono" style={{ fontSize: 13 }}>{groupedSecret}</code>
              </div>
            </div>
            <form onSubmit={completeSetup} style={{ display: "grid", gap: 12 }}>
              <div className="field">
                <label htmlFor="totp-setup-code">First 6-digit code</label>
                <input
                  id="totp-setup-code"
                  className="input mono"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  autoFocus
                />
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="submit" className="btn btn-primary btn-sm" disabled={busy !== null || !/^\d{6}$/.test(code)}>
                  {busy === "complete" ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />} Verify &amp; Activate
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={cancelSetup} disabled={busy !== null}>
                  Cancel setup
                </button>
              </div>
            </form>
          </div>
        </section>
      )}

      {step === 3 && start?.recoveryCodes && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save your recovery codes"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(6, 10, 20, 0.72)",
            display: "grid",
            placeItems: "center",
            padding: 18,
          }}
        >
          <section className="glass-card" style={{ width: "min(620px, 100%)", maxHeight: "90vh", overflowY: "auto" }}>
            <h3><TriangleAlert size={16} style={{ verticalAlign: "-3px" }} /> Save your recovery codes</h3>
            <p>These codes are shown once. Each code can be used once to bind a new device if you lose this one.</p>
            <div
              className="mono"
              style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8, margin: "14px 0" }}
            >
              {start.recoveryCodes.map((recoveryCode, index) => (
                <div
                  key={recoveryCode}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: "8px 10px",
                    border: "1px solid var(--border, rgba(255,255,255,0.12))",
                    borderRadius: 8,
                  }}
                >
                  <span>{recoveryCode}</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm"
                    aria-label={`Copy recovery code ${index + 1}`}
                    onClick={() => copy(recoveryCode, `code-${index}`)}
                  >
                    {copied === `code-${index}` ? <Check size={13} /> : <Copy size={13} />}
                  </button>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(start.recoveryCodes!.join("\n"), "all")}>
                {copied === "all" ? <Check size={14} /> : <Copy size={14} />} Copy all
              </button>
            </div>
            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 16, fontSize: 13 }}>
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                style={{ marginTop: 3 }}
              />
              <span>I have saved these codes in a safe place</span>
            </label>
            <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={finishSetup} disabled={!acknowledged || busy !== null}>
                {busy === "finish" ? <Loader2 size={14} className="spin" /> : <ShieldCheck size={14} />} Complete Setup
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

