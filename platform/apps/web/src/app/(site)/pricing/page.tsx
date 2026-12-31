import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Check } from "lucide-react";
import { getAuthContext } from "@/lib/auth";
import { PricingTable } from "@/components/PricingTable";
import { getLivePlanCatalog } from "@/features/plans/catalog";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Free, Pro and Full Stack lifetime plans for ABHIBHIDEVELOPER Studio. Prompt-edit templates, host sites, use MCP and premium admin-approved AI models. Razorpay secured checkout in INR.",
};

export default async function PricingPage({ searchParams }: { searchParams: Promise<{ upgrade?: string; from?: string }> }) {
  const params = await searchParams;
  const plans = await getLivePlanCatalog();
  let currentPlan = "free";
  try {
    const auth = await getAuthContext();
    currentPlan = auth.plan;
  } catch {
    currentPlan = "free";
  }

  return (
    <>
      <section className="page-hero" style={{ textAlign: "center" }}>
        <div className="shell" style={{ display: "grid", justifyItems: "center" }}>
          <span className="eyebrow-pill">Simple plans · cancel anytime</span>
          <h1 style={{ textAlign: "center" }}>Every layer, in one place.</h1>
          <p style={{ textAlign: "center" }}>
            Start free, upgrade when your ideas outgrow the limits. Pro unlocks premium models, MCP and live hosting. Full Stack is a one-time lifetime purchase.
          </p>
        </div>
      </section>

      {params.upgrade && (
        <div className="shell" style={{ marginBottom: 22 }}>
          <div className="alert info" style={{ maxWidth: 760, margin: "0 auto" }}>
            {params.from ? `The template “${params.from}” ` : "That template "}
            is included in a higher plan. Pick Pro or Full Stack below to unlock it instantly.
          </div>
        </div>
      )}

      <section style={{ paddingBottom: 30 }}>
        <div className="shell">
          <PricingTable currentPlan={currentPlan} plans={plans} />
        </div>
      </section>

      <section className="section" style={{ paddingTop: 46 }}>
        <div className="shell">
          <div className="two-col">
            <div className="glass-card">
              <h3>What “AI edits” means</h3>
              <p>One successful prompt that changes at least one project file counts as one AI edit. Clarifying questions that make no changes are free. Failed provider calls are never charged against your quota.</p>
              <div className="chip-row" style={{ marginTop: 16 }}>
                <span className="chip">
                  <Check size={12} /> Transparent usage meter
                </span>
                <span className="chip">Reset on the 1st of each month</span>
              </div>
            </div>
            <div className="glass-card">
              <h3>GST, invoices and payments</h3>
              <p>All prices are shown in Indian Rupees and include GST. Checkout is handled by Razorpay with UPI, cards and netbanking. Subscription renewals and one-time payments are reconciled by webhook and a scheduled job, so a dropped callback never leaves you locked out.</p>
              <div className="chip-row" style={{ marginTop: 16 }}>
                <Link href="/dashboard/billing" className="btn btn-ghost btn-sm">
                  View your billing <ArrowUpRight size={14} />
                </Link>
                <Link href="/contact" className="btn-link" style={{ fontSize: 13 }}>
                  Billing question? Talk to us →
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
