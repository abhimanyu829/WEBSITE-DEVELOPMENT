import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Cookie policy",
  description: "How ABHIBHIDEVELOPER Studio uses cookies and local storage for authentication, security, preferences and payments.",
};

export default function CookiesPolicyPage() {
  return (
    <>
      <section className="page-hero">
        <div className="shell">
          <span className="eyebrow-pill">Legal · Last updated 22 December 2026</span>
          <h1>Cookie policy.</h1>
          <p>This policy explains the cookies and similar technologies used by ABHIBHIDEVELOPER Studio and the choices available to you.</p>
        </div>
      </section>
      <section style={{ paddingBottom: 60 }}>
        <div className="shell" style={{ maxWidth: 860 }}>
          <div className="prose">
            <h2>1. What we use</h2>
            <ul>
              <li><strong>Strictly necessary cookies</strong> — set by Clerk to keep you signed in, manage your session, protect against CSRF and remember your active organisation. The service cannot work without them.</li>
              <li><strong>Preference storage</strong> — small browser localStorage entries such as template likes and UI preferences. These never contain account secrets or payment data and can be cleared at any time from your browser settings.</li>
              <li><strong>Payment cookies</strong> — Razorpay Checkout may set cookies or local storage during a payment to prevent fraud and complete the transaction. Those technologies are governed by Razorpay&apos;s own privacy policy.</li>
            </ul>
            <h2>2. What we do not use</h2>
            <p>We do not run third-party advertising pixels, cross-site behavioural tracking or social media trackers on ABHIBHIDEVELOPER Studio. Published customer sites served from our hosting carry no platform analytics or cookies of their own.</p>
            <h2>3. Analytics</h2>
            <p>We rely on aggregated server-side request logs (IP address, route, status code, timing) for security, abuse prevention and capacity planning. These logs are rotated and are not used to build advertising profiles.</p>
            <h2>4. Managing cookies</h2>
            <p>You can block or delete cookies in your browser. Blocking strictly necessary cookies will prevent sign-in, checkout and workspace actions from working. To withdraw consent for optional technologies or request deletion of your account data, email <a href="mailto:privacy@abhihideveloper.tech" style={{ textDecoration: "underline" }}>privacy@abhihideveloper.tech</a>.</p>
            <h2>5. Contact</h2>
            <p>Questions about this policy can be sent to <a href="mailto:privacy@abhihideveloper.tech" style={{ textDecoration: "underline" }}>privacy@abhihideveloper.tech</a> or through our <Link href="/contact" style={{ textDecoration: "underline" }}>contact page</Link>.</p>
          </div>
        </div>
      </section>
    </>
  );
}
