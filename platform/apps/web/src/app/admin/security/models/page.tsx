import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { listAgentModelRouting } from "@/features/agent/model-admin";
import { AdminModelRoutingPanel, AdminPrivacyPolicyForm } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Security models" };

export default async function AdminSecurityModelsPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("agent.model.manage");
  const routing = await listAgentModelRouting();
  return (
    <>
      <div className="admin-head">
        <div><h1>Agent models &amp; privacy</h1><p>Security view of per-task model routing, capability requirements, fallback policies and privacy controls. <Link href="/admin/models/routing" style={{ textDecoration: "underline" }}>Open routing editor</Link></p></div>
      </div>
      <AdminModelRoutingPanel routing={routing} />
      <div style={{ display: "grid", gap: 12, marginTop: 18 }}>
        {routing.privacyPolicies.map((policy) => <AdminPrivacyPolicyForm key={String(policy.id)} policy={policy} />)}
      </div>
    </>
  );
}
