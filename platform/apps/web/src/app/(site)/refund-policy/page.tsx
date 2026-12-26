import type { Metadata } from "next";
import Link from "next/link";
import { ReceiptIndianRupee, ShieldAlert } from "lucide-react";
import { COMPANY } from "@/lib/company";

export const metadata: Metadata = {
  title: "Refund Policy",
  description: "Transparent category-wise refund rules and statutory consumer rights disclosure for ABHIBHI DEVELOPERS.",
};

const rules = [
  ["SaaS Products / Automation Services / Cloud & Deployment", "Refundable within 24 hours if not activated, executed or provisioned."],
  ["AI Tools", "24-hour pre-use cancellation window; non-refundable once tokens or compute are consumed."],
  ["AI Agents", "Refundable prior to deployment or API key generation."],
  ["AI Model Development / Websites & Landing Pages", "Non-refundable once GPU/training or wireframes, code or domain binding begins."],
  ["APIs & Credit Top-ups / Digital Products & Code", "Strictly non-refundable once issued, revealed or downloaded."],
  ["Enterprise Services", "Governed by the executed Master Services Agreement (MSA) or Statement of Work (SOW)."],
];

export default function RefundPolicyPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><ReceiptIndianRupee size={14} /> Updated {COMPANY.policyUpdated}</span>
          <h1>Refund Policy</h1>
          <p>Clear, category-specific cancellation and refund eligibility across subscriptions, AI compute, digital products and custom services.</p>
        </div>
      </section>

      <section className="section" style={{ paddingTop: 20 }}>
        <div className="shell">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th style={{ width: 340 }}>Category</th>
                  <th>Refund Eligibility</th>
                </tr>
              </thead>
              <tbody>
                {rules.map(([category, rule]) => (
                  <tr key={category}>
                    <td><strong style={{ color: "#f4f4f5" }}>{category}</strong></td>
                    <td style={{ color: "#c9c9c9", lineHeight: 1.55 }}>{rule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="alert info" style={{ marginTop: 24 }}>
            <ShieldAlert size={16} />
            <span>
              <strong>Statutory Consumer Rights Addendum:</strong> Mandatory consumer protection rights under applicable law override any blanket non-refundable clause. Failed, stuck or duplicate payments are always investigated separately and reversed when confirmed.
            </span>
          </div>

          <div className="glass-card" style={{ marginTop: 24 }}>
            <h3>How to request a refund or payment review</h3>
            <p style={{ marginBottom: 0 }}>
              Email <a href={`mailto:${COMPANY.emails.support}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.support}</a> with your registered email, payment/invoice ID and purchase date — or open a ticket in <Link href="/dashboard/support" style={{ textDecoration: "underline" }}>Dashboard → Support</Link>.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}

