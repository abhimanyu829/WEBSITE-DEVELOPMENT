import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Building2 } from "lucide-react";
import { CreateOrganization } from "@clerk/nextjs";
import { isClerkConfigured, requireStrictAuthContext } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Create your workspace" };

export default async function OrganizationOnboardingPage() {
  if (isClerkConfigured()) {
    try {
      await requireStrictAuthContext();
    } catch {
      redirect("/sign-in?redirect_url=%2Fonboarding%2Forganization");
    }
    return (
      <div style={{ display: "grid", justifyItems: "center", gap: 16 }}>
        <div style={{ textAlign: "center", maxWidth: 520 }}>
          <span className="eyebrow-pill" style={{ marginBottom: 14 }}>
            <Building2 size={14} /> Workspace onboarding
          </span>
          <h1 style={{ margin: "8px 0 10px", fontSize: 34, fontWeight: 400, letterSpacing: "-0.05em" }}>Create your organization</h1>
          <p className="muted" style={{ margin: 0, lineHeight: 1.6 }}>Organizations are the tenant boundary: projects, templates, billing, MCP keys and audit logs all belong to one workspace.</p>
        </div>
        <CreateOrganization afterCreateOrganizationUrl="/dashboard" skipInvitationScreen />
      </div>
    );
  }
  return (
    <div className="glass-card" style={{ width: "min(520px, 100%)", padding: 34 }}>
      <span className="eyebrow-pill" style={{ marginBottom: 18 }}>
        <Building2 size={14} /> Authentication required
      </span>
      <h1 style={{ margin: 0, fontSize: 36, fontWeight: 400, letterSpacing: "-0.05em", lineHeight: 1 }}>Sign in to continue.</h1>
      <p className="muted" style={{ margin: "16px 0 22px", lineHeight: 1.6 }}>
        Workspace onboarding and the dashboard require a signed-in account. Configure Clerk keys and enable Google and GitHub social connections to create your workspace.
      </p>
    </div>
  );
}
