import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getStore } from "@getlayers/db";
import { getFinanceReport } from "@/features/admin/finance";
import { AdminFinance } from "@/components/admin/AdminFinance";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Finance" };

export default async function AdminFinancePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  await requirePlatformAdminPage();
  const params = await searchParams;
  const report = await getFinanceReport({ from: params.from ?? null, to: params.to ?? null });
  const latest = await getStore().getOne<Record<string, unknown>>("system_settings", { key: "finance_reconciliation_latest" });
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Finance</h1>
          <p>Revenue and monetization reports reconciled to ledger, payment, invoice, coupon and reward rows.</p>
        </div>
      </div>
      <AdminFinance
        report={report}
        latestReconciliation={(latest?.value ?? null) as Parameters<typeof AdminFinance>[0]["latestReconciliation"]}
        from={params.from ?? report.from}
        to={params.to ?? report.to}
      />
    </>
  );
}
