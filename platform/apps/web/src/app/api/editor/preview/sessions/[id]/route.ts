import { requireAuthContext } from "@/lib/auth";
import { handleApiError, jsonOk } from "@/lib/http";
import { closePreviewSession, getPreviewSession } from "@/features/preview/preview";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    const url = new URL(request.url);
    return jsonOk({ session: await getPreviewSession({ auth, previewId: id, editorSessionId: url.searchParams.get("editorSessionId") }) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: Request, ctx: Ctx) {
  try {
    const auth = await requireAuthContext();
    const { id } = await ctx.params;
    return jsonOk(await closePreviewSession({ auth, previewId: id }));
  } catch (error) {
    return handleApiError(error);
  }
}
