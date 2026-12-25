import { z } from "zod";
import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { openReferralDispute } from "@/features/referrals/referrals";

export const dynamic = "force-dynamic";

const schema = z.object({
  conversionId: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(4).max(500),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const disputes = await getStore().list<Record<string, unknown>>("referral_disputes", { org_id: auth.orgId }, { orderBy: "created_at", ascending: false, limit: 100 });
    return jsonOk({ disputes });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    const input = await readJson(request, schema);
    const result = await openReferralDispute({
      orgId: auth.orgId,
      conversionId: input.conversionId,
      openedBy: auth.userId,
      reason: input.reason,
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
