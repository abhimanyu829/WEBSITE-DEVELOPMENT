import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Briefcase, Globe2, HeartPulse, Laptop, Sparkles, TrendingUp, CalendarCheck } from "lucide-react";

export const metadata: Metadata = {
  title: "Careers",
  description: "Join ABHIBHI DEVELOPERS — 100% remote-first, async engineering and product roles building autonomous AI infrastructure.",
};

const perks = [
  { icon: HeartPulse, title: "Comprehensive Health", text: "Medical coverage designed to keep you and your family protected." },
  { icon: Laptop, title: "Flagship Hardware", text: "M-series MacBook Pro, 4K display and a dedicated home office stipend." },
  { icon: TrendingUp, title: "Equity & Ownership", text: "Meaningful equity/stock options so everyone shares in long-term upside." },
  { icon: CalendarCheck, title: "Unlimited PTO", text: "Flexible rest with a mandatory 3-week annual minimum so teams actually recharge." },
];

const roles = [
  { title: "Senior AI Infrastructure Engineer", dept: "Engineering", location: "Remote · Global", type: "Full-time" },
  { title: "Product Manager, Autonomous Agents", dept: "Product", location: "Remote · Global", type: "Full-time" },
  { title: "Enterprise Account Executive", dept: "Sales", location: "Remote · US / EU / India", type: "Full-time" },
  { title: "Developer Advocate & Technical Writer", dept: "DevRel", location: "Remote · Global", type: "Full-time" },
  { title: "Full-Stack Next.js / TypeScript Engineer", dept: "Engineering", location: "Remote · Global", type: "Full-time" },
];

export default function CareersPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <Globe2 size={14} /> 100% Remote-First · Async Culture
          </span>
          <h1>Build the infrastructure behind autonomous software.</h1>
          <p>
            We are a focused, high-trust remote team working asynchronously across time zones. If you care deeply about clean engineering, security and developer experience, we would love to meet you.
          </p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="four-col">
            {perks.map((perk) => {
              const Icon = perk.icon;
              return (
                <div key={perk.title} className="glass-card">
                  <div className="card-icon"><Icon size={18} /></div>
                  <h3>{perk.title}</h3>
                  <p>{perk.text}</p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 10 }}>
        <div className="shell">
          <div className="section-head">
            <div style={{ display: "grid", gap: 12 }}>
              <span className="eyebrow-pill"><Briefcase size={13} /> Open positions</span>
              <h2>Join our team</h2>
            </div>
            <p>All roles are remote-first and full-time.</p>
          </div>
          <div style={{ display: "grid", gap: 12 }}>
            {roles.map((role) => (
              <div key={role.title} className="glass-card" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
                <div style={{ display: "grid", gap: 6 }}>
                  <h3 style={{ margin: 0 }}>{role.title}</h3>
                  <div className="chip-row">
                    <span className="badge">{role.dept}</span>
                    <span className="badge">{role.location}</span>
                    <span className="badge info">{role.type}</span>
                  </div>
                </div>
                <Link href="/contact" className="btn btn-primary btn-sm">
                  Apply now <ArrowUpRight size={14} />
                </Link>
              </div>
            ))}
          </div>

          <div className="glass-card" style={{ marginTop: 24, display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <Sparkles size={18} style={{ color: "#e5c17d" }} />
              <span>Don&apos;t see your exact role? Send us a note with work you&apos;re proud of.</span>
            </div>
            <Link href="/contact" className="btn btn-ghost btn-sm">Get in touch <ArrowUpRight size={14} /></Link>
          </div>
        </div>
      </section>
    </>
  );
}

