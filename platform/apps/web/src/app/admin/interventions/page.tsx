import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listAdminInterventions } from "@/features/admin/finance";
import { AdminInterventions } from "@/components/admin/AdminInterventions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Interventions" };

export default async function AdminInterventionsPage() {
  await requirePlatformAdminPage();
  const interventions = await listAdminInterventions();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Interventions</h1>
          <p>An immutable record of manual operational interventions with actor, reason and metadata.</p>
        </div>
      </div>
      <AdminInterventions interventions={interventions} />
    </>
  );
}
