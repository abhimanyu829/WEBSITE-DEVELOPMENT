import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { refreshPreviewSession } from "@/features/preview/preview";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    return jsonOk({ session: await refreshPreviewSession({ auth, previewId: id }) });
  } catch (error) {
    return handleApiError(error);
  }
}
