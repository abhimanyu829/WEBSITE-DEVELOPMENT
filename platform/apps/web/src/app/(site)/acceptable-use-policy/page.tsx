import type { Metadata } from "next";
import { AlertTriangle, Ban, Gauge, Mail } from "lucide-react";
import { COMPANY } from "@/lib/company";

export const metadata: Metadata = {
  title: "Acceptable Use Policy",
  description: "2026/2027 Acceptable Use Policy, fair-use limits and abuse reporting for ABHIBHI DEVELOPERS.",
};

const prohibitions = [
  "Cyberattacks, DDoS campaigns, malware distribution or network disruption",
  "Unauthorized access attempts, exploitation, probing or reverse-engineering",
  "Spam, phishing or mass unsolicited outreach violating Resend / Twilio / CAN-SPAM / Indian DLT rules",
  "Deceptive impersonation, financial fraud or unlawful harvesting of credentials",
  "Harmful synthetic media, non-consensual content or abusive deepfakes",
  "Unlicensed high-stakes medical, legal or financial AI decisions without qualified human-in-the-loop oversight",
];

export default function AcceptableUsePolicyPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><AlertTriangle size={14} /> 2026/2027 Policy Baseline</span>
          <h1>Acceptable Use Policy</h1>
          <p>Rules designed to keep {COMPANY.brand} safe, reliable and compliant for every creator, team and customer.</p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="two-col">
            <div className="glass-card">
              <div className="card-icon"><Ban size={18} /></div>
              <h3>Prohibited Activities</h3>
              <ul className="prose" style={{ paddingLeft: 18, margin: "12px 0 0", fontSize: 13.5 }}>
                {prohibitions.map((item) => <li key={item}>{item}</li>)}
              </ul>
            </div>

            <div style={{ display: "grid", gap: 18, alignContent: "start" }}>
              <div className="glass-card">
                <div className="card-icon"><Gauge size={18} /></div>
                <h3>Fair Use Limits</h3>
                <ul className="prose" style={{ paddingLeft: 18, margin: "12px 0 0", fontSize: 13.5 }}>
                  <li>API rate limits with standard <code>HTTP 429</code> backoff enforcement</li>
                  <li>AI token and compute circuit-breakers to prevent runaway jobs</li>
                  <li>Fair database, bandwidth and file storage quotas per plan tier</li>
                </ul>
              </div>

              <div className="glass-card">
                <div className="card-icon"><Mail size={18} /></div>
                <h3>Abuse Reporting</h3>
                <p style={{ marginBottom: 0 }}>
                  Report violations, spam, phishing or malicious content to <a href={`mailto:${COMPANY.emails.abuse}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.abuse}</a> with supporting URLs or timestamps. Confirmed severe violations may result in immediate suspension.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
