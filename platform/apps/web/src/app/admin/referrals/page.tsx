import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { getAdminReferralOverview } from "@/features/admin/control";
import { AdminReferrals } from "@/components/admin/AdminReferrals";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Referrals" };

export default async function AdminReferralsPage() {
  await requirePlatformAdminPage();
  const overview = await getAdminReferralOverview();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Referrals & fraud review</h1>
          <p>Program configuration, risky conversion queue, disputes and reward payouts. Fraud decisions, dispute resolutions, reward reversals and payout marking require elevated permission and reasons.</p>
        </div>
      </div>
      <AdminReferrals
        programs={overview.programs}
        rules={overview.rules}
        conversions={overview.conversions}
        rewards={overview.rewards}
        fraudQueue={overview.fraudQueue}
        disputes={overview.disputes}
      />
    </>
  );
}
