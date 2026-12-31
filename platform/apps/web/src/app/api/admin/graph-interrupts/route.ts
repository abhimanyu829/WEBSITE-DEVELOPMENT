import { requireAdminTotpSession } from "@/lib/auth";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getSecurityGraphOverview } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const overview = await getSecurityGraphOverview(auth);
    return jsonOk({
      interrupts: overview.interruptQueue,
      interruptQueue: overview.interruptQueue,
      policyDenials: overview.policyDenials,
      denialsByAgent: overview.denialsByAgent,
      graphEnabled: overview.graphEnabled,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
