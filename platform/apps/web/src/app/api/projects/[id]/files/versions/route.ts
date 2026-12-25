import { getStore } from "@getlayers/db";
import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const store = getStore();
    const project = await store.getProjectForOrg(id, auth.orgId);
    const path = new URL(request.url).searchParams.get("path") ?? undefined;
    const versions = await store.listFileVersions(project.id, path ?? undefined);
    return jsonOk({ versions: versions.slice(0, 100) });
  } catch (error) {
    return handleApiError(error);
  }
}
