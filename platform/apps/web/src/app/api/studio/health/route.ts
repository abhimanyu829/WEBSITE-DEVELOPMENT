import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getStudioEngineConfig, studioEngineRequest } from "@/features/studio/engine-client";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const auth = await requireAuthContext();
    const config = getStudioEngineConfig();
    if (!config) {
      return jsonOk({ configured: false, engine: "typescript-fallback", status: "ok", checks: {} });
    }
    const response = await studioEngineRequest(auth, { path: "/api/v1/health/ready", raw: true, timeoutMs: 5000 });
    const body = await response.json().catch(() => ({ status: "degraded", checks: {} }));
    return jsonOk({
      configured: true,
      engine: "python",
      status: response.ok ? "ready" : "degraded",
      httpStatus: response.status,
      checks: (body as { checks?: unknown }).checks ?? {},
    });
  } catch (error) {
    return handleApiError(error);
  }
}
