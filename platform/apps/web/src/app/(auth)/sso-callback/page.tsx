import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isClerkConfigured } from "@/lib/auth";
import { SsoCallbackClient } from "@/components/auth/SsoCallbackClient";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Completing sign in" };

export default function SSOCallbackPage() {
  if (!isClerkConfigured()) redirect("/sign-in");
  return (
    <div className="glass-card" style={{ width: "min(520px, 100%)", padding: 30, textAlign: "center" }}>
      <SsoCallbackClient />
    </div>
  );
}
