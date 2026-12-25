import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { getAdminConnectorOps } from "@/features/phase36/connector-service";
import { AdminCustomConnectors } from "@/components/admin/AdminCustomConnectors";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Custom connectors" };

export default async function AdminCustomConnectorsPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("connector.policy.manage");
  const ops = await getAdminConnectorOps(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Custom connectors</h1>
          <p>Workspace-scoped custom REST connector definitions gated by the <code>studio.connector.custom</code> entitlement and limited by the plan matrix. Request hosts must stay within the definition&apos;s allowlist.</p>
        </div>
      </div>
      <AdminCustomConnectors customConnectors={(ops.customConnectors ?? []) as Array<Record<string, unknown>>} />
    </>
  );
}
