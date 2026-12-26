import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Cpu, KeyRound, Lock, ShieldCheck, Server } from "lucide-react";
import { COMPANY } from "@/lib/company";

export const metadata: Metadata = {
  title: "Security & Trust Center",
  description: "Encryption, HSM key management, penetration testing, isolation and AI security safeguards at ABHIBHI DEVELOPERS.",
};

const pillars = [
  { icon: Lock, title: "Cryptography", text: "TLS 1.3 with Perfect Forward Secrecy (PFS) in transit and AES-256 encryption at rest with automated key rotation." },
  { icon: KeyRound, title: "Key Management", text: "FIPS 140-2 Level 3 Hardware Security Modules (HSMs) via AWS KMS and HashiCorp Vault." },
  { icon: Server, title: "Audits & Isolation", text: "Biannual CREST-accredited penetration tests, multi-tenant VPC isolation and write-once immutable audit logs." },
  { icon: ShieldCheck, title: "Compliance Posture", text: "Engineered for SOC 2 Type II, ISO/IEC 27001 and HIPAA readiness controls." },
  { icon: Cpu, title: "AI Defenses", text: "Prompt injection and jailbreak firewall, automated PII masking (Aadhaar, PAN, SSN, Cards, Phone) and zero model training guarantee." },
  { icon: Server, title: "Micro-Sandboxes", text: "Untrusted code and previews run isolated inside Docker / gVisor micro-sandboxes with restricted egress." },
];

export default function SecurityPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><ShieldCheck size={14} /> Security &amp; Trust Center</span>
          <h1>Security engineered at every layer.</h1>
          <p>From hardware-backed encryption and isolated multi-tenant workspaces to zero-training AI safeguards, trust is built directly into the foundation of {COMPANY.brand}.</p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <Link href="/gdpr" className="btn btn-primary">GDPR compliance <ArrowUpRight size={15} /></Link>
            <Link href="/status" className="btn btn-ghost">Live service status <ArrowUpRight size={15} /></Link>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="three-col">
            {pillars.map((p) => {
              const Icon = p.icon;
              return (
                <div key={p.title} className="glass-card">
                  <div className="card-icon"><Icon size={18} /></div>
                  <h3>{p.title}</h3>
                  <p>{p.text}</p>
                </div>
              );
            })}
          </div>

          <div className="glass-card" style={{ marginTop: 24, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>Responsible disclosure &amp; abuse reporting</h3>
              <p style={{ margin: "6px 0 0" }}>
                Found a security vulnerability or suspicious activity? Report it immediately to <a href={`mailto:${COMPANY.emails.abuse}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.abuse}</a> or <a href={`mailto:${COMPANY.emails.support}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.support}</a>.
              </p>
            </div>
            <Link href="/acceptable-use-policy" className="btn btn-ghost btn-sm">Acceptable Use Policy <ArrowUpRight size={14} /></Link>
          </div>
        </div>
      </section>
    </>
  );
}

