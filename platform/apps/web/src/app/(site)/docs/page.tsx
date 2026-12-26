import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, BookOpen, LifeBuoy } from "lucide-react";

export const metadata: Metadata = {
  title: "Help & Docs",
  description:
    "User guide for ABHIBHIDEVELOPER Studio: getting started, editing with AI Studio, previewing, publishing, custom domains, billing, invoices, AI tool connections and troubleshooting.",
};

const nav = [
  ["getting-started", "Getting started"],
  ["templates", "Choosing a template"],
  ["studio", "Using AI Studio"],
  ["publishing", "Preview & publishing"],
  ["domains", "Custom domains"],
  ["billing", "Plans, billing & invoices"],
  ["mcp", "Connecting AI tools"],
  ["team", "Workspace & team"],
  ["privacy", "Privacy & safety"],
  ["troubleshooting", "Troubleshooting"],
];

export default function DocsPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <BookOpen size={14} /> Help &amp; user guide
          </span>
          <h1>Build, edit and launch with confidence.</h1>
          <p>
            Everything you need to create your first site in ABHIBHIDEVELOPER Studio, customize it with plain-English prompts, connect a domain, manage billing and solve common issues fast.
          </p>
        </div>
      </section>

      <section style={{ paddingBottom: 72 }}>
        <div className="shell docs-layout">
          <aside className="docs-nav" aria-label="Help sections">
            {nav.map(([id, label]) => (
              <a key={id} href={`#${id}`}>
                {label}
              </a>
            ))}
          </aside>

          <div className="prose">
            <h2 id="getting-started">Getting started</h2>
            <p>
              Launch your first site in a few minutes — no coding required.
            </p>
            <ol>
              <li>Create an account or sign in from the top bar.</li>
              <li>Choose or create a workspace in your dashboard.</li>
              <li>Open <Link href="/templates" style={{ textDecoration: "underline" }}>Templates</Link> and pick a starting layout that matches your goal.</li>
              <li>Click <strong>Use template</strong> to open a private copy inside AI Studio.</li>
              <li>Describe the edits you want in plain English, preview the result, and press <strong>Publish</strong> when ready.</li>
            </ol>
            <div className="alert info">
              <LifeBuoy size={16} />
              <span>
                Your edits stay private to your workspace until you publish. Nothing goes live until you choose to ship it.
              </span>
            </div>

            <h2 id="templates">Choosing a template</h2>
            <p>
              Browse layouts by category — portfolios, launches, landing pages, product showcases and more. Each template gives you a clean, mobile-friendly starting point you can tailor completely with prompts.
            </p>
            <ul>
              <li><strong>Free templates</strong> are available on every plan.</li>
              <li><strong>Pro &amp; Full Stack templates</strong> unlock automatically when you upgrade your workspace.</li>
              <li>When you remix a template, your copy is independent — updating or customizing it never affects the original layout.</li>
            </ul>

            <h2 id="studio">Using AI Studio</h2>
            <p>
              AI Studio is your visual workspace with three simple areas: the prompt chat, the live preview, and your saved version history.
            </p>
            <ul>
              <li><strong>Write clear prompts:</strong> describe the specific change you want — for example, <em>“Switch the accent color to emerald green, update the headline to Design with intent, and tighten spacing above the pricing section.”</em></li>
              <li><strong>Quick send:</strong> press <kbd>Ctrl + Enter</kbd> (or <kbd>⌘ + Enter</kbd> on Mac) to send a prompt.</li>
              <li><strong>Model selector:</strong> choose from the models unlocked on your current plan.</li>
              <li><strong>One-click restore:</strong> every successful edit creates a snapshot. If you ever want an earlier look back, open the version list and restore it — no work is lost.</li>
            </ul>

            <h2 id="publishing">Preview &amp; publishing</h2>
            <p>
              Before going live, check your site across desktop, tablet and mobile preview widths inside Studio.
            </p>
            <ul>
              <li><strong>Share a preview:</strong> generate a temporary preview link when you want feedback from a teammate or client before publishing publicly.</li>
              <li><strong>One-click publish:</strong> press <strong>Publish</strong> to create a fresh live version of your site.</li>
              <li><strong>Instant rollback:</strong> view past published versions from your project dashboard and re-promote any earlier version if needed.</li>
            </ul>

            <h2 id="domains">Custom domains</h2>
            <p>
              Connect your own domain from <Link href="/dashboard/domains" style={{ textDecoration: "underline" }}>Dashboard → Domains</Link>.
            </p>
            <ol>
              <li>Add your domain name (for example, <code>www.yourdomain.com</code>).</li>
              <li>Copy the DNS record shown on screen and add it at your domain registrar.</li>
              <li>Wait for DNS propagation (usually a few minutes, occasionally up to 24 hours).</li>
              <li>Return to your Domains page and click <strong>Verify</strong>.</li>
            </ol>

            <h2 id="billing">Plans, billing &amp; invoices</h2>
            <p>
              Compare plans anytime on the <Link href="/pricing" style={{ textDecoration: "underline" }}>Pricing page</Link> and manage your subscription from <Link href="/dashboard/billing" style={{ textDecoration: "underline" }}>Dashboard → Billing</Link>.
            </p>
            <ul>
              <li><strong>Billing profile:</strong> complete and verify your billing email before upgrading so your GST invoice can be issued accurately.</li>
              <li><strong>Payment methods:</strong> pay securely in INR via UPI, cards or netbanking.</li>
              <li><strong>Credits &amp; rewards:</strong> track credit usage, redeem promo codes and manage referral rewards inside your dashboard.</li>
              <li><strong>Invoices:</strong> download GST invoices anytime from <Link href="/dashboard/invoices" style={{ textDecoration: "underline" }}>Dashboard → Invoices</Link>.</li>
            </ul>

            <h2 id="mcp">Connecting AI tools</h2>
            <p>
              Want to edit and publish from tools like Claude Desktop or Cursor? Create a workspace access key in <Link href="/dashboard/mcp" style={{ textDecoration: "underline" }}>Dashboard → MCP</Link> and follow the step-by-step client guide on the <Link href="/mcp" style={{ textDecoration: "underline" }}>MCP page</Link>.
            </p>
            <ul>
              <li>Copy your key when it is created — for security, it is only shown once.</li>
              <li>If a key is ever lost or shared by mistake, revoke it immediately from the dashboard and generate a new one.</li>
            </ul>

            <h2 id="team">Workspace &amp; team</h2>
            <p>
              Invite collaborators to share projects, templates and deployments inside a single workspace.
            </p>
            <ul>
              <li><strong>Roles:</strong> Owners and Admins manage billing, domains, keys and team members. Members create and edit projects.</li>
              <li><strong>Activity &amp; notifications:</strong> review recent project changes in Dashboard → Activity and control alerts in Dashboard → Notifications.</li>
            </ul>

            <h2 id="privacy">Privacy &amp; safety</h2>
            <ul>
              <li>Your workspace projects remain private until you publish them.</li>
              <li>Previews run in a restricted browser sandbox so drafts stay isolated while you iterate.</li>
              <li>Never paste passwords, payment card numbers or private API keys into prompts.</li>
            </ul>

            <h2 id="troubleshooting">Troubleshooting</h2>
            <div className="two-col" style={{ marginTop: 16 }}>
              <div className="glass-card">
                <h3>Verification email didn&apos;t arrive</h3>
                <p>Check your Spam or Promotions folder, confirm the billing email address has no typo, wait 60 seconds and click <strong>Resend code</strong>. Older codes stop working once a new one is sent.</p>
              </div>
              <div className="glass-card">
                <h3>Payment succeeded but plan didn&apos;t update</h3>
                <p>Refresh Dashboard → Billing after 1–2 minutes. If the upgrade still hasn&apos;t appeared, keep your payment ID and reach out to support so we can reconcile it right away.</p>
              </div>
              <div className="glass-card">
                <h3>AI edit failed or timed out</h3>
                <p>Break large changes into smaller, focused prompts (for example, update colors first, then copy). Failed edits that change no files do not consume your edit quota.</p>
              </div>
              <div className="glass-card">
                <h3>Custom domain stuck pending</h3>
                <p>Double-check that there is no typo in the DNS record and no conflicting A/CNAME entry on the same subdomain. DNS updates typically finish within 5–30 minutes.</p>
              </div>
              <div className="glass-card">
                <h3>Preview link stopped working</h3>
                <p>Temporary preview links expire automatically for privacy. Generate a fresh preview link from AI Studio whenever you want to share an updated draft.</p>
              </div>
              <div className="glass-card">
                <h3>Can&apos;t switch models or reach limits</h3>
                <p>Some models and higher monthly quotas require Pro or Full Stack. Check your remaining allowance in Dashboard → Billing or upgrade to unlock higher limits.</p>
              </div>
            </div>

            <div className="glass-card" style={{ marginTop: 24, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
              <div>
                <h3 style={{ margin: 0 }}>Still stuck?</h3>
                <p style={{ margin: "6px 0 0" }}>Check live service health or send our team a message with your project name and a short description of what happened.</p>
              </div>
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                <Link href="/status" className="btn btn-ghost btn-sm">
                  Service status <ArrowUpRight size={14} />
                </Link>
                <Link href="/dashboard/support" className="btn btn-primary btn-sm">
                  Contact support <ArrowUpRight size={14} />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
