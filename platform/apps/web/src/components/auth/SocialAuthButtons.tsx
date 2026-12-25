"use client";

import { useState } from "react";
import { useSignIn, useSignUp } from "@clerk/nextjs/legacy";
import { Loader2 } from "lucide-react";
import { SOCIAL_AUTH_PROVIDERS, type SocialAuthStrategy } from "@/lib/auth-providers";

function errorMessage(error: unknown): string {
  const maybe = error as { errors?: Array<{ longMessage?: string; message?: string }>; message?: string };
  const first = maybe?.errors?.[0];
  return first?.longMessage ?? first?.message ?? maybe?.message ?? "Could not start social sign-in. Make sure this provider is enabled in Clerk.";
}

function GoogleIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.56c2.08-1.92 3.28-4.74 3.28-8.09z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.56-2.76c-.98.66-2.23 1.05-3.72 1.05-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.1A6.6 6.6 0 0 1 5.5 12c0-.73.12-1.43.34-2.1V7.06H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.94l3.66-2.84z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06L5.84 9.9C6.71 7.31 9.14 5.38 12 5.38z" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2.17c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.72-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.59.23 2.76.11 3.05.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.38-5.25 5.67.41.35.77 1.05.77 2.12v3.14c0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
    </svg>
  );
}

export function SocialAuthButtons({
  mode,
  redirectTo = "/dashboard",
}: {
  mode: "sign-in" | "sign-up";
  redirectTo?: string;
}) {
  const { isLoaded: signInLoaded, signIn } = useSignIn();
  const { isLoaded: signUpLoaded, signUp } = useSignUp();
  const [busy, setBusy] = useState<SocialAuthStrategy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loaded = signInLoaded && signUpLoaded;

  async function start(strategy: SocialAuthStrategy) {
    if (!loaded) return;
    setBusy(strategy);
    setError(null);
    try {
      const params = { strategy, redirectUrl: "/sso-callback", redirectUrlComplete: redirectTo };
      if (mode === "sign-in") await signIn.authenticateWithRedirect(params);
      else await signUp.authenticateWithRedirect(params);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: 10, width: "min(400px, 100%)" }}>
      {error && (
        <div className="alert error" role="alert" style={{ fontSize: 12.5 }}>
          {error}
        </div>
      )}
      {SOCIAL_AUTH_PROVIDERS.map((provider) => (
        <button
          key={provider.id}
          type="button"
          className="btn btn-ghost btn-block"
          disabled={!loaded || busy !== null}
          onClick={() => void start(provider.strategy)}
          data-social-provider={provider.id}
          style={{ justifyContent: "center", gap: 10, minHeight: 44 }}
        >
          {busy === provider.strategy ? <Loader2 size={16} className="spin" /> : provider.icon === "google" ? <GoogleIcon /> : <GitHubIcon />}
          {provider.label}
        </button>
      ))}
      <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "4px 0", color: "var(--faint)", fontSize: 12 }}>
        <span style={{ flex: 1, height: 1, background: "var(--border)" }} />
        or continue with email
        <span style={{ flex: 1, height: 1, background: "var(--border)" }} />
      </div>
    </div>
  );
}
