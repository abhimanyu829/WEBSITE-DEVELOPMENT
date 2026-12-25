import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listSandboxProviders } from "@/features/production-upgrade/sandbox-adapters";
import { AdminSandboxProviders } from "@/components/admin/AdminSandboxProviders";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Sandbox Providers" };

export default async function AdminSandboxProvidersPage() {
  await requirePlatformAdminPage();
  const data = await listSandboxProviders();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Sandbox Providers</h1>
          <p>E2B, Daytona, Modal and self-hosted gVisor adapters. Credentials stay in .env; this panel only shows configured / not configured presence and health.</p>
        </div>
      </div>
      <div className="alert" style={{ marginBottom: 14 }}>Healthy enabled adapters are routed only when the Remote VM target is ticked and the workspace plan allows it. Down or disabled adapters are excluded from routing.</div>
      <AdminSandboxProviders adapters={data.adapters as Array<Record<string, unknown>>} />
    </>
  );
}
