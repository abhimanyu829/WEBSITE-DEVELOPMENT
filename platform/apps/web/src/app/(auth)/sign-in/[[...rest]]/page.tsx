import type { Metadata } from "next";
import Link from "next/link";
import { SignIn } from "@clerk/nextjs";
import { Sparkles } from "lucide-react";
import { isClerkConfigured } from "@/lib/auth";
import { sanitizeRedirectPath } from "@/lib/safe-redirect";
import { SocialAuthButtons } from "@/components/auth/SocialAuthButtons";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const redirectTo = sanitizeRedirectPath(params.redirect_url);
  if (isClerkConfigured()) {
    return (
      <div className="glass-card" style={{ width: "min(620px, 100%)", padding: 30, display: "grid", justifyItems: "center", gap: 16 }}>
        <div style={{ textAlign: "center" }}>
          <span className="eyebrow-pill" style={{ marginBottom: 12 }}>
            <Sparkles size={14} /> Secure sign in
          </span>
          <h1 style={{ margin: "6px 0 6px", fontSize: 32, fontWeight: 400, letterSpacing: "-0.04em", lineHeight: 1.05 }}>Sign in to ABHIBHIDEVELOPER</h1>
          <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>Continue with Google or GitHub, or use your Clerk email sign-in.</p>
        </div>
        <SocialAuthButtons mode="sign-in" redirectTo={redirectTo} />
        <div style={{ width: "min(400px, 100%)" }}>
          <SignIn fallbackRedirectUrl={redirectTo} />
        </div>
        <p className="muted" style={{ fontSize: 13 }}>
          New to ABHIBHIDEVELOPER? <Link href="/sign-up" style={{ textDecoration: "underline" }}>Create an account</Link>
        </p>
      </div>
    );
  }
  return (
    <div className="glass-card" style={{ width: "min(520px, 100%)", padding: 34 }}>
      <span className="eyebrow-pill" style={{ marginBottom: 18 }}>
        <Sparkles size={14} /> Authentication required
      </span>
      <h1 style={{ margin: 0, fontSize: 38, fontWeight: 400, letterSpacing: "-0.05em", lineHeight: 1 }}>Sign in to continue.</h1>
      <p className="muted" style={{ margin: "16px 0 22px", lineHeight: 1.6 }}>
        The dashboard, admin panel and Studio require an authenticated account. Configure Clerk keys on the server and enable Google and GitHub in the Clerk Dashboard to allow social sign-in and sign-up.
      </p>
      <div className="alert info" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
        Required server variables: <code>NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY</code>, <code>CLERK_SECRET_KEY</code>, <code>CLERK_WEBHOOK_SIGNING_SECRET</code>.
        <br />
        In Clerk Dashboard → User &amp; Authentication → Social connections, enable <strong>Google</strong> and <strong>GitHub</strong>, then set redirect URLs to <code>/sso-callback</code>.
      </div>
      <div style={{ display: "grid", gap: 10, marginTop: 18 }}>
        <Link href="/" className="btn btn-ghost btn-block">Back to home</Link>
        <Link href="/templates" className="btn btn-ghost btn-block">Browse templates</Link>
      </div>
    </div>
  );
}
