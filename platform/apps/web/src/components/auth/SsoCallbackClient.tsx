"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AuthenticateWithRedirectCallback, useAuth } from "@clerk/nextjs";
import { Loader2 } from "lucide-react";

export function SsoCallbackClient() {
  const { isLoaded, isSignedIn } = useAuth();
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    if (isLoaded && isSignedIn) {
      window.location.replace("/dashboard");
    }
  }, [isLoaded, isSignedIn]);

  useEffect(() => {
    const timer = window.setTimeout(() => setStalled(true), 6000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div style={{ display: "grid", justifyItems: "center", gap: 14 }}>
      <Loader2 size={20} className="spin" aria-hidden="true" />
      <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
        Completing Google / GitHub authentication…
      </p>
      <AuthenticateWithRedirectCallback
        signInUrl="/sign-in"
        signUpUrl="/sign-up"
        signInFallbackRedirectUrl="/dashboard"
        signUpFallbackRedirectUrl="/dashboard"
        continueSignUpUrl="/sign-up"
      />
      {stalled && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "center", marginTop: 6 }}>
          <Link href="/dashboard" className="btn btn-primary btn-sm">
            Continue to dashboard
          </Link>
          <Link href="/sign-in" className="btn btn-ghost btn-sm">
            Back to sign in
          </Link>
        </div>
      )}
    </div>
  );
}

