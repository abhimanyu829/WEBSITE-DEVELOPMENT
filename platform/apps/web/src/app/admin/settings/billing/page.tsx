import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getStore } from "@getlayers/db";
import { getCompanyBillingSettings } from "@getlayers/invoicing";
import { requirePlatformAdminPage } from "@/lib/auth";
import { hasSecurityPermission } from "@/lib/security-permissions";
import { CompanyBillingSettingsForm } from "@/components/admin/CompanyBillingSettingsForm";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin — Billing settings" };

export default async function AdminBillingSettingsPage() {
  const auth = await requirePlatformAdminPage();
  if (!hasSecurityPermission(auth, "billing.company.manage") && !hasSecurityPermission(auth, "invoices.manage")) notFound();
  const settings = await getCompanyBillingSettings(getStore() as never);
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Company billing settings</h1>
          <p>Seller legal details printed on GST invoices. Changes apply to future invoices only; issued invoice snapshots and line items remain immutable.</p>
        </div>
      </div>
      <CompanyBillingSettingsForm initial={settings} />
    </>
  );
}
