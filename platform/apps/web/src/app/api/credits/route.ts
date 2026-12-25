import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import {
  getCreditBalance,
  listCreditLedger,
  listCreditPackages,
  listCreditReservations,
  listWalletAllocations,
} from "@/features/credits/credits";
import { listOrgRedemptions } from "@/features/coupons/coupons";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const [balance, ledger, allocations, reservations, packages, redemptions] = await Promise.all([
      getCreditBalance(auth.orgId, auth.userId),
      listCreditLedger(auth.orgId, { limit: 100 }),
      listWalletAllocations(auth.orgId),
      listCreditReservations(auth.orgId, 50),
      listCreditPackages(),
      listOrgRedemptions(auth.orgId, 50),
    ]);
    return jsonOk({ balance, ledger, allocations, reservations, packages, redemptions });
  } catch (error) {
    return handleApiError(error);
  }
}
