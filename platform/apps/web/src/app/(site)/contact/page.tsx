import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Building2, Clock, LifeBuoy, Mail, MessageSquare, ShieldCheck } from "lucide-react";

export const metadata: Metadata = {
  title: "Contact",
  description: "Talk to the ABHIBHIDEVELOPER Studio team about support, billing, sales, partnerships or security. We reply within one business day.",
};

const channels = [
  { icon: LifeBuoy, title: "Product support", email: "support@abhihideveloper.tech", desc: "Editor issues, deployments, MCP keys, billing receipts and account help.", sla: "Replies within 1 business day · Priority for Pro and Full Stack" },
  { icon: Building2, title: "Sales & Full Stack", email: "sales@abhihideveloper.tech", desc: "Team onboarding, lifetime licensing, invoicing and procurement.", sla: "Replies within 1 business day" },
  { icon: MessageSquare, title: "Partnerships", email: "partners@abhihideveloper.tech", desc: "Affiliate program, template collaborations, Figma design partners and integrations.", sla: "Replies within 2 business days" },
  { icon: ShieldCheck, title: "Security & privacy", email: "security@abhihideveloper.tech", desc: "Responsible disclosure, data requests and DPA questions.", sla: "Security reports acknowledged within 24 hours" },
];

export default function ContactPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <Mail size={14} /> We read every message
          </span>
          <h1>Talk to a human who knows the product.</h1>
          <p>No ticket mazes. Pick the inbox below and tell us what you are building, what broke, or what you wish the Studio could do.</p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 24 }}>
        <div className="shell">
          <div className="two-col">
            {channels.map((channel) => {
              const Icon = channel.icon;
              return (
                <div key={channel.email} className="glass-card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div className="card-icon" style={{ marginBottom: 0 }}>
                    <Icon size={18} />
                  </div>
                  <div>
                    <h3>{channel.title}</h3>
                    <p>{channel.desc}</p>
                  </div>
                  <div className="chip-row">
                    <Clock size={13} style={{ color: "var(--faint)" }} />
                    <span className="faint" style={{ fontSize: 12.5 }}>{channel.sla}</span>
                  </div>
                  <a href={`mailto:${channel.email}`} className="btn btn-ghost btn-sm" style={{ width: "fit-content" }}>
                    {channel.email} <ArrowUpRight size={14} />
                  </a>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 10 }}>
        <div className="shell">
          <div className="bento-grid">
            <div className="glass-card">
              <h3>Make your message fast to answer</h3>
              <ul className="prose" style={{ paddingLeft: 18, margin: "12px 0 0", fontSize: 14 }}>
                <li><strong>For bugs:</strong> include your workspace name, project URL, what you expected and what happened. Screenshots are welcome.</li>
                <li><strong>For billing:</strong> include your Razorpay payment id or invoice reference. Never send full card numbers.</li>
                <li><strong>For MCP:</strong> mention the tool name, the error code and the approximate time of the call. Never paste an API key.</li>
                <li><strong>For deployments:</strong> include the project id and whether local hosting or Vercel was selected.</li>
              </ul>
            </div>
            <div className="glass-card">
              <h3>Find the answer faster</h3>
              <p style={{ marginBottom: 14 }}>Many questions are already covered in the documentation.</p>
              <div style={{ display: "grid", gap: 8 }}>
                <Link href="/docs" className="quick-tile">
                  <strong>Documentation centre</strong>
                  <span>Quickstart, architecture, editor, MCP and API reference</span>
                </Link>
                <Link href="/docs#billing" className="quick-tile">
                  <strong>Billing &amp; Razorpay</strong>
                  <span>Plans, entitlements, webhooks and reconciliation</span>
                </Link>
                <Link href="/docs#sandbox" className="quick-tile">
                  <strong>Security model</strong>
                  <span>Sandboxing, path policy, previews and launch checklist</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
