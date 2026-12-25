import { z } from "zod";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk, readJson } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { attributeReferral, getReferralDashboard, listReferralAttributionsForOrg } from "@/features/referrals/referrals";

export const dynamic = "force-dynamic";

const schema = z.object({
  code: z.string().trim().min(3).max(32),
});

export async function GET() {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`referrals:read:${auth.orgId}`, 60, 60_000);
    const [dashboard, attributions] = await Promise.all([
      getReferralDashboard(auth.orgId, auth.userId),
      listReferralAttributionsForOrg(auth.orgId),
    ]);
    return jsonOk({ ...dashboard, attributions });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`referrals:attribute:${auth.orgId}`, 20, 60_000);
    const input = await readJson(request, schema);
    const result = await attributeReferral({
      code: input.code,
      referredOrgId: auth.orgId,
      referredUserId: auth.userId,
      referredEmail: auth.email,
      metadata: { source: "dashboard" },
    });
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
