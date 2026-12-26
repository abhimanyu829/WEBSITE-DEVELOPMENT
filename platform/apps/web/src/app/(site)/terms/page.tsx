import type { Metadata } from "next";
import Link from "next/link";
import { FileText } from "lucide-react";
import { COMPANY } from "@/lib/company";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "Terms of Service and Platform Terms Addendum for ABHIBHI DEVELOPERS (Version 2.4).",
};

const nav = [
  ["acceptance", "Acceptance"],
  ["service", "Service & API"],
  ["conduct", "Conduct & AI rules"],
  ["billing", "Billing & subscriptions"],
  ["ip", "IP & output rights"],
  ["liability", "Liability & SLA"],
  ["termination", "Termination"],
  ["addendum", "Platform Terms Addendum"],
];

export default function TermsPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill"><FileText size={14} /> {COMPANY.policyVersion} · Updated {COMPANY.policyUpdated}</span>
          <h1>Terms of Service</h1>
          <p>These Terms govern your access to and use of ABHIBHI DEVELOPERS ({COMPANY.tradeNames[3]}) products, websites, APIs and AI tooling.</p>
        </div>
      </section>

      <section style={{ paddingBottom: 72 }}>
        <div className="shell docs-layout">
          <aside className="docs-nav" aria-label="Terms sections">
            {nav.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
          </aside>

          <div className="prose">
            <h2 id="acceptance">1. Acceptance of Terms</h2>
            <p>By creating an account, purchasing a plan, or using any service operated by <strong>{COMPANY.legalEntity}</strong> (operating under trade names {COMPANY.tradeNames.join(", ")}), you agree to be bound by these Terms, our <Link href="/privacy" style={{ textDecoration: "underline" }}>Privacy Policy</Link>, <Link href="/acceptable-use-policy" style={{ textDecoration: "underline" }}>Acceptable Use Policy</Link>, and <Link href="/refund-policy" style={{ textDecoration: "underline" }}>Refund Policy</Link>.</p>

            <h2 id="service">2. Description of Service &amp; API</h2>
            <p>We provide a cloud-based website and application creation platform, template marketplace, AI editing workflows, hosting tools and developer APIs/MCP integrations. Features vary by plan tier and may evolve over time with reasonable notice for material changes.</p>

            <h2 id="conduct">3. User Conduct &amp; AI Usage Rules</h2>
            <ul>
              <li>You are responsible for keeping your credentials, access tokens and workspace roles secure.</li>
              <li>You must comply with our <Link href="/acceptable-use-policy" style={{ textDecoration: "underline" }}>Acceptable Use Policy</Link> and applicable laws.</li>
              <li>AI-generated outputs require human review and verification before being relied upon in production, legal, medical, financial or high-stakes contexts.</li>
            </ul>

            <h2 id="billing">4. Billing, Subscriptions &amp; Marketplace</h2>
            <ul>
              <li>Payments are processed securely via PCI-DSS compliant providers (<strong>Razorpay</strong> / <strong>Stripe</strong>).</li>
              <li>Subscriptions renew automatically unless cancelled before the next billing cycle.</li>
              <li>Applicable taxes (including GST where required) are calculated and invoiced according to your verified billing profile.</li>
              <li>Refund eligibility is governed by our <Link href="/refund-policy" style={{ textDecoration: "underline" }}>Refund Policy</Link>.</li>
            </ul>

            <h2 id="ip">5. Intellectual Property &amp; Output Rights</h2>
            <ul>
              <li><strong>Customer Content &amp; Outputs:</strong> Customers retain full ownership of uploaded data, project assets and AI agent outputs created in their workspace.</li>
              <li><strong>Platform Rights:</strong> NexusAI / ABHIBHI DEVELOPERS retains all rights to the platform codebase, architecture, design system, templates infrastructure and branding.</li>
            </ul>

            <h2 id="liability">6. Limitation of Liability &amp; SLA</h2>
            <p>Services are provided &ldquo;as is&rdquo; except where expressly agreed in writing. A <strong>99.9% uptime SLA</strong> applies solely to qualified Enterprise Plan customers under an executed agreement. To the maximum extent permitted by law, aggregate liability is limited to fees paid by you in the twelve (12) months preceding the claim.</p>

            <h2 id="termination">7. Account Termination &amp; Governance</h2>
            <p>You may cancel or close your workspace at any time. We may suspend or terminate access for material violations, security threats, unpaid balances or unlawful activity, while preserving records required by law.</p>

            <h2 id="addendum">8. Platform Terms Addendum (Effective {COMPANY.effectiveDateAddendum})</h2>
            <p>The following 23-clause commercial addendum supplements the Terms above:</p>
            <ol>
              <li><strong>Digital Marketplace Scope:</strong> Covers digital templates, SaaS plans, AI tools, cloud deployments and managed engineering services.</li>
              <li><strong>Sole Proprietorship Disclosure:</strong> Operated by {COMPANY.legalEntity}.</li>
              <li><strong>Trade Names:</strong> Applies across {COMPANY.tradeNames.join(", ")}.</li>
              <li><strong>Quotations &amp; Custom Work:</strong> Custom quotes remain valid for the stated period and require written confirmation.</li>
              <li><strong>Pricing &amp; Taxes:</strong> Listed prices include or specify applicable GST/taxes before checkout confirmation.</li>
              <li><strong>Payment Processing:</strong> Transactions complete only upon verified gateway settlement.</li>
              <li><strong>Digital Delivery:</strong> Software entitlements, templates and hosted services are delivered electronically upon activation.</li>
              <li><strong>Subscription Cancellation vs. Refunds:</strong> Cancelling stops future renewals; past charges follow the Refund Policy.</li>
              <li><strong>Usage Quotas &amp; Fair Use:</strong> Plans carry defined edit, project, deployment and API rate allowances.</li>
              <li><strong>AI Output Human Oversight:</strong> You remain solely responsible for reviewing AI outputs before publishing or acting on them.</li>
              <li><strong>Third-Party Dependencies:</strong> Hosting, auth, email, payment and AI model providers operate under their own uptime and terms.</li>
              <li><strong>Service Modifications:</strong> We may improve, deprecate or replace features to maintain security and reliability.</li>
              <li><strong>Data Backups &amp; Export:</strong> Maintain independent copies of critical business content alongside platform versioning.</li>
              <li><strong>Security Cooperation:</strong> Report suspected vulnerabilities or unauthorized access promptly to <a href={`mailto:${COMPANY.emails.support}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.support}</a>.</li>
              <li><strong>Confidentiality:</strong> Both parties protect non-public business and technical information shared under an engagement.</li>
              <li><strong>Acceptable Use Enforcement:</strong> Abuse, spam, malware or evasion results in immediate suspension.</li>
              <li><strong>Indemnification:</strong> You indemnify the proprietor against claims arising from unlawful content or misuse of your published sites.</li>
              <li><strong>Force Majeure:</strong> Neither party is liable for delays caused by events beyond reasonable control.</li>
              <li><strong>Severability:</strong> If any clause is unenforceable, remaining clauses stay in full force.</li>
              <li><strong>Assignment:</strong> You may not transfer obligations without prior written consent.</li>
              <li><strong>Entire Agreement:</strong> These Terms, Addenda and applicable Order Forms constitute the complete agreement.</li>
              <li><strong>Governing Law:</strong> Governed exclusively by the <strong>{COMPANY.governingLaw}</strong>.</li>
              <li><strong>Exclusive Jurisdiction:</strong> All disputes are subject exclusively to the <strong>{COMPANY.jurisdiction}</strong>.</li>
            </ol>

            <div className="glass-card" style={{ marginTop: 24 }}>
              <h3 style={{ marginTop: 0 }}>Contact &amp; Legal Notices</h3>
              <p style={{ marginBottom: 0 }}>
                {COMPANY.legalEntity} · Head Office: {COMPANY.headOffice} · Departmental Office: {COMPANY.branchOffice} · Email: <a href={`mailto:${COMPANY.emails.support}`} style={{ textDecoration: "underline" }}>{COMPANY.emails.support}</a> · Phone: {COMPANY.phone}
              </p>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

