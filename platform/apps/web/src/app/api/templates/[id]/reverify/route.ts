import { requirePlatformAdmin } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { reverifyTemplate } from "@/lib/services/templates";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requirePlatformAdmin();
    const { id } = await ctx.params;
    const template = await reverifyTemplate(id, auth);
    return jsonOk({ template });
  } catch (error) {
    return handleApiError(error);
  }
}
