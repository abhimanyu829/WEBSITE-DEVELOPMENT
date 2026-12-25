import Link from "next/link";
import { LogoMark } from "./Logo";
import { PlatformAdminOnly } from "./platform-admin-only";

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
              ABHIBHIDEVELOPER
            </Link>
            <p>Pick a build-verified template, describe the change in plain English, preview it live and publish in one click. Prompt is a first-class deliverable.</p>
            <div className="chip-row" style={{ marginTop: 18 }}>
              <span className="chip">
                <span className="dot" style={{ color: "var(--success)" }} /> All systems operational
              </span>
            </div>
          </div>
          <div className="footer-col">
            <h5>Product</h5>
            <Link href="/templates">Library</Link>
            <Link href="/tools">AI design tools</Link>
            <Link href="/pricing">Pricing</Link>
            <Link href="/dashboard">Studio dashboard</Link>
            <Link href="/dashboard/mcp">MCP server</Link>
          </div>
          <div className="footer-col">
            <h5>Build</h5>
            <Link href="/docs">Documentation</Link>
            <Link href="/mcp">MCP setup</Link>
            <Link href="/figma">Figma plugin</Link>
            <Link href="/docs#architecture">Architecture</Link>
            <Link href="/docs#api">API reference</Link>
          </div>
          <div className="footer-col">
            <h5>Company</h5>
            <Link href="/programs/affiliate">Affiliate program</Link>
            <Link href="/contact">Contact</Link>
            <Link href="/cookies-policy">Cookie policy</Link>
            <Link href="/docs#security">Security</Link>
            {isAdmin && (
              <PlatformAdminOnly>
                <Link href="/admin">Admin panel</Link>
              </PlatformAdminOnly>
            )}
          </div>
          <div className="footer-col">
            <h5>Workspace</h5>
            <Link href="/sign-in">Sign in</Link>
            <Link href="/sign-up">Create account</Link>
            <Link href="/dashboard/billing">Billing</Link>
            <Link href="/dashboard/domains">Custom domains</Link>
            <Link href="/dashboard/settings">Settings</Link>
          </div>
        </div>
        <div className="footer-bottom">
          <span>© 2026 ABHIBHIDEVELOPER Studio. Built for cinematic, agent-ready websites.</span>
          <span>English only · GST-inclusive pricing in INR · Razorpay secured payments</span>
        </div>
      </div>
    </footer>
  );
}
