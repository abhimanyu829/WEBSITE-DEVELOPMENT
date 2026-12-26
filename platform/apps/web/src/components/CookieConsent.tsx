"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Cookie, ShieldCheck, X } from "lucide-react";

const STORAGE_KEY = "abhibhi_cookie_consent_v1";
const OPEN_EVENT = "abhibhi:open-cookie-prefs";

export interface CookieConsentState {
  essential: true;
  analytics: boolean;
  preferences: boolean;
  updatedAt: string;
}

function readStoredConsent(): CookieConsentState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CookieConsentState>;
    return {
      essential: true,
      analytics: Boolean(parsed.analytics),
      preferences: Boolean(parsed.preferences),
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function saveConsent(next: { analytics: boolean; preferences: boolean }): CookieConsentState {
  const value: CookieConsentState = {
    essential: true,
    analytics: next.analytics,
    preferences: next.preferences,
    updatedAt: new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    document.cookie = `abhibhi_consent=${value.analytics ? "a1" : "a0"}${value.preferences ? "p1" : "p0"}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
  return value;
}

export function CookiePreferencesButton({
  className = "footer-link-btn",
  label = "Cookie preferences",
}: {
  className?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => window.dispatchEvent(new CustomEvent(OPEN_EVENT))}
    >
      {label}
    </button>
  );
}

export function CookieConsentManager() {
  const [showBanner, setShowBanner] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const [preferences, setPreferences] = useState(true);

  useEffect(() => {
    const stored = readStoredConsent();
    if (!stored) {
      setShowBanner(true);
    } else {
      setAnalytics(stored.analytics);
      setPreferences(stored.preferences);
    }

    const handleOpen = () => {
      const current = readStoredConsent();
      if (current) {
        setAnalytics(current.analytics);
        setPreferences(current.preferences);
      }
      setShowBanner(false);
      setShowModal(true);
    };

    window.addEventListener(OPEN_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_EVENT, handleOpen);
  }, []);

  const acceptAll = () => {
    setAnalytics(true);
    setPreferences(true);
    saveConsent({ analytics: true, preferences: true });
    setShowBanner(false);
    setShowModal(false);
  };

  const rejectOptional = () => {
    setAnalytics(false);
    setPreferences(false);
    saveConsent({ analytics: false, preferences: false });
    setShowBanner(false);
    setShowModal(false);
  };

  const saveCustom = () => {
    saveConsent({ analytics, preferences });
    setShowBanner(false);
    setShowModal(false);
  };

  if (!showBanner && !showModal) return null;

  return (
    <>
      {showBanner && !showModal && (
        <div className="cookie-banner" role="region" aria-label="Cookie consent">
          <div className="cookie-banner-copy">
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <Cookie size={16} style={{ color: "#e5c17d", flex: "0 0 auto" }} />
              <strong style={{ fontSize: 13.5, color: "#fff" }}>We value your privacy</strong>
            </div>
            <p>
              Essential cookies keep sign-in and security working. With your permission, we also use analytics and preference cookies to improve performance and remember theme or currency settings. Read our{" "}
              <Link href="/cookies" style={{ textDecoration: "underline", color: "#fff" }}>Cookie Policy</Link>{" "}
              and{" "}
              <Link href="/privacy" style={{ textDecoration: "underline", color: "#fff" }}>Privacy Policy</Link>.
            </p>
          </div>
          <div className="cookie-banner-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowModal(true)}>
              Customize
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={rejectOptional}>
              Reject optional
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={acceptAll}>
              Accept all
            </button>
          </div>
        </div>
      )}

      {showModal && (
        <div
          className="cookie-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Cookie preferences"
          onClick={() => setShowModal(false)}
        >
          <div className="cookie-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cookie-modal-head">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <ShieldCheck size={18} style={{ color: "#e5c17d" }} />
                <h3>Cookie Preferences</h3>
              </div>
              <button
                type="button"
                className="showcase-modal-btn"
                onClick={() => setShowModal(false)}
                aria-label="Close cookie preferences"
                style={{ width: 32, height: 32, borderRadius: 999, border: "1px solid rgba(255,255,255,0.16)", background: "rgba(255,255,255,0.06)", color: "#fff", display: "grid", placeItems: "center", cursor: "pointer" }}
              >
                <X size={15} />
              </button>
            </div>
            <p className="cookie-modal-sub">
              Manage which cookie categories ABHIBHIDEVELOPER may use on your browser. Changes apply immediately.
            </p>

            <div className="cookie-pref-list">
              <div className="cookie-pref-item">
                <div>
                  <strong>Essential Cookies</strong>
                  <span>Authentication, session state and CSRF protection. Required for the site to function and cannot be disabled.</span>
                </div>
                <span className="badge success">Always on</span>
              </div>

              <label className="cookie-pref-item" style={{ cursor: "pointer" }}>
                <div>
                  <strong>Analytics Cookies</strong>
                  <span>Aggregate usage and performance insights that help us improve reliability and speed.</span>
                </div>
                <input
                  type="checkbox"
                  checked={analytics}
                  onChange={(e) => setAnalytics(e.target.checked)}
                  style={{ width: 18, height: 18, accentColor: "#ffffff" }}
                />
              </label>

              <label className="cookie-pref-item" style={{ cursor: "pointer" }}>
                <div>
                  <strong>Preferences Cookies</strong>
                  <span>Remembers your interface theme and preferred billing currency between visits.</span>
                </div>
                <input
                  type="checkbox"
                  checked={preferences}
                  onChange={(e) => setPreferences(e.target.checked)}
                  style={{ width: 18, height: 18, accentColor: "#ffffff" }}
                />
              </label>
            </div>

            <div className="cookie-modal-foot">
              <button type="button" className="btn btn-ghost btn-sm" onClick={rejectOptional}>
                Reject optional
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={saveCustom}>
                Save preferences
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={acceptAll}>
                Accept all
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

