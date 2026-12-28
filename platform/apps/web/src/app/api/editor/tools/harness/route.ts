import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { harnessToolCatalog } from "@/features/harness/registry";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    await enforceRateLimit(`harness:tools:list:${auth.orgId}:${auth.userId}`, 120, 60_000);
    const tools = harnessToolCatalog();
    return jsonOk({ tools });
  } catch (error) {
    return handleApiError(error);
  }
}
