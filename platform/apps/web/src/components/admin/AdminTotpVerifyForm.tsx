"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, ShieldCheck } from "lucide-react";
import { computeDeviceFingerprint } from "@getlayers/admin-totp/fingerprint";

interface VerifyResponse {
  ok?: boolean;
  error?: string;
  retryAfterSeconds?: number;
  redirectTo?: string;
}

export function AdminTotpVerifyForm() {
  const router = useRouter();
  const [digits, setDigits] = useState<string[]>(() => Array.from({ length: 6 }, () => ""));
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryAfter, setRetryAfter] = useState(0);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    let mounted = true;
    computeDeviceFingerprint()
      .then((value) => {
        if (mounted) setFingerprint(value);
      })
      .catch(() => {
        if (mounted) setFingerprint(null);
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = window.setInterval(() => setRetryAfter((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [retryAfter]);

  const code = digits.join("");
  const complete = code.length === 6 && digits.every((digit) => /^\d$/.test(digit));

  function setDigit(index: number, raw: string) {
    const value = raw.replace(/\D/g, "");
    if (!value) {
      setDigits((current) => current.map((digit, i) => (i === index ? "" : digit)));
      return;
    }
    if (value.length > 1) {
      const next = [...digits];
      for (let i = 0; i < value.length && index + i < 6; i += 1) next[index + i] = value[i] ?? "";
      setDigits(next);
      inputs.current[Math.min(5, index + value.length)]?.focus();
      return;
    }
    setDigits((current) => current.map((digit, i) => (i === index ? value : digit)));
    if (index < 5) inputs.current[index + 1]?.focus();
  }

  function handleKeyDown(index: number, event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Backspace" && !digits[index] && index > 0) {
      inputs.current[index - 1]?.focus();
    }
    if (event.key === "ArrowLeft" && index > 0) inputs.current[index - 1]?.focus();
    if (event.key === "ArrowRight" && index < 5) inputs.current[index + 1]?.focus();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!complete || busy || retryAfter > 0) return;
    setBusy(true);
    setError(null);
    try {
      const deviceFingerprint = fingerprint ?? (await computeDeviceFingerprint());
      setFingerprint(deviceFingerprint);
      const response = await fetch("/api/admin/totp/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-device-fingerprint": deviceFingerprint },
        body: JSON.stringify({ code, deviceFingerprint }),
      });
      const body = (await response.json().catch(() => ({}))) as VerifyResponse;
      if (!response.ok || !body.ok) {
        setDigits(Array.from({ length: 6 }, () => ""));
        inputs.current[0]?.focus();
        if (response.status === 429 || typeof body.retryAfterSeconds === "number") {
          setRetryAfter(Math.max(1, body.retryAfterSeconds ?? 60));
          setError(body.error ?? "Too many attempts. Please try again later.");
        } else {
          setError(body.error ?? "Verification failed. Please check your authenticator app and try again.");
        }
        return;
      }
      router.push(body.redirectTo ?? "/admin");
      router.refresh();
    } catch {
      setError("Verification failed. Please check your authenticator app and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 18, maxWidth: 520 }}>
      <div className="admin-head" style={{ marginBottom: 0 }}>
        <div>
          <h1>Two-factor verification</h1>
          <p>Enter the 6-digit code from your authenticator app to open the admin panel.</p>
        </div>
      </div>
      <section className="glass-card">
        {error && <div className="alert error" role="alert">{error}</div>}
        <form onSubmit={submit} style={{ display: "grid", gap: 14 }}>
          <div className="field">
            <label htmlFor="totp-code-0">Enter the 6-digit code from your authenticator</label>
            <div style={{ display: "flex", gap: 8, marginTop: 6 }} onPaste={(event) => {
              const pasted = event.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
              if (!pasted) return;
              event.preventDefault();
              setDigit(0, pasted);
            }}>
              {digits.map((digit, index) => (
                <input
                  key={index}
                  id={`totp-code-${index}`}
                  ref={(element) => {
                    inputs.current[index] = element;
                  }}
                  className="input mono"
                  aria-label={`Digit ${index + 1}`}
                  inputMode="numeric"
                  autoComplete={index === 0 ? "one-time-code" : "off"}
                  maxLength={1}
                  value={digit}
                  autoFocus={index === 0}
                  onChange={(event) => setDigit(index, event.target.value)}
                  onKeyDown={(event) => handleKeyDown(index, event)}
                  style={{ width: 46, textAlign: "center", fontSize: 20, paddingInline: 0 }}
                />
              ))}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={!complete || busy || retryAfter > 0 || !fingerprint}>
              {busy ? <Loader2 size={14} className="spin" /> : <ShieldCheck size={14} />} Verify
            </button>
            {retryAfter > 0 && <span className="muted" style={{ fontSize: 12.5 }}>Try again in {retryAfter}s</span>}
          </div>
        </form>
        <p style={{ marginTop: 14, marginBottom: 0, fontSize: 13 }}>
          <KeyRound size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
          <Link href="/admin/security/recovery" className="btn-link">Lost your device? Use a recovery code</Link>
        </p>
      </section>
    </div>
  );
}
