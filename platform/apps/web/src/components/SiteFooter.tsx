import Link from "next/link";
import { LogoMark } from "./Logo";
import { PlatformAdminOnly } from "./platform-admin-only";
import { CookiePreferencesButton } from "./CookieConsent";
import { COMPANY } from "@/lib/company";

export function SiteFooter({ isAdmin = false }: { isAdmin?: boolean }) {
  return (
    <footer className="footer">
      <div className="shell">
        <div className="footer-grid">
          <div className="footer-brand">
            <Link href="/" className="app-brand">
              <span className="logo-box">
                <LogoMark size={20} />
              </span>
              {COMPANY.displayName}
            </Link>
            <p>
              Innovation Written in Code. Pick a build-verified template, describe the change in plain English, preview live and publish in one click.
            </p>
            <div className="chip-row" style={{ marginTop: 16 }}>
              <Link href="/status" className="chip">
                <span className="dot" style={{ color: "var(--success)" }} /> All systems operational
              </Link>
            </div>
            <div className="footer-socials" aria-label="Social links">
              {COMPANY.socials.map((s) => (
                <a key={s.label} href={s.href} target="_blank" rel="noopener noreferrer">
                  {s.label}
                </a>
              ))}
            </div>
          </div>

          <div className="footer-col">
            <h5>Product</h5>
            <Link href="/templates">Library</Link>
            <Link href="/tools">AI design tools</Link>
            <Link href="/pricing">Pricing</Link>
            <Link href="/figma">Figma plugin</Link>
            <Link href="/mcp">MCP setup</Link>
            <Link href="/docs">Help &amp; docs</Link>
          </div>

          <div className="footer-col">
            <h5>Company</h5>
            <Link href="/about">About us</Link>
            <Link href="/careers">Careers</Link>
            <Link href="/partners">Partners</Link>
            <Link href="/affiliates">Affiliates</Link>
            <Link href="/contact">Contact sales</Link>
            <Link href="/status">Service status</Link>
            {isAdmin && (
              <PlatformAdminOnly>
                <Link href="/admin">Admin panel</Link>
              </PlatformAdminOnly>
            )}
          </div>

          <div className="footer-col">
            <h5>Legal &amp; Trust</h5>
            <Link href="/terms">Terms of service</Link>
            <Link href="/privacy">Privacy policy</Link>
            <Link href="/cookies">Cookie policy</Link>
            <Link href="/gdpr">GDPR compliance</Link>
            <Link href="/security">Security &amp; trust</Link>
            <Link href="/refund-policy">Refund policy</Link>
            <Link href="/acceptable-use-policy">Acceptable use</Link>
          </div>

          <div className="footer-col">
            <h5>Workspace</h5>
            <Link href="/sign-in">Sign in</Link>
            <Link href="/sign-up">Create account</Link>
            <Link href="/dashboard">Studio dashboard</Link>
            <Link href="/dashboard/billing">Billing &amp; plans</Link>
            <Link href="/dashboard/invoices">GST invoices</Link>
            <Link href="/dashboard/domains">Custom domains</Link>
            <Link href="/dashboard/settings">Settings</Link>
          </div>
        </div>

        <div className="footer-bottom">
          <span>
            © 2026 {COMPANY.brand} ({COMPANY.tradeNames[3]}). Registered MSME Sole Proprietorship · Prayagraj &amp; Gorakhpur, UP, India.
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <CookiePreferencesButton />
            <span>GST-inclusive INR · Razorpay / Stripe secured</span>
          </span>
        </div>
      </div>
    </footer>
  );
}
