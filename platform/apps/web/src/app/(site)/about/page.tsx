import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Building2, Globe2, HeartHandshake, Lock, MapPin, Phone, Mail, Rocket, ShieldCheck, Sparkles, Users } from "lucide-react";
import { COMPANY } from "@/lib/company";

export const metadata: Metadata = {
  title: "About Us",
  description:
    "About ABHIBHI DEVELOPERS (ABHIBHIDEVELOPERS GROUP) — founded 2024, remote-first engineering team building secure cloud orchestration and autonomous AI tools.",
};

const values = [
  { icon: HeartHandshake, title: "Customer Obsession", text: "Every workflow starts from measurable outcomes for creators, startups and enterprise teams shipping real products." },
  { icon: ShieldCheck, title: "Security & Governance", text: "Strict tenant data isolation, SOC 2 compliance posture, encrypted transport and storage, and zero third-party AI training." },
  { icon: Sparkles, title: "Developer Delight", text: "Clean interfaces, predictable contracts, fast feedback loops and zero unnecessary friction from prompt to production." },
  { icon: Globe2, title: "Global & Async First", text: "Our engineering culture is remote-first and asynchronous, empowering focused deep work across time zones." },
  { icon: Users, title: "Open Source Commitment", text: "We build transparently on modern open standards, interoperable protocols and accountable engineering practices." },
  { icon: Rocket, title: "Relentless Iteration", text: "Ship, measure, refine and harden continuously — every week improves quality, reliability and security." },
];

export default function AboutPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <div className="about-hero-grid">
            <div>
              <span className="eyebrow-pill">
                <Building2 size={14} /> Founded {COMPANY.founded} · {COMPANY.team}
              </span>
              <h1>Innovation Written in Code.</h1>
              <p>
                <strong>ABHIBHI DEVELOPERS</strong> ({COMPANY.tradeNames[3]}) builds a unified cloud orchestration layer, developer marketplace and edge runtime for creating, hosting and deploying autonomous AI agents and cinematic web experiences.
              </p>
              <div className="chip-row" style={{ marginTop: 24 }}>
                <Link href="/pricing" className="btn btn-primary">
                  Explore plans <ArrowUpRight size={15} />
                </Link>
                <Link href="/careers" className="btn btn-ghost">
                  Join our team <ArrowUpRight size={15} />
                </Link>
              </div>
            </div>

            <div className="about-logo-showcase">
              <img
                src="/brand/abhihideveloper-logo-512.png"
                alt="ABHIBHI DEVELOPERS — Innovation Written in Code"
                className="about-logo-img"
              />
            </div>
          </div>
        </div>
      </section>

      <section className="section-tight">
        <div className="shell">
          <div className="stats-strip">
            <div className="stat-tile">
              <b>{COMPANY.founded}</b>
              <span>Year founded in India</span>
            </div>
            <div className="stat-tile">
              <b>10+</b>
              <span>Global remote-first engineering team</span>
            </div>
            <div className="stat-tile">
              <b>{COMPANY.uptimeSla}</b>
              <span>Target uptime SLA on enterprise edge infrastructure</span>
            </div>
            <div className="stat-tile">
              <b>0%</b>
              <span>Customer data used for third-party AI model training</span>
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="shell">
          <div className="section-head">
            <div style={{ display: "grid", gap: 12 }}>
              <span className="eyebrow-pill">Core values</span>
              <h2>Principles that guide every release.</h2>
            </div>
            <p>Engineering discipline, customer trust and strict security governance shape every decision we make.</p>
          </div>
          <div className="three-col">
            {values.map((item) => {
              const Icon = item.icon;
              return (
                <div key={item.title} className="glass-card">
                  <div className="card-icon">
                    <Icon size={18} />
                  </div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 10 }}>
        <div className="shell">
          <div className="two-col">
            <div className="glass-card">
              <span className="eyebrow-pill" style={{ marginBottom: 16 }}>
                <Lock size={13} /> Legal Entity &amp; Disclosure
              </span>
              <h3>Registered Business Details</h3>
              <dl className="kv" style={{ marginTop: 16 }}>
                <dt>Legal Entity</dt>
                <dd>{COMPANY.legalEntity}</dd>
                <dt>Trade Names</dt>
                <dd>{COMPANY.tradeNames.join(" · ")}</dd>
                <dt>Head Office</dt>
                <dd><MapPin size={12} style={{ display: "inline", marginRight: 5 }} />{COMPANY.headOffice}</dd>
                <dt>Departmental Office</dt>
                <dd><MapPin size={12} style={{ display: "inline", marginRight: 5 }} />{COMPANY.branchOffice}</dd>
                <dt>Governing Law</dt>
                <dd>{COMPANY.governingLaw}</dd>
                <dt>Jurisdiction</dt>
                <dd>{COMPANY.jurisdiction}</dd>
              </dl>
            </div>

            <div className="glass-card">
              <span className="eyebrow-pill" style={{ marginBottom: 16 }}>
                <Mail size={13} /> Official Contact Channels
              </span>
              <h3>Reach the right desk directly</h3>
              <dl className="kv" style={{ marginTop: 16 }}>
                <dt>Business Support</dt>
                <dd><a href={`mailto:${COMPANY.emails.support}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.support}</a></dd>
                <dt>General Enquiries</dt>
                <dd><a href={`mailto:${COMPANY.emails.general}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.general}</a></dd>
                <dt>Data Protection (DPO)</dt>
                <dd><a href={`mailto:${COMPANY.emails.dpo}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.dpo}</a></dd>
                <dt>Abuse / AUP Reports</dt>
                <dd><a href={`mailto:${COMPANY.emails.abuse}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.abuse}</a></dd>
                <dt>Business Phone</dt>
                <dd><Phone size={12} style={{ display: "inline", marginRight: 5 }} /><a href={`tel:${COMPANY.phone.replace(/\s+/g, "")}`}>{COMPANY.phone}</a></dd>
                <dt>Grievance Officer</dt>
                <dd>{COMPANY.grievanceOfficer}</dd>
              </dl>
              <div className="chip-row" style={{ marginTop: 20 }}>
                <Link href="/contact" className="btn btn-primary btn-sm">Contact form <ArrowUpRight size={14} /></Link>
                <Link href="/security" className="btn btn-ghost btn-sm">Trust Center <ArrowUpRight size={14} /></Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

