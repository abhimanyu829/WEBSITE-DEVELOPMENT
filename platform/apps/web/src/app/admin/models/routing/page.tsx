import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listAgentModelRouting } from "@/features/agent/model-admin";
import { AdminModelRoutingPanel } from "@/components/admin/AdminAgentControls";
import { AdminPrivacyPolicyForm } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Agent model routing" };

export default async function AdminModelRoutingPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("agent.model.manage");
  const routing = await listAgentModelRouting();
  return (
    <>
      <div className="admin-head">
        <div><h1>Agent model routing &amp; privacy</h1><p>Per-task-category model routing, capability requirements, explicit fallback and model privacy policies. The orchestrator never hardcodes a provider and never silently substitutes an incompatible model.</p></div>
      </div>
      <AdminModelRoutingPanel routing={routing} />
      <div style={{ display: "grid", gap: 12, marginTop: 18 }}>
        {routing.privacyPolicies.map((policy) => <AdminPrivacyPolicyForm key={String(policy.id)} policy={policy} />)}
      </div>
    </>
  );
}
