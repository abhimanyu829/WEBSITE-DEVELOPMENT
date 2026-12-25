import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listOrgRedemptions, listPublicCoupons } from "@/features/coupons/coupons";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const [coupons, redemptions] = await Promise.all([listPublicCoupons(), listOrgRedemptions(auth.orgId, 100)]);
    return jsonOk({ coupons, redemptions });
  } catch (error) {
    return handleApiError(error);
  }
}
