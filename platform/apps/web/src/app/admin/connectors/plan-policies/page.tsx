import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { listAdminPlanPolicies } from "@/features/phase36/connector-service";
import { AdminPlanPolicies } from "@/components/admin/AdminPlanPolicies";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Connector plan policies" };

export default async function AdminConnectorPlanPoliciesPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("security.policy.manage");
  const result = await listAdminPlanPolicies(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Connector &amp; plan policies</h1>
          <p>Admin-editable plan matrix seeded for Free, Starter, Pro, Plus (business alias) and Enterprise: agent access, premium skills/prompts, connector counts, chat connectors, custom connectors and max iterations/concurrent agents. Changes invalidate the policy cache immediately (≤60s effective).</p>
        </div>
      </div>
      <AdminPlanPolicies
        matrix={(result.matrix ?? []) as unknown as Array<import("@/components/admin/AdminPlanPolicies").MatrixRow>}
        featureFlags={(result.featureFlags ?? []) as Array<Record<string, unknown>>}
        alias={(result.alias ?? { plus: "business" }) as Record<string, string>}
      />
    </>
  );
}
