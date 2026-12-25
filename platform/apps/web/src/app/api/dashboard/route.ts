import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getDashboardOverview, getDashboardWidgetPreferences } from "@/features/dashboard/dashboard";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const [overview, widgets] = await Promise.all([
      getDashboardOverview(auth.orgId, auth.userId),
      getDashboardWidgetPreferences(auth.orgId, auth.userId),
    ]);
    return jsonOk({ ...overview, widgets });
  } catch (error) {
    return handleApiError(error);
  }
}
