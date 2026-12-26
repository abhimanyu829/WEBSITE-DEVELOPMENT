import type { Metadata } from "next";
import Link from "next/link";
import { Cookie } from "lucide-react";
import { COMPANY } from "@/lib/company";
import { CookiePreferencesButton } from "@/components/CookieConsent";

export const metadata: Metadata = {
  title: "Cookie Policy",
  description: "How ABHIBHI DEVELOPERS uses essential, analytics and preference cookies — and how to control them.",
};

export default function CookiesPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><Cookie size={14} /> Last updated {COMPANY.policyUpdated}</span>
          <h1>Cookie Policy</h1>
          <p>Clear explanation of the cookies and browser storage used across ABHIBHIDEVELOPER and how you can manage your choices anytime.</p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <CookiePreferencesButton className="btn btn-primary" label="Manage cookie preferences" />
            <Link href="/privacy" className="btn btn-ghost">Privacy Policy</Link>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="three-col">
            <div className="glass-card">
              <span className="badge success" style={{ marginBottom: 14 }}>Always active</span>
              <h3>Essential Cookies</h3>
              <p>Required for authentication, active session state, workspace switching and CSRF security protection. The platform cannot operate safely without these cookies.</p>
            </div>
            <div className="glass-card">
              <span className="badge info" style={{ marginBottom: 14 }}>Optional</span>
              <h3>Analytics Cookies</h3>
              <p>Aggregate usage and performance insights that help us understand feature reliability, diagnose slow pages and prioritize improvements.</p>
            </div>
            <div className="glass-card">
              <span className="badge info" style={{ marginBottom: 14 }}>Optional</span>
              <h3>Preferences Cookies</h3>
              <p>Remembers your interface theme (dark/light) and preferred billing currency so your workspace feels consistent on every visit.</p>
            </div>
          </div>

          <div className="glass-card" style={{ marginTop: 24 }}>
            <h3>How to control cookies</h3>
            <p>You can update or withdraw consent for optional cookies anytime using the <strong>Cookie preferences</strong> button in the site footer or on this page. You can also block or delete cookies through your browser settings (note that disabling essential cookies may prevent sign-in).</p>
            <div className="chip-row" style={{ marginTop: 14 }}>
              <CookiePreferencesButton className="btn btn-ghost btn-sm" label="Open cookie settings" />
              <Link href="/gdpr" className="btn btn-ghost btn-sm">GDPR rights</Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

