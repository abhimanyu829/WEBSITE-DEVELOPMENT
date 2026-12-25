import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { requireSecurityPagePermission } from "@/features/security/guard";
import { getAdminConnectorOps } from "@/features/phase36/connector-service";
import { AdminConnectorCatalog } from "@/components/admin/AdminConnectorCatalog";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Connector catalog" };

export default async function AdminConnectorCatalogPage() {
  await requirePlatformAdminPage();
  const auth = await requireSecurityPagePermission("security.policy.manage");
  const ops = await getAdminConnectorOps(auth);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Connector catalog &amp; accounts</h1>
          <p>Providers appear as available only when a real adapter, auth flow, connection test and documented operation exist. Credentials live in the AES-256-GCM vault; accounts expose only a capability handle to agents.</p>
        </div>
      </div>
      <AdminConnectorCatalog
        catalog={(ops.catalog ?? []) as Array<Record<string, unknown>>}
        accounts={(ops.accounts ?? []) as Array<Record<string, unknown>>}
        events={(ops.events ?? []) as Array<Record<string, unknown>>}
        vault={(ops.vault ?? {}) as Record<string, unknown>}
      />
    </>
  );
}
