import type { Metadata } from "next";
import { Globe, Mail, ShieldCheck } from "lucide-react";
import { COMPANY } from "@/lib/company";

export const metadata: Metadata = {
  title: "GDPR Compliance",
  description: "EU GDPR (2016/679) rights, DSAR workflow, residency, SCCs, breach notice and subprocessors at ABHIBHI DEVELOPERS.",
};

const rights = [
  { art: "Article 15", title: "Right of Access", desc: "Obtain confirmation and a copy of personal data we process about you." },
  { art: "Article 16", title: "Right to Rectification", desc: "Correct inaccurate or incomplete account and billing information." },
  { art: "Article 17", title: "Right to Erasure", desc: "Request deletion of eligible personal data within 30 calendar days." },
  { art: "Article 18", title: "Restrict Processing", desc: "Request temporary restriction of processing under qualifying conditions." },
  { art: "Article 20", title: "Data Portability", desc: "Receive your data in a structured, machine-readable JSON or CSV format." },
  { art: "Article 21", title: "Right to Object", desc: "Object to optional or legitimate-interest processing at any time." },
];

const subprocessors = [
  ["AWS", "Cloud infrastructure, compute, KMS and regional storage"],
  ["Clerk Inc.", "Authentication, session management and organization tenancy"],
  ["Neon Inc.", "Managed serverless PostgreSQL database hosting"],
  ["Resend Inc.", "Transactional email and verification delivery"],
  ["Twilio Inc.", "Messaging and notification delivery where enabled"],
  ["Razorpay / Stripe", "PCI-DSS compliant billing and payment processing"],
];

export default function GdprPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><Globe size={14} /> Regulation (EU) 2016/679</span>
          <h1>GDPR Compliance</h1>
          <p>How {COMPANY.brand} safeguards EU/EEA personal data, honors data subject rights and maintains transparent international transfer controls.</p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="three-col">
            {rights.map((r) => (
              <div key={r.art} className="glass-card">
                <span className="badge info" style={{ marginBottom: 12 }}>{r.art}</span>
                <h3>{r.title}</h3>
                <p>{r.desc}</p>
              </div>
            ))}
          </div>

          <div className="two-col" style={{ marginTop: 24 }}>
            <div className="glass-card">
              <div className="card-icon"><Mail size={18} /></div>
              <h3>DSAR Process (30 Calendar Days)</h3>
              <p>To submit a Data Subject Access, Portability or Erasure Request, email our Data Protection Officer at <a href={`mailto:${COMPANY.emails.dpo}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.dpo}</a> with the subject line <code>GDPR Data Subject Request</code>. Requests are verified and fulfilled within 30 calendar days.</p>
            </div>
            <div className="glass-card">
              <div className="card-icon"><ShieldCheck size={18} /></div>
              <h3>Residency, Transfers &amp; Breaches</h3>
              <ul className="prose" style={{ paddingLeft: 18, margin: "8px 0 0", fontSize: 13.5 }}>
                <li><strong>EU-only residency available:</strong> <code>eu-central-1</code> (Frankfurt) / <code>eu-west-1</code> (Dublin).</li>
                <li><strong>EEA transfers:</strong> Standard Contractual Clauses (SCCs) + AES-256 / TLS 1.3.</li>
                <li><strong>Breach notification:</strong> Within <strong>72 hours</strong> to supervisory authorities and affected customers (Articles 33 &amp; 34).</li>
                <li><strong>AI model training:</strong> Zero-data-retention and zero-training agreements with OpenAI, Anthropic and Google.</li>
              </ul>
            </div>
          </div>

          <div className="glass-card" style={{ marginTop: 24 }}>
            <h3>Authorized Subprocessors</h3>
            <div className="table-wrap" style={{ marginTop: 14, border: 0 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ width: 240 }}>Subprocessor</th>
                    <th>Purpose</th>
                  </tr>
                </thead>
                <tbody>
                  {subprocessors.map(([name, purpose]) => (
                    <tr key={name}>
                      <td><strong style={{ color: "#f4f4f5" }}>{name}</strong></td>
                      <td style={{ color: "#bcbcbc" }}>{purpose}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

