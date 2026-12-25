import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { reconcileSubscriptions } from "@/lib/services/billing";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST() {
  try {
    await requirePlatformAdmin();
    const result = await reconcileSubscriptions();
    return jsonOk(result);
  } catch (error) {
    return handleApiError(error);
  }
}
