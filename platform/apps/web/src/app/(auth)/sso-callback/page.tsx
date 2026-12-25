import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthenticateWithRedirectCallback } from "@clerk/nextjs";
import { isClerkConfigured } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Completing sign in" };

export default function SSOCallbackPage() {
  if (!isClerkConfigured()) redirect("/sign-in");
  return (
    <div className="glass-card" style={{ width: "min(520px, 100%)", padding: 30, textAlign: "center" }}>
      <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>Completing Google / GitHub authentication…</p>
      <AuthenticateWithRedirectCallback />
    </div>
  );
}
