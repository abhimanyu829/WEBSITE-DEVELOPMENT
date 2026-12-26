import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Info, Megaphone } from "lucide-react";

export const metadata: Metadata = {
  title: "Affiliate Program",
  description: "Current status of the ABHIBHI DEVELOPERS affiliate program — pre-launch interest registration.",
};

export default function AffiliatesPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><Megaphone size={14} /> Pre-launch status</span>
          <h1>Affiliate Program</h1>
          <p>
            Our public affiliate program is currently <strong>not yet open</strong>. You can register early interest and we will notify you once official program terms and tracking links launch.
          </p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 16 }}>
        <div className="shell" style={{ maxWidth: 880 }}>
          <div className="alert info" style={{ marginBottom: 24 }}>
            <Info size={16} />
            <span>
              <strong>Important disclosure:</strong> There is currently no active public affiliate program, no public referral links, and no published commission rates or payout schedules. Submitting an interest enquiry does not create any contractual entitlement.
            </span>
          </div>

          <div className="glass-card" style={{ display: "grid", gap: 18 }}>
            <h3>What to expect when it launches</h3>
            <ul className="prose" style={{ paddingLeft: 18, margin: 0, fontSize: 14 }}>
              <li>Transparent published commission structure and attribution window</li>
              <li>Self-service affiliate dashboard with real-time conversion tracking</li>
              <li>Monthly payout schedule with compliant invoicing and verification</li>
              <li>Official brand kit and approved promotional guidelines</li>
            </ul>
            <div className="chip-row" style={{ marginTop: 8 }}>
              <Link href="/contact" className="btn btn-primary">
                Register interest <ArrowUpRight size={15} />
              </Link>
              <Link href="/partners" className="btn btn-ghost">
                Explore partner tracks <ArrowUpRight size={15} />
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

