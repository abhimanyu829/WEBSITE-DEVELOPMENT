import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { COMPANY } from "@/lib/company";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "Privacy Policy and DPDP Act 2023 Addendum for ABHIBHI DEVELOPERS (Version 2.4).",
};

const nav = [
  ["collect", "Information collected"],
  ["use", "How we use data"],
  ["ai", "AI processing & isolation"],
  ["sharing", "Data sharing & vendors"],
  ["rights", "Your rights & controls"],
  ["security", "Security & retention"],
  ["dpdp", "DPDP Act Addendum"],
];

export default function PrivacyPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><ShieldCheck size={14} /> {COMPANY.policyVersion} · Updated {COMPANY.policyUpdated}</span>
          <h1>Privacy Policy</h1>
          <p>How {COMPANY.brand} collects, uses, isolates and protects personal data across our platform, studio and services.</p>
        </div>
      </section>

      <section style={{ paddingBottom: 72 }}>
        <div className="shell docs-layout">
          <aside className="docs-nav" aria-label="Privacy sections">
            {nav.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
          </aside>

          <div className="prose">
            <h2 id="collect">1. Information We Collect</h2>
            <ul>
              <li><strong>Account &amp; Workspace Data:</strong> Name, email, authentication identifiers, organization memberships and roles.</li>
              <li><strong>Billing &amp; Tax Details:</strong> Billing profile address, company name, GSTIN/tax ID and payment references (card numbers are never stored by us).</li>
              <li><strong>Project &amp; Prompt Content:</strong> Templates, edits, prompts, files and deployment metadata you choose to store in your workspace.</li>
              <li><strong>Operational Logs:</strong> Security, audit and performance telemetry used to keep the service safe and reliable.</li>
            </ul>

            <h2 id="use">2. How We Use Your Data</h2>
            <p>We process personal data solely to operate and secure the platform, authenticate users, fulfill orders and GST invoicing, provide customer support, prevent abuse and comply with legal obligations.</p>

            <h2 id="ai">3. AI Processing &amp; Data Isolation</h2>
            <p>Workspace data is logically isolated per organization. We maintain <strong>zero-training</strong> terms with third-party model providers so your prompts and project files are <strong>not</strong> used to train public AI models.</p>

            <h2 id="sharing">4. Data Sharing &amp; Third-Party Vendors</h2>
            <p>We <strong>never sell or monetize personal data</strong>. Data is shared only with audited subprocessors bound by Data Processing Agreements (DPAs) strictly necessary to deliver the service (hosting, authentication, databases, email, SMS, and payment gateways).</p>

            <h2 id="rights">5. Your Rights &amp; Controls</h2>
            <p>You may request <strong>Access, Rectification, Erasure</strong> or <strong>Data Portability</strong> at any time by emailing our Data Protection Officer at <a href={`mailto:${COMPANY.emails.dpo}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.dpo}</a>. EU/EEA residents can review full GDPR procedures on our <Link href="/gdpr" style={{ textDecoration: "underline" }}>GDPR Compliance</Link> page.</p>

            <h2 id="security">6. Security &amp; Retention</h2>
            <p>All sensitive data is protected with <strong>AES-256 encryption at rest</strong> and <strong>TLS 1.3 encryption in transit</strong>. We retain records only while your account is active or as required by applicable tax, accounting and security laws.</p>

            <h2 id="dpdp">7. Platform Privacy Addendum (India DPDP Act, 2023 &amp; Rules, 2025)</h2>
            <p>In alignment with India&apos;s <strong>Digital Personal Data Protection Act, 2023 (DPDP Act)</strong> and <strong>DPDP Rules, 2025</strong>, our processing follows these 16 core commitments:</p>
            <ol>
              <li>Clear purpose limitation and lawful basis for every data category collected.</li>
              <li>Plain-language consent notices prior to optional processing.</li>
              <li>Simple consent withdrawal with no hidden barriers.</li>
              <li>Data minimization — collecting only what is required to deliver services.</li>
              <li>Accuracy controls allowing users to update account and billing profiles anytime.</li>
              <li>Strict tenant-level storage isolation and role-based access control.</li>
              <li>Encrypted transmission (TLS 1.3) and encrypted storage (AES-256).</li>
              <li>Automated session protection and strong authentication checks.</li>
              <li>No sale, rental or unauthorized brokerage of personal data.</li>
              <li>Vendor and subprocessor governance via contractual DPAs.</li>
              <li>Reasonable safeguards against accidental loss, breach or unauthorized alteration.</li>
              <li>Prompt breach assessment and notification per statutory timelines.</li>
              <li>Dedicated Data Protection Officer desk (<a href={`mailto:${COMPANY.emails.dpo}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.dpo}</a>).</li>
              <li>Grievance redressal workflow ({COMPANY.grievanceOfficer}).</li>
              <li>Statutory retention for GST/financial ledgers separate from deletable project data.</li>
              <li>Indian governing law with exclusive jurisdiction of courts in Gorakhpur, Uttar Pradesh, India.</li>
            </ol>
          </div>
        </div>
      </section>
    </>
  );
}

