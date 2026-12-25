import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { listStudioConnectorCatalog, listStudioConnectorState } from "@/features/phase36/connector-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const auth = await requireAuthContext();
    const url = new URL(request.url);
    const sessionId = url.searchParams.get("sessionId");
    const catalog = await listStudioConnectorCatalog(auth);
    if (!sessionId) return jsonOk(catalog);
    const state = await listStudioConnectorState(auth, sessionId);
    return jsonOk({ ...catalog, ...state });
  } catch (error) {
    return handleApiError(error);
  }
}
