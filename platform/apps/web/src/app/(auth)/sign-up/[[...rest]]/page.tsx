import type { Metadata } from "next";
import Link from "next/link";
import { SignUp } from "@clerk/nextjs";
import { Check, Sparkles } from "lucide-react";
import { isClerkConfigured } from "@/lib/auth";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { SocialAuthButtons } from "@/components/auth/SocialAuthButtons";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Create account" };

export default async function SignUpPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const redirectTo = sanitizeRedirectPath(params.redirect_url);
  if (isClerkConfigured()) {
    return (
      <div className="glass-card" style={{ width: "min(620px, 100%)", padding: 30, display: "grid", justifyItems: "center", gap: 16 }}>
        <div style={{ textAlign: "center" }}>
          <span className="eyebrow-pill" style={{ marginBottom: 12 }}>
            <Sparkles size={14} /> Create your account
          </span>
          <h1 style={{ margin: "6px 0 6px", fontSize: 32, fontWeight: 400, letterSpacing: "-0.04em", lineHeight: 1.05 }}>Start building with ABHIBHIDEVELOPER</h1>
          <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>Sign up with Google or GitHub, or create an account with email.</p>
        </div>
        <SocialAuthButtons mode="sign-up" redirectTo={redirectTo} />
        <div style={{ width: "min(400px, 100%)" }}>
          <SignUp fallbackRedirectUrl={redirectTo} />
        </div>
        <p className="muted" style={{ fontSize: 13 }}>
          Already have an account? <Link href="/sign-in" style={{ textDecoration: "underline" }}>Sign in</Link>
        </p>
      </div>
    );
  }
  return (
    <div className="glass-card" style={{ width: "min(520px, 100%)", padding: 34 }}>
      <span className="eyebrow-pill" style={{ marginBottom: 18 }}>
        <Sparkles size={14} /> Authentication required
      </span>
      <h1 style={{ margin: 0, fontSize: 38, fontWeight: 400, letterSpacing: "-0.05em", lineHeight: 1 }}>Create an account to continue.</h1>
      <p className="muted" style={{ margin: "16px 0 18px", lineHeight: 1.6 }}>
        Google and GitHub sign-up require Clerk authentication to be configured on this server. Anonymous demo access to the dashboard is disabled: no one can enter the dashboard, admin panel or Studio without being signed in.
      </p>
      <div style={{ display: "grid", gap: 8, marginBottom: 20 }}>
        {["Google OAuth sign-up and sign-in", "GitHub OAuth sign-up and sign-in", "Strict session gate on dashboard, admin and Studio routes"].map((item) => (
          <div key={item} style={{ display: "flex", gap: 9, alignItems: "flex-start", fontSize: 13.5, color: "#d2d2d2" }}>
            <Check size={15} style={{ color: "#cbd5ff", marginTop: 2 }} />
            {item}
          </div>
        ))}
      </div>
      <div className="alert info" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
        Set <code>NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code>, <code>CLERK_SECRET_KEY</code> and <code>CLERK_WEBHOOK_SIGNING_SECRET</code>, then enable Google and GitHub in Clerk Dashboard → Social connections and set redirect URLs to <code>/sso-callback</code>.
      </div>
      <div style={{ display: "grid", gap: 10, marginTop: 18 }}>
        <Link href="/" className="btn btn-ghost btn-block">Back to home</Link>
        <Link href="/templates" className="btn btn-ghost btn-block">Browse templates</Link>
      </div>
    </div>
  );
}
