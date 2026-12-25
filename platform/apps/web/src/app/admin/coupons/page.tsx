import { requirePlatformAdminPage } from "@/lib/auth";
import type { Metadata } from "next";
import { listAdminCoupons } from "@/features/admin/control";
import { AdminCoupons } from "@/components/admin/AdminCoupons";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Admin - Coupons" };

export default async function AdminCouponsPage() {
  await requirePlatformAdminPage();
  const data = await listAdminCoupons();
  return (
    <>
      <div className="admin-head">
        <div>
          <h1>Coupons & campaigns</h1>
          <p>Create campaigns and coupon codes, attach rules and review redemptions. Disabling live coupons and reversing redemptions require elevated admin permission and a recorded reason.</p>
        </div>
      </div>
      <AdminCoupons campaigns={data.campaigns} coupons={data.coupons} redemptions={data.redemptions} />
    </>
  );
}
