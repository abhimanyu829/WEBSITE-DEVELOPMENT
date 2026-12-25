import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { ensureAgentSeed } from "@/features/agent/bootstrap";
import { NetworkPolicyPanel } from "@/components/admin/AdminAgentControls";
import { requireSecurityPagePermission } from "@/features/security/guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Network egress policies" };

export default async function AdminNetworkPoliciesPage() {
  await requirePlatformAdminPage();
  await requireSecurityPagePermission("security.policy.manage");
  await ensureAgentSeed();
  const policies = await getStore().list<Record<string, unknown>>("network_egress_policies", {}, { limit: 100 });
  return (
    <>
      <div className="admin-head"><div><h1>Network egress policies</h1><p>Default-deny sandbox network policy. Only approved package registries and endpoints are reachable; cloud metadata and private ranges are always blocked. Every policy change is audited.</p></div></div>
      <NetworkPolicyPanel policies={policies} />
    </>
  );
}
