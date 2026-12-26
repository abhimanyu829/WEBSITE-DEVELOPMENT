import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Cloud, Handshake, Megaphone, Puzzle } from "lucide-react";

export const metadata: Metadata = {
  title: "Partners",
  description: "Partner with ABHIBHI DEVELOPERS — agencies, ISVs, cloud hosts and growth ambassadors.",
};

const tracks = [
  {
    icon: Handshake,
    title: "Solution Integrators & Agencies",
    badge: "20%–25% recurring share",
    points: [
      "20%–25% recurring revenue share",
      "Dedicated Solutions Architect",
      "Unlimited sandbox environments",
      "Co-branded collateral & sales kits",
      "VIP Slack escalation channel",
    ],
  },
  {
    icon: Puzzle,
    title: "Technology & ISV Partners",
    badge: "Native MCP bridge",
    points: [
      "Featured marketplace listing",
      "Native MCP (Model Context Protocol) tool bridge",
      "Joint co-marketing campaigns",
      "Early alpha platform access",
    ],
  },
  {
    icon: Cloud,
    title: "Cloud & Infrastructure Hosts",
    badge: "24/7/365 tier-3 SLA",
    points: [
      "Enterprise white-label & managed cluster licensing",
      "Multi-tenant blueprints & Kubernetes Helm charts",
      "24/7/365 tier-3 engineering SLA",
    ],
  },
  {
    icon: Megaphone,
    title: "Affiliate & Growth Ambassadors",
    badge: "15% lifetime recurring",
    points: [
      "15% lifetime recurring commission target track",
      "60-day attribution cookie window",
      "Monthly payouts via Direct Bank Wire or UPI",
      "See current launch status on the Affiliates page",
    ],
  },
];

export default function PartnersPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><Handshake size={14} /> Partner ecosystem</span>
          <h1>Grow with ABHIBHI DEVELOPERS.</h1>
          <p>
            Whether you build client solutions, integrate developer tools, host enterprise clusters or educate creators, our partner tracks help you deliver faster and share in recurring growth.
          </p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <Link href="/contact" className="btn btn-primary">Apply to partner <ArrowUpRight size={15} /></Link>
            <Link href="/affiliates" className="btn btn-ghost">Affiliate status <ArrowUpRight size={15} /></Link>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="two-col">
            {tracks.map((track) => {
              const Icon = track.icon;
              return (
                <div key={track.title} className="glass-card" style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 18 }}>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 14 }}>
                      <div className="card-icon" style={{ margin: 0 }}><Icon size={18} /></div>
                      <span className="badge info">{track.badge}</span>
                    </div>
                    <h3>{track.title}</h3>
                    <ul className="prose" style={{ paddingLeft: 18, margin: "12px 0 0", fontSize: 13.5 }}>
                      {track.points.map((pt) => <li key={pt}>{pt}</li>)}
                    </ul>
                  </div>
                  <Link href="/contact" className="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }}>
                    Enquire for this track <ArrowUpRight size={14} />
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </>
  );
}

