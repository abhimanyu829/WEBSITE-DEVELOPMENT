import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getEffectiveEntitlements } from "@/features/entitlements/engine";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const entitlements = await getEffectiveEntitlements(auth.orgId, auth.userId);
    return jsonOk({ entitlements });
  } catch (error) {
    return handleApiError(error);
  }
}
