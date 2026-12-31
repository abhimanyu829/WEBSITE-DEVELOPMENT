import { requireAdminTotpSession } from "@/lib/auth";
import { AppError } from "@getlayers/shared";
import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { getAdminGraphCheckpoint } from "@/features/phase36/graph-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ checkpointId: string }> }) {
  try {
    const { checkpointId } = await context.params;
    const auth = await requirePlatformAdmin();
    await requireAdminTotpSession();
    const url = new URL(request.url);
    const found = await getAdminGraphCheckpoint(auth, checkpointId, url.searchParams.get("orgId"));
    if (!found) throw new AppError("NOT_FOUND", "Graph checkpoint not found.", 404);
    return jsonOk(found);
  } catch (error) {
    return handleApiError(error);
  }
}
