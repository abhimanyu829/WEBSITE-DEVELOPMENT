import type { Metadata } from "next";
import { ArrowUpRight, BadgeIndianRupee, Check, HandCoins, Users } from "lucide-react";

export const metadata: Metadata = {
  title: "Affiliate program",
  description: "Earn 30% recurring commission for 12 months on every Pro subscription and 20% on Full Stack lifetime purchases you refer to ABHIBHIDEVELOPER Studio.",
};

export default function AffiliatePage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">
            <HandCoins size={14} /> Partner program
          </span>
          <h1>Share the library. Earn every month.</h1>
          <p>Designers, creators, agencies and developer educators can earn recurring commission by introducing creators to ABHIBHIDEVELOPER Studio. Applications are reviewed within two business days.</p>
          <div className="chip-row" style={{ marginTop: 22 }}>
            <a href="mailto:partners@abhihideveloper.tech?subject=Affiliate%20program%20application&body=Hi%20ABHIBHIDEVELOPER%20team%2C%0A%0AI%27d%20like%20to%20join%20the%20affiliate%20program.%0A%0AAudience%3A%20%0AWhere%20I%20will%20share%3A%20%0AWebsite%20%2F%20socials%3A%20%0A%0AThanks!" className="btn btn-primary">
              Apply by email <ArrowUpRight size={15} />
            </a>
            <a href="#tiers" className="btn btn-ghost">
              See commission tiers
            </a>
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 24 }} id="tiers">
        <div className="shell">
          <div className="pricing-grid">
            {[
              { name: "Creator", rate: "30%", note: "recurring for 12 months", desc: "For newsletter writers, YouTubers and design creators with an engaged audience.", perks: ["30% of every Pro payment for 12 months", "20% of Full Stack lifetime purchases", "60-day cookie window", "Unique coupon code for your audience"] },
              { name: "Agency", rate: "25%", note: "recurring + client margin", desc: "For studios and freelancers who build and host sites for clients on ABHIBHIDEVELOPER.", perks: ["25% recurring on referred subscriptions", "Client workspace onboarding support", "Co-branded template drop", "Priority partner manager"], highlight: true },
              { name: "Educator", rate: "35%", note: "first 3 months", desc: "For instructors and bootcamps teaching AI-assisted web design and agent workflows.", perks: ["35% on annual Pro payments", "Free Pro seats for your classroom", "MCP + Studio lesson pack", "Guest workshop slots"] },
            ].map((tier) => (
              <article key={tier.name} className={`price-card ${tier.highlight ? "highlight" : ""}`}>
                <div className="plan-name">
                  <div>
                    <p className="eyebrow" style={{ marginBottom: 8 }}>Commission tier</p>
                    <h3>{tier.name}</h3>
                  </div>
                  {tier.highlight && <span className="badge info">Best for studios</span>}
                </div>
                <p className="plan-desc">{tier.desc}</p>
                <div className="price-line">
                  <b>{tier.rate}</b>
                  <span>{tier.note}</span>
                </div>
                <ul className="plan-features" style={{ marginTop: 22 }}>
                  {tier.perks.map((perk) => (
                    <li key={perk}>
                      <Check size={14} /> {perk}
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 10 }}>
        <div className="shell">
          <div className="two-col">
            <div className="glass-card">
              <div className="card-icon">
                <Users size={18} />
              </div>
              <h3>How it works</h3>
              <ol className="prose" style={{ paddingLeft: 18, margin: "12px 0 0", fontSize: 14 }}>
                <li>Apply with your audience details and promotion plan.</li>
                <li>Get your tracking link, coupon code and a partner kit with ready-made demos.</li>
                <li>Referrals are attributed on sign-up and first paid checkout.</li>
                <li>Commissions are confirmed after the 14-day refund window and paid monthly via RazorpayX or bank transfer.</li>
              </ol>
            </div>
            <div className="glass-card">
              <div className="card-icon">
                <BadgeIndianRupee size={18} />
              </div>
              <h3>Program terms</h3>
              <p style={{ marginBottom: 12 }}>Transparent, creator-friendly terms with no minimum sales target.</p>
              <div className="chip-row">
                <span className="chip">60-day attribution window</span>
                <span className="chip">Self-referrals excluded</span>
                <span className="chip">Paid in INR</span>
                <span className="chip">GST invoice for Indian partners</span>
                <span className="chip">No brand-bidding ads</span>
              </div>
              <p style={{ marginTop: 16 }}>
                Questions before applying? Write to <a href="mailto:partners@abhihideveloper.tech" style={{ textDecoration: "underline" }}>partners@abhihideveloper.tech</a>.
              </p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
